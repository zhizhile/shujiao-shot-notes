from bisect import bisect_right
import json
from pathlib import Path
import re


class DraftStructureError(ValueError):
    """The reference-to-draft map is unusable; there is no safe local repair."""


class DraftCheckError(ValueError):
    def __init__(self, problems):
        self.problems = problems
        self.sections = {item['section'] for item in problems}
        descriptions = [f'第 {item["section"]} 段（要点 {item["pointId"]}）{item["reason"]}' for item in problems]
        super().__init__('口播复核未通过：' + '；'.join(descriptions))


def draft_problem(section, reason, point_id=0):
    return {'section': section, 'pointId': point_id, 'reason': reason}


def reference_requirements(result, parts):
    review = result.get('review') or {}
    spoken = result.get('spoken') or {}
    starts = [part['start'] for part in parts]
    end_of_video = result.get('duration', 0)
    rows = []
    seen = set()

    def add(kind, channel, title, detail, start, end, original='', *, hook=False):
        title, detail, original = title.strip(), detail.strip(), original.strip()
        if not detail and not original:
            return
        start = min(max(0, start), end_of_video)
        end = min(max(start, end), end_of_video)
        key = (kind, channel, start, end, title, detail, original)
        if key in seen:
            return
        seen.add(key)
        part_index = max(0, bisect_right(starts, start) - 1)
        rows.append({'kind': kind, 'channel': channel, 'title': title, 'detail': detail,
                     'start': start, 'end': end, 'original': original, 'partId': parts[part_index]['id'], 'hook': hook})

    def add_timeline(items, kind, channel):
        for item in items or []:
            start = item['start']
            add(kind, channel, item.get('title', kind), item.get('detail', ''), start, item.get('end', start))

    def add_marks(marks, kind):
        for mark in marks:
            if not mark:
                continue
            for quote in mark.get('quotes', []):
                start = quote['start']
                add(kind, 'shot' if quote.get('source') == 'screen' else 'speech', mark.get('type', kind),
                    mark.get('detail', ''), start, quote.get('end', start), quote.get('text', ''))

    hook = review.get('hook') or result.get('hook') or {}
    if hook:
        quotes = hook.get('quotes') or []
        speech_quotes = [q['text'] for q in quotes if q.get('source') != 'screen' and q['start'] < 3]
        verbal_hook = bool(speech_quotes or hook.get('text') or any(
            row['start'] < 3 and row.get('source', 'speech') == 'speech' for row in (review.get('transcript') or [])))
        add('前三秒钩子', 'speech' if verbal_hook else 'shot', hook.get('type', '开场钩子'),
            hook.get('detail') or hook.get('why', ''), 0, min(3, end_of_video),
            ' '.join(speech_quotes) or hook.get('text', ''), hook=True)
        for quote in quotes:
            if quote.get('source') == 'screen' and quote['start'] < 3:
                add('开场画面', 'shot', '开场屏幕文字', '', quote['start'], quote.get('end', 3), quote.get('text', ''))
    for frame in spoken.get('opening') or []:
        add('开场画面', 'shot', frame.get('title', '前三秒画面'), frame.get('size') or '保留开场画面的叙事作用',
            frame['start'], frame.get('end', 3))
    if spoken.get('hookReason'):
        add('开场如何推进', 'speech', spoken.get('hook') or '开场承诺', spoken['hookReason'], 0, parts[0]['end'])
    add_timeline(review.get('points'), '有效信息点', 'speech')
    add_marks(review.get('copyMarks') or [], '原句及其作用')
    add_marks([review.get('cta')], '行动引导')
    add_timeline(spoken.get('usefulWindows'), '可复用讲法', 'speech')
    add_timeline((spoken.get('trust') or {}).get('anchors'), '建立可信度', 'speech')
    add_timeline(result.get('observations'), '镜头叙事观察', 'shot')
    add_timeline(review.get('pacing'), '叙事节奏', 'shot')
    add_timeline(spoken.get('rhythm'), '剪辑节奏', 'shot')
    add_timeline(review.get('reuse'), '可复用结构', 'shot')
    add_timeline(spoken.get('reuse'), '可复用结构', 'shot')
    return [{**row, 'id': index} for index, row in enumerate(sorted(rows, key=lambda row: row['start']), 1)]


def validate_section_order(sections, parts, *, original=False, active_parts=(), excluded_parts=()):
    if not sections or 1 not in sections[0]['sourceIds']:
        raise DraftStructureError('第一段需关联原片开头。')
    last = 0
    seen = set()
    for section in sections:
        ids = section['sourceIds']
        if (not ids and not original) or any(part_id not in parts for part_id in ids):
            raise DraftStructureError('每段都需要原片段落编号。')
        if not original:
            if ids != list(range(ids[0], ids[-1] + 1)) or ids[0] < last:
                raise DraftStructureError(f'「{section["title"]}」跳过、倒回或跨接了不相邻的原片段落。')
            last = ids[-1]
        seen.update(ids)
    required = set(active_parts) if original else set(parts) - set(excluded_parts)
    missing = [part['title'] for key, part in parts.items() if key in required - seen]
    if missing:
        raise DraftStructureError('缺少原片段落：' + '、'.join(missing))


