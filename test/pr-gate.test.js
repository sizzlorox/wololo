import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { test } from 'node:test';
import { compare, contractOf } from '../src/features/guard/contract.js';
import { runGate } from '../src/features/gate/command.js';
import { runVerify } from '../src/features/verify/command.js';
import { project } from './helpers/guard-project.js';

const steps = (/** @type {any} */ review) => [{ name: 'min', run: 'node verify.mjs' }, { name: 'review', run: 'node -e "process.exit(1)"', ...review }];
const withSteps = (/** @type {any} */ ctx, /** @type {any[]} */ s) => ({ ...ctx, config: { ...ctx.config, verify: { ...ctx.config.verify, steps: s } } });

test('a review check marked when: pr is left out of step and merge gates, and gate --pr requires it', async () => {
  const p = project();
  const ctx = withSteps(p.ctx(), steps({ when: 'pr' }));
  for (const stage of /** @type {const} */ (['step', 'merge'])) {
    const r = await runVerify(ctx, { stage, record: false });
    assert.equal(r.ok, true, `${stage} gate passes without it`);
    assert.ok(r.results.some((x) => x.name === 'min') && !r.results.some((x) => x.name === 'review'), `${stage}: never run`);
    assert.deepEqual(r.prOnly, ['review']);
    assert.deepEqual(r.deferred, [], 'not deferred to the merge gate either');
  }
  const pr = await runGate(ctx, { pr: true });
  assert.deepEqual(pr.parts.find((x) => x.name === 'verify')?.failed, ['review'], 'the PR gate runs it, as strictly as any check');
  assert.equal(pr.ok, false);
  const merge = await runGate(ctx);
  assert.equal(merge.parts.find((x) => x.name === 'verify')?.ok, true);
  assert.match(merge.parts.find((x) => x.name === 'verify')?.detail.join('\n') ?? '', /left to the PR gate \(wololo gate --pr\): review/);
  assert.equal((await runVerify(ctx, { steps: ['review'], record: false })).ok, false, 'naming it runs it anywhere');
  rmSync(p.root, { recursive: true, force: true });
});

test('moving a check to when: pr weakens the merge gate (a human approves); moving it back does not', () => {
  const p = project();
  const before = contractOf(withSteps(p.ctx(), steps({})));
  const after = contractOf(withSteps(p.ctx(), steps({ when: 'pr' })));
  assert.equal(compare(before, after).weakened.length, 1);
  assert.match(compare(before, after).weakened[0], /verify step "review" was changed/);
  assert.deepEqual(compare(after, before).weakened, []);
  rmSync(p.root, { recursive: true, force: true });
});
