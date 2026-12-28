import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readEvents, recordEvent } from '../src/core/state.js';
import { git, prompts, repo, scratch, setup, wololo } from './helpers/autopilot-fixture.js';
import { expand, proposalHistory, saturated } from '../src/features/autopilot/expand.js';
import { measurement } from '../src/features/verify/measurements.js';
import { compare, contractOf } from '../src/features/guard/contract.js';
import { loadConfig } from '../src/core/config.js';

function prepare(reject = false, rotate = false) {
  writeFileSync(join(repo, 'answer'), 'A');
  writeFileSync(join(repo, 'spec.txt'), 'Uppercase individual letters. Preserve punctuation.');
  writeFileSync(join(repo, '.wololo/rubric.json'), JSON.stringify({criteria: reject ? [{id:'verified',type:'verify'}] : [
    {id: 'errors', type: 'metric', run: 'node -p 0', min: 10, max: 0},
  ]}));
  writeFileSync(join(repo, '.wololo/probe.mjs'), `
    import { readFileSync } from 'node:fs';
    const supported = readFileSync('answer','utf8');
    const inputs = JSON.parse(readFileSync(0,'utf8'));
    console.log(JSON.stringify(inputs.map(s => s === 'letters' ? supported : supported.includes(s.toUpperCase()) ? s.toUpperCase() : s)));
  `);
  setup();
  writeFileSync(join(scratch, 'agent.cjs'), String.raw`
const fs = require('node:fs'), p = process.argv[2];
const reject = ${reject};
const rotate = ${rotate};
if (rotate) fs.appendFileSync(process.env.PROMPT_LOG, JSON.stringify(p) + '\n');
const answer = fs.readFileSync('answer','utf8');
const plans = rotate && fs.readFileSync(process.env.PROMPT_LOG, 'utf8').split('\n').filter(line => line.startsWith('"Expand'));
const next = (rotate ? plans.length > 1 : answer !== 'A') ? 'c' : 'b';
if (p.startsWith('Expand')) {
  console.log(JSON.stringify({id:'letter_'+next, source:'spec.txt:1', finding:'not uppercased', hypothesis:'support more letters',
    cases:[{input:'!',expected:'!'},{input:next,expected:next.toUpperCase()}]}));
} else if (p.startsWith('Validate')) {
  if (p.includes('"expected":') || p.includes('not uppercased')) process.exit(7);
  console.log(JSON.stringify({pass:true,outputs:['!',next.toUpperCase()],evidence:'spec.txt requires uppercase'}));
} else if (p.startsWith('Implement')) {
  if (reject && !rotate && p.startsWith('Implement round 2')) fs.appendFileSync('.wololo/probe.mjs','// bypass');
  fs.writeFileSync('answer', answer + next.toUpperCase());
} else if (p.startsWith('Independently')) {
  console.log(JSON.stringify({pass:!reject,evidence:reject ? 'regression on unsupported inputs' : 'manual examples'}));
} else process.exit(9);
`);
}

test('a saturated lower-is-better metric expands twice and ordinary verification enforces both gains', () => {
  prepare();
  const original = git(['rev-parse','HEAD']).stdout.trim();
  const r = wololo(['hillclimb','--max','2','--json']);
  assert.equal(r.code, 0, r.out + r.err);
  const {branch, kept, values} = JSON.parse(r.out).data;
  assert.equal(kept, 2, r.err);
  assert.deepEqual(values, {errors:0, letter_b:2, letter_c:2});
  assert.equal(git(['rev-parse','HEAD']).stdout.trim(), original);
  assert.equal(git(['diff', original, branch, '--', '.wololo/rubric.json']).stdout, '');
  const events = readEvents(repo,'hillclimb');
  assert.deepEqual(events.map(e => e.target), ['letter_b','letter_c']);
  const history = JSON.parse(wololo(['hillclimb','--history','--json']).out).data;
  assert.deepEqual(history.baseline, {errors:0});
  assert.equal(history.rounds[0].expansion.baseline.hits, 1);
  assert.equal(history.rounds[1].expansion.review.pass, true);
  assert.equal(events[1].samples.length, 6);
  assert.equal(events[1].before.values.letter_c, 1);
  assert.equal(git(['switch',branch]).status, 0);
  assert.equal(wololo(['verify']).code, 0);
  const file = join(repo,'.wololo/measurements/letter_b.json');
  const ctx = { root: repo, cwd: repo, config: loadConfig(repo), hasConfig: true, readStdin: async () => '', env: {} };
  const locked = contractOf(ctx);
  const saved = readFileSync(file,'utf8');
  writeFileSync(file,saved.replace('"B"', '"b"'));
  assert.match(compare(locked, contractOf(ctx)).weakened.join(' '), /letter_b.json/);
  writeFileSync(file,saved);
  writeFileSync(join(repo,'answer'), 'AC');
  const fail = wololo(['verify']);
  assert.notEqual(fail.code, 0);
  assert.match(fail.out + fail.err, /letter_b/);
});

