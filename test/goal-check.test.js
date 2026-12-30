import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { git, prompts, repo, scratch, setup, tasks, wololo } from './helpers/autopilot-fixture.js';

// mechlore: a whole game's design is far more than one 30-step plan and 3 reviews of 10 gaps, and a
// reviewer that says "nothing missing" ended the run. autopilot.goalCheck lets a command decide.
// This goal needs five files. The planner plans one; the reviewer adds one a round (REVIEW=work), or
// says the goal is met at once (REVIEW=lazy), or keeps adding work that never moves the check (REVIEW=stuck).
const AGENT = `
const fs = require('node:fs');
const { execSync } = require('node:child_process');
const prompt = process.argv[2];
fs.appendFileSync(process.env.PROMPT_LOG, JSON.stringify(prompt) + '\\n');
const commit = (m) => execSync('git add -A && (git diff --cached --quiet || git commit -qm "' + m + '")');
if (prompt.includes('You are the planner')) {
  fs.writeFileSync(/Write the plan to (\\S+)/.exec(prompt)[1], JSON.stringify({ tasks: [{ title: 'Add f1', body: 'f1.js' }] }));
} else if (prompt.includes('You are the builder')) {
  const step = prompt.split('Implement this feature:')[1];
  const m = /Add (\\w+)/.exec(step);
  if (/Make the app checks pass/.test(step)) { fs.writeFileSync('app.js', 'console.log("READY");\\n'); commit('fix: app'); }
  else if (m) { fs.writeFileSync(m[1] + '.js', 'export const ' + m[1] + ' = 1;\\n'); commit('feat: ' + m[1]); }
} else if (prompt.includes('You are the gap reviewer')) {
  const mode = fs.readFileSync('REVIEW', 'utf8').trim();
  const n = fs.readdirSync('.').filter((f) => /^[fx]\\d+\\.js$/.test(f)).length + 1;
  const gaps = mode === 'lazy' ? [] : [{ title: 'Add ' + (mode === 'stuck' ? 'x' : 'f') + n, body: 'more' }];
  fs.writeFileSync(/Write your findings to (\\S+)/.exec(prompt)[1], JSON.stringify({ tasks: gaps }));
}
`;

const CHECK = `
const fs = require('node:fs');
const missing = [1, 2, 3, 4, 5].filter((n) => !fs.existsSync('f' + n + '.js'));
console.log(missing.length ? 'UNMET ' + missing.map((n) => 'f' + n).join(' ') : 'ALL MET');
process.exit(missing.length ? 1 : 0);
`;

/** @param {string} mode @param {Record<string, any>} [autopilot] @param {Record<string, any>} [extra] */
function goal(mode, autopilot = {}, extra = {}) {
  writeFileSync(join(scratch, 'agent.cjs'), AGENT);
  writeFileSync(join(repo, 'REVIEW'), mode);
  writeFileSync(join(repo, 'goal.cjs'), CHECK);
  setup({ verifiers: 0, gapRounds: 2, goalCheck: 'node goal.cjs', ...autopilot }, extra);
}

const reviews = () => prompts().filter((p) => p.includes('You are the gap reviewer'));

test('goalCheck: gaps are found and built past gapRounds for as long as the check moves, until it passes', () => {
  goal('work');
  const r = wololo(['autopilot', '--goal', 'Build f1 to f5', '--plan']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(existsSync(join(repo, 'f5.js')), 'the whole goal was built, with gapRounds 2');
  assert.equal(reviews().length, 4, 'one review per missing file, none once the check passes');
  assert.match(reviews()[0], /UNMET f2 f3 f4 f5/, 'the reviewer is told what the check still finds missing');
  assert.match(r.out + r.err, /goal check passed/);
});

test('goalCheck: a reviewer that finds nothing does not end the run as met while the check fails', () => {
  goal('lazy');
  const r = wololo(['autopilot', '--goal', 'Build f1 to f5', '--plan']);
  assert.notEqual(r.code, 0, r.out + r.err);
  assert.match(r.out + r.err, /the goal is not met: `node goal\.cjs` still fails/);
  assert.match(r.out + r.err, /UNMET f2 f3 f4 f5/);
  assert.equal(reviews().length, 2, 'it was asked again, gapRounds times in all');
  assert.equal(tasks('done').length, 1);
});

test('goalCheck: work that never moves the check stops after gapRounds reviews in a row', () => {
  goal('stuck');
  const r = wololo(['autopilot', '--goal', 'Build f1 to f5', '--plan']);
  assert.notEqual(r.code, 0, r.out + r.err);
  assert.match(r.out + r.err, /nothing moved it in 2 review\(s\)/);
  assert.equal(reviews().length, 2);
});

test('--fix-app: a failing app step becomes the first step of the plan instead of refusing the run', () => {
  writeFileSync(join(repo, 'app.js'), 'process.exit(3);\n');
  goal('lazy', { goalCheck: undefined }, { verify: { steps: [{ name: 'test', run: 'npm test' }, { name: 'cli', app: { start: 'node app.js', expect: 'READY' } }] } });
  const refused = wololo(['autopilot', '--goal', 'Build f1', '--plan']);
  assert.equal(refused.code, 2, refused.out + refused.err);
  assert.match(refused.out + refused.err, /--fix-app/, 'the refusal names the way past it');

  const r = wololo(['autopilot', '--goal', 'Build f1', '--plan', '--fix-app']);
  assert.equal(r.code, 0, r.out + r.err);
  const done = tasks('done').sort((/** @type {any} */ a, /** @type {any} */ b) => a.seq - b.seq);
  assert.deepEqual(done.map((/** @type {{ title: string }} */ t) => t.title), ['Make the app checks pass: cli', 'Add f1']);
  assert.match(done[0].body, /exited with 3/, 'the step says what failed');
  assert.ok(done[1].deps.includes(done[0].id), 'everything else waits on it');
  assert.match(readFileSync(join(repo, 'app.js'), 'utf8'), /READY/);
});

test('--fix-app: resuming the group does not add the step twice, and adds none when the app opens', () => {
  writeFileSync(join(repo, 'app.js'), 'console.log("READY");\n');
  goal('lazy', { goalCheck: undefined }, { verify: { steps: [{ name: 'test', run: 'npm test' }, { name: 'cli', app: { start: 'node app.js', expect: 'READY' } }] } });
  const r = wololo(['autopilot', '--goal', 'Build f1', '--plan', '--fix-app']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(tasks('done').map((/** @type {{ title: string }} */ t) => t.title), ['Add f1']);

  const [t] = tasks('done');
  writeFileSync(join(repo, 'app.js'), 'process.exit(3);\n');
  git(['commit', '-qam', 'break the app']);
  for (const _ of [1, 2]) wololo(['autopilot', '--group', t.group, '--fix-app']);
  const all = [...tasks('done'), ...tasks('open')].filter((/** @type {{ title: string }} */ x) => x.title.startsWith('Make the app checks pass'));
  assert.equal(all.length, 1);
  assert.match(readFileSync(join(repo, 'app.js'), 'utf8'), /READY/, 'a resumed run repairs it too');
});
