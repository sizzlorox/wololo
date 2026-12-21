import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { aheadOfMainHeads, changedSince, commitAll, commitsSince, diffHint, dirty, forkPoints, heads, listRepos, snapshot } from '../src/core/repos.js';

/** A folder holding two repos, frontend and backend, like a fullstack checkout. */
function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'wololo-ws-'));
  for (const r of ['frontend', 'backend']) {
    mkdirSync(join(root, r));
    const g = (/** @type {string[]} */ a) => spawnSync('git', a, { cwd: join(root, r), encoding: 'utf8' });
    g(['init', '-q']);
    g(['config', 'user.email', 't@t']);
    g(['config', 'user.name', 't']);
    writeFileSync(join(root, r, 'README.md'), r);
    g(['add', '-A']);
    g(['commit', '-qm', `init ${r}`]);
  }
  mkdirSync(join(root, 'docs')); // not a repo
  return root;
}

test('listRepos: "." for a repo; the child repos for a folder that only holds repos', () => {
  const root = workspace();
  assert.deepEqual(listRepos(root), ['backend', 'frontend']);
  assert.deepEqual(listRepos(join(root, 'frontend')), ['.']);
  assert.deepEqual(listRepos(mkdtempSync(join(tmpdir(), 'wololo-none-'))), [], 'neither: no repos');
});

test('heads, dirty, changedSince, commitsSince and commitAll work across the repos, paths prefixed by repo', () => {
  const root = workspace();
  const base = heads(root);
  assert.deepEqual(Object.keys(JSON.parse(base)), ['backend', 'frontend'], 'a workspace base names each repo');
  const before = snapshot(root);
  writeFileSync(join(root, 'frontend', 'login.tsx'), 'x');
  writeFileSync(join(root, 'backend', 'auth.ts'), 'y');
  assert.notEqual(snapshot(root), before, 'the snapshot sees changes in any repo');
  assert.deepEqual(dirty(root).map((l) => l.slice(3)).sort(), ['backend/auth.ts', 'frontend/login.tsx']);
  assert.deepEqual(commitAll(root, 'feat: login'), ['backend', 'frontend'], 'committed in the repos that had changes');
  assert.deepEqual(dirty(root), []);
  assert.deepEqual(commitsSince(root, base), ['backend: feat: login', 'frontend: feat: login']);
  assert.deepEqual(changedSince(root, base).sort(), ['backend/auth.ts', 'frontend/login.tsx']);
  assert.match(diffHint(base), /in backend: `git diff [0-9a-f]{7,}`.*in frontend: `git diff [0-9a-f]{7,}`/s);
  assert.deepEqual(commitAll(root, 'nothing'), [], 'clean repos are not committed');
});

test('a single repo keeps plain shas and plain paths', () => {
  const root = join(workspace(), 'frontend');
  const base = heads(root);
  assert.match(base, /^[0-9a-f]{40}$/);
  writeFileSync(join(root, 'a.ts'), 'x');
  commitAll(root, 'feat: a');
  assert.deepEqual(changedSince(root, base), ['a.ts']);
  assert.deepEqual(commitsSince(root, base), ['feat: a']);
  assert.equal(diffHint(base), `\`git diff ${base}\``);
});

test('listRepos finds a repo on disk without starting git: the TUI asks every frame', async () => {
  const cp = await import('node:child_process');
  const { syncBuiltinESMExports } = await import('node:module');
  const root = workspace();
  const sub = join(root, 'frontend', 'src', 'deep');
  mkdirSync(sub, { recursive: true });
  // a worktree's .git is a file pointing at the main repo's git dir
  const tree = join(root, 'tree');
  spawnSync('git', ['worktree', 'add', '-q', '--detach', tree], { cwd: join(root, 'frontend') });
  const orig = cp.default.spawnSync;
  let spawned = 0;
  cp.default.spawnSync = /** @type {any} */ ((/** @type {any[]} */ ...a) => (spawned++, orig(.../** @type {[any]} */ (a))));
  syncBuiltinESMExports();
  try {
    assert.deepEqual(listRepos(join(root, 'frontend')), ['.']);
    assert.deepEqual(listRepos(sub), ['.'], 'inside a repo, below its top');
    assert.deepEqual(listRepos(tree), ['.'], 'a worktree');
    assert.equal(spawned, 0);
  } finally {
    cp.default.spawnSync = orig;
    syncBuiltinESMExports();
  }
});

test('dirty keeps the first path whole when it is a modified tracked file (a status line that starts with a space)', () => {
  const root = workspace();
  writeFileSync(join(root, 'frontend', 'README.md'), 'changed');
  const lines = dirty(root);
  assert.deepEqual(lines, [' M frontend/README.md']);
  assert.equal(lines[0].slice(3), 'frontend/README.md');
  const single = join(root, 'backend');
  writeFileSync(join(single, 'README.md'), 'changed too');
  assert.deepEqual(dirty(single).map((l) => l.slice(3)), ['README.md'], 'a single repo too');
});

test("forkPoints: a workspace worker's step since main is each repo's merge-base, in heads()' shape", () => {
  // another project: one `git merge-base HEAD <JSON map>` at the workspace root (not a repo) gave '',
  // so a rebuilt step's verifier got an empty diff
  const root = workspace();
  const step = mkdtempSync(join(tmpdir(), 'wololo-ws-step-'));
  const g = (/** @type {string} */ cwd, /** @type {string[]} */ a) => spawnSync('git', a, { cwd, encoding: 'utf8' }).stdout.trim();
  const forked = { backend: g(join(root, 'backend'), ['rev-parse', 'HEAD']), frontend: g(join(root, 'frontend'), ['rev-parse', 'HEAD']) };
  for (const r of ['frontend', 'backend']) g(join(root, r), ['worktree', 'add', '-qb', 'step', join(step, r)]);
  writeFileSync(join(step, 'frontend', 'login.js'), 'x');
  g(join(step, 'frontend'), ['add', '-A']);
  g(join(step, 'frontend'), ['commit', '-qm', 'step work']);
  for (const r of ['frontend', 'backend']) { // main moves on in both repos
    writeFileSync(join(root, r, 'later.txt'), 'y');
    g(join(root, r), ['add', '-A']);
    g(join(root, r), ['commit', '-qm', 'main later']);
  }
  assert.deepEqual(JSON.parse(forkPoints(step)), forked);
  assert.equal(aheadOfMainHeads(step), 1);
  assert.deepEqual(changedSince(step, forkPoints(step)), ['frontend/login.js'], 'the whole step, nothing main added');
  assert.equal(forkPoints(join(step, 'frontend')), forked.frontend, 'a single repo: a plain sha');
});
