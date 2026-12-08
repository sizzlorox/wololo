import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { loadConfig } from '../src/core/config.js';
import { adoptMissing, coverage, uncovered } from '../src/features/guard/coverage.js';

// A real workspace got stuck: fe/ (Next.js) and be/ (Go) under a folder that is not a repo. Detection
// ran on that folder only, found nothing, and the gate's coverage passed without checking anything.

const BIN = resolve('bin/wololo.js');
const home = mkdtempSync(join(tmpdir(), 'wololo-cov-home-'));
after(() => rmSync(home, { recursive: true, force: true }));

function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'wololo-cov-ws-'));
  for (const r of ['fe', 'be']) {
    mkdirSync(join(root, r));
    spawnSync('git', ['init', '-q'], { cwd: join(root, r) });
  }
  writeFileSync(join(root, 'fe', 'package.json'), JSON.stringify({ name: 'fe', scripts: { dev: 'next dev', test: 'vitest run', build: 'next build' }, dependencies: { next: '15.0.0' } }));
  writeFileSync(join(root, 'be', 'go.mod'), 'module be\n\ngo 1.22\n');
  writeFileSync(join(root, 'wololo.config.json'), JSON.stringify({ project: 'ws', harnesses: [], ci: { provider: 'none', setup: [] }, verify: { steps: [] } }));
  return root;
}

const config = (/** @type {string} */ root) => JSON.parse(readFileSync(join(root, 'wololo.config.json'), 'utf8'));
const named = (/** @type {{ repo?: string, name: string }[]} */ steps) => steps.map((s) => `${s.repo}: ${s.name}`).sort();

test('workspace: each repo\'s own checks are detected and compared with that repo\'s steps', () => {
  const root = workspace();
  assert.deepEqual(named(uncovered(root, [])), ['be: test', 'be: vet', 'fe: app', 'fe: build', 'fe: test']);
  // a repo's configured steps cover its checks; the other repo's do not
  const repos = { be: { verify: [{ name: 'vet', run: 'go vet ./...' }, { name: 'test', run: 'go test ./...' }] } };
  assert.deepEqual(named(uncovered(root, [], repos)), ['fe: app', 'fe: build', 'fe: test']);
});

test('workspace: adoption writes each repo\'s missing checks under autopilot.repos.<repo>.verify, run inside that repo', () => {
  const root = workspace();
  const added = adoptMissing(root);
  assert.deepEqual(named(added), ['be: test', 'be: vet', 'fe: app', 'fe: build', 'fe: test']);
  const c = config(root);
  assert.deepEqual(c.verify.steps, [], 'nothing is added at the workspace root');
  assert.deepEqual(c.autopilot.repos.fe.verify.map((/** @type {any} */ s) => s.name), ['test', 'build', 'app']);
  assert.equal(c.autopilot.repos.fe.verify[0].run, 'npm run test', 'runs in fe/: no cd, no path');
  assert.match(c.autopilot.repos.fe.verify[2].app.start, /next dev/);
  assert.deepEqual(c.autopilot.repos.be.verify.map((/** @type {any} */ s) => s.run), ['go vet ./...', 'go test ./...']);
  for (const s of c.autopilot.repos.fe.verify) assert.equal(s.repo, undefined, 'the repo is where it is written, not a key of the step');
  assert.deepEqual(adoptMissing(root), [], 'a second run adds nothing');
});

test('workspace: the gate\'s coverage fails while a repo\'s checks are missing and passes once adopted', () => {
  const root = workspace();
  const before = coverage({ root, config: loadConfig(root) });
  assert.equal(before.ok, false);
  assert.match(before.detail.join('\n'), /fe has app .* but the gate does not run it/);
  assert.match(before.detail.join('\n'), /be has vet \(go vet/);
  adoptMissing(root);
  assert.deepEqual(coverage({ root, config: loadConfig(root) }), { name: 'coverage', ok: true, detail: [] });
});

/** @param {string} root @param {string[]} args */
const wololo = (root, args) => {
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, WOLOLO_HOME: home } });
  return { code: r.status, out: r.stdout + r.stderr };
};

test('verify add --repo adds a step to that repo; --app-* adds an app step; both are checked against the schema', () => {
  const root = workspace();
  const app = wololo(root, ['verify', 'add', 'details', '--repo', 'fe', '--app-start', 'npx next dev -p 5199', '--app-url', 'http://localhost:5199/items/1', '--app-expect', '[data-testid=details-row]']);
  assert.equal(app.code, 0, app.out);
  assert.deepEqual(config(root).autopilot.repos.fe.verify, [{ name: 'details', app: { start: 'npx next dev -p 5199', url: 'http://localhost:5199/items/1', expect: '[data-testid=details-row]' } }]);
  assert.equal(wololo(root, ['verify', 'add', 'lint', 'go vet ./...', '--repo', 'be', '--fast']).code, 0);
  assert.deepEqual(config(root).autopilot.repos.be.verify, [{ name: 'lint', run: 'go vet ./...', fast: true }]);
  assert.deepEqual(config(root).verify.steps, [], 'the workspace root is untouched');
  assert.match(wololo(root, ['verify', 'add', 'x', 'true', '--repo', 'nope']).out, /no repo nope.*be, fe/);
  assert.match(wololo(root, ['verify', 'add', 'x', '--repo', 'fe']).out, /a command to run, or --app-/);
  assert.match(wololo(root, ['verify', 'add', 'details', 'true', '--repo', 'fe']).out, /already a step named details/);
  assert.match(wololo(root, ['verify', 'add', 'app', '--app-url', 'http://x/', '--app-expect', 'main']).out, /the gate now also runs app/, 'without --repo: the workspace\'s own steps');
  assert.deepEqual(config(root).verify.steps, [{ name: 'app', app: { url: 'http://x/', expect: 'main' } }]);
});
