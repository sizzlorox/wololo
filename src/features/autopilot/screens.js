import { isWorkspace, listRepos, repoDir } from '../../core/repos.js';
import { readTasks, writeTask } from '../board/store.js';
import { seenByPeople, uiFile } from '../guard/coverage.js';
import { detect } from '../init/detect.js';
import { allSteps } from '../verify/command.js';
import { findBrowser } from '../verify/app/web.js';
import { clip } from './budget.js';

/**
 * A step that changes what people see cannot land until a verify step opens the app (the gate's
 * `looked`). Found only at the gate, every visual step was built, failed `looked`, sent fixers in
 * circles and blocked on a human. So right after planning: a first step makes the screen openable and
 * adds the app step, and every visual step waits on it; or, when no agent can do that (no browser to
 * open a web app with), the run is refused with the command a person runs. Code decides; no agent.
 */

const NAME = 'screen';
const EXPECT = '<selector of an element that screen must show>';

/**
 * Planned steps people see: nothing is built yet, so by the files the planner says they touch, else their words.
 * @template {{ title: string, body?: string, touches?: unknown }} T @param {T[]} steps
 */
export const visualSteps = (steps) =>
  steps.filter((s) => (Array.isArray(s.touches) && s.touches.some((f) => typeof f === 'string' && uiFile(f))) || seenByPeople(`${s.title}\n${s.body ?? ''}`));

/** @param {import('../../core/types.js').Ctx} ctx */
const opensApp = (ctx) => allSteps(ctx).some((s) => s.app);

/**
 * The app wololo detects and the repo it is in, to fill in the verify add command.
 * @param {string} root
 * @returns {{ repo?: string, app?: import('../verify/app/index.js').AppCheck }}
 */
function detectedApp(root) {
  const ws = isWorkspace(root);
  for (const repo of ws ? listRepos(root) : ['.']) {
    const app = detect(repoDir(root, repo)).steps.find((s) => s.app)?.app;
    if (app) return { repo: ws ? repo : undefined, app };
  }
  return { repo: ws ? '<repo>' : undefined };
}

/**
 * The exact command that adds the app step.
 * @param {import('../../core/types.js').Ctx} ctx
 */
export function addAppCommand(ctx) {
  const { repo, app } = detectedApp(ctx.root);
  const start = `--app-start "${app?.start ?? '<command that runs the app>'}"`;
  const where = app?.window ? `--app-window "${app.window}"` : `--app-url "${app?.url ? `${app.url.replace(/\/?$/, '/')}<path of the changed screen>` : '<url of the changed screen>'}" --app-expect "${EXPECT}"`;
  return `${ctx.config.bin} verify add ${NAME}${repo ? ` --repo ${repo}` : ''} ${start} ${where}`;
}

/**
 * Why the planned steps cannot start: some change what people see, nothing opens the app, and no
 * agent can make something open it (a web app and no browser on this machine). undefined otherwise:
 * addAppSetup then puts the work in the plan.
 * @param {import('../../core/types.js').Ctx} ctx
 * @param {{ title: string, body?: string }[]} steps
 * @param {boolean} [browser]  a browser to open pages with is installed
 * @returns {string | undefined}
 */
export function appSetupBlocker(ctx, steps, browser = Boolean(findBrowser())) {
  const visual = visualSteps(steps);
  if (!visual.length || browser || opensApp(ctx) || !detectedApp(ctx.root).app?.url) return undefined;
  return [
    `not started: ${visual.length} planned step(s) change what people see:`,
    ...visual.map((s) => `  - ${s.title}`),
    'but no verify step opens the app to look at them, so none of them could land, and there is no Chrome, Chromium or Edge on this machine to open it with (an agent cannot install one for you).',
    'Install one (or set WOLOLO_BROWSER to its path), then add the app step and start again:',
    `  ${addAppCommand(ctx)}`,
  ].join('\n');
}

/**
 * After planning: when steps people see are planned and nothing opens the app, put a step first that
 * makes the screen openable and adds an app step for it, and make every visual step wait on it.
 * @param {import('../../core/types.js').Ctx} ctx @param {string} group
 * @returns {import('../board/store.js').Task | undefined} the added step
 */
