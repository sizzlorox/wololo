import assert from 'node:assert/strict';
import { test } from 'node:test';
import { builtAlready } from '../src/features/autopilot/loop.js';

// v-sim-v2: the resize step's builder finished at 09:54; every autopilot restart after that started a
// fresh builder that re-timed all 60 test files (30+ minutes each) instead of going on to the gate.

const n = (/** @type {string} */ ts, /** @type {string} */ s) => `${ts} ${s}`;

test('a step whose builder finished, with nothing reopening it since, is not built again', () => {
  const done = [n('2026-12-02T09:29:52Z', 'WorldState gains constructionWeather'), n('2026-12-02T09:54:13Z', 'autopilot: builder (claude) finished')];
  assert.equal(builtAlready(done), true);
  assert.equal(builtAlready([...done, n('2026-12-02T10:00:00Z', 'gate red: fixer working')]), true, 'later notes that are not a block do not reopen it');
});

test('a step is built (again) when its builder never finished, or it was blocked after', () => {
  assert.equal(builtAlready([]), false);
  assert.equal(builtAlready([n('t1', 'autopilot: builder did not finish (timed out after 45m); continuing (1/2)')]), false);
  assert.equal(builtAlready([n('t1', 'autopilot: builder (claude) finished'), n('t2', 'autopilot: builder did not finish (stalled); continuing (1/2)')]), false, 'the last builder is what counts');
  assert.equal(builtAlready([n('t1', 'autopilot: builder (claude) finished'), n('t2', 'blocked: autopilot: could not merge')]), false, 'a block after it asks for a rebuild');
});
