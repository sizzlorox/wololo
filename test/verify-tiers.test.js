import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/core/config.js';
import { runVerify } from '../src/features/verify/command.js';

// v-sim-v2's full test suite took most of an agent's 45 minutes; run on every iteration of every step
// it cost hours per step. Small checks run on every iteration, large ones when the work merges.

/** @param {any[]} steps @param {number} [slowSec] */
function project(steps, slowSec) {
  const root = mkdtempSync(join(tmpdir(), 'wololo-tiers-'));
  writeFileSync(join(root, 'wololo.config.json'), JSON.stringify({ project: 't', harnesses: [], ci: { provider: 'none', setup: [] }, verify: { steps, ...(slowSec ? { slowSec } : {}) } }));
  return /** @type {any} */ ({ root, config: loadConfig(root) });
}
const ran = (/** @type {{ results: { name: string }[] }} */ r) => r.results.map((x) => x.name);

test('a pytest step uses the worktree lock even when the parent environment is first on PATH', async () => {
  const ctx = project([{ name: 'test', run: 'pytest -q' }]);
  writeFileSync(join(ctx.root, 'uv.lock'), '');
  const win = process.platform === 'win32';
  writeFileSync(join(ctx.root, win ? 'uv.cmd' : 'uv'), win ? '@echo %*\r\n@exit /b 1' : '#!/bin/sh\necho "$@"\nexit 1\n', { mode: 0o755 });
  const path = process.env.PATH;
  try {
    process.env.PATH = ctx.root + delimiter + path;
    const result = await runVerify(ctx, { record: false });
    assert.equal(result.ok, false);
    assert.match(result.results[0].output, /run --locked pytest -q/);
  } finally {
    process.env.PATH = path;
  }
});

test('a step marked when: merge is deferred from a step gate to the merge gate, and says so', async () => {
  const ctx = project([{ name: 'unit', run: 'node -e "0"' }, { name: 'fuzz', run: 'node -e "0"', when: 'merge' }]);
  const step = await runVerify(ctx, { stage: 'step', record: false });
  assert.deepEqual(ran(step), ['unit']);
  assert.deepEqual(step.deferred, [{ name: 'fuzz', why: 'when: merge' }]);
  assert.equal(step.ok, true);
  assert.deepEqual(ran(await runVerify(ctx, { stage: 'merge', record: false })), ['unit', 'fuzz'], 'the merge gate runs everything');
});

test('wololo finds the slow steps itself: one that took longer than verify.slowSec waits for the merge gate', async () => {
  // margins wide enough for a loaded machine: a bare `node -e 0` must stay under slowSec
  const ctx = project([{ name: 'unit', run: 'node -e "0"' }, { name: 'suite', run: 'node -e "setTimeout(() => {}, 7000)"' }, { name: 'pinned', run: 'node -e "setTimeout(() => {}, 7000)"', when: 'always' }], 5);
  assert.deepEqual(ran(await runVerify(ctx, { stage: 'step', record: false })), ['unit', 'suite', 'pinned'], 'first run: not known to be slow yet, so it runs and is timed');
  const next = await runVerify(ctx, { stage: 'step', record: false });
  assert.deepEqual(ran(next), ['unit', 'pinned'], 'when: always is never deferred');
  assert.equal(next.deferred?.[0]?.name, 'suite');
  assert.match(next.deferred?.[0]?.why ?? '', /slow: took \d+s/);
  assert.deepEqual(ran(await runVerify(ctx, { stage: 'merge', record: false })), ['unit', 'suite', 'pinned']);
});

test('agents are told which checks are large, so they do not sit waiting on them', async () => {
  // two step-1 builders spent their whole 45 minutes polling v-sim-v2's full suite, then were cut off
  const { largeSteps } = await import('../src/features/verify/command.js');
  const { builderPrompt, verifierPrompt } = await import('../src/features/autopilot/prompts.js');
  const ctx = project([{ name: 'unit', run: 'node -e "0"' }, { name: 'fuzz', run: 'node -e "0"', when: 'merge' }]);
  const large = largeSteps(ctx);
  assert.deepEqual(large, [{ name: 'fuzz', why: 'when: merge' }]);
  for (const p of [builderPrompt('wololo', 'Add x', { large }), verifierPrompt('wololo', 'edge cases', 'abc', { large })]) {
    assert.match(p, /Large checks run in the merge gate, not by you: fuzz/);
    assert.match(p, /Do not run or wait on them/);
  }
  assert.doesNotMatch(builderPrompt('wololo', 'Add x', { large: [] }), /Large checks/, 'nothing large: nothing said');
});

test('a merger fixing a step in its worktree gets a step gate too, and is told which checks are large', async () => {
  // v-sim-v2: a merger spent its 45 minutes running the full suite that hangs; its fixer loop would have too
  const { mergerPrompt } = await import('../src/features/autopilot/prompts.js');
  const ctx = project([{ name: 'unit', run: 'node -e "0"' }, { name: 'fuzz', run: 'node -e "0"', when: 'merge' }]);
  assert.deepEqual(ran(await runVerify({ ...ctx, stage: 'step' }, { record: false })), ['unit'], 'ctx.stage: an in-process loop in the worktree');
  process.env.WOLOLO_STAGE = 'step';
  try {
    assert.deepEqual(ran(await runVerify(ctx, { record: false })), ['unit'], 'WOLOLO_STAGE: the gate an agent under that ctx runs');
  } finally {
    delete process.env.WOLOLO_STAGE;
  }
  const p = mergerPrompt('wololo', { title: 'x', main: 'main', conflicts: [], landed: [], large: [{ name: 'fuzz', why: 'when: merge' }] });
  assert.match(p, /Large checks run in the merge gate, not by you: fuzz/);
});

test('inside a parallel worker the gate is a step gate by default; elsewhere it runs everything', async () => {
  const ctx = project([{ name: 'unit', run: 'node -e "0"' }, { name: 'fuzz', run: 'node -e "0"', when: 'merge' }]);
  process.env.WOLOLO_WORKER = 'step-1';
  try {
    assert.deepEqual(ran(await runVerify(ctx, { record: false })), ['unit']);
  } finally {
    delete process.env.WOLOLO_WORKER;
  }
  assert.deepEqual(ran(await runVerify(ctx, { record: false })), ['unit', 'fuzz']);
});
