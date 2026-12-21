// Housekeeping on checkouts around a merge: a step worktree left mid-merge, the main checkout's own changes.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { git } from '../../core/git.js';
import { repoDir } from '../../core/repos.js';
import { post } from '../board/inbox.js';

/**
 * Reset a step's worktree to its branch when an interrupted merge (or merger) left it mid-way.
 * @param {string} dir @param {(line: string) => void} log
 */
export function clearUnfinishedMerge(dir, log) {
  if (!existsSync(join(dir, '.git'))) return;
  const merging = git(dir, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']).status === 0;
  const dirty = git(dir, ['status', '--porcelain']).stdout.trim();
  if (!merging && !dirty) return;
  if (merging) git(dir, ['merge', '--abort']);
  git(dir, ['reset', '-q', '--hard', 'HEAD']);
  git(dir, ['clean', '-fdq']);
  log(`cleared an unfinished merge in ${dir}: the step's committed work is kept, the merge starts over`);
}

/**
 * Merge each repo's main into the step's worktree for it, before a merger agent reconciles them.
 * Returns the files left in conflict, prefixed by repo. A repo with no folder in the step's worktree
 * is skipped: git run there gave no output, and reading its conflicts threw (another project's
 * workspace, a step that changed one of two repos).
 * @param {{ repo: string, dir: string, main: string }[]} trees @param {(line: string) => void} log
 */
export function mergeMainInto(trees, log) {
  /** @type {string[]} */
  const conflicts = [];
  for (const { repo, dir, main } of trees) {
    if (!existsSync(dir)) continue;
    clearUnfinishedMerge(dir, log);
    if (git(dir, ['merge', '--no-edit', main]).status === 0) continue;
    const files = (git(dir, ['diff', '--name-only', '--diff-filter=U']).stdout ?? '').split('\n').filter(Boolean);
    conflicts.push(...files.map((f) => (repo === '.' ? f : `${repo}/${f}`)));
  }
  return conflicts;
}

/**
 * Commit the main checkout's uncommitted changes to tracked files (and the given untracked files).
 * @param {{ root: string, repos: string[], group: string, log: (line: string) => void }} at
 * @param {string} title  the step about to merge
 * @param {string[]} [paths]
 */
export function snapshot({ root, repos, group, log }, title, paths = []) {
  for (const r of repos) {
    const d = repoDir(root, r);
    const mine = paths.filter((p) => r === '.' || p.startsWith(`${r}/`)).map((p) => (r === '.' ? p : p.slice(r.length + 1)));
    if (mine.length) git(d, ['add', '--', ...mine]);
    const dirty = git(d, ['status', '--porcelain', '--untracked-files=no']).stdout.split('\n').filter(Boolean);
    if (!dirty.length) continue;
    const where = r === '.' ? 'the main checkout' : `${r}`;
    const c = git(d, ['commit', '-q', '-a', '--no-verify', '-m', `autopilot: commit uncommitted changes in ${where} before merging "${title}"`]);
    if (c.status === 0) {
      log(`committed ${dirty.length} uncommitted file(s) in ${where} before merging ${title}: ${dirty.map((l) => l.slice(3)).slice(0, 6).join(', ')}${dirty.length > 6 ? ', …' : ''}`);
      post(root, group, { from: 'wololo', title: 'wololo', text: `committed ${dirty.length} uncommitted file(s) in ${where} before merging "${title}"` });
    }
  }
}
