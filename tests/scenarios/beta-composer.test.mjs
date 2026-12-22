import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  deriveComposerGateState, FAST_FORWARD_OPTIONS, getSuggestedActions, isSafeComposerEnterSubmit, submissionType
} from '../../frontend/src/play/composerRules.ts';

const gate = {
  scene: { location_label: '永定门外' },
  turn_phase: 'committed',
  current_turn_id: 'gate',
  response_point: 'free_action',
  allowed_commands: ['player_action', 'ooc_question', 'fast_forward']
};
test('only the exact prelude command enters the story, on both layouts', () => {
  for (const compact of [true, false]) {
    const guide = { ...gate, intro_pending: true, allowed_commands: ['confirm_intro', 'ooc_question'] };
    const intro = deriveComposerGateState(guide, 'action', '', compact);
    assert.equal(intro.isIntroBlocked, true);
    assert.equal(intro.isInputBlocked, false);
    assert.equal(intro.canContinue || intro.canFastForward, false);
    for (const input of ['开始', '　开始 ', '\n开始\n']) {
      assert.equal(submissionType(true, 'ooc', input), 'confirm_intro');
      assert.equal(submissionType(true, 'action', input), 'confirm_intro');
    }
    assert.equal(submissionType(true, 'action', '开始前能问一下吗？'), 'ooc_question');
    assert.equal(submissionType(false, 'action', '开始'), 'player_action');
    assert.equal(submissionType(false, 'ooc', '开始'), 'ooc_question');
  }
});

test('the original reader only shows offered actions to ordinary players', () => {
  assert.deepEqual(getSuggestedActions(gate, false), []);
  const withSuggestions = { ...gate, suggested_actions: [' 问路 ', '', '问路', '等一等'] };
  assert.deepEqual(getSuggestedActions(withSuggestions, false), ['问路', '等一等']);
  for (const override of [
    { intro_pending: true }, { needs_specialty_setup: true }, { pending_decision: {} },
    { pending_fate: {} }, { allowed_commands: ['ooc_question'] }, { ending: {phase: 'finished'} }
  ]) {
    assert.deepEqual(getSuggestedActions({ ...withSuggestions, ...override }, false), []);
  }
});

test('the wait menu follows fast_forward independently of continuation on both layouts', () => {
  const ready = { ...gate, allowed_commands: [...gate.allowed_commands, 'continue_narration'] };
  assert.deepEqual(FAST_FORWARD_OPTIONS.map(o => o.minutes), [60, 240, 720]);
  for (const compact of [true, false]) {
    const wait = state => deriveComposerGateState(state, 'action', '', compact).canFastForward;
    assert.equal(wait(gate), true);
    assert.equal(wait({ ...ready, allowed_commands: ['player_action', 'continue_narration'] }), false);
    assert.equal(wait(ready), true);
    assert.equal(wait({ ...ready, response_point: 'npc_question_pending' }), false);
    assert.equal(wait({ ...ready, pending_fate: {} }), false);
    assert.equal(wait({ ...ready, intro_pending: true }), false);
  }
});

test('Enter during IME composition and line breaks cannot submit a draft', () => {
  const enter = { key: 'Enter', nativeEvent: { isComposing: false } };
  assert.equal(isSafeComposerEnterSubmit(enter, false), true);
  assert.equal(isSafeComposerEnterSubmit(enter, true), false);
  for (const extra of [{ keyCode: 229 }, { shiftKey: true },
    { nativeEvent: { isComposing: true } }, { key: '1' }]) {
    assert.equal(isSafeComposerEnterSubmit({ ...enter, ...extra }, false), false);
  }
});
