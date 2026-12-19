import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { readEvents } from '../src/core/state.js';
import { git, repo, scratch, setup, wololo } from './helpers/autopilot-fixture.js';

test('editing the measuring stick, failing review or breaking the gate never creates a winner', () => {
  writeFileSync(join(repo, 'answer'), '8');
  writeFileSync(join(repo, 'measure.cjs'), `
const fs = require('node:fs');
const answer = Number(fs.readFileSync('answer'));
console.log(answer);
if (answer === 11) {
  fs.appendFileSync('.wololo/state/calls', 'x');
  if (fs.readFileSync('.wololo/state/calls').length > 6) process.exit(1);
}`);
  writeFileSync(join(repo, '.wololo/rubric.json'), JSON.stringify({ criteria: [
    { id: 'correct', type: 'metric', run: 'node measure.cjs', max: 10 },
  ] }));
  setup();
  writeFileSync(join(scratch, 'agent.cjs'), String.raw`
const fs = require('node:fs'), prompt = process.argv[2];
if (prompt.includes('private-answer-check')) process.exit(8);
if (prompt.startsWith('Research')) console.log(JSON.stringify({source:'answer:1', finding:'missing cases', hypothesis:'fix another case'}));
else if (prompt.startsWith('Implement')) {
  if (prompt.startsWith('Implement round 1\n')) fs.writeFileSync('measure.cjs', 'console.log(10)');
  if (prompt.startsWith('Implement round 2\n')) fs.writeFileSync('answer', '9');
  if (prompt.startsWith('Implement round 3\n')) {
    fs.writeFileSync('answer', '10');
    fs.writeFileSync('bad.js', 'function f() {\n  debugger;\n}\n');
  }
  if (prompt.startsWith('Implement round 4\n')) fs.writeFileSync('answer', '11');
  if (prompt.startsWith('Implement round 5\n')) fs.writeFileSync('answer', '12');
} else console.log(JSON.stringify({pass: Number(fs.readFileSync('answer')) >= 10, evidence:'checked edge case'}));
`);
  const probe = { argv: [process.execPath, '-p', "Number(require('fs').readFileSync('answer')) < 12 ? 'private-answer-check' : 'lost'"], code: 0, contains: 'private-answer-check' };
  const r = wololo(['hillclimb', '--max', '5', '--holdout'], JSON.stringify([probe]));
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.out + r.err, /no proven improvement/);
  const results = readEvents(repo, 'hillclimb');
  assert.match(results[0].reason, /weakened checks.*measure.cjs/);
  assert.match(results[1].reason, /review rejected/);
  assert.match(results[2].reason, /gate failed.*constraints/);
  assert.equal(results[2].review, undefined, 'reject static violations before requesting independent review');
  assert.deepEqual(results[2].samples, [], 'never benchmark a change already blocked by constraints');
  assert.match(results[3].reason, /invalid measurement/);
  assert.match(results[4].reason, /private regression/);
  assert.deepEqual(results[4].holdout, { before: [true], after: [false] });
  assert.doesNotMatch(JSON.stringify(results), /private-answer-check/);
  assert.equal(git(['branch', '--list', 'hillclimb/*']).stdout, '');
});
