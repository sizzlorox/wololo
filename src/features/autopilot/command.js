import { reapRecorded } from '../../core/exec.js';
import { basename, dirname, join, resolve } from 'node:path';
import { readText } from '../../core/files.js';
import { startKeeper, throttle } from '../../core/throttle.js';
import { appBlocker, failingApps, startBlocker } from './preflight.js';
import { addAppRepair } from './screens.js';
import { recordSelf } from '../guard/self.js';
import { gitOut } from '../../core/git.js';
import { launch } from '../watch/actions.js';

import { readTask } from '../board/store.js';
import { DEFAULT_GROUP } from '../board/command.js';
import { heads } from '../../core/repos.js';
import { afterMerge } from './outer.js';
import { checkMcpFiles } from '../doctor/mcp.js';
import { goalBlocker } from '../guard/tools.js';
import { cpSync, existsSync } from 'node:fs';
import { templatePath } from '../../core/templates.js';
import { dropScratch, statePath, wololoPath } from '../../core/state.js';
import { runGate } from '../gate/command.js';
import { judgedScores } from './climb.js';
import { agentArgv } from './argv.js';
import { DEFAULT_STALL_MINUTES, SPAWNED } from './agent.js';
import { clearAccountDown } from './account.js';
import { clearLimit } from './limit.js';
import { contextRules, windowLabel } from './budget.js';
import { gateFailures, log, runLoop } from './loop.js';
import { detectWindow } from './window.js';
import { count, setStatus, startStatus } from './status.js';
import { VERSION } from '../../core/version.js';
import { plan } from './plan.js';
import { measureCommand } from './measure.js';
import { hillclimbCommand } from './hillclimb.js';
import { runSync } from '../sync/command.js';
import { leanLeavesOut } from '../../core/mcp-servers.js';
import { runWorker } from './worker.js';
import { tasteSample } from './taste.js';
import { offerUpdates } from '../companions/update.js';
import { clean } from '../clean/clean.js';
import { ensureBranch, rememberBranch, repoBases } from './branch.js';
import { buildGroup } from './review.js';
import { builderPrompt, fixerPrompt, plannerPrompt, VERIFIER_FOCUS, hunterPrompt, verifierPrompt } from './prompts.js';

export { agentArgv };

