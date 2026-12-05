import copy
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import draft


def make_output(reference):
    rows = []
    for source in reference['parts']:
        index = source['id']
        body, shots, coverage = [], [], []
        for point in reference['requirements']:
            if point['partId'] != index:
                continue
            excerpt = f'point {point["id"]} completed.'
            (body if point['channel'] == 'speech' else shots).append(excerpt)
            coverage.append({'pointId': point['id'], 'excerpt': excerpt})
        rows.append({'title': f'Part {index}', 'sourceIds': [index], 'coverage': coverage,
                     'fromPrevious': '' if index == 1 else f'handoff {index - 1}.',
                     'leadIn': '' if index == 1 else f'Continue from {index - 1}.',
                     'speech': ' '.join([*body, f'handoff {index}.']),
                     'shoot': ' '.join(shots), 'learned': ''})
    opening_moves = []
    line_count = len(reference['opening'])
    if line_count:
        opening_moves.append({'startLineId': 1, 'endLineId': 1, 'purpose': 'Hook', 'speech': rows[0]['speech']})
        if line_count > 1:
            opening_moves.append({'startLineId': 2, 'endLineId': line_count, 'purpose': 'Promise', 'speech': 'See the whole plan.'})
        rows[0]['speech'] = ''
    return {'mode': 'draft', 'minutes': 0.1, 'reference': 'Reference', 'openingMoves': opening_moves, 'sections': rows}


def payload(prompt):
    return json.loads(prompt.rsplit('\n\n', 1)[1])


def pass_audit(data):
    return {'checkedPointIds': [point['id'] for point in data['points']], 'problems': []}


def section_patch(row, index, **changes):
    return {'changes': [{'section': index, **{key: row[key] for key in
                        ('title', 'fromPrevious', 'leadIn', 'speech', 'shoot', 'coverage')}, **changes}],
            'openingMoves': []}


