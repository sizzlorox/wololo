import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { processes, reaper } from '../src/core/exec.js';

// v-sim-v2: builders started test runs in the background and ended; 96 vitest workers kept the PC busy.

const alive = (/** @type {number} */ pid) => processes().some((p) => p.pid === pid);
const wait = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

test('what an agent started and left running is killed when the agent is gone', { timeout: 60_000 }, async () => {
  // the "agent" starts a long-running child detached from itself, prints its pid, and stays up
  const agent = spawn(process.execPath, ['-e', "const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'});c.unref();console.log(c.pid);setInterval(()=>{},1000)"], { stdio: ['ignore', 'pipe', 'ignore'] });
  const child = await new Promise((resolve) => agent.stdout.once('data', (d) => resolve(Number(String(d).trim()))));
  const watch = reaper(agent.pid);
  watch.sample();
  agent.kill(); // only the agent: its child is orphaned, as when an agent CLI exits
  await new Promise((r) => agent.once('close', r));
  assert.ok(alive(child), 'the orphan outlived the agent');
  assert.equal(watch.reap(), 1);
  await wait(1500);
  assert.ok(!alive(child), 'and was stopped');
});

test('a process seen once but gone (or its id reused) is left alone', { timeout: 60_000 }, async () => {
  const agent = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
  const watch = reaper(agent.pid);
  watch.sample();
  agent.kill();
  await new Promise((r) => agent.once('close', r));
  assert.equal(watch.reap(), 0, 'nothing it started is running');
});
