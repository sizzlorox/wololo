import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { git, repo, scratch, setup, wololo } from './helpers/autopilot-fixture.js';
import { readEvents } from '../src/core/state.js';

test('hillclimb refuses judgment alone before spending agent calls', () => {
  const r = wololo(['hillclimb', '--max', '1']);
  assert.match(r.out + r.err, /metric criterion/);
  assert.notEqual(r.code, 0);
});

test('discovery works without a metric and leaves the rubric unchanged', () => {
  writeFileSync(join(scratch, 'agent.cjs'), `
    const {spawnSync} = require('node:child_process');
    const nested = spawnSync(process.execPath, [${JSON.stringify(join(process.cwd(), 'bin/wololo.js'))}, 'gate'], {encoding:'utf8'});
    if (nested.status !== 2 || !nested.stderr.includes('parent owns verification')) process.exit(3);
    console.log(JSON.stringify({metrics:[{id:'goal',source:'package.json:1',workflow:'run CLI',measure:'successes',guard:'check status'}]}));
  `);
  const r = wololo(['hillclimb','--discover','--json']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(JSON.parse(r.out).data[0].id, 'goal');
  assert.equal(git(['status','--porcelain']).stdout, '');
});

test('real gates keep an improvement, reject tampering, then build on the winner', () => {
  writeFileSync(join(repo, 'answer'), '7');
  writeFileSync(join(repo, '.wololo/rubric.json'), JSON.stringify({ criteria: [
    { id: 'correct', type: 'metric', run: 'node -p "Number(require(\'fs\').readFileSync(\'answer\'))"', max: 10 },
    { id: 'craft', type: 'judgment' },
  ] }));
  setup();
  writeFileSync(join(scratch, 'agent.cjs'), String.raw
    `
const fs = require('node:fs'), prompt = process.argv[2];
if (process.env.WOLOLO_HILLCLIMB_AGENT !== '1') process.exit(8);
if (prompt.startsWith('Research')) {
  if (prompt.startsWith('Research round 3') && !prompt.includes('Earlier failures for correct: changed verification policy')) process.exit(10);
  console.log(JSON.stringify({source:'answer:1', finding:'missing cases', hypothesis:'fix another case'}));
}
else if (prompt.startsWith('Implement')) {
  fs.writeFileSync('answer', String(Number(fs.readFileSync('answer')) + 1));
  if (prompt.includes('round 2\n')) fs.writeFileSync('.wololo/rubric.json', '{}');
} else if (prompt.includes('You are the judge')) {
  if (!prompt.includes('product') || prompt.includes('git diff') || prompt.includes('Gate command')) process.exit(9);
  fs.writeFileSync(/Write (.+) as JSON/.exec(prompt)[1], JSON.stringify({scores:{craft:1}, notes:{craft:'ran examples'}}));
} else console.log(JSON.stringify({pass:true,evidence:'checked answer against examples'}));
`);
  const head = git(['rev-parse', 'HEAD']).stdout;
  const probe = { argv: [process.execPath, '-p', '42'], code: 0, contains: '42' };
  const r = wololo(['hillclimb', '--max', '3', '--json', '--holdout'], JSON.stringify([probe]));
  assert.equal(r.code, 0, r.out + r.err);
  const { branch } = JSON.parse(r.out).data;
  assert.equal(git(['show', branch + ':answer']).stdout.trim(), '9');
  assert.equal(git(['rev-parse', 'HEAD']).stdout, head);
  const events = readEvents(repo, 'hillclimb');
  assert.deepEqual(events.map(e => e.ok), [true, false, true]);
  assert.equal(events[0].samples.length, 6);
  assert.deepEqual(events[0].holdout, { before: [true], after: [true] });
  assert.match(events[1].reason, /rubric/);
  assert.equal(events[2].base, events[0].candidate);
  const report = wololo(['hillclimb', '--history', '--json']);
  assert.equal(report.code, 0, report.out + report.err);
  const history = JSON.parse(report.out).data;
  assert.equal(history.branch, branch);
  assert.deepEqual(history.rounds.map((/** @type {any} */ r) => r.head), [events[0].candidate, events[0].candidate, events[2].candidate]);
  assert.deepEqual(history.rounds.map((/** @type {any} */ r) => r.values.correct), [8,8,9]);
  assert.equal(history.rounds[1].reason, events[1].reason);
});
