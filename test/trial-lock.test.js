import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { test } from 'node:test';
import { contractOf } from '../src/features/guard/contract.js';
import { approvable, raise, ratchet, readLock, writeLock } from '../src/features/guard/lock.js';
import { detach, reattach } from '../src/features/autopilot/trial-merge.js';
import { project } from './helpers/guard-project.js';

/** A project whose step branch thins tests/a.test.js and adds tests/x.test.js, and a trial merge of it in the main checkout. */
function trial(/** @type {{ locked: boolean }} */ { locked }) {
  const p = project();
  const g = (/** @type {string[]} */ a) => spawnSync('git', a, { cwd: p.root, encoding: 'utf8' });
  if (locked) writeLock(p.root, contractOf(p.ctx()), 'test');
  const branch = g(['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim();
  g(['checkout', '-q', '-b', 'step']);
  p.w('tests/a.test.js', "import assert from 'node:assert';\nimport { test } from 'node:test';\ntest('a', () => { assert.equal([1].length, 1); });\n");
  p.w('tests/x.test.js', "import assert from 'node:assert';\nassert.equal([2].length, 1);\n");
  g(['add', '-A']);
  g(['commit', '-qm', 'step']);
  g(['checkout', '-q', branch]);
  const main = g(['rev-parse', 'HEAD']).stdout.trim();
  detach(p.root, ['.']);
  g(['merge', '-q', '--no-ff', '--no-edit', 'step']);
  // the trial's gate is red: back to the branch as it was
  const fail = () => {
    g(['reset', '-q', '--hard', main]);
    assert.equal(reattach(p.root, false), '');
  };
  const land = () => assert.equal(reattach(p.root, true), '');
  return { p, fail, land };
}

test('approve in the main checkout during a trial merge waits for that merge to land', () => {
  // a person approving while autopilot had main on a trial merge wrote the trial's tests into the lock;
  // the merge failed, and every later gate read tests main never had as "deleted"
  const { p, fail } = trial({ locked: true });
  const r = approvable(p.ctx());
  assert.deepEqual(r.weakened, ['test file tests/a.test.js lost assertions: 2 → 1']);
  r.accept();
  assert.equal(readLock(p.root)?.contract.tests['tests/x.test.js'], undefined, 'the lock does not take the trial');
  fail();
  assert.deepEqual(ratchet(p.ctx()).weakened, [], 'main is not judged by a merge that never landed');
  rmSync(p.root, { recursive: true, force: true });

  const t = trial({ locked: true });
  approvable(t.p.ctx()).accept();
  t.land();
  assert.equal(ratchet(t.p.ctx()).ok, true, 'landed: judged by its approval');
  raise(t.p.ctx(), 'merged');
  assert.equal(readLock(t.p.root)?.contract.tests['tests/a.test.js'], 1, 'and the lock takes it');
  rmSync(t.p.root, { recursive: true, force: true });
});

test('the first gate run on a trial merge does not become the lock', () => {
  const { p, fail } = trial({ locked: false });
  assert.equal(ratchet(p.ctx()).ok, true);
  assert.equal(readLock(p.root), null, 'no lock from a trial');
  fail();
  ratchet(p.ctx());
  assert.equal(readLock(p.root)?.contract.tests['tests/x.test.js'], undefined, 'the lock is main as it is');
  assert.equal(readLock(p.root)?.contract.tests['tests/a.test.js'], 2);
  rmSync(p.root, { recursive: true, force: true });
});

