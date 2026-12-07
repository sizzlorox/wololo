import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answers, builderPrompt } from '../src/features/autopilot/prompts.js';

// v-sim-v2: a person answered a blocked step with `task note` and released it; the builder was only
// told to read its notes "if you are resuming", so the decision could go unread

test('notes a person added after the last block are the answer, and the builder gets them word for word', () => {
  const notes = [
    '2026-12-06T17:00:00.000Z autopilot: builder (claude) finished',
    '2026-12-06T18:00:00.000Z blocked: autopilot: this step depends on pixellab, but no agent called it',
    '2026-12-07T00:36:00.000Z Human decision: regenerate the tiles through PixelLab',
    '2026-12-07T00:37:00.000Z autopilot: builder (claude) started',
  ];
  assert.deepEqual(answers(notes), ['Human decision: regenerate the tiles through PixelLab']);
  assert.deepEqual(answers(notes.slice(0, 1)), [], 'never blocked: nothing to answer');
  assert.deepEqual(answers(notes.slice(0, 2)), [], 'blocked, not yet answered');
  const p = builderPrompt('wololo', 'Wire the slice', { handoff: { goal: 'g', done: [], next: [], task: 't13', answers: answers(notes) } });
  assert.match(p, /This step was blocked and a person answered[^\n]*\n- Human decision: regenerate the tiles through PixelLab/);
  assert.doesNotMatch(builderPrompt('wololo', 'x', { handoff: { goal: 'g', done: [], next: [] } }), /a person answered/);
});
