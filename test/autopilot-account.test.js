import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { BIN, FAKE_AGENT, LOG, prompts, repo, scratch, setup, tasks, wololo } from './helpers/autopilot-fixture.js';

// mechlore: the subscription lapsed mid-run; every builder exited 1 with the billing message, and autopilot
// split the step twice into "Get the uncommitted work building" and "Finish: ..." tasks nobody had asked for
const LAPSED = `${FAKE_AGENT}
if (prompt.includes('You are the builder')) {
  process.stderr.write("Claude Code can't use your Claude subscription, usually because your plan has ended or a payment is past due\\n");
  process.exit(1);
}
`;

test('an agent that cannot use its account stops the step for a person: no retries, no splits', () => {
  setup({ contextWindow: 32000 });
  writeFileSync(join(scratch, 'agent.cjs'), LAPSED);
  const r = wololo(['autopilot', '--goal', 'Build the alpha/beta module', '--plan']);
  assert.notEqual(r.code, 0);
  assert.match(r.out + r.err, /account|subscription/i);
  assert.equal(prompts().filter((p) => p.includes('You are the builder')).length, 1, 'one builder, not a retry or a split per failure');
  const blocked = tasks('blocked');
  assert.equal(blocked.length, 1);
  assert.match(blocked[0].blockedWhy ?? '', /subscription/);
  assert.ok(![...tasks('todo'), ...blocked].some((/** @type {{title: string}} */ t) => /^Finish:|uncommitted work/.test(t.title)), 'the step is not split');
});

// v-sim-v2, 2026-12-29: with workers in parallel, each next step would start a builder only to hit the same error
test("once one agent hit the account error, the run's other workers start no agent", () => {
  setup();
  writeFileSync(join(scratch, 'agent.cjs'), LAPSED);
  const id = JSON.parse(wololo(['task', 'add', 'Add alpha', '--json']).out).data.id;
  const state = join(repo, '.wololo', 'state');
  writeFileSync(join(state, 'account-down.json'), JSON.stringify({ reason: "can't use your Claude subscription, usually because your plan has ended" }));
  const r = spawnSync(process.execPath, [BIN, 'autopilot', '--task', id, '--max', '1'], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, WOLOLO_HOME: scratch, PROMPT_LOG: LOG, WOLOLO_WORKER: id, WOLOLO_STATE: state, WOLOLO_CONFIG: join(repo, 'wololo.config.json'), WOLOLO_DETACHED: '1' },
  });
  assert.equal(prompts().length, 0, `no agent started:\n${r.stdout}${r.stderr}`);
  assert.match(tasks('blocked')[0]?.blockedWhy ?? '', /subscription/, 'the step says why');
});

/** A planner for two steps that both write shared.txt; `role` is the agent that hits the account error; `apart`: they change different files, so both build at once. */
const twoSteps = (/** @type {string} */ role, apart = false) => String.raw`
const fs = require('node:fs');
const { execSync } = require('node:child_process');
const prompt = process.argv[2];
fs.appendFileSync(process.env.PROMPT_LOG, JSON.stringify(prompt) + '\n');
if (prompt.includes('You are the planner')) {
  fs.writeFileSync(/Write the plan to (\S+)/.exec(prompt)[1], JSON.stringify({ tasks: [{ title: 'Add a', body: 'a', deps: [], touches: ${apart ? "['a.flag']" : "['flags']"} }, { title: 'Add b', body: 'b', deps: [], touches: ${apart ? "['b.flag']" : "['flags']"} }] }));
} else if (prompt.includes('You are the ${role}') && (${JSON.stringify(role)} !== 'builder' || /Add a/.test(prompt.split('Implement this feature:')[1] ?? ''))) {
  process.stderr.write("Claude Code can't use your Claude subscription, usually because your plan has ended or a payment is past due\n");
  process.exit(1);
} else if (prompt.includes('You are the merger')) {
  fs.writeFileSync('shared.txt', 'a and b\n');
  execSync('git add -A && git commit -q --no-edit');
} else if (prompt.includes('You are the builder')) {
  const m = /Add (\w+)/.exec(prompt.split('Implement this feature:')[1]);
  fs.writeFileSync(m[1] + '.flag', '1\n');
  fs.writeFileSync('shared.txt', 'from ' + m[1] + '\n');
  execSync('git add -A && git commit -qm "feat: ' + m[1] + '"');
}
`;
const builders = (/** @type {string} */ step) => prompts().filter((p) => p.includes('You are the builder') && p.split('Implement this feature:')[1]?.includes(step)).length;

test('a parallel run whose builder hit the account error starts no further step: the next one stays on the board untouched', () => {
  writeFileSync(join(scratch, 'agent.cjs'), twoSteps('builder'));
  setup({ workers: 2, gapRounds: 0, verifiers: 0 });
  const r = wololo(['autopilot', '--goal', 'flags', '--plan']);
  assert.notEqual(r.code, 0);
  assert.match(r.out + r.err, /account cannot be used/);
  assert.equal(builders('Add b'), 0, 'b never started');
  assert.deepEqual(tasks('todo').map((/** @type {{title: string}} */ t) => t.title), ['Add b'], 'b is not blocked: it runs once the account works');
  assert.ok(existsSync(join(repo, '.wololo', 'state', 'account-down.json')), 'the first error marked the run');
});

test('a landed step whose merger hit the account error stays on its branch unblocked, and the next run clears the mark and merges it', () => {
  // both build at once and both write shared.txt: the second merge conflicts and needs a merger
  writeFileSync(join(scratch, 'agent.cjs'), twoSteps('merger', true));
  setup({ workers: 2, gapRounds: 0, verifiers: 0 });
  const r = wololo(['autopilot', '--goal', 'flags', '--plan']);
  assert.notEqual(r.code, 0);
  assert.match(r.out + r.err, /account cannot be used/);
  assert.equal(tasks('blocked').length, 0, 'nothing blocked for a person');
  assert.equal(['a.flag', 'b.flag'].filter((f) => existsSync(join(repo, f))).length, 1, 'one step merged, the conflicting one did not');
  const done = tasks('done');
  assert.equal(done.length, 2, 'both steps landed on their branches');

  writeFileSync(join(scratch, 'agent.cjs'), twoSteps('nobody', true));
  const again = wololo(['autopilot', '--group', done[0].group]);
  assert.equal(again.code, 0, again.out + again.err);
  for (const f of ['a.flag', 'b.flag']) assert.ok(existsSync(join(repo, f)), `${f} on main`);
  assert.ok(!existsSync(join(repo, '.wololo', 'state', 'account-down.json')), 'the new run cleared the mark');
});
