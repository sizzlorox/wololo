import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { judgeProbe } from '../src/features/probes/lifecycle.js';
import { selfTest } from '../src/features/probes/selftest.js';
import { builderPrompt, verifierPrompt } from '../src/features/autopilot/prompts.js';
import { findBrowser } from '../src/features/verify/app/web.js';
import { probeLines } from '../src/features/autopilot/loop.js';
import { learnProbe, opensPages, probeWriterPrompt } from '../src/features/probes/learn.js';

const probe = /** @type {any} */ ({ id: 'p', title: 'p', kind: 'probe', status: 'trial' });
const run = (/** @type {string} */ project, /** @type {string} */ tree, /** @type {boolean} */ ok) => ({ project, tree, ok, at: '' });

test('a probe is kept once it caught a bug that was then fixed, and retired when stale, flaky or never firing', () => {
  assert.equal(judgeProbe(probe, [run('a', 't1', true)]), undefined, 'nothing to judge yet');
  assert.deepEqual(judgeProbe(probe, [run('a', 't1', false), run('a', 't2', true)])?.status, 'kept', 'failed, then passed on the fix');
  assert.equal(judgeProbe(probe, [run('a', 't1', false), run('b', 't2', true)]), undefined, 'a pass in another project fixes nothing');
  assert.match(judgeProbe(probe, [run('a', 't1', false), run('a', 't1', true)])?.reason ?? '', /^flaky/, 'pass and fail on the same code');
  assert.match(judgeProbe({ ...probe, status: 'kept' }, [], { ok: false, why: 'it passes the page that has the bug' })?.reason ?? '', /^stale/, 'even a kept one goes when stale');
  const quiet = Array.from({ length: 40 }, (_, i) => run(`p${i % 5}`, `t${i}`, true));
  assert.match(judgeProbe(probe, quiet)?.reason ?? '', /never failed in 40 runs across 5 projects/);
  assert.equal(judgeProbe(probe, quiet.slice(0, 39)), undefined, 'not before enough evidence');
});

test('the builder builds toward the probes and the verifier logs what it fixed for the probe writer', () => {
  const b = builderPrompt('wololo', 'Add a todo app', { probes: ['Treats invisible-only text as blank: strip zero-width characters'] });
  assert.match(b, /learned probes on every page it opens[^\n]*acceptance case in your grill brief:\n- Treats invisible-only text as blank/);
  assert.doesNotMatch(builderPrompt('wololo', 'x', { probes: [] }), /learned probes/, 'none: nothing said');
  assert.match(verifierPrompt('wololo', 'edge cases', 'abc'), /`wololo probes defect "<what a user saw>" --reproduce "<the steps>" --generic yes\|no --rare yes\|no`/);
});

test('the probe writer tests its draft with the self-test wololo adopts it by, and knows the time limit', () => {
  // run 51: the writer tested with a harness of its own, its probe took ~80 s, and wololo refused it at 30 s
  const p = probeWriterPrompt({ title: 'Panel runs off a phone-width screen', reproduce: '' }, 'D:/draft', [], 'npx wololo');
  assert.match(p, /`npx wololo probes try D:\/draft`/);
  assert.match(p, /30 s/);
});

test('a builder hears about the probes only when the gate will open a page they run on', () => {
  process.env.WOLOLO_HOME = mkdtempSync(join(tmpdir(), 'wololo-probe-home-'));
  const ctx = (/** @type {any[]} */ steps) => /** @type {any} */ ({ root: mkdtempSync(join(tmpdir(), 'wololo-pl-')), config: { verify: { steps }, autopilot: {} } });
  const page = { name: 'page', app: { start: 'npm start', url: 'http://127.0.0.1:4173/', expect: '#new-todo' } };
  assert.ok(probeLines(ctx([page]), 'anything').some((l) => /Treats invisible-only text as blank/.test(l)), 'a page check: told');
  assert.deepEqual(probeLines(ctx([{ ...page, app: { ...page.app, expect: 'canvas' } }]), 'a game'), [], 'a canvas: they do not run there');
  assert.deepEqual(probeLines(ctx([{ ...page, app: { ...page.app, probes: false } }]), 'x'), [], 'probes: false');
  assert.ok(probeLines(ctx([]), 'A small todo web app that works as a static page').length > 0, 'a new web project, before its builder adds the page check');
  assert.deepEqual(probeLines(ctx([]), 'A CLI that renames files'), [], 'a new CLI: not told');
});

const SEEDS = fileURLToPath(new URL('../templates/probes/', import.meta.url));

test('every seed probe tells its bug from its fix, and a probe that cannot is refused', { skip: !findBrowser() && 'no browser here' }, async () => {
  for (const id of ['text-size-doubled', 'invisible-only-input', 'rtl-user-text', 'enter-before-scripts']) {
    const r = await selfTest(join(SEEDS, id));
    assert.equal(r.ok, true, `${id}: ${r.why}`);
  }
  // the same probe with its fixtures swapped: passes the bug, so it is not trusted
  const dir = mkdtempSync(join(tmpdir(), 'wololo-probe-'));
  cpSync(join(SEEDS, 'invisible-only-input'), dir, { recursive: true });
  cpSync(join(SEEDS, 'invisible-only-input', 'good.html'), join(dir, 'bad.html'));
  const r = await selfTest(dir);
  assert.equal(r.ok, false);
  assert.match(r.why, /passes the page that has the bug/);
  writeFileSync(join(dir, 'probe.mjs'), 'export default async () => ({ skip: "nothing here" });\n');
  assert.match((await selfTest(dir)).why, /skipped its own fixtures/, 'a probe that skips its own fixtures is not trusted either');
});

test('a project whose gate opens no page writes no probe: one would never run where its defect came from', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wololo-noprobe-'));
  const { appendFileSync, mkdirSync } = await import('node:fs');
  const { defectsFile } = await import('../src/features/probes/command.js');
  mkdirSync(join(defectsFile(root), '..'), { recursive: true });
  appendFileSync(defectsFile(root), `${JSON.stringify({ title: 'CLI crashed on a proxy reply', reproduce: '', generic: true, rare: false, at: '' })}\n`);
  const steps = [{ name: 'screen', app: { start: 'python3 check.py', expect: 'OK' } }, { name: 'web', app: { start: 'x', url: 'http://localhost:1/', expect: 'canvas' } }];
  const ctx = /** @type {any} */ ({ root, config: { bin: 'wololo', verify: { steps }, autopilot: {} } });
  const logs = /** @type {string[]} */ ([]);
  await learnProbe(ctx, 'claude', (m) => logs.push(m));
  assert.deepEqual(logs, [], 'no probe writer for a CLI or a canvas');
  assert.equal(opensPages({ ...ctx, config: { ...ctx.config, verify: { steps: [{ name: 'p', app: { start: 'x', url: 'http://localhost:1/' } }] } } }), true);
});
