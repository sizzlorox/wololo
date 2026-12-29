import { statSync } from 'node:fs';
import { raise } from '../guard/lock.js';
import { listShots } from '../verify/app/run.js';
import { goalText, mcpMentions, missingServers, stepTools, unusedServers } from '../guard/tools.js';
import { aheadOfMainHeads, changedSince, commitAll, commitsSince as since, dirty, forkPoints, heads, listRepos, repoDir, snapshot } from '../../core/repos.js';
import { sh } from '../../core/exec.js';
import { CONFIG_FILE, recordEvent } from '../../core/state.js';
import { shortHash, tail } from '../../core/text.js';
import { commands as boardCommands } from '../board/command.js';
import { readTask } from '../board/store.js';
import { allSteps, largeSteps } from '../verify/command.js';
import { clearStepBase, markStepBase } from '../verify/blast.js';
import { clip, contextRules, failureBudget, overflowHint } from './budget.js';
import { coresRule } from '../../core/throttle.js';
import { count, noteEverywhere, setStatus } from './status.js';
import { answers, builderPrompt, fixerPrompt, VERIFIER_FOCUS, verifierPrompt } from './prompts.js';
import { fixFindings, hunt } from './hunt.js';
import { codeGraph, indexCheckout, projectLine } from '../../core/code-graph.js';
import { workingTree } from '../../core/git.js';
import { configProblem, refreshConfig } from './adopt.js';
import { accountProblem, CONTEXT_LOOP, OUTPUT_CAP, OUTPUT_CAP_FIX, runAgent } from './agent.js';
import { agentArgv } from './argv.js';
import { learnedFor } from '../learn/store.js';
import { climbRounds, hillClimb, judgedGate } from './climb.js';
import { protectedHere } from './branch.js';
import { activeProbes } from '../probes/run.js';
import { loggedDefects } from '../probes/command.js';
import { opensPages } from '../probes/learn.js';

/**
 * What the gate's learned probes check, one line each, for the builder to build toward. Only where the
 * gate opens a page they run on (a url check, not a canvas), or a new project whose goal is a web page
 * (its builder adds that check): a CLI or a game's builder is not told.
 * @param {import('../../core/types.js').Ctx} ctx @param {string} goal
 */
export const probeLines = (ctx, goal) => {
  const newWeb = !allSteps(ctx).some((s) => s.app) && /\b(web ?page|web app|website|html|browser|static page)\b/i.test(goal);
  return opensPages(ctx) || newWeb ? activeProbes(ctx.root).map((p) => `${p.title}: ${p.body}`) : [];
};

const board = Object.fromEntries(boardCommands.map((c) => [c.name, c]));

export const UNVERIFIABLE =
  'nothing can be verified yet: no verify steps and no project wololo recognises (package.json, Cargo.toml, pyproject.toml, go.mod). Scaffold the project with a test command, or add one with `wololo verify add <name> <command>`';

/**
 * Subjects of the commits made since `base`, newest first.
 * @param {string} root
 * @param {string} base
 */
const commitsSince = (root, base) => (base ? since(root, base).slice(0, 15) : []);

/**
 * Uncommitted files (`git status --short`), so a fresh agent knows what was left without exploring.
 * @param {string} root
 */
export const dirtyFiles = (root) => dirty(root).slice(0, 30);

/** @param {string} msg */
export const log = (msg) => {
  process.stderr.write(`[autopilot] ${msg}\n`);
  noteEverywhere(msg);
};

/**
 * Content fingerprint: the tree the checkout holds, committed or not. Commits that restore an
 * earlier state hash the same, which is how verifier ping-pong is caught. (Not snapshot(): it knows an
 * untracked file by name only, so a fix to a file the builder left uncommitted read as "nothing changed"
 * and landed without another gate.)
 * @param {string} root
 */
const fingerprint = (root) => {
  const trees = listRepos(root).map((r) => workingTree(repoDir(root, r)));
  return trees.every(Boolean) ? trees.join(' ') : snapshot(root);
};

/** Same failure modulo timings, counts and line numbers. @param {string} failures */
const failureKey = (failures) => shortHash(failures.replace(/\d+(\.\d+)?/g, 'N'));

const DOCS = /(^|\/)docs\/|\.(md|mdx|txt|rst)$/i;

/**
 * Everything the task changed (commits since it started plus the working tree) is documentation.
 * @param {string} root
 * @param {string} base
 */
