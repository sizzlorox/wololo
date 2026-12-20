import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gapReviewPrompt } from '../src/features/autopilot/prompts.js';
import { onlyWaiting, waitingSteps } from '../src/features/autopilot/review.js';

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

test('steps waiting on a person are named to the gap reviewer even while other steps are still to do', () => {
  // v-sim-v2 run 47: one step was still to do, so the waiting list was empty, and the reviewer re-added
  // the blocked animal, growth and approval steps under new titles in a single round
  const animals = t('Stop animals moving in sync', 'blocked', { blockedOn: 'human' });
  const after = t('after', 'todo', { deps: ['Stop animals moving in sync'] });
  assert.deepEqual(waitingSteps([t('a', 'done'), animals, after, t('b', 'todo')]), [animals, after]);
  const p = gapReviewPrompt('wololo', 'goal', ['a'], [], 'gaps.json', { maxTasks: 5, waiting: ['Stop animals moving in sync'], planned: ['b'] });
  assert.match(p, /already planned[^\n]*\n- b\n/i);
});

test('a step that can only start after one waiting on a person is waiting too', () => {
  // v-sim-v2 run 32: gap review 1 added "replace the stand-ins once credits return" after the blocked art
  // step; that todo step could never start, and it stopped gap review 2 with 75/77 landed
  const art = t('art', 'blocked', { blockedOn: 'human' });
  const after = t('after', 'todo', { deps: ['art'] });
  const later = t('later', 'todo', { deps: ['after'] });
  assert.deepEqual(onlyWaiting([t('a', 'done'), art, after, later]), [art, after, later]);
  assert.equal(onlyWaiting([art, t('b', 'todo', { deps: ['a'] }), t('a', 'done')]), undefined, 'its dep is done: it can run');
});

test('the gap reviewer judges a watched sequence of frames against the behaviour the goal describes', () => {
  // v-sim-v2: villagers looked static and nothing like the brief's town going about its work; stills passed
  const shots = ['shots/app.png', 'shots/app-t5s.png', 'shots/app-t10s.png'];
  const p = gapReviewPrompt('wololo', 'goal', [], [], 'gaps.json', { maxTasks: 5, shots });
  assert.match(p, /- shots\/app-t10s\.png/);
  assert.match(p, /-t<N>s\.png are the same view N seconds after.*watched sequence/);
  assert.match(p, /against what the goal and the docs it points at describe.*standing around or animating in place/);
  assert.match(p, /watch it over time/);
  assert.doesNotMatch(gapReviewPrompt('wololo', 'goal', [], [], 'gaps.json', { maxTasks: 5 }), /watch it over time/, 'no app, no app instructions');
  assert.doesNotMatch(gapReviewPrompt('wololo', 'goal', [], [], 'gaps.json', { maxTasks: 5, shots: ['shots/app.png'] }), /watched sequence/, 'a single still: no sequence instructions');
});

test('the judge gets the same sequence instructions', async () => {
  const { judgePrompt } = await import('../src/features/autopilot/climb.js');
  const p = judgePrompt('wololo', 'goal', 'base', [{ id: 'looks' }], 'judge.json', ['shots/app.png', 'shots/app-t5s.png']);
  assert.match(p, /watched sequence/);
});

test('a burst of consecutive frames asks judges how things move and how fast time passes', async () => {
  // v-sim-v2 at 1x: the clock raced and villagers teleported; frames seconds apart never showed it
  const { judgePrompt } = await import('../src/features/autopilot/climb.js');
  const withBurst = judgePrompt('wololo', 'goal', 'base', [{ id: 'looks' }], 'judge.json', ['shots/app.png', 'shots/app-t5s.png', 'shots/app-b1.png', 'shots/app-b2.png']);
  assert.match(withBurst, /-b<N>\.png are consecutive frames.*never jump across the screen \(teleporting\)/);
  assert.match(withBurst, /clock or date on screen should advance at a pace/);
  assert.doesNotMatch(judgePrompt('wololo', 'goal', 'base', [{ id: 'looks' }], 'judge.json', ['shots/app.png', 'shots/app-t5s.png']), /-b<N>\.png/, 'no burst, no burst instructions');
});

test('the gap reviewer is told what waits on a person, so it does not queue it again', () => {
  const p = gapReviewPrompt('wololo', 'goal', ['a'], [], 'gaps.json', { maxTasks: 5, waiting: ['Real art for 106 stand-ins (PixelLab credits ran out)'] });
  assert.match(p, /waiting on a person[^\n]*\n- Real art for 106 stand-ins \(PixelLab credits ran out\)/i);
  assert.doesNotMatch(gapReviewPrompt('wololo', 'goal', ['a'], [], 'gaps.json', { maxTasks: 5 }), /waiting on a person/i);
});
