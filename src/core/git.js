// The one way to run git (rule: one-way-helpers).
import { spawnSync } from './proc.js';

/**
 * Run git in a directory; never throws. Large buffer: diffs and file lists can be big.
 * @param {string} cwd @param {string[]} args
 */
export const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: ownRepo(process.env) });

/** Git's repo-locating variables: set by git for its hooks, they point every git call at one repo. */
const GIT_REPO_VARS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_PREFIX', 'GIT_ALTERNATE_OBJECT_DIRECTORIES'];

/**
 * The environment without them: what wololo runs has its own folder (cwd), and git finds the repo from
 * there. A worktree push's pre-push hook had the suite's fixture repos write into the real one
 * (core.bare = true, user t <t@t>, stray commits).
 * @param {NodeJS.ProcessEnv} env
 */
export function ownRepo(env) {
  const out = { ...env };
  for (const k of GIT_REPO_VARS) delete out[k];
  return out;
}

/** git's output, trimmed; '' when it fails. @param {string} cwd @param {string[]} args */
export const gitOut = (cwd, args) => (git(cwd, args).stdout ?? '').trim();
