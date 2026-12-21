import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { mergeMainInto } from '../src/features/autopilot/checkout.js';

/** @param {string} cwd @param {string[]} args */
const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8' });

/** A repo whose main and step branch both changed a.txt: merging main into the step conflicts. */
function conflicted() {
  const d = mkdtempSync(join(tmpdir(), 'wololo-mmi-'));
  for (const a of [['init', '-q', '-b', 'main'], ['config', 'user.email', 't@t'], ['config', 'user.name', 't']]) git(d, a);
  writeFileSync(join(d, 'a.txt'), 'base\n');
  git(d, ['add', '-A']);
  git(d, ['commit', '-qm', 'base']);
  git(d, ['checkout', '-qb', 'step']);
  writeFileSync(join(d, 'a.txt'), 'step\n');
  git(d, ['commit', '-qam', 'step']);
  git(d, ['checkout', '-q', 'main']);
  writeFileSync(join(d, 'a.txt'), 'main\n');
  git(d, ['commit', '-qam', 'main']);
  git(d, ['checkout', '-q', 'step']);
  return d;
}

test("a workspace step with no folder for one repo merges main into the repos it has, and names their conflicts", () => {
  // another project: a step that changed one of two repos had no folder for the other; git there gave
  // no output, and reading that repo's conflicts threw "Cannot read properties of undefined (reading 'split')"
  const backend = conflicted();
  const missing = join(tmpdir(), 'wololo-mmi-not-here', 'frontend');
  const conflicts = mergeMainInto([{ repo: 'frontend', dir: missing, main: 'main' }, { repo: 'backend', dir: backend, main: 'main' }], () => {});
  assert.deepEqual(conflicts, ['backend/a.txt']);
});
