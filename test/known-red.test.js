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
