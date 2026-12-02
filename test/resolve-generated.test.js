import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/core/config.js';
import { resolveGenerated } from '../src/features/autopilot/resolve.js';

const BIN = join(process.cwd(), 'bin', 'wololo.js');

/** A wololo repo with a branch and main that both changed the generated manifest. */
function conflicted() {
  const root = mkdtempSync(join(tmpdir(), 'wololo-resolve-'));
  const g = (/** @type {string[]} */ a) => spawnSync('git', a, { cwd: root, encoding: 'utf8' });
  g(['init', '-q', '-b', 'main']);
  g(['config', 'user.email', 't@t']);
  g(['config', 'user.name', 't']);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'p', scripts: { test: 'node -e 0' } }));
  spawnSync(process.execPath, [BIN, 'init', '--harness', 'claude', '--ci', 'none'], { cwd: root });
  g(['add', '-A']);
  g(['commit', '-qm', 'init']);
  const manifest = join(root, '.wololo', 'generated.json');
  const edit = (/** @type {string} */ k) => {
    const m = JSON.parse(readFileSync(manifest, 'utf8'));
    m.files[k] = 'x';
    writeFileSync(manifest, JSON.stringify(m, null, 2));
  };
  g(['checkout', '-qb', 'step']);
  edit('from-step.md');
  writeFileSync(join(root, 'alpha.js'), 'export const a = 1;\n');
  g(['commit', '-qam', 'step']);
  g(['add', '-A']);
  g(['commit', '-qm', 'alpha']);
  g(['checkout', '-q', 'main']);
  edit('from-main.md');
  g(['commit', '-qam', 'main']);
  return { root, g, ctx: /** @type {any} */ ({ root, config: loadConfig(root) }) };
}

test("a merge whose only conflicts are wololo's generated files is finished without an agent", () => {
  // v-sim-v2: a merger agent was woken to reconcile .wololo/generated.json, which wololo sync rewrites anyway
  const { root, g, ctx } = conflicted();
  const m = g(['merge', '--no-ff', '--no-edit', 'step']);
  assert.notEqual(m.status, 0, 'the manifest conflicts');
  const conflicts = g(['diff', '--name-only', '--diff-filter=U']).stdout.split('\n').filter(Boolean);
  assert.deepEqual(conflicts, ['.wololo/generated.json']);
  assert.equal(resolveGenerated(ctx, root, conflicts), true);
  assert.notEqual(g(['rev-parse', '-q', '--verify', 'MERGE_HEAD']).status, 0, 'the merge is finished');
  assert.equal(g(['status', '--porcelain']).stdout.trim(), '', 'nothing left over');
  assert.doesNotMatch(readFileSync(join(root, '.wololo', 'generated.json'), 'utf8'), /<<<<<<<|>>>>>>>/);
  assert.ok(readFileSync(join(root, 'alpha.js'), 'utf8'), "the step's work is merged");
  assert.equal(spawnSync(process.execPath, [BIN, 'sync', '--check'], { cwd: root }).status, 0, 'and the generated files are in sync');
});

test('a conflict in a real source file is left for the merger', () => {
  const { root, g, ctx } = conflicted();
  g(['merge', '--no-ff', '--no-edit', 'step']);
  assert.equal(resolveGenerated(ctx, root, ['.wololo/generated.json', 'src/sim.ts']), false);
  assert.equal(g(['rev-parse', '-q', '--verify', 'MERGE_HEAD']).status, 0, 'untouched: still merging');
});
