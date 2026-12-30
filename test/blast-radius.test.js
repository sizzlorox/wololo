import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { compare, contractOf } from '../src/features/guard/contract.js';
import { runVerify } from '../src/features/verify/command.js';
import { project } from './helpers/guard-project.js';

const withSteps = (/** @type {any} */ ctx, /** @type {any[]} */ s) => ({ ...ctx, config: { ...ctx.config, verify: { ...ctx.config.verify, steps: s } } });
const FAIL = 'node -e "process.exit(1)"';

/** A project and a worker's worktree of it whose branch changed only docs/notes.md. */
function worker() {
  const p = project();
  const wt = `${p.root}-wt`;
  const g = (/** @type {string} */ cwd, /** @type {string[]} */ a) => spawnSync('git', a, { cwd, encoding: 'utf8' }).stdout.trim();
  g(p.root, ['worktree', 'add', '-q', '-b', 'step', wt]);
  mkdirSync(join(wt, 'docs'));
  writeFileSync(join(wt, 'docs', 'notes.md'), 'a note\n');
  g(wt, ['add', '-A']);
  g(wt, ['commit', '-qm', 'docs']);
  const fork = g(p.root, ['rev-parse', 'HEAD']);
  const ctx = (/** @type {any[]} */ s) => withSteps({ ...p.ctx(), root: wt }, s);
  const done = () => {
    g(p.root, ['worktree', 'remove', '--force', wt]);
    rmSync(p.root, { recursive: true, force: true });
  };
  return { p, wt, fork, ctx, done };
}

test('a worker runs only its blast radius: paths skip a check the change cannot reach, related runs from the fork point', async () => {
  const w = worker();
  const steps = [
    { name: 'ui', run: FAIL, paths: ['src/**'] },
    { name: 'docs', run: FAIL, paths: ['docs/**'] },
    { name: 'tests', run: FAIL, related: `node -e "process.exit(process.argv[1] === '${w.fork}' ? 0 : 1)" {{base}}` },
  ];
  const r = await runVerify(w.ctx(steps), { stage: 'merge', record: false });
  assert.deepEqual(r.skipped.map((s) => s.name), ['ui'], 'no changed file under src/');
  assert.deepEqual(r.results.map((x) => [x.name, x.ok]), [['docs', false], ['tests', true]], 'docs/ changed so it runs; related got the fork point');
  const pr = await runVerify(w.ctx(steps), { stage: 'pr', record: false });
  assert.deepEqual(pr.skipped, [], 'the PR gate narrows nothing');
  assert.deepEqual(pr.results.map((x) => x.ok), [false, false, false], 'every check runs in full there');
  const main = await runVerify(withSteps(w.p.ctx(), steps), { stage: 'merge', record: false });
  assert.deepEqual(main.results.map((x) => x.ok), [false, false, false], 'no known base (main checkout, no trial): in full');
  w.done();
});

test('a related command runs in full when a test reads a changed file no import reaches', async () => {
  // Hollowmere: a merger rewrote package.json, which tests/gate-browser-checks.test.ts reads with readFileSync;
  // vitest --changed follows imports only, so the merge gate passed and the branch was left red
  const w = worker();
  const g = (/** @type {string[]} */ a) => spawnSync('git', a, { cwd: w.wt, encoding: 'utf8' });
  mkdirSync(join(w.wt, 'tests'), { recursive: true });
  writeFileSync(join(w.wt, 'tests', 'hygiene.test.js'), "readFileSync('docs/notes.md')\n");
  g(['add', '-A']);
  g(['commit', '-qm', 'test']);
  const steps = [{ name: 'tests', run: FAIL, related: 'node -e "process.exit(0)" {{base}}' }];
  const read = await runVerify(w.ctx(steps), { stage: 'merge', record: false });
  assert.equal(read.results[0].ok, false, 'docs/notes.md changed and a test names it: the full command ran');
  writeFileSync(join(w.wt, 'tests', 'hygiene.test.js'), "readFileSync('other.md')\n");
  g(['commit', '-qam', 'unread']);
  const unread = await runVerify(w.ctx(steps), { stage: 'merge', record: false });
  assert.equal(unread.results[0].ok, true, 'no test names a changed non-code file: still narrowed');
  w.done();
});

test('a related command runs in full when a changed file matches the step\'s fullWhen globs', async () => {
  // a test that lists a folder (readdirSync('scripts')) names no file in it: a new scripts/check-x.mjs is a
  // module no import reaches, so only the step can say that folder is read
  const w = worker();
  writeFileSync(join(w.wt, 'docs', 'check-x.mjs'), 'export const run = () => {};\n');
  spawnSync('git', ['add', '-A'], { cwd: w.wt });
  spawnSync('git', ['commit', '-qm', 'check'], { cwd: w.wt });
  const step = { name: 'tests', run: FAIL, related: 'node -e "process.exit(0)" {{base}}' };
  const narrowed = await runVerify(w.ctx([step]), { stage: 'merge', record: false });
  assert.equal(narrowed.results[0].ok, true, 'without fullWhen the related command runs');
  const full = await runVerify(w.ctx([{ ...step, fullWhen: ['docs/*.mjs'] }]), { stage: 'merge', record: false });
  assert.equal(full.results[0].ok, false, 'docs/check-x.mjs matches fullWhen: the full command ran');
  w.done();
});

