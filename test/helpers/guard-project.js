import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../../src/core/config.js';

const BIN = join(process.cwd(), 'bin', 'wololo.js');

/** A small node project with a test runner, a verify script and a test, under git. */
export function project() {
  const root = mkdtempSync(join(tmpdir(), 'wololo-guard-'));
  const w = (/** @type {string} */ f, /** @type {string} */ s) => {
    mkdirSync(join(root, f, '..'), { recursive: true });
    writeFileSync(join(root, f), s);
  };
  w('package.json', JSON.stringify({ name: 'p', type: 'module', scripts: { test: 'node --test', check: 'npm run test' } }));
  w('verify.mjs', "if (1 + 1 !== 2) process.exit(1);\n");
  w('vitest.config.ts', 'export default {};\n');
  w('tests/a.test.js', "import assert from 'node:assert';\nimport { test } from 'node:test';\ntest('a', () => { assert.equal([1].length, 1); assert.ok([].length === 0); });\n");
  w('wololo.config.json', JSON.stringify({ project: 'p', harnesses: [], ci: { provider: 'none', setup: [] }, verify: { steps: [{ name: 'test', run: 'npm run check' }, { name: 'min', run: 'node verify.mjs' }] } }));
  w('.gitignore', '.wololo/state/\n');
  const g = (/** @type {string[]} */ a) => spawnSync('git', a, { cwd: root, encoding: 'utf8' });
  g(['init', '-q']);
  spawnSync(process.execPath, [BIN, 'sync'], { cwd: root });
  g(['config', 'user.email', 't@t']);
  g(['config', 'user.name', 't']);
  g(['add', '-A']);
  g(['commit', '-qm', 'init']);
  return { root, w, ctx: () => /** @type {any} */ ({ root, config: loadConfig(root) }) };
}
