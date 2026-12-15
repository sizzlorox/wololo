import assert from 'node:assert/strict';
import { test } from 'node:test';
import { failureTail } from '../src/core/text.js';

const passing = (/** @type {number} */ n) => Array.from({ length: n }, (_, i) => ` ✓ tests/t${i}.test.ts (3 tests) 4ms`);

test('trimmed test output keeps the failing tests, not just the last lines', () => {
  // v-sim-v2: a repair step got "FAIL test-fast … (213 lines omitted)" and 60 passing lines; the
  // failing test's name and error were in the omitted part, so the agent started blind
  const out = [...passing(50), ' × tests/sim/perf.test.ts > runs a decade under 10 s 10048ms', '   → expected 10048 to be less than 10000', ...passing(200)].join('\n');
  const kept = failureTail(out, 20);
  assert.match(kept, /× tests\/sim\/perf\.test\.ts > runs a decade/);
  assert.match(kept, /expected 10048 to be less than 10000/, 'with the lines right after it');
  assert.match(kept, /t199\.test\.ts/, 'and still the end of the output');
  assert.ok(kept.split('\n').length < 40, kept);
});

test('output with no failure markers is the plain tail', () => {
  const out = passing(100).join('\n');
  const kept = failureTail(out, 10);
  assert.equal(kept.split('\n').length, 11);
  assert.match(kept, /90 lines omitted/);
});

test('short output is kept whole', () => {
  assert.equal(failureTail('FAIL x\nError: boom', 10), 'FAIL x\nError: boom');
});
