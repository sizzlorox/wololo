import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compare, measure, researchSource } from '../src/features/autopilot/evidence.js';
import { chooseMetric, proposals } from '../src/features/autopilot/research.js';
import { replyJson } from '../src/features/autopilot/reply.js';
import { parseCases, replay, losses } from '../src/features/autopilot/holdout.js';

test('private cases check status and output, and gains cannot cancel lost cases', async () => {
  assert.throws(() => parseCases('[]'));
  assert.throws(() => parseCases('[{"argv":"echo ok","code":0}]'));
  const testCase = { argv: [process.execPath, '-p', '42'], code: 0, contains: '42' };
  const cases = parseCases(JSON.stringify([testCase, { ...testCase, code: 2 }, { ...testCase, contains: 'wrong' }]));
  assert.deepEqual(await replay(process.cwd(), cases), [true, false, false]);
  assert.equal(losses([true,false,false], [false,true,true]), 1);
});

test('a role reply is its JSON, bare or in the one code fence it holds', () => {
  // Seen on a Linux worker: rounds died on "Unexpected token '`'", the JSON fenced, then with a line after the fence.
  const json = '{"source":"src/a.js:3","finding":"f","hypothesis":"h"}';
  const fenced = ['```json\n' + json + '\n```', '```\n' + json + '\n```\n', '\n```JSON\r\n' + json + '\r\n```  '];
  const chatty = ['```json\n' + json + '\n```\nDone: one finding.', 'Here is the measurement.\n\n```json\n' + json + '\n```',
    // Seen on the worker: a verifier quoted the code it fixed in its own fence before the JSON.
    'Fixed src/a.js:\n```js\nconst x = 1;\n```\n\n```json\n' + json + '\n```'];
  for (const reply of [json, `  ${json}\n`, ...fenced, ...chatty]) assert.deepEqual(replyJson(reply), JSON.parse(json), reply);
  for (const reply of ['Here it is: ' + json, '```json\n{"a":1}\n```\nor\n```json\n{"b":2}\n```', '```json\n' + json, '', '```js\nconst x = 1;\n```'])
    assert.throws(() => replyJson(reply), /JSON/, reply);
});

test('research rotates across outcomes and avoids exhausted targets', () => {
  const values = { latency: 300, accuracy: 90 };
  assert.equal(chooseMetric(metrics, values, []), 'latency');
  assert.equal(chooseMetric(metrics, values, ['latency']), 'accuracy');
  assert.equal(chooseMetric(metrics, { ...values, accuracy: 100 }, ['latency']), 'latency');
});

test('discovery requires evidence and strips executable suggestions', () => {
  const p = { id: 'accuracy', source: 'README.md:1', workflow: 'type a command', measure: 'correct results', guard: 'no side effects' };
  const parse = (/** @type {unknown[]} */ list) => proposals(process.cwd(), 'HEAD', JSON.stringify({ metrics: list }));
  assert.deepEqual(parse([{ ...p, run: 'exit 1' }]), [p]);
  assert.throws(() => parse([{ ...p, source: 'fake-file.xyz:99' }]));
  assert.throws(() => parse([p,p]));
});

test('local research must cite a line that exists at the measured commit', () => {
  assert.equal(researchSource(process.cwd(), 'HEAD', 'README.md:1'), true);
  assert.equal(researchSource(process.cwd(), 'HEAD', 'README.md:9999999'), false);
  assert.equal(researchSource(process.cwd(), 'HEAD', 'made-up-file.txt:1'), false);
  assert.equal(researchSource(process.cwd(), 'HEAD', 'trust me'), false);
  assert.equal(researchSource(process.cwd(), 'HEAD', 'https://example.org/article'), true);
});

/** @type {import('../src/features/score/command.js').Criterion[]} */
const metrics = [
  { id: 'latency', type: 'metric', min: 500, max: 0 },
  { id: 'accuracy', type: 'metric', max: 100 },
];

test('lower is better, minimum effect and non-target outcomes are hard constraints', () => {
  const pairs = Array.from({ length: 6 }, () => ({
    before: { latency: 80, accuracy: 93 }, after: { latency: 70, accuracy: 93 },
  }));
  assert.equal(compare(metrics, pairs, 'latency', 10), '');
  assert.match(compare(metrics, pairs, 'latency', 11), /no repeatable/);
  pairs[2].after.accuracy = 92;
  assert.match(compare(metrics, pairs, 'latency', 0), /accuracy/);
  pairs[2].after.accuracy = 93;
  pairs[5].before.latency = 70;
  assert.match(compare(metrics, pairs, 'latency', 0), /no repeatable/);
  pairs[5].before.latency = NaN;
  assert.match(compare(metrics, pairs, 'latency', 0), /invalid/);
  assert.match(compare(metrics, pairs.slice(0, 5), 'latency', 0), /insufficient/);
});

test('failed command printing a plausible score and noisy output both fail closed', async () => {
  for (const run of ['node -e "console.log(100);process.exit(1)"', 'node -p "1" && node -p "2"']) {
    await assert.rejects(measure([{ ...metrics[0], run }], process.cwd()), /invalid measurement/);
  }
});
