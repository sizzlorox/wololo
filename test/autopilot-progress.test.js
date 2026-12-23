import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { git, GREENFIELD_AGENT, prompts, repo, scratch, setup, wololo } from './helpers/autopilot-fixture.js';

for (const role of ['builder', 'verifier']) {
  test(`a blocked ${role} exiting zero cannot land on a green baseline`, () => {
    writeFileSync(join(scratch, 'agent.cjs'), `
      if (process.argv[2].includes('You are ${role === 'builder' ? 'the builder' : 'a verifier'}')) {
        if ('${role}' === 'builder') {
          console.error('helper_unknown_error: setup refresh had errors');
          console.log('Blocked before implementation. No changes made.');
        } else console.log('WOLOLO_BLOCKED: cannot access the workspace');
      }
    `);
    setup({ verifiers: 1 });
    const r = wololo(['autopilot', '--goal', 'Add alpha', '--max', '1']);
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out + r.err, role === 'builder' ? /builder blocked: sandbox setup failed/ : /verifier blocked: cannot access the workspace/);
  });
}

test('a hung agent is killed (with its children) after autopilot.agentTimeoutMinutes, and the loop moves on', () => {
  const hang = `
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const prompt = process.argv[2];
if (prompt.includes('You are the builder')) {
  const kid = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  fs.writeFileSync(${JSON.stringify(join(scratch, 'kid.pid'))}, String(kid.pid));
  console.log('compiling bevy...');
  setInterval(() => {}, 1000);
}`;
  writeFileSync(join(scratch, 'agent.cjs'), hang);
  setup({ agentTimeoutMinutes: 0.03 });
  const started = Date.now();
  const r = wololo(['autopilot', '--goal', 'Add alpha', '--max', '1']);
  // far below the 45-minute default is what proves the kill; 30s failed on a machine busy with another suite,
  // and 120s with an autopilot run beside the gate (86s alone, 121s then): the same room as the stall tests
  assert.ok(Date.now() - started < 300_000, 'did not hang');
  assert.match(r.out + r.err, /timed out after .*compiling bevy/s, 'says it timed out and what it was doing');
  const kid = Number(readFileSync(join(scratch, 'kid.pid'), 'utf8'));
  let alive = true;
  for (let i = 0; i < 20 && alive; i++) {
    try {
      process.kill(kid, 0);
      spawnSync(process.execPath, ['-e', 'setTimeout(() => {}, 100)']);
    } catch {
      alive = false;
    }
  }
  if (alive) process.kill(kid, 'SIGKILL');
  assert.equal(alive, false, 'grandchild processes die with the agent');
  assert.match(readFileSync(join(repo, '.wololo', 'state', 'autopilot.log'), 'utf8'), /compiling bevy/, 'full agent output is kept on disk');
});

test('the log says when each task lands and skips verifiers for a docs-only step', () => {
  writeFileSync(join(scratch, 'agent.cjs'), GREENFIELD_AGENT);
  const r = wololo(['autopilot', '--goal', 'A villager sim', '--plan', '--max', '2']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.err, /task plan-\S+-01 landed/);
  assert.match(r.err, /task plan-\S+-02 landed/);
  assert.match(r.err, /docs-only change.*skipping verifiers/);
  assert.equal(prompts().filter((p) => p.includes('You are a verifier')).length, 1, 'only the code step is fuzzed');
});

// A builder that changes nothing, and a verifier that only blocks when it is asked to review a diff (as the
// todo plan's did) and otherwise checks the task against the tree: met (alpha.js exists) or does it.
const NO_OP_BUILDER = (/** @type {boolean} */ alreadyMet, /** @type {boolean} */ verifierCan) => `
const fs = require('node:fs');
const p = process.argv[2];
fs.appendFileSync(process.env.PROMPT_LOG, JSON.stringify(p) + '\\n');
if (p.includes('You are the builder')) console.log('Already done by an earlier commit; nothing to change.');
if (p.includes('You are a verifier')) {
  if (!p.includes('there is no diff to review')) console.log(fs.existsSync('alpha.js') ? 'No defects found.' : 'WOLOLO_BLOCKED: there is no change to verify');
  else if (${alreadyMet}) console.log('The task is already met; nothing changed.');
  else if (${verifierCan}) fs.writeFileSync('alpha.js', 'export const alpha = 1;\\n');
  else console.log('WOLOLO_BLOCKED: the task is not met and I cannot do it');
}`;

