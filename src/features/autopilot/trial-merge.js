// A step's merge is tried on a detached HEAD and gated there; the branch moves only once it is green.
// v-sim-v2: the merge used to sit on the branch while its gate ran (30+ min), workers merged the branch
// into theirs, and the merge was then undone: they had taken unverified work.
import { existsSync, rmSync } from 'node:fs';
import { readJson, writeJson } from '../../core/files.js';
import { git, gitOut } from '../../core/git.js';
import { repoDir } from '../../core/repos.js';
import { statePath } from '../../core/state.js';

/** The branch each repo was on when a trial merge began (so a crash mid-gate can be undone). @param {string} root */
const file = (root) => statePath(root, 'trial-merge.json');

/**
 * Leave each repo's branch where it is and continue on a detached HEAD at the same commit.
 * @param {string} root @param {string[]} repos
 */
export function detach(root, repos) {
  /** @type {Record<string, string>} */
  const on = {};
  for (const r of repos) on[r] = gitOut(repoDir(root, r), ['rev-parse', '--abbrev-ref', 'HEAD']);
  writeJson(file(root), on);
  for (const r of repos) git(repoDir(root, r), ['checkout', '-q', '--detach']);
}

/**
 * Back onto each repo's branch: moved to the trial merge when `keep` (its gate is green), otherwise
 * as it was (the caller has reset the checkout to it). Nothing to do when no trial is open.
 * @param {string} root @param {boolean} keep
 * @returns {string} what went wrong ('' when back on every branch)
 */
export function reattach(root, keep) {
  if (!existsSync(file(root))) return '';
  /** @type {Record<string, string>} */
  const on = readJson(file(root), {});
  const problems = [];
  for (const [r, branch] of Object.entries(on)) {
    const d = repoDir(root, r);
    if (gitOut(d, ['rev-parse', '--abbrev-ref', 'HEAD']) !== 'HEAD') continue; // already on a branch
    if (keep) git(d, ['branch', '-f', branch, 'HEAD']);
    const c = git(d, ['checkout', '-q', branch]);
    if (c.status !== 0) problems.push(`${r === '.' ? '' : `${r}: `}could not go back to ${branch}: ${(c.stderr ?? '').trim().split('\n').pop()}`);
  }
  if (!problems.length) rmSync(file(root), { force: true });
  return problems.join('; ');
}
