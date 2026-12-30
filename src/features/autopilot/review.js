import { existsSync, rmSync } from 'node:fs';
import { sh } from '../../core/exec.js';
import { listRepos, repoDir } from '../../core/repos.js';
import { git } from '../../core/git.js';
import { ensureDir, readJson } from '../../core/files.js';
import { statePath } from '../../core/state.js';
import { tail, truncate } from '../../core/text.js';
import { readTasks, writeTask } from '../board/store.js';
import { agentArgv } from './argv.js';
import { runAgent } from './agent.js';
import { clip, contextRules, failureBudget, stepSize, windowLabel } from './budget.js';
import { log } from './loop.js';
import { drain } from './plan.js';
import { runParallel } from './parallel.js';
import { gapReviewPrompt } from './prompts.js';
import { listShots } from '../verify/app/run.js';

export const DEFAULT_GAP_ROUNDS = 3;
const MAX_GAPS = 10;
const MAX_MARKERS = 20;
const MARKER = 'TODO|FIXME|XXX|unimplemented!|todo!\\(|NotImplementedError|not implemented';

/**
 * Unfinished-work markers in tracked code, found deterministically so the reviewer starts from facts.
 * @param {string} root
 * @returns {string[]} `file:line: text`
 */
export function unfinishedMarkers(root) {
  return listRepos(root)
    .flatMap((repo) =>
      (git(repoDir(root, repo), ['grep', '-n', '-I', '-E', MARKER, '--', '.', ':(exclude).wololo', ':(exclude)*.md']).stdout ?? '')
        .split('\n')
        .filter(Boolean)
        .map((l) => (repo === '.' ? l : `${repo}/${l}`)),
    )
    .slice(0, MAX_MARKERS)
    .map((l) => truncate(l.replace(/\s+/g, ' ').trim(), 160));
}

/** @param {string} title */
const norm = (title) => title.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Ask a reviewer agent what the goal still needs, and append it to the group as new steps.
 * Titles that repeat existing steps are dropped, so a reviewer cannot re-queue landed work forever.
 * @param {import('../../core/types.js').Ctx} ctx
 * @param {string} agent
 * @param {string} group
 * @param {number} round
 * @param {string} [unmet]  what the project's goal check still finds missing
 * @returns {Promise<{ added: number, failed?: string }>} steps added; `failed`: the reviewer agent failed, so nothing was reviewed
 */
export async function reviewGaps(ctx, agent, group, round, unmet) {
  const { config, root } = ctx;
  const tasks = readTasks(root).filter((t) => t.group === group);
  const goal = tasks.find((t) => t.goal)?.goal ?? group;
  const path = statePath(root, 'gaps.json');
  ensureDir(statePath(root));
  rmSync(path, { force: true });
  const window = config.autopilot.contextWindow;
  const done = tasks.filter((t) => t.status === 'done' && !t.splitInto).map((t) => t.title);
  // every open step, not only when all of them wait: v-sim-v2 re-added three blocked steps under new
  // titles in one round because one other step was still to do, so none were listed
  const waitingList = waitingSteps(tasks);
  const waiting = waitingList.map((t) => `${t.title}${t.blockedWhy ? ` (${truncate(t.blockedWhy, 160)})` : ''}`);
  const planned = tasks.filter((t) => t.status !== 'done' && !t.splitInto && !waitingList.includes(t)).map((t) => t.title);
  const prompt = gapReviewPrompt(config.bin, goal, done, unfinishedMarkers(root), path, { window: windowLabel(window), maxTasks: MAX_GAPS, rules: contextRules(window), size: stepSize(window), waiting, planned, shots: listShots(root), unmet: unmet && clip(unmet, failureBudget(window)), goalCheck: config.autopilot.goalCheck });
  log(`gap review ${round}: checking the goal against what landed`);
  const ran = await runAgent(ctx, agentArgv(config, agent, prompt, { root: ctx.root, role: 'gap reviewer' }), 'gap reviewer', log);

  const raw = existsSync(path) ? readJson(path, /** @type {any} */ (null)) : null;
  if (!Array.isArray(raw?.tasks)) {
    // an agent that failed reviewed nothing: not "the plan is complete" (v-sim-v2: "Not logged in"
    // ended a run as done with 7 steps blocked)
    if (ran.code !== 0 || ran.timedOut || ran.unfinished) {
      const why = tail(`${ran.stdout}\n${ran.stderr}`.trim(), 3) || `exit ${ran.code}`;
      log(`gap review ${round} failed, so nothing was reviewed: ${why}`);
      return { added: 0, failed: why };
    }
    log(`gap reviewer wrote no findings; ${unmet ? 'the goal check still fails' : 'treating the plan as complete'}`);
    return { added: 0 };
  }
  const known = new Set(tasks.map((t) => norm(t.title)));
  /** @type {{ title: string, body: string }[]} */
  const fresh = [];
  let repeats = 0;
  for (const s of raw.tasks) {
    if (typeof s?.title !== 'string' || !s.title.trim()) continue;
    if (known.has(norm(s.title))) {
      repeats++;
      continue;
    }
    known.add(norm(s.title));
    fresh.push({ title: truncate(s.title.trim(), 120), body: typeof s.body === 'string' ? s.body : '' });
  }
  const added = fresh.slice(0, MAX_GAPS);
  if (!added.length) {
    log(`gap review ${round}: ${repeats ? `nothing new (${repeats} repeat(s) of landed work ignored); ` : ''}${unmet ? 'the reviewer found nothing, but the goal check still fails' : 'the goal is met'}`);
    return { added: 0 };
  }
  const now = new Date().toISOString();
  let seq = Math.floor(Math.max(0, ...tasks.map((t) => t.seq ?? 0)));
  for (const g of added) {
    seq++;
    writeTask(root, { id: `${group}-${String(seq).padStart(2, '0')}`, title: g.title, group, body: g.body, status: 'todo', queue: [], notes: [`${now} added by gap review ${round}`], seq, goal, created: now, updated: now });
  }
  log(`gap review ${round}: ${added.length} gap(s): ${added.map((g) => g.title).join('; ')}`);
  return { added: added.length };
}

