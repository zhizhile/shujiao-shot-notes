from __future__ import annotations

import base64
from difflib import SequenceMatcher
import json
import math
import mimetypes
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen
import wave

from PIL import Image, ImageDraw
from captions import attach_captions, evidence_score, scan_captions


SIZES = ('远景', '全景', '中景', '近景', '特写', '待确认')
NO_WINDOW = subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0


def ffmpeg_path():
    exe = shutil.which('ffmpeg')
    if exe:
        return exe
    from imageio_ffmpeg import get_ffmpeg_exe
    return get_ffmpeg_exe()


def ffmpeg(*args, timeout=180, allow_error=False):
    process = subprocess.run(
        [ffmpeg_path(), '-hide_banner', '-nostdin', '-y', *map(str, args)],
        capture_output=True, text=True, encoding='utf-8', errors='replace',
        timeout=timeout, creationflags=NO_WINDOW,
    )
    if process.returncode and not allow_error:
        raise RuntimeError(process.stderr.strip().splitlines()[-1:])
    return process.stderr


def probe(source):
    info = ffmpeg('-i', source, allow_error=True)
    stamp = re.search(r'Duration: (\d+):(\d+):(\d+(?:\.\d+)?)', info)
    video = re.search(r'Video: [^\n]*?\b([1-9]\d{1,4})x([1-9]\d{1,4})\b', info)
    if not stamp or not video:
        raise ValueError('无法读取视频。请使用可播放的 MP4、MOV 或 WebM。')
    hour, minute, sec = map(float, stamp.groups())
    duration = hour * 3600 + minute * 60 + sec
    if not 0 < duration <= 2700.05:
        raise ValueError('请选择时长在 45 分钟以内的视频。')
    return dict(duration=duration, width=int(video[1]), height=int(video[2]), has_audio='Audio:' in info)


