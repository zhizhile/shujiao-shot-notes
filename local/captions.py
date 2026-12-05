from difflib import SequenceMatcher
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys

from PIL import Image


RATE = 4


def text_key(text):
    return ''.join(c.lower() for c in text if c.isalnum())


def candidate_lines(frames, width, height, rate, duration):
    """Group repeated OCR readings at the same screen location into timed cues."""
    tracks = []
    active = []
    for index, rows in enumerate(frames):
        stamp = index / rate
        active = [track for track in active if stamp - track['last'] <= .76]
        for box, text, confidence in rows:
            key = text_key(text)
            if not key or confidence < .65:
                continue
            x, y = zip(*box)
            center = (min(x) + max(x)) / (2 * width)
            baseline = max(y) / height
            if not .12 <= center <= .88 or not .08 <= baseline <= 1:
                continue
            single = len(key) == 1
            if single and not ('\u3400' <= key <= '\u9fff' and confidence >= .88
                               and .40 <= center <= .60 and baseline >= .60):
                continue
            if not single and max(x) - min(x) < width * .055:
                continue
            if single or baseline > .96:
                # Wrapped captions can leave a short final line close to the edge.
                if confidence < .82 or not .30 <= center <= .70:
                    continue
                if not any(len(text_key(other_text)) >= 4 and other_confidence >= .80
                           and .015 <= abs(max(pt[1] for pt in other_box) / height - baseline) <= .075
                           and min(pt[0] for pt in other_box) <= center * width <= max(pt[0] for pt in other_box)
                           for other_box, other_text, other_confidence in rows):
                    continue
            options = []
            for track in active:
                if track['last'] == stamp or abs(track['y'] - baseline) > .055 or abs(track['x'] - center) > .16:
                    continue
                old = track['key']
                same = SequenceMatcher(None, old, key).ratio()
                if min(len(old), len(key)) >= 2 and (old.startswith(key) or key.startswith(old)):
                    same = max(same, .82)
                if same >= .80:
                    options.append((same, track))
            if options:
                track = max(options, key=lambda item: item[0])[1]
            else:
                track = {'start': stamp, 'last': stamp, 'x': center, 'y': baseline, 'key': key, 'readings': {}}
                active.append(track)
                tracks.append(track)
            reading = track['readings'].setdefault(key, {'text': text.strip(), 'count': 0, 'confidence': 0.0})
            reading['count'] += 1
            if confidence > reading['confidence']:
                reading.update(text=text.strip(), confidence=confidence)
            if len(key) >= len(track['key']):
                track['key'] = key
            track['last'] = stamp
    output = []
    for track in tracks:
        readings = track['readings']
        observed = sum(reading['count'] for reading in readings.values())
        key, reading = max(readings.items(), key=lambda item: (item[1]['count'], item[1]['confidence']))
        # Titles sometimes animate from a prefix to the complete visible line.
        for candidate, alternative in readings.items():
            if candidate.startswith(key) and len(candidate) > len(key) and alternative['confidence'] >= .85:
                key, reading = candidate, alternative
        confidence = reading['confidence']
        if observed == 1 and (len(key) == 1 or confidence < .88):
            continue
        start, end = track['start'], min(duration, track['last'] + 1 / rate)
        if end <= start:
            continue
        output.append({'id': len(output) + 1, 'start': round(start, 3), 'end': round(end, 3), 'text': reading['text'],
                       'x': round(track['x'], 2), 'y': round(track['y'], 2), 'reads': observed,
                       'confidence': round(confidence, 2)})
    return output


