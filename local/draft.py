from bisect import bisect_left
import json
import re
from tempfile import TemporaryDirectory, mkdtemp
from pathlib import Path

from analysis import codex_json
from draft_coverage import (DraftCheckError, DraftStructureError, audit_meaning, collect_coverage,
                            draft_problem, reference_requirements, validate_section_order)
from draft_decisions import current_actions, make_decision, separate_points


def as_conversation(draft):
    if 'messages' in draft:
        return draft
    messages = []
    state, task = draft.get('state'), draft.get('task')
    brief, answer = draft.get('brief', ''), draft.get('answer', '')
    question = draft.get('question', '')
    pending_question = state in ('question', 'outline') or (task == 'answer' and state in ('working', 'failed'))
    brief_after_interview = task == 'brief' and answer.strip() and state not in ('question', 'outline')
    if state and brief.strip() and not brief_after_interview:
        messages.append({'role': 'user', 'text': brief})
    if question and (pending_question or answer.strip()):
        messages.append({'role': 'assistant', 'text': question, 'outline': draft.get('outline', [])})
    unsent_answer = state == 'question'
    if answer.strip() and not unsent_answer:
        messages.append({'role': 'user', 'text': answer})
    if state and brief.strip() and brief_after_interview:
        messages.append({'role': 'user', 'text': brief})
    return {**draft, 'messages': messages, 'question': question if pending_question else '',
            'input': brief if not state else answer if unsent_answer else ''}


def draft_model(work, data_root, schema, prompt, images):
    # The CLI uses fixed filenames; isolate attempts so a stale response cannot pass a later check.
    attempt = Path(mkdtemp(prefix=schema.split('.')[0] + '-', dir=work))
    return codex_json(attempt, data_root, schema, prompt, images)


def generate_draft(data_root, title, result, draft, *, source=None):
    messages = draft['messages']
    question = draft.get('question', '')
    history = messages if len(messages) <= 24 else [messages[0], *messages[-23:]]
    reference = reference_material(title, result, source or {})
    actions = current_actions(draft, reference['requirements'])
    active_points, reference_only = separate_points(reference['requirements'], actions)
    context = {
        'reference': reference,
        'conversation': history,
        'pointActions': {key: {name: row[name] for name in ('action', 'answer', 'reason')} for key, row in actions.items()},
        'pendingDecision': draft.get('pendingDecision'),
        'previousApproach': draft.get('approach'),
        'currentDraft': draft.get('text', ''),
        'recordedMinutes': draft.get('minutes'),
    }
    prompt = Path(__file__).with_name('draft-prompt.txt').read_text(encoding='utf-8')
    evidence = {row['id']: row for row in reference['parts']}
    with TemporaryDirectory(prefix='script-', dir=data_root, ignore_cleanup_errors=True) as temp:
        work = Path(temp)
        payload = json.dumps(context, ensure_ascii=False, separators=(',', ':'))
        for attempt in range(2):
            output = draft_model(work, data_root, 'draft.schema.json', prompt + '\n\n' + payload, ())
            if output['mode'] != 'draft' or output.get('decision'):
                if attempt:
                    if output.get('decision'):
                        break
                    raise ValueError('上一份稿子的原片段落映射无效，重试没有返回完整新稿。')
                break
            try:
                validated = review_and_repair(work, data_root, output, context, evidence, active_points, actions)
                validated['coverage'] = sorted([*validated['coverage'], *reference_only], key=lambda point: point['id'])
                return {**validated, 'pendingDecision': None, 'approach': output.get('approach', 'faithful')}
            except DraftStructureError as exc:
                if attempt:
                    raise
                prompt += ('\n上一版的原片段落映射不可用。请按本次写法重新搭建全稿：' + str(exc))
    if output.get('decision'):
        pending = make_decision(output['decision'], reference['requirements'])
        new_question = output['question'].strip()
        if not 0 < len(new_question) <= 300:
            raise ValueError('写稿返回的取舍问题缺少要问作者的正文。')
        return {'state': 'question', 'question': new_question, 'pendingDecision': pending,
                'messages': [*messages, {'role': 'assistant', 'text': new_question,
                                        'outline': [item.strip()[:180] for item in output['outline'][:4] if item.strip()]}]}
    if output['mode'] == 'need_material':
        new_question = output['question'].strip()
        outline = [item.strip()[:180] for item in output['outline'][:4] if item.strip()]
        if len(new_question) > 300 or (not new_question and not outline):
            raise ValueError('Codex 返回的追问或提纲不完整，请重试。')
        repeated = bool(new_question and new_question == question)
        return {'state': 'outline' if repeated or not new_question else 'question', 'question': new_question,
                'pendingDecision': None,
                'messages': [*messages, {'role': 'assistant', 'text': new_question if not repeated or not outline else '', 'outline': outline}]}
    text = output['text'].strip()
    if not 0 < len(text) <= 4000:
        raise ValueError('Codex 返回的回复长度无效，请重试。')
    return {'state': 'reply', 'messages': [*messages, {'role': 'assistant', 'text': text}]}


