import { rmSync } from 'node:fs';
import { matchesGlob } from 'node:path';
import { alive } from '../watch/view.js';
import { readJson, writeJson } from '../../core/files.js';
import { gitOut, workingTree } from '../../core/git.js';
import { parseBase } from '../../core/repos.js';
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
  if (stage === 'pr') return {};
  return parseBase(forkPoint(root) ?? trialBase(root) ?? stepBase(root) ?? '');
}

/** The commit a one-worker step in the main checkout began at, while its run lives. @param {string} root */
const stepFile = (root) => statePath(root, 'step-base.json');

/**
 * A one-worker step builds in the main checkout, where there is no fork point: it records where it
 * began so its gates (its agents' too) run only its blast radius. Keyed by the run's pid, so a mark a
 * crash left behind narrows nothing.
 * @param {string} root @param {string} base  heads() format @param {number} [pid]
 */
export const markStepBase = (root, base, pid = process.pid) => writeJson(stepFile(root), { base, pid });

/** @param {string} root */
export const clearStepBase = (root) => rmSync(stepFile(root), { force: true });

/** @param {string} root @returns {string | undefined} */
function stepBase(root) {
  /** @type {{ base?: string, pid?: number }} */
  const mark = readJson(stepFile(root), {});
  return mark.base && mark.pid && alive(mark.pid) ? mark.base : undefined;
}

/**
 * Files changed since `base` in the repo at `cwd`: committed, uncommitted and new untracked files.
 * @param {string} cwd @param {string} base
 */
export function changedFiles(cwd, base) {
  const lines = (/** @type {string[]} */ args) => gitOut(cwd, args).split('\n').filter(Boolean);
  return [...new Set([...lines(['diff', '--name-only', base]), ...lines(['ls-files', '--others', '--exclude-standard'])])];
}

/**
 * The step's blast radius misses this change: it lists paths (globs) and no changed file matches one.
 * @param {string[] | undefined} paths @param {string[]} files
 */
export const outsideRadius = (paths, files) => !!paths?.length && !files.some((f) => paths.some((p) => matchesGlob(f, p)));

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