def scan_captions(source, duration, root, work, ffmpeg, report, lower_region=False):
    long_video = duration > 180
    rate, height_limit = (2, 720) if long_video else (RATE, 900)
    filters = f'fps={rate}:start_time=0,scale=-2:{height_limit}'
    crop_offset = 0
    if lower_region:
        crop_offset = height_limit * 2 // 3
        filters += f',crop=iw:{height_limit - crop_offset}:0:{crop_offset}'
    ffmpeg('-loglevel', 'error', '-i', source, '-an', '-vf', filters,
           '-q:v', 3, work / 'subtitle-%04d.jpg')
    paths = sorted(work.glob('subtitle-*.jpg'))
    if not paths:
        return []
    with Image.open(paths[0]) as frame:
        width, height = frame.size
    command = [sys.executable, '-B', str(Path(__file__).with_name('ocr.py')), str(root)]
    if long_video:
        command.append('3')
    frames = []
    batch_size = 160 if long_video else len(paths)
    for offset in range(0, len(paths), batch_size):
        batch = paths[offset:offset + batch_size]
        if long_video:
            report(f'正在读取画面字幕（{offset}/{len(paths)} 帧）…')
        proc = subprocess.run(command, input=json.dumps([str(path) for path in batch]), capture_output=True,
                              text=True, encoding='utf-8', timeout=max(450, 3 * len(batch)),
                              creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        if proc.returncode:
            raise RuntimeError('画面字幕识别未完成。')
        readings = json.loads(proc.stdout)
        if len(readings) != len(batch):
            raise RuntimeError('画面字幕识别结果不完整。')
        frames.extend(readings)
    if crop_offset:
        frames = [[([(x, y + crop_offset) for x, y in box], text, confidence)
                   for box, text, confidence in rows] for rows in frames]
    return candidate_lines(frames, width, height + crop_offset, rate, duration)


def scan_landscape_captions(source, duration, speech, root, work, ffmpeg, report):
    powershell = shutil.which('powershell.exe') if os.name == 'nt' else None
    if not powershell:
        return scan_captions(source, duration, root, work, ffmpeg, report, lower_region=True)
    rate, offset = 2, 520
    ffmpeg('-loglevel', 'error', '-i', source, '-an',
           '-vf', f'fps={rate}:start_time=0,scale=-2:720,crop=iw:170:0:{offset},scale=iw*2:ih*2',
           '-q:v', 3, work / 'screen-%04d.jpg')
    paths = sorted(work.glob('screen-*.jpg'))
    if not paths:
        return []
    with Image.open(paths[0]) as image:
        width = image.width // 2
    command = [powershell, '-NoProfile', '-NonInteractive', '-File',
               str(Path(__file__).with_name('ocr_windows.ps1'))]
    proc = subprocess.run(command, input=json.dumps([str(path) for path in paths]),
                          capture_output=True, text=True, encoding='utf-8', timeout=240,
                          creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    if proc.returncode != 0:
        if 'Simplified Chinese OCR unavailable' in proc.stderr:
            return scan_captions(source, duration, root, work, ffmpeg, report, lower_region=True)
        raise RuntimeError('本机画面字幕识别未完成。')
    raw_frames = json.loads(proc.stdout)
    if not isinstance(raw_frames, list) or len(raw_frames) != len(paths):
        raise RuntimeError('画面字幕识别结果不完整。')
    frames = []
    for index, rows in enumerate(raw_frames):
        readings = []
        for box, text in rows:
            x, y = zip(*box)
            if not .23 * width <= (min(x) + max(x)) / 4 <= .77 * width or max(y) - min(y) < 23:
                continue
            text = re.sub(r'(?<=[\u3400-\u9fff])\s+(?=[\u3400-\u9fff])', '', text).strip()
            stamp = index / rate
            cue = {'text': text, 'start': stamp, 'end': stamp + 1 / rate}
            similarity = evidence_score(cue, speech)
            if similarity >= .50:
                readings.append(([(a / 2, b / 2 + offset) for a, b in box], text, .90 if similarity >= .76 else .83))
        frames.append(readings)
    return candidate_lines(frames, width, 720, rate, duration)


def evidence_score(caption, speech):
    phrase = text_key(caption['text'])
    context = ''.join(text_key(line['text']) for line in speech
                      if line['end'] >= caption['start'] - 1.45 and line['start'] <= caption['end'] + 1.45)
    if not phrase or not context:
        return 0.0
    if phrase in context:
        return 1.0
    if len(phrase) < 5:
        return 0.0
    matcher = SequenceMatcher(None, phrase, context, autojunk=False)
    blocks = [block for block in matcher.get_matching_blocks() if block.size]
    if not blocks:
        return 0.0
    left, right = blocks[0].b, blocks[-1].b + blocks[-1].size
    return SequenceMatcher(None, phrase, context[left:right]).ratio()


def attach_captions(shots, candidates, selected):
    for shot in shots:
        shot['captions'] = []
    for cue in candidates:
        if cue['id'] not in selected:
            continue
        # A caption can remain on screen through a genuine edit.
        for shot in shots:
            start, end = max(shot['start'], cue['start']), min(shot['end'], cue['end'])
            if end - start >= .07:
                shot['captions'].append({'start': round(start, 3), 'end': round(end, 3), 'text': cue['text']})
    for shot in shots:
        shot['captions'].sort(key=lambda cue: (cue['start'], cue['end']))
