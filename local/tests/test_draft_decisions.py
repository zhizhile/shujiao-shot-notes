import copy
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock
import unittest
from unittest.mock import Mock, patch

from test_draft_repair import make_output, pass_audit, payload
from draft import assemble_draft, generate_draft, reference_material
from draft_coverage import DraftCheckError, DraftStructureError
from draft_decisions import current_actions, make_decision
from server import Library, read_json, write_json


def reference_question(point):
    return {'pointIds': [point], 'reason': 'The original author had evidence. We do not have the new recording yet.',
            'options': [{'action': 'adapt', 'label': 'Use my own example'},
                        {'action': 'cite', 'label': 'Credit the original author'},
                        {'action': 'reference', 'label': 'Keep as reference only'}]}


class DraftDecisionTest(unittest.TestCase):
    def setUp(self):
        self.result = {'duration': 12, 'review': {
            'segments': [{'title': f'Part {i}', 'start': i * 4, 'end': i * 4 + 4} for i in range(3)],
            'points': [{'title': f'Point {i}', 'detail': 'Concrete result', 'start': i * 4, 'end': i * 4 + 1}
                       for i in range(3)],
        }}
        self.reference = reference_material('Reference', self.result, {})
        self.draft = {'messages': [{'role': 'user', 'text': 'I need my own tutorial.'}], 'text': 'Previous saved draft'}

    def ask(self, directory, point):
        answer = {'mode': 'need_material', 'approach': 'original', 'question': 'Which source should we use?',
                  'outline': ['The other sections are clear.'], 'decision': reference_question(point)}
        with patch('draft.codex_json', return_value=answer) as model:
            asked = generate_draft(directory, 'Reference', self.result, self.draft)
        self.assertEqual(asked['state'], 'question')
        self.assertNotIn('text', asked)
        self.assertEqual(model.call_count, 1)
        return asked

    def test_authorized_reference_only_remains_visible_without_requiring_a_script_excerpt(self):
        with TemporaryDirectory() as directory:
            directory = Path(directory)
            path = directory / 'draft.json'
            asked = self.ask(directory, 2)
            write_json(path, {**self.draft, **asked, 'revision': 8, 'input': ''})
            library = Library.__new__(Library)
            library.lock = Lock()
            library.draft_project = lambda key: key
            library.draft_path = lambda _project: path
            library.pool = Mock()
            with self.assertRaises(ValueError):
                library.save_draft({'id': 'x', 'revision': 8, 'decisionChoice': 'omitEverything'}, generate=True)
            self.assertEqual(read_json(path)['revision'], 8)
            selected = library.save_draft({'id': 'x', 'revision': 8, 'decisionChoice': 'reference'}, generate=True)
            self.assertEqual(selected['messages'][-1]['text'], 'Keep as reference only')
            self.assertEqual(selected['pointActions']['2']['action'], 'reference')
            self.assertEqual(selected['text'], 'Previous saved draft')
            self.assertIsNone(selected['pendingDecision'])
            library.pool.submit.assert_called_once()

            output = make_output(self.reference)
            output.update(approach='original', decision=None, minutes=0.05)
            output['sections'].pop(1)
            output['sections'][1]['fromPrevious'] = 'handoff 1.'

            def model(_work, _, schema, prompt, _images):
                data = payload(prompt)
                if schema == 'draft.schema.json':
                    self.assertEqual(data['pointActions']['2']['action'], 'reference')
                    return output
                self.assertEqual(schema, 'draft-audit.schema.json')
                self.assertEqual([point['id'] for point in data['points']], [1, 3])
                return pass_audit(data)

            with patch('draft.codex_json', side_effect=model):
                result = generate_draft(directory, 'Reference', self.result, selected)
            self.assertEqual([point['id'] for point in result['coverage']], [1, 2, 3])
            self.assertEqual(result['coverage'][1]['action'], 'reference')
            self.assertNotIn('excerpt', result['coverage'][1])
            self.assertNotIn('point 2', result['text'])

    def test_original_reorders_source_sections_but_cannot_drop_a_point(self):
        evidence = {part['id']: part for part in self.reference['parts']}
        points = self.reference['requirements']
        output = make_output(self.reference)
        output['sections'][1:3] = reversed(output['sections'][1:3])
        output['sections'][1]['fromPrevious'] = 'handoff 1.'
        output['sections'][2]['fromPrevious'] = 'handoff 3.'
        with self.assertRaises(DraftStructureError):
            assemble_draft(output, evidence, [], points)
        output['approach'] = 'original'
        accepted = assemble_draft(output, evidence, [], points)
        self.assertEqual([p['section'] for p in accepted['coverage']], [1, 3, 2])
        output['sections'][2]['coverage'] = []
        with self.assertRaises(DraftCheckError) as failure:
            assemble_draft(output, evidence, [], points)
        self.assertEqual(failure.exception.problems[0]['pointId'], 2)

    def test_no_unattributed_citation_or_reference_only_hook(self):
        evidence = {part['id']: part for part in self.reference['parts']}
        points = self.reference['requirements']
        output = make_output(self.reference)
        output['sections'][1]['coverage'][0].update(action='cite', effect='Demonstrates the result')
        with self.assertRaises(DraftCheckError):
            assemble_draft(output, evidence, [], points)
        hook_points = [{**points[0], 'hook': True}, *points[1:]]
        with self.assertRaises(ValueError):
            make_decision(reference_question(1), hook_points)

    @unittest.skipUnless(os.environ.get('SHOT_NOTES_REFERENCE_FIXTURE'), 'local project fixture not set')
    def test_real_reference_exposes_the_source_of_the_unverified_redaction_result(self):
        from json import loads
        self.result = loads(Path(os.environ['SHOT_NOTES_REFERENCE_FIXTURE']).read_text(encoding='utf-8'))
        with TemporaryDirectory() as directory:
            decision = self.ask(Path(directory), 54)['pendingDecision']
        self.assertEqual(decision['points'][0]['start'], 542.5)
        real_points = reference_material('Reference', self.result, {})['requirements']
        original_54 = next(p for p in real_points if p['id'] == 54)
        self.assertIn('309', original_54['detail'])
        actions = {'54': {'action': 'reference', 'key': decision['points'][0]['key']}}
        self.assertIn('54', current_actions({'pointActions': actions}, real_points))
        newer = copy.deepcopy(real_points)
        newer[53]['detail'] += ' Updated analysis.'
        self.assertNotIn('54', current_actions({'pointActions': actions}, newer))


if __name__ == '__main__':
    unittest.main()