test('autonomous text probe persists on the winning branch and fails verification on regression', () => {
  prepare();
  writeFileSync(join(scratch, 'agent.cjs'), String.raw`
    const fs = require('node:fs'), p = process.argv[2];
    if (p.startsWith('Expand') && p.includes('"probe"')) {
      console.log(JSON.stringify({id:'alphabet',source:'spec.txt:1',finding:'missing uppercase B',hypothesis:'support B',
        probe:{view:'letters'}, cases:[{input:'A',expected:'present'},{input:'B',expected:'present'},{input:'b',expected:'absent'}]}));
    } else if (p.startsWith('Validate') && !p.includes('"expected"')) {
      console.log(JSON.stringify({pass:true,outputs:['present','present','absent'],evidence:'spec.txt:1'}));
    } else if (p.startsWith('Implement')) fs.writeFileSync('answer','AB');
    else if (p.startsWith('Independently')) console.log(JSON.stringify({pass:true,evidence:'uppercase only'}));
    else process.exit(7);
  `);
  const r = wololo(['hillclimb','--max','1','--json']);
  assert.equal(r.code, 0, r.err);
  const {branch, kept} = JSON.parse(r.out).data;
  assert.equal(kept, 1, r.err);
  assert.equal(git(['switch',branch]).status, 0);
  const path = join(repo,'.wololo/measurements/alphabet.json');
  const saved = readFileSync(path,'utf8');
  assert.deepEqual(JSON.parse(saved).probe, {view:'letters'});
  assert.equal(wololo(['verify']).code, 0);
  const ctx = { root: repo, cwd: repo, config: loadConfig(repo), hasConfig: true, readStdin: async () => '', env: {} };
  const locked = contractOf(ctx);
  writeFileSync(path, saved.replace('"letters"', '"AB"'));
  assert.match(compare(locked, contractOf(ctx)).weakened.join(' '), /alphabet.json/);
  writeFileSync(path, saved);
  writeFileSync(join(repo,'answer'),'A');
  const regression = wololo(['verify']);
  assert.notEqual(regression.code, 0);
  assert.match(regression.out + regression.err, /alphabet passed 2\/3/);
});

test('a planner can build a blind-reviewed text probe with working positive and negative controls', async () => {
  prepare();
  const spec = { id:'letters', source:'spec.txt:1', finding:'missing capital', hypothesis:'fix output',
    probe:{view:'letters'}, cases:[{input:'A',expected:'present'},{input:'B',expected:'present'},{input:'z',expected:'absent'}] };
  const result = await expand(repo, 'HEAD', [], [], async (role, prompt) => {
    if (role === 'planner') return JSON.stringify(spec);
    assert.ok(prompt.includes('"view":"letters"'));
    assert.ok(!prompt.includes('"expected"'));
    return JSON.stringify({pass:true,outputs:['present','present','absent'],evidence:'spec.txt:1'});
  }, '');
  assert.deepEqual(result.spec, spec);
  assert.deepEqual(result.baseline.actual, ['present','absent','absent']);
  const noNegative = {...spec,cases:[...spec.cases.slice(0,2),{input:'C',expected:'present'}]};
  await assert.rejects(expand(repo,'HEAD',[],[],async role => JSON.stringify(role === 'planner'
    ? noNegative : {pass:true,outputs:['present','present','present'],evidence:'spec.txt:1'}), ''), /negative controls/);
  assert.throws(() => measurement({...spec,probe:{view:'ab',run:'exit 0'}}), /probe/);
});

