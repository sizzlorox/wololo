import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { verifyMeasurements } from './measurements.js';
import { sh } from '../../core/exec.js';
import { readJson, writeJson } from '../../core/files.js';
import { isWorkspace, listRepos, repoDir } from '../../core/repos.js';
import { CONFIG_FILE, recordEvent, statePath } from '../../core/state.js';
import { failureTail } from '../../core/text.js';
import { loadSchema, validate } from '../../core/schema.js';
import { runAppCheck } from './app/index.js';
import { browserTurn } from './app/turn.js';
import { markVerifying } from './running.js';
import { remoteCommand } from './remote.js';
import { repoSteps } from './steps.js';
import { approvable, notHuman } from '../guard/lock.js';
import { adoptMissing } from '../guard/coverage.js';
import { changeBase, changedFiles, outsideRadius, passKey, passedAt, rememberPass, untraced } from './blast.js';

/**
 * @typedef {{ name: string, ok: boolean, code: number, ms: number, output: string, timedOut: boolean, screenshot?: string, cached?: string }} StepResult  screenshot: what an app step saw, kept for the judge and a human; cached: when it passed on this same tree (not run again)
 */

/**
 * Every verify step to run, with where to run it: the workspace's own steps at the root, and in a
 * workspace each repo's steps inside that repo (autopilot.repos[repo].verify, else the repo's own
 * wololo.config.json), named "repo: step" so a failure says which repo.
 * @param {import('../../core/types.js').Ctx} ctx
 * @returns {(import('../../core/config.js').VerifyStep & { cwd: string, repo?: string })[]}  repo: its key in changeBase()
 */
export function allSteps(ctx) {
  const { config, root } = ctx;
  const own = config.verify.steps.map((s) => ({ ...s, cwd: root }));
  if (!isWorkspace(root)) return own.map((s) => ({ ...s, repo: '.' }));
  return [
    ...own,
    ...listRepos(root).flatMap((repo) => repoSteps(root, repo, config.autopilot.repos).map((s) => ({ ...s, name: `${repo}: ${s.name}`, cwd: repoDir(root, repo), repo }))),
  ];
}

/** Seconds after which a step is large (verify.slowSec). */
const SLOW_SEC = 300;
/** How long each step took last time, so wololo knows which are large without being told. @param {string} root */
const timingsFile = (root) => statePath(root, 'verify-timings.json');

/**
 * Why a step is large (it waits for the merge gate), or '' when it is not: marked when: merge, or slower
 * than verify.slowSec the last time it ran. when: always is never large.
 * @param {import('../../core/config.js').VerifyStep} step @param {Record<string, number>} timings @param {number} slowMs
 */
const largeWhy = (step, timings, slowMs) =>
  step.when === 'always' ? '' : step.when === 'merge' ? 'when: merge' : (timings[step.name] ?? 0) > slowMs ? `slow: took ${Math.round((timings[step.name] ?? 0) / 1000)}s` : '';

/**
 * The large checks, for telling agents not to run or wait on them (the merge gate does).
 * @param {import('../../core/types.js').Ctx} ctx
 * @returns {{ name: string, why: string }[]}
 */
export function largeSteps(ctx) {
  const timings = readJson(timingsFile(ctx.root), {});
  const slowMs = (ctx.config.verify.slowSec ?? SLOW_SEC) * 1000;
  return allSteps(ctx).flatMap((s) => {
    const why = largeWhy(s, timings, slowMs);
    return why ? [{ name: s.name, why }] : [];
  });
}

/**
 * @param {import('../../core/types.js').Ctx} ctx
 * @param {{ fast?: boolean, steps?: string[], bail?: boolean, record?: boolean, stage?: 'step' | 'merge' | 'pr' }} opts
 *   stage: step = a gate inside a parallel worker, run on every iteration: large checks (when: merge, or
 *   slower than verify.slowSec last time) wait for the merge gate. merge = everything. Default: step
 *   inside a worker, merge elsewhere. pr = everything plus the review checks (when: pr), which no
 *   other stage runs.
 */