def make_sheets(frames, work, stem, columns, rows):
    paths = []
    width, height = 208, 358
    per_sheet = columns * rows
    for offset in range(0, len(frames), per_sheet):
        batch = frames[offset:offset + per_sheet]
        sheet = Image.new('RGB', (width * columns, height * math.ceil(len(batch) / columns)), '#e6e6e6')
        pen = ImageDraw.Draw(sheet)
        for index, (label, path) in enumerate(batch):
            x = index % columns * width
            y = index // columns * height
            with Image.open(path) as source:
                source.thumbnail((width - 10, height - 27))
                sheet.paste(source, (x + (width - source.width) // 2, y + 23))
            pen.text((x + 7, y + 4), label, fill='#111111')
        path = work / f'{stem}-{offset // per_sheet + 1}.jpg'
        sheet.save(path, quality=86)
        paths.append(path)
    return paths


def frame_at(source, time, path, max_height=720):
    ffmpeg('-loglevel', 'error', '-ss', f'{time:.3f}', '-i', source, '-an', '-frames:v', 1,
           '-vf', f"scale=-2:min(ih\\,{max_height})", '-q:v', 3, path)
    if not path.is_file():
        raise RuntimeError(f'无法提取 {time:.2f} 秒的画面')
    return path


def collect_frames(source, duration, work):
    step = 1 if duration <= 110 else max(1.5, duration / 180)
    ffmpeg('-loglevel', 'error', '-i', source, '-an', '-vf', f'fps={1 / step}:start_time=0,scale=-2:328',
           '-q:v', 4, work / 'timeline-%03d.jpg')
    frames = [(f'{index * step:.2f}s', path) for index, path in enumerate(sorted(work.glob('timeline-*.jpg')))]
    if not frames:
        frames = [('0.00s', frame_at(source, 0, work / 'first.jpg'))]
    images = make_sheets(frames, work, 'timeline', 5, 4)
    scene_log = ffmpeg('-i', source, '-an', '-vf', "scale=160:-2,select='gt(scene,0.17)',metadata=print:key=lavfi.scene_score", '-f', 'null', '-')
    scores = [(float(t), float(s)) for t, s in re.findall(r'pts_time:([\d.]+)[^\n]*\n[^\n]*lavfi\.scene_score=([\d.]+)', scene_log)]
    eligible = [(t, score) for t, score in scores if .22 < t < duration - .22]
    if duration <= 180:
        candidates = sorted(t for t, _ in sorted(eligible, key=lambda pair: -pair[1])[:32])
    else:
        candidates = []
        for start in range(0, math.ceil(duration), 120):
            section = [(t, score) for t, score in eligible if start <= t < start + 120]
            candidates.extend(sorted(t for t, _ in sorted(section, key=lambda pair: -pair[1])[:14]))
    pairs = []
    for index, t in enumerate(candidates):
        for prefix, sample in (('BEFORE', t - .12), ('AFTER', t + .11)):
            path = work / f'cut-{index:02}-{prefix}.jpg'
            frame_at(source, sample, path, 328)
            pairs.append((f'{t:.2f}s {prefix}', path))
    images += make_sheets(pairs, work, 'cuts', 6, 3)
    return candidates, images


def audio_samples(source, work, channels=1):
    import numpy as np

    wav_path = work / 'speech.wav'
    ffmpeg('-loglevel', 'error', '-i', source, '-vn', '-ac', channels, '-ar', 16000, wav_path)
    with wave.open(str(wav_path), 'rb') as stream:
        return np.frombuffer(stream.readframes(stream.getnframes()), dtype='<i2').astype(np.float32) / 32768


def sherpa_module(data_root):

    sys.path.insert(0, str(data_root / 'tools' / 'python'))
    try:
        import sherpa_onnx as sherpa
    except ImportError as exc:
        raise RuntimeError('本地中文转录组件未安装，请先运行安装脚本。') from exc
    finally:
        sys.path.pop(0)
    return sherpa


def voice_activity(samples, data_root, sherpa):
    import numpy as np

    config = sherpa.VadModelConfig()
    config.silero_vad.model = str(data_root / 'tools' / 'speech' / 'silero_vad.onnx')
    config.silero_vad.threshold = .45
    config.silero_vad.min_silence_duration = .32
    config.silero_vad.min_speech_duration = .18
    config.silero_vad.max_speech_duration = 18
    config.sample_rate = 16000
    config.num_threads = 2
    detector = sherpa.VoiceActivityDetector(config, buffer_size_in_seconds=max(45, len(samples) / 16000 + 2))
    spans = []

    def drain():
        while not detector.empty():
            seg = detector.front
            spans.append((int(seg.start), int(seg.start) + len(seg.samples)))
            detector.pop()

    window = config.silero_vad.window_size
    for start in range(0, len(samples), window):
        chunk = samples[start:start + window]
        if len(chunk) < window:
            chunk = np.pad(chunk, (0, window - len(chunk)))
        detector.accept_waveform(chunk)
        drain()
    detector.flush()
    drain()
    return [(start, min(end, len(samples))) for start, end in spans]


def speech_evidence(source, data_root, work):
    sherpa = sherpa_module(data_root)
    model_dir = data_root / 'tools' / 'speech'
    if not all((model_dir / name).is_file() for name in ('model.int8.onnx', 'tokens.txt', 'silero_vad.onnx')):
        raise RuntimeError('本地语音模型还未下载，请先运行安装脚本。')
    samples = audio_samples(source, work)
    spans = voice_activity(samples, data_root, sherpa) if len(samples) else []
    if not spans:
        return [], [], samples

    recognizer = sherpa.OfflineRecognizer.from_sense_voice(
        model=str(model_dir / 'model.int8.onnx'), tokens=str(model_dir / 'tokens.txt'),
        language='auto', use_itn=True, num_threads=3, debug=False,
    )
    lines = []
    for start, end in spans:
        start = max(0, start - 1760)
        end = min(len(samples), end + 1920)
        stream = recognizer.create_stream()
        stream.accept_waveform(16000, samples[start:end])
        recognizer.decode_stream(stream)
        result = stream.result
        text = result.text.strip()
        if not text:
            continue
        tokens = getattr(result, 'tokens', [])
        timestamps = getattr(result, 'timestamps', [])
        item = {'start': round(start / 16000, 3), 'end': round(end / 16000, 3), 'text': text}
        if len(tokens) == len(timestamps) and timestamps:
            item['words'] = [[round(start / 16000 + t, 2), token] for t, token in zip(timestamps, tokens)]
        lines.append(item)
    return lines, [(s / 16000, min(e, len(samples)) / 16000) for s, e in spans], samples


def codex_command(data_root):
    explicit = os.environ.get('SHOT_NOTES_CODEX')
    if explicit:
        return [explicit]
    managed = data_root / 'tools' / 'codex' / 'node_modules' / '@openai' / 'codex' / 'bin' / 'codex.js'
    node = shutil.which('node')
    if managed.is_file() and node:
        return [node, str(managed)]
    shim = shutil.which('codex.cmd') if os.name == 'nt' else None
    if shim:
        launcher = Path(shim).parent / 'node_modules' / '@openai' / 'codex' / 'bin' / 'codex.js'
        if launcher.is_file() and node:
            return [node, str(launcher)]
    executable = shutil.which('codex.exe') or shutil.which('codex')
    if not executable:
        raise RuntimeError('找不到 Codex CLI。请先安装并登录 Codex。')
    return [executable]


def ask_codex(work, data_root, source_info, candidates, images, lines, captions):
    prompt = (Path(__file__).with_name('prompt.txt')).read_text(encoding='utf-8')
    screen_text = [{**cue, 'speechSimilarity': round(evidence_score(cue, lines), 2)} for cue in captions]
    prompt += '\n\n' + json.dumps({'video': source_info, 'candidateCuts': candidates, 'speech': lines,
                                  'screenTextCandidates': screen_text}, ensure_ascii=False, separators=(',', ':'))
    return codex_json(work, data_root, 'result.schema.json', prompt, images)


def compatible_json(endpoint, schema, prompt, images):
    model = os.environ.get('SHOT_NOTES_MODEL', '').strip()
    if not model:
        raise RuntimeError('请设置 SHOT_NOTES_MODEL 为服务提供的模型名。')
    url = urlsplit(endpoint)
    if url.scheme != 'https' and not (url.scheme == 'http' and url.hostname in ('localhost', '127.0.0.1', '::1')):
        raise RuntimeError('模型接口请使用 HTTPS，本机服务可使用 HTTP。')
    shape = json.loads(Path(__file__).with_name(schema).read_text(encoding='utf-8'))
    content = [{'type': 'text', 'text': prompt + '\n仅返回符合以下 JSON Schema 的 JSON 对象。\n' + json.dumps(shape, ensure_ascii=False)}]
    for image in images:
        path = Path(image)
        mime = mimetypes.guess_type(path.name)[0] or 'image/jpeg'
        encoded = base64.b64encode(path.read_bytes()).decode('ascii')
        content.append({'type': 'image_url', 'image_url': {'url': f'data:{mime};base64,{encoded}'}})
    headers = {'Content-Type': 'application/json'}
    key = os.environ.get('SHOT_NOTES_API_KEY')
    if key:
        headers['Authorization'] = 'Bearer ' + key
    body = {'model': model, 'messages': [{'role': 'user', 'content': content}]}
    request = Request(endpoint.rstrip('/') + '/chat/completions', headers=headers, data=json.dumps(body).encode())
    try:
        with urlopen(request, timeout=600) as response:
            text = json.load(response)['choices'][0]['message']['content']
        result = json.loads(text)
        if not isinstance(result, dict) or any(k not in result for k in shape.get('required', [])):
            raise ValueError('required fields')
        return result
    except HTTPError as exc:
        raise RuntimeError(f'模型接口返回 HTTP {exc.code}，请核对接口、模型及访问权限。') from exc
    except (URLError, TimeoutError) as exc:
        raise RuntimeError('模型接口连接失败或超时。') from exc
    except (ValueError, TypeError, KeyError, IndexError) as exc:
        raise RuntimeError('模型未返回所需的 JSON 对象，请使用支持图文输入和 JSON 输出的模型。') from exc


def codex_json(work, data_root, schema, prompt, images):
    endpoint = os.environ.get('SHOT_NOTES_API_BASE', '').strip()
    if endpoint:
        return compatible_json(endpoint, schema, prompt, images)
    output = work / 'codex-result.json'
    command = codex_command(data_root) + [
        'exec', '--ignore-user-config', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only',
        '-c', 'model_reasoning_effort="medium"', '--output-schema', str(Path(__file__).with_name(schema)),
        '--output-last-message', str(output),
    ]
    for image in images:
        command += ['--image', str(image)]
    command += ['-']
    try:
        with (work / 'codex.log').open('wb') as log:
            proc = subprocess.run(command, input=prompt.encode('utf-8'), cwd=work,
                                  stdout=subprocess.DEVNULL, stderr=log, timeout=600, creationflags=NO_WINDOW)
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError('Codex 分析超时，可重试。') from exc
    if proc.returncode != 0 or not output.is_file():
        log = (work / 'codex.log').read_text(encoding='utf-8', errors='replace')
        if re.search(r'context_length_exceeded|maximum context length|exceeds the context window', log, re.IGNORECASE):
            raise RuntimeError('这次发给 AI 的资料太长，超过它一次能读的上限。')
        tail = [line for line in log.splitlines() if line.startswith('ERROR:') or 'error sending request' in line]
        if tail:
            print(f'Codex: {tail[-1][:250]}', flush=True)
        raise RuntimeError('Codex 未返回分析。请确认本机 Codex 已登录、网络可用后重试。')
    return json.loads(output.read_text(encoding='utf-8'))


def choose_audio(source, output, samples, voices, duration, speech=()):
    if samples is None or len(samples) < 3200:
        return None
    duration = min(duration, len(samples) / 16000)
    length = min(duration, 10)
    energies = []
    for start in range(0, len(samples), 4000):
        data = samples[start:start + 4000]
        energies.append(float((data ** 2).mean()) ** .5)
    best = None
    for index in range(math.ceil((duration - length) * 4) + 1):
        start = min(index / 4, duration - length)
        end = start + length
        energy = energies[int(start * 4):math.ceil(end * 4)]
        audible = sum(value > .003 for value in energy) / len(energy)
        if audible < .4:
            continue
        overlap = sum(max(0, min(end, finish + .15) - max(start, begin - .1)) for begin, finish in voices)
        words = sum(start <= timestamp < end for line in speech for timestamp, _ in line.get('words', []))
        score = overlap / length * 3 + (1 - audible) + words * .002
        if best is None or score < best[0]:
            best = (score, start, end, overlap)
    if not best:
        return None
    _, start, end, overlap = best
    ffmpeg('-loglevel', 'error', '-ss', f'{start:.3f}', '-i', source, '-vn', '-t', f'{length:.3f}', '-c:a', 'pcm_s16le', output)
    return {'start': round(start, 3), 'end': round(end, 3), 'voice': 'detected' if overlap > .15 else 'clear', 'audioPath': output.name}


def bounded_time(value, duration):
    if type(value) not in (int, float) or not math.isfinite(value):
        raise ValueError('Codex 返回了无效时间戳，可重试。')
    return round(min(max(value, 0), duration), 3)


def range_item(item, duration):
    start, end = (bounded_time(item[key], duration) for key in ('start', 'end'))
    if end - start < .08:
        return None
    return {**item, 'start': start, 'end': end}


def caption_key(text):
    return ''.join(char.lower() for char in text if char.isalnum())


def subtitle_images(source, output, duration, candidates, data_root, work):
    targets = [(bounded_time(row['time'], max(0, duration - .08)), row['text']) for row in candidates[:8] if caption_key(row['text'])]
    frames = {}
    for stamp, _ in targets:
        for offset in (0, .3, -.3, .65, -.65):
            t = bounded_time(stamp + offset, max(0, duration - .08))
            if t not in frames:
                frames[t] = frame_at(source, t, work / f'ocr-{len(frames):02}.jpg', 900)
    if not frames:
        return []
    proc = subprocess.run([sys.executable, '-B', str(Path(__file__).with_name('ocr.py')), str(data_root)],
                          input=json.dumps([str(frame) for frame in frames.values()]), capture_output=True,
                          text=True, encoding='utf-8', timeout=160, creationflags=NO_WINDOW)
    if proc.returncode:
        raise RuntimeError('本地字幕定位失败。')
    matches = dict(zip(frames, json.loads(proc.stdout)))
    subtitles = []
    for stamp, target in targets:
        target_key = caption_key(target)
        best = None
        for t, rows in matches.items():
            if abs(t - stamp) > .68:
                continue
            for box, text, confidence in rows:
                key = caption_key(text)
                if not key or confidence < .53:
                    continue
                similarity = SequenceMatcher(None, target_key, key).ratio()
                if len(target_key) >= 4 and (target_key in key or (key in target_key and len(key) / len(target_key) >= .8)):
                    similarity = max(similarity, .92)
                required = .74 if len(target_key) < 5 else .58
                if similarity < required:
                    continue
                score = similarity + confidence * .1 - abs(t - stamp) * .10
                if best is None or score > best[0]:
                    best = (score, t, box, text)
        if best is None:
            continue
        _, t, box, text = best
        x, y = zip(*box)
        path = output / f'subtitle-{len(subtitles) + 1:02}.jpg'
        with Image.open(frames[t]) as img:
            pad = max(4, round((max(y) - min(y)) * .18))
            bounds = (max(0, math.floor(min(x)) - pad), max(0, math.floor(min(y)) - pad),
                      min(img.width, math.ceil(max(x)) + pad), min(img.height, math.ceil(max(y)) + pad))
            if bounds[2] <= bounds[0] or bounds[3] <= bounds[1]:
                continue
            img.crop(bounds).save(path, quality=93)
        subtitles.append({'time': t, 'text': text, 'image': path.name})
    return subtitles


def finalize(source, output, info, response, audio, voices, speech, captions, data_root, work):
    duration = info['duration']
    shots = []
    for item in sorted(response['shots'], key=lambda row: row['start']):
        start = bounded_time(item['start'], duration)
        if (shots and start - shots[-1]['start'] < .27) or duration - start < .15:
            continue
        shots.append({'start': start if shots else 0, 'size': item['size'] if item['size'] in SIZES else '待确认',
                      'title': item['title'], 'shotNote': item['reason'], 'evidence': bounded_time(item['evidence'], duration), 'lines': []})
    if not shots:
        raise ValueError('Codex 未返回可用的镜头，请重试。')
    lines = sorted(filter(None, (range_item(row, duration) for row in response['lines'])), key=lambda row: row['start'])
    for index, shot in enumerate(shots):
        shot['end'] = shots[index + 1]['start'] if index + 1 < len(shots) else duration
        start, end = shot['start'], shot['end']
        evidence = shot.pop('evidence')
        inset = min(.12, (end - start) / 3)
        stamp = max(start + inset, min(evidence, end - inset))
        path = frame_at(source, stamp, output / f'shot-{index + 1:03}.jpg', 480)
        shot['image'] = path.name
    for line in lines:
        index = max(i for i, shot in enumerate(shots) if shot['start'] <= line['start'])
        shots[index]['lines'].append(line)
    for shot in shots:
        shot['copy'] = ' '.join(line['text'] for line in shot['lines'])
    attach_captions(shots, captions, set(response.get('screenCaptionIds', [])))
    try:
        subtitles = subtitle_images(source, output, duration, response['subtitles'], data_root, work)
    except (RuntimeError, subprocess.TimeoutExpired) as exc:
        print(str(exc), flush=True)
        subtitles = []
    effects = []
    for index, row in enumerate(response['effects'][:12]):
        t = bounded_time(row['time'], max(0, duration - .06))
        path = frame_at(source, t, output / f'effect-{index + 1:02}.jpg', 480)
        effects.append({'time': t, 'type': row['type'], 'image': path.name})
    hook = range_item(response['hook'], duration) or {'start': 0, 'end': min(5, duration), 'text': '', 'why': '', 'type': ''}
    observations = response['observations'] if duration > 600 else response['observations'][:8]
    observations = list(filter(None, (range_item(row, duration) for row in observations)))
    bgm = choose_audio(source, output / 'bgm.wav', audio, voices, duration, speech)
    return {**info, 'shots': shots, 'hook': hook, 'observations': observations,
            'editing': {'subtitles': subtitles, 'effects': effects, 'bgm': bgm}}


def analyze(source, asset, data_root, report):
    info = probe(source)
    if info['duration'] > 600:
        from long_video import analyze_long
        return analyze_long(source, asset, info, data_root, report)
    with tempfile.TemporaryDirectory(prefix='job-', dir=asset) as tmp:
        work = Path(tmp)
        report('正在提取画面和候选切点…')
        candidates, images = collect_frames(source, info['duration'], work)
        report('正在提取口播文案…')
        lines, voices, audio = speech_evidence(source, data_root, work) if info['has_audio'] else ([], [], None)
        report('正在逐帧读取画面字幕…')
        try:
            captions = scan_captions(source, info['duration'], data_root, work, ffmpeg, report)
        except (RuntimeError, subprocess.TimeoutExpired) as exc:
            print(str(exc), flush=True)
            captions = []
        report('Codex 正在对照画面、字幕与口播…')
        result = ask_codex(work, data_root, info, candidates, images, lines, captions)
        report('正在保存截图、音频和分析结果…')
        return finalize(source, asset, info, result, audio, voices, lines, captions, data_root, work)
