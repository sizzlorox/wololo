import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { git, prompts, scratch, setup, wololo } from './helpers/autopilot-fixture.js';

// How the verifier rounds end: a step with no change, a builder that did nothing, a round of only rare finds.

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

// A verifier that fixes one defect per round (a new line in fixes.txt) and logs it, rare or not.
const ROUNDS = (/** @type {boolean} */ rare) => `
const fs = require('node:fs');
const { execSync } = require('node:child_process');
const p = process.argv[2];
fs.appendFileSync(process.env.PROMPT_LOG, JSON.stringify(p) + '\\n');
if (p.includes('You are the builder')) { fs.writeFileSync('alpha.js', 'export const alpha = 1;\\n'); }
if (p.includes('You are a verifier')) {
  fs.appendFileSync('fixes.txt', 'fix ' + Date.now() + '\\n');
  execSync('node ' + JSON.stringify(process.env.WOLOLO_BIN) + ' probes defect "a defect" --reproduce "steps" --generic no --rare ${rare ? 'yes' : 'no'}');
}`;

test('a verifier round that fixed only rare cases ends the hunt; common finds get another round', () => {
  // the todo example: rounds 2-5 cost more than the builder and round 1 together, on rarer and rarer cases
  const verifiers = () => prompts().filter((p) => p.includes('You are a verifier')).length;
  writeFileSync(join(scratch, 'agent.cjs'), ROUNDS(true));
  setup({ verifiers: 1 });
  process.env.WOLOLO_BIN = join(process.cwd(), 'bin', 'wololo.js');
  const rare = wololo(['autopilot', '--goal', 'Add alpha', '--verifiers', '1', '--max', '5']);
  assert.equal(rare.code, 0, rare.out + rare.err);
  assert.match(rare.err, /the last verifier round fixed only rare cases, so no further round/);
  assert.equal(verifiers(), 1, 'one round, then it landed');

  writeFileSync(join(scratch, 'agent.cjs'), ROUNDS(false));
  setup({ verifiers: 1 });
  wololo(['autopilot', '--goal', 'Add alpha', '--verifiers', '1', '--max', '3']);
  assert.ok(verifiers() >= 3, `common finds keep the hunt going (${verifiers()} rounds)`);
});

// The builder leaves the gate red; the fixer turns it green; every verifier round fixes a common defect.
const RED_FIRST = `${ROUNDS(false)}
if (p.includes('You are the builder')) fs.writeFileSync('alpha.js', 'debug' + 'ger;\\n');
if (p.includes('You are the fixer')) fs.writeFileSync('alpha.js', 'export const alpha = 1;\\n');`;

test('autopilot.verifierRounds caps the hunt without taking the fixer its try', () => {
  const verifiers = () => prompts().filter((p) => p.includes('You are a verifier')).length;
  process.env.WOLOLO_BIN = join(process.cwd(), 'bin', 'wololo.js');
  writeFileSync(join(scratch, 'agent.cjs'), RED_FIRST);
  setup({ verifiers: 1, verifierRounds: 1 });
  const r = wololo(['autopilot', '--goal', 'Add alpha', '--verifiers', '1', '--max', '5']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.err, /gate red .*fixer/, 'the first gate was red');
  assert.match(r.err, /after 1 verifier round\(s\) \(autopilot\.verifierRounds\)/);
  assert.equal(verifiers(), 1, 'one round, though its find was common');
});

test('a defect is logged only with both judgments: generic and rare', () => {
  setup({});
  assert.equal(wololo(['probes', 'defect', 'x', '--generic', 'yes']).code, 2, 'rare missing');
  assert.equal(wololo(['probes', 'defect', 'x', '--generic', 'maybe', '--rare', 'no']).code, 2, 'not yes or no');
  assert.equal(wololo(['probes', 'defect', 'x', '--generic', 'yes', '--rare', 'no']).code, 0);
});
