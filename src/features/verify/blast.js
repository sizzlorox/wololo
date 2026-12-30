import { rmSync } from 'node:fs';
import { matchesGlob } from 'node:path';
import { alive } from '../watch/view.js';
import { readJson, writeJson } from '../../core/files.js';
import { git, workingTree } from '../../core/git.js';
import { parseBase, repoDir } from '../../core/repos.js';
import { statePath } from '../../core/state.js';
import { shortHash } from '../../core/text.js';
import { forkPoint, trialBase } from '../guard/lock.js';

/**
 * What this change is measured against, per repo ('.' for a single repo): in a worker's worktree,
 * where its branch left main; in the main checkout during a trial merge, the branch head it started
 * from. Empty at the PR gate and anywhere else: no base means every check runs in full.
 * @param {string} root @param {string} stage
 * @returns {Record<string, string>}
 */
export function changeBase(root, stage) {
  // a run that owns its step lands it: decided in memory, before any file an agent can write is read
  if (stage === 'pr' || ownsStep) return {};
  return parseBase(forkPoint(root) ?? trialBase(root) ?? stepBase(root) ?? '');
}

/** The commit a one-worker step in the main checkout began at, while its run lives. @param {string} root */
const stepFile = (root) => statePath(root, 'step-base.json');

/** This process marked a step it is running: its gates land that step, so they never narrow, whatever the file now says. */
let ownsStep = false;

/**
 * A one-worker step builds in the main checkout, where there is no fork point: it records where it
 * began so its agents' gates run only its blast radius. The run's own gate, the one that lands the
 * step, still runs in full: agents can write this file, and the step may begin on work no gate passed.
 * Keyed by the run's pid, so a mark a crash left behind narrows nothing.
 * @param {string} root @param {string} base  heads() format @param {number} [pid]
 */
export function markStepBase(root, base, pid = process.pid) {
  ownsStep = pid === process.pid;
  writeJson(stepFile(root), { base, pid });
}

/** @param {string} root */
export function clearStepBase(root) {
  ownsStep = false;
  rmSync(stepFile(root), { force: true });
}

/** @param {string} root @returns {string | undefined} */
function stepBase(root) {
  /** @type {{ base?: string, pid?: number }} */
  const mark = readJson(stepFile(root), {});
  // only an agent's gate narrows (WOLOLO_AGENT, which autopilot sets for its agents), and never the run
  // that wrote the mark (it may itself run under an agent's environment): that gate lands the step
  if (ownsStep || !process.env.WOLOLO_AGENT || typeof mark.base !== 'string' || !mark.pid || mark.pid === process.pid || !alive(mark.pid)) return undefined;
  /** @type {[string, string][]} */
  const shas = Object.entries(parseBase(mark.base));
  /** @param {[string, string]} entry */
  const behind = ([repo, sha]) => /^[0-9a-f]{40,64}$/.test(sha) && git(repoDir(root, repo), ['merge-base', '--is-ancestor', sha, 'HEAD']).status === 0;
  return shas.length && shas.every(behind) ? mark.base : undefined;
}

/**
 * Files changed since `base` in the repo at `cwd`: committed, uncommitted and new untracked files.
 * @param {string} cwd @param {string} base
 */
export function changedFiles(cwd, base) {
  // no renames: a move out of a step's paths is a delete there, not only an add elsewhere; -z: paths unquoted
  const runs = [git(cwd, ['diff', '--name-only', '--no-renames', '-z', base, '--']), git(cwd, ['ls-files', '--others', '--exclude-standard', '-z'])];
  // a diff git could not take (a base that is not a commit here) is unknown, never "nothing changed"
  if (runs.some((r) => r.status !== 0)) return undefined;
  return [...new Set(runs.flatMap((r) => (r.stdout ?? '').split('\0').filter(Boolean)))];
}

/** Source a related command (vitest --changed, jest --findRelatedTests) traces through imports. */
const MODULE = /\.(?:[cm]?[jt]sx?|vue|svelte|py)$/;
const TEST_FILES = [':(glob)**/*.test.*', ':(glob)**/*.spec.*', ':(glob)**/test_*.py', ':(glob)**/*_test.*'];

/**
 * Changed files a related command cannot see: not a module, yet a test names it (read with readFileSync,
 * open(), a path join). Any such file means the related command would miss a test this change can break.
 * ponytail: matches the base name anywhere in a test file, so a common name (index.md) runs the full command
 * more often than needed.
 * A test that lists a folder names no file in it: the step says so with fullWhen globs.
 * @param {string} cwd @param {string[] | undefined} files  undefined: not known
 * @param {string[]} [fullWhen]  the step's: a changed file matching one runs the full command
 */
export function untraced(cwd, files, fullWhen = []) {
  if (!files) return [];
  return files.filter((f) => {
    if (fullWhen.some((g) => matchesGlob(f, g))) return true;
    if (MODULE.test(f)) return false;
    const name = f.split('/').pop() ?? f;
    return git(cwd, ['grep', '-q', '--untracked', '-F', '-e', name, '--', ...TEST_FILES]).status === 0;
  });
}

/**
 * The step's blast radius misses this change: it lists paths (globs) and no changed file matches one.
 * @param {string[] | undefined} paths @param {string[] | undefined} files  undefined: not known, so the step runs
 */
export const outsideRadius = (paths, files) => !!paths?.length && !!files && !files.some((f) => paths.some((p) => matchesGlob(f, p)));

/** Steps that passed, keyed by passKey(). @param {string} root */
const passFile = (root) => statePath(root, 'verify-passed.json');
/** Passes kept: enough for every step of the last few dozen trees. */
const KEEP = 1000;

/**
 * The key a pass is remembered under: the step as configured, the base it was measured from, and the
 * tree the working copy holds, uncommitted and untracked work included: a pass on work an agent left
 * uncommitted still counts once that work is committed as it was.
 * @param {object} step @param {string} cwd @param {string | undefined} base
 */
export function passKey(step, cwd, base) {
  const tree = workingTree(cwd);
  return tree ? shortHash(`${JSON.stringify(step)}\n${base ?? ''}\n${tree}`) : undefined;
}

/** When this exact step passed on this exact tree, or undefined. @param {string} root @param {string | undefined} key */
export const passedAt = (root, key) => (key ? /** @type {Record<string, string>} */ (readJson(passFile(root), {}))[key] : undefined);

/** Remember a pass. @param {string} root @param {string} key */
export function rememberPass(root, key) {
  const all = Object.entries(readJson(passFile(root), {})).filter(([k]) => k !== key);
  writeJson(passFile(root), Object.fromEntries([...all.slice(-(KEEP - 1)), [key, new Date().toISOString()]]));
}
