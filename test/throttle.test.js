import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { constants, getPriority } from 'node:os';
import { test } from 'node:test';
import { cpuMask, throttle } from '../src/core/throttle.js';

// v-sim-v2: an agent ran a balance sim with --jobs 20 next to vitest and pegged all 24 cores while
// the person was gaming. Everything an autopilot starts inherits its priority and core set.

test('the core mask covers the cap, at least 1 core and never more than the machine has', () => {
  assert.equal(cpuMask(8, 24), 0xff);
  assert.equal(cpuMask(0, 24), 0x1, 'at least one core');
  assert.equal(cpuMask(99, 4), 0xf, 'no more than there are');
  assert.equal(cpuMask(undefined, 24), 0xf, 'default: a sixth of the machine (8 of 24 still starved games)');
  assert.equal(cpuMask(undefined, 4), 0x1, 'at least one on a small machine');
});

test('agents are told the cores they really have: the OS still reports all of them', async () => {
  // v-sim-v2: builders ran balance sims with --jobs 20 on 4 cores and timed out at 45 and 90 minutes
  const { coresRule } = await import('../src/core/throttle.js');
  const [line] = coresRule(4, 24);
  assert.match(line, /4 CPU cores/);
  assert.match(line, /--jobs 4/);
  assert.match(coresRule(undefined, 24)[0], /4 CPU cores/, 'the default cap');
  // v-sim-v2: inside the capped run the OS reports only the 4 capped cores, so a worker computed a
  // sixth of 4 and told builders they had 1. The run passes its cap down instead.
  const prev = process.env.WOLOLO_CPUS;
  process.env.WOLOLO_CPUS = '4';
  try {
    assert.match(coresRule(undefined, 4)[0], /share 4 CPU cores/, 'a worker inside the cap');
  } finally {
    if (prev === undefined) delete process.env.WOLOLO_CPUS;
    else process.env.WOLOLO_CPUS = prev;
  }
});

test('a throttled process runs below normal, and what it starts after inherits that', { timeout: 30_000 }, async () => {
  const p = spawn(process.execPath, ['-e', "setTimeout(()=>{const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});console.log(c.pid)},1500);setInterval(()=>{},1000)"], { stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    throttle(/** @type {number} */ (p.pid), 2);
    assert.ok(getPriority(/** @type {number} */ (p.pid)) >= constants.priority.PRIORITY_BELOW_NORMAL, 'below normal');
    const child = await new Promise((resolve) => p.stdout.once('data', (d) => resolve(Number(String(d).trim()))));
    assert.ok(getPriority(/** @type {number} */ (child)) >= constants.priority.PRIORITY_BELOW_NORMAL, 'its child too');
    if (process.platform === 'win32') {
      const mask = spawnSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${child}).ProcessorAffinity.ToInt64()`], { encoding: 'utf8' }).stdout.trim();
      assert.equal(Number(mask), 0x3, 'and its core set');
    }
    process.kill(/** @type {number} */ (child));
  } finally {
    p.kill();
  }
});
