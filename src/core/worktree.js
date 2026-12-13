// The one way to remove a git worktree (rule: worktree-via-core).
import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync, statSync, symlinkSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { git } from './git.js';

/**
 * Give worktree `dir` the packages installed in `deps` (a node_modules) without reinstalling: its own
 * node_modules folder holding a link (a junction on Windows) per package. Not one link for the whole
 * folder: tools keep caches in node_modules (.vite, .cache), and parallel worktrees sharing one had
 * their Vite servers rebuild each other's deps cache until app checks 504ed. So dot-folders other
 * than .bin stay the worktree's own.
 * @param {string} deps  the main repo's node_modules
 * @param {string} dir   the worktree
 */
export function shareDeps(deps, dir) {
  const own = join(dir, 'node_modules');
  if (!existsSync(deps) || existsSync(own)) return;
  mkdirSync(own);
  for (const name of readdirSync(deps)) {
    if (name.startsWith('.') && name !== '.bin') continue;
    const from = join(deps, name);
    // top-level files (.package-lock.json and the like) are npm's bookkeeping, not packages
    if (statSync(from).isDirectory()) symlinkSync(from, join(own, name), 'junction');
  }
}

/** @param {string} dir unlink the links directly in `dir` (junctions report as symbolic links) */
function unlinkLinks(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    try {
      if (lstatSync(p).isSymbolicLink()) unlinkSync(p);
    } catch {
      // gone already
    }
  }
}

/**
 * Remove a worktree without touching what its links point to.
 *
 * Parallel worktrees link to the main repo's packages (junctions on Windows, see shareDeps), and
 * `git worktree remove --force` follows junctions: it emptied the main repo's node_modules on
 * every merge. So links are unlinked first; then git removes the worktree, and whatever Windows
 * left behind goes too (fs.rmSync does not follow junctions).
 * @param {string} root  the main repo
 * @param {string} dir   the worktree
 */
export function removeWorktree(root, dir) {
  if (existsSync(dir)) {
    const own = join(dir, 'node_modules');
    if (existsSync(own) && !lstatSync(own).isSymbolicLink()) unlinkLinks(own);
    unlinkLinks(dir);
  }
  git(root, ['worktree', 'remove', '--force', dir]);
  // Windows refuses while any process (a test runner, tsc, a language server) still has the folder
  // open. Retry briefly; if it is still held, leave it: the next run or `wololo clean` removes it,
  // and a worker never reuses a folder that is not its worktree. Never crash the run over it.
  for (let attempt = 0; attempt < 5 && existsSync(dir); attempt++) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200 * (attempt + 1));
    }
  }
  git(root, ['worktree', 'prune']);
}
