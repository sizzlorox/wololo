import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const EXEC = new URL('../src/core/exec.js', import.meta.url).href;
const alive = (/** @type {number} */ pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

// Windows ends a process outright on SIGTERM: no handler runs there, and the next run reaps what is left
test('a run told to stop (SIGTERM) stops the agents it started instead of leaving them orphaned', { skip: process.platform === 'win32' && 'SIGTERM cannot be caught on Windows', timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wololo-term-'));
  const pidFile = join(dir, 'agent.pid');
  const script = `
    import { run } from ${JSON.stringify(EXEC)};
    run([process.execPath, '-e', 'require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000)'], { cwd: ${JSON.stringify(dir)}, reap: true });
  `;
  const parent = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: 'ignore' });
  for (let i = 0; i < 100 && !existsSync(pidFile); i++) await sleep(100);
  const agent = Number(readFileSync(pidFile, 'utf8'));
  assert.ok(alive(agent), 'the agent started');
  parent.kill('SIGTERM');
  await new Promise((r) => parent.on('close', r));
  for (let i = 0; i < 50 && alive(agent); i++) await sleep(100);
  const left = alive(agent);
  if (left) process.kill(agent, 'SIGKILL');
  assert.equal(left, false, 'the agent died with its run');
});