/**
 * The steps waiting on a person, when that is all that is left unfinished; otherwise undefined.
 * @param {import('../board/store.js').Task[]} tasks
 */
export function onlyWaiting(tasks) {
  const open = tasks.filter((t) => t.status !== 'done');
  const waiting = waitingSteps(tasks);
  return open.length && waiting.length === open.length ? open : undefined;
}

/**
 * The open steps that wait on a person: blocked on one, or only startable after a step that is.
 * @param {import('../board/store.js').Task[]} tasks
 */
export function waitingSteps(tasks) {
  const open = tasks.filter((t) => t.status !== 'done');
  const byId = new Map(open.map((t) => [t.id, t]));
  // waiting: blocked on a person, or only startable after a step that is (one added after the blocked step)
  /** @type {(t: import('../board/store.js').Task, seen?: Set<string>) => boolean} */
  const waits = (t, seen = new Set()) => {
    if (t.status === 'blocked' && t.blockedOn === 'human') return true;
    if (t.status !== 'todo' || seen.has(t.id)) return false;
    seen.add(t.id);
    return (t.deps ?? []).some((d) => { const dep = byId.get(d); return dep !== undefined && waits(dep, seen); });
  };
  return open.filter((t) => waits(t));
}

/**
 * What the project's own goal check still finds missing (`autopilot.goalCheck`), or undefined when there
 * is no check or it passes.
 * @param {import('../../core/types.js').Ctx} ctx
 * @returns {Promise<string | undefined>}
 */
async function unmetGoal({ config, root }) {
  const command = config.autopilot.goalCheck;
  if (!command) return undefined;
  const r = await sh(command, { cwd: root, timeoutMs: config.verify.timeoutSec * 1000 });
  if (r.code === 0 && !r.timedOut) {
    log(`goal check passed: ${command}`);
    return undefined;
  }
  return `${r.stdout}\n${r.stderr}`.trim() || `it exited with ${r.code}`;
}

/**
 * Build a group, then review it against the goal and build what is missing, until the reviewer
 * finds nothing new or `autopilot.gapRounds` reviews have run. With `autopilot.goalCheck` that command
 * decides instead: the goal is met when it passes, however many reviews that takes, and the run stops
 * unmet once gapRounds reviews in a row left its output as it was (mechlore: a whole game's design is
 * far more than one plan and three reviews).
 * @param {import('../../core/types.js').Ctx} ctx
 * @param {string} group
 * @param {Parameters<typeof drain>[2]} opts
 * @returns {Promise<import('../../core/types.js').Result>}
 */
export async function buildGroup(ctx, group, opts) {
  const { goalCheck, gapRounds: rounds = DEFAULT_GAP_ROUNDS } = ctx.config.autopilot;
  const parallel = (ctx.config.autopilot.workers ?? 1) > 1;
  /** @type {string | undefined} */
  let before;
  let unmoved = 0;
  /** @type {import('../../core/types.js').Result | undefined} */
  let built;
  for (let round = 1; ; round++) {
    const r = built ?? (await (parallel ? runParallel : drain)(ctx, group, opts));
    // a step waiting on a person (credits, a decision) does not stop the rest of the goal being built.
    // ponytail: parallel runs only (their scheduler skips blocked steps); a serial run stops at the first block
    if (!r.ok && (r.data?.broken || !(parallel && onlyWaiting(readTasks(ctx.root).filter((t) => t.group === group))))) return r;
    const unmet = await unmetGoal(ctx);
    if (goalCheck && !unmet) return { ...r, summary: `${r.summary}; goal check passed` };
    unmoved = unmet === before ? unmoved + 1 : 0;
    before = unmet;
    if (unmet && unmoved >= rounds) {
      return { ok: false, summary: `${r.summary}; the goal is not met: \`${goalCheck}\` still fails, and nothing moved it in ${rounds} review(s) (autopilot.gapRounds). Resume the group to review again`, details: [...(r.details ?? []), tail(unmet, 40)], data: r.data };
    }
    if (!unmet && round > rounds) {
      return rounds ? { ...r, summary: `${r.summary}; gap review stopped after ${rounds} round(s) (autopilot.gapRounds): rerun --group to review again` } : r;
    }
    const review = await reviewGaps(ctx, opts.agent, group, round, unmet);
    if (review.failed) return { ok: false, summary: `${r.summary}; gap review ${round} failed, so the goal was not checked: ${review.failed}. Fix it and resume the group`, details: r.details, data: r.data };
    if (!review.added && !unmet) return r;
    built = review.added ? undefined : r; // nothing new to build: ask again against the same tree
  }
}