def review_and_repair(work, data_root, output, context, evidence, active_points, actions):
    reference = context['reference']
    scope = None
    last_edit = set()
    for attempt in range(3):
        try:
            validated = assemble_draft(output, evidence, reference['opening'], active_points, last_edit=last_edit,
                                       actions=actions, all_requirements=reference['requirements'])
        except DraftCheckError as exc:
            failure = exc
        else:
            try:
                audit_meaning(draft_model, work, data_root, validated, targets=scope,
                              conversation=context['conversation'], approach=output.get('approach', 'faithful'))
            except DraftCheckError as exc:
                failure = exc
                scope = set()
            else:
                validated.pop('paragraphs')
                return validated
        if attempt == 2:
            raise failure
        output = repair_sections(work, data_root, output, context, evidence, failure, active_points=active_points)
        last_edit = failure.sections
        if scope is not None:
            scope.update(last_edit)


def repair_sections(work, data_root, output, context, evidence, failure, *, active_points=None):
    targets = failure.sections
    rows = output['sections']
    reference = context['reference']
    source_ids = {part for index in targets for part in rows[index - 1]['sourceIds']}
    locked = {item['pointId'] for index, row in enumerate(rows, 1) if index not in targets
              for item in row['coverage']}
    # When a broken segment duplicated a locked point, only the locked copy can survive.
    points = [point for point in (reference['requirements'] if active_points is None else active_points)
              if point['partId'] in source_ids and point['id'] not in locked]
    edits = []
    for index in sorted(targets):
        before = rows[index - 2] if index > 1 else None
        after = rows[index] if index < len(rows) else None
        if index == 2:
            before = {**before, 'openingMoves': output['openingMoves']}
        edits.append({'section': index, 'current': rows[index - 1],
                      'previous': before, 'following': after,
                      'keepForFollowing': after['fromPrevious'].strip() if after and index + 1 not in targets else ''})
    payload = {'conversation': context['conversation'], 'referenceTitle': reference['title'],
               'approach': output.get('approach', 'faithful'), 'pointActions': context.get('pointActions', {}),
               'targetMinutes': output['minutes'], 'opening': reference['opening'] if 1 in targets else [],
               'openingMoves': output['openingMoves'] if 1 in targets else [],
               'parts': [evidence[key] for key in sorted(source_ids)], 'points': points,
               'problems': failure.problems, 'edits': edits}
    prompt = Path(__file__).with_name('draft-repair-prompt.txt').read_text(encoding='utf-8')
    patch = draft_model(work, data_root, 'draft-repair.schema.json',
                        prompt + '\n\n' + json.dumps(payload, ensure_ascii=False, separators=(',', ':')), ())
    changes = patch['changes']
    keys = {row['section'] for row in changes}
    if keys != targets or len(changes) != len(targets) or (1 not in targets and patch['openingMoves']):
        raise ValueError('局部修稿返回了未指定的段落，未覆盖原稿。')
    rows = list(rows)
    editable = ('title', 'fromPrevious', 'leadIn', 'speech', 'shoot', 'coverage')
    for row in changes:
        index = row['section'] - 1
        rows[index] = {**rows[index], **{key: row[key] for key in editable}}
    return {**output, 'sections': rows, 'openingMoves': patch['openingMoves'] if 1 in targets else output['openingMoves']}


def reference_material(title, result, source):
    review = result.get('review') or {}
    spoken = result.get('spoken') or {}
    shots = result.get('shots') or []
    lines = sorted(review.get('transcript') or [line for shot in shots for line in shot.get('lines', [])],
                   key=lambda row: row['start'])
    starts = [row['start'] for row in lines]
    duration = result.get('duration', 0)
    parts = review.get('segments') or result.get('observations') or shots or [
        {'start': 0, 'end': duration, 'title': '开场'}]
    points = review.get('points', [])
    enriched = []
    for index, part in enumerate(parts):
        start, end = part['start'], part['end']
        selected_points = [row for row in points if start <= row['start'] < end]
        left, right = bisect_left(starts, start), bisect_left(starts, end)
        excerpt = set(range(left, right)) if duration <= 240 or index == 0 else set(range(left, min(left + 4, right)))
        if duration > 240 and index:
            excerpt.update(range(max(left, right - 3), right))
            for row in selected_points:
                anchor = bisect_left(starts, row['start'], left, right)
                excerpt.update(range(max(left, anchor - 1), min(right, anchor + 1)))
        visuals = [row for row in shots if start <= row['start'] < end]
        enriched.append({
            'id': index + 1, 'start': start, 'end': end, 'title': part['title'],
            'detail': part.get('detail', part.get('shotNote', '')),
            'spokenLines': [{'time': lines[i]['start'], 'text': lines[i]['text']} for i in sorted(excerpt)],
            'points': selected_points,
            'visuals': [{'time': row['start'], 'title': row['title'], 'detail': row.get('shotNote', '')}
                        for row in visuals[:6]],
        })
    note = source.get('note') or {}
    opening_end = min(duration, 90, parts[0]['end']) if review.get('segments') else min(duration, 30)
    opening = [row for row in lines if row['start'] < opening_end and row.get('source', 'speech') == 'speech']
    return {
        'title': title, 'durationSeconds': duration, 'hook': review.get('hook') or result.get('hook'),
        'structure': spoken.get('structureName'), 'delivery': (review.get('sound') or {}).get('delivery'),
        'opening': [{'lineId': index, 'start': row['start'], 'end': row.get('end', opening_end), 'text': row['text']}
                    for index, row in enumerate(opening, 1)],
        'parts': enriched, 'requirements': reference_requirements(result, enriched),
        'noteDescription': note.get('description', ''),
    }