export function addAppSetup(ctx, group) {
  const tasks = readTasks(ctx.root).filter((t) => t.group === group);
  const visual = visualSteps(tasks.filter((t) => t.status !== 'done'));
  const id = `${group}-app`;
  if (!visual.length || opensApp(ctx) || tasks.some((t) => t.id === id)) return undefined;
  const now = new Date().toISOString();
  const { repo } = detectedApp(ctx.root);
  /** @type {import('../board/store.js').Task} */
  const setup = {
    id,
    title: 'Make the changed screens openable on the local stack and add an app verify step for them',
    group,
    body: [
      'These planned steps change what people see, and no verify step opens the app to look at them, so none of them can land:',
      ...visual.map((t) => `- ${t.title}`),
      '',
      'Make the screen they change openable on the local stack, and add an app verify step for it:',
      '1. The app starts with one command and the screen opens on it: no redirect to an error or not-found page (the check fails on that). Add the local data it needs (seed or fixture data) if it is missing.',
      `2. Add the step, with an expect selector for an element that screen must show (the default, body, passes an error page too):\n   ${addAppCommand(ctx)}`,
      `3. Check it: ${ctx.config.bin} verify --step "${repo ? `${repo}: ` : ''}${NAME}"`,
      'Use verify add, not a hand edit of wololo.config.json. Do not build the steps above; only make their screen openable and checked.',
    ].join('\n'),
    status: 'todo',
    queue: [],
    notes: [`${now} added by wololo: ${visual.length} step(s) change what people see and nothing opens the app`],
    seq: Math.min(...tasks.map((t) => t.seq ?? 0)) - 0.5,
    deps: [],
    touches: [],
    goal: tasks.find((t) => t.goal)?.goal,
    created: now,
    updated: now,
  };
  writeTask(ctx.root, setup);
  for (const t of visual) writeTask(ctx.root, { ...t, deps: [...new Set([...(t.deps ?? []), id])] });
  return setup;
}

/**
 * --fix-app: the app steps that fail before anything is built become the group's first step, and every
 * open step waits on it. mechlore: a project moved to another computer could not start the very plan
 * that was to get its app checks passing there. One step per group: a later failure reopens it.
 * @param {import('../../core/types.js').Ctx} ctx @param {string} group
 * @param {{ name: string, why: string }[]} failed
 * @returns {import('../board/store.js').Task | undefined} the step, unless it is already open
 */
export function addAppRepair(ctx, group, failed) {
  const tasks = readTasks(ctx.root).filter((t) => t.group === group);
  const id = `${group}-app-repair`;
  const earlier = tasks.find((t) => t.id === id);
  if (!failed.length || !tasks.length || (earlier && earlier.status !== 'done')) return undefined;
  const now = new Date().toISOString();
  const names = failed.map((f) => f.name);
  /** @type {import('../board/store.js').Task} */
  const repair = {
    id,
    title: `Make the app checks pass: ${names.join(', ')}`,
    group,
    body: [
      'These app steps fail before anything is built, so no step could pass the gate:',
      ...failed.map((f) => `- ${f.name}: ${clip(f.why, 2000)}`),
      '',
      'Find why each one fails here (this computer, its data, its timing) and fix the cause. Never remove a check, loosen it or skip it.',
      ...names.map((n) => `Check it: ${ctx.config.bin} verify --step "${n}"`),
    ].join('\n'),
    status: 'todo',
    queue: [],
    notes: [...(earlier?.notes ?? []), `${now} added by wololo: --fix-app`],
    seq: earlier?.seq ?? Math.min(...tasks.map((t) => t.seq ?? 0)) - 0.5,
    deps: [],
    touches: [],
    goal: tasks.find((t) => t.goal)?.goal,
    created: earlier?.created ?? now,
    updated: now,
  };
  writeTask(ctx.root, repair);
  for (const t of tasks.filter((t) => t.status !== 'done')) writeTask(ctx.root, { ...t, deps: [...new Set([...(t.deps ?? []), id])] });
  return repair;
}
