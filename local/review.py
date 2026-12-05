import json
from pathlib import Path
from tempfile import TemporaryDirectory

from analysis import codex_json, frame_at, make_sheets, range_item
from sound import inspect_sound


def transcript_evidence(shots):
    speech, screen, seen = [], [], set()
    for shot in shots:
        for line in shot.get('lines', []):
            speech.append({**line, 'id': len(speech) + 1, 'source': 'speech'})
        for cue in shot.get('captions', []):
            key = (cue['text'], cue['start'], cue['end'])
            if key not in seen:
                seen.add(key)
                screen.append(cue)
    screen = [{**cue, 'id': len(speech) + i, 'source': 'screen'} for i, cue in enumerate(screen, 1)]
    return speech, screen


def visual_evidence(source, asset, work, shots, subtitles):
    frames = []
    for index, shot in enumerate(shots, 1):
        for label, fraction in [('A', .2), ('B', .8)]:
            t = shot['start'] + fraction * (shot['end'] - shot['start'])
            path = frame_at(source, t, work / f'shot-{index:03}-{label}.jpg', 336)
            frames.append((f'SHOT {index} {label} {t:.2f}s', path))
    sheets = make_sheets(frames, work, 'review-shots', 6, 3)
    styles = [(f'SUBTITLE {i} {row["time"]:.2f}s', asset / row['image']) for i, row in enumerate(subtitles, 1)]
    sheets += make_sheets([item for item in styles if item[1].is_file()], work, 'review-subtitles', 3, 2)
    cover = asset / 'cover.jpg'
    if cover.is_file():
        sheets.insert(0, cover)
    return sheets


def timeline(items, duration):
    rows = [item for item in (range_item(row, duration) for row in items) if item and item['title'].strip()]
    return sorted(rows, key=lambda item: item['start'])


def continuous_segments(items, duration):
    segments = []
    for row in timeline(items, duration):
        start = row['start'] if segments else 0
        if (segments and start - segments[-1]['start'] < .25) or start >= duration - .1:
            continue
        if segments:
            segments[-1]['end'] = start
        segments.append({**row, 'start': start, 'end': duration})
    return segments


def quote_item(item, quotes, source=None):
    selected = [quotes[key] for key in dict.fromkeys(item['ids']) if key in quotes and (not source or quotes[key]['source'] == source)]
    if not selected and not item['detail']:
        return None
    return {'type': item['type'], 'detail': item['detail'], 'quotes': sorted(selected, key=lambda row: row['start'])}


def review_result(response, result, transcript, captions, sound, note, has_cover):
    duration = result['duration']
    quotes = {row['id']: row for row in transcript + captions}
    points = list({item['title']: item for item in timeline(response['points'], duration)}.values())
    marks = [quote_item(item, quotes, 'speech') for item in response['copyMarks']]
    title = response['title']
    keywords = list(dict.fromkeys(key for key in title['keywords'] if key.strip() and key in note.get('title', '')))
    shots = {str(row['shot']): row for row in response['visualShots'] if 1 <= row['shot'] <= len(result['shots'])}
    subtitles = result.get('editing', {}).get('subtitles', [])
    styles = {str(row['sample']): row['detail'] for row in response['subtitleStyles'] if 1 <= row['sample'] <= len(subtitles)}
    sound['delivery'] = response['delivery'] if sound['voice'] else ''
    return {
        'segments': continuous_segments(response['segments'], duration), 'points': points,
        'density': round(len(points) * 60 / duration, 1), 'pacing': timeline(response['pacing'], duration),
        'hook': quote_item(response['hook'], quotes), 'cta': quote_item(response['cta'], quotes),
        'copyMarks': [item for item in marks if item and item['quotes']], 'transcript': transcript,
        'title': {**title, 'keywords': keywords} if note.get('title') else None,
        'cover': response['cover'] if has_cover else None,
        'visualShots': shots, 'subtitleStyles': styles, 'sound': sound,
        'comments': response['comments'] if note.get('comments') else '',
        'reuse': timeline(response['reuse'], duration),
    }


def analyze_review(source, asset, data_root, result, note, report):
    duration = result['duration']
    transcript, captions = transcript_evidence(result['shots'])
    with TemporaryDirectory(prefix='review-', dir=asset) as temp:
        work = Path(temp)
        report('正在复核画面与声音…')
        sound = (inspect_sound(source, data_root, work, duration, transcript) if result.get('has_audio') else
                 {'status': 'silent', 'voice': None, 'music': [], 'styles': [], 'events': []})
        subtitles = result.get('editing', {}).get('subtitles', [])
        images = visual_evidence(source, asset, work, result['shots'], subtitles)
        has_cover = (asset / 'cover.jpg').is_file()
        evidence = {
            'duration': duration, 'hasCoverImage': has_cover, 'baseHook': result.get('hook'),
            'shots': [{key: shot[key] for key in ('start', 'end', 'title', 'size', 'shotNote') if key in shot} for shot in result['shots']],
            'speech': transcript, 'screen': captions, 'subtitleSamples': subtitles, 'sound': sound,
            'note': {key: note[key] for key in ('title', 'description', 'tags', 'metrics', 'comments') if key in note},
        }
        prompt = Path(__file__).with_name('review-prompt.txt').read_text(encoding='utf-8')
        report('Codex 正在拆解结构、画面、声音和文案…')
        response = codex_json(work, data_root, 'review.schema.json', prompt + '\n\n' + json.dumps(evidence, ensure_ascii=False), images)
        return review_result(response, result, transcript, captions, sound, note, has_cover)
