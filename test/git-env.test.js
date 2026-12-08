import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { sh } from '../src/core/exec.js';

// A push from a worktree: git hands its pre-push hook GIT_DIR (absolute, the real repository). The hook
// ran the gate, the suite inherited it, and every fixture's `git init` / `git config` / `git commit`
// wrote into the real repo: core.bare = true, user t <t@t>, stray commits and a worktree.

test('commands wololo runs find the repo of their own folder, not one a parent git process pointed at', async () => {
  const real = mkdtempSync(join(tmpdir(), 'wololo-gitenv-real-'));
  const own = mkdtempSync(join(tmpdir(), 'wololo-gitenv-own-'));
  for (const d of [real, own]) spawnSync('git', ['init', '-q'], { cwd: d });
  const keep = { GIT_DIR: process.env.GIT_DIR, GIT_WORK_TREE: process.env.GIT_WORK_TREE };
  process.env.GIT_DIR = join(real, '.git');
  process.env.GIT_WORK_TREE = real;
  try {
    const norm = (/** @type {string} */ s) => s.trim().toLowerCase().replace(/\\/g, '/');
    const r = await sh('git rev-parse --show-toplevel', { cwd: own });
    assert.equal(norm(r.stdout), norm(own), r.stderr);
    const { gitOut } = await import('../src/core/git.js');
    assert.equal(norm(gitOut(own, ['rev-parse', '--show-toplevel'])), norm(own), "and wololo's own git calls");
  } finally {
    for (const [k, v] of Object.entries(keep)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
