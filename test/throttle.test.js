import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { availableParallelism, constants, getPriority } from 'node:os';
import { test } from 'node:test';
import { affinityOf, cpuMask, parseSnapshot, throttle } from '../src/core/throttle.js';

test("one process with a control character in its command line doesn't blind the keeper", () => {
  // what Windows PowerShell 5.1's ConvertTo-Json printed on the person's machine: a raw control character
  const text = `{"freeMB":37166,"table":[{"pid":7,"ppid":1,"created":1,"name":"x.exe","command":"x.exe --title a\u0001b","affinity":0,"low":false,"mb":3}]}\r\n`;
  assert.equal(parseSnapshot(text)?.table[0].pid, 7);
  assert.equal(parseSnapshot('not json'), undefined);
});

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

test('a separate live process tree sharing a cap stays untouched', { skip: process.platform !== 'win32', timeout: 120_000 }, async () => {
  const { enforce } = await import('../src/core/throttle.js');
  const parent = spawn(process.execPath, ['-e', "const child=require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},60000)'],{stdio:'ignore'});console.log(child.pid)"], { stdio: ['ignore', 'pipe', 'ignore'] });
  const child = await new Promise((resolve) => parent.stdout.once('data', d => resolve(Number(String(d).trim()))));
  try {
    spawnSync('powershell', ['-NoProfile', '-Command', `$p = Get-Process -Id ${parent.pid}; $p.ProcessorAffinity = [IntPtr]3; $p.PriorityClass = 'BelowNormal'; (Get-Process -Id ${child}).ProcessorAffinity = [IntPtr]7`]);
    assert.equal(affinityOf(child), 7);
    // An unrelated keeper with no descendants must leave this live family alone.
    enforce(-1, 2, []);
    assert.equal(affinityOf(child), 7);
  } finally {
    process.kill(child);
    parent.kill();
  }
});

test('a process that dropped the cap (Chromium starts its children with a fresh core set) is put back', { skip: process.platform !== 'win32', timeout: 120_000 }, async () => {
  // v-sim-v2: a Playwright chrome-headless-shell child ran on all 24 cores, using 16, under a capped run
  const { enforce } = await import('../src/core/throttle.js');
  const { tmpdir } = await import('node:os');
  const mark = `wololo-enforce-${Date.now()}`;
  const ps = (/** @type {string} */ cmd) => spawnSync('powershell', ['-NoProfile', '-Command', cmd], { encoding: 'utf8' }).stdout.trim();
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)', mark], { stdio: 'ignore' });
  const orphan = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)', `${tmpdir()}/${mark}/x`], { stdio: 'ignore', detached: true });
  try {
    ps(`(Get-Process -Id ${child.pid}).ProcessorAffinity = [IntPtr]16777215; (Get-Process -Id ${orphan.pid}).ProcessorAffinity = [IntPtr]16777215`);
    enforce(process.pid, 2, [`${tmpdir()}/${mark}`]);
    assert.equal(Number(ps(`(Get-Process -Id ${child.pid}).ProcessorAffinity.ToInt64()`)), 0x3, 'under this process: capped again');
    assert.equal(Number(ps(`(Get-Process -Id ${orphan.pid}).ProcessorAffinity.ToInt64()`)), 0x3, 'running from a worktree: capped too');
    assert.match(ps(`(Get-Process -Id ${child.pid}).PriorityClass`), /BelowNormal|Idle/);
    ps(`(Get-Process -Id ${child.pid}).ProcessorAffinity = [IntPtr]1`);
    enforce(process.pid, 2, []);
    assert.equal(Number(ps(`(Get-Process -Id ${child.pid}).ProcessorAffinity.ToInt64()`)), 0x1, 'one held to fewer cores is not widened');
  } finally {
    child.kill();
    orphan.kill();
  }
});