class DraftRepairTest(unittest.TestCase):
    def setUp(self):
        self.result = {'duration': 28, 'review': {
            'segments': [{'title': f'Part {index}', 'start': index * 4, 'end': index * 4 + 4} for index in range(7)],
            'points': [{'title': f'Point {index}', 'detail': 'A concrete detail', 'start': index * 4, 'end': index * 4 + 1}
                       for index in range(7)],
        }}
        self.reference = draft.reference_material('Example', self.result, {})
        self.original = make_output(self.reference)
        self.healthy = draft.assemble_draft(self.original, {part['id']: part for part in self.reference['parts']},
                                           self.reference['opening'], self.reference['requirements'])

    def generate(self, model, result=None):
        with TemporaryDirectory() as directory, patch.object(draft, 'codex_json', side_effect=model):
            return draft.generate_draft(Path(directory), 'Example', result or self.result,
                                        {'messages': [{'role': 'user', 'text': 'Write the whole draft.'}]})

    def test_only_reported_section_changes_and_neighbors_are_reaudited(self):
        stages = []
        workdirs = set()
        candidate = self.original['sections'][3]

        def model(work, _, schema, prompt, _images):
            self.assertNotIn(work, workdirs)
            workdirs.add(work)
            stages.append(schema)
            data = payload(prompt)
            if schema == 'draft.schema.json':
                return self.original
            if schema == 'draft-repair.schema.json':
                self.assertEqual([row['section'] for row in data['edits']], [4])
                self.assertEqual(data['edits'][0]['keepForFollowing'], 'handoff 4.')
                return section_patch(candidate, 4, speech=candidate['speech'] + ' Explain why this works.')
            audit = pass_audit(data)
            if len(stages) == 2:
                self.assertEqual(data['reviewSections'], list(range(1, 8)))
                audit['problems'] = [{'section': 4, 'pointId': 4, 'reason': 'The explanation is missing.'}]
            else:
                self.assertEqual(data['reviewSections'], [3, 4, 5])
                self.assertEqual([point['id'] for point in data['points']], [3, 4, 5])
                self.assertEqual([row['section'] for row in data['sections']], [1, 2, 3, 4, 5, 6])
            return audit

        saved = self.generate(model)
        self.assertEqual(stages, ['draft.schema.json', 'draft-audit.schema.json',
                                  'draft-repair.schema.json', 'draft-audit.schema.json'])
        self.assertEqual(saved['sections'], self.healthy['sections'])
        self.assertEqual(saved['coverage'], self.healthy['coverage'])
        self.assertEqual(saved['text'].replace(' Explain why this works.', ''), self.healthy['text'])

    def test_missing_point_repaired_before_audit_and_lost_handoff_keeps_neighbor_intact(self):
        broken = copy.deepcopy(self.original)
        broken['sections'][3]['coverage'] = []
        repair_count = 0

        def model(_work, _, schema, prompt, _images):
            nonlocal repair_count
            data = payload(prompt)
            if schema == 'draft.schema.json':
                return broken
            if schema == 'draft-audit.schema.json':
                self.assertEqual(data['reviewSections'], list(range(1, 8)))
                return pass_audit(data)
            repair_count += 1
            self.assertEqual([row['section'] for row in data['edits']], [4])
            self.assertEqual(data['problems'][0]['pointId'], 4 if repair_count == 1 else 0)
            row = self.original['sections'][3]
            if repair_count == 1:
                return section_patch(row, 4, speech='point 4 completed.')
            return section_patch(row, 4)

        self.assertEqual(self.generate(model)['text'], self.healthy['text'])
        self.assertEqual(repair_count, 2)

    def test_invalid_scope_and_incomplete_audit_do_not_produce_a_draft(self):
        def model(_work, _, schema, prompt, _images):
            if schema == 'draft.schema.json':
                return self.original
            self.assertEqual(schema, 'draft-audit.schema.json')
            return {'checkedPointIds': [], 'problems': []}

        with self.assertRaises(ValueError):
            self.generate(model)

        def out_of_scope(_work, _, schema, prompt, _images):
            if schema == 'draft.schema.json':
                return self.original
            if schema == 'draft-audit.schema.json':
                return {**pass_audit(payload(prompt)), 'problems': [{'pointId': 4, 'section': 4, 'reason': 'Fix.'}]}
            return section_patch(self.original['sections'][4], 5)

        with self.assertRaises(ValueError):
            self.generate(out_of_scope)

    @unittest.skipUnless(os.environ.get('SHOT_NOTES_REFERENCE_FIXTURE'), 'local project fixture not set')
    def test_real_reference_order_failure_uses_local_repair(self):
        result = json.loads(Path(os.environ['SHOT_NOTES_REFERENCE_FIXTURE']).read_text(encoding='utf-8'))
        reference = draft.reference_material('Codex tutorial', result, {})
        self.assertEqual((len(reference['parts']), len(reference['requirements'])), (18, 200))
        original = make_output(reference)
        broken = copy.deepcopy(original)
        index = 14
        row = broken['sections'][index - 1]
        first, second = 'point 158 completed.', 'point 160 completed.'
        self.assertLess(row['speech'].index(first), row['speech'].index(second))
        row['speech'] = row['speech'].replace(first, '#swap#').replace(second, first).replace('#swap#', second)
        stages = []

        def model(_work, _, schema, prompt, _images):
            stages.append(schema)
            data = payload(prompt)
            if schema == 'draft.schema.json':
                return broken
            if schema == 'draft-repair.schema.json':
                self.assertEqual([row['section'] for row in data['edits']], [index])
                self.assertIn(160, [problem['pointId'] for problem in data['problems']])
                return section_patch(original['sections'][index - 1], index)
            self.assertEqual(len(data['points']), 200)
            return pass_audit(data)

        saved = self.generate(model, result=result)
        self.assertEqual(stages, ['draft.schema.json', 'draft-repair.schema.json', 'draft-audit.schema.json'])
        self.assertEqual(len(saved['coverage']), 200)


if __name__ == '__main__':
    unittest.main()