test('a step with no change is checked against the task, not blocked on "no change", and lands only when met', () => {
  // the todo example's plan: "make the screens openable" was done by the scaffold step; its verifier found no
  // change, answered WOLOLO_BLOCKED, and the whole run stopped on a human
  writeFileSync(join(scratch, 'agent.cjs'), NO_OP_BUILDER(true, false));
  setup({ verifiers: 1 });
  const met = wololo(['autopilot', '--goal', 'Add alpha', '--verifiers', '1']);
  assert.equal(met.code, 0, met.out + met.err);
  assert.match(met.err, /nothing changed since the step began: a verifier checks the task is already met/);
  assert.match(prompts().filter((p) => p.includes('You are a verifier')).at(-1) ?? '', /The task:\nAdd alpha/, 'the verifier is given the task to check');

  writeFileSync(join(scratch, 'agent.cjs'), NO_OP_BUILDER(false, true));
  setup({ verifiers: 1 });
  const done = wololo(['autopilot', '--goal', 'Add alpha', '--verifiers', '1']);
  assert.equal(done.code, 0, done.out + done.err);
  assert.match(git(['log', '--all', '--format=%s', '-1', '--', 'alpha.js']).stdout, /\S/, 'the verifier did what the builder skipped, and it was committed');
});

test('a builder that did nothing does not land a task that is not met', () => {
  writeFileSync(join(scratch, 'agent.cjs'), NO_OP_BUILDER(false, false));
  setup({ verifiers: 1 });
  const r = wololo(['autopilot', '--goal', 'Add alpha', '--verifiers', '1']);
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.out + r.err, /verifier blocked: the task is not met/);
});

test('a red gate names what failed, not just which part', () => {
  const r = wololo(['autopilot', '--goal', 'STUCK plan', '--plan', '--max', '2']);
  assert.match(r.err, /gate red \(constraints: [^)]*broken\.js/);
});

test('the heartbeat shows real progress (files, commits) instead of the agent spinner, and a timeout says what happens next', () => {
  const hang = `
const fs = require('node:fs');
if (process.argv[2].includes('You are the builder')) {
  fs.writeFileSync('wip.txt', 'half done');
  console.log('Working...');
  setInterval(() => {}, 1000);
}`;
  writeFileSync(join(scratch, 'agent.cjs'), hang);
  setup({ agentTimeoutMinutes: 0.03 });
  process.env.WOLOLO_HEARTBEAT_MS = '400';
  try {
    const r = wololo(['autopilot', '--goal', 'Add alpha', '--max', '1']);
    assert.match(r.err, /builder still running \(0m\): 1 uncommitted file\(s\), no commits yet/);
    assert.match(r.err, /timed out .*The task goes on: the gate decides what happens next/);
  } finally {
    delete process.env.WOLOLO_HEARTBEAT_MS;
  }
});

// The first builder commits half the work then hangs; a continued builder finishes it.
const HALF_DONE_AGENT = (/** @type {string} */ mode) => `
const fs = require('node:fs');
const { execSync } = require('node:child_process');
const prompt = process.argv[2];
fs.appendFileSync(process.env.PROMPT_LOG, JSON.stringify(prompt) + '\\n');
if (prompt.includes('You are the planner')) {
  fs.writeFileSync(/Write the plan to (\\S+)/.exec(prompt)[1], JSON.stringify({ tasks: [{ title: 'Add part 1 and part 2' }] }));
} else if (prompt.includes('You are the builder')) {
  if (${JSON.stringify(mode)} === 'finish' && prompt.includes('did not finish')) {
    // guarded like part 1: on a loaded machine an earlier attempt may already have committed it
    if (!fs.existsSync('part2.js')) { fs.writeFileSync('part2.js', 'export const b = 2;\\n'); execSync('git add -A && git commit -qm "feat: part 2"'); }
  } else {
    if (!fs.existsSync('part1.js')) { fs.writeFileSync('part1.js', 'export const a = 1;\\n'); execSync('git add -A && git commit -qm "feat: part 1"'); }
    setInterval(() => {}, 1000);
  }
}`;

test('a builder that runs out of time does not land its task on a green gate: a fresh builder continues it', () => {
  writeFileSync(join(scratch, 'agent.cjs'), HALF_DONE_AGENT('finish'));
  // The first attempt waits indefinitely. Give both real Git commits time on one core.
  setup({ agentTimeoutMinutes: 0.2, verifiers: 0 });
  const r = wololo(['autopilot', '--goal', 'Add part 1 and part 2', '--verifiers', '0']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.err, /builder did not finish \(timed out after 0\.2m\); a fresh builder continues it \(1\/2\)/);
  const builders = prompts().filter((p) => p.includes('You are the builder'));
  assert.equal(builders.length, 2);
  assert.match(builders[1], /did not finish[\s\S]*feat: part 1/, 'the next builder is told what already landed');
  assert.ok(readFileSync(join(repo, 'part2.js'), 'utf8'));
});

