import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/core/config.js';
import { alreadyRed, markRed } from '../src/features/autopilot/known-red.js';

// v-sim-v2: main's full test suite already hung, so every merge gate failed on it, sent an agent to
// "reconcile" a failure the step did not cause, and blocked. A check red on main before the merge,
// and still the only thing red after it, is not the step's fault.

const FLAG = 'red.flag';
function project() {
  const root = mkdtempSync(join(tmpdir(), 'wololo-red-'));
  const steps = [{ name: 'unit', run: 'node -e "0"' }, { name: 'suite', run: `node -e "process.exit(require('fs').existsSync('${FLAG}') ? 1 : 0)"` }];
  writeFileSync(join(root, 'wololo.config.json'), JSON.stringify({ project: 't', harnesses: [], ci: { provider: 'none', setup: [] }, verify: { steps } }));
  return /** @type {any} */ ({ root, config: loadConfig(root) });
}
const gate = (/** @type {any[]} */ parts) => ({ ok: false, parts });
const verifyRed = { name: 'verify', ok: false, detail: ['FAIL suite\n...'], failed: ['suite'] };

test('a check that also fails on main before the merge is pre-existing: the merge may land', async () => {
  const ctx = project();
  writeFileSync(join(ctx.root, FLAG), '');
  assert.deepEqual(await alreadyRed(ctx, gate([verifyRed, { name: 'rubric', ok: false, detail: [] }]), 'sha1'), ['suite']);
});

test("a step whose title is about a red check does not land while it is red", async () => {
  // v-sim-v2: "Fix failing unit tests in npm run test" landed on main's known red suite with only a devlog
  const ctx = project();
  markRed(ctx.root, ['suite'], 'sha1');
  const suite = ctx.config.verify.steps[1].run;
  assert.equal(await alreadyRed(ctx, gate([verifyRed]), 'sha1', `Make ${suite} pass again`), null, 'names the command');
  assert.equal(await alreadyRed(ctx, gate([verifyRed]), 'sha1', 'Fix the `suite` check'), null, 'names the step');
  assert.deepEqual(await alreadyRed(ctx, gate([verifyRed]), 'sha1', 'Split the renderer into modules'), ['suite'], 'another step still lands');
});

test('a check green on main before the merge was broken by it: not pre-existing', async () => {
  const ctx = project();
  assert.equal(await alreadyRed(ctx, gate([verifyRed]), 'sha1'), null);
});

test('main that passed its whole gate at this commit is not red: a failure re-running it there is a flake', async () => {
  // v-sim-v2: the branch had just passed its full gate; a perf test failed under load re-run at the same
  // commit, so the branch was marked red and two steps landed without their tests passing
  const { markGreen } = await import('../src/features/autopilot/known-red.js');
  const ctx = project();
  writeFileSync(join(ctx.root, FLAG), ''); // the re-run "fails" (a flake)
  markGreen(ctx.root, 'sha1');
  assert.equal(await alreadyRed(ctx, gate([verifyRed]), 'sha1'), null, 'the merge is judged: a merger re-runs it');
  const { carryRed } = await import('../src/features/autopilot/known-red.js');
  carryRed(ctx.root, 'sha1', 'sha1b', ['.wololo/skills/x/learned.json']);
  assert.equal(await alreadyRed(ctx, gate([verifyRed]), 'sha1b'), null, 'a housekeeping commit keeps it green');
  assert.deepEqual(await alreadyRed(ctx, gate([verifyRed]), 'sha2'), ['suite'], 'another commit is checked as before');
  rmSync(ctx.root, { recursive: true, force: true });
});

test("main stays green across wololo's own commits since, generated skill copies included", async () => {
  // v-sim-v2: a learned skill was committed after a green merge (.wololo/ plus its generated copy under
  // .claude/skills/), so the next merge's base was "unknown", a perf flake there marked main red, and a
  // step landed without its tests passing
  const { markGreen } = await import('../src/features/autopilot/known-red.js');
  const { spawnSync } = await import('node:child_process');
  const { mkdirSync } = await import('node:fs');
  const ctx = project();
  const g = (/** @type {string[]} */ a) => spawnSync('git', a, { cwd: ctx.root, encoding: 'utf8' }).stdout.trim();
  const w = (/** @type {string} */ f, /** @type {string} */ s) => {
    mkdirSync(join(ctx.root, f, '..'), { recursive: true });
    writeFileSync(join(ctx.root, f), s);
  };
  g(['init', '-q']);
  g(['config', 'user.email', 't@t']);
  g(['config', 'user.name', 't']);
  w('src/a.js', '1\n');
  w('.wololo/generated.json', JSON.stringify({ files: {} }));
  g(['add', '-A']);
  g(['commit', '-qm', 'base']);
  const green = g(['rev-parse', 'HEAD']);
  markGreen(ctx.root, JSON.stringify(green));
  w('.git/info/exclude', `${FLAG}\n`);
  writeFileSync(join(ctx.root, FLAG), ''); // a re-run there "fails": a flake (not committed)
  w('.wololo/learned/x/learned.json', '{}');
  w('.claude/skills/learned-x/SKILL.md', '# x\n');
  w('.wololo/generated.json', JSON.stringify({ files: { '.claude/skills/learned-x/SKILL.md': 'h' } }));
  g(['add', '-A']);
  g(['commit', '-qm', 'wololo: learned skill on trial']);
  const after = g(['rev-parse', 'HEAD']);
  assert.equal(await alreadyRed(ctx, gate([verifyRed]), JSON.stringify(after)), null, 'still green: a merger judges the merge');
  w('src/a.js', '2\n');
  g(['add', '-A']);
  g(['commit', '-qm', 'code']);
  assert.deepEqual(await alreadyRed(ctx, gate([verifyRed]), JSON.stringify(g(['rev-parse', 'HEAD']))), ['suite'], 'a code change since: checked again');
  rmSync(ctx.root, { recursive: true, force: true });
});