function docsOnly(root, base) {
  if (!base) return false;
  const files = changedSince(root, base);
  return files.length > 0 && files.every((f) => DOCS.test(f));
}

/**
 * `verify: FAIL cargo-test; rubric: score 0.5 < 0.8`: enough to see what is red without the log.
 * @param {{ parts: { name: string, ok: boolean, detail: string[] }[] }} gate
 */
const redSummary = (gate) =>
  gate.parts
    .filter((p) => !p.ok)
    .map((p) => {
      const first = p.detail.map((d) => d.split('\n')[0].trim()).filter(Boolean).slice(0, 2).join(', ');
      return first ? `${p.name}: ${first.slice(0, 120)}` : p.name;
    })
    .join('; ');

/**
 * Splitting a step does not make a command faster: say which command, and what to do.
 * @param {string} command @param {number} [minutes]
 */
export const slowCheck = (command, minutes) =>
  `the builder kept waiting on \`${command.slice(0, 160)}\`, which takes longer than an agent may run (autopilot.agentTimeoutMinutes = ${minutes ?? 45}). Make that check faster (fewer seeds or years, a coarser tick, a smaller sample) or raise the limit`;

/**
 * Commits this checkout has that its main checkout's branches do not, over every repo: 0 outside a
 * worker's worktree.
 * @param {string} root
 */
function aheadOfMain(root) {
  return process.env.WOLOLO_WORKER ? aheadOfMainHeads(root) : 0;
}

/**
 * A step's builder already finished and nothing reopened it since (a block), so a resumed run goes
 * straight to the gate. ponytail: read from the notes autopilot writes; a release leaves no note, so it
 * does not force a rebuild.
 * @param {string[]} notes
 */
export function builtAlready(notes) {
  const at = notes.findLastIndex((s) => / autopilot: builder\b| blocked: /.test(s));
  const last = notes[at] ?? '';
  // a person answered a block, after the last builder: a builder has to read it (answers() puts it in the
  // prompt). Once one has, its "finished" comes later and the step is built.
  const answer = answers(notes).at(-1);
  if (answer && notes.slice(at + 1).some((s) => s.endsWith(answer))) return false;
  return / autopilot: builder \(\S+\) finished$/.test(last);
}

/** @param {{ parts: { name: string, ok: boolean, detail: string[] }[] }} gate */
export const gateFailures = (gate) => gate.parts.filter((p) => !p.ok).flatMap((p) => [p.name, ...p.detail]).join('\n');

/**
 * @typedef {object} LoopOpts
 * @property {string} agent
 * @property {string[]} focuses
 * @property {number} max
 * @property {boolean} [merge]
 * @property {string} [goal]       build this first
 * @property {string} [judgeGoal]  what the judge scores the work against when there is no goal to build
 *   (a merger's fix-up loop): without it every round was red on "pending judgment"
 * @property {import('../board/store.js').Task} [task]  claim, note, done/block
 * @property {import('./prompts.js').Handoff} [handoff]
 * @property {import('./prompts.js').Peers} [peers]  parallel run: the other steps building now
 * @property {boolean} [split]     a builder that cannot finish hands the step back to be split (data.split) instead of blocking it
 */

/**
 * Build (optional), then loop until the gate is green and verifiers find nothing.
 * Stops early when stuck: the same failure survives `stuckAfter` fixes, or verifiers revisit a state.
 * @param {import('../../core/types.js').Ctx} ctx
 * @param {LoopOpts} opts
 * @returns {Promise<import('../../core/types.js').Result>}
 */
export async function runLoop(ctx, opts) {
  try {
    return await stepLoop(ctx, opts);
  } finally {
    if (!process.env.WOLOLO_WORKER) clearStepBase(ctx.root);
  }
}