export async function runVerify(ctx, opts) {
  const { config, root } = ctx;
  const every = allSteps(ctx);
  let steps = every;
  if (opts.fast) steps = steps.filter((s) => s.fast);
  if (opts.steps?.length) steps = steps.filter((s) => opts.steps?.includes(s.name));
  const env = process.env.WOLOLO_STAGE;
  const stage = opts.stage ?? ctx.stage ?? (env === 'step' || env === 'merge' ? env : process.env.WOLOLO_WORKER ? 'step' : 'merge');
  /** @type {Record<string, number>} */
  const timings = readJson(timingsFile(root), {});
  const slowMs = (config.verify.slowSec ?? SLOW_SEC) * 1000;
  /** @type {{ name: string, why: string }[]} */
  const deferred = [];
  /** review checks (when: pr) only the PR gate runs; naming one with --step runs it anywhere */
  const prOnly = stage === 'pr' || opts.steps?.length ? [] : steps.filter((s) => s.when === 'pr').map((s) => s.name);
  steps = steps.filter((s) => !prOnly.includes(s.name));
  if (stage === 'step' && !opts.steps?.length) {
    steps = steps.filter((s) => {
      const why = largeWhy(s, timings, slowMs);
      if (why) deferred.push({ name: s.name, why });
      return !why;
    });
  }
  /** @type {StepResult[]} */
  const results = [];
  /** @type {{ name: string, why: string }[]} */
  const skipped = [];
  const bases = changeBase(root, stage);
  const done = markVerifying(statePath(root), root);
  try {
    for (const step of steps) {
      const started = Date.now();
      // blast radius: measured from where this change began; the PR gate (no base) runs everything in full
      const base = step.repo ? bases[step.repo] : undefined;
      const changed = base && (step.paths?.length || step.related) ? changedFiles(step.cwd, base) : undefined;
      const related = step.related && !untraced(step.cwd, changed, step.fullWhen).length ? step.related : undefined;
      const narrows = !!(base && (step.paths?.length || related));
      if (narrows && base && outsideRadius(step.paths, changed)) {
        skipped.push({ name: step.name, why: `no changed file is in its blast radius (${step.paths?.join(', ')})` });
        continue;
      }
      const { cwd: _cwd, ...def } = step; // the same check in a worktree and the main checkout is one check
      // naming a step (--step) always runs it: that is how a person re-runs a check to see it for themselves
      // the base is part of the key only where it changes what runs (a related command); a step run in full
      // passes the same on a tree whatever base it was measured from, so the landing gate reuses an agent's pass
      const key = opts.steps?.length ? undefined : passKey(def, step.cwd, narrows && related ? base : undefined);
      const at = passedAt(root, key);
      if (at) {
        results.push({ name: step.name, ok: true, code: 0, ms: 0, timedOut: false, output: '', cached: at });
        continue;
      }
      if (step.app) {
        const w = await runAppCheck(step.app, { cwd: step.cwd, root, name: step.name });
        results.push({ name: step.name, ok: w.ok, code: w.ok ? 0 : 1, ms: Date.now() - started, timedOut: false, output: w.ok ? '' : w.problems.join('\n'), screenshot: w.screenshot });
      } else if (!step.run) results.push({ name: step.name, ok: false, code: 1, ms: 0, timedOut: false, output: 'this step has neither run (a command) nor app (something to open and look at)' });
      else {
        const cmd = narrows && base && related ? related.replaceAll('{{base}}', base) : step.run;
        const locked = /^pytest(?:\s|$)/.test(cmd) && existsSync(join(step.cwd, 'uv.lock'));
        const run = remoteCommand(step, locked ? `uv run --locked ${cmd}` : cmd);
        // a script that opens its own browser (Playwright) takes the run's browser turn like an app check:
        // v-sim-v2's check-panels drew beside an app check, two browsers on ~13 cores while the person gamed
        const handOn = step.browser ? await browserTurn(statePath(root)) : undefined;
        const r = await sh(run, { cwd: step.cwd, timeoutMs: (step.timeoutSec ?? config.verify.timeoutSec) * 1000, env: { CI: '1', FORCE_COLOR: '0' } }).finally(() => handOn?.());
        const ok = r.code === 0 && !r.timedOut;
        results.push({ name: step.name, ok, code: r.code, ms: r.ms, timedOut: r.timedOut, output: ok ? '' : `${r.timedOut ? `timed out after ${Math.round(r.ms / 1000)}s (killed; the output ends there)\n` : ''}${failureTail(`${r.stdout}\n${r.stderr}`, 60)}` });
      }
      if (results.at(-1)?.ok && key) rememberPass(root, key);
      if (!results.at(-1)?.ok && opts.bail) break;
    }
    if ((!opts.fast && !opts.steps?.length || opts.steps?.includes('measurements')) && !(opts.bail && results.some(r => !r.ok))) {
      results.push(...await verifyMeasurements(root));
    }
  } finally {
    done();
  }
  // a remembered pass took no time and a narrowed run is not the full check: neither says how slow the check is
  const timed = results.filter((r) => !r.cached && !steps.find((s) => s.name === r.name && s.repo && bases[s.repo] && (s.paths?.length || s.related)));
  if (timed.length) writeJson(timingsFile(root), { ...readJson(timingsFile(root), {}), ...Object.fromEntries(timed.map((r) => [r.name, r.ms])) });
  const configured = every.length > 0;
  // a step gate with every check deferred or outside the blast radius is still a pass: nothing it runs failed
  const ok = configured && (results.length > 0 || deferred.length > 0 || prOnly.length > 0 || skipped.length > 0) && results.every((r) => r.ok);
  if (opts.record !== false) recordEvent(root, { type: 'verify', ok, fast: !!opts.fast, stage, failed: results.filter((r) => !r.ok).map((r) => r.name), ...(deferred.length ? { deferred: deferred.map((d) => d.name) } : {}) });
  return { ok, configured, results, deferred, prOnly, skipped };
}

