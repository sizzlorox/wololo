import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/core/config.js';
import { contractOf } from '../src/features/guard/contract.js';
import { approvable, writeLock } from '../src/features/guard/lock.js';
import { project } from './helpers/guard-project.js';

test("approving in a step's worktree accepts only that step's own changes", () => {
  // v-sim-v2: approving step 97 (scripts moved) wrote the whole worktree's contract to the shared lock;
  // step 99's approve then listed step 97's changes in reverse, and --yes would have undone them. A
  // worktree cut before step 95 merged listed step 95's new test as "deleted".
  const p = project();
  const g = (/** @type {string} */ cwd, /** @type {string[]} */ a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
  writeLock(p.root, contractOf(p.ctx()), 'test');
  const tree = (/** @type {string} */ name) => {
    const dir = join(p.root, '..', `${name}-${Date.now()}`);
    g(p.root, ['worktree', 'add', '-q', '-b', name, dir]);
    return { dir, ctx: () => /** @type {any} */ ({ root: dir, config: loadConfig(dir) }) };
  };
  const a = tree('step-a');
  const b = tree('step-b');
  writeFileSync(join(a.dir, 'verify.mjs'), 'if (2 + 2 !== 4) process.exit(1);\n');
  g(a.dir, ['commit', '-qam', 'a edits the gate script']);
  const fromA = approvable(a.ctx());
  assert.deepEqual(fromA.weakened, ['verify.mjs, part of the gate, was edited']);
  writeLock(p.root, fromA.next, 'human');
  // main gains a test after b was cut
  p.w('tests/c.test.js', "import assert from 'node:assert';\nassert.equal([1].length, 1);\nassert.equal([2].length, 1);\n");
  g(p.root, ['add', '-A']);
  g(p.root, ['commit', '-qm', 'c']);
  writeLock(p.root, { ...fromA.next, tests: { ...fromA.next.tests, 'tests/c.test.js': 2 } }, 'raise');
  writeFileSync(join(b.dir, 'tests/a.test.js'), "import assert from 'node:assert';\nimport { test } from 'node:test';\ntest('a', () => { assert.equal([1].length, 1); });\n");
  g(b.dir, ['commit', '-qam', 'b thins a test']);
  const fromB = approvable(b.ctx());
  assert.deepEqual(fromB.weakened, ['test file tests/a.test.js lost assertions: 2 → 1'], "only b's own change, not a's approval or main's new test");
  assert.equal(fromB.next.files['verify.mjs'], fromA.next.files['verify.mjs'], "accepting b keeps a's approval");
  assert.equal(fromB.next.tests['tests/c.test.js'], 2, "and main's test");
  assert.equal(fromB.next.tests['tests/a.test.js'], 1);
  rmSync(p.root, { recursive: true, force: true });
});

test('from the main checkout, approve lists every weakening against the lock, as before', () => {
  const p = project();
  writeLock(p.root, contractOf(p.ctx()), 'test');
  p.w('verify.mjs', 'process.exit(0);\n');
  const r = approvable(p.ctx());
  assert.deepEqual(r.weakened, ['verify.mjs, part of the gate, was edited']);
  assert.deepEqual(r.next, contractOf(p.ctx()));
  rmSync(p.root, { recursive: true, force: true });
});
