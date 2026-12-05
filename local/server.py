from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
from pathlib import Path
import re
import shutil
from tempfile import TemporaryDirectory
import threading
import time
from urllib.parse import parse_qs, unquote, urlsplit
from uuid import uuid4

from PIL import Image, ImageOps, UnidentifiedImageError

from analysis import analyze, probe
from draft import as_conversation, generate_draft
from draft_decisions import resolve_decision
from review import analyze_review
from spoken import analyze_spoken
from xiaohongshu import download_media, read_note


ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / 'dist'
ID = re.compile(r'[a-z0-9-]{1,64}\Z')
ASSET = re.compile(r'[a-f0-9]{32}\Z')
PUBLIC_FILE = re.compile(r'(?:(?:shot|effect|subtitle|opening)-\d+\.jpg|cover\.jpg|bgm\.wav|original\.(?:mp4|mov|webm|m4v))\Z')
MAX_VIDEO = 250 * 1024 * 1024


def read_json(path, default=None):
    if not path.is_file():
        return default
    return json.loads(path.read_text(encoding='utf-8'))


def write_json(path, data):
    temp = path.with_name(f'.{path.name}.{uuid4().hex}.tmp')
    try:
        temp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
        for attempt in range(6):
            try:
                temp.replace(path)
                break
            except PermissionError:
                if attempt == 5:
                    raise
                time.sleep(.04)
    finally:
        temp.unlink(missing_ok=True)


class Conflict(Exception):
    pass