test('a builder that never finishes is continued, then split, and blocks when it cannot be split, instead of landing half-built work', () => {
  writeFileSync(join(scratch, 'agent.cjs'), HALF_DONE_AGENT('never'));
  setup({ agentTimeoutMinutes: 0.03, stuckAfter: 1 });
  const r = wololo(['autopilot', '--goal', 'Add part 1 and part 2', '--plan']);
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.out, /stopped at .*\n {2}why: autopilot: the builder did not finish \(timed out after 0\.03m\) and the splitter wrote no smaller steps/);
  assert.equal(prompts().filter((p) => p.includes('You are the builder')).length, 2, 'continued once (stuckAfter) before splitting');
  assert.equal(prompts().filter((p) => p.includes('You are the splitter')).length, 1);
  assert.equal(prompts().filter((p) => p.includes('You are a verifier')).length, 0, 'no verifiers on unfinished work');
});

test('an agent that stalls (no output, no file changes) is killed early, and a failing model server is named', () => {
  const stall = `
const prompt = process.argv[2];
if (prompt.includes('You are the builder')) {
  console.error('Retrying (1/10): Engine protocol predict stream returned an error: {"code":500,"message":"got exception: speculative batch index 2 is not inside the current sub-batch [0, 2)","type":"server_error"}');
  setInterval(() => process.stdout.write('Working...\\n'), 200);
}`;
  writeFileSync(join(scratch, 'agent.cjs'), stall);
  setup({ stallMinutes: 0.02, stuckAfter: 1 });
  const started = Date.now();
  const r = wololo(['autopilot', '--goal', 'Add alpha']);
  assert.ok(Date.now() - started < 300_000, 'killed long before the 45m limit (bound leaves room for a busy machine)');
  assert.equal(r.code, 1);
  assert.match(r.err, /builder stalled: no progress for 0\.02m/);
  assert.match(r.err, /the model server keeps failing: .*speculative batch/);
  assert.match(r.err, /speculative decoding/i, 'says what to change on the server');
});

test('an agent quietly waiting on a command that is using cpu (a long sim) is not a stall', () => {
  // v-sim-v2: a builder waiting on its balance sim was killed as stalled twice, the sim mid-run
  const sim = `
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const prompt = process.argv[2];
if (prompt.includes('You are the builder')) {
  const c = spawn(process.execPath, ['-e', 'setTimeout(()=>{},6000) /* wololo-simulated-cpu */'], { stdio: 'ignore' });
  c.on('close', () => { fs.writeFileSync('alpha.js', 'export const alpha = 1;\\n'); process.exit(0); });
}`;
  writeFileSync(join(scratch, 'agent.cjs'), sim);
  setup({ stallMinutes: 0.02, stuckAfter: 1, verifiers: 0 });
  const preload = new URL('./helpers/cpu-samples.js', import.meta.url).href;
  const r = wololo(['autopilot', '--goal', 'Add alpha', '--verifiers', '0'], undefined, ['--import', preload]);
  assert.doesNotMatch(r.err, /stalled/, r.err);
  assert.equal(r.code, 0, r.out + r.err);
});

test('an agent whose gate waits for the browser turn while another check holds it is not a stall', () => {
  // v-sim-v2: a merger and a verifier each ran a gate while another gate's browser checks held the
  // turn; waiting on it uses no cpu and prints nothing, and both were killed as stalled after 20m
  const waits = `
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const prompt = process.argv[2];
if (prompt.includes('You are the builder')) {
  const holder = spawn(process.execPath, ['-e', 'setTimeout(()=>{},20000)'], { stdio: 'ignore' });
  fs.writeFileSync('.wololo/state/browser.turn', String(holder.pid));
  holder.on('close', () => { fs.rmSync('.wololo/state/browser.turn', { force: true }); fs.writeFileSync('alpha.js', 'export const alpha = 1;\\n'); process.exit(0); });
}`;
  writeFileSync(join(scratch, 'agent.cjs'), waits);
  setup({ stallMinutes: 0.02, stuckAfter: 1, verifiers: 0 });
  const r = wololo(['autopilot', '--goal', 'Add alpha', '--verifiers', '0']);
  assert.doesNotMatch(r.err, /stalled/, r.err);
  assert.equal(r.code, 0, r.out + r.err);
});

