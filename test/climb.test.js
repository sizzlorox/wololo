import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { readEvents } from '../src/core/state.js';
import { git, prompts, repo, scratch, setup, wololo } from './helpers/autopilot-fixture.js';

// The judge scores intent/craft 0.5 until quality.txt says "polished". The improver's behaviour
// comes from the goal: GOOD polishes, NOGAIN changes something irrelevant, BREAK breaks a rule.
const AGENT = String.raw`
const fs = require('node:fs');
const { execSync } = require('node:child_process');
const prompt = process.argv[2];
fs.appendFileSync(process.env.PROMPT_LOG, JSON.stringify(prompt) + '\n');
const commit = (m) => execSync('git add -A && git commit -qm "' + m + '"');
if (prompt.includes('You are the judge')) {
  const path = /Write (\S+) as JSON/.exec(prompt)[1];
  const s = fs.existsSync('quality.txt') && fs.readFileSync('quality.txt', 'utf8').includes('polished') ? 1 : prompt.includes('FINE') ? 0.75 : 0.5;
  fs.writeFileSync(path, JSON.stringify({ scores: { intent: s, craft: s }, notes: { intent: 'needs a usage example', craft: 'name the helper better' } }));
} else if (prompt.includes('You are the improver')) {
  if (prompt.includes('GOOD')) { fs.writeFileSync('quality.txt', 'polished\n'); commit('polish'); }
  else if (prompt.includes('NOGAIN')) { fs.writeFileSync('junk.txt', 'x\n'); commit('junk'); }
  else if (prompt.includes('BREAK')) { fs.writeFileSync('bad.js', 'function f() {\n  debugger;\n}\n'); commit('bad'); }
} else if (prompt.includes('You are the builder')) {
  fs.writeFileSync('feature.js', 'export const greet = (n) => n;\n');
  commit('feat: greet');
}
`;
const count = (/** @type {string} */ role) => prompts().filter((p) => p.includes(`You are the ${role}`)).length;

test('hill-climb keeps an improvement that raises the score and stops at the target', () => {
  writeFileSync(join(scratch, 'agent.cjs'), AGENT);
  setup({ verifiers: 0, gapRounds: 0, hillClimb: 3 });
  const r = wololo(['autopilot', '--goal', 'Add a greet helper GOOD']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.err, /hill-climb round 1: score 0\.833, weakest (intent|craft) \(0\.5\) → improver/);
  assert.match(r.err, /hill-climb round 1: kept \(0\.833 → 1\)/);
  assert.equal(count('improver'), 1, 'stopped at the target, not after 3 rounds');
  assert.ok(prompts().some((p) => p.includes('You are the improver') && /needs a usage example|name the helper better/.test(p)), 'the improver got the judge\'s note');
  assert.ok(existsSync(join(repo, 'quality.txt')));
  const climb = readEvents(repo, 'climb').at(-1);
  assert.deepEqual([climb.from, climb.to, climb.kept], [0.833, 1, 1]);
});

test('a step already scoring 0.9 is not climbed: past that the judge\'s own noise is bigger than the gains', () => {
  // v-sim-v2: rounds from 0.9, 0.935 and 0.946 all ended undone (no gain, or broke the gate); the
  // same work was scored 0.946 and 0.905. Only rounds from below 0.9 were kept.
  writeFileSync(join(scratch, 'agent.cjs'), AGENT);
  setup({ verifiers: 0, gapRounds: 0, hillClimb: 3 });
  const r = wololo(['autopilot', '--goal', 'Add a greet helper FINE']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.err, /hill-climb: score 0\.917 reached 0\.9/);
  assert.equal(count('improver'), 0);
});

test('hill-climb undoes a change with no gain and stops', () => {
  writeFileSync(join(scratch, 'agent.cjs'), AGENT);
  setup({ verifiers: 0, gapRounds: 0, hillClimb: 3 });
  assert.equal(wololo(['autopilot', '--goal', 'Add a greet helper NOGAIN']).code, 0);
  assert.equal(count('improver'), 1, 'stops at the first round without a gain');
  assert.ok(!existsSync(join(repo, 'junk.txt')), 'the no-gain change was undone');
});

test('hill-climb undoes a change that breaks the gate', () => {
  writeFileSync(join(scratch, 'agent.cjs'), AGENT);
  setup({ verifiers: 0, gapRounds: 0, hillClimb: 3 });
  const r = wololo(['autopilot', '--goal', 'Add a greet helper BREAK']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.err, /broke the gate; undone/);
  assert.ok(!existsSync(join(repo, 'bad.js')), 'the gate-breaking change was undone');
  assert.equal(git(['status', '--porcelain', '--untracked-files=no']).stdout.trim(), '', 'clean afterwards');
});

test('hill-climbing is on by default (1 round); hillClimb 0 turns it off', () => {
  writeFileSync(join(scratch, 'agent.cjs'), AGENT);
  setup({ verifiers: 0, gapRounds: 0, hillClimb: undefined }); // not set: the default applies
  assert.equal(wololo(['autopilot', '--goal', 'Add a greet helper GOOD']).code, 0);
  assert.equal(count('improver'), 1, 'one round by default');
});

test('steps people see climb by hillClimbVisual: quality there is not proven by a green gate', async () => {
  // v-sim-v2: hillClimb 0 to save tokens, and its sprites and renderer stopped at "passes"
  const { climbRounds } = await import('../src/features/autopilot/climb.js');
  const a = /** @type {any} */ ({ hillClimb: 0, hillClimbVisual: 2 });
  assert.equal(climbRounds(a, 'Render villager sprites from the PixelLab assets'), 2);
  assert.equal(climbRounds(a, 'Make the settlement registry deterministic'), 0, 'logic steps keep hillClimb');
  assert.equal(climbRounds(/** @type {any} */ ({ hillClimb: 0 }), 'Render villager sprites'), 0, 'unset: visual steps follow hillClimb');
  assert.equal(climbRounds(/** @type {any} */ ({}), 'Render villager sprites'), 1, 'neither set: the default round');
});

test('the improver is told the large checks are the merge gate\'s, like the builder', async () => {
  // v-sim-v2: an improver ran the full 162s `npm test` itself and read its output back every turn
  const { improverPrompt } = await import('../src/features/autopilot/climb.js');
  const p = improverPrompt('wololo', 'goal', { id: 'looks', note: 'n' }, { large: [{ name: 'test', why: 'when: merge' }] });
  assert.match(p, /Large checks run in the merge gate, not by you: test \(when: merge\)/);
  assert.doesNotMatch(improverPrompt('wololo', 'goal', { id: 'looks', note: 'n' }), /Large checks/, 'none: nothing said');
});

test('hillClimb 0 runs no judge or improver', () => {
  writeFileSync(join(scratch, 'agent.cjs'), AGENT);
  setup({ verifiers: 0, gapRounds: 0, hillClimb: 0 });
  assert.equal(wololo(['autopilot', '--goal', 'Add a greet helper GOOD']).code, 0);
  assert.equal(count('judge') + count('improver'), 0);
});