class Library:
    def __init__(self, root, seed_sample):
        self.root = root.resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self.assets = self.root / 'projects'
        self.assets.mkdir(exist_ok=True)
        self.index_path = self.root / 'library.json'
        self.lock = threading.RLock()
        self.pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix='analysis')
        self.running = set()
        fresh = not self.index_path.exists()
        if fresh:
            write_json(self.index_path, {'revision': 0, 'projects': [], 'folders': [], 'selected': '', 'viewFolder': ''})
        sample = WEB / 'media' / 'sample' / 'original.mp4'
        if fresh and seed_sample and sample.is_file():
            index = self.index()
            index['folders'] = [{'id': 'samples', 'name': '示例项目'}]
            write_json(self.index_path, index)
            with sample.open('rb') as source:
                self.ingest(source, sample.stat().st_size, '拉片测试.mp4', 'samples')
        index = self.index()
        projects = sorted(index['projects'], key=lambda p: p['id'] != index['selected'])
        for asset_id in dict.fromkeys(p['asset'] for p in projects):
            status = self.status(asset_id)
            if status.get('state') in ('queued', 'working'):
                self.queue(asset_id)
            elif status.get('state') == 'ready' and (
                self.review_status(asset_id)['state'] in ('queued', 'working') or
                (self.review_status(asset_id)['state'] == 'ready' and self.spoken_status(asset_id)['state'] in ('queued', 'working'))
            ):
                self.queue_review(asset_id)
        for project in projects:
            draft = read_json(self.draft_path(project), {})
            if draft.get('state') == 'working':
                self.pool.submit(self.run_draft, project, as_conversation(draft))

    def index(self):
        return read_json(self.index_path)

    def status(self, asset_id):
        return read_json(self.assets / asset_id / 'status.json', {'state': 'failed', 'message': '分析记录缺失。'})

    def review_status(self, asset_id):
        return read_json(self.assets / asset_id / 'review-status.json', {'state': 'queued', 'message': '等待五维拆解…'})

    def spoken_status(self, asset_id):
        return read_json(self.assets / asset_id / 'spoken-status.json', {'state': 'queued', 'message': '等待口播拆解…'})

    def draft_path(self, project):
        return self.assets / project['asset'] / f'draft-{project["id"]}.json'

    def draft_project(self, project_id):
        project = next((p for p in self.index()['projects'] if p['id'] == project_id), None)
        if project is None:
            raise ValueError('找不到项目。')
        if self.status(project['asset'])['state'] != 'ready':
            raise ValueError('等拉片完成后再写稿。')
        return project

    def read_draft(self, project_id):
        with self.lock:
            path = self.draft_path(self.draft_project(project_id))
            return as_conversation(read_json(path, {'revision': 0}))

    def edit_reference(self, project_id):
        with self.lock:
            project = next((p for p in self.index()['projects'] if p['id'] == project_id), None)
            if project is None:
                raise ValueError('找不到项目。')
            asset = self.assets / project['asset']
            result = asset / 'result.json'
            if self.status(project['asset'])['state'] != 'ready' or not result.is_file():
                raise ValueError('逐镜头分析完成后即可复制剪辑参考。')
            source = asset / 'source.json'
            filename = read_json(source, {}).get('file', '')
            video = asset / filename if isinstance(filename, str) and PUBLIC_FILE.fullmatch(filename) else None
            return {
                'result': result.as_posix(),
                'source': source.as_posix() if source.is_file() else '',
                'video': video.as_posix() if video and video.is_file() else '',
                'skill': (Path.home() / '.codex' / 'skills' / 'shujiao-editing' / 'SKILL.md').as_posix(),
            }

    def apply_draft(self, request):
        instruction = request.get('instruction', '')
        text, question = request.get('text'), request.get('question')
        if not isinstance(instruction, str) or len(instruction.strip()) > 4000:
            raise ValueError('改稿要求无效。')
        if question is not None:
            if text is not None or not isinstance(question, str) or not 0 < len(question.strip()) <= 300:
                raise ValueError('写稿追问无效。')
        elif not instruction.strip() or not isinstance(text, str) or not 0 < len(text.strip()) <= 15000:
            raise ValueError('口播稿长度无效。')
        with self.lock:
            path = self.draft_path(self.draft_project(request['id']))
            draft = as_conversation(read_json(path, {'revision': 0}))
            if draft['revision'] != request['revision'] or draft.get('state') == 'working':
                raise Conflict('稿子已更新，请读取最新稿件后重试。')
            if instruction.strip():
                draft['messages'].append({'role': 'user', 'text': instruction.strip()})
            if question is not None:
                question = question.strip()
                draft['messages'].append({'role': 'assistant', 'text': question})
                draft.update(state='question', question=question)
            else:
                if text != draft.get('text'):
                    draft.pop('coverage', None)
                draft.update(state='ready', text=text, question='', pendingDecision=None)
            draft.update(revision=draft['revision'] + 1, message='')
            write_json(path, draft)
            return draft

    def save_draft(self, request, generate=False):
        with self.lock:
            project = self.draft_project(request['id'])
            path = self.draft_path(project)
            draft = as_conversation(read_json(path, {'revision': 0}))
            if draft['revision'] != request['revision'] or draft.get('state') == 'working':
                raise Conflict('稿子已更新，请刷新后重试。')
            for key, limit in (('brief', 4000), ('answer', 4000), ('input', 4000), ('text', 15000)):
                if key in request:
                    value = request[key]
                    if not isinstance(value, str) or len(value) > limit:
                        raise ValueError('写稿内容超出长度限制。')
                    if key == 'text' and value != draft.get('text'):
                        draft.pop('coverage', None)
                    draft[key] = value
                    if key in ('brief', 'answer'):
                        draft['input'] = value
            if generate:
                message = draft['input'].strip()
                choice = request.get('decisionChoice')
                if choice is None and message and draft.get('pendingDecision'):
                    choice = next((row['action'] for row in draft['pendingDecision']['options']
                                   if row['label'] == message), None)
                if choice is not None:
                    answer = resolve_decision(draft, choice)
                    message = answer if not message or message == answer else f'{answer}\n{message}'
                if message:
                    draft['messages'].append({'role': 'user', 'text': message})
                elif draft.get('state') != 'failed' or not draft['messages'] or draft['messages'][-1]['role'] != 'user':
                    raise ValueError('请输入要发送的内容。')
                draft.update(state='working', input='', message='')
            draft['revision'] += 1
            write_json(path, draft)
            if generate:
                self.pool.submit(self.run_draft, project, draft)
            return draft

    def run_draft(self, project, draft):
        path = self.draft_path(project)
        try:
            result = read_json(path.parent / 'result.json')
            source = read_json(path.parent / 'source.json', {})
            update = generate_draft(self.root, project['name'], result, draft, source=source)
            update['message'] = ''
        except Exception as exc:
            message = str(exc) if isinstance(exc, (ValueError, RuntimeError)) else '写稿中断，请重试。'
            update = {'state': 'failed', 'message': message[:200]}
            print(f'{project["id"][:8]} draft failed · {type(exc).__name__}: {exc}', flush=True)
        with self.lock:
            if any(p['id'] == project['id'] for p in self.index()['projects']):
                write_json(path, {**draft, **update, 'revision': draft['revision'] + 1})

    def state(self):
        with self.lock:
            index = self.index()
            projects = []
            for row in index['projects']:
                asset_id = row['asset']
                asset = self.assets / asset_id
                meta = read_json(asset / 'source.json', {})
                status = self.status(asset_id)
                project = {**row, 'analysisStatus': status, 'shots': [], 'fileName': meta.get('fileName', '')}
                if meta.get('file'):
                    project['source'] = f'/files/{asset_id}/{meta["file"]}'
                if 'note' in meta:
                    project['note'] = meta['note']
                    if (asset / 'cover.jpg').is_file():
                        project['note']['cover'] = f'/files/{asset_id}/cover.jpg'
                if status['state'] == 'ready':
                    result = read_json(asset / 'result.json', {})
                    project['reviewStatus'] = self.review_status(asset_id)
                    if project['reviewStatus']['state'] == 'ready':
                        project['spokenStatus'] = self.spoken_status(asset_id)
                    for shot in result.get('shots', []):
                        shot['image'] = f'/files/{asset_id}/{shot["image"]}'
                    for frame in result.get('spoken', {}).get('opening', []):
                        if frame.get('image'):
                            frame['image'] = f'/files/{asset_id}/{frame["image"]}'
                    editing = result.get('editing', {})
                    for kind in ('effects', 'subtitles'):
                        for item in editing.get(kind, []):
                            item['image'] = f'/files/{asset_id}/{item["image"]}'
                    if editing.get('bgm'):
                        editing['bgm']['audioPath'] = f'/files/{asset_id}/{editing["bgm"]["audioPath"]}'
                    project.update(result)
                    draft = read_json(self.draft_path(row))
                    if draft is not None:
                        project['draft'] = as_conversation(draft)
                projects.append(project)
            return {**index, 'projects': projects}

    def save_index(self, request):
        with self.lock:
            old = self.index()
            if request.get('revision') != old['revision']:
                raise Conflict('项目库已更新，请重试。')
            folders, projects = [], []
            folder_ids, project_ids = set(), set()
            old_projects = {p['id']: p for p in old['projects']}
            allowed_assets = {p['asset'] for p in old['projects']}
            for row in request['folders']:
                ident, name = row['id'], row['name'].strip()
                if not ID.fullmatch(ident) or ident in folder_ids or not 0 < len(name) <= 100:
                    raise ValueError('文件夹信息无效。')
                folders.append({'id': ident, 'name': name})
                folder_ids.add(ident)
            for row in request['projects']:
                ident, name, asset_id = row['id'], row['name'].strip(), row['asset']
                if not ID.fullmatch(ident) or ident in project_ids or not 0 < len(name) <= 100 or asset_id not in allowed_assets:
                    raise ValueError('项目信息无效。')
                if ident in old_projects and old_projects[ident]['asset'] != asset_id:
                    raise ValueError('项目的原片已锁定。')
                projects.append({'id': ident, 'asset': asset_id, 'name': name,
                                 'folder': row['folder'] if row['folder'] in folder_ids else '', 'created': int(row['created'])})
                project_ids.add(ident)
            result = {'revision': old['revision'] + 1, 'projects': projects, 'folders': folders,
                      'selected': request['selected'] if request['selected'] in project_ids else '',
                      'viewFolder': request['viewFolder'] if request['viewFolder'] in folder_ids else ''}
            write_json(self.index_path, result)
            return self.state()

    def ingest(self, source, size, file_name, folder, note=None, cover=None):
        if not 0 < size <= MAX_VIDEO:
            raise ValueError('请选择 250 MB 以内的视频。')
        file_name = Path(file_name.replace('\\', '/')).name
        suffix = Path(file_name).suffix.lower()
        if suffix not in ('.mp4', '.webm', '.mov', '.m4v'):
            raise ValueError('请选择 MP4、MOV 或 WebM 视频。')
        ident = uuid4().hex
        asset = self.assets / ident
        asset.mkdir()
        filename = 'original' + suffix
        original = asset / filename
        try:
            remaining = size
            with original.open('wb') as dest:
                while remaining:
                    chunk = source.read(min(remaining, 1024 * 1024))
                    if not chunk:
                        raise ValueError('视频上传未完成，请重试。')
                    dest.write(chunk)
                    remaining -= len(chunk)
            probe(original)
            meta = {'file': filename, 'fileName': file_name}
            if note is not None:
                meta['note'] = note
            if cover is not None:
                shutil.copyfile(cover, asset / 'cover.jpg')
            write_json(asset / 'source.json', meta)
            with self.lock:
                index = self.index()
                folder = folder if any(row['id'] == folder for row in index['folders']) else ''
                title = note['title'] if note else Path(file_name).stem
                index['projects'].append({'id': ident, 'asset': ident, 'name': title[:100] or '未命名拉片',
                                          'folder': folder, 'created': int(time.time() * 1000)})
                index.update(selected=ident, revision=index['revision'] + 1)
                write_json(asset / 'status.json', {'state': 'queued', 'message': '等待分析…'})
                write_json(self.index_path, index)
        except Exception:
            shutil.rmtree(asset, ignore_errors=True)
            raise
        self.queue(ident)
        return self.state()

    def ingest_note(self, share, folder):
        if not isinstance(share, str) or len(share) > 6000:
            raise ValueError('请粘贴小红书视频笔记链接或分享口令。')
        note, video_url, cover_url = read_note(share)
        with TemporaryDirectory(prefix='note-', dir=self.root) as temp:
            work = Path(temp)
            video = work / 'note.mp4'
            download_media(video_url, video, MAX_VIDEO, 'video/')
            cover = None
            if cover_url:
                downloaded = work / 'cover.download'
                try:
                    download_media(cover_url, downloaded, 15 * 1024 * 1024, 'image/')
                    with Image.open(downloaded) as image:
                        photo = ImageOps.exif_transpose(image).convert('RGB')
                        cover = work / 'cover.jpg'
                        photo.save(cover, quality=94)
                except (ValueError, UnidentifiedImageError, Image.DecompressionBombError):
                    cover = None
            with video.open('rb') as source:
                return self.ingest(source, video.stat().st_size, f'{note["id"]}.mp4', folder, note, cover)

    def refresh_metrics(self, project_id):
        with self.lock:
            project = next((p for p in self.index()['projects'] if p['id'] == project_id), None)
            if project is None:
                raise ValueError('找不到项目。')
            path = self.assets / project['asset'] / 'source.json'
            note = read_json(path, {}).get('note')
            if not note:
                raise ValueError('该项目没有小红书链接。')
        fresh, _, _ = read_note(note['url'])
        if fresh['id'] != note['id'] or not any(value is not None for value in fresh['metrics'].values()):
            raise ValueError('笔记的公开互动数据暂时不可用。')
        with self.lock:
            meta = read_json(path)
            note = meta['note']
            history = note.setdefault('metricsHistory', [{'time': note['fetchedAt'], 'metrics': note['metrics']}])
            if fresh['fetchedAt'] > history[-1]['time']:
                history.append({'time': fresh['fetchedAt'], 'metrics': fresh['metrics']})
                note['metrics'] = fresh['metrics']
                for key in ('authorId', 'followerBand'):
                    if fresh.get(key):
                        note[key] = fresh[key]
                write_json(path, meta)
            return self.state()

    def queue(self, asset_id):
        with self.lock:
            if asset_id in self.running:
                return
            self.running.add(asset_id)
            write_json(self.assets / asset_id / 'status.json', {'state': 'queued', 'message': '等待分析…'})
            self.pool.submit(self.run_analysis, asset_id)

    def retry(self, project_id):
        with self.lock:
            project = next((p for p in self.index()['projects'] if p['id'] == project_id), None)
            if project is None:
                raise ValueError('找不到项目。')
            asset_id = project['asset']
            if self.status(asset_id)['state'] == 'ready':
                self.queue_review(asset_id)
            else:
                self.queue(asset_id)
            return self.state()

    def queue_review(self, asset_id):
        with self.lock:
            if asset_id in self.running:
                return
            self.running.add(asset_id)
            if self.review_status(asset_id)['state'] == 'ready':
                write_json(self.assets / asset_id / 'spoken-status.json', {'state': 'queued', 'message': '等待口播拆解…'})
            else:
                write_json(self.assets / asset_id / 'review-status.json', {'state': 'queued', 'message': '等待五维拆解…'})
            self.pool.submit(self.run_review, asset_id)

    def run_review(self, asset_id):
        asset = self.assets / asset_id
        try:
            self.review_asset(asset)
        finally:
            with self.lock:
                self.running.discard(asset_id)

    def review_asset(self, asset):
        status = asset / 'review-status.json'
        path = asset / 'result.json'
        try:
            meta = read_json(asset / 'source.json')
            result = read_json(path)

            def report(message):
                write_json(status, {'state': 'working', 'message': message})
                print(f'{asset.name[:8]} {message}', flush=True)

            if not result.get('review'):
                result['review'] = analyze_review(asset / meta['file'], asset, self.root, result, meta.get('note') or {}, report)
                with self.lock:
                    write_json(path, result)
                print(f'{asset.name[:8]} review ready', flush=True)
            with self.lock:
                write_json(status, {'state': 'ready', 'message': '已完成'})
        except Exception as exc:
            message = str(exc) if isinstance(exc, (ValueError, RuntimeError)) else '五维拆解中断，可重试。'
            write_json(status, {'state': 'failed', 'message': message[:200]})
            print(f'{asset.name[:8]} review failed · {type(exc).__name__}: {exc}', flush=True)
            return
        self.spoken_asset(asset / meta['file'], asset, path, result, meta.get('note') or {})

    def spoken_asset(self, source, asset, path, result, note):
        status = asset / 'spoken-status.json'
        try:
            if not result.get('spoken'):
                write_json(status, {'state': 'working', 'message': 'Codex 正在拆解选题、钩子和人设…'})
                print(f'{asset.name[:8]} 正在拆解口播专项…', flush=True)
                spoken = analyze_spoken(source, asset, self.root, result, note)
                with self.lock:
                    write_json(path, {**result, 'spoken': spoken})
            with self.lock:
                write_json(status, {'state': 'ready', 'message': '已完成'})
            print(f'{asset.name[:8]} spoken review ready', flush=True)
        except Exception as exc:
            message = str(exc) if isinstance(exc, (ValueError, RuntimeError)) else '口播拆解中断，可重试。'
            write_json(status, {'state': 'failed', 'message': message[:200]})
            print(f'{asset.name[:8]} spoken review failed · {type(exc).__name__}: {exc}', flush=True)

    def run_analysis(self, asset_id):
        asset = self.assets / asset_id
        try:
            meta = read_json(asset / 'source.json')

            def report(message):
                write_json(asset / 'status.json', {'state': 'working', 'message': message})
                print(f'{asset_id[:8]} {message}', flush=True)

            result = analyze(asset / meta['file'], asset, self.root, report)
            with self.lock:
                write_json(asset / 'result.json', result)
                write_json(asset / 'status.json', {'state': 'ready', 'message': '已完成'})
            print(f'{asset_id[:8]} ready · {len(result["shots"])} shots', flush=True)
            self.review_asset(asset)
        except Exception as exc:
            message = str(exc) if isinstance(exc, (ValueError, RuntimeError)) else '分析中断，可重试。'
            print(f'{asset_id[:8]} failed · {type(exc).__name__}: {exc}', flush=True)
            write_json(asset / 'status.json', {'state': 'failed', 'message': message[:200]})
        finally:
            with self.lock:
                self.running.discard(asset_id)

    def media(self, asset_id, filename):
        if not ASSET.fullmatch(asset_id) or not PUBLIC_FILE.fullmatch(filename):
            return None
        with self.lock:
            if not any(row['asset'] == asset_id for row in self.index()['projects']):
                return None
        return self.assets / asset_id / filename


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.0'

    def allowed(self, write=False):
        port = self.server.server_port
        hosts = (f'127.0.0.1:{port}', f'localhost:{port}')
        origin = self.headers.get('Origin')
        return self.headers.get('Host') in hosts and (not write or not origin or origin in tuple(f'http://{h}' for h in hosts))

    def json(self, data, status=200):
        payload = json.dumps(data, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(payload)))
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(payload)

    def file(self, path):
        if not path or not path.is_file():
            self.send_error(404)
            return
        total = path.stat().st_size
        start, end, code = 0, total - 1, 200
        header = self.headers.get('Range')
        if header:
            match = re.fullmatch(r'bytes=(\d*)-(\d*)', header)
            if match and (match[1] or match[2]):
                if match[1]:
                    start = int(match[1])
                    end = min(end, int(match[2])) if match[2] else end
                else:
                    start = max(0, total - int(match[2]))
            else:
                start = total
            if start > end or start >= total:
                self.send_response(416)
                self.send_header('Content-Range', f'bytes */{total}')
                self.end_headers()
                return
            code = 206
        self.send_response(code)
        self.send_header('Content-Type', mimetypes.guess_type(path.name)[0] or 'application/octet-stream')
        self.send_header('Accept-Ranges', 'bytes')
        self.send_header('Cache-Control', 'no-cache')
        if code == 206:
            self.send_header('Content-Range', f'bytes {start}-{end}/{total}')
        self.send_header('Content-Length', str(max(0, end - start + 1)))
        self.end_headers()
        if self.command == 'HEAD':
            return
        with path.open('rb') as stream:
            stream.seek(start)
            remaining = end - start + 1
            try:
                while remaining > 0:
                    data = stream.read(min(remaining, 1024 * 1024))
                    if not data:
                        break
                    self.wfile.write(data)
                    remaining -= len(data)
            except ConnectionError:
                pass

    def do_GET(self):
        if not self.allowed():
            self.send_error(403)
            return
        url = urlsplit(self.path)
        path = unquote(url.path)
        if path == '/api/state':
            self.json(self.server.library.state())
        elif path == '/api/draft':
            try:
                self.json(self.server.library.read_draft(parse_qs(url.query).get('id', [''])[0]))
            except ValueError as exc:
                self.json({'error': str(exc)}, 400)
        elif path == '/api/edit-reference':
            try:
                self.json(self.server.library.edit_reference(parse_qs(url.query).get('id', [''])[0]))
            except ValueError as exc:
                self.json({'error': str(exc)}, 400)
        elif path.startswith('/files/'):
            parts = path.split('/')
            self.file(self.server.library.media(*parts[2:]) if len(parts) == 4 else None)
        else:
            asset = (WEB / (path.lstrip('/') or 'index.html')).resolve()
            self.file(asset if asset.is_relative_to(WEB) else None)

    do_HEAD = do_GET

    def do_POST(self):
        if not self.allowed(write=True):
            self.send_error(403)
            return
        url = urlsplit(self.path)
        length = int(self.headers.get('Content-Length', '0'))
        try:
            if url.path == '/api/import':
                params = parse_qs(url.query)
                self.json(self.server.library.ingest(self.rfile, length, params['name'][0], params.get('folder', [''])[0]), 201)
                return
            if not 0 < length <= 1_000_000 or self.headers.get_content_type() != 'application/json':
                self.send_error(400)
                return
            payload = json.loads(self.rfile.read(length))
            if url.path == '/api/library':
                self.json(self.server.library.save_index(payload))
            elif url.path == '/api/import-note':
                self.json(self.server.library.ingest_note(payload['share'], payload.get('folder', '')), 201)
            elif url.path == '/api/refresh-metrics':
                self.json(self.server.library.refresh_metrics(payload['id']))
            elif url.path == '/api/retry':
                self.json(self.server.library.retry(payload['id']))
            elif url.path in ('/api/draft/save', '/api/draft/generate'):
                self.json(self.server.library.save_draft(payload, generate=url.path.endswith('/generate')))
            elif url.path == '/api/draft/apply':
                self.json(self.server.library.apply_draft(payload))
            else:
                self.send_error(404)
        except Conflict as exc:
            self.json({'error': str(exc)}, 409)
        except (ValueError, TypeError, KeyError) as exc:
            self.json({'error': str(exc) if type(exc) is ValueError else '请求信息无效。'}, 400)
        except OSError as exc:
            print(f'local storage: {exc}', flush=True)
            self.json({'error': '无法写入本地项目目录。'}, 500)

    def log_message(self, format, *args):
        if len(args) > 1 and str(args[1]) not in ('200', '201', '206', '304'):
            super().log_message(format, *args)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=8873)
    parser.add_argument('--data', type=Path, default=Path('D:/ShotNotesData'))
    parser.add_argument('--empty', action='store_true', help='Start a new library without an example video')
    args = parser.parse_args()
    with ThreadingHTTPServer(('127.0.0.1', args.port), Handler) as server:
        server.library = Library(args.data, not args.empty)
        print(f'http://127.0.0.1:{server.server_port}/ · {server.library.root}', flush=True)
        server.serve_forever()


if __name__ == '__main__':
    main()
