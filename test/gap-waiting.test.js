import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gapReviewPrompt } from '../src/features/autopilot/prompts.js';
import { onlyWaiting } from '../src/features/autopilot/review.js';

// v-sim-v2: one step waited on the human for PixelLab credits, and that ended the run: no further gap
// review, though M3 growth failed and the brief-scale balance run was only partly done

const t = (/** @type {string} */ title, /** @type {string} */ status, /** @type {any} */ over = {}) => /** @type {any} */ ({ id: title, title, status, group: 'g', notes: [], queue: [], ...over });

test('when every unfinished step waits on a person, the rest of the goal still gets reviewed', () => {
  const art = t('Real art for 106 stand-ins', 'blocked', { blockedOn: 'human', blockedWhy: 'PixelLab credits ran out' });
  assert.deepEqual(onlyWaiting([t('a', 'done'), art]), [art]);
  assert.equal(onlyWaiting([t('a', 'done'), art, t('b', 'todo')]), undefined, 'work still to do: build it first');
  assert.equal(onlyWaiting([t('a', 'done'), t('c', 'blocked', { blockedOn: 'plan-02' })]), undefined, 'waiting on another step is not waiting on a person');
  assert.equal(onlyWaiting([t('a', 'done')]), undefined, 'nothing waits');
});

test('the gap reviewer is told what waits on a person, so it does not queue it again', () => {
  const p = gapReviewPrompt('wololo', 'goal', ['a'], [], 'gaps.json', { maxTasks: 5, waiting: ['Real art for 106 stand-ins (PixelLab credits ran out)'] });
  assert.match(p, /waiting on a person[^\n]*\n- Real art for 106 stand-ins \(PixelLab credits ran out\)/i);
  assert.doesNotMatch(gapReviewPrompt('wololo', 'goal', ['a'], [], 'gaps.json', { maxTasks: 5 }), /waiting on a person/i);
});
