import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  deriveComposerGateState, getSuggestedActions, isSafeComposerEnterSubmit, submissionType
} from '../../frontend/src/play/composerRules.ts';

const gate = {
  scene: { location_label: '永定门外' },
  turn_phase: 'committed',
  current_turn_id: 'gate',
  response_point: 'free_action',
  allowed_commands: ['player_action', 'ooc_question', 'fast_forward']
};
const opening = {
  turn_id: 'gate',
  kind: 'narration',
  text: '顺治六年二月初十，傍晚。你叫方知宥，……你要不要凑近一点偷听？'
};

test('only the exact prelude command enters the story, on both layouts', () => {
  for (const compact of [true, false]) {
    const guide = { ...gate, intro_pending: true, allowed_commands: ['confirm_intro', 'ooc_question'] };
    for (const input of ['开始', '　开始 ', '\n开始\n']) {
      assert.equal(submissionType(true, 'ooc', input), 'confirm_intro');
      assert.equal(deriveComposerGateState(guide, 'ooc', input, compact).submitLabel, '开始');
    }
    assert.equal(deriveComposerGateState(guide, 'action', '开始前能问一下吗？', compact).submitLabel, '提问');
    assert.equal(submissionType(true, 'action', '开始前能问一下吗？'), 'ooc_question');
    assert.equal(submissionType(false, 'action', '开始'), 'player_action');
    assert.equal(submissionType(false, 'ooc', '开始'), 'ooc_question');
  }
});

test('the fixed hints cannot follow a player into another turn or interrupt a decision', () => {
  assert.equal(getSuggestedActions(gate, false, opening).length, 3);
  for (const override of [
    { current_turn_id: 'new' }, { intro_pending: true }, { needs_specialty_setup: true },
    { pending_decision: {} }, { pending_fate: {} }, { allowed_commands: ['ooc_question'] },
    { turn_phase: 'failed' }, { scene: { location_label: '城内' } }
  ]) {
    assert.deepEqual(getSuggestedActions({ ...gate, ...override }, false, opening), []);
  }
  assert.deepEqual(getSuggestedActions(gate, false, { ...opening, text: '前面还有几个人。' }), []);
  assert.deepEqual(getSuggestedActions({ ...gate, suggested_actions: [' 问路 ', '', '问路', '等一等'] },
    false, opening), ['问路', '等一等']);
});

test('waiting is independent of automatic narration and honors pending questions', () => {
  const current = deriveComposerGateState(gate, 'action', '');
  assert.equal(current.canContinue, false);
  assert.equal(current.canFastForward, true);
  assert.equal(deriveComposerGateState({ ...gate, response_point: 'npc_question_pending' },
    'action', '').canFastForward, false);
  assert.equal(deriveComposerGateState({ ...gate, allowed_commands: ['select_specialty'] },
    'ooc', '能先问吗').isInputBlocked, true);
});

test('Enter during IME composition, repeat, and line breaks cannot submit a draft', () => {
  const enter = { key: 'Enter', nativeEvent: { isComposing: false } };
  assert.equal(isSafeComposerEnterSubmit(enter, false), true);
  assert.equal(isSafeComposerEnterSubmit(enter, true), false);
  for (const extra of [{ repeat: true }, { keyCode: 229 }, { shiftKey: true },
    { nativeEvent: { isComposing: true } }, { key: '1' }]) {
    assert.equal(isSafeComposerEnterSubmit({ ...enter, ...extra }, false), false);
  }
});
