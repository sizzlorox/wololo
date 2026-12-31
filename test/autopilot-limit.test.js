import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { usageLimit } from '../src/features/autopilot/limit.js';
import { BIN, FAKE_AGENT, LOG, prompts, repo, scratch, setup, tasks, wololo } from './helpers/autopilot-fixture.js';

const NOW = Date.parse('2027-01-01T00:00:00Z');
const event = (/** @type {object} */ info) => JSON.stringify({ type: 'rate_limit_event', rate_limit_info: info });
const failed = (/** @type {string} */ text) => JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: text });

test('the reset time comes from the event that turned the agent away', () => {
  const at = NOW / 1000 + 3600;
  const out = [event({ status: 'allowed_warning', resetsAt: at + 999, rateLimitType: 'five_hour' }), event({ status: 'rejected', resetsAt: at, rateLimitType: 'seven_day' }), failed("You've hit your weekly limit · resets Jan 3, 4pm (Asia/Taipei)")].join('\n');
  assert.deepEqual(usageLimit({ code: 1, stdout: out, stderr: '' }, NOW), { until: at * 1000, why: "You've hit your weekly limit · resets Jan 3, 4pm (Asia/Taipei)" });
});

test('without a usable time the agent looks again in half an hour', () => {
  for (const r of [
    { code: 1, stdout: failed("You've hit your limit · resets 3pm (Asia/Taipei)"), stderr: '' },
    { code: 0, stdout: failed("You've hit your limit · resets 3pm (Asia/Taipei)"), stderr: '' },
    { code: 1, stdout: '', stderr: "You've hit your usage limit. Try again in 2 days 3 hours." },
    { code: 1, stdout: [event({ status: 'rejected', resetsAt: NOW / 1000 - 60 }), failed("You've hit your limit")].join('\n'), stderr: '' },
  ]) assert.equal(usageLimit(r, NOW)?.until, NOW + 30 * 60_000, r.stdout + r.stderr);
});

test('the old message carries its time after a bar', () => {
  assert.equal(usageLimit({ code: 1, stdout: `Claude AI usage limit reached|${NOW / 1000 + 60}`, stderr: '' }, NOW)?.until, NOW + 60_000);
});

test('an agent that finished, or failed for another reason, hit no limit', () => {
  const warned = event({ status: 'allowed_warning', resetsAt: NOW / 1000 + 60 });
  const talk = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: "You've hit your weekly limit is what the page must say" }] } });
  const done = JSON.stringify({ type: 'result', is_error: false, result: "You've hit your weekly limit is now shown on the page" });
  for (const r of [
    { code: 0, stdout: [warned, talk, done].join('\n'), stderr: '' },
    { code: 0, stdout: [event({ status: 'rejected', resetsAt: NOW / 1000 + 60, isUsingOverage: true }), done].join('\n'), stderr: '' },
    { code: 1, stdout: [warned, talk, failed('API Error: 500')].join('\n'), stderr: '' },
    { code: 1, stdout: '', stderr: "Claude Code can't use your Claude subscription" },
  ]) assert.equal(usageLimit(r, NOW), undefined, r.stdout + r.stderr);
});

/** The agent called `role` is turned away twice, the first time after it left work on disk. @param {string} role */
const limited = (role) => (rmSync(`${LOG}.n`, { force: true }), FAKE_AGENT).replace('const prompt = process.argv[2];', String.raw`const prompt = process.argv[2];
if (prompt.includes('You are the ${role}')) {
  const n = fs.existsSync(process.env.PROMPT_LOG + '.n') ? Number(fs.readFileSync(process.env.PROMPT_LOG + '.n', 'utf8')) : 0;
  fs.writeFileSync(process.env.PROMPT_LOG + '.n', String(n + 1));
  if (n < 2) {
    if (!n) fs.writeFileSync('half-done.txt', 'half\n');
    fs.appendFileSync(process.env.PROMPT_LOG, JSON.stringify(prompt) + '\n');
    console.log(JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: Math.floor(Date.now() / 1000) + 2, rateLimitType: 'seven_day' } }));
    console.log(JSON.stringify({ type: 'result', is_error: true, result: "You've hit your weekly limit" }));
    process.exit(1);
  }
}`);

// mechlore: at the weekly limit every builder exited 1 at once; the step was split and blocked, and the run
// ended days before the limit reset
test('at the usage limit autopilot waits for the reset and goes on with the same step: no retry spent, no split, no block', () => {
  setup();
  writeFileSync(join(scratch, 'agent.cjs'), limited('builder'));
  const r = wololo(['autopilot', '--goal', 'Build the alpha/beta module', '--plan']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out + r.err, /usage limit.*starts again/);
  assert.equal(tasks('blocked').length, 0);
  assert.ok(!tasks('done').some((/** @type {{title: string}} */ t) => /^Finish:|uncommitted work/.test(t.title)), 'the step is not split');
  const builders = prompts().filter((p) => p.includes('You are the builder'));
  assert.ok(!builders.some((p) => /did not finish|\(1\/2\)/.test(p)), 'the limit is no failed attempt');
  assert.ok(!builders[0].includes('usage limit'));
  assert.match(builders[1], /usage limit[\s\S]*git status/, 'the next builder knows that work is on disk already');
  assert.ok(!existsSync(join(repo, '.wololo', 'state', 'usage-limit.json')), 'the wait is over');
});

test('a planner at the limit waits too', () => {
  setup();
  writeFileSync(join(scratch, 'agent.cjs'), limited('planner'));
  const r = wololo(['autopilot', '--goal', 'Build the alpha/beta module', '--plan']);
  assert.equal(r.code, 0, r.out + r.err);
});

test('a limit that another worker of the run hit holds the next agent back, until the reset or until a person clears it', () => {
  setup();
  const id = JSON.parse(wololo(['task', 'add', 'Add alpha', '--json']).out).data.id;
  const state = join(repo, '.wololo', 'state');
  const until = Date.now() + 4000;
  writeFileSync(join(state, 'usage-limit.json'), JSON.stringify({ until, why: "You've hit your limit" }));
  const r = spawnSync(process.execPath, [BIN, 'autopilot', '--task', id, '--max', '1'], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, WOLOLO_HOME: scratch, PROMPT_LOG: LOG, WOLOLO_WORKER: id, WOLOLO_STATE: state, WOLOLO_CONFIG: join(repo, 'wololo.config.json'), WOLOLO_DETACHED: '1' },
  });
  assert.ok(Date.now() >= until, 'no agent before the reset');
  assert.match(r.stdout + r.stderr, /usage limit/);
  assert.equal(prompts().filter((p) => p.includes('You are the builder')).length, 1);
});

test('a new run tries at once: the plan may have been raised since', () => {
  setup();
  mkdirSync(join(repo, '.wololo', 'state'), { recursive: true });
  writeFileSync(join(repo, '.wololo', 'state', 'usage-limit.json'), JSON.stringify({ until: Date.now() + 3_600_000, why: "You've hit your limit" }));
  const started = Date.now();
  const r = wololo(['autopilot', '--goal', 'Build the alpha/beta module', '--plan']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(Date.now() - started < 600_000);
});
