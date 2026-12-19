import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { finishTurn } from '../src/features/verify/app/turn.js';

test('a failed browser shutdown still stops the server before releasing the turn', async () => {
  /** @type {string[]} */
  const calls = [];
  await assert.rejects(finishTurn(
    async () => { calls.push('browser'); throw new Error('browser would not stop'); },
    async () => { await Promise.resolve(); calls.push('server'); },
    () => { calls.push('release'); },
  ), /browser would not stop/);
  assert.deepEqual(calls, ['browser', 'server', 'release']);
});

test('a failed server shutdown releases the turn', async () => {
  let released = false;
  await assert.rejects(finishTurn(undefined, async () => { throw new Error('server stuck'); }, () => { released = true; }), /server stuck/);
  assert.ok(released);
});

// v-sim-v2: two workers' app checks each rendered the game in software for their 30s watch at once,
// about 10 cores apiece: 98% CPU on the person's machine. Browser checks take turns, across processes.

const turn = pathToFileURL(join(process.cwd(), 'src/features/verify/app/turn.js')).href;

/** A separate process that takes the turn, holds it `ms`, and prints when it had it. */
const holder = (/** @type {string} */ dir, /** @type {number} */ ms) =>
  new Promise((resolve) => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', `import { browserTurn } from ${JSON.stringify(turn)}; const t0 = Date.now(); const done = await browserTurn(${JSON.stringify(dir)}); const got = Date.now(); await new Promise((r) => setTimeout(r, ${ms})); done(); console.log(JSON.stringify({ got, left: Date.now() }));`], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.on('close', () => resolve(JSON.parse(out)));
  });

test('browser checks take turns across processes: one holds the browser, the next waits for it', { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wololo-turn-'));
  const [a, b] = await Promise.all([holder(dir, 1500), holder(dir, 1500)]);
  const [first, second] = a.got <= b.got ? [a, b] : [b, a];
  assert.ok(second.got >= first.left - 50, `the second got its turn (${second.got}) only after the first let go (${first.left})`);
});

test('a turn whose holder died is taken over, not waited on forever', { timeout: 60_000 }, async () => {
  const { browserTurn } = await import('../src/features/verify/app/turn.js');
  const { writeFileSync } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'wololo-turn-dead-'));
  writeFileSync(join(dir, 'browser.turn'), '999999'); // a pid that is not running
  const t0 = Date.now();
  const done = await browserTurn(dir);
  assert.ok(Date.now() - t0 < 5000, 'taken at once');
  done();
});