test('a one-worker step in the main checkout runs only its blast radius, from the commit the step began at', async () => {
  // mechlore: one worker, no worktree, so no base was known and all 16 Unreal checks ran at every gate (59 gates in a day)
  const { markStepBase, clearStepBase } = await import('../src/features/verify/blast.js');
  const p = project();
  const g = (/** @type {string[]} */ a) => spawnSync('git', a, { cwd: p.root, encoding: 'utf8' }).stdout.trim();
  const began = g(['rev-parse', 'HEAD']);
  mkdirSync(join(p.root, 'docs'));
  writeFileSync(join(p.root, 'docs', 'notes.md'), 'a note\n');
  g(['add', '-A']);
  g(['commit', '-qm', 'docs']);
  const steps = [
    { name: 'ui', run: FAIL, paths: ['src/**'] },
    { name: 'docs', run: FAIL, paths: ['docs/**'] },
  ];
  const ctx = withSteps(p.ctx(), steps);
  // the mark is the run's, read only by its agents' gates (WOLOLO_AGENT); the parent is this test's parent here
  const run = process.ppid;
  markStepBase(p.root, began, run);
  const was = process.env.WOLOLO_AGENT;
  process.env.WOLOLO_AGENT = '1';
  const r = await runVerify(ctx, { stage: 'merge', record: false });
  assert.deepEqual(r.skipped.map((s) => s.name), ['ui'], 'nothing under src/ changed since the step began');
  assert.deepEqual((await runVerify(ctx, { stage: 'pr', record: false })).skipped, [], 'the PR gate still runs everything');
  markStepBase(p.root, began);
  assert.deepEqual((await runVerify(ctx, { stage: 'merge', record: false })).skipped, [], 'a run started under an agent (WOLOLO_AGENT inherited) still lands its own step in full');
  writeFileSync(join(p.root, '.wololo', 'state', 'step-base.json'), JSON.stringify({ base: began, pid: run }));
  assert.deepEqual((await runVerify(ctx, { stage: 'merge', record: false })).skipped, [], 'and an agent rewriting the mark with another live pid does not narrow it');
  writeFileSync(join(p.root, '.wololo', 'state', 'trial-merge.json'), JSON.stringify({ '.': began }));
  assert.deepEqual((await runVerify(ctx, { stage: 'merge', record: false })).skipped, [], 'nor a forged trial-merge marker');
  rmSync(join(p.root, '.wololo', 'state', 'trial-merge.json'));
  clearStepBase(p.root);
  markStepBase(p.root, began, run);
  delete process.env.WOLOLO_AGENT;
  assert.deepEqual((await runVerify(ctx, { stage: 'merge', record: false })).skipped, [], "the run's own gate, the one that lands the step, runs in full whatever pid the file names");
  process.env.WOLOLO_AGENT = '1';
  mkdirSync(join(p.root, 'src'), { recursive: true });
  writeFileSync(join(p.root, 'src', 'moved.js'), 'export const x = 1;\n'.repeat(20));
  g(['add', '-A']);
  g(['commit', '-qm', 'add src file']);
  const moved = g(['rev-parse', 'HEAD']);
  g(['mv', 'src/moved.js', 'docs/moved.js']);
  g(['commit', '-qm', 'move it out of src']);
  markStepBase(p.root, moved, run);
  assert.ok(!(await runVerify(ctx, { stage: 'merge', record: false })).skipped.some((s) => s.name === 'ui'), 'a file moved out of src/ still runs the src/ check');
  markStepBase(p.root, began, run);
  clearStepBase(p.root);
  assert.deepEqual((await runVerify(ctx, { stage: 'merge', record: false })).skipped, [], 'no step running: in full');
  markStepBase(p.root, began, 2 ** 22 + 999);
  assert.deepEqual((await runVerify(ctx, { stage: 'merge', record: false })).skipped, [], 'a step whose run is gone (a crash left the mark) narrows nothing');
  for (const bad of ['HEAD', 'deadbeef'.repeat(5), `${began}; rm -rf /`]) {
    markStepBase(p.root, bad, run);
    assert.deepEqual((await runVerify(ctx, { stage: 'merge', record: false })).skipped, [], `a base that is not a commit behind HEAD (${bad.slice(0, 12)}) narrows nothing`);
  }
  if (was === undefined) delete process.env.WOLOLO_AGENT;
  else process.env.WOLOLO_AGENT = was;
  rmSync(p.root, { recursive: true, force: true });
});

