import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { descendants, processes, reapOrphans, reapRecorded, reaper } from '../src/core/exec.js';

test('a reused Windows parent PID cannot claim an older child or its subtree', () => {
  const root = { pid: 41, ppid: 1, started: '639332000000000001', cpu: 0, cmd: 'agent' };
  const stale = { ...root, pid: 42, ppid: 41, started: '639332000000000000' };
  const nested = { ...root, pid: 43, ppid: 42, started: '639332000000000003' };
  const child = { ...root, pid: 44, ppid: 41, started: '639332000000000002' };
  const list = [stale, nested, child, root];
  assert.deepEqual(descendants(41, list), [41, 44]);
  assert.deepEqual(descendants(42, list), [42, 43]);
});

// v-sim-v2: builders started test runs in the background and ended; 96 vitest workers kept the PC busy.

const alive = (/** @type {number} */ pid) => processes().some((p) => p.pid === pid);
// bounds stop a hung test only: listing processes takes 10-20s on a machine an autopilot keeps busy
const wait = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

test('what an agent started and left running is killed when the agent is gone', { timeout: 180_000 }, async () => {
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

test('an orphan running from a worktree is stopped; one with a live parent, or from elsewhere, is not', { timeout: 180_000 }, async () => {
  // v-sim-v2: an agent's `npx vitest run` through Git Bash outlived the agent and the autopilot being
  // killed: its parent chain was broken, so no tree kill reached it, and its 24 workers kept the CPU busy
  const tree = mkdtempSync(join(tmpdir(), 'wololo-orphan-wt-'));
  const other = mkdtempSync(join(tmpdir(), 'wololo-orphan-other-'));
  // a launcher starts a detached child whose command line names the folder, prints its pid, and exits
  const orphan = async (/** @type {string} */ dir) => {
    const launcher = spawn(process.execPath, ['-e', `const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)',${JSON.stringify(dir)}],{detached:true,stdio:'ignore'});c.unref();console.log(c.pid)`], { stdio: ['ignore', 'pipe', 'ignore'] });
    const pid = await new Promise((resolve) => launcher.stdout.once('data', (d) => resolve(Number(String(d).trim()))));
    await new Promise((r) => launcher.once('close', r));
    return /** @type {number} */ (pid);
  };
  const lost = await orphan(tree);
  const elsewhere = await orphan(other);
  const parented = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)', tree], { stdio: 'ignore' });
  try {
    assert.equal(reapOrphans(tree), 1, 'only the orphan from the worktree');
    await wait(1500);
    assert.ok(!alive(lost), 'the orphan is gone');
    assert.ok(alive(elsewhere), 'a process from another folder is not ours');
    assert.ok(alive(/** @type {number} */ (parented.pid)), 'one whose parent is alive is still in use');
  } finally {
    parented.kill();
    try {
      process.kill(elsewhere);
    } catch {
      // gone
    }
  }
});

test('an orphan whose own command line does not name the worktree, but a process under it does, is stopped', { timeout: 180_000 }, async () => {
  // v-sim-v2: the orphan root was Git Bash running `npx vite preview`; only the node under it named the worktree
  const tree = mkdtempSync(join(tmpdir(), 'wololo-orphan-wt-'));
  const inner = `require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)',process.env.TEST_WORKTREE],{stdio:'ignore'});setInterval(()=>{},1000)`;
  const launcher = spawn(process.execPath, ['-e', `const c=require('child_process').spawn(process.execPath,['-e',${JSON.stringify(inner)}],{detached:true,stdio:'ignore'});c.unref();console.log(c.pid)`], { stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, TEST_WORKTREE: tree } });
  const root = await new Promise((resolve) => launcher.stdout.once('data', (d) => resolve(Number(String(d).trim()))));
  await new Promise((r) => launcher.once('close', r));
  await wait(1000); // the grandchild starts
  assert.ok(!processes().find((p) => p.pid === root)?.cmd.includes(tree), "the root's own command line does not name it");
  assert.equal(reapOrphans(tree), 1);
  await wait(1500);
  assert.ok(!alive(/** @type {number} */ (root)), 'the root is gone');
  assert.equal(processes().filter((p) => p.cmd.includes(tree)).length, 0, 'and what ran under it');
});

test("never the tree it runs in: a parentless ancestor of this process is not an orphan to stop", { timeout: 180_000 }, async () => {
  // under Git Bash the test runner's own shell looked parentless, and a child naming the folder made
  // reapOrphans kill the whole test run, itself included
  const tree = mkdtempSync(join(tmpdir(), 'wololo-orphan-self-'));
  const mine = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)', tree], { stdio: 'ignore' });
  try {
    await wait(500);
    const list = processes();
    const ancestors = [];
    for (let p = list.find((x) => x.pid === process.pid); p; p = list.find((x) => x.pid === p?.ppid)) ancestors.push(p.pid);
    assert.equal(reapOrphans(tree), 0, 'our own child has a live parent: us');
    assert.ok(alive(/** @type {number} */ (mine.pid)));
    assert.ok(ancestors.every((a) => alive(a)), 'and every ancestor of ours still runs');
  } finally {
    mine.kill();
  }
});

test('what agents started survives on disk: after the whole run is killed, the next run stops it', { timeout: 180_000 }, async () => {
  // v-sim-v2: the autopilot was killed while an improver ran vitest in a copy of the repo outside the
  // worktrees; the reaper had seen it, but its memory died with the run
  const file = join(mkdtempSync(join(tmpdir(), 'wololo-spawned-')), 'spawned.json');
  const agent = spawn(process.execPath, ['-e', "const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'});c.unref();console.log(c.pid);setInterval(()=>{},1000)"], { stdio: ['ignore', 'pipe', 'ignore'] });
  const child = await new Promise((resolve) => agent.stdout.once('data', (d) => resolve(Number(String(d).trim()))));
  reaper(agent.pid, file).sample(); // the run is killed before reap() can run
  agent.kill();
  await new Promise((r) => agent.once('close', r));
  assert.ok(alive(child));
  assert.equal(reapRecorded(file), 1, 'the next run finds it on the list');
  await wait(1500);
  assert.ok(!alive(child), 'and stops it');
  assert.equal(reapRecorded(file), 0, 'the list is cleared');
});

test('a process seen once but gone (or its id reused) is left alone', { timeout: 180_000 }, async () => {
  const agent = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
  const watch = reaper(agent.pid);
  watch.sample();
  agent.kill();
  await new Promise((r) => agent.once('close', r));
  assert.equal(watch.reap(), 0, 'nothing it started is running');
});
