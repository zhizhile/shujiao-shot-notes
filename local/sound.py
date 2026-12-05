from collections import Counter
import re

from analysis import audio_samples, sherpa_module, voice_activity


STYLES = {
    140: '吉他', 151: '尤克里里', 153: '钢琴', 154: '电钢琴', 158: '合成器', 161: '打击乐',
    180: '木琴', 184: '管弦乐', 190: '弦乐', 216: '流行', 217: '嘻哈', 219: '摇滚',
    230: '摇摆', 235: '爵士', 237: '古典', 239: '电子乐', 245: '电子舞曲',
}
SOUND_EVENTS = {
    63: '掌声', 69: '人群声', 205: '铃音', 300: '交通声', 356: '门铃', 434: '爆点声',
    459: '掠过声', 460: '撞击声', 467: '拍击声', 481: '提示音', 483: '叮声',
    491: '点击声', 504: '音效',
}


def merge_intervals(rows):
    merged = []
    for row in rows:
        if merged and row['start'] <= merged[-1]['end'] + .02:
            merged[-1]['end'] = max(merged[-1]['end'], row['end'])
        else:
            merged.append(row.copy())
    return merged


def sound_tags(samples, side, data_root, sherpa):
    import numpy as np

    root = data_root / 'tools' / 'audio-tags'
    model, labels = root / 'model.int8.onnx', root / 'class_labels_indices.csv'
    if not (model.is_file() and labels.is_file()):
        return {'status': 'unavailable', 'music': [], 'styles': [], 'events': []}
    config = sherpa.AudioTaggingConfig(
        model=sherpa.AudioTaggingModelConfig(zipformer=sherpa.OfflineZipformerAudioTaggingModelConfig(str(model)), num_threads=2),
        labels=str(labels), top_k=18,
    )
    tagger = sherpa.AudioTagging(config)

    def classify(chunk):
        stream = tagger.create_stream()
        stream.accept_waveform(16000, chunk)
        return {item.index: item.prob for item in tagger.compute(stream)}

    window, step = 64000, 24000
    duration = len(samples) / 16000
    music, style_counts, events = [], Counter(), {}
    for center in range(step // 2, len(samples) + step // 2, step):
        start, end = max(0, center - window // 2), min(len(samples), center + window // 2)
        chunk = samples[start:end]
        if len(chunk) < 6400:
            continue
        hits = classify(chunk)
        side_chunk = side[start:end]
        rms = float(np.sqrt(np.mean(side_chunk ** 2)))
        # Stereo differences can reveal music masked by centered speech in the mix.
        side_hits = classify(side_chunk * min(5, .06 / rms)) if rms >= .002 else {}
        side_music = side_hits.get(137, 0) >= .65 and side_hits.get(0, 0) < .55
        interval = {'start': round((center - step // 2) / 16000, 2), 'end': round(min(duration, (center + step // 2) / 16000), 2)}
        styles = [label for index, label in STYLES.items() if max(hits.get(index, 0), side_hits.get(index, 0) if side_music else 0) >= .28]
        if hits.get(137, 0) >= .40 or side_music or styles:
            music.append(interval)
            style_counts.update(styles)
        for index, label in SOUND_EVENTS.items():
            if hits.get(index, 0) >= .25:
                events.setdefault(label, []).append(interval)
    return {'status': 'ready', 'music': merge_intervals(music),
            'styles': [label for label, count in style_counts.most_common(4) if count >= 2],
            'events': sorted((dict(row, title=label) for label, ranges in events.items() for row in merge_intervals(ranges)),
                             key=lambda row: row['start'])}


def inspect_sound(source, data_root, work, duration, transcript):
    stereo = audio_samples(source, work, channels=2).reshape(-1, 2)
    if not len(stereo):
        return {'status': 'silent', 'music': [], 'events': [], 'styles': [], 'voice': None}
    samples = stereo.mean(axis=1)
    side = (stereo[:, 0] - stereo[:, 1]) * .5
    sherpa = sherpa_module(data_root)
    spans = voice_activity(samples, data_root, sherpa)
    voiced = sum(end - start for start, end in spans) / 16000
    units = sum(len(re.findall(r'[\u3400-\u9fff]|[a-zA-Z0-9]+', row['text'].replace('〔待核对〕', ''))) for row in transcript)
    pauses = [{'start': round(end / 16000, 2), 'end': round(min(duration, start / 16000), 2)}
              for (_, end), (start, _) in zip(spans, spans[1:]) if start - end >= .6 * 16000]
    analysis = sound_tags(samples, side, data_root, sherpa)
    analysis['voice'] = {'seconds': round(voiced, 1), 'rate': round(units * 60 / voiced) if units else None,
                         'pauses': pauses} if voiced > 0 else None
    return analysis
