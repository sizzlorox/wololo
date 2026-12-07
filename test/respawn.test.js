import assert from 'node:assert/strict';
import { test } from 'node:test';
import { QUICK_MS, quickStops } from '../src/features/autopilot/respawn.js';

// v-sim-v2: a step's worker stopped as soon as it started, with nothing in its log, and the run
// started it again: 2,800 times in 25 minutes, leaking a file handle each time

test('a worker that keeps stopping right after it starts is caught on the third time; one that ran is not', () => {
  const seen = quickStops();
  assert.equal(seen.stopped('a', 1000, 1000 + 50), false);
  assert.equal(seen.stopped('a', 2000, 2000 + 50), false);
  assert.equal(seen.stopped('a', 3000, 3000 + 50), true, 'third quick stop in a row');
  assert.equal(seen.stopped('b', 0, QUICK_MS + 1), false, 'ran a while: a normal stop');
  assert.equal(seen.stopped('c', 0, 10), false);
  assert.equal(seen.stopped('c', 0, QUICK_MS + 1), false, 'a real run in between resets the count');
  assert.equal(seen.stopped('c', 0, 10), false);
  assert.equal(seen.stopped('c', 0, 10), false);
});
