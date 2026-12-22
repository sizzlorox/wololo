import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { loadConfig } from '../src/core/config.js';
import { runGate } from '../src/features/gate/command.js';
import { recordSelf, selfEditPaths, selfEditProblem } from '../src/features/guard/self.js';

// A real run: to get past a misfiring check, an autopilot fixer edited src/features/guard/coverage.js in
// the global npm install of wololo, then committed an empty commit saying so. The gate passed with the
// edited wololo and the step merged. The ratchet locks the project's checks, not wololo's own code.

const BIN = resolve('bin/wololo.js');
const home = mkdtempSync(join(tmpdir(), 'wololo-self-home-'));
after(() => rmSync(home, { recursive: true, force: true }));

function install() {
  const dir = mkdtempSync(join(tmpdir(), 'wololo-install-'));
  mkdirSync(join(dir, 'src', 'features', 'guard'), { recursive: true });
  writeFileSync(join(dir, 'src', 'cli.js'), 'export {};\n');
  writeFileSync(join(dir, 'src', 'features', 'guard', 'coverage.js'), 'export const VISUAL = /ui/;\n');
  return dir;
}

function project() {
  const root = mkdtempSync(join(tmpdir(), 'wololo-self-'));
  spawnSync('git', ['init', '-q'], { cwd: root });
  writeFileSync(join(root, 'wololo.config.json'), JSON.stringify({ project: 's', harnesses: [], ci: { provider: 'none', setup: [] }, verify: { steps: [{ name: 'ok', run: 'node -e "0"' }] } }));
  return root;
}

test('wololo changed during the run: the gate fails naming the files; unchanged, it passes', async () => {
  const dir = install();
  const root = project();
  recordSelf(root, dir);
  const part = async () => (await runGate(/** @type {any} */ ({ root, config: loadConfig(root) }))).parts.find((p) => p.name === 'wololo');
  assert.deepEqual(await part(), { name: 'wololo', ok: true, detail: [] }, 'nothing changed');
  writeFileSync(join(dir, 'src', 'features', 'guard', 'coverage.js'), 'export const VISUAL = /never matches/;\n');
  writeFileSync(join(dir, 'src', 'extra.js'), 'export {};\n');
  const red = await part();
  assert.equal(red?.ok, false);
  assert.equal(red?.detail.join('\n'), 'wololo itself changed during this run: src/extra.js, src/features/guard/coverage.js; reinstall it or have a human restart the run');
});

test('a record left by a run that has ended does not hold later gates hostage (an upgrade after the run is fine)', async () => {
  const dir = install();
  const root = project();
  const gone = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout;
  recordSelf(root, dir, Number(gone));
  writeFileSync(join(dir, 'src', 'cli.js'), 'export const upgraded = 1;\n');
  assert.equal((await runGate(/** @type {any} */ ({ root, config: loadConfig(root) }))).parts.find((p) => p.name === 'wololo'), undefined);
});

test('a record whose install is gone does not count, even when its process id is alive again', async () => {
  // a run 14 days earlier from a since-removed worktree; Windows had handed its pid to another process,
  // and every wololo file read as "changed" (an empty folder against the recorded hashes)
  const dir = install();
  const root = project();
  recordSelf(root, dir, process.pid);
  rmSync(dir, { recursive: true, force: true });
  assert.equal((await runGate(/** @type {any} */ ({ root, config: loadConfig(root) }))).parts.find((p) => p.name === 'wololo'), undefined);
});

test('autopilot on wololo itself records nothing: its agents are meant to change its src/', async () => {
  const root = project();
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src', 'cli.js'), 'export {};\n');
  recordSelf(root, root);
  writeFileSync(join(root, 'src', 'cli.js'), 'export const feature = 1;\n');
  assert.equal((await runGate(/** @type {any} */ ({ root, config: loadConfig(root) }))).parts.find((p) => p.name === 'wololo'), undefined);
});

test('agents may not edit the installed wololo: edits and shell writes there are refused; reading is fine', () => {
  const dir = install();
  const root = project();
  const file = join(dir, 'src', 'features', 'guard', 'coverage.js');
  assert.deepEqual(selfEditPaths([file, join(root, 'app.js')], dir, root), [file]);
  assert.deepEqual(selfEditPaths([file], dir, dir), [], 'working on wololo itself: its source is the project');
  const posix = dir.replace(/\\/g, '/');
  const bash = posix.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);
  assert.match(selfEditProblem(`cp fix.js ${posix}/src/features/guard/coverage.js`, dir, root) ?? '', /Do not edit wololo itself/);
  assert.match(selfEditProblem(`cp fix.js "${dir}\\src\\features\\guard\\coverage.js"`, dir, root) ?? '', /Do not edit wololo itself/, 'Windows path');
  if (bash !== posix) assert.match(selfEditProblem(`echo x > ${bash}/src/cli.js`, dir, root) ?? '', /Do not edit wololo itself/, 'Git Bash path');
  assert.equal(selfEditProblem(`cat ${posix}/src/features/guard/coverage.js`, dir, root), undefined, 'reading is fine');
  assert.equal(selfEditProblem(`cp a.js ${posix}/src/cli.js`, dir, dir), undefined, 'working on wololo itself');
});

/** @param {string} root @param {string} event @param {any} payload */
const hook = (root, event, payload) => spawnSync(process.execPath, [BIN, 'hook', 'claude', event], { cwd: root, encoding: 'utf8', input: JSON.stringify(payload), env: { ...process.env, WOLOLO_HOME: home } });

test('the post-edit and pre-shell hooks stop an agent editing the wololo it runs under', () => {
  const root = project();
  const own = join(resolve('.'), 'src', 'features', 'guard', 'coverage.js'); // this checkout is the wololo the hook runs
  const edit = hook(root, 'post-edit', { tool_input: { file_path: own } });
  assert.equal(edit.status, 2, edit.stdout + edit.stderr);
  assert.match(edit.stderr, /Do not edit wololo itself/);
  const shell = hook(root, 'pre-shell', { tool_input: { command: `cp fix.js ${own.replace(/\\/g, '/')}` } });
  assert.equal(shell.status, 2, shell.stdout + shell.stderr);
  assert.match(shell.stderr, /Do not edit wololo itself/);
  assert.equal(hook(root, 'pre-shell', { tool_input: { command: 'cp a.txt b.txt' } }).status, 0, 'other commands still run');
});
