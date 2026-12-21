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

test('a verify script marked browser waits for the browser turn; one not marked does not', { timeout: 60_000 }, async () => {
  // v-sim-v2: check-panels (Playwright) drew beside a worker's app check, two browsers on ~13 cores
  const { readFileSync, writeFileSync } = await import('node:fs');
  const { browserTurn } = await import('../src/features/verify/app/turn.js');
  const { loadConfig } = await import('../src/core/config.js');
  const { runVerify } = await import('../src/features/verify/command.js');
  const { statePath } = await import('../src/core/state.js');
  const root = mkdtempSync(join(tmpdir(), 'wololo-turn-verify-'));
  const stamp = (/** @type {string} */ f) => `node -e "require('fs').writeFileSync('${f}', String(Date.now()))"`;
  writeFileSync(join(root, 'wololo.config.json'), JSON.stringify({ project: 't', harnesses: [], ci: { provider: 'none', setup: [] }, verify: { steps: [{ name: 'plain', run: stamp('plain.txt') }, { name: 'panels', run: stamp('panels.txt'), browser: true }] } }));
  const release = await browserTurn(statePath(root)); // an app check elsewhere in the run holds the browser
  const freed = new Promise((r) => setTimeout(() => r(Date.now()), 1500)).then((t) => (release(), /** @type {number} */ (t)));
  const result = await runVerify(/** @type {any} */ ({ root, config: loadConfig(root) }), { record: false, steps: ['plain', 'panels'] });
  const at = await freed;
  assert.equal(result.ok, true, JSON.stringify(result.results));
  assert.ok(Number(readFileSync(join(root, 'plain.txt'), 'utf8')) < at, 'an ordinary script runs at once');
  assert.ok(Number(readFileSync(join(root, 'panels.txt'), 'utf8')) >= at, 'the browser script ran only after the turn was let go');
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