test('a process past the memory ceiling is killed and logged; the run itself never is', { skip: process.platform !== 'win32', timeout: 120_000 }, async () => {
  // v-sim-v2: a leaking browser grew to 5.5 GB (+67 MB/s) in a gate's check, then to 9 GB in a bench an
  // agent ran, until a person noticed. An idle node (~30 MB) against a 1 MB ceiling: no load is made.
  const { enforce } = await import('../src/core/throttle.js');
  const { mkdtempSync, readFileSync, existsSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const log = join(mkdtempSync(join(tmpdir(), 'wololo-keeper-')), 'killed.jsonl');
  // a run (the wrapper) with one child; 23 cores: a mask nothing else on the machine carries
  const run = spawn(process.execPath, ['-e', "const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)']);console.log(c.pid);setInterval(()=>{},1000)"], { stdio: ['ignore', 'pipe', 'ignore'] });
  const kid = Number(await new Promise((ok) => run.stdout?.once('data', (b) => ok(String(b).trim()))));
  const alive = (/** @type {number} */ pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  try {
    enforce(/** @type {number} */ (run.pid), 23, [], { maxMB: 1, log });
    for (let i = 0; i < 30 && alive(kid); i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(alive(kid), false, 'the child past the ceiling is killed');
    assert.equal(alive(/** @type {number} */ (run.pid)), true, 'the run itself is not');
    assert.ok(existsSync(log));
    const line = JSON.parse(readFileSync(log, 'utf8').trim().split('\n')[0].replace(/^﻿/, ''));
    assert.equal(line.pid, kid);
    assert.equal(line.limitMB, 1);
    assert.ok(line.mb > 1 && /setInterval/.test(line.command), JSON.stringify(line));
    const before = readFileSync(log, 'utf8');
    enforce(/** @type {number} */ (run.pid), 23, [], {});
    assert.equal(readFileSync(log, 'utf8'), before, 'no ceiling given: nothing is killed');
  } finally {
    run.kill();
    if (alive(kid)) process.kill(kid);
  }
});

test('a child of anything already carrying the cap is put back, even with the chain to the run broken', { skip: process.platform !== 'win32', timeout: 120_000 }, async () => {
  // v-sim-v2: npm run season-shots via Git Bash (parent chain broken, relative paths) started
  // Playwright; its browser kept the cap, its GPU process did not, and nothing named the worktree
  const { enforce } = await import('../src/core/throttle.js');
  const ps = (/** @type {string} */ cmd) => spawnSync('powershell', ['-NoProfile', '-Command', cmd], { encoding: 'utf8' }).stdout.trim();
  // an orphan (its launcher exits) that starts a child and prints both pids
  const launcher = spawn(process.execPath, ['-e', "const o=require('child_process').spawn(process.execPath,['-e',\"const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});console.log(process.pid+' '+c.pid);setInterval(()=>{},1000)\"],{detached:true,stdio:['ignore','pipe','ignore']});o.stdout.once('data',d=>{process.stdout.write(d);process.exit(0)})"], { stdio: ['ignore', 'pipe', 'ignore'] });
  const [parent, child] = await new Promise((resolve) => launcher.stdout.once('data', (d) => resolve(String(d).trim().split(' ').map(Number))));
  try {
    ps(`$p = Get-Process -Id ${parent}; $p.ProcessorAffinity = [IntPtr]3; $p.PriorityClass = 'BelowNormal'; (Get-Process -Id ${child}).ProcessorAffinity = [IntPtr]16777215`);
    enforce(process.pid, 2, []);
    assert.equal(Number(ps(`(Get-Process -Id ${child}).ProcessorAffinity.ToInt64()`)), 0x3);
  } finally {
    for (const p of [child, parent]) {
      try {
        process.kill(p);
      } catch {
        // gone
      }
    }
  }
});

test('a browser that escaped the cap only gets lower priority: its core set is never changed while it runs', { skip: process.platform !== 'win32', timeout: 120_000 }, async () => {
  // v-sim-v2: re-capping a running Chromium's cores made it leak ~70 MB/s (35 GB, out of memory)
  const { enforce } = await import('../src/core/throttle.js');
  const { copyFileSync, mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const ps = (/** @type {string} */ cmd) => spawnSync('powershell', ['-NoProfile', '-Command', cmd], { encoding: 'utf8' }).stdout.trim();
  const fake = join(mkdtempSync(join(tmpdir(), 'wololo-browser-')), 'chrome-fake.exe'); // named like a browser
  copyFileSync(process.execPath, fake);
  const browser = spawn(fake, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
  try {
    await new Promise((r) => setTimeout(r, 500));
    ps(`$p = Get-Process -Id ${browser.pid}; $p.ProcessorAffinity = [IntPtr]16777215; $p.PriorityClass = 'Normal'`);
    enforce(process.pid, 2, []);
    assert.equal(Number(ps(`(Get-Process -Id ${browser.pid}).ProcessorAffinity.ToInt64()`)), 16777215, 'cores untouched');
    assert.match(ps(`(Get-Process -Id ${browser.pid}).PriorityClass`), /BelowNormal|Idle/, 'priority lowered');
  } finally {
    browser.kill();
  }
});

test('the cap keeper runs on its own (the run blocks on checks) and stops when the run is gone', { skip: process.platform !== 'win32', timeout: 180_000 }, async () => {
  // v-sim-v2: a Playwright GPU process ran on 10 cores for over a minute: the re-cap was a timer in the
  // run's own process, which cannot fire while it waits on a synchronous check
  const { startKeeper } = await import('../src/core/throttle.js');
  const ps = (/** @type {string} */ cmd) => spawnSync('powershell', ['-NoProfile', '-Command', cmd], { encoding: 'utf8' }).stdout.trim();
  const run = spawn(process.execPath, ['-e', "require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});setInterval(()=>{},1000)"], { stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 1500));
  const child = Number(ps(`(Get-CimInstance Win32_Process -Filter "ParentProcessId=${run.pid}").ProcessId`));
  /** @type {number | undefined} */
  let keeper;
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const here = process.cwd();
  const temp = mkdtempSync(join(tmpdir(), 'wololo-keeper-cwd-'));
  try {
    process.chdir(temp); // a run started in a temp folder (bench, tests)
    keeper = startKeeper(/** @type {number} */ (run.pid), 2, [], 1000);
    process.chdir(here);
    rmSync(temp, { recursive: true }); // bench could not clean up: the keeper sat in it (EPERM)
    ps(`(Get-Process -Id ${child}).ProcessorAffinity = [IntPtr]16777215`);
    // the keeper re-caps on its own while this test (standing in for a blocked run) only looks; waits on
    // the condition: listing processes takes seconds on a machine an autopilot keeps busy
    const mask = () => Number(ps(`(Get-Process -Id ${child}).ProcessorAffinity.ToInt64()`));
    for (const end = Date.now() + 60_000; mask() !== 0x3 && Date.now() < end; ) spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},1000)']);
    assert.equal(mask(), 0x3, 'capped again');
    spawnSync('taskkill', ['/PID', String(run.pid), '/T', '/F']);
    assert.ok(keeper, 'the keeper started');
    const k = /** @type {number} */ (keeper);
    const up = () => { try { process.kill(k, 0); return true; } catch { return false; } };
    // the keeper may be mid-listing when the run dies, then lists once more to sweep before it exits
    for (const end = Date.now() + 60_000; up() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 250));
    assert.equal(up(), false, 'the keeper exits once the run is gone');
  } finally {
    process.chdir(here);
    if (keeper) try { process.kill(keeper); } catch { /* gone */ }
    spawnSync('taskkill', ['/PID', String(run.pid), '/T', '/F']);
  }
});

test("stopping a run with taskkill /T still sweeps what its agents left: the keeper is not in the run's tree", { skip: process.platform !== 'win32', timeout: 180_000 }, async () => {
  // v-sim-v2 runs 53 and 54: a verifier's background gate outlived its shell (its parent chain broke),
  // so taskkill /T on the run missed it, and killed the keeper too, so nothing swept it
  const { mkdtempSync, readFileSync, existsSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'wololo-sweep-'));
  const pidFile = join(dir, 'pids');
  const go = join(dir, 'go');
  const throttle = new URL('../src/core/throttle.js', import.meta.url).href;
  const ps = (/** @type {string} */ cmd) => spawnSync('powershell', ['-NoProfile', '-Command', cmd], { encoding: 'utf8' }).stdout.trim();
  // the run: starts its keeper (capped to one core, so what it has seen shows), then an agent shell that
  // starts a long job and exits when told, orphaning it
  const shell = `const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', detached: true });
require('fs').writeFileSync(${JSON.stringify(pidFile)}, process.pid + ' ' + c.pid);
setInterval(() => require('fs').existsSync(${JSON.stringify(go)}) && process.exit(0), 100);`;
  const runScript = `
    import { startKeeper } from ${JSON.stringify(throttle)};
    import { spawn } from 'node:child_process';
    startKeeper(process.pid, 1, [], 1000);
    spawn(process.execPath, ['-e', ${JSON.stringify(shell)}], { stdio: 'ignore' });
    setInterval(() => {}, 1000);
  `;
  const run = spawn(process.execPath, ['--input-type=module', '-e', runScript], { stdio: 'ignore' });
  const until = async (/** @type {() => boolean} */ ok, /** @type {string} */ what) => {
    for (const end = Date.now() + 60_000; !ok() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 250));
    assert.ok(ok(), what);
  };
  await until(() => existsSync(pidFile), 'the agent shell started its job');
  const [shellPid, left] = readFileSync(pidFile, 'utf8').split(' ').map(Number);
  const alive = (/** @type {number} */ p) => { try { process.kill(p, 0); return true; } catch { return false; } };
  await until(() => Number(ps(`(Get-Process -Id ${left}).ProcessorAffinity.ToInt64()`)) === 1, 'the keeper has seen the job (it capped it)');
  writeFileSync(go, '');
  await until(() => !alive(shellPid), 'the agent shell exited, orphaning the job');
  assert.ok(alive(left), 'the orphaned job is running');
  spawnSync('taskkill', ['/PID', String(run.pid), '/T', '/F']);
  for (const end = Date.now() + 60_000; alive(left) && Date.now() < end; ) await new Promise((r) => setTimeout(r, 500));
  const survived = alive(left);
  if (survived) process.kill(left);
  assert.equal(survived, false, 'the keeper swept the orphan after the run was killed');
});

