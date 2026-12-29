import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { graphCheck, graphUse } from '../src/features/doctor/graph.js';
import { recorder } from '../src/features/autopilot/transcript.js';
import { saveRun } from '../src/features/autopilot/usage.js';

/** @param {string} root @param {string} role @param {string[]} tools @param {boolean} [graph] */
const run = (root, role, tools, graph = true) => {
  const rec = recorder(root, role, 'go');
  for (const tool of tools) rec.add({ kind: 'call', tool, text: '{}' });
  saveRun(root, /** @type {any} */ ({ type: 'agent', id: rec.id, transcript: rec.id, role, ts: new Date().toISOString(), live: false, graph }));
};

test('doctor counts, per role, the runs offered the code graph that called it, and fails a role that never does', () => {
  const root = mkdtempSync(join(tmpdir(), 'wololo-graph-use-'));
  assert.equal(graphCheck(root), undefined, 'no run offered the graph: nothing to say');
  run(root, 'builder', ['Read', 'mcp__codebase-memory-mcp__search_graph']);
  run(root, 'builder', ['Bash']);
  run(root, 'verifier (edge cases and invalid input)', ['mcp__codebase-memory-mcp__trace_path']);
  // (a step's title after the dot keeps the runs apart: transcripts made in one millisecond share an id)
  for (let n = 0; n < 3; n++) run(root, `judge · step ${n}`, ['Read']);
  run(root, 'fixer', ['Read'], false);
  assert.deepEqual(graphUse(root, 0), [
    { role: 'builder', offered: 2, used: 1 },
    { role: 'judge', offered: 3, used: 0 },
    { role: 'verifier', offered: 1, used: 1 },
  ], 'roles by name; a run not offered the graph does not count');
  const check = graphCheck(root);
  assert.equal(check?.[0], false);
  assert.match(check?.[1] ?? '', /judge never called it in 3 run\(s\)/);
  assert.match(check?.[1] ?? '', /builder 1\/2/);
  run(root, 'judge', ['mcp__codebase-memory-mcp__get_code_snippet']);
  assert.equal(graphCheck(root)?.[0], true, 'every role offered it has used it');
});

test('a role offered the graph in fewer than three runs is not failed yet', () => {
  const root = mkdtempSync(join(tmpdir(), 'wololo-graph-use-'));
  run(root, 'planner · a', ['Read']);
  run(root, 'planner · b', ['Read']);
  assert.equal(graphCheck(root)?.[0], true);
});
