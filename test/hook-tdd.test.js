import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const BIN = resolve('bin/wololo.js');

/** A committed project with one source file and one test, wololo set up without fast verify steps. */
function project() {
  const root = mkdtempSync(join(tmpdir(), 'wololo-tdd-'));
  const g = (/** @type {string[]} */ a) => spawnSync('git', a, { cwd: root, encoding: 'utf8' });
  g(['init', '-q']);
  g(['config', 'user.email', 't@t']);
  g(['config', 'user.name', 't']);
  mkdirSync(join(root, 'src'));
  mkdirSync(join(root, 'test'));
  writeFileSync(join(root, 'src', 'add.js'), 'export const add = (a, b) => a + b;\n');
  writeFileSync(join(root, 'test', 'add.test.js'), "import assert from 'node:assert';\nimport { add } from '../src/add.js';\nassert.equal(add(1, 2), 3);\n");
  writeFileSync(join(root, 'wololo.config.json'), JSON.stringify({ project: 't', harnesses: [], ci: { provider: 'none', setup: [] }, verify: { steps: [] } }));
  writeFileSync(join(root, '.gitignore'), '.wololo/state/\n');
  g(['add', '-A']);
  g(['commit', '-qm', 'init']);
  /** @returns {{ block: boolean, reason: string }} */
  const stop = () => {
    const r = spawnSync(process.execPath, [BIN, 'hook', 'claude', 'stop'], { cwd: root, input: '{}', encoding: 'utf8' });
    const out = r.stdout.trim() ? JSON.parse(r.stdout) : {};
    return { block: out.decision === 'block', reason: out.reason ?? '' };
  };
  return { root, stop };
}

test('stopping with changed code and no changed test asks about TDD, once per change', () => {
  const p = project();
  assert.equal(p.stop().block, false, 'nothing changed: nothing to ask');
  writeFileSync(join(p.root, 'src', 'add.js'), 'export const add = (a, b) => a + b + 0;\n');
  const first = p.stop();
  assert.equal(first.block, true);
  assert.match(first.reason, /You changed code \(src\/add\.js\) and no test/);
  assert.match(first.reason, /pure refactor/, 'a refactor is a legitimate answer, not a dead end');
  assert.equal(p.stop().block, false, 'asked once for this change: the agent answers and finishes');
  writeFileSync(join(p.root, 'src', 'sub.js'), 'export const sub = (a, b) => a - b;\n');
  assert.equal(p.stop().block, true, 'a new change is asked about again');
});

test('code changed together with its test: nothing to ask', () => {
  const p = project();
  writeFileSync(join(p.root, 'src', 'add.js'), 'export const add = (a, b) => b + a;\n');
  writeFileSync(join(p.root, 'test', 'add.test.js'), "import assert from 'node:assert';\nimport { add } from '../src/add.js';\nassert.equal(add(2, 3), 5);\n");
  assert.equal(p.stop().block, false);
  writeFileSync(join(p.root, 'README.md'), '# docs\n');
  assert.equal(p.stop().block, false, 'docs are not code');
});
