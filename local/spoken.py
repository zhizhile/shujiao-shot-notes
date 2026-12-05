import json
from pathlib import Path
from tempfile import TemporaryDirectory

from analysis import codex_json, frame_at, make_sheets
from review import timeline, transcript_evidence


def opening_evidence(result):
    speech, screen = transcript_evidence(result['shots'])
    early_speech = next((row for row in speech if row['start'] < 5), None)
    first = early_speech or next((row for row in screen if row['start'] < 3), None)
    opening = [{**row, 'end': min(3, row['end'])} for row in result['shots'] if row['start'] < 3]
    return first, opening


def spoken_result(response, result):
    first, opening = opening_evidence(result)
    duration = result['duration']
    shots = result['shots']
    unique = {row['shot']: row['type'] for row in response['broll'] if 1 <= row['shot'] <= len(shots)}
    broll = [{'shot': index, 'type': tag, 'start': shots[index-1]['start'], 'end': shots[index-1]['end']}
             for index, tag in sorted(unique.items())]
    reusable = timeline(response['reuse'], duration)[:3]
    if not reusable:
        reusable = result['review'].get('reuse', [])[:3]
    return {**response, 'first': first, 'opening': [{key: row[key] for key in ('start', 'end', 'title', 'size')} for row in opening],
            'usefulWindows': timeline(response['usefulWindows'], duration), 'rhythm': timeline(response['rhythm'], duration),
            'trust': {**response['trust'], 'anchors': timeline(response['trust']['anchors'], duration)},
            'broll': broll, 'brollEvery': round(duration / len(broll), 1) if broll else None,
            'coverStyles': list(dict.fromkeys(response['coverStyles'])) if result['review'].get('cover') else [],
            'reuse': reusable}


def opening_images(source, asset, rows):
    for index, row in enumerate(rows, 1):
        filename = f'opening-{index:02}.jpg'
        stamp = (row['start'] + row['end']) / 2
        frame_at(source, stamp, asset / filename, 480)
        row['image'] = filename


def analyze_spoken(source, asset, data_root, result, note):
    review = result['review']
    speech, captions = transcript_evidence(result['shots'])
    evidence = {
        'duration': result['duration'], 'speech': speech, 'screen': captions,
        'segments': review['segments'], 'points': review['points'], 'pacing': review['pacing'],
        'cover': review['cover'], 'titleAnalysis': review['title'], 'sound': review['sound'],
        'shots': [{key: row[key] for key in ('start', 'end', 'title', 'size', 'shotNote') if key in row}
                  for row in result['shots']],
        'visualShots': review['visualShots'], 'note': {key: note[key] for key in ('title', 'tags', 'description', 'comments') if key in note},
    }
    prompt = Path(__file__).with_name('spoken-prompt.txt').read_text(encoding='utf-8')
    with TemporaryDirectory(prefix='spoken-', dir=asset) as temp:
        work = Path(temp)
        frames = [(f'SHOT {i} {row["start"]:.2f}s', asset / row['image'])
                  for i, row in enumerate(result['shots'], 1) if (asset / row['image']).is_file()]
        images = make_sheets(frames, work, 'spoken-shots', 6, 3)
        response = codex_json(work, data_root, 'spoken.schema.json', prompt + '\n\n' + json.dumps(evidence, ensure_ascii=False), images)
        profile = spoken_result(response, result)
        opening_images(source, asset, profile['opening'])
        return profile
