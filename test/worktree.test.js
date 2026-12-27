import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { removeWorktree, shareDeps } from '../src/core/worktree.js';

test('a worktree shares installed packages but keeps its own tool caches', () => {
  // v-sim-v2 run 33: three parallel steps' app checks 504ed: their Vite servers shared node_modules/.vite
  // through one node_modules junction and kept rebuilding each other's deps cache
  const root = mkdtempSync(join(tmpdir(), 'wololo-deps-'));
  const main = join(root, 'main', 'node_modules');
  mkdirSync(join(main, 'pkg'), { recursive: true });
  writeFileSync(join(main, 'pkg', 'index.js'), 'ok');
  mkdirSync(join(main, '.bin'));
  writeFileSync(join(main, '.bin', 'tool'), 'bin');
  mkdirSync(join(main, '.vite'));
  writeFileSync(join(main, '.vite', 'deps'), 'main cache');
  const wt = join(root, 'wt');
  mkdirSync(wt);
  shareDeps(main, wt);
  assert.equal(readFileSync(join(wt, 'node_modules', 'pkg', 'index.js'), 'utf8'), 'ok');
  assert.equal(readFileSync(join(wt, 'node_modules', '.bin', 'tool'), 'utf8'), 'bin');
  assert.ok(!existsSync(join(wt, 'node_modules', '.vite')), 'no shared cache');
  mkdirSync(join(wt, 'node_modules', '.vite'));
  writeFileSync(join(wt, 'node_modules', '.vite', 'deps'), 'worktree cache');
  assert.equal(readFileSync(join(main, '.vite', 'deps'), 'utf8'), 'main cache', "the main checkout's cache is untouched");
});

test('a worktree with shared packages stays clean under a node_modules/ ignore', () => {
  // Linux worker: hillclimb linked the whole node_modules with one symlink; "node_modules/" matches
  // folders only, git listed the link as untracked and every round stopped on "checkout changed"
  const root = mkdtempSync(join(tmpdir(), 'wololo-wt-'));
  const git = (/** @type {string[]} */ args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  git(['init', '-q']);
  git(['config', 'user.email', 't@t']);
  git(['config', 'user.name', 't']);
  writeFileSync(join(root, '.gitignore'), 'node_modules/\n');
  git(['add', '-A']);
  git(['commit', '-qm', 'init']);
  mkdirSync(join(root, 'node_modules', 'pkg'), { recursive: true });
  const dir = `${root}-wt`;
  git(['worktree', 'add', '-q', '--detach', dir]);
  shareDeps(join(root, 'node_modules'), dir);
  assert.equal(spawnSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' }).stdout, '');
  removeWorktree(root, dir);
});

test('removing a worktree leaves the packages it shared in place', () => {
  const root = mkdtempSync(join(tmpdir(), 'wololo-wt-'));
  const git = (/** @type {string[]} */ args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  git(['init', '-q']);
  git(['config', 'user.email', 't@t']);
  git(['config', 'user.name', 't']);
  writeFileSync(join(root, 'a'), 'x');
  git(['add', '-A']);
  git(['commit', '-qm', 'init']);
  mkdirSync(join(root, 'node_modules', 'pkg'), { recursive: true });
  writeFileSync(join(root, 'node_modules', 'pkg', 'index.js'), 'ok');
  const dir = `${root}-wt`;
  git(['worktree', 'add', '-q', '-b', 'w', dir]);
  shareDeps(join(root, 'node_modules'), dir);
  removeWorktree(root, dir);
  assert.ok(!existsSync(dir));
  assert.equal(readFileSync(join(root, 'node_modules', 'pkg', 'index.js'), 'utf8'), 'ok');
});

test('removeWorktree never throws when Windows still holds the folder (a process is running in it)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wololo-wt-'));
  const git = (/** @type {string[]} */ args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  git(['init', '-q']);
  git(['config', 'user.email', 't@t']);
  git(['config', 'user.name', 't']);
  writeFileSync(join(root, 'a'), 'x');
  git(['add', '-A']);
  git(['commit', '-qm', 'init']);
  const dir = `${root}-wt`;
  git(['worktree', 'add', '-q', '-b', 'w', dir]);
  // a lingering tool (vitest, tsc, a language server) with its working directory in the worktree
  const holder = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: dir });
  await new Promise((r) => setTimeout(r, 300));
  try {
    assert.doesNotThrow(() => removeWorktree(root, dir));
  } finally {
    holder.kill();
    await new Promise((r) => holder.on('close', r));
  }
  removeWorktree(root, dir); // once released, it goes
  assert.ok(!existsSync(dir));
});