/** @type {import('../../core/types.js').Command[]} */
export const commands = [
  {
    name: 'autopilot',
    summary: 'Build hands-off, then loop until it can land: fixer turns the gate green, verifiers fuzz it. --plan splits a big goal into small tasks for small context windows.',
    mcp: false,
    options: {
      goal: { type: 'string', description: 'Feature to build first (a builder agent implements it, then the loop hardens it)' },
      goalFile: { type: 'string', description: 'Read the goal from this file (a multi-line goal: on Windows, npx and .cmd shims cut a --goal argument at its first line break)' },
      plan: { type: 'boolean', description: 'With --goal: a planner splits it into small board tasks, built one at a time by fresh agents' },
      group: { type: 'string', description: 'Build (or resume) every open task in this board group, in order' },
      task: { type: 'string', description: 'Board task id to build: claims it, notes progress, marks it done when landed or blocked on human if not' },
      agent: { type: 'string', description: 'Harness to drive headlessly (claude, codex, copilot, cursor, gemini, opencode, amp, aider, omp; default autopilot.agent)' },
      verifiers: { type: 'number', description: 'Verifier passes per green gate (tune to cost)' },
      max: { type: 'number', description: 'Max iterations per task' },
      fixApp: { type: 'boolean', description: 'When an app step already fails, start anyway: with --plan or --group, repairing it is the first step' },
      dryRun: { type: 'boolean', description: 'Show what would run without spawning agents' },
    },
    async run(input, ctx) {
      const { config, root } = ctx;
      if (input.goalFile) {
        if (input.goal) return { ok: false, summary: 'use one of --goal or --goal-file', exitCode: 2 };
        const text = readText(resolve(ctx.cwd ?? process.cwd(), input.goalFile));
        if (!text?.trim()) return { ok: false, summary: `no goal in ${input.goalFile}`, exitCode: 2 };
        input = { ...input, goal: text.trim() };
      }
      const agent = input.agent ?? config.autopilot.agent;
      const verifiers = Math.min(input.verifiers ?? config.autopilot.verifiers, VERIFIER_FOCUS.length);
      const opts = { agent, focuses: VERIFIER_FOCUS.slice(0, verifiers), max: input.max ?? config.autopilot.maxIterations };
      const modes = ['goal', 'task', 'group'].filter((m) => input[m]);
      if (modes.length > 1) return { ok: false, summary: `use one of --goal, --task or --group, not ${modes.map((m) => `--${m}`).join(' and ')}`, exitCode: 2 };
      if (input.plan && !input.goal) return { ok: false, summary: '--plan needs --goal', exitCode: 2 };
      const task = input.task ? readTask(root, input.task) : undefined;
      if (input.task && !task) return { ok: false, summary: `no task ${input.task}` };
      const goal = task ? [task.title, task.body].filter(Boolean).join('\n\n') : input.goal;
      // unset: ask the model server what it has loaded, once per run (workers get it handed down)
      // (a custom autopilot.command runs who knows what model: nothing to ask)
      if (!config.autopilot.contextWindow && !config.autopilot.command?.length) {
        const handed = Number(process.env.WOLOLO_CONTEXT_WINDOW);
        const found = handed ? { tokens: handed, from: '' } : await detectWindow(agent);
        if (found) {
          config.autopilot.contextWindow = found.tokens;
          process.env.WOLOLO_CONTEXT_WINDOW = String(found.tokens);
          if (found.from) log(`context window: ${Math.round(found.tokens / 1000)}k (${found.from}); plan steps and agent rules are sized to it. autopilot.contextWindow overrides it`);
        }
      }
      const window = config.autopilot.contextWindow;

      if (input.dryRun) {
        const gate = await runGate(ctx, { judge: judgedScores(root) });
        const loop = gate.ok ? (config.autopilot.hunters && opts.focuses.length ? VERIFIER_FOCUS.slice(0, config.autopilot.hunters).map((f) => hunterPrompt(config.bin, f, { base: '', goal: goal ?? '', file: '<findings.json>' })) : opts.focuses.map((f) => verifierPrompt(config.bin, f))).map((p) => agentArgv(config, agent, p)) : [agentArgv(config, agent, fixerPrompt(config.bin, gateFailures(gate)))];
        const first = input.plan
          ? [agentArgv(config, agent, plannerPrompt(config.bin, goal, '.wololo/state/plan.json', { window: windowLabel(window), maxTasks: 30 }))]
          : goal
            ? [agentArgv(config, agent, builderPrompt(config.bin, goal, { rules: contextRules(window) }))]
            : [];
        const plan = [...first, ...loop];
        const head = input.plan ? 'planner, then a builder per task, a gap review against the goal, then ' : goal ? 'builder, then ' : '';
        return { ok: true, summary: `dry run: ${head}gate ${gate.ok ? 'green → verifiers' : 'red → fixer'} using ${agent}`, details: plan.map((argv) => argv.map((a) => (a.includes(' ') ? JSON.stringify(a) : a)).join(' ')), data: { gate, plan } };
      }

      const cannot = startBlocker(root, config, agent);
      if (cannot) return { ok: false, summary: cannot, exitCode: 2 };

      // In a terminal: run in the background and open the dashboard, which can retry, skip and stop it.
      if (process.stdout.isTTY && !process.env.WOLOLO_DETACHED) {
        launch(root, process.argv.slice(2));
        await new Promise((r) => setTimeout(r, 500)); // let the run write its status before the first frame
        const { openTui } = await import('../tui/command.js');
        await openTui(ctx, { tab: 'autopilot' });
        return { ok: true, summary: '', stdout: '' };
      }
      if (!process.env.WOLOLO_WORKER) {
        const tidy = clean(root);
        if (tidy.actions.length) log(`housekeeping: freed ${(tidy.freed / 1024 / 1024).toFixed(1)}MB (${tidy.actions.length} action(s); wololo clean --dry-run shows what it does)`);
        // before any agent starts, so an update the person accepts is what this run's agents carry
        if (!input.dryRun) await offerUpdates(ctx, log);
        // a run that was killed (or crashed) leaves its agents' test runs and servers going
        const left = reapRecorded(statePath(root, SPAWNED));
        if (left) log(`stopped ${left} process(es) the agents of an earlier run started and left running`);
        // what wololo's own code is now: every gate in this run fails if an agent changes it
        recordSelf(root);
        // the machine is a person's: everything this run starts inherits a lower priority and a capped core
        // set. Already inside a capped run (WOLOLO_CPUS set: a parent run, a capped test suite), it has
        // that: one more cap and keeper per run made wololo's suite overrun its time limit.
        if (!process.env.WOLOLO_CPUS) {
          throttle(process.pid, config.autopilot.cpus);
          // ...and keeps it: Chromium starts its children with a fresh core set (a Playwright child used 16 cores)
          const trees = join(dirname(root), `.${basename(root)}-wololo-worktrees`);
          // (the worktrees are wololo's; the main checkout may run the person's own dev server, left alone).
          // From its own process: this one blocks on synchronous checks, and a timer here could not fire.
          // ...and kills any one of its processes past a memory ceiling (a leaking browser grew to 9 GB twice
          // in a day), and its biggest one when the machine runs low (a PC hung with nothing in the logs)
          if (process.platform === 'win32') startKeeper(process.pid, config.autopilot.cpus, [trees], undefined, { maxMB: (config.autopilot.maxProcessGB ?? 6) * 1024, minFreeMB: 4096, log: statePath(root, 'killed.jsonl') });
        }
      }
      if (!process.env.WOLOLO_WORKER) {
        const on = ensureBranch(root, goal ?? input.group ?? 'autopilot', { key: input.group ?? task?.group, patterns: config.autopilot.protectedBranches, bases: repoBases(config) });
        if ('error' in on) return { ok: false, summary: `autopilot never commits to a protected branch, and could not leave this one: ${on.error}`, exitCode: 2 };
        for (const note of on.notes) log(note);
        clearAccountDown(root);
        clearLimit(root);
      }
      startStatus(root, { goal, group: input.group, task: task && { id: task.id, title: task.title, started: new Date().toISOString() }, contextWindow: window, agentCli: agent, workers: config.autopilot.workers ?? 1, version: VERSION, stallMinutes: config.autopilot.stallMinutes ?? DEFAULT_STALL_MINUTES });
      log(`watch it live: ${config.bin} watch`);
      for (const problem of checkMcpFiles(ctx.root)) log(`warning: ${problem}`);
      // lean agents do not get servers added for every project: say which, so a missing tool is never a mystery
      const leftOut = !process.env.WOLOLO_WORKER && (config.autopilot.lean ?? true) ? leanLeavesOut(root, agent) : [];
      if (leftOut.length) log(`lean agents leave out MCP servers added for every project: ${leftOut.join(', ')}. An agent that needs one: add it to .mcp.json, or set autopilot.lean to false`);
      // no rubric means no judge: nobody ever looks at what was built. Start from the default one.
      if (!process.env.WOLOLO_WORKER && !existsSync(wololoPath(root, 'rubric.json'))) {
        cpSync(templatePath('rubric.json'), wololoPath(root, 'rubric.json'));
        log('no .wololo/rubric.json: added the default one, so a judge scores intent, craft and how it looks');
      }
      // the goal's tools before anything is planned: two days of building around a missing image generator is the failure this stops
      const blocked = goal && !process.env.WOLOLO_WORKER ? goalBlocker(root, goal, agent, config.autopilot.lean ?? true) : undefined;
      if (blocked) {
        setStatus(root, { state: 'stopped', summary: blocked, agent: null });
        return { ok: false, summary: blocked, exitCode: 2 };
      }
      // the app opens before anyone builds on it: an error page found at the gate costs every visual step
      const failing = process.env.WOLOLO_WORKER ? [] : await failingApps(ctx, log);
      const unopened = input.fixApp ? undefined : appBlocker(ctx, failing);
      const repairFirst = (/** @type {string} */ group) => {
        const step = input.fixApp && addAppRepair(ctx, group, failing);
        if (step) log(`app steps fail before anything is built: "${step.title}" comes first; every other step waits on it`);
      };
      if (unopened) {
        setStatus(root, { state: 'stopped', summary: unopened.split('\n')[0], agent: null });
        return { ok: false, summary: unopened, exitCode: 2 };
      }
      const r = await (async () => {
        if (input.plan) {
          const planned = await plan(ctx, agent, goal);
          if (!planned.ok) return { ok: false, summary: `planning failed: ${planned.error}` };
          setStatus(root, { group: planned.group });
          rememberBranch(root, planned.group, gitOut(root, ['rev-parse', '--abbrev-ref', 'HEAD']));
          repairFirst(planned.group);
          return buildGroup(ctx, planned.group, opts);
        }
        if (input.group) {
          repairFirst(input.group);
          return buildGroup(ctx, input.group, opts);
        }
        if (process.env.WOLOLO_WORKER && task) {
          // a worktree has only what was committed: generate the harness files here (hooks, settings,
          // CLAUDE.md), or the worker's agent runs without wololo's checks and its gate sees drift
          runSync(ctx, {});
          return runWorker(ctx, task, opts);
        }
        const before = heads(root);
        const single = await runLoop(ctx, { ...opts, goal, task });
        count(root, single.ok ? 'landed' : 'stopped');
        if (single.ok) {
          tasteSample(root, log);
          await afterMerge(ctx, agent, task?.group ?? DEFAULT_GROUP, { title: task?.title ?? goal?.split('\n')[0] ?? 'autopilot', before, after: heads(root) }, log);
        }
        return single;
      })();
      setStatus(root, { state: r.ok ? 'landed' : 'stopped', summary: r.summary.split('\n')[0], agent: null });
      dropScratch();
      return r;
    },
  },
  measureCommand,
  hillclimbCommand,
];