/** @type {import('../../core/types.js').Command[]} */
export const commands = [
  {
    name: 'verify',
    summary: "Run the project's verification steps (lint, types, tests, e2e). Never claim done without green.",
    options: {
      fast: { type: 'boolean', description: 'Only steps marked fast' },
      step: { type: 'string[]', description: 'Only these steps' },
      bail: { type: 'boolean', description: 'Stop at the first failing step' },
    },
    async run(input, ctx) {
      const r = await runVerify(ctx, { fast: input.fast, steps: input.step, bail: input.bail });
      if (!r.configured)
        return {
          ok: false,
          summary: 'no verify steps configured: an agent without verification is guessing',
          details: ['Add one with `wololo verify add <name> <command>`, e.g. wololo verify add test "npm test"'],
          data: r,
        };
      const failed = r.results.filter((s) => !s.ok);
      return {
        ok: r.ok,
        summary: r.ok ? `verify passed (${r.results.map((s) => s.name).join(', ')})` : `verify failed: ${failed.map((s) => s.name).join(', ')}`,
        details: r.results.map((s) => `${s.ok ? 'PASS' : 'FAIL'} ${s.name} (${s.ms}ms)${s.timedOut ? ' TIMEOUT' : ''}${s.output ? `\n${indent(s.output)}` : ''}`),
        data: r,
      };
    },
  },
];

commands.push({
  name: 'verify adopt',
  summary: "Add the project's own checks the gate does not run yet (a test suite, typecheck, build, an app to open). Verification grows with the project; adding never needs a human.",
  options: {},
  async run(_input, ctx) {
    const added = adoptMissing(ctx.root);
    const label = (/** @type {{ repo?: string, name: string }} */ s) => (s.repo ? `${s.repo}: ${s.name}` : s.name);
    return { ok: true, summary: added.length ? `the gate now also runs: ${added.map(label).join(', ')}` : 'the gate already runs every check the project has', details: added.map((s) => `${label(s)}: ${s.run ?? JSON.stringify(s.app)}`), data: added };
  },
});

