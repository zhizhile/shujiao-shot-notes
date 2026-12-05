from hashlib import sha256
import json


CHOICE_ACTIONS = ('adapt', 'cite', 'reference')


def point_key(point):
    return sha256(json.dumps(point, sort_keys=True).encode('utf-8')).hexdigest()


def current_actions(draft, requirements):
    actions = draft.get('pointActions') or {}
    return {str(point['id']): choice for point in requirements
            if (choice := actions.get(str(point['id']))) and choice['key'] == point_key(point)}


def make_decision(raw, requirements):
    points = {point['id']: point for point in requirements}
    ids = raw['pointIds']
    reason = raw['reason'].strip()
    options = [{'action': row['action'], 'label': row['label'].strip()} for row in raw['options']]
    actions = {row['action'] for row in options}
    if (not ids or len(ids) != len(set(ids)) or any(key not in points for key in ids)
            or not reason or len(reason) > 300 or not 2 <= len(options) <= 3
            or len(actions) != len(options) or not actions.issubset(CHOICE_ACTIONS)
            or len({row['label'] for row in options}) != len(options)
            or any(not 0 < len(row['label']) <= 80 for row in options)):
        raise ValueError('请重试，写稿返回的取舍问题不完整。')
    if 'reference' in actions and any(points[key]['hook'] for key in ids):
        raise ValueError('前三秒钩子需保留它的作用，请重新给出改写或引用方案。')
    return {'pointIds': ids, 'reason': reason, 'options': options,
            'points': [{**{key: points[index][key] for key in ('id', 'title', 'start', 'end')},
                        'key': point_key(points[index])} for index in ids]}


def resolve_decision(draft, choice):
    pending = draft.get('pendingDecision') or {}
    option = next((row for row in pending.get('options', ()) if row['action'] == choice), None)
    if not option:
        raise ValueError('这道取舍题已更新，请查看最新问题。')
    question = draft.get('question', '')
    actions = dict(draft.get('pointActions') or {})
    for point in pending['points']:
        actions[str(point['id'])] = {'action': choice, 'reason': pending['reason'], 'key': point['key'],
                                     'answer': option['label'], 'question': question}
    draft.update(pointActions=actions, pendingDecision=None, question='')
    return option['label']


def separate_points(requirements, actions):
    active, reference = [], []
    for point in requirements:
        choice = actions.get(str(point['id'])) or {}
        if choice.get('action') == 'reference' and not point['hook']:
            reference.append({**point, 'action': 'reference', 'effect': choice['reason'], 'answer': choice['answer']})
        else:
            active.append(point)
    return active, reference
