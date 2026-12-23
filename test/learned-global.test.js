import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promote } from '../src/features/learn/learn.js';
import { decide, learnedFor, listLearned, matches, saveLearned } from '../src/features/learn/store.js';

/** A repo and its own WOLOLO_HOME (the global store), so a test never touches this machine's. */
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'wololo-lg-'));
  spawnSync('git', ['init', '-q'], { cwd: root });
  process.env.WOLOLO_HOME = mkdtempSync(join(tmpdir(), 'wololo-lg-home-'));
  return root;
}
/** @param {Partial<import('../src/features/learn/store.js').Learned>} o @returns {import('../src/features/learn/store.js').Learned} */
const item = (o) => ({ id: 'x', title: 'Debounce saves to localStorage', kind: 'skill', body: 'Write once per change, not per key.', trigger: { roles: ['builder'], files: ['src/store.js'] }, status: 'trial', evidence: { calls: [], runs: [], tasks: [], baselineTurns: 20 }, created: '2026-01-01T00:00:00.000Z', ...o });

test('a kept skill the writer judged generic goes to every project on trial; a repo one stays put', () => {
  const root = setup();
  const generic = item({ id: 'generic', globalCandidate: true, trigger: { roles: ['builder'], files: ['src/store.js'], words: ['localStorage'] } });
  const local = item({ id: 'local' });
  saveLearned(root, generic);
  saveLearned(root, local);
  const kept = { ...generic, status: /** @type {const} */ ('kept') };
  const g = promote(root, kept);
  assert.equal(g?.scope, 'global');
  assert.equal(g?.status, 'trial', 'other projects judge it on their own agents');
  assert.deepEqual(g?.trigger.files, [], 'no file of another project');
  assert.equal(promote(root, kept), undefined, 'not twice');
  assert.equal(promote(root, { ...local, status: 'kept' }), undefined, 'a repo skill stays in its repo');

  const other = setup(); // a new project on another machine: its own, empty global store
  assert.deepEqual(listLearned(other).map((i) => i.id), [], 'a fresh home has no global items');
});

test('a global skill reaches another project, only for tasks that name its words', () => {
  const root = setup();
  const home = /** @type {string} */ (process.env.WOLOLO_HOME);
  saveLearned(root, item({ id: 'g', scope: 'global', trigger: { roles: ['builder'], files: [], words: ['localStorage'] } }));
  const other = mkdtempSync(join(tmpdir(), 'wololo-lg-other-'));
  spawnSync('git', ['init', '-q'], { cwd: other });
  process.env.WOLOLO_HOME = home;
  const g = /** @type {import('../src/features/learn/store.js').Learned} */ (listLearned(other).find((i) => i.id === 'g'));
  assert.equal(g.scope, 'global');
  assert.equal(matches(g, { role: 'builder', touches: [], text: 'Save todos in localStorage' }), true);
  assert.equal(matches(g, { role: 'builder', touches: [], text: 'Add a REST endpoint' }), false, 'not every task gets it');
  assert.match(learnedFor(other, { role: 'builder', text: 'keep todos in localStorage' }).text, /Debounce saves to localStorage \(global\)/);
});

test('probes are never handed to agents and are not judged by turns', () => {
  const probe = item({ kind: 'probe', trigger: { roles: [], files: [] } });
  assert.equal(matches(probe, { role: 'builder', touches: [], text: 'anything' }), false);
  const runs = Array.from({ length: 20 }, (_, i) => ({ role: 'builder', ts: `2026-02-0${(i % 9) + 1}`, turns: 50 }));
  assert.equal(decide(probe, runs), undefined, 'a probe never fired by agents is not "never matched"');
});
