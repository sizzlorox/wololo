import { commitsSince, dirty, heads, snapshot } from '../../core/repos.js';
import { appendFileSync, writeFileSync } from 'node:fs';
import { busyTime, reapOrphans, run } from '../../core/exec.js';
import { ensureDir } from '../../core/files.js';
import { rotate } from '../../core/rotate.js';
import { scratchDir, statePath } from '../../core/state.js';
import { attachGraph } from '../../core/code-graph.js';
import { parseLine } from './activity.js';
import { addActivity, count, setStatus } from './status.js';
import { budgetWait, meter, readRuns, saveRun } from './usage.js';
import { readTask } from '../board/store.js';
import { turnTaken } from '../verify/app/turn.js';
import { verifying } from '../verify/running.js';
import { entriesOf, recorder } from './transcript.js';
import { ownWololoPath } from './own-bin.js';
import { accountDown, markAccountDown } from './account.js';
import { markLimit, untilReset, usageLimit } from './limit.js';

export const DEFAULT_TIMEOUT_MINUTES = 45;
export const DEFAULT_STALL_MINUTES = 20;
/** Tools that wait on a background job. */
const WAIT_TOOL = /(^|__)(wait|await|bashoutput|bash_output|await_job|job_wait|wait_for_\w+)$/i;
/** Waits in a row on one command that make it the reason an agent did not finish. */
const WAITS = 3;
const SPINNER = /^(working|thinking)\.*$/i;
/** Compactions in a row with no tool call or answer between them: the context cannot fit the window. */
export const COMPACTION_LOOP = 3;
export const CONTEXT_LOOP = 'stuck in a compaction loop';
export const CIRCLES = 'going in circles';
/** A compaction loop where every reply was cut off at the output cap: more context cannot help. */
export const OUTPUT_CAP = 'replies cut off at the output limit';
/** Tool calls with no edit (and no file change on disk) before a run counts as going in circles... */
export const CIRCLE_CALLS = 24;
/** ...when at least this many of them repeat an earlier call verbatim. */
export const CIRCLE_REPEATS = 8;
const EDIT_TOOL = /edit|write|patch|create|replace|notebook/i;
const SERVER_ERROR = /retrying \(|server_error|"code":\s*5\d\d|econnrefused|econnreset|fetch failed|socket hang up/i;

/**
 * What to do about a model server that keeps failing. Local servers (LM Studio, llama.cpp) fail in
 * ways the agent CLI only retries, so the run would otherwise sit there until the time limit.
 * @param {string} error
 */
export function serverHint(error) {
  if (/speculative/i.test(error)) return 'This is a speculative-decoding (draft model) error in the model server: turn speculative decoding off (LM Studio: remove the draft model; llama.cpp: drop --model-draft/-md) or update the server.';
  return 'Check the model server: is it running, reachable and not out of memory? Its own log says more.';
}
/** What to do when replies keep getting cut off at the output cap. */
/** How to raise the output cap itself. */
export const OUTPUT_CAP_FIX = 'raise the output limit: omp sends the model\'s maxTokens (~/.omp/agent/models.yml, e.g. modelOverrides maxTokens: 16384), and the server has its own (llama.cpp -n / n_predict, LM Studio max tokens).';
export const OUTPUT_CAP_HINT = `Lower the thinking level (autopilot.thinking: "minimal" or "off"; small windows default to "low") and make sure the model honours it (omp models.yml thinkingFormat, e.g. qwen-chat-template), or ${OUTPUT_CAP_FIX}`;
/** What agent CLIs print when the account itself cannot be used (billing, login, key): the same for every agent until a person fixes it. */
const ACCOUNT = [/can't use your Claude subscription[^\n]*/i, /credit balance is too low[^\n]*/i, /invalid api key[^\n]*/i, /please run \/login[^\n]*/i, /oauth token has expired[^\n]*/i];

/** The account error in an agent's output, if any. @param {string} output */
export const accountProblem = (output) => ACCOUNT.map((re) => re.exec(output)?.[0]).find(Boolean)?.trim();

/**
 * Claude Code's shell limits for an agent: ten minutes by default, and up to the agent's own limit, before
 * a command is cut off or moved to the background. mechlore: a foreground gate was moved to the background
 * at its timeout and the builder slept 240 s at a time on its output file. The stall and agent limits still
 * stop a command that hangs.
 * @param {number} minutes  autopilot.agentTimeoutMinutes (0: no limit)
 */
const shellWait = (minutes) => {
  const most = String((minutes > 0 ? minutes : 180) * 60_000);
  return { BASH_DEFAULT_TIMEOUT_MS: '600000', BASH_MAX_TIMEOUT_MS: most, CLAUDE_CODE_AUTO_BACKGROUND_TIMEOUT_MS: most };
};

/** Processes agents started, by pid and start time (see reaper): what a killed run left behind. */
export const SPAWNED = 'spawned.json';
/** API retries in a row, with no work between, before the agent is stopped: the API is down, not slow. */
const API_RETRIES = 3;
/** First wait before the next agent after the API went down; doubles each time it is still down, up to an hour. */
const API_PAUSE_MS = Number(process.env.WOLOLO_API_PAUSE_MS) || 5 * 60_000;
let apiPause = 0;
/** Agents this process is running, oldest first. The status has room for one: the oldest, then the next. @type {import('./status.js').AgentRun[]} */
const onScreen = [];
const HEARTBEAT_MS =Number(process.env.WOLOLO_HEARTBEAT_MS) || 5 * 60_000;
/** Echo each activity line to the console as it happens (WOLOLO_QUIET=1 for heartbeats only). */
const STREAM = !process.env.WOLOLO_QUIET;


/**
 * What the agent has actually done so far, from git: agents in headless mode mostly print a spinner.
 * @param {string} root
 * @param {string} base  HEAD when the agent started
 */
export function progress(root, base) {
  const changed = dirty(root).length;
  const commits = base ? commitsSince(root, base) : [];
  return `${changed} uncommitted file(s), ${commits.length ? `${commits.length} commit(s), last: "${commits[0].slice(0, 80)}"` : 'no commits yet'}`;
}

/**
 * With autopilot.budget set, wait until the agents of the last few hours (every worker's: they share
 * the usage folder) spent less than it. The agent then starts; one already running is never cut off.
 * ponytail: checked before each agent, so one agent can overshoot by what it spends itself (bounded
 * by agentTimeoutMinutes).
 * @param {import('../../core/types.js').Ctx} ctx @param {string} role @param {(msg: string) => void} log
 */
async function underBudget(ctx, role, log) {
  const budget = ctx.config.autopilot.budget;
  for (let wait = budgetWait(readRuns(ctx.root), budget, Date.now()); wait > 0; wait = budgetWait(readRuns(ctx.root), budget, Date.now())) {
    const until = new Date(Date.now() + wait);
    log(`${role} waits for the token budget (${budget?.tokens} per ${budget?.hours ?? 5}h, autopilot.budget): it starts at about ${until.toTimeString().slice(0, 5)}`);
    setStatus(ctx.root, { summary: `waiting for the token budget until about ${until.toTimeString().slice(0, 5)}` });
    await new Promise((r) => setTimeout(r, Math.min(wait, 10 * 60_000)));
  }
}

/**
 * Run one headless agent: bounded in time, its output kept in .wololo/state/autopilot.log,
 * and a heartbeat so a long run is visibly alive (or visibly stuck).
 * @param {import('../../core/types.js').Ctx} ctx
 * @param {string[]} argv
 * @param {string} role
 * @param {(msg: string) => void} log
 * @param {{ task?: string, learned?: string[], cwd?: string, env?: Record<string, string> }} [meta]  recorded with the run's usage: its step, and the learned skills it was given;
 *   cwd: the checkout it works in, when that is not ctx.root (whose state it is still recorded in); env: added to its environment
 * @returns {Promise<import('../../core/exec.js').ExecResult & { unfinished?: string, raw: string, cutoff?: number, waitingOn?: string }>}  `unfinished` says why the agent did not end on its own; `raw` is stdout before streamed JSON became the answer; `cutoff` is the most output tokens a cut-off reply had
 */
export async function runAgent(ctx, argv, role, log, meta = {}) {
  const base = heads(meta.cwd ?? ctx.root);
  for (let next = argv; ; next = afterLimit(argv, meta.cwd ?? ctx.root, base)) {
    const waited = await untilReset(ctx.root, ({ until, why }) => {
      const when = new Date(until).toLocaleString('sv').slice(0, 16);
      log(`${role} waits: the usage limit is reached (${why}). It starts again at ${when}`);
      setStatus(ctx.root, { summary: `waiting for the usage limit to reset at ${when}` });
    });
    if (waited) setStatus(ctx.root, { summary: undefined });
    const r = await runOnce(ctx, next, role, log, meta);
    const limit = usageLimit({ code: r.code, stdout: r.raw, stderr: r.stderr }, Date.now());
    if (!limit) return r;
    markLimit(ctx.root, limit);
    count(ctx.root, 'usage limit');
  }
}

/**
 * The same agent again, told what the one before it left behind.
 * @param {string[]} argv @param {string} at @param {string} base  HEAD when the first one started
 */
function afterLimit(argv, at, base) {
  const prompt = argv.reduce((a, b) => (b.length > a.length ? b : a), '');
  const note = `\n\nAn agent with this same task was cut off by the account's usage limit (${progress(at, base)}). Its work is on disk: look at \`git status\` and \`git log\`, keep what is right and go on from there.`;
  return dirty(at).length || (base && commitsSince(at, base).length) ? argv.map((a) => (a === prompt ? a + note : a)) : argv;
}

/** @type {(ctx: import('../../core/types.js').Ctx, argv: string[], role: string, log: (msg: string) => void, meta: NonNullable<Parameters<typeof runAgent>[4]>) => ReturnType<typeof runAgent>} */
async function runOnce(ctx, argv, role, log, meta) {
  const at = meta.cwd ?? ctx.root;
  // the error is the CLI's own words, so callers read it as they would from the CLI
  const down = accountDown(ctx.root);
  if (down) return { code: 1, stdout: '', stderr: down, ms: 0, timedOut: false, raw: '', unfinished: `exited 1` };
  await underBudget(ctx, role, log);
  if (apiPause) {
    log(`${role} waits ${Math.round(apiPause / 60_000) || '<1'}m: the model API was not answering`);
    await new Promise((r) => setTimeout(r, apiPause));
  }
  const graph = await attachGraph(ctx.root, argv, scratchDir());
  argv = graph.argv;
  const minutes = ctx.config.autopilot.agentTimeoutMinutes ?? DEFAULT_TIMEOUT_MINUTES;
  ensureDir(statePath(ctx.root));
  const file = statePath(ctx.root, 'autopilot.log');
  const raw = statePath(ctx.root, 'agent-stream.log');
  // ponytail: 5MB per log, 3 generations; make it a setting if someone needs more history
  rotate(file, 5 * 1024 * 1024);
  rotate(raw, 5 * 1024 * 1024);
  appendFileSync(file, `\n===== ${new Date().toISOString()} ${role}: ${argv[0]} =====\n`);
  if (!onScreen.length) writeFileSync(raw, '');
  let last = '';
  let text = '';
  let pending = '';
  let streamed = false;
  const spent = meter();
  // ponytail: the prompt is the longest argv entry for every harness wololo drives
  const prompt = argv.reduce((a, b) => (b.length > a.length ? b : a), '');
  const worker = process.env.WOLOLO_WORKER;
  const label = worker ? `${role} · ${readTask(ctx.root, worker)?.title ?? worker}` : role;
  const transcript = recorder(ctx.root, label, prompt);
  // usage is saved from the first moment, then after every turn: a run that never ends still counts
  const usageRecord = () => ({ type: /** @type {'agent'} */ ('agent'), id: transcript.id, transcript: transcript.id, role: label, ts: new Date(started).toISOString(), promptChars: prompt.length, model, live: true, task: meta.task ?? worker, learned: meta.learned ?? [], ...(graph.offered ? { graph: true } : {}), ...spent.summary() });
  let liveShown = 0;
  /** @type {string | undefined} */
  let model;
  let serverError = '';
  const started = Date.now();
  saveRun(ctx.root, usageRecord());
  const base = heads(at);
  const stallMinutes = ctx.config.autopilot.stallMinutes ?? DEFAULT_STALL_MINUTES;
  const stallMs = stallMinutes * 60_000;
  const abort = new AbortController();
  let stalled = false;
  let compactions = 0;
  /** Of those, compactions because a reply hit the output cap (omp reason "incomplete"). */
  let capped = 0;
  /** The most output tokens a reply had when it was cut off at the output cap. */
  let cutoff = 0;
  let looping = false;
  let retries = 0;
  let apiDown = '';
  /** Tool calls since the last edit or file change. @type {string[]} */
  let calls = [];
  /** How each call reads in the log. @type {Map<string, string | undefined>} */
  const shownAs = new Map();
  let circling = '';
  /** The last shell command it started, and how many wait calls since. */
  let lastCommand = '';
  let waits = 0;
  let lastProgress = started;
  /** HEAD plus the working tree: changes here are progress even when the agent prints nothing. */
  const tree = () => snapshot(at);
  let lastTree = tree();
  const tick = Math.min(60_000, Math.max(100, stallMs / 4));
  /** CPU seconds its processes had used when the stall limit last came up. @type {number | undefined} */
  let lastBusy;
  const watchdog = stallMs > 0
    ? setInterval(() => {
        const now = tree();
        if (now !== lastTree) {
          lastTree = now;
          lastProgress = Date.now();
          calls = [];
          show({ idleSince: new Date(lastProgress).toISOString() });
        } else if (Date.now() - lastProgress >= stallMs && !stalled) {
          // quiet, but a test run or sim it waits on is using cpu: not stalled, look again next tick
          const busy = busyTime(ctx.root, Boolean(process.env.WOLOLO_WORKER));
          // the probe takes a second or two: work that finished meanwhile shows in the files, not the cpu
          const after = tree();
          if (after !== lastTree) {
            lastTree = after;
            lastProgress = Date.now();
          } else if (lastBusy === undefined || busy - lastBusy > tick / 4000 || busy < lastBusy || turnTaken(statePath(ctx.root)) || verifying(statePath(ctx.root), at)) { // a quarter of a core since the last look, a busy process of its ended (the run it waited on finished), its gate queues for the browser another check holds, or a verify of its tree is running
            lastBusy = busy;
            lastProgress = Date.now() - stallMs + tick;
          } else {
            stalled = true;
            abort.abort();
          }
        }
      }, tick)
    : undefined;
  /** @type {import('./status.js').AgentRun} */
  const shown = { role, started: new Date(started).toISOString(), timeoutMinutes: minutes, base, calls: 0, edits: 0, compactions: 0, idleSince: new Date(started).toISOString(), transcript: transcript.id };
  /** @param {Partial<import('./status.js').AgentRun>} patch */
  const show = (patch) => {
    Object.assign(shown, patch);
    if (onScreen[0] === shown) setStatus(ctx.root, { agent: { ...shown } });
  };
  onScreen.push(shown);
  show({});
  count(ctx.root, role.split(' (')[0]);
  /** @param {string} line */
  const consume = (line) => {
    const trimmed = line.trim();
    if (trimmed.startsWith('{')) streamed = true;
    const a = parseLine(line);
    if (trimmed.startsWith('{')) {
      try {
        for (const e of entriesOf(JSON.parse(trimmed))) transcript.add(e);
      } catch {
        // not JSON
      }
      // the model's thinking as it streams, for the TUI; throttled, deltas arrive per token
      if (Date.now() - liveShown > 250) {
        liveShown = Date.now();
        show({ live: transcript.live().slice(-2000), liveOf: transcript.liveOf() });
      }
    }
    if (a.usage) {
      spent.add(a.usage);
      saveRun(ctx.root, usageRecord());
      const u = spent.summary();
      show({ usage: { input: u.input, output: u.output, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite, cost: u.cost, turns: u.turns } });
    }
    if (a.model && a.model !== model) setStatus(ctx.root, { model: (model = a.model) });
    if (SERVER_ERROR.test(trimmed)) {
      serverError = trimmed.slice(0, 300);
      show({ error: serverError });
    } else if (a.kind === 'work' || (!a.kind && trimmed && !SPINNER.test(trimmed))) lastProgress = Date.now();
    if (a.kind === 'work') retries = 0;
    if (a.kind === 'retry' && ++retries >= API_RETRIES && !apiDown) {
      apiDown = `${retries} retries, last: ${a.error}`;
      show({ error: `model API not answering (${apiDown})` });
      abort.abort();
    }
    if (a.tool) show({ calls: (shown.calls ?? 0) + 1, edits: (shown.edits ?? 0) + (EDIT_TOOL.test(a.tool) ? 1 : 0), idleSince: new Date(lastProgress).toISOString() });
    if (a.kind === 'compact' && a.say?.startsWith('compacting')) show({ compactions: (shown.compactions ?? 0) + 1 });
    if (a.kind === 'work') compactions = capped = 0;
    // a heartbeat while a command runs is waiting on it: if the agent stalls, that command is what it hung on
    if (a.kind === 'wait') waits++;
    if (a.tool && a.say) {
      // waiting on a background job (omp wait, claude BashOutput, sleep) is waiting on the last command it started
      if (WAIT_TOOL.test(a.tool) || /^(bash|shell): sleep\b/i.test(a.say)) waits++;
      else if (/^(bash|shell|powershell): /i.test(a.say)) {
        lastCommand = a.say.replace(/^\w+: /, '');
        waits = 0;
      } else if (EDIT_TOOL.test(a.tool)) waits = 0;
      if (EDIT_TOOL.test(a.tool)) calls = [];
      else if (!WAIT_TOOL.test(a.tool)) {
        // compared whole (say is cut to a line); polling a job asks the same thing on purpose
        calls.push(a.key ?? a.say);
        shownAs.set(a.key ?? a.say, a.say);
      }
      const repeats = calls.length - new Set(calls).size;
      if (calls.length >= CIRCLE_CALLS && repeats >= CIRCLE_REPEATS && !circling && !looping) {
        const counts = new Map();
        for (const c of calls) counts.set(c, (counts.get(c) ?? 0) + 1);
        const top = [...counts].sort((x, y) => y[1] - x[1])[0][0];
        circling = `${calls.length} tool calls with no edits, ${repeats} of them repeats (e.g. ${shownAs.get(top)})`;
        abort.abort();
      }
    }
    if (a.cutoff !== undefined) cutoff = Math.max(cutoff, a.cutoff);
    if (a.kind === 'compact' && a.say?.startsWith('compacting') && a.say.includes('(incomplete)')) capped++;
    if (a.kind === 'compact' && a.say?.startsWith('compacting') && ++compactions >= COMPACTION_LOOP && !looping) {
      looping = true;
      abort.abort();
    }
    if (a.text !== undefined) text = a.text;
    if (a.tokens) show({ tokens: a.tokens, idleSince: new Date(lastProgress).toISOString() });
    if (!a.say) return;
    last = a.say;
    appendFileSync(file, `${a.say}\n`);
    addActivity(ctx.root, a.say);
    if (STREAM) process.stderr.write(`  ${role} · ${a.say}\n`);
  };
  const beat = setInterval(() => log(`${role} still running (${Math.round((Date.now() - started) / 60_000)}m): ${progress(at, base)}${last ? `; last: ${last}` : ''}`), HEARTBEAT_MS);
  const r = await run(argv, {
    cwd: at,
    // marks everything the agent runs: it may raise the verification bar, never approve a lower one
    env: { ...ownWololoPath(ctx.root), ...shellWait(minutes), ...ctx.config.autopilot.env, WOLOLO_AGENT: '1', TMPDIR: scratchDir(), ...(ctx.stage ? { WOLOLO_STAGE: ctx.stage } : {}), ...meta.env },
    timeoutMs: minutes > 0 ? minutes * 60_000 : undefined,
    signal: abort.signal,
    // recorded in the state folder too: if this whole run is killed, the next one stops what is left
    reap: statePath(ctx.root, SPAWNED),
    onData: (chunk) => {
      appendFileSync(raw, chunk);
      const lines = (pending + chunk).split(/\r?\n/);
      pending = lines.pop() ?? '';
      lines.forEach(consume);
    },
  });
  graph.drop();
  if (pending) consume(pending);
  clearInterval(beat);
  clearInterval(watchdog);
  if (r.reaped) log(`${role} left ${r.reaped} process(es) running (a background test run or server); stopped them`);
  // the reaper only sees what stayed in its tree; a step's worktree is wololo's, so anything left running
  // from it with no parent is too (v-sim-v2: a vitest started through Git Bash, its chain broken)
  const lost = process.env.WOLOLO_WORKER ? reapOrphans(at) : 0;
  if (lost) log(`${role} left ${lost} orphaned process(es) running in its worktree; stopped them`);
  onScreen.splice(onScreen.indexOf(shown), 1);
  setStatus(ctx.root, { agent: onScreen[0] ? { ...onScreen[0] } : null });
  // every role, not just builders: a merger or planner hitting it means the same for the whole run
  const account = r.code !== 0 ? accountProblem(`${r.stdout}\n${r.stderr}`) : undefined;
  if (account) markAccountDown(ctx.root, account);
  const failing = serverError ? ` Likely cause: the model server keeps failing: ${serverError}. ${serverHint(serverError)}` : '';
  // back off while the API is down, so the next agents do not each sit out their time limit
  apiPause = apiDown ? Math.min(Math.max(apiPause * 2, API_PAUSE_MS), 60 * 60_000) : 0;
  if (apiDown) {
    const msg = `${role}: the model API is not answering (${apiDown}). Stopped (${progress(at, base)}); the next agent starts in ${Math.round(apiPause / 60_000) || '<1'}m.`;
    appendFileSync(file, `\n[wololo] ${msg}\n`);
    log(msg);
  } else if (circling) {
    const msg = `${role} is going in circles: ${circling}. With a small context it forgets what it read and reads it again. Killed (${progress(at, base)}); a fresh agent continues from the files on disk.`;
    appendFileSync(file, `\n[wololo] ${msg}\n`);
    log(msg);
  } else if (looping) {
    const why = capped >= compactions
      ? `its replies keep hitting the model's output-token limit before it acts (omp: "compacting context (incomplete)"${cutoff ? `, cut off at ${cutoff} output tokens` : ''}), usually because it thinks too long. ${OUTPUT_CAP_HINT}`
      : `its context no longer fits the window even after compacting. If this repeats, split the task or give the model a bigger context.`;
    const msg = `${role} is stuck in a compaction loop: ${compactions} compactions with no work in between: ${why} Killed (${progress(at, base)}); a fresh context starts over from the files on disk.`;
    appendFileSync(file, `\n[wololo] ${msg}\n`);
    log(msg);
  } else if (stalled) {
    const msg = `${role} stalled: no progress for ${stallMinutes}m (no output, no file changes) and was killed (${progress(at, base)}${last ? `; last: ${last}` : ''}).${failing} Raise autopilot.stallMinutes if agents legitimately go quiet that long (0 = off).`;
    appendFileSync(file, `\n[wololo] ${msg}\n`);
    log(msg);
  }
  if (r.timedOut) {
    const msg = `${role} timed out after ${minutes}m and was killed (${progress(at, base)}${last ? `; last: ${last}` : ''}).${failing} The task goes on: the gate decides what happens next. Full output: ${file}; raise autopilot.agentTimeoutMinutes if agents need longer`;
    appendFileSync(file, `\n[wololo] ${msg}\n`);
    log(msg);
  }
  const killed = apiDown ? 'api down' : circling ? 'circles' : looping ? 'compaction loop' : stalled ? 'stalled' : r.timedOut ? 'timeout' : '';
  if (killed) count(ctx.root, `killed: ${killed}`);
  // ponytail: the prompt is the longest argv entry for every harness wololo drives; plumb it through if one ever reads it from stdin
  saveRun(ctx.root, { ...usageRecord(), live: false, ...(killed ? { killed } : {}) });
  // killed while waiting on a slow command: the command, not the agent, is the problem
  const waitingOn = (circling || looping || stalled || r.timedOut) && waits >= WAITS && lastCommand ? lastCommand : undefined;
  const unfinished = apiDown ? `the model API was not answering (${apiDown})` : circling ? CIRCLES : looping ? (capped >= compactions ? OUTPUT_CAP : CONTEXT_LOOP) : r.timedOut ? `timed out after ${minutes}m` : stalled ? `stalled for ${stallMinutes}m` : r.code !== 0 ? `exited ${r.code}` : undefined;
  // Streamed JSON is for machines; callers show the agent's answer (and stderr, where errors go).
  return { ...r, ...(streamed ? { stdout: text } : {}), raw: r.stdout, unfinished, ...(cutoff ? { cutoff } : {}), ...(waitingOn ? { waitingOn } : {}) };
}
