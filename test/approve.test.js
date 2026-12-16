import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/core/config.js';
import { contractOf } from '../src/features/guard/contract.js';
import { approvable, raise, ratchet, readLock, writeLock } from '../src/features/guard/lock.js';
import { project } from './helpers/guard-project.js';

/** A project with a lock and two step worktrees cut from the same commit. */
function setup() {
  const p = project();
  const g = (/** @type {string} */ cwd, /** @type {string[]} */ a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
  writeLock(p.root, contractOf(p.ctx()), 'test');
  const tree = (/** @type {string} */ name) => {
    const dir = join(p.root, '..', `${name}-${Date.now()}`);
    g(p.root, ['worktree', 'add', '-q', '-b', name, dir]);
    return { dir, ctx: () => /** @type {any} */ ({ root: dir, config: loadConfig(dir) }) };
  };
  return { p, g, a: tree('step-a'), b: tree('step-b') };
}

test("approving in a step's worktree lists only that step's own changes", () => {
  // v-sim-v2: step 99's approve listed step 97's approved move in reverse, and --yes would have undone it;
  // a worktree cut before step 95 merged listed step 95's new test as "deleted"
  const { p, g, a, b } = setup();
  writeFileSync(join(a.dir, 'verify.mjs'), 'if (2 + 2 !== 4) process.exit(1);\n');
  g(a.dir, ['commit', '-qam', 'a edits the gate script']);
  const fromA = approvable(a.ctx());
  assert.deepEqual(fromA.weakened, ['verify.mjs, part of the gate, was edited']);
  fromA.accept();
  assert.deepEqual(approvable(a.ctx()).weakened, [], 'approved');
  // main gains a test after b was cut
  p.w('tests/c.test.js', "import assert from 'node:assert';\nassert.equal([1].length, 1);\nassert.equal([2].length, 1);\n");
  g(p.root, ['add', '-A']);
  g(p.root, ['commit', '-qm', 'c']);
  assert.equal(raise(p.ctx(), 'test').ok, true);
  writeFileSync(join(b.dir, 'tests/a.test.js'), "import assert from 'node:assert';\nimport { test } from 'node:test';\ntest('a', () => { assert.equal([1].length, 1); });\n");
  g(b.dir, ['commit', '-qam', 'b thins a test']);
  assert.deepEqual(approvable(b.ctx()).weakened, ['test file tests/a.test.js lost assertions: 2 → 1'], "only b's own change, not a's approval or main's new test");
  rmSync(p.root, { recursive: true, force: true });
});

test('an approval waits for its step to land: until then nothing else is judged by it', () => {
  // v-sim-v2: approving the perf-test fix wrote the lock at once, and step 99's merge (without the fix)
  // read as "tests/perf.test.ts lost assertions: 9 → 3"
  const { p, g, a, b } = setup();
  writeFileSync(join(a.dir, 'tests/a.test.js'), "import assert from 'node:assert';\nimport { test } from 'node:test';\ntest('a', () => { assert.equal([1].length, 1); });\n");
  g(a.dir, ['commit', '-qam', 'a rewrites a test with fewer assertions']);
  approvable(a.ctx()).accept();
  const before = readLock(p.root)?.contract;
  assert.equal(before?.tests['tests/a.test.js'], 2, 'the lock is unchanged until a lands');
  assert.equal(ratchet(p.ctx()).ok, true, 'main is not judged by it');
  writeFileSync(join(b.dir, 'README.md'), 'b\n');
  g(b.dir, ['add', '-A']);
  g(b.dir, ['commit', '-qm', 'b']);
  g(p.root, ['merge', '-q', '--no-edit', 'step-b']);
  assert.equal(ratchet(p.ctx()).ok, true, "b's merge is not judged by a's approval");
  assert.equal(raise(p.ctx(), 'merged b').ok, true);
  g(p.root, ['merge', '-q', '--no-edit', 'step-a']);
  assert.equal(ratchet(p.ctx()).ok, true, "a's merge is judged by its approval");
  raise(p.ctx(), 'merged a');
  assert.equal(readLock(p.root)?.contract.tests['tests/a.test.js'], 1, 'and the lock takes it when a lands');
  rmSync(p.root, { recursive: true, force: true });
});

test('from the main checkout, approve lists every weakening against the lock and accepts the tree', () => {
  const p = project();
  writeLock(p.root, contractOf(p.ctx()), 'test');
  p.w('verify.mjs', 'process.exit(0);\n');
  const r = approvable(p.ctx());
  assert.deepEqual(r.weakened, ['verify.mjs, part of the gate, was edited']);
  r.accept();
  assert.deepEqual(readLock(p.root)?.contract, contractOf(p.ctx()));
  rmSync(p.root, { recursive: true, force: true });
});