def collect_coverage(sections, paragraphs, requirements, opening, *, original=False, actions=None):
    actions = actions or {}
    expected = {point['id']: point for point in requirements}
    covered = {}
    reported = set()
    speech_positions = {}
    problems = []
    for index, (section, paragraph) in enumerate(zip(sections, paragraphs)):
        for item in section['coverage']:
            key, excerpt = item['pointId'], item['excerpt'].strip()
            point = expected.get(key)
            if point is None or key in covered or point['partId'] not in section['sourceIds']:
                problems.append(draft_problem(index + 1, '要点不存在、重复，或放在了不对应的原片段。', key))
                continue
            reported.add(key)
            is_speech = point['channel'] == 'speech'
            target = paragraph if is_speech else section['shoot']
            if not excerpt or excerpt not in target or len(re.findall(r'[\w]', excerpt)) < min(3, len(target.strip())):
                problems.append(draft_problem(index + 1, '没有引用新稿或后期说明中的实际句子。', key))
                continue
            action = item.get('action', 'adapt')
            effect = item.get('effect', '').strip()
            approved = actions.get(str(key), {}).get('action')
            if (action not in ('adapt', 'cite') or (approved and approved != action)
                    or ('effect' in item and not effect)):
                problems.append(draft_problem(index + 1, '改写方式与作者的选择不符，或没写清这个点在新稿里的作用。', key))
                continue
            if action == 'cite' and not re.search(r'原(?:作者|片|视频|教程)|引用|来源|source|original', excerpt, re.I):
                problems.append(draft_problem(index + 1, '引用原片须在这条台词或画面中明确标明来源。', key))
                continue
            if point['hook']:
                first_line = opening[0]['speech'] if is_speech and opening else target
                first_sentence = re.split(r'(?<=[。！？!?])|(?<=\.)(?=\s|$)', first_line, maxsplit=1)[0]
                if index != 0 or excerpt not in first_sentence:
                    problems.append(draft_problem(index + 1, '前三秒钩子没有落在开场第一句口播或第一条画面。', key))
                    if index != 0:
                        problems.append(draft_problem(1, '原片前三秒的钩子应在这里兑现。', key))
                    continue
            covered[key] = {**point, 'excerpt': excerpt, 'section': index + 1, 'action': action, 'effect': effect}
            if is_speech and point['kind'] == '有效信息点':
                speech_positions[key] = (index, paragraph.index(excerpt))
    for key, point in expected.items():
        if key not in reported:
            index = next(i for i, section in enumerate(sections, 1) if point['partId'] in section['sourceIds'])
            problems.append(draft_problem(index, f'漏掉原片已标注点「{point["title"]}」。', key))
    previous = []
    for key, point in (expected.items() if not original else ()):
        if key not in speech_positions:
            continue
        for old in previous:
            if old['end'] <= point['start'] and speech_positions[old['id']] > speech_positions[key]:
                old_section, section = covered[old['id']]['section'], covered[key]['section']
                problems.append(draft_problem(section, f'应先讲要点 {old["id"]}，再讲本点，避免倒回。', key))
                if old_section != section:
                    problems.append(draft_problem(old_section, f'本点应在要点 {key} 之前交代。', old['id']))
                break
        previous.append(point)
    if problems:
        raise DraftCheckError(problems)
    return [covered[key] for key in expected]


def neighbors(targets, count):
    return {index + delta for index in targets for delta in (-1, 0, 1) if 1 <= index + delta <= count}


def audit_meaning(codex_json, work, data_root, result, *, targets=None, conversation=(), approach='faithful'):
    count = len(result['sections'])
    # Changing the opening can change what the entire video promises to deliver.
    checked_sections = set(range(1, count + 1)) if targets is None or 1 in targets else neighbors(targets, count)
    context = neighbors(checked_sections, count)
    coverage = [point for point in result['coverage'] if point['section'] in checked_sections]
    paragraphs = result['paragraphs']
    payload = {
        'reviewSections': sorted(checked_sections),
        'sections': [{'section': index, 'speech': paragraphs[index - 1], **result['sections'][index - 1]}
                     for index in sorted(context | {1})],
        'points': coverage,
        'approach': approach,
        'authorMessages': [item['text'] for item in conversation if item['role'] == 'user'],
    }
    prompt = Path(__file__).with_name('draft-audit-prompt.txt').read_text(encoding='utf-8')
    checked = codex_json(work, data_root, 'draft-audit.schema.json', prompt + '\n\n' + json.dumps(payload, ensure_ascii=False), ())
    expected = {point['id']: point['section'] for point in coverage}
    if set(checked['checkedPointIds']) != set(expected) or len(checked['checkedPointIds']) != len(expected):
        raise ValueError('复核没有逐项返回本轮应核的所有要点，不能保存草稿。')
    problems = checked['problems']
    if any(item['section'] not in checked_sections or not item['reason'].strip() or (
            item['pointId'] and expected.get(item['pointId']) != item['section']) for item in problems):
        raise ValueError('复核报告的要点或段落编号无效，不能保存草稿。')
    if problems:
        raise DraftCheckError(problems)
