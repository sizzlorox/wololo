import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { weakenedAssertions } from '../src/features/autopilot/weakened.js';

// v-sim-v2: a step replaced a per-night bound with one that can no longer fail, and the assertion count
// stayed the same, so the ratchet missed it and a person caught it reading the diff.

/** A repo with one commit of `files`; returns it and a function that commits more and returns HEAD. */
function repo(/** @type {Record<string, string>} */ files) {
  const root = mkdtempSync(join(tmpdir(), 'wololo-weak-'));
  const g = (/** @type {string[]} */ a) => spawnSync('git', a, { cwd: root, encoding: 'utf8' }).stdout.trim();
  g(['init', '-q']);
  g(['config', 'user.email', 't@t']);
  g(['config', 'user.name', 't']);
  const commit = (/** @type {Record<string, string>} */ fs) => {
    for (const [f, s] of Object.entries(fs)) {
      mkdirSync(dirname(join(root, f)), { recursive: true });
      writeFileSync(join(root, f), s);
    }
    g(['add', '-A']);
    g(['commit', '-qm', 'c']);
    return g(['rev-parse', 'HEAD']);
  };
  const first = commit(files);
  return { root, first, commit, done: () => rmSync(root, { recursive: true, force: true }) };
}

const CAMP = [
  "test('camp sleepers stay under the free tiles', () => {",
  '  const housedSleepers = count(houses);',
  '  expect(campSleepers / nightSamples).toBeLessThanOrEqual(startTile.size - housedSleepers / nightSamples);',
  '});',
  '',
].join('\n');

test('flags an assertion replaced by a looser one, with the before and after lines of its file', () => {
  const r = repo({ 'src/sim/camp.test.ts': CAMP, 'src/sim/camp.ts': 'export const camp = 1;\n' });
  const after = r.commit({ 'src/sim/camp.test.ts': CAMP.replace('expect(campSleepers / nightSamples).toBeLessThanOrEqual(startTile.size - housedSleepers / nightSamples);', 'expect(campSleepers).toBeLessThanOrEqual(sleepers - housedSleepers);') });
  const found = weakenedAssertions(r.root, r.first, after);
  assert.equal(found.length, 1);
  assert.equal(found[0].file, 'src/sim/camp.test.ts');
  assert.deepEqual(found[0].removed, ['expect(campSleepers / nightSamples).toBeLessThanOrEqual(startTile.size - housedSleepers / nightSamples);']);
  assert.deepEqual(found[0].added, ['expect(campSleepers).toBeLessThanOrEqual(sleepers - housedSleepers);']);
  r.done();
});

test('a test file that only gains assertions, or only moves or reindents them, is not flagged', () => {
  const r = repo({ 'tests/a.test.js': "test('a', () => {\n  assert.equal(f(1), 2);\n});\n" });
  const more = r.commit({ 'tests/a.test.js': "test('a', () => {\n  assert.equal(f(1), 2);\n  assert.equal(f(2), 3);\n});\n" });
  assert.deepEqual(weakenedAssertions(r.root, r.first, more), []);
  const moved = r.commit({ 'tests/a.test.js': "test('a', () => {\n    assert.equal(f(2), 3);\n    assert.equal(f(1), 2);\n});\n" });
  assert.deepEqual(weakenedAssertions(r.root, more, moved), [], 'the same assertions, reordered and reindented');
  r.done();
});

test('changes outside test files are not flagged, however assertion-like', () => {
  const r = repo({ 'src/check.js': 'assert(x > 0);\n', 'test_sim.py': 'assert run() == 3\n' });
  const after = r.commit({ 'src/check.js': 'assert(x >= 0);\n' });
  assert.deepEqual(weakenedAssertions(r.root, r.first, after), []);
  const py = r.commit({ 'test_sim.py': 'assert run() >= 0\n' });
  assert.deepEqual(weakenedAssertions(r.root, after, py).map((f) => f.file), ['test_sim.py'], 'test_*.py is a test file');
  r.done();
});

test('a deleted test file lost every assertion it had', () => {
  const r = repo({ 'tests/a.test.js': "test('a', () => { assert.equal(f(1), 2); });\n", 'keep.txt': 'x\n' });
  spawnSync('git', ['rm', '-q', 'tests/a.test.js'], { cwd: r.root });
  const after = r.commit({ 'keep.txt': 'y\n' });
  assert.deepEqual(weakenedAssertions(r.root, r.first, after), [{ file: 'tests/a.test.js', removed: ["test('a', () => { assert.equal(f(1), 2); });"], added: [] }]);
  r.done();
});

test('no range (nothing merged) flags nothing', () => {
  const r = repo({ 'a.test.js': 'expect(f()).toBe(1);\n' });
  assert.deepEqual(weakenedAssertions(r.root, r.first, r.first), []);
  r.done();
});