/** @param {import('../../core/types.js').Ctx} ctx @param {LoopOpts} opts @returns {Promise<import('../../core/types.js').Result>} */
async function stepLoop(ctx, opts) {
  const { root } = ctx;
  let { config } = ctx;
  const { task } = opts;
  const window = config.autopilot.contextWindow;
  const rules = [...contextRules(window), ...coresRule(config.autopilot.cpus)];
  const stuckAfter = config.autopilot.stuckAfter ?? 2;

  const graph = codeGraph(root, opts.agent, config.autopilot.lean ?? true);
  /** this checkout's name in the code graph @type {string | undefined} */
  let project;
  const index = async () => {
    if (graph) project = await indexCheckout(graph, root, { worktree: Boolean(process.env.WOLOLO_WORKER) });
  };

  /** @param {string} role @param {string} prompt @param {{ cwd: string, env: Record<string, string> }} [at]  a checkout of its own to work in */
  const spawnAgent = async (role, prompt, at) => {
    const t = opts.task;
    const learned = learnedFor(root, { role, touches: t?.touches ?? [], text: t ? `${t.title}\n${t.body}` : (opts.goal ?? '') });
    const argv = agentArgv(config, opts.agent, prompt + projectLine(project) + learned.text, { root: at?.cwd ?? root, role });
    const r = await runAgent(ctx, argv, role, log, { task: t?.id, learned: learned.ids, ...at });
    const output = tail(`${r.stdout}\n${r.stderr}`, 15);
    const overflow = overflowHint(output, config.autopilot);
    log(`${argv[0]} exited ${r.code}\n${output}${overflow ? `\n${overflow}` : ''}`);
    // A non-interactive CLI can return success even when every tool call was denied.
    // an account the CLI cannot use fails every agent alike: a person fixes it, retries and splits only add steps
    const account = r.code !== 0 ? accountProblem(output) : undefined;
    if (account) return { ...r, unfinished: undefined, blocked: `the agent CLI cannot use its account: ${account}` };
    const blocked = r.stdout.match(/^WOLOLO_BLOCKED:[ \t]*(.*)$/m)?.[1] ||
      (r.stderr.includes('helper_unknown_error: setup refresh had errors') &&
       /blocked|unable|could not|cannot|no changes made/i.test(r.stdout) ? 'sandbox setup failed' : undefined);
    return { ...r, blocked };
  };
  /** @param {string} name @param {Record<string, any>} args */
  const onTask = async (name, args) => {
    if (task) await board[name].run({ id: task.id, ...args }, ctx);
  };
  /** @param {string} reason @param {Record<string, unknown>} data */
  const fail = async (reason, data) => {
    recordEvent(root, { type: 'autopilot', ok: false, agent: opts.agent, reason, ...data });
    await onTask('task block', { on: 'human', reason: `autopilot: ${reason}` });
    return { ok: false, summary: `${reason}: a human (or a better environment) is needed`, data };
  };

  // resumed after its builder finished (a restart, a crash): the work is on the branch, the gate is next,
  // and what verifiers and judges look at is the whole step since main, not what came after the restart
  const ahead = task ? aheadOfMain(root) : 0;
  const resumed = task && builtAlready(task.notes ?? []) ? ahead : 0;
  // a step's branch already holding work (a block, then a release: the builder runs again and may change
  // nothing) is still the change; v-sim-v2: verifiers got an empty diff from HEAD and blocked the step
  const base = ahead ? forkPoints(root) : heads(root);
  // one worker builds in the main checkout, which has no fork point: say where the step began so every
  // gate in it runs only its blast radius (workers share the state folder, so only a lone run marks it)
  if (!process.env.WOLOLO_WORKER && (config.autopilot.workers ?? 1) === 1) markStepBase(root, base);
  const started = Date.now();
  if (task) {
    const claimed = await board['task claim'].run({ id: task.id, agent: `autopilot:${opts.agent}` }, ctx);
    if (!claimed.ok) return claimed;
  }
  // a tool the step depends on must be there, or the agent writes a stand-in and calls it done
  const goalServers = mcpMentions(goalText(root, task?.goal ?? opts.goal ?? ''));
  const servers = stepTools(task ?? { title: opts.goal ?? '' }, goalServers);
  const absent = missingServers(servers, root, opts.agent, config.autopilot.lean ?? true);
  if (absent.length) return fail(`this step needs the ${absent.join(', ')} MCP server${absent.length > 1 ? 's' : ''}, which ${opts.agent} does not have here (looked in this repo's MCP files and ${opts.agent}'s own settings for this project). Add it, then retry; if the step does not need it, edit the step so it does not name it`, { iterations: 0, findings: 0 });
  await index();
  if (resumed && task) log(`${task.title}: its builder already finished (${resumed} commit(s) on the branch); going on to the gate`);
  if (opts.goal && !resumed) {
    log(`builder: ${opts.goal.split('\n')[0]}`);
    let built = await spawnAgent('builder', builderPrompt(config.bin, opts.goal, { handoff: opts.handoff, rules, peers: opts.peers, large: largeSteps(ctx), probes: probeLines(ctx, opts.goal) }));
    /** @param {typeof built} r  out of context: a fresh agent with the same step would run out again */
    const ranOut = (r) => r.unfinished === CONTEXT_LOOP || !!overflowHint(tail(`${r.stdout}\n${r.stderr}`, 30), config.autopilot);
    // A green gate after a cut-off builder only proves the half that exists works: finish it first.
    for (let n = 1; built.unfinished && n <= stuckAfter && !(opts.split && ranOut(built)); n++) {
      // Cut off at the output cap: smaller steps cannot help, thinking less can.
      if (built.unfinished === OUTPUT_CAP) {
        const at = built.cutoff ? ` (${built.cutoff} output tokens)` : '';
        if (config.autopilot.thinking === 'off') break;
        log(`builder's replies were cut off at the output limit${at}; retrying with thinking off for the rest of this run`);
        config = { ...config, autopilot: { ...config.autopilot, thinking: 'off' } };
        ctx.config = config;
      }
      log(`builder did not finish (${built.unfinished}); a fresh builder continues it (${n}/${stuckAfter})`);
      await onTask('task note', { note: `autopilot: builder did not finish (${built.unfinished}); continuing (${n}/${stuckAfter})` });
      const resume = { reason: built.unfinished, landed: commitsSince(root, base), dirty: dirtyFiles(root) };
      built = await spawnAgent('builder', builderPrompt(config.bin, opts.goal, { handoff: opts.handoff, rules, resume, peers: opts.peers, large: largeSteps(ctx), probes: probeLines(ctx, opts.goal) }));
    }
    if (built.unfinished === OUTPUT_CAP) return fail(`the builder's replies are cut off at ${built.cutoff ? `${built.cutoff} output tokens` : 'the output limit'}${config.autopilot.thinking === 'off' ? ' even with thinking off' : ''}; ${OUTPUT_CAP_FIX}`, { iterations: 0, findings: 0 });
    if (built.unfinished && built.waitingOn) return fail(slowCheck(built.waitingOn, config.autopilot.agentTimeoutMinutes), { iterations: 0, findings: 0 });
    if (built.unfinished && opts.split) return { ok: false, summary: `the builder did not finish (${built.unfinished})`, data: { split: built.unfinished, context: ranOut(built) } };
    if (built.unfinished) return fail(`the builder did not finish in ${stuckAfter + 1} attempt(s) (last: ${built.unfinished}); split the task or give agents more time (autopilot.agentTimeoutMinutes)`, { iterations: 0, findings: 0 });
    if (built.blocked) return fail(`builder blocked: ${built.blocked}`, { iterations: 0, findings: 0 });
    await onTask('task note', { note: `autopilot: builder (${opts.agent}) finished` });
    // the builder stopped to ask a person (out of credits, a decision): its question stands, the step waits
    const asked = task ? readTask(root, task.id) : undefined;
    if (asked?.status === 'blocked') {
      recordEvent(root, { type: 'autopilot', ok: false, agent: opts.agent, reason: 'the builder asked a human' });
      return { ok: false, summary: `the builder asked a human: ${asked.blockedWhy ?? asked.blockedOn}`, data: { iterations: 0, findings: 0 } };
    }
  }

  /** @type {Map<string, number>} */
  const fixes = new Map();
  const seen = new Set();
  let findings = 0;
  /** @type {boolean | undefined} */
  let skipVerifiers;
  /** the last verifier round fixed only rare cases: the next green gate lands without another round */
  let rareOnly = false;
  /** verifier rounds that fixed something: autopilot.verifierRounds caps them, apart from the fixers' --max */
  let rounds = 0;
  /** @param {number} i @param {string} [caveat] */
  const land = async (i, caveat) => {
    // The gate verified the working tree, not HEAD: commit it, or the next builder inherits a dirty tree it has to re-read.
    const left = dirtyFiles(root);
    const guard = protectedHere(root, config.autopilot.protectedBranches);
    if (guard) return fail(guard, { iterations: i, findings });
    // a planned step's own tool list is what it must call; one it only mentions ("pack the PixelLab
    // sheets into atlases") it may just use the output of. A lone goal has no list: its text decides.
    const must = !task || Array.isArray(task.tools) ? servers : [];
    const unused = unusedServers(root, must, { task: task?.id, since: started, agent: opts.agent, lean: config.autopilot.lean ?? true });
    if (unused.length) return fail(`this step depends on ${unused.join(', ')}, but no agent called ${unused.length > 1 ? 'them' : 'it'} (checked every tool call in this step's transcripts). Work that should come from a tool was made some other way; redo it with the tool, or edit the step if it does not need it`, { iterations: i, findings });
    if (left.length) {
      const title = (task?.title ?? opts.goal?.split('\n')[0] ?? 'autopilot').slice(0, 100);
      const done = commitAll(root, `${title} (autopilot: landed, gate green)`);
      log(done.length ? `committed ${left.length} file(s) the agents left uncommitted${done[0] === '.' ? '' : ` (${done.join(', ')})`}` : 'could not commit what the agents left');
    }
    // landed green: whatever verification it added is the bar from now on (a worker's lands at merge).
    // Not from a step's worktree either (a merger's fixer loop): v-sim-v2, the lock took step -122's tree,
    // its merge then failed, and every later step failed the ratchet on tests main never had.
    if (!process.env.WOLOLO_WORKER && ctx.stage !== 'step') raise(ctx, `autopilot: ${task?.id ?? 'goal'}`);
    let merged = '';
    if (opts.merge) {
      const m = await sh(config.autopilot.mergeCommand, { cwd: root });
      merged = m.code === 0 ? 'merged' : `merge failed: ${tail(m.stderr, 5)}`;
    }
    // what it looked like when it landed, for a human sampling the work (Review tab, or open the file)
    const shots = listShots(root).filter((f) => statSync(f).mtimeMs >= started);
    const summary = `landed after ${i} iteration(s), ${findings} verifier finding(s)${caveat ? ` (${caveat})` : ''}${merged ? `; ${merged}` : ''}${shots.length ? `; screenshots: ${shots.join(', ')}` : ''}`;
    recordEvent(root, { type: 'autopilot', ok: true, iterations: i, findings, agent: opts.agent });
    await onTask('task done', { note: `autopilot: ${summary}` });
    return { ok: true, summary, data: { iterations: i, findings } };
  };

  for (let i = 1; i <= opts.max; i++) {
    const broken = configProblem(root);
    ctx = refreshConfig(ctx, log);
    config = ctx.config;
    const gate = broken ? undefined : await judgedGate(ctx, { goal: opts.goal ?? opts.judgeGoal, base, spawn: spawnAgent });
    if (gate) {
      setStatus(root, { gate: gate.ok ? 'green' : `red: ${redSummary(gate)}`, gateAt: new Date().toISOString() });
      count(root, gate.ok ? 'gate green' : 'gate red');
    }
    if (!gate?.ok) {
      if (gate && !allSteps(ctx).length) return fail(UNVERIFIABLE, { iterations: i, findings });
      const failures = gate ? gateFailures(gate) : `${CONFIG_FILE} is not valid: ${broken}\nwololo cannot read its verify steps (nor add the project's) until it is fixed. Fix the file, then run ${config.bin} gate.`;
      const key = failureKey(failures);
      const tried = fixes.get(key) ?? 0;
      if (tried >= stuckAfter) return fail(`stuck: the same gate failure survived ${tried} fix attempt(s)`, { iterations: i, findings });
      fixes.set(key, tried + 1);
      log(`iteration ${i}: ${gate ? `gate red (${redSummary(gate)})` : `${CONFIG_FILE} is not valid`} → fixer${tried ? ` (retry ${tried})` : ''}`);
      await spawnAgent('fixer', fixerPrompt(config.bin, clip(failures, failureBudget(window)), { retry: tried > 0, rules }));
      continue;
    }
    seen.add(fingerprint(root));
    // Decided once, at the first green gate: later verifier edits must not flip the task into "docs-only".
    // nothing changed (an earlier step already did this one, or the builder did nothing): a verifier told to
    // review the diff found none and stopped the run blocked on a human (the todo example's plan). It checks the
    // task against the code as it is instead: already met, it lands; not met, the verifier does it or blocks.
    const untouched = !!base && opts.focuses.length > 0 && changedSince(root, base).length === 0;
    skipVerifiers ??= opts.focuses.length > 0 && !untouched && docsOnly(root, base);
    if (skipVerifiers) log(`iteration ${i}: gate green; docs-only change, skipping verifiers (nothing to fuzz)`);
    if (untouched) log(`iteration ${i}: gate green but nothing changed since the step began: a verifier checks the task is already met`);
    let changed = false;
    // the todo example: rounds 2-5 cost more than the builder and round 1 together and found rarer and rarer
    // cases; a round whose every finding was rare means the common ones are done
    if (rareOnly && !skipVerifiers) log(`iteration ${i}: gate green; the last verifier round fixed only rare cases, so no further round`);
    const enough = rounds >= (config.autopilot.verifierRounds ?? Infinity);
    if (enough && !rareOnly && !skipVerifiers) log(`iteration ${i}: gate green after ${rounds} verifier round(s) (autopilot.verifierRounds), so no further round`);
    const logged = loggedDefects(root).length;
    const focuses = skipVerifiers || rareOnly || enough ? [] : opts.focuses;
    // (an unchanged step has no diff to hunt in: one verifier checks it against its task, and does it if it must)
    const hunters = focuses.length && !untouched ? Math.min(config.autopilot.hunters ?? 0, VERIFIER_FOCUS.length) : 0;
    if (hunters) {
      const before = fingerprint(root);
      // each round takes up the focuses where the last one stopped
      const turn = Array.from({ length: hunters }, (_, n) => VERIFIER_FOCUS[(rounds * hunters + n) % VERIFIER_FOCUS.length]);
      log(`iteration ${i}: gate green → ${hunters} verifier(s) at once (${turn.join('; ')})`);
      const large = largeSteps(ctx);
      await index(); // their copies hold what this checkout does: one index serves them all
      const found = await hunt(root, { bin: config.bin, base, goal: opts.goal ?? '', focuses: turn, large, spawn: spawnAgent, log });
      if (found.failed) return fail(`verifier blocked: ${found.failed}`, { iterations: i, findings });
      if (found.findings.length) {
        log(`iteration ${i}: ${found.findings.length} finding(s) → fixer`);
        const unfixed = await fixFindings({ bin: config.bin, base, findings: found.findings, tries: stuckAfter, rules, large, spawn: spawnAgent });
        if (unfixed) return fail(`the fixer did not finish the verifiers' findings: ${unfixed}`, { iterations: i, findings });
      }
      const now = fingerprint(root);
      if (now !== before) {
        if (seen.has(now)) return fail('stuck: verifiers returned the code to a state already seen (ping-pong)', { iterations: i, findings });
        seen.add(now);
        changed = true;
        findings += found.findings.length;
      } else if (found.findings.length) log(`iteration ${i}: the fixer changed nothing: it judged none of the findings real`);
    }
    for (const focus of hunters ? [] : focuses) {
      const before = fingerprint(root);
      log(`iteration ${i}: gate green → verifier (${focus})`);
      const verdict = await spawnAgent(`verifier (${focus})`, verifierPrompt(config.bin, focus, base, { large: largeSteps(ctx), ...(untouched ? { unchanged: opts.goal ?? '' } : {}) }));
      if (verdict.blocked || verdict.unfinished) return fail(`verifier blocked: ${verdict.blocked || verdict.unfinished}`, { iterations: i, findings });
      const now = fingerprint(root);
      if (now === before) continue;
      if (seen.has(now)) return fail('stuck: verifiers returned the code to a state already seen (ping-pong)', { iterations: i, findings });
      seen.add(now);
      changed = true;
      findings++;
    }
    if (changed) {
      rounds++;
      const fresh = loggedDefects(root).slice(logged);
      rareOnly = fresh.length > 0 && fresh.every((d) => d.rare);
      continue;
    }
    // works and nothing more to fix: hill-climb it against the rubric before it lands
    if (opts.goal) await hillClimb(ctx, { goal: opts.goal, base, rounds: climbRounds(config.autopilot, opts.goal), title: (task?.title ?? opts.goal.split('\n')[0]).slice(0, 100), spawn: spawnAgent, log });
    return land(i);
  }
  // Verifiers past --max are still polishing, not blocking: the gate is the merge bar, so a green gate lands.
  const last = await judgedGate(ctx, { goal: opts.goal ?? opts.judgeGoal, base, spawn: spawnAgent });
  if (last.ok) return land(opts.max, 'verifiers still finding things');
  return fail(`did not converge in ${opts.max} iterations`, { iterations: opts.max, findings });
}