test("a check an agent's narrowed gate ran and passed is reused by the gate that lands the step", async () => {
  // mechlore: every check had paths, so an agent's pass was remembered under its step base and the landing
  // gate (no base) ran all of them again: 9 minutes, right after a green gate on the same tree
  const { markStepBase, clearStepBase } = await import('../src/features/verify/blast.js');
  const p = project();
  const g = (/** @type {string[]} */ a) => spawnSync('git', a, { cwd: p.root, encoding: 'utf8' }).stdout.trim();
  const began = g(['rev-parse', 'HEAD']);
  mkdirSync(join(p.root, 'src'));
  writeFileSync(join(p.root, 'src', 'a.js'), 'x\n');
  const count = join(mkdtempSync(join(tmpdir(), 'wololo-count-')), 'n');
  writeFileSync(count, '');
  const ctx = withSteps(p.ctx(), [{ name: 'ui', run: `node -e "require('fs').appendFileSync(process.argv[1], 'x')" "${count}"`, paths: ['src/**'] }]);
  const was = process.env.WOLOLO_AGENT;
  process.env.WOLOLO_AGENT = '1';
  markStepBase(p.root, began, process.ppid);
  await runVerify(ctx, { record: false });
  delete process.env.WOLOLO_AGENT;
  clearStepBase(p.root);
  const landing = await runVerify(ctx, { record: false });
  assert.equal(readFileSync(count, 'utf8').length, 1, 'not run a second time on the same tree');
  assert.ok(landing.results[0].cached, 'the landing gate reports the pass it reused');
  if (was !== undefined) process.env.WOLOLO_AGENT = was;
  rmSync(p.root, { recursive: true, force: true });
});

test('a check that passed on a tree is not run again on that tree; a change or naming it runs it', async () => {
  const p = project();
  const count = join(mkdtempSync(join(tmpdir(), 'wololo-count-')), 'n');
  writeFileSync(count, '');
  const ctx = withSteps(p.ctx(), [{ name: 'once', run: `node -e "require('fs').appendFileSync(process.argv[1], 'x')" "${count}"` }]);
  const runs = () => readFileSync(count, 'utf8').length;
  await runVerify(ctx, { record: false });
  const again = await runVerify(ctx, { record: false });
  assert.equal(runs(), 1, 'the same tree: not run again');
  assert.ok(again.ok && again.results[0].cached, 'and reported as a remembered pass');
  await runVerify(ctx, { steps: ['once'], record: false });
  assert.equal(runs(), 2, 'naming it runs it');
  p.w('verify.mjs', 'process.exit(0);\n');
  await runVerify(ctx, { record: false });
  assert.equal(runs(), 3, 'uncommitted changes: run');
  p.w('new.txt', 'untracked\n');
  await runVerify(ctx, { record: false });
  assert.equal(runs(), 4, 'a new untracked file is a change too');
  await runVerify(ctx, { record: false });
  assert.equal(runs(), 4, 'the same uncommitted work: not run again');
  spawnSync('git', ['add', '-A'], { cwd: p.root });
  spawnSync('git', ['commit', '-qm', 'change'], { cwd: p.root });
  await runVerify(ctx, { record: false });
  assert.equal(runs(), 4, 'committing the work it passed on: not run again (the autopilot commits what agents leave)');
  p.w('verify.mjs', 'process.exit(0); // again\n');
  spawnSync('git', ['commit', '-qam', 'change again'], { cwd: p.root });
  await runVerify(ctx, { record: false });
  assert.equal(runs(), 5, 'a new tree: run');
  const failing = withSteps(p.ctx(), [{ name: 'red', run: FAIL }]);
  await runVerify(failing, { record: false });
  assert.equal((await runVerify(failing, { record: false })).results[0].cached, undefined, 'a failure is never remembered');
  rmSync(p.root, { recursive: true, force: true });
});

test('the gate records how long it took and which checks it reused, so a repeated gate can be told from a slow one', async () => {
  const { runGate } = await import('../src/features/gate/command.js');
  const p = project();
  const ctx = withSteps(p.ctx(), [{ name: 'quick', run: 'node -e "0"' }]);
  await runGate(ctx);
  await runGate(ctx);
  const gates = readFileSync(join(p.root, '.wololo', 'state', 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((e) => e.type === 'gate');
  assert.equal(gates.length, 2);
  assert.ok(gates.every((g) => typeof g.ms === 'number'), 'each gate says how long it took');
  assert.equal(typeof gates[0].steps.quick, 'number', 'the first run timed the check');
  assert.equal(gates[1].steps.quick, 'cached', 'the second reused it');
  rmSync(p.root, { recursive: true, force: true });
});

test('narrowing a check to a blast radius weakens the gate (a human approves); widening it back does not', () => {
  const p = project();
  const full = contractOf(withSteps(p.ctx(), [{ name: 't', run: 'npm test' }]));
  const narrow = contractOf(withSteps(p.ctx(), [{ name: 't', run: 'npm test', related: 'npx vitest run --changed {{base}}' }]));
  assert.match(compare(full, narrow).weakened.join('\n'), /verify step "t" was changed/);
  assert.deepEqual(compare(narrow, full).weakened, []);
  rmSync(p.root, { recursive: true, force: true });
});