test('anything else red (constraints, ratchet, coverage) still blocks', async () => {
  const ctx = project();
  writeFileSync(join(ctx.root, FLAG), '');
  assert.equal(await alreadyRed(ctx, gate([verifyRed, { name: 'constraints', ok: false, detail: ['x'] }]), 'sha1'), null);
  assert.equal(await alreadyRed(ctx, gate([{ name: 'verify', ok: false, detail: [], failed: [] }]), 'sha1'), null);
});

test('a housekeeping commit (only .wololo/ files) keeps main known red; one that touches code does not', async () => {
  // v-sim-v2: committing .wololo/generated.json before each merge made wololo re-prove a 40-minute red suite
  const { carryRed } = await import('../src/features/autopilot/known-red.js');
  const ctx = project();
  markRed(ctx.root, ['suite'], 'old');
  carryRed(ctx.root, 'old', 'new', ['.wololo/generated.json']);
  assert.deepEqual(await alreadyRed(ctx, gate([verifyRed]), 'new'), ['suite'], 'carried: not run again');
  carryRed(ctx.root, 'new', 'newer', ['.wololo/generated.json', 'src/sim.ts']);
  assert.equal(await alreadyRed(ctx, gate([verifyRed]), 'newer'), null, 'code changed: checked again (and here it passes)');
});

test('a lockfile change only in wololo\'s own entry is housekeeping; any other is not', async () => {
  // v-sim-v2: updating wololo (a dev tool no test loads) rewrote package-lock.json before each merge
  const { onlyWololoDiffers } = await import('../src/features/autopilot/known-red.js');
  const lock = (/** @type {string} */ wololo, /** @type {string} */ vitest) => JSON.stringify({ lockfileVersion: 3, packages: { '': { devDependencies: { wololo: 'github:x/wololo#main', vitest: '^2' } }, 'node_modules/wololo': { resolved: `git+ssh://git@github.com/x/wololo.git#${wololo}` }, 'node_modules/vitest': { version: vitest } } });
  assert.equal(onlyWololoDiffers(lock('aaa', '2.1.9'), lock('bbb', '2.1.9')), true);
  assert.equal(onlyWololoDiffers(lock('aaa', '2.1.9'), lock('bbb', '2.2.0')), false, 'a test dependency changed too');
  assert.equal(onlyWololoDiffers('not json', lock('a', '1')), false);
});

test('main going red queues a step that fixes it, once, with the failures', async () => {
  // v-sim-v2: main failed its planner and perf tests; steps kept landing past it ("a step that fixes it
  // lands normally") but none was ever queued, so main stayed red until a person noticed
  const { repairRed } = await import('../src/features/autopilot/known-red.js');
  const { readTasks } = await import('../src/features/board/store.js');
  const ctx = project();
  const first = await repairRed(ctx, 'g', ['test', 'test-fast'], 'FAIL tests/planner.test.ts > every living villager produces a goal id', 'feature/x');
  assert.ok(first, 'a step was queued');
  const [t] = readTasks(ctx.root).filter((x) => x.group === 'g');
  assert.match(t.title, /test, test-fast/);
  assert.match(t.body ?? '', /planner\.test\.ts/, 'with what fails');
  assert.equal(t.urgent, true, 'urgent: new steps wait for it');
  assert.equal(await repairRed(ctx, 'g', ['test', 'test-fast'], 'same', 'feature/x'), false, 'not a second one for the same red');
  assert.equal(readTasks(ctx.root).filter((x) => x.group === 'g').length, 1);
  rmSync(ctx.root, { recursive: true, force: true });
});

test('a long failure keeps its end in the repair step: test runners print what failed last', async () => {
  // v-sim-v2: the body kept the first 4000 characters, all passing tests; the failing one was cut off
  const { repairRed } = await import('../src/features/autopilot/known-red.js');
  const { readTasks } = await import('../src/features/board/store.js');
  const ctx = project();
  const out = `FAIL test-fast\n${' ✓ tests/ok.test.ts (3 tests) 4ms\n'.repeat(300)} × tests/perf.test.ts > a decade under 10 s\n Test Files  1 failed | 99 passed`;
  await repairRed(ctx, 'g', ['test-fast'], out, 'feature/x');
  const [t] = readTasks(ctx.root).filter((x) => x.group === 'g');
  assert.match(t.body ?? '', /× tests\/perf\.test\.ts > a decade/);
  assert.ok((t.body ?? '').length < 5000);
  rmSync(ctx.root, { recursive: true, force: true });
});

test('main known red at this commit is not checked again (a hanging suite costs its whole timeout)', async () => {
  const ctx = project();
  markRed(ctx.root, ['suite'], 'sha2');
  // the flag is absent, so running the check would pass: only the record can say red
  assert.deepEqual(await alreadyRed(ctx, gate([verifyRed]), 'sha2'), ['suite']);
  assert.equal(await alreadyRed(ctx, gate([verifyRed]), 'sha3'), null, 'another commit: checked again');
  const file = join(ctx.root, '.wololo', 'state', 'main-red.json');
  assert.ok(existsSync(file));
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).suite, 'sha2');
  rmSync(ctx.root, { recursive: true, force: true });
});