test('expansion requires independent labels and a stable mix of working and failing examples', async () => {
  prepare();
  const spec = {id:'missing',source:'spec.txt:1',finding:'gap',hypothesis:'fix',cases:[
    {input:'!',expected:'!'}, {input:'b',expected:'B'},
  ]};
  /** @param {typeof spec} proposed @param {string[]} outputs */
  const propose = (proposed, outputs) => expand(repo, 'HEAD', [], [], async role =>
    JSON.stringify(role === 'planner' ? proposed : {pass:true,outputs,evidence:'spec.txt:1'}), '');
  await assert.rejects(propose(spec,['!','b']), /disagreed/);
  await assert.rejects(propose({...spec,cases:[spec.cases[0],{input:'a',expected:'A'}]},['!','A']), /passing control/);
  await assert.rejects(propose({...spec,cases:[spec.cases[1],{input:'c',expected:'C'}]},['B','C']), /passing control/);
  assert.throws(() => measurement({...spec,id:'../overwrite'}), /id must match/);
  assert.throws(() => measurement({...spec,cases:[spec.cases[0],spec.cases[0]]}), /duplicate measurement case: !/);
  assert.throws(() => measurement({...spec,hypothesis:'',cases:[spec.cases[0]]}),
    /hypothesis must be 1-1000 characters of text; cases must be an array of 2 to 8/);
  assert.throws(() => measurement({...spec,probe:{view:'v'}}), /needs at least 3 cases.*"present" or "absent"/);
  assert.deepEqual(measurement({...spec,run:'exit 1'}), spec);
  assert.equal(saturated([{id:'rate',type:'metric',max:2}], {rate:1}),false);
  writeFileSync(join(repo,'.wololo/probe.mjs'), `
    import {existsSync,writeFileSync} from 'node:fs';
    const flip = existsSync('called');
    writeFileSync('called','yes');
    console.log(JSON.stringify(['!',flip?'q':'b']));
  `);
  await assert.rejects(propose(spec,['!','B']), /unstable/);
});

test('rejection memory keeps three counterexamples per recent target and drops winners', () => {
  const history = proposalHistory(repo);
  for (const detail of ['one','two','three','four']) history.reject('gap', detail);
  for (let i = 1; i < 20; i++) history.reject('gap_' + i, 'another issue');
  assert.deepEqual(history.feedback('gap'), ['two','three','four']);
  history.reject('gap_20', 'counterexample');
  assert.deepEqual(history.feedback('gap'), []);
  history.accept('gap_20');
  assert.deepEqual(history.feedback('gap_20'), []);
  assert.doesNotMatch(history.plan(), /gap_20/);
});

test('a restarted planner sees repeated rejected targets but no previous agent text', () => {
  prepare(true, true);
  for (const target of ['old_gap', 'old_gap', 'first', 'second', 'third', 'untrusted\ntext']) {
    recordEvent(repo, { type: 'hillclimb', branch: 'hillclimb/old', target, ok: false,
      expansion: { spec: { id: target } }, review: { evidence: 'old agent transcript' } });
  }
  wololo(['hillclimb','--max','1']);
  const plan = prompts().find(p => p.startsWith('Expand'));
  assert.match(plan, /"old_gap":2/);
  assert.doesNotMatch(plan, /untrusted\\ntext|old agent transcript/);
  assert.doesNotMatch(prompts().find(p => p.startsWith('Implement')), /old_gap/);
});

test('expansion planners learn from rejected attempts without assigning them to unrelated targets', () => {
  prepare(true, true);
  wololo(['hillclimb','--max','3']);
  const events = readEvents(repo,'hillclimb');
  assert.deepEqual(events.map(e => e.target), ['letter_b', 'letter_b', 'letter_c']);
  assert.equal(new Set(events.map(e => e.base)).size, 1);
  assert.equal(prompts().filter(p => p.startsWith('Validate')).length, 3);
  assert.equal(prompts().filter(p => p.startsWith('Independently')).length, 3);
  assert.match(prompts().find(p => p.startsWith('Implement round 2')), /regression on unsupported inputs/);
  const plans = prompts().filter(p => p.startsWith('Expand'));
  assert.equal(plans.length, 2);
  assert.match(plans[1], /regression on unsupported inputs/);
  const build = prompts().find(p => p.startsWith('Implement round 3'));
  assert.match(build, /letter_c/);
  assert.doesNotMatch(build, /regression on unsupported inputs/);
});

test('probe-only discovery never retains a rejected change or accepts an altered probe', () => {
  prepare(true);
  const r = wololo(['hillclimb','--max','2']);
  assert.equal(r.code,1,r.err);
  const events = readEvents(repo,'hillclimb');
  assert.match(events[0].reason,/independent review rejected/);
  assert.match(events[1].reason,/changed verification policy/);
  assert.equal(git(['branch','--list','hillclimb/*']).stdout,'');
  assert.equal(git(['status','--porcelain']).stdout,'');
});
