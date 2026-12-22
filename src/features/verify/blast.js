import { matchesGlob } from 'node:path';
import { readJson, writeJson } from '../../core/files.js';
import { gitOut } from '../../core/git.js';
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
  return parseBase(forkPoint(root) ?? trialBase(root) ?? '');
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
 * committed tree. undefined when the tree has uncommitted or untracked files (their content is not in
 * the tree hash, so a pass there proves nothing about the next run).
 * @param {object} step @param {string} cwd @param {string | undefined} base
 */
export function passKey(step, cwd, base) {
  if (gitOut(cwd, ['status', '--porcelain'])) return undefined;
  const tree = gitOut(cwd, ['rev-parse', 'HEAD^{tree}']);
  return tree ? shortHash(`${JSON.stringify(step)}\n${base ?? ''}\n${tree}`) : undefined;
}

/** When this exact step passed on this exact tree, or undefined. @param {string} root @param {string | undefined} key */
export const passedAt = (root, key) => (key ? /** @type {Record<string, string>} */ (readJson(passFile(root), {}))[key] : undefined);

/** Remember a pass. @param {string} root @param {string} key */
export function rememberPass(root, key) {
  const all = Object.entries(readJson(passFile(root), {})).filter(([k]) => k !== key);
  writeJson(passFile(root), Object.fromEntries([...all.slice(-(KEEP - 1)), [key, new Date().toISOString()]]));
}
