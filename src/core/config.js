import { git } from './git.js';
import { existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { readJson } from './files.js';
import { loadSchema, validate } from './schema.js';
import { CONFIG_FILE } from './state.js';

/** Context windows (tokens) below this get slim agents: fewer tools, skills and MCP tools. */
export const SMALL_WINDOW = 65536;
/** @param {number | undefined} contextWindow */
export const isSmallWindow = (contextWindow) => Boolean(contextWindow && contextWindow < SMALL_WINDOW);
/** MCP tools served by default on a small window (override with mcp.tools). */
export const SMALL_WINDOW_MCP_TOOLS = ['gate', 'verify', 'check', 'task note', 'queue add'];
/**
 * The MCP allowlist for this config: mcp.tools, else the small-window default, else every tool (undefined).
 * @param {{ mcp?: { tools?: string[] }, autopilot: { contextWindow?: number } }} config
 */
export const mcpTools = (config) => config.mcp?.tools ?? (isSmallWindow(config.autopilot.contextWindow) ? SMALL_WINDOW_MCP_TOOLS : undefined);

export const HARNESSES = /** @type {const} */ (['claude', 'codex', 'copilot', 'cursor', 'gemini', 'windsurf', 'opencode', 'amp', 'aider', 'cline', 'omp']);

/**
 * @typedef {{ name: string, run?: string, app?: import('../features/verify/app/index.js').AppCheck, fast?: boolean, browser?: boolean, timeoutSec?: number, when?: 'always' | 'merge' | 'pr', related?: string, paths?: string[], fullWhen?: string[] }} VerifyStep  run (a command) or app (open what was built and look at it); when: merge waits for the merge gate; when: pr runs only in `wololo gate --pr`; related / paths: the blast radius steps and merges run (the PR gate runs it all); fullWhen: globs of files its tests read or list without importing, a change to one runs run instead of related
 * @typedef {{ name: string, run: string, kind?: string, fields?: Record<string, string> }} Source
 *
 * @typedef {object} Config
 * @property {string} project
 * @property {string} bin
 * @property {string[]} harnesses
 * @property {string[]} ignore
 * @property {{ steps: VerifyStep[], timeoutSec: number, slowSec?: number }} verify
 * @property {{ minScore: number, requireJudgment: boolean }} gate
 * @property {{ agent: string, command?: string[], verifiers: number, hunters?: number, maxIterations: number, verifierRounds?: number, workers?: number, cpus?: number, maxProcessGB?: number, models?: Record<string, string>, learn?: 'auto' | 'suggest' | 'off', hillClimb?: number, hillClimbVisual?: number, protectedBranches?: string[], base?: string, repos?: Record<string, { base?: string, verify?: VerifyStep[] }>, mergeCommand: string, contextWindow?: number, stuckAfter?: number, agentTimeoutMinutes?: number, budget?: { tokens: number, hours?: number }, stallMinutes?: number, gapRounds?: number, goalCheck?: string, deploy?: { run: string, check?: string, timeoutSec?: number }, thinking?: string, lean?: boolean, roles?: Partial<Record<import('../features/autopilot/roles.js').Role, { models?: Record<string, string>, thinking?: string }>>, env?: Record<string, string> }} autopilot
 * @property {{ tools?: string[] }} [mcp]
 * @property {Source[]} sources
 * @property {{ provider: 'github' | 'none', setup: string[] }} ci
 */

/** @param {string} root @returns {Config} */
export function defaultConfig(root) {
  return {
    project: basename(root),
    bin: 'npx --no-install wololo',
    harnesses: [...HARNESSES],
    ignore: ['.git/**', '**/node_modules/**', 'dist/**', 'build/**', 'coverage/**', 'vendor/**', '.venv/**', 'target/**'],
    verify: { steps: [], timeoutSec: 900 },
    gate: { minScore: 0.8, requireJudgment: false },
    autopilot: { agent: 'claude', verifiers: 1, maxIterations: 5, mergeCommand: 'gh pr merge --auto --squash', workers: 1 },
    sources: [],
    ci: { provider: 'github', setup: [] },
  };
}

/**
 * Root = nearest dir with wololo.config.json, else git toplevel, else cwd.
 * @param {string} cwd
 */
export function findRoot(cwd) {
  let dir = resolve(cwd);
  for (;;) {
    if (existsSync(join(dir, CONFIG_FILE))) return { root: dir, hasConfig: true };
    if (process.env.WOLOLO_CONFIG && dir === resolve(cwd)) {
      // a parallel worker: the main repo's config applies. Its root is the worktree, or for a
      // workspace the step folder holding a worktree per repo (not a repo itself).
      const top = git(cwd, ['rev-parse', '--show-toplevel']);
      return { root: top.status === 0 ? resolve(top.stdout.trim()) : resolve(cwd), hasConfig: true };
    }
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  const top = git(cwd, ['rev-parse', '--show-toplevel']);
  return { root: top.status === 0 ? top.stdout.trim() : resolve(cwd), hasConfig: false };
}

/**
 * @param {string} root
 * @returns {Config}
 */
export function loadConfig(root) {
  const base = defaultConfig(root);
  // a parallel worker follows the main checkout's config (WOLOLO_CONFIG), not its worktree's copy: a
  // worktree has the last commit's, and v-sim-v2's switch to Claude was not committed yet
  const main = process.env.WOLOLO_CONFIG;
  const file = main && existsSync(main) ? main : join(root, CONFIG_FILE);
  let raw;
  try {
    raw = readJson(file, /** @type {any} */ ({}));
  } catch (e) {
    throw new Error(`${CONFIG_FILE} is not valid JSON (${file}): ${/** @type {Error} */ (e).message}`);
  }
  const errors = validate(loadSchema('wololo.config'), raw);
  if (errors.length) throw new Error(`Invalid ${CONFIG_FILE}:\n  ${errors.join('\n  ')}`);
  // ...but its verify steps are its own: a step that moves a gate script points its worktree's config at
  // the new path, and main's would run the old one (v-sim-v2 step 97 could never pass). Weakening them
  // there is the ratchet's to catch, as for any change in a worktree.
  if (file !== join(root, CONFIG_FILE) && existsSync(join(root, CONFIG_FILE))) {
    try {
      const own = readJson(join(root, CONFIG_FILE), /** @type {any} */ ({}));
      if (!validate(loadSchema('wololo.config'), own).length) {
        raw = { ...raw, verify: own.verify ?? raw.verify, ci: own.ci ?? raw.ci };
      }
    } catch {
      // the worktree's copy does not parse: main's verify steps, as before
    }
  }
  return {
    ...base,
    ...raw,
    verify: { ...base.verify, ...raw.verify },
    gate: { ...base.gate, ...raw.gate },
    autopilot: { ...base.autopilot, ...raw.autopilot },
    ci: { ...base.ci, ...raw.ci },
  };
}