test('a throttled process runs below normal, and what it starts after inherits that', { timeout: 120_000 }, async () => {
  // starts its child when told to, after throttle() returned: on a loaded machine applying the cap took
  // longer than a fixed delay, and the child started before its parent had the cap
  const p = spawn(process.execPath, ['-e', "process.stdin.once('data',()=>{const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});console.log(c.pid)});setInterval(()=>{},1000)"], { stdio: ['pipe', 'pipe', 'ignore'] });
  try {
    throttle(/** @type {number} */ (p.pid), 2);
    assert.ok(getPriority(/** @type {number} */ (p.pid)) >= constants.priority.PRIORITY_BELOW_NORMAL, 'below normal');
    const expectedMask = availableParallelism() === 1 ? 0x1 : 0x3;
    if (process.platform === 'win32') assert.equal(affinityOf(/** @type {number} */ (p.pid)), expectedMask, 'parent respects the available core count');
    p.stdin.write('go\n');
    const child = await new Promise((resolve) => p.stdout.once('data', (d) => resolve(Number(String(d).trim()))));
    assert.ok(getPriority(/** @type {number} */ (child)) >= constants.priority.PRIORITY_BELOW_NORMAL, 'its child too');
    if (process.platform === 'win32') {
      const mask = spawnSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${child}).ProcessorAffinity.ToInt64()`], { encoding: 'utf8' }).stdout.trim();
      assert.equal(Number(mask), expectedMask, 'and its core set');
    }
    process.kill(/** @type {number} */ (child));
  } finally {
    p.kill();
  }
});
