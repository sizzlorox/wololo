import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const BIN = resolve('bin/wololo.js');

/** A committed project whose one fast verify step fails. */
function project() {
  const root = mkdtempSync(join(tmpdir(), 'wololo-stop-'));
  const g = (/** @type {string[]} */ a) => spawnSync('git', a, { cwd: root, encoding: 'utf8' });
  g(['init', '-q']);
  g(['config', 'user.email', 't@t']);
  g(['config', 'user.name', 't']);
  writeFileSync(join(root, 'wololo.config.json'), JSON.stringify({ project: 't', harnesses: [], ci: { provider: 'none', setup: [] }, verify: { steps: [{ name: 'red', run: 'node -e "process.exit(1)"', fast: true }] } }));
  writeFileSync(join(root, '.gitignore'), '.wololo/state/\n');
  g(['add', '-A']);
  g(['commit', '-qm', 'init']);
  /** @param {Record<string, string>} [extra] */
  const stop = (extra = {}) => {
    const { WOLOLO_AGENT, WOLOLO_WORKER, WOLOLO_STATE, ...env } = process.env;
    const r = spawnSync(process.execPath, [BIN, 'hook', 'claude', 'stop'], { cwd: root, input: '{}', encoding: 'utf8', env: { ...env, ...extra } });
    const out = r.stdout.trim() ? JSON.parse(r.stdout) : {};
    return out.decision === 'block';
  };
  /** @param {object} status */
  const autopilot = (status) => {
    mkdirSync(join(root, '.wololo', 'state'), { recursive: true });
    writeFileSync(join(root, '.wololo', 'state', 'autopilot.json'), JSON.stringify(status));
  };
  return { stop, autopilot };
}

test('while autopilot runs in the tree, only its own agents are held to its red checks', () => {
  const p = project();
  assert.equal(p.stop(), true, 'no autopilot: a red check blocks the session');
  p.autopilot({ pid: process.pid, started: new Date().toISOString(), state: 'running' });
  assert.equal(p.stop(), false, "another session is not told to fix autopilot's work in progress");
  assert.equal(p.stop({ WOLOLO_AGENT: '1' }), true, "autopilot's own agents still are");
  p.autopilot({ pid: 2 ** 22 + 12345, started: new Date().toISOString(), state: 'running' });
  assert.equal(p.stop(), true, 'a run whose process is gone left a stale status: the check holds again');
  p.autopilot({ pid: process.pid, started: new Date().toISOString(), state: 'stopped' });
  assert.equal(p.stop(), true, 'a stopped run owns nothing');
});
