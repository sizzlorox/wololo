import assert from 'node:assert/strict';
import { test } from 'node:test';
import { leftovers, memoryKills, runTree } from '../src/core/run-tree.js';

// v-sim-v2, 2026-12-17: the keeper's memory ceiling killed the person's World of Warcraft three times.
// WoW was older than the run, but Windows kept its dead launcher's ID as its parent, and once that ID
// was reused by a run process WoW looked like the run's child: it was capped to the run's cores, and
// from then on "carrying the cap" kept it in the run for good.

const MASK = 0xf;
/** @param {Partial<import('../src/core/run-tree.js').Proc>} p @returns {import('../src/core/run-tree.js').Proc} */
const proc = (p) => ({ pid: 0, ppid: 0, created: 0, name: 'node.exe', command: '', affinity: 0xffffff, low: false, mb: 50, ...p });

test("a process older than the run is never its child, whatever Windows lists as its parent", () => {
  const table = [
    proc({ pid: 100, ppid: 1, created: 1000, name: 'node.exe', command: 'wololo autopilot' }),
    proc({ pid: 200, ppid: 100, created: 1100, name: 'claude.exe' }),
    // WoW started at 500; its launcher (pid 200 back then) died, and 200 was reused by the run's agent
    proc({ pid: 300, ppid: 200, created: 500, name: 'Wow.exe', command: 'D:/World of Warcraft/_forever_/Wow.exe', mb: 6300 }),
    proc({ pid: 400, ppid: 300, created: 600, name: 'BlizzardError.exe' }),
  ];
  const r = runTree(table, 100, [], MASK);
  assert.deepEqual([...r.ours].sort(), [200], 'the agent is the run\'s; WoW and what WoW started are not');
  assert.deepEqual([...r.killable].sort(), [200]);
});

test('a capped orphan is the run\'s only if it is a tool the run starts, and it is never killed for memory', () => {
  const table = [
    proc({ pid: 100, ppid: 1, created: 1000, command: 'wololo autopilot' }),
    // Git Bash broke the chain: an orphaned node carrying the run's cap
    proc({ pid: 500, ppid: 999, created: 1200, name: 'node.exe', affinity: MASK, low: true }),
    // a game the person set to low priority on the same cores: not ours
    proc({ pid: 600, ppid: 999, created: 1300, name: 'Wow.exe', affinity: MASK, low: true, mb: 6300 }),
  ];
  const r = runTree(table, 100, [], MASK);
  assert.ok(r.ours.has(500), 'a tool carrying the cap is kept capped');
  assert.ok(!r.ours.has(600), 'a game carrying the same cap is left alone');
  assert.ok(!r.killable.has(500), 'a guess is never killed: only processes that provably belong to the run');
});

test('processes running from the run\'s worktrees, and their children, are the run\'s', () => {
  const table = [
    proc({ pid: 100, ppid: 1, created: 1000, command: 'wololo autopilot' }),
    proc({ pid: 700, ppid: 999, created: 1400, command: 'node D:/workspace/.app-wololo-worktrees/step-1/node_modules/vite/bin/vite.js' }),
    proc({ pid: 701, ppid: 700, created: 1500, name: 'esbuild.exe' }),
    proc({ pid: 702, ppid: 700, created: 900, name: 'Discord.exe' }),
  ];
  const r = runTree(table, 100, ['D:/workspace/.app-wololo-worktrees'], MASK);
  assert.deepEqual([...r.killable].sort(), [700, 701]);
  assert.ok(!r.ours.has(702), 'an older process listing it as parent is not its child');
});

test('once the run is gone, what it left running is found: seen before, or running from its worktrees', () => {
  // v-sim-v2, 2026-12-20: the stopped run's balance sim and gate kept running with their parents dead
  const table = [
    proc({ pid: 200, ppid: 1, created: 1200, command: 'sh wololo gate' }), // seen while the run lived
    proc({ pid: 300, ppid: 1, created: 5000, command: 'Wow.exe' }), // a reused ID: seen 300 started at 1300
    proc({ pid: 400, ppid: 1, created: 1400, command: 'node D:/workspace/.app-wololo-worktrees/step-115/node_modules/.bin/tsx balance.ts' }),
    proc({ pid: 401, ppid: 400, created: 1450, command: 'node --require tsx' }),
    proc({ pid: 500, ppid: 1, created: 1100, command: 'node keeper.js' }), // the keeper itself
    proc({ pid: 600, ppid: 1, created: 1600, command: 'Discord.exe' }),
  ];
  const seen = new Map([[200, 1200], [300, 1300], [500, 1100]]);
  const left = leftovers(table, seen, ['D:/workspace/.app-wololo-worktrees'], 500).map((p) => p.pid).sort();
  assert.deepEqual(left, [200, 400, 401], 'the gate and the sim; never a reused ID, the keeper or the person\'s apps');
});

test("memory kills: only the run's own processes, past the ceiling, or its biggest when the machine runs low", () => {
  const table = [proc({ pid: 1, mb: 900 }), proc({ pid: 2, mb: 7000 }), proc({ pid: 3, mb: 2500 }), proc({ pid: 9, name: 'Wow.exe', mb: 9000 })];
  const mine = new Set([1, 2, 3]);
  assert.deepEqual(memoryKills(table, mine, 30_000, { maxMB: 6144, minFreeMB: 4096 }).map((p) => p.pid), [2], 'past the ceiling; never the game');
  const calm = new Set([1, 3]);
  assert.deepEqual(memoryKills(table, calm, 30_000, { maxMB: 6144, minFreeMB: 4096 }), [], 'plenty free: nothing');
  assert.deepEqual(memoryKills(table, calm, 2000, { maxMB: 6144, minFreeMB: 4096 }).map((p) => p.pid), [3], 'machine low: the run\'s biggest, not the bigger game');
  assert.deepEqual(memoryKills(table, new Set(), 100, { maxMB: 6144, minFreeMB: 4096 }), [], 'nothing of the run\'s: nothing');
});
