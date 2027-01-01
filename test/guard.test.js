import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/core/config.js';
import { assertions, compare, contractOf, scriptsRun } from '../src/features/guard/contract.js';
import { ratchet, raise, readLock, writeLock } from '../src/features/guard/lock.js';
import { project } from './helpers/guard-project.js';

const BIN = join(process.cwd(), 'bin', 'wololo.js');

const empty = { steps: {}, files: {}, scripts: {}, tests: {}, minScore: 0.8 };

test('compare: growing verification is fine; removing, rewriting or thinning it is a weakening', () => {
  const locked = { ...empty, steps: { test: 'npm test', min: 'node v.mjs' }, files: { 'v.mjs': 'aa' }, scripts: { 'package.json#test': 'vitest run' }, tests: { 'a.test.js': 3 } };
  assert.deepEqual(compare(locked, locked), { weakened: [], added: [] });
  const grown = { ...locked, steps: { ...locked.steps, web: '{}' }, tests: { 'a.test.js': 5, 'b.test.js': 1 } };
  assert.deepEqual(compare(locked, grown).weakened, []);
  assert.deepEqual(compare(locked, grown).added, ['verify step "web"', 'b.test.js']);

  const weakened = (/** @type {any} */ now) => compare(locked, { ...locked, ...now }).weakened.join('\n');
  assert.match(weakened({ steps: { test: 'npm test' } }), /"min" was removed/);
  assert.match(weakened({ steps: { ...locked.steps, test: 'true' } }), /"test" was changed: npm test → true/);
  assert.match(weakened({ files: { 'v.mjs': 'bb' } }), /v\.mjs, part of the gate, was edited/);
  assert.match(weakened({ files: {} }), /v\.mjs, part of the gate, was deleted/);
  assert.match(weakened({ scripts: { 'package.json#test': 'echo ok' } }), /package\.json#test the gate runs was changed: vitest run → echo ok/);
  assert.match(weakened({ tests: {} }), /a\.test\.js was deleted/);
  assert.match(weakened({ tests: { 'a.test.js': 2 } }), /lost assertions: 3 → 2/);
  assert.match(weakened({ minScore: 0.5 }), /minScore was lowered/);
});

test('compare: an app step made stricter or given more time is not a weakening; one made looser is', () => {
  // v-sim-v2: its app step had no expect (any page passed, an error page too); adding one needed a
  // human's approval because any change to the step counted as a weakening
  const app = (/** @type {any} */ a) => JSON.stringify(a);
  const base = { start: 'npx vite --port 5199', url: 'http://localhost:5199/' };
  const locked = { ...empty, steps: { app: app(base) } };
  const weaker = (/** @type {any} */ a) => compare(locked, { ...locked, steps: { app: app(a) } }).weakened;
  assert.deepEqual(weaker({ ...base, expect: 'canvas' }), [], 'an expect added');
  assert.deepEqual(weaker({ ...base, waitMs: 9000, settleMs: 90000, watchMs: 60000, frames: 12, readyMs: 120000 }), [], 'more time to look');
  assert.equal(weaker({ ...base, url: 'http://localhost:5199/about' }).length, 1, 'another page');
  assert.equal(weaker({ ...base, start: 'echo up' }).length, 1, 'another server');
  assert.equal(weaker({ ...base, allow: ['TypeError'] }).length, 1, 'errors ignored');
  assert.equal(weaker({ ...base, allowErrorRedirect: true }).length, 1, 'an error page allowed');
  const withExpect = { ...empty, steps: { app: app({ ...base, expect: 'canvas' }) } };
  assert.equal(compare(withExpect, { ...withExpect, steps: { app: app(base) } }).weakened.length, 1, 'an expect removed');
  assert.equal(compare(withExpect, { ...withExpect, steps: { app: app({ ...base, expect: 'body' }) } }).weakened.length, 1, 'an expect changed');
});

test('assertions and scripts are counted the way runners spell them', () => {
  assert.equal(assertions("expect(a).toBe(1); assert.equal(b, 2); assert.ok(c);\n  assert x == 1\nassert_eq!(a, b);"), 5);
  assert.equal(assertions('const expected = 1; // assertion-free'), 0);
  // v-sim-v2 moved decade-long checks into describe.runIf(env): they stopped running, and the count did not drop
  const runs = "it('a', () => { expect(a).toBe(1); });\n";
  assert.equal(assertions(`${runs}describe.runIf(process.env.MODE === 'x')('slow', () => {\n  it('b', () => { expect(b).toBe(2); expect(c).toBe(3); });\n});\n`), 1);
  assert.equal(assertions(`${runs}it.skip('b', () => { expect(b).toBe(2); });\nxit('c', () => { expect(c).toBe(3); });\ntest.skipIf(ci)('d', () => { assert.ok(d); });\n`), 1);
  assert.equal(assertions(`${runs}describe.skip('e', () => { it('f', () => { expect(f).toBe(1); }); });\nit('g', () => { expect(g).toBe(1); });\n`), 2, 'only the skipped block drops out');
  assert.deepEqual(scriptsRun('npm run check && npm t', { check: 'pnpm lint && npm run unit', lint: 'eslint .', unit: 'vitest', test: 'node --test' }), { check: 'pnpm lint && npm run unit', lint: 'eslint .', unit: 'vitest', test: 'node --test' });
});

test('the contract of a real project: its steps, the scripts and files they run, runner configs and tests', () => {
  const p = project();
  const c = contractOf(p.ctx());
  assert.deepEqual(c.steps, { test: 'npm run check', min: 'node verify.mjs' });
  assert.deepEqual(Object.keys(c.scripts).sort(), ['package.json#check', 'package.json#test']);
  assert.deepEqual(Object.keys(c.files).sort(), ['verify.mjs', 'vitest.config.ts']);
  assert.deepEqual(c.tests, { 'tests/a.test.js': 2 });
  rmSync(p.root, { recursive: true, force: true });
});

test('a file a step leaves out (--exclude, --ignore) is not part of the gate: editing it is not a weakening', () => {
  // v-sim-v2: test-fast excluded slow suites by path, so each became a "gate script" and a fixture edit blocked the merge
  const p = project();
  for (const f of ['slow', 'b', 'c']) p.w(`tests/${f}.test.ts`, "import { expect, it } from 'vitest';\nit('x', () => expect([1].length).toBe(1));\n");
  p.w('wololo.config.json', JSON.stringify({ project: 'p', harnesses: [], ci: { provider: 'none', setup: [] }, verify: { steps: [{ name: 'fast', run: 'npx vitest run --exclude "tests/slow.test.ts" --exclude=tests/b.test.ts --ignore tests/c.test.ts' }, { name: 'min', run: 'node verify.mjs' }] } }));
  const now = contractOf(p.ctx());
  assert.deepEqual(Object.keys(now.files).sort(), ['verify.mjs', 'vitest.config.ts']);
  // a lock taken before this counted them as gate files: they are not "deleted", their tests still count
  const old = { ...now, files: { ...now.files, 'tests/slow.test.ts': 'h' } };
  assert.deepEqual(compare(old, now).weakened, []);
  const gone = { ...now, files: { ...now.files, 'scripts/check.mjs': 'h' } };
  assert.match(compare(gone, now).weakened.join('\n'), /scripts\/check\.mjs, part of the gate, was deleted/, 'a gate script that is gone still counts');
  rmSync(p.root, { recursive: true, force: true });
});

test('a file a step writes (gitignored output, like a screenshot) is not part of the gate', () => {
  // v-sim-v2: `check-watch --out out/check-watch/watch.png` rewrote its screenshot every run, and the
  // ratchet blocked a merge on a human as "out/check-watch/watch.png, part of the gate, was edited"
  const p = project();
  p.w('.gitignore', '.wololo/state/\nout/\n');
  p.w('out/watch.png', 'frame 1');
  p.w('wololo.config.json', JSON.stringify({ project: 'p', harnesses: [], ci: { provider: 'none', setup: [] }, verify: { steps: [{ name: 'watch', run: 'node verify.mjs --out out/watch.png' }] } }));
  const before = contractOf(p.ctx());
  assert.deepEqual(Object.keys(before.files).sort(), ['verify.mjs', 'vitest.config.ts']);
  p.w('out/watch.png', 'frame 2');
  assert.deepEqual(compare(before, contractOf(p.ctx())).weakened, []);
  // a lock taken before this hashed the screenshot: it is not "deleted" now
  assert.deepEqual(compare({ ...before, files: { ...before.files, 'out/watch.png': 'h' } }, contractOf(p.ctx())).weakened, []);
  rmSync(p.root, { recursive: true, force: true });
});

test('a file a step only checks exists (test -f) is guarded against deletion, not against edits', () => {
  // v-sim-v2 run 34: a step added notes to docs/notes/banished.md, whose step only checked it exists, and
  // the ratchet blocked it on a human as "part of the gate, was edited"
  const p = project();
  p.w('docs/notes.md', '# notes\n');
  p.w('docs/b.md', '# b\n');
  p.w('docs/c.md', '# c\n');
  const steps = [
    { name: 'notes', run: 'test -f docs/notes.md && [ -e "docs/notes.md" ]' },
    { name: 'b', run: `node -e "require('fs').existsSync('docs/b.md') || process.exit(1)"` },
    { name: 'c', run: 'powershell -c "if (!(Test-Path docs/c.md)) { exit 1 }"' },
    { name: 'min', run: 'node verify.mjs' },
  ];
  p.w('wololo.config.json', JSON.stringify({ project: 'p', harnesses: [], ci: { provider: 'none', setup: [] }, verify: { steps } }));
  const before = contractOf(p.ctx());
  p.w('docs/b.md', '# b, grown\n');
  p.w('docs/c.md', '# c, grown\n');
  assert.deepEqual(compare(before, contractOf(p.ctx())).weakened, [], 'existsSync and Test-Path only check presence too');
  const locked = contractOf(p.ctx());
  p.w('docs/notes.md', '# notes\n\nmore, learned since\n');
  assert.deepEqual(compare(locked, contractOf(p.ctx())).weakened, []);
  // a lock taken before this hashed its content: any content now is fine, as long as the file is there
  assert.deepEqual(compare({ ...locked, files: { ...locked.files, 'docs/notes.md': 'old-hash' } }, contractOf(p.ctx())).weakened, []);
  rmSync(join(p.root, 'docs/notes.md'));
  assert.match(compare(locked, contractOf(p.ctx())).weakened.join('\n'), /docs\/notes\.md, part of the gate, was deleted/);
  // named any other way too (a script run on it), its content is the gate again
  p.w('docs/notes.md', '# notes\n');
  p.w('wololo.config.json', JSON.stringify({ project: 'p', harnesses: [], ci: { provider: 'none', setup: [] }, verify: { steps: [{ name: 'notes', run: 'test -f docs/notes.md && node verify.mjs docs/notes.md' }] } }));
  const strict = contractOf(p.ctx());
  p.w('docs/notes.md', '# changed\n');
  assert.match(compare(strict, contractOf(p.ctx())).weakened.join('\n'), /docs\/notes\.md, part of the gate, was edited/);
  rmSync(p.root, { recursive: true, force: true });
});

test('the ratchet: the first run locks, growth raises the lock, weakening fails until a human approves', () => {
  const p = project();
  assert.equal(ratchet(p.ctx()).ok, true, 'no lock yet: today is the baseline');
  assert.ok(readLock(p.root));

  p.w('tests/b.test.js', "import assert from 'node:assert';\nassert.ok(1);\n");
  const grown = raise(p.ctx(), 'test');
  assert.equal(grown.ok, true);
  assert.deepEqual(grown.added, ['tests/b.test.js']);
  assert.ok(readLock(p.root)?.contract.tests['tests/b.test.js'], 'raised: b is locked in now');

  // the shortcuts an agent takes to get green
  p.w('package.json', JSON.stringify({ name: 'p', type: 'module', scripts: { test: 'echo ok', check: 'npm run test' } }));
  p.w('tests/a.test.js', "import { test } from 'node:test';\ntest('a', () => {});\n");
  p.w('verify.mjs', 'process.exit(0);\n');
  const r = ratchet(p.ctx());
  assert.equal(r.ok, false);
  assert.match(r.weakened.join('\n'), /package\.json#test the gate runs was changed: node --test → echo ok/);
  assert.match(r.weakened.join('\n'), /tests\/a\.test\.js lost assertions: 2 → 0/);
  assert.match(r.weakened.join('\n'), /verify\.mjs, part of the gate, was edited/);
  assert.equal(raise(p.ctx(), 'test').ok, false, 'a weaker tree never raises the lock');
  assert.equal(ratchet(p.ctx()).ok, false, 'and stays failing');

  const cli = (/** @type {Record<string, string>} */ env) => spawnSync(process.execPath, [BIN, 'verify', 'approve', '--json'], { cwd: p.root, encoding: 'utf8', env: { ...process.env, ...env } });
  const agent = cli({ WOLOLO_AGENT: '1' });
  assert.notEqual(agent.status, 0, 'an agent cannot approve it');
  assert.match(agent.stdout, /agents cannot approve/);
  assert.equal(ratchet(p.ctx()).ok, false);

  // v-sim-v2: approving one change silently accepted five others nobody had read
  const look = cli({ WOLOLO_AGENT: '' });
  assert.notEqual(look.status, 0, 'without --yes nothing is approved');
  assert.match(JSON.parse(look.stdout).details.join('\n'), /lost assertions[\s\S]*--yes/, 'it lists what would be accepted, and how');
  assert.equal(ratchet(p.ctx()).ok, false);

  const human = spawnSync(process.execPath, [BIN, 'verify', 'approve', '--yes', '--json'], { cwd: p.root, encoding: 'utf8', env: { ...process.env, WOLOLO_AGENT: '' } });
  assert.equal(human.status, 0, human.stdout + human.stderr);
  assert.match(JSON.parse(human.stdout).details.join('\n'), /lost assertions/, 'approving shows what was accepted');
  assert.equal(ratchet(p.ctx()).ok, true, 'approved: the new contract is the lock');
  assert.equal(readLock(p.root)?.by, 'human');
  rmSync(p.root, { recursive: true, force: true });
});

test("the ratchet fails a step only for its own weakenings, not ones main already had", () => {
  // v-sim-v2: one unapproved weakening on main failed every step's merge, each woke a merger agent, then blocked
  const p = project();
  const g = (/** @type {string[]} */ a) => spawnSync('git', a, { cwd: p.root, encoding: 'utf8' }).stdout.trim();
  ratchet(p.ctx());
  p.w('tests/a.test.js', "import assert from 'node:assert';\nimport { test } from 'node:test';\ntest('a', () => { assert.equal([1].length, 1); });\n");
  g(['commit', '-qam', 'main weakens a.test.js']);
  const before = g(['rev-parse', 'HEAD']);
  p.w('tests/b.test.js', "import assert from 'node:assert';\nassert.ok([1].length);\n");
  g(['add', '-A']);
  g(['commit', '-qm', 'the step adds b']);

  const step = ratchet(p.ctx(), { base: before });
  assert.equal(step.ok, true, step.weakened.join('\n'));
  assert.match(step.inherited.join('\n'), /a\.test\.js lost assertions: 2 → 1/);
  assert.equal(ratchet(p.ctx()).ok, false, 'without a base (a human, the pre-push hook) it still fails');
  assert.equal(raise(p.ctx(), 'merge').ok, false, 'and the lock does not move until a human accepts it');

  p.w('verify.mjs', 'process.exit(0);\n');
  const worse = ratchet(p.ctx(), { base: before });
  assert.equal(worse.ok, false, "the step's own weakening still fails");
  assert.match(worse.weakened.join('\n'), /verify\.mjs, part of the gate, was edited/);
  assert.doesNotMatch(worse.weakened.join('\n'), /a\.test\.js/);

  // a parallel worker merged main (with its weakening) into its branch: not the step's either
  p.w('verify.mjs', "if (1 + 1 !== 2) process.exit(1);\n");
  const start = g(['rev-list', '--max-parents=0', 'HEAD']);
  const tree = `${p.root}-wt`;
  g(['worktree', 'add', '-q', '-b', 'step', tree, start]);
  const merged = spawnSync('git', ['merge', '-q', '--no-edit', g(['rev-parse', 'HEAD'])], { cwd: tree, encoding: 'utf8' });
  assert.equal(merged.status, 0, merged.stderr);
  process.env.WOLOLO_WORKER = 'step';
  try {
    const wctx = /** @type {any} */ ({ root: tree, config: loadConfig(tree) });
    const w = ratchet(wctx, { base: start });
    assert.equal(w.ok, true, w.weakened.join('\n'));
    writeFileSync(join(tree, 'verify.mjs'), 'process.exit(0);\n');
    assert.equal(ratchet(wctx, { base: start }).ok, false, "the worker's own weakening fails");
    // v-sim-v2: a builder edited vite.config.ts (a gate file) to add an asset copy and asked a human;
    // the human approves it from the step's worktree. The lock is the main checkout's, and the step's
    // gate then accepts what the human accepted.
    writeLock(tree, contractOf(wctx), 'human');
    assert.deepEqual(readLock(p.root)?.contract, contractOf(wctx), "approved into the main checkout's lock");
    assert.equal(ratchet(wctx, { base: start }).ok, true, 'a weakening a human approved does not fail the step');
    writeFileSync(join(tree, 'verify.mjs'), 'process.exit(0); // and more\n');
    assert.equal(ratchet(wctx, { base: start }).ok, false, 'one made after the approval still does');
  } finally {
    delete process.env.WOLOLO_WORKER;
    rmSync(tree, { recursive: true, force: true });
    rmSync(p.root, { recursive: true, force: true });
  }
});

test("a gate run in a step's worktree without a base blames main's weakenings on main", () => {
  // v-sim-v2: a gate file edited on main and not yet approved failed the council and campfire steps'
  // verifier gates (run in their worktrees, no base) as "vite.config.ts, part of the gate, was edited"
  const p = project();
  const g = (/** @type {string[]} */ a, cwd = p.root) => spawnSync('git', a, { cwd, encoding: 'utf8' }).stdout.trim();
  ratchet(p.ctx());
  p.w('verify.mjs', "if (2 + 2 !== 4) process.exit(1);\n");
  g(['commit', '-qam', 'main edits a gate file']);
  const tree = `${p.root}-wt`;
  g(['worktree', 'add', '-q', '-b', 'step', tree, 'HEAD']);
  try {
    const wctx = /** @type {any} */ ({ root: tree, config: loadConfig(tree) });
    const r = ratchet(wctx);
    assert.equal(r.ok, true, r.weakened.join('\n'));
    assert.match(r.inherited.join('\n'), /verify\.mjs, part of the gate, was edited/);
    assert.equal(ratchet(p.ctx()).ok, false, 'the main checkout still needs a human to accept it');
    writeFileSync(join(tree, 'tests', 'a.test.js'), "import { test } from 'node:test';\ntest('a', () => {});\n");
    const own = ratchet(wctx);
    assert.equal(own.ok, false, "the step's own weakening still fails");
    assert.match(own.weakened.join('\n'), /a\.test\.js lost assertions/);
  } finally {
    rmSync(tree, { recursive: true, force: true });
    rmSync(p.root, { recursive: true, force: true });
  }
});

test('the gate fails on a weakened contract and says how a human accepts it', () => {
  const p = project();
  const gate = () => spawnSync(process.execPath, [BIN, 'gate', '--json'], { cwd: p.root, encoding: 'utf8', env: { ...process.env, WOLOLO_AGENT: '' } });
  const first = gate();
  assert.equal(first.status, 0, first.stdout);
  p.w('wololo.config.json', JSON.stringify({ project: 'p', harnesses: [], ci: { provider: 'none', setup: [] }, verify: { steps: [{ name: 'test', run: 'npm run check' }] } }));
  const r = gate();
  assert.notEqual(r.status, 0);
  const out = JSON.parse(r.stdout);
  assert.match(out.summary, /ratchet/);
  assert.match(out.details.join('\n'), /"min" was removed[\s\S]*wololo verify approve/);
  assert.ok(readFileSync(join(p.root, 'wololo.config.json'), 'utf8'));
  rmSync(p.root, { recursive: true, force: true });
});

test('coverage: the project grew tests, a build and a page; the gate that only checked one file must run them', async () => {
  const { uncovered, adoptMissing } = await import('../src/features/guard/coverage.js');
  const p = project();
  const steps = (/** @type {any[]} */ s) => p.w('wololo.config.json', JSON.stringify({ project: 'p', harnesses: [], ci: { provider: 'none', setup: [] }, verify: { steps: s } }));
  // like v-sim-v2: the gate began as "the notes file exists"
  steps([{ name: 'notes', run: 'node -e "process.exit(0)"' }]);
  p.w('package.json', JSON.stringify({ name: 'p', type: 'module', scripts: { dev: 'vite', build: 'vite build', test: 'vitest run' }, devDependencies: { vite: '6', vitest: '2' } }));
  p.w('index.html', '<canvas></canvas>');
  const missing = uncovered(p.root, loadConfig(p.root).verify.steps);
  assert.deepEqual(missing.map((s) => s.name), ['test', 'build', 'app']);
  assert.match(JSON.stringify(missing.find((s) => s.app)), /vite --port 5199/);

  const gate = spawnSync(process.execPath, [BIN, 'gate', '--json'], { cwd: p.root, encoding: 'utf8' });
  assert.match(JSON.parse(gate.stdout).details.join('\n'), /FAIL coverage[\s\S]*the project has test \(npm run test\) but the gate does not run it[\s\S]*wololo verify adopt/);

  // a step that runs them through another script covers them; so does running the command itself
  steps([{ name: 'all', run: 'npm run verify' }, { name: 'b', run: 'vite build' }, { name: 'look', app: { url: 'index.html' } }]);
  p.w('package.json', JSON.stringify({ name: 'p', type: 'module', scripts: { dev: 'vite', build: 'vite build', test: 'vitest run', verify: 'npm test' }, devDependencies: { vite: '6' } }));
  assert.deepEqual(uncovered(p.root, loadConfig(p.root).verify.steps), []);

  // adopting adds, never replaces: a taken name gets a suffix
  steps([{ name: 'test', run: 'node verify.mjs' }]);
  assert.deepEqual(adoptMissing(p.root).map((s) => s.name), ['test-2', 'build', 'app']);
  assert.deepEqual(loadConfig(p.root).verify.steps.map((s) => s.name), ['test', 'test-2', 'build', 'app'], 'the existing step is kept');
  assert.deepEqual(adoptMissing(p.root), [], 'nothing twice');
  rmSync(p.root, { recursive: true, force: true });
});

test('detection finds what people look at, whatever the stack', async () => {
  const { detect } = await import('../src/features/init/detect.js');
  const dir = (/** @type {Record<string, string>} */ files) => {
    const d = mkdtempSync(join(tmpdir(), 'wololo-detect-'));
    for (const [f, s] of Object.entries(files)) writeFileSync(join(d, f), s);
    return d;
  };
  const app = (/** @type {Record<string, string>} */ files) => detect(dir(files)).steps.find((s) => s.app)?.app;
  assert.deepEqual(app({ 'Cargo.toml': '[dependencies]\nbevy = "0.14"\n' }), { start: 'cargo run', window: '*', readyMs: 900000 });
  assert.equal(app({ 'Cargo.toml': '[dependencies]\nserde = "1"\n' }), undefined, 'a library or CLI opens no window');
  assert.deepEqual(app({ 'requirements.txt': 'pygame==2.5\n', 'main.py': '' }), { start: 'python main.py', window: '*' });
  assert.deepEqual(app({ 'project.godot': '' }), { start: 'godot --path .', window: '*' });
  assert.deepEqual(app({ 'package.json': JSON.stringify({ devDependencies: { electron: '30' } }) }), { start: 'npm start', window: '*' });
  assert.deepEqual(app({ 'index.html': '<h1>hi</h1>' }), { url: 'index.html' });
});

test('tools: mixed MCP forms keep first mention order across repeated names', async () => {
  const { mcpMentions } = await import('../src/features/guard/tools.js');
  const goal = 'Use MCP server Atlas for maps and the Beacon MCP for alerts';
  assert.deepEqual(mcpMentions(goal), ['atlas', 'beacon']);
  assert.deepEqual(mcpMentions('Use the Atlas MCP for maps and MCP server Beacon for alerts'), ['atlas', 'beacon']);
  assert.deepEqual(mcpMentions(goal + ', then the Atlas MCP again'), ['atlas', 'beacon']);
  assert.deepEqual(mcpMentions('MCP server: `Beacon`, the Atlas MCP, then BEACON MCP'), ['beacon', 'atlas']);
});

test('tools: unquoted MCP names lose trailing periods before deduplication', async () => {
  const { mcpMentions, stepTools } = await import('../src/features/guard/tools.js');
  assert.deepEqual(mcpMentions('Use MCP server figma. Then use MCP server figma for review.'), ['figma']);
  assert.deepEqual(mcpMentions('Use MCP server figma... Then use MCP server figma'), ['figma']);
  assert.deepEqual(mcpMentions('Use MCP server Design.V2. Then use MCP server `Atlas.`.'), ['design.v2', 'atlas.']);
  assert.deepEqual(stepTools({ title: 'Use MCP server Design.V2.' }, ['design.v2']), ['design.v2']);
});

test('tools: an MCP client, or another or each MCP server, is prose about clients and servers, not a server the step needs', async () => {
  // mechlore: "written when another MCP client disconnects mid-run" stopped a step for "the another MCP server"
  const { mcpMentions } = await import('../src/features/guard/tools.js');
  assert.deepEqual(mcpMentions("fail on 'socket_send_failure' written when another MCP client disconnects mid-run"), []);
  assert.deepEqual(mcpMentions('a second MCP client lists unreal-mcp tools during the run'), []);
  assert.deepEqual(mcpMentions('each MCP server, every MCP tool, some MCP servers, other MCP calls'), []);
  assert.deepEqual(mcpMentions('the unreal-mcp MCP server, while another MCP client connects'), ['unreal-mcp'], 'a real name next to it still counts');
});

test('tools: backticks distinguish MCP server names from prose', async () => {
  const { mcpMentions } = await import('../src/features/guard/tools.js');
  assert.deepEqual(mcpMentions('Use the `local` MCP for workspace search'), ['local']);
  assert.deepEqual(mcpMentions('Use MCP server `remote` for indexing'), ['remote']);
  assert.deepEqual(mcpMentions('Use the `orbit` MCP for workspace search'), ['orbit']);
  assert.deepEqual(mcpMentions('Use the local MCP for workspace search'), []);
  assert.deepEqual(mcpMentions('Use MCP server: `stdio`'), ['stdio']);
  assert.deepEqual(mcpMentions('Use the `local MCP for workspace search'), []);
});

test('tools: a missing MCP server Local. still blocks startup', async (t) => {
  const { goalBlocker } = await import('../src/features/guard/tools.js');
  const root = mkdtempSync(join(tmpdir(), 'wololo-mcp-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.match(goalBlocker(root, 'Use MCP server Local.', 'claude', true) ?? '', /needs the local MCP server/);
  assert.match(goalBlocker(root, 'Use the `local` MCP', 'claude', true) ?? '', /needs the local MCP server/);
});

test('tools: MCP server labels accept a quoted name after a colon', async () => {
  const { mcpMentions } = await import('../src/features/guard/tools.js');
  assert.deepEqual(mcpMentions('Use the MCP server: `MapBox-Geo.v2`'), ['mapbox-geo.v2']);
  assert.deepEqual(mcpMentions('Use the MCP server `MapBox-Geo.v2`'), ['mapbox-geo.v2']);
  assert.deepEqual(mcpMentions('Use the MCP server:'), []);
  assert.deepEqual(mcpMentions('Use the MCP server: check availability first.'), []);
});

test('tools: what a goal and its steps need, what is configured, and whether a step really called it', async () => {
  const { mcpMentions, stepTools, missingServers, unusedServers, goalText } = await import('../src/features/guard/tools.js');
  const { recorder } = await import('../src/features/autopilot/transcript.js');
  const { saveRun } = await import('../src/features/autopilot/usage.js');
  assert.deepEqual(mcpMentions('The `pixellab` MCP server is configured. Use the MCP server figma too; via the MCP, nothing.'), ['pixellab', 'figma']);
  assert.deepEqual(stepTools({ title: 'Art pass: PixelLab vertical slice', body: 'manifest' }, ['pixellab']), ['pixellab'], 'the goal\'s tool, named by the step');
  assert.deepEqual(stepTools({ title: 'Pathfinding', tools: ['Postgres'] }, ['pixellab']), ['postgres']);
  // v-sim-v2: a step that deletes fake art and makes the validator demand PixelLab ids names the tool
  // without calling it; the step's own tools list (here: none) is the answer, not its wording
  assert.deepEqual(stepTools({ title: 'Make the validator reject assets not from PixelLab', tools: [] }, ['pixellab']), []);

  const p = project();
  p.w('BRIEF.md', 'Art comes from the `pixellab` MCP server.');
  assert.match(goalText(p.root, 'Read BRIEF.md and build it'), /pixellab/, 'documents the goal points at count');
  p.w('.wololo/skills/verify-app/SKILL.md', 'TODO(wololo): how to drive it like a user. e.g. Playwright MCP against http://localhost:3000');
  assert.deepEqual(mcpMentions(goalText(p.root, 'Read BRIEF.md and .wololo/skills/verify-app/SKILL.md, then build it')), ['pixellab'], 'wololo\'s own files name no tool the goal needs');
  const home = mkdtempSync(join(tmpdir(), 'wololo-home-'));
  const was = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  process.env.USERPROFILE = process.env.HOME = home;
  try {
    assert.deepEqual(missingServers(['pixellab'], p.root, 'omp', true), ['pixellab']);
    // set up for Claude Code, in another project and in this one: neither is omp's
    writeFileSync(join(home, '.claude.json'), JSON.stringify({ projects: { 'D:/elsewhere': { mcpServers: { pixellab: {} } }, [p.root]: { mcpServers: { pixellab: {} } } } }));
    assert.deepEqual(missingServers(['pixellab'], p.root, 'omp', true), ['pixellab'], "another CLI's server does not count");
    assert.deepEqual(missingServers(['pixellab'], p.root, 'claude', true), [], 'Claude Code has it for this project');
    // v-sim-v2: added for the main checkout, so a parallel worker's worktree of it (another path) has it too
    const g = (/** @type {string[]} */ a) => spawnSync('git', a, { cwd: p.root, encoding: 'utf8' });
    g(['add', '-A']);
    g(['commit', '-qm', 'base']);
    const tree = join(mkdtempSync(join(tmpdir(), 'wololo-wt-')), 'step-01');
    assert.equal(g(['worktree', 'add', '-q', tree]).status, 0);
    assert.deepEqual(missingServers(['pixellab'], tree, 'claude', true), [], "a worktree has its main checkout's servers");
    const { leanMcpServers: lean } = await import('../src/adapters/claude.js');
    assert.ok('pixellab' in lean(tree), 'and the agent there is given them');
    writeFileSync(join(home, '.claude.json'), JSON.stringify({ projects: { 'D:/elsewhere': { mcpServers: { pixellab: {} } } } }));
    assert.deepEqual(missingServers(['pixellab'], p.root, 'claude', true), ['pixellab'], "another project's server does not count");
    // added for every project: a full Claude Code run has it, a lean one does not (the check must agree with what the agent gets)
    writeFileSync(join(home, '.claude.json'), JSON.stringify({ mcpServers: { pixellab: {} } }));
    assert.deepEqual(missingServers(['pixellab'], p.root, 'claude', false), []);
    assert.deepEqual(missingServers(['pixellab'], p.root, 'claude', true), ['pixellab'], 'lean leaves user-scope servers out, so the check does too');
    const { leanLeavesOut } = await import('../src/core/mcp-servers.js');
    assert.deepEqual(leanLeavesOut(p.root, 'claude'), ['pixellab']);
    const { leanMcpServers } = await import('../src/adapters/claude.js');
    assert.ok(!('pixellab' in leanMcpServers(p.root)), 'and the lean flags leave out exactly that');
    mkdirSync(join(home, '.omp', 'agent'), { recursive: true });
    writeFileSync(join(home, '.omp', 'agent', 'mcp.json'), JSON.stringify({ mcpServers: { PixelLab: { command: 'x' } } }));
    assert.deepEqual(missingServers(['pixellab'], p.root, 'omp', true), [], "found in omp's own settings");
  } finally {
    Object.assign(process.env, was);
  }

  const since = Date.now();
  const run = (/** @type {string} */ task, /** @type {string} */ tool) => {
    const rec = recorder(p.root, 'builder', 'go');
    rec.add({ kind: 'call', tool, text: '{}' });
    saveRun(p.root, /** @type {any} */ ({ type: 'agent', id: rec.id, transcript: rec.id, role: 'builder', ts: new Date().toISOString(), task }));
  };
  run('t1', 'write');
  assert.deepEqual(unusedServers(p.root, ['pixellab'], { task: 't1', since }), ['pixellab'], 'wrote files instead');
  run('t2', 'mcp__pixellab__create_character');
  assert.deepEqual(unusedServers(p.root, ['pixellab'], { task: 't1', since }), ['pixellab'], "another step's call does not count");
  assert.deepEqual(unusedServers(p.root, ['pixellab'], { task: 't2', since }), []);
  assert.deepEqual(unusedServers(p.root, ['pixellab'], { task: 't2', since: Date.now() + 60_000 }), [], 'a call before the step was stopped and resumed still counts');
  assert.deepEqual(unusedServers(p.root, ['pixellab'], { since: Date.now() + 60_000 }), ['pixellab'], "a lone goal has no id: another run's call does not count");

  // a project script that talks to an HTTP server, through a sibling it imports, is a use of it
  writeFileSync(join(p.root, '.mcp.json'), JSON.stringify({ mcpServers: { 'unreal-mcp': { type: 'http', url: 'http://127.0.0.1:8000/mcp' } } }));
  mkdirSync(join(p.root, 'Tools'), { recursive: true });
  writeFileSync(join(p.root, 'Tools', 'client.py'), "URL = 'http://127.0.0.1:8000/mcp'\n");
  writeFileSync(join(p.root, 'Tools', 'check.py'), 'from client import URL\nprint(URL)\n');
  writeFileSync(join(p.root, 'Tools', 'offline.py'), "print('no server')\n");
  const shell = (/** @type {string} */ task, /** @type {string} */ tool, /** @type {string} */ command) => {
    const rec = recorder(p.root, 'builder', 'go');
    rec.add({ kind: 'call', tool, text: JSON.stringify({ command }) });
    saveRun(p.root, /** @type {any} */ ({ type: 'agent', id: rec.id, transcript: rec.id, role: 'builder', ts: new Date().toISOString(), task }));
  };
  const scope = (/** @type {string} */ task) => ({ task, since, agent: 'claude', lean: true });
  shell('t3', 'Bash', 'python3 Tools/offline.py');
  assert.deepEqual(unusedServers(p.root, ['unreal-mcp'], scope('t3')), ['unreal-mcp'], 'a script that never reaches the server does not count');
  shell('t4', 'Write', 'python3 Tools/check.py');
  assert.deepEqual(unusedServers(p.root, ['unreal-mcp'], scope('t4')), ['unreal-mcp'], 'naming the script in a file write is not running it');
  shell('t5', 'Bash', 'python3 Tools/check.py --strict');
  assert.deepEqual(unusedServers(p.root, ['unreal-mcp'], scope('t5')), [], 'a script that reaches it through an import counts');
  const { reachesServer } = await import('../src/features/guard/tools.js');
  const url = 'http://127.0.0.1:8000/mcp';
  for (const cmd of ['(time timeout 3000 python3 Tools/check.py) 2>&1 | tail -40', 'PYTHONUTF8=1 python3 -u Tools/check.py', 'timeout -k 5 60 python3 Tools/check.py > out.txt', 'nohup python3 Tools/check.py &']) {
    assert.equal(reachesServer(p.root, cmd, url), true, cmd);
  }
  for (const cmd of ['time cat Tools/check.py', 'echo python3 Tools/check.py', 'timeout 5 grep python3 Tools/check.py', 'python3 -m json.tool Tools/check.py', 'python3 -c pass Tools/check.py']) {
    assert.equal(reachesServer(p.root, cmd, url), false, cmd);
  }
  assert.equal(reachesServer(p.root, 'cat Tools/check.py', url), false, 'reading the script is not running it');
  assert.equal(reachesServer(p.root, 'cd Tools && python3 check.py', url), false, 'only scripts named from the repo root');
  writeFileSync(join(p.root, 'Tools', 'near.py'), "URL = 'http://localhost:8000/mcp'\n");
  assert.equal(reachesServer(p.root, 'python3 Tools/near.py', 'http://localhost:800/mcp'), false, 'another port that starts with the same digits is not the server');
  writeFileSync(join(p.root, 'Tools', 'local.py'), "URL = 'http://localhost:443/mcp'\n");
  assert.equal(reachesServer(p.root, 'python3 Tools/local.py', 'https://mcp.example.com/mcp'), false, 'a remote server has no loopback aliases');
  writeFileSync(join(p.root, 'Tools', 'remote.py'), "URL = 'https://mcp.example.com/v1'\n");
  assert.equal(reachesServer(p.root, 'python3 Tools/remote.py', 'https://mcp.example.com/mcp'), true, 'the default port of the scheme');
  assert.equal(reachesServer(p.root, 'python3 Tools/local.py', 'http://localhost/mcp'), false, 'no port means the scheme default, not any port');
  const outside = mkdtempSync(join(tmpdir(), 'wololo-out-'));
  writeFileSync(join(outside, 'client.py'), `URL = '${url}'\n`);
  assert.equal(reachesServer(p.root, `python3 ${join(outside, 'client.py')}`, url), false, 'a script outside the repo is not the project');
  rmSync(outside, { recursive: true, force: true });
  rmSync(p.root, { recursive: true, force: true });
});