test('a Claude agent sent back by a Stop hook (two result events) is judged by its last answer', () => {
  // commissar's Stop review sends a turn back once when it breaks the constitution: claude -p then
  // prints a second result event, and the first one's answer no longer stands
  const twice = `
const fs = require('node:fs');
const prompt = process.argv[2];
const say = (e) => process.stdout.write(JSON.stringify(e) + '\\n');
if (prompt.includes('You are the builder')) {
  say({ type: 'system', subtype: 'init' });
  say({ type: 'result', subtype: 'success', is_error: false, result: 'WOLOLO_BLOCKED: nothing written yet' });
  fs.writeFileSync('alpha.js', 'export const alpha = 1;\\n');
  say({ type: 'result', subtype: 'success', is_error: false, result: 'alpha.js exports alpha.' });
}`;
  writeFileSync(join(scratch, 'agent.cjs'), twice);
  setup({ verifiers: 0 });
  const r = wololo(['autopilot', '--goal', 'Add alpha', '--verifiers', '0']);
  assert.doesNotMatch(r.out + r.err, /blocked/, r.out + r.err);
  assert.equal(r.code, 0, r.out + r.err);
});

test('a Claude agent waiting on a hung command is a stall: its heartbeats are not progress', () => {
  // claude -p prints a tool_progress heartbeat every 30s while a Bash call runs; a hung test suite
  // once kept a planner "making progress" for 15 minutes until a human killed the suite
  const hung = `
const prompt = process.argv[2];
const say = (e) => process.stdout.write(JSON.stringify(e) + '\\n');
if (prompt.includes('You are the builder')) {
  say({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npx vitest run' } }] } });
  let n = 0;
  setInterval(() => say({ type: 'tool_progress', tool_use_id: 't1-heartbeat-' + ++n, tool_name: 'Bash', elapsed_time_seconds: n * 30, heartbeat: true }), 200);
}`;
  writeFileSync(join(scratch, 'agent.cjs'), hung);
  setup({ stallMinutes: 0.02, stuckAfter: 1 });
  const started = Date.now();
  const r = wololo(['autopilot', '--goal', 'Add alpha']);
  assert.ok(Date.now() - started < 300_000, 'killed long before the 45m limit (bound leaves room for a busy machine)');
  assert.equal(r.code, 1);
  assert.match(r.err, /builder stalled: no progress for 0\.02m/);
  assert.match(r.out + r.err, /npx vitest run/, 'says which command it hung on');
});

test('a Claude agent whose model API keeps retrying is stopped after a few retries, not at the time limit', () => {
  // v-sim-v2: the API timed out for an hour; claude printed api_retry every 6 minutes, each counted as
  // progress, so a verifier and then a judge each sat out the full 45 minutes
  const down = `
const prompt = process.argv[2];
const say = (e) => process.stdout.write(JSON.stringify(e) + '\\n');
if (prompt.includes('You are the builder')) {
  say({ type: 'system', subtype: 'init' });
  let n = 0;
  setInterval(() => say({ type: 'system', subtype: 'api_retry', attempt: ++n, error: 'unknown' }), 200);
}`;
  writeFileSync(join(scratch, 'agent.cjs'), down);
  setup({ stuckAfter: 1 });
  process.env.WOLOLO_API_PAUSE_MS = '10';
  try {
    const started = Date.now();
    const r = wololo(['autopilot', '--goal', 'Add alpha']);
    assert.ok(Date.now() - started < 120_000, 'stopped long before the 45m limit');
    assert.match(r.err, /builder: the model API is not answering \(3 retries, last: unknown\)/);
  } finally {
    delete process.env.WOLOLO_API_PAUSE_MS;
  }
});

test('an agent stuck compacting (overflow, compact, overflow…) is killed at once and a fresh builder continues', () => {
  const loop = `
const fs = require('node:fs');
const { execSync } = require('node:child_process');
const prompt = process.argv[2];
fs.appendFileSync(process.env.PROMPT_LOG, JSON.stringify(prompt) + '\\n');
const emit = (e) => process.stdout.write(JSON.stringify(e) + '\\n');
if (prompt.includes('You are the builder')) {
  if (prompt.includes('did not finish')) {
    fs.writeFileSync('alpha.js', 'export const a = 1;\\n');
    execSync('git add -A && git commit -qm "feat: alpha"');
  } else {
    fs.writeFileSync('wip.js', 'export const w = 1;\\n');
    emit({ type: 'tool_execution_start', toolName: 'read', args: { path: 'src/building/mod.rs' } });
    setInterval(() => {
      emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: 'Engine protocol predict stream returned an error: {"code":500,"message":"Context size has been exceeded.","type":"server_error"}' } });
      emit({ type: 'auto_compaction_start', reason: 'overflow' });
      emit({ type: 'auto_compaction_end' });
    }, 100);
  }
}`;
  writeFileSync(join(scratch, 'agent.cjs'), loop);
  setup({ agentTimeoutMinutes: 5, stallMinutes: 5, verifiers: 0 });
  const started = Date.now();
  const r = wololo(['autopilot', '--goal', 'Add alpha', '--verifiers', '0']);
  assert.ok(Date.now() - started < 120_000, 'killed long before the 5m stall or time limit');
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.err, /builder is stuck in a compaction loop: \d+ compactions with no work in between/);
  assert.match(r.err, /builder did not finish \(stuck in a compaction loop\); a fresh builder continues it/);
  const builders = prompts().filter((p) => p.includes('You are the builder'));
  assert.equal(builders.length, 2);
  assert.match(builders[1], /did not finish \(stuck in a compaction loop\)/);
  assert.match(builders[1], /line ranges/, 'the fresh builder is told how to stay inside the window');
});

