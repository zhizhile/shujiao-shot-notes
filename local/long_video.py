from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import math
from subprocess import TimeoutExpired

from analysis import (ask_codex, audio_samples, collect_frames, ffmpeg, finalize,
                      speech_evidence)
from captions import scan_captions, scan_landscape_captions


PART_SECONDS = 240
OVERLAP = 5


def offset_row(row, offset, *fields):
    return {**row, **{field: round(row[field] + offset, 3) for field in fields}}


def combine_parts(parts):
    merged = {'shots': [], 'lines': [], 'screenCaptionIds': [], 'observations': [],
              'subtitles': [], 'effects': [], 'hook': parts[0][3]['hook']}
    captions, speech, voices = [], [], []
    for begin, end, offset, response, raw_lines, raw_voices, raw_captions in parts:
        left, right = begin - offset, end - offset
        for index, row in enumerate(sorted(response['shots'], key=lambda item: item['start'])):
            # Each clip starts with five seconds of the preceding clip. Only its
            # initial establishing shot is synthetic, and belongs to that clip.
            if (not index and begin) or not left - .12 <= row['start'] < right:
                continue
            shot = offset_row(row, offset, 'start', 'evidence')
            if merged['shots'] and shot['start'] - merged['shots'][-1]['start'] < .25:
                continue
            merged['shots'].append(shot)
        lines = [row for row in response['lines'] if row['text'].strip()]
        for row in raw_lines:
            length = row['end'] - row['start']
            covered = sum(max(0, min(item['end'], row['end']) - max(item['start'], row['start'])) for item in lines)
            if covered < length * .22:
                lines.append({'start': row['start'], 'end': row['end'], 'text': row['text'], 'confidence': 'uncertain'})
        for row in sorted(lines, key=lambda item: item['start']):
            if left <= row['start'] < right:
                merged['lines'].append(offset_row(row, offset, 'start', 'end'))
        speech.extend({**offset_row(row, offset, 'start', 'end'),
                       'words': [[token_time + offset, token] for token_time, token in row.get('words', [])]}
                      for row in raw_lines if left <= row['start'] < right)
        voices.extend((max(start, left) + offset, min(stop, right) + offset)
                      for start, stop in raw_voices if max(start, left) < min(stop, right))
        ids = set(response['screenCaptionIds'])
        for row in raw_captions:
            start, stop = max(row['start'], left), min(row['end'], right)
            if row['id'] not in ids or stop <= start:
                continue
            ident = len(captions) + 1
            captions.append({**row, 'id': ident, 'start': round(start + offset, 3), 'end': round(stop + offset, 3)})
            merged['screenCaptionIds'].append(ident)
        for row in response['observations']:
            if left <= row['start'] < right:
                merged['observations'].append(offset_row(row, offset, 'start', 'end'))
        for key in ('subtitles', 'effects'):
            for row in response[key]:
                if left <= row['time'] < right:
                    merged[key].append(offset_row(row, offset, 'time'))
    return merged, speech, voices, captions


def analyze_long(source, asset, info, data_root, report):
    duration = info['duration']
    count = math.ceil(duration / PART_SECONDS)
    checkpoints = asset / 'long-parts'
    checkpoints.mkdir(exist_ok=True)
    with TemporaryDirectory(prefix='job-long-', dir=asset) as tmp, ThreadPoolExecutor(max_workers=3) as models:
        root = Path(tmp)
        pending = []
        for index in range(count):
            begin = index * PART_SECONDS
            end = min(begin + PART_SECONDS, duration)
            offset = max(0, begin - OVERLAP)
            length = min(end + OVERLAP, duration) - offset
            checkpoint = checkpoints / f'{index:02}.json'
            if checkpoint.is_file():
                pending.append((begin, end, offset, checkpoint, None))
                continue
            work = root / str(index)
            work.mkdir()
            clip = work / 'part.mp4'
            stage = f'第 {index + 1}/{count} 段'
            report(f'{stage} · 正在提取画面…')
            ffmpeg('-loglevel', 'error', '-ss', offset, '-i', source, '-t', length,
                   '-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'libx264', '-preset', 'ultrafast',
                   '-crf', '20', '-threads', '3', '-c:a', 'aac', clip, timeout=300)
            candidates, images = collect_frames(clip, length, work)
            report(f'{stage} · 正在提取口播文案…')
            speech, voices, _ = speech_evidence(clip, data_root, work) if info['has_audio'] else ([], [], None)
            report(f'{stage} · 正在读取画面字幕…')
            caption_report = lambda message: report(f'{stage} · {message}')
            try:
                if info['width'] >= info['height'] and speech:
                    captions = scan_landscape_captions(clip, length, speech, data_root, work, ffmpeg, caption_report)
                else:
                    captions = scan_captions(clip, length, data_root, work, ffmpeg, caption_report)
            except (RuntimeError, TimeoutExpired) as exc:
                print(f'{stage} captions: {exc}', flush=True)
                captions = []
            job = models.submit(save_part, checkpoint, work, data_root, {**info, 'duration': length},
                                candidates, images, speech, voices, captions)
            pending.append((begin, end, offset, checkpoint, job))

        report(f'Codex 正在核对 {count} 段并合并时间轴…')
        parts = []
        for begin, end, offset, checkpoint, job in pending:
            if job is not None:
                job.result()
            parts.append((begin, end, offset, *json.loads(checkpoint.read_text(encoding='utf-8'))))
        response, speech, voices, captions = combine_parts(parts)
        report('正在保存完整时间轴、截图和试听…')
        audio = audio_samples(source, root) if info['has_audio'] else None
        return finalize(source, asset, info, response, audio, voices, speech, captions, data_root, root)


def save_part(path, work, data_root, info, candidates, images, speech, voices, captions):
    result = ask_codex(work, data_root, info, candidates, images, speech, captions)
    temp = path.with_suffix('.tmp')
    temp.write_text(json.dumps([result, speech, voices, captions], ensure_ascii=False), encoding='utf-8')
    temp.replace(path)