def assemble_opening(moves, opening):
    if not opening:
        if moves:
            raise ValueError('原片缺少可引用的开场口播，请直接写第一段，不要补造原句。')
        return []

    result = []
    next_id = 1
    for move in moves:
        first, last = move['startLineId'], move['endLineId']
        speech, purpose = move['speech'].strip(), move['purpose'].strip()
        if first != next_id or not first <= last <= len(opening) or not speech or not purpose:
            raise ValueError('开头对应关系须按原片原句连续覆盖，每组写清作用和可念的新句。')
        lines = opening[first-1:last]
        result.append({'start': lines[0]['start'], 'end': lines[-1]['end'], 'title': purpose,
                       'original': ''.join(line['text'] for line in lines), 'speech': speech})
        next_id = last + 1
    if next_id != len(opening) + 1 or (len(opening) >= 5 and len(result) < 2):
        raise ValueError('开头还没覆盖原片的完整开场，先按作用分组，再逐组改写。')
    return result


def assemble_draft(output, evidence, opening, requirements, *, last_edit=(), actions=None, all_requirements=None):
    original = output.get('approach') == 'original'
    active_parts = {point['partId'] for point in requirements}
    excluded_parts = {point['partId'] for point in (all_requirements or ())} - active_parts - {1}
    validate_section_order(output['sections'], evidence, original=original, active_parts=active_parts,
                           excluded_parts=excluded_parts)
    try:
        opening_moves = assemble_opening(output['openingMoves'], opening)
    except ValueError as exc:
        raise DraftCheckError([draft_problem(1, str(exc))]) from exc
    sections, paragraphs = [], []
    for index, row in enumerate(output['sections']):
        speech, title = row['speech'].strip(), row['title'].strip()
        lead_in = row['leadIn'].strip()
        from_previous = row['fromPrevious'].strip()
        ids = list(dict.fromkeys(row['sourceIds']))
        if index == 0:
            if lead_in or from_previous or 1 not in ids or (opening_moves and speech):
                raise DraftCheckError([draft_problem(1, '第一段应引用原片开场。已有开头对照时，由对照里的新句直接拼成第一段。')])
            if opening_moves:
                speech = ' '.join(move['speech'] for move in opening_moves)
        else:
            if not lead_in or not speech or not from_previous:
                raise DraftCheckError([draft_problem(index + 1, f'「{title}」缺少承接句、正文或上段原句。')])
            if from_previous not in paragraphs[-1]:
                if index in last_edit and index + 1 not in last_edit:
                    raise DraftCheckError([draft_problem(index, f'修稿丢掉了下一段使用的承接词：{from_previous}')])
                raise DraftCheckError([draft_problem(index + 1, f'「{title}」没有引用上一段实际念过的话。')])
            speech = f'{lead_in} {speech}'
        if not speech or not title or (not ids and not original) or any(key not in evidence for key in ids):
            raise DraftCheckError([draft_problem(index + 1, '每段必须有完整口播、段名，以及有效的原片段落编号。')])
        when = [evidence[key] for key in ids]
        sections.append({
            'title': title, 'learned': row['learned'].strip(), 'shoot': row['shoot'].strip(), 'leadIn': lead_in,
            'fromPrevious': from_previous,
            'sources': [{key: part[key] for key in ('start', 'end', 'title')} for part in when if part['end'] > part['start']],
        })
        paragraphs.append(speech)
    text = '\n\n'.join(paragraphs)
    if not 0 < len(text) <= 15000:
        raise ValueError('Codex 返回的口播稿长度无效，请重试。')
    minutes = output['minutes']
    # Count Chinese syllables and spoken Latin words, rather than punctuation.
    units = len(re.findall(r'[\u3400-\u9fff]|[a-zA-Z0-9]+', text))
    if minutes <= 0 or units < minutes * 175:
        if minutes > 0 and last_edit:
            raise DraftCheckError([draft_problem(index, f'修稿后全稿仅 {units} 字词量，撑不到 {minutes:g} 分钟；'
                                                 '请讲清本段原有步骤、例子和结果。') for index in sorted(last_edit)])
        raise ValueError(f'本稿仅 {units} 字词量，无法支撑 {minutes:g} 分钟。请按这一时长展开关键例子和实操。')
    coverage = collect_coverage(output['sections'], paragraphs, requirements, opening_moves,
                                original=original, actions=actions)
    return {'state': 'ready', 'question': '', 'text': text, 'minutes': minutes,
            'reference': output['reference'].strip()[:500], 'sections': sections, 'opening': opening_moves,
            'coverage': coverage, 'paragraphs': paragraphs}