test('a landed step commits what the gate verified, so the next builder does not inherit a dirty tree', () => {
  const lazy = `
const fs = require('node:fs');
if (process.argv[2].includes('You are the builder')) fs.writeFileSync('alpha.js', 'export const alpha = 1;\\n');`;
  writeFileSync(join(scratch, 'agent.cjs'), lazy);
  setup({ verifiers: 0 });
  const r = wololo(['autopilot', '--goal', 'Add alpha', '--verifiers', '0']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(spawnSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' }).stdout.trim(), '', 'nothing left uncommitted');
  assert.match(spawnSync('git', ['log', '-1', '--format=%s', '--name-only'], { cwd: repo, encoding: 'utf8' }).stdout, /Add alpha \(autopilot: landed, gate green\)[\s\S]*alpha\.js/);
  assert.match(r.err, /committed 1 file\(s\) the agents left uncommitted/);
});

test('an agent going in circles (the same reads over and over, no edits) is killed early', () => {
  const circles = `
const fs = require('node:fs');
const prompt = process.argv[2];
fs.appendFileSync(process.env.PROMPT_LOG, JSON.stringify(prompt) + '\\n');
const emit = (e) => process.stdout.write(JSON.stringify(e) + '\\n');
if (prompt.includes('You are the builder')) {
  if (prompt.includes('did not finish')) { fs.writeFileSync('alpha.js', 'export const alpha = 1;\\n'); }
  else {
    const reads = ['git diff src/main.rs', 'git diff tests/a.rs | head -60', 'git diff tests/a.rs | tail -40', 'cat tests/b.rs'];
    let n = 0;
    setInterval(() => emit({ type: 'tool_execution_start', toolName: 'bash', args: { command: reads[n++ % reads.length] } }), 20);
  }
}`;
  writeFileSync(join(scratch, 'agent.cjs'), circles);
  setup({ agentTimeoutMinutes: 5, stallMinutes: 5, verifiers: 0 });
  const started = Date.now();
  const r = wololo(['autopilot', '--goal', 'Add alpha', '--verifiers', '0']);
  assert.ok(Date.now() - started < 120_000, 'killed long before the 5m time limit');
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.err, /builder is going in circles: \d+ tool calls with no edits, \d+ of them repeats \(e\.g\. bash: git diff/);
  assert.match(r.err, /builder did not finish \(going in circles\); a fresh builder continues it/);
});

test('calls that differ only past what the log shows, and polling a job, are not going in circles', () => {
  // v-sim-v2: a builder making PixelLab art was killed: animate_character calls for different
  // directions looked the same once cut to the log's width, and wait_for_jobs polls the same way
  const work = `
const fs = require('node:fs');
const prompt = process.argv[2];
const emit = (e) => process.stdout.write(JSON.stringify(e) + '\\n');
if (prompt.includes('You are the builder')) {
  const long = 'chopping wood with an axe: raises a woodcutter axe overhead with both hands and swings it down hard, then lifts it again';
  for (let i = 0; i < 30; i++) {
    emit({ type: 'tool_execution_start', toolName: 'mcp__pixellab__animate_character', args: { character_id: 'd12a4b01', action_description: long, direction: 'dir-' + i } });
    if (i % 3 === 0) emit({ type: 'tool_execution_start', toolName: 'mcp__pixellab__wait_for_jobs', args: { timeout_seconds: 500 } });
  }
  fs.writeFileSync('alpha.js', 'export const alpha = 1;\\n');
}`;
  writeFileSync(join(scratch, 'agent.cjs'), work);
  setup({ agentTimeoutMinutes: 5, stallMinutes: 5, verifiers: 0 });
  const r = wololo(['autopilot', '--goal', 'Add alpha', '--verifiers', '0']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.doesNotMatch(r.err, /going in circles/);
});
