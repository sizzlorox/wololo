import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/core/config.js';

test("a parallel worker takes main's settings but its own worktree's verify steps", () => {
  // v-sim-v2 step 97 moved verify_min.mts into scripts/ and pointed its worktree's config at the new
  // path, but the worker ran main's verify commands against files that were gone and could never pass.
  // Main's config still decides the agent and autopilot settings (uncommitted changes there reach workers).
  const main = mkdtempSync(join(tmpdir(), 'wololo-cfg-main-'));
  const tree = mkdtempSync(join(tmpdir(), 'wololo-cfg-tree-'));
  const cfg = (/** @type {string} */ run, /** @type {string} */ agent) => JSON.stringify({ project: 'p', harnesses: [], ci: { provider: 'none', setup: [] }, verify: { steps: [{ name: 'min', run }] }, autopilot: { agent } });
  writeFileSync(join(main, 'wololo.config.json'), cfg('npx tsx verify_min.mts', 'claude'));
  const worker = JSON.parse(cfg('npx tsx scripts/verify-min.mts', 'codex'));
  worker.ci = { provider: 'github', setup: ['run: uv sync --locked'] };
  writeFileSync(join(tree, 'wololo.config.json'), JSON.stringify(worker));
  const prev = process.env.WOLOLO_CONFIG;
  process.env.WOLOLO_CONFIG = join(main, 'wololo.config.json');
  try {
    const c = loadConfig(tree);
    assert.deepEqual(c.ci, worker.ci);
    assert.equal(c.verify.steps[0].run, 'npx tsx scripts/verify-min.mts', "the worktree's verify steps");
    assert.equal(/** @type {any} */ (c.autopilot).agent, 'claude', "main's autopilot settings");
  } finally {
    if (prev === undefined) delete process.env.WOLOLO_CONFIG;
    else process.env.WOLOLO_CONFIG = prev;
    rmSync(main, { recursive: true, force: true });
    rmSync(tree, { recursive: true, force: true });
  }
});