commands.push({
  name: 'verify add',
  summary: 'Add a verification step (a check the gate runs): a command, or an app to open and look at (--app-*). The safe way to change verify steps: it is validated before wololo.config.json is written. In a workspace, --repo adds it to that repo.',
  args: [
    { name: 'name', description: 'Step name, e.g. clippy', required: true },
    { name: 'run', description: 'Shell command, e.g. "cargo clippy -- -D warnings" (or use --app-* instead)' },
  ],
  options: {
    fast: { type: 'boolean', description: 'Quick enough to run on every stop' },
    repo: { type: 'string', description: 'Workspace: add it to this repo (autopilot.repos.<repo>.verify); it runs inside the repo' },
    appStart: { type: 'string', description: 'App step: the command that runs the app (or serves the page)' },
    appUrl: { type: 'string', description: 'App step: the page to open, e.g. http://localhost:5199/items/1' },
    appExpect: { type: 'string', description: 'App step: a CSS selector for an element that page must show (default body: any page passes, an error page too)' },
    appWindow: { type: 'string', description: 'App step for a desktop app or game: the title of the window it opens ("*" for any)' },
  },
  async run(input, ctx) {
    const path = join(ctx.root, CONFIG_FILE);
    const raw = readJson(path, /** @type {any} */ ({}));
    const app = Object.fromEntries(Object.entries({ start: input.appStart, url: input.appUrl, window: input.appWindow, expect: input.appExpect }).filter(([, v]) => v));
    const hasApp = Object.keys(app).length > 0;
    if (!input.run && !hasApp) return { ok: false, summary: 'not added: give a command to run, or --app-start / --app-url / --app-window / --app-expect for an app to open' };
    if (input.run && hasApp) return { ok: false, summary: 'not added: a step either runs a command or opens an app; add two steps' };
    const repos = listRepos(ctx.root);
    if (input.repo && (!isWorkspace(ctx.root) || !repos.includes(input.repo))) return { ok: false, summary: isWorkspace(ctx.root) ? `not added: no repo ${input.repo} in this workspace (repos: ${repos.join(', ')})` : 'not added: --repo is for a workspace (a folder of repos); this is one repo' };
    /** @type {import('../../core/config.js').VerifyStep[]} */
    const steps = input.repo ? repoSteps(ctx.root, input.repo, raw.autopilot?.repos) : (raw.verify?.steps ?? []);
    if (steps.some((s) => s.name === input.name)) return { ok: false, summary: `there is already a step named ${input.name}${input.repo ? ` in ${input.repo}` : ''}; pick another name (changing a step is a human's call)` };
    const step = { name: input.name, ...(hasApp ? { app } : { run: input.run }), ...(input.fast ? { fast: true } : {}) };
    const schema = loadSchema('wololo.config');
    const next = input.repo
      ? { ...raw, autopilot: { ...raw.autopilot, repos: { ...raw.autopilot?.repos, [input.repo]: { ...raw.autopilot?.repos?.[input.repo], verify: [...steps, step] } } } }
      : { ...raw, verify: { ...raw.verify, steps: [...steps, step] } };
    // a repo's steps are typed loosely in the schema: check the step itself as a verify step too
    const errors = [...validate(schema.properties.verify.properties.steps.items, step, '$.step'), ...validate(schema, next)];
    if (errors.length) return { ok: false, summary: 'not added: the step does not fit the config schema', details: errors };
    writeJson(path, next);
    return { ok: true, summary: `the gate now also runs ${input.repo ? `${input.repo}: ` : ''}${input.name}: ${input.run ?? JSON.stringify(app)}`, data: step };
  },
});

commands.push({
  name: 'verify approve',
  summary: 'Accept the current verification as the new bar, after a change that weakened it (a step removed or changed, a gate script edited, tests deleted or thinned). Lists what it would accept; --yes accepts it. Humans only.',
  options: { yes: { type: 'boolean', description: 'Accept every weakening listed (run without it first to read them)' } },
  mcp: false,
  async run(input, ctx) {
    const no = notHuman(ctx);
    if (no) return { ok: false, summary: no, exitCode: 2 };
    // from a step's worktree: only that step's own changes (see approvable)
    const { weakened, added, accept } = approvable(ctx);
    // every pending weakening is accepted at once, so the person reads them all first
    if (weakened.length && !input.yes)
      return { ok: false, exitCode: 1, summary: `${weakened.length} weakening(s) pending; nothing approved yet`, details: [...weakened.map((w) => `would accept: ${w}`), 'Read each one. Put back what you did not mean to lose, then accept the rest: wololo verify approve --yes'], data: { weakened, added } };
    accept();
    return {
      ok: true,
      summary: weakened.length ? `approved ${weakened.length} weakening(s); this is the bar now` : 'nothing was weakened; the lock is the current verification',
      details: [...weakened.map((w) => `accepted: ${w}`), ...added.map((a) => `locked in: ${a}`)],
      data: { weakened, added },
    };
  },
});

/** @param {string} s */
function indent(s) {
  return s
    .split('\n')
    .map((l) => `    ${l}`)
    .join('\n');
}
