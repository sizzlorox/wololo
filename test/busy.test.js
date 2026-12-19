import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { busyTime } from '../src/core/exec.js';
import './helpers/cpu-samples.js';

// v-sim-v2: a builder waiting on its balance sim was killed as stalled (no output, no file changes)
// while the sim used every core it had. Through Git Bash the sim had lost its parent chain.

const wait = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

/** A detached process whose command line names `dir`; its launcher exits, as through Git Bash. */
const orphan = async (/** @type {string} */ dir, /** @type {string} */ body) => {
  const launcher = spawn(process.execPath, ['-e', `const c=require('child_process').spawn(process.execPath,['-e',${JSON.stringify(body)},${JSON.stringify(dir)}],{detached:true,stdio:'ignore'});c.unref();console.log(c.pid)`], { stdio: ['ignore', 'pipe', 'ignore'] });
  const pid = await new Promise((resolve) => launcher.stdout.once('data', (d) => resolve(Number(String(d).trim()))));
  await new Promise((r) => launcher.once('close', r));
  return /** @type {number} */ (pid);
};

test('cpu used by what runs from a worktree counts, even with its parent gone; idle work and other folders do not', { timeout: 180_000 }, async () => {
  const tree = mkdtempSync(join(tmpdir(), 'wololo-busy-'));
  const other = mkdtempSync(join(tmpdir(), 'wololo-busy-other-'));
  const idle = mkdtempSync(join(tmpdir(), 'wololo-busy-idle-'));
  const sleeper = 'setTimeout(()=>{},120000) /* wololo-simulated-cpu */';
  const pids = [await orphan(tree, sleeper), await orphan(other, sleeper), await orphan(idle, 'setTimeout(()=>{},120000)')];
  try {
    const a = { tree: busyTime(tree, true), idle: busyTime(idle, true), other: busyTime(tree, false) };
    // Wait for the OS to expose the orphan's command line.
    const deadline = Date.now() + 60_000;
    while (busyTime(tree, true) - a.tree < 1 && Date.now() < deadline) await wait(1000);
    assert.ok(busyTime(tree, true) - a.tree >= 1, 'the sim in the worktree used cpu');
    assert.ok(busyTime(idle, true) - a.idle < 0.5, 'a waiting process did not');
    assert.ok(busyTime(tree, false) - a.other < 0.5, 'outside a worktree wololo owns, only its own tree counts');
  } finally {
    for (const p of pids) {
      try {
        process.kill(p);
      } catch {
        // gone
      }
    }
  }
});
