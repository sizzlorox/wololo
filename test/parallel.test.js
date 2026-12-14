import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { readEvents } from '../src/core/state.js';
import { overlaps, pickReady } from '../src/features/autopilot/parallel.js';
import { messages } from '../src/features/board/inbox.js';
import { readTasks } from '../src/features/board/store.js';
import { git, prompts, repo, scratch, setup, wololo } from './helpers/autopilot-fixture.js';

/** @param {string} id @param {string} status @param {Record<string, any>} [more] */
const t = (id, status, more = {}) => /** @type {any} */ ({ id, title: id, status, seq: Number(id.replace(/\D/g, '')) || 0, touches: [`src/${id}/`], deps: [], ...more });

test('overlaps: dirs contain files, globs compare by their fixed prefix, undeclared areas overlap everything', () => {
  assert.equal(overlaps(['src/time/'], ['src/time/mod.rs']), true);
  assert.equal(overlaps(['src/time/'], ['src/weather/']), false);
  assert.equal(overlaps(['src/**/*.rs'], ['src/time/']), true);
  assert.equal(overlaps(['Cargo.toml'], ['Cargo.toml']), true);
  assert.equal(overlaps([], ['src/a/']), true, 'a step that did not say what it touches runs alone');
});

test('pickReady: deps landed and merged, no overlap with running or unmerged work, up to the worker limit, in plan order', () => {
  const plan = [t('a1', 'done'), t('b2', 'todo', { deps: ['a1'] }), t('c3', 'todo'), t('d4', 'todo', { deps: ['b2'] }), t('e5', 'todo', { touches: ['src/c3/x.rs'] })];
  assert.deepEqual(pickReady(plan, { running: [], unmerged: [], workers: 3 }).map((x) => x.id), ['b2', 'c3'], 'd4 waits for b2; e5 overlaps c3, which goes first');
  assert.deepEqual(pickReady(plan, { running: [], unmerged: ['a1'], workers: 3 }).map((x) => x.id), ['c3'], 'a dep that landed but is not merged yet is not met');
  assert.deepEqual(pickReady(plan, { running: ['c3'], unmerged: [], workers: 3 }).map((x) => x.id), ['b2'], 'running work is not picked again and blocks overlapping steps');
  assert.deepEqual(pickReady(plan, { running: [], unmerged: [], workers: 1 }).map((x) => x.id), ['b2']);
  assert.deepEqual(pickReady(plan, { running: ['c3', 'b2'], unmerged: [], workers: 2 }), [], 'workers all busy');
});

test('pickReady: a split step counts as landed only when all its parts landed; blocked steps hold only their dependents', () => {
  const plan = [t('a1', 'done', { splitInto: ['a1-s1', 'a1-s2'] }), t('a1-s1', 'done', { seq: 1.1 }), t('a1-s2', 'todo', { deps: ['a1-s1'], seq: 1.2 }), t('b2', 'todo', { deps: ['a1'] }), t('c3', 'blocked'), t('d4', 'todo', { deps: ['c3'] }), t('e5', 'todo')];
  assert.deepEqual(pickReady(plan, { running: [], unmerged: [], workers: 4 }).map((x) => x.id), ['a1-s2', 'e5']);
});

test('pickReady: an urgent step (main is red) that must wait for running work is not overtaken by new steps', () => {
  // v-sim-v2 run 36: the "make main green again" step declared no areas, so it waited for a free slot
  // while feature steps kept starting past it and landing on the red branch
  const plan = [t('fix', 'todo', { seq: 0, touches: [], urgent: true }), t('a1', 'claimed', { agent: 'autopilot:claude' }), t('b2', 'todo'), t('c3', 'todo')];
  assert.deepEqual(pickReady(plan, { running: ['a1'], unmerged: [], workers: 3 }), [], 'running work drains; nothing new starts');
  assert.deepEqual(pickReady(plan.filter((x) => x.id !== 'a1'), { running: [], unmerged: [], workers: 3 }).map((x) => x.id), ['fix'], 'then it runs (alone: it may touch anything)');
  const plain = [t('x', 'todo', { seq: 0, touches: [] }), t('a1', 'claimed', { agent: 'autopilot:claude' }), t('b2', 'todo')];
  assert.deepEqual(pickReady(plain, { running: ['a1'], unmerged: [], workers: 3 }).map((x) => x.id), ['b2'], 'an ordinary step that must wait does not hold others');
});

test('pickReady: a step a crashed run left claimed is resumed; one an outside agent claimed is left alone', () => {
  const plan = [t('a1', 'claimed', { agent: 'autopilot:omp' }), t('b2', 'claimed', { agent: 'alice' })];
  assert.deepEqual(pickReady(plan, { running: [], unmerged: [], workers: 4 }).map((x) => x.id), ['a1']);
});

test('a parallel run: independent steps build at once in worktrees, a dependent step waits for both to merge, and a merger agent reconciles a conflict', async () => {
  // Planner: alpha and beta are independent; gamma needs both. one/two both write shared.txt but
  // (wrongly) declare separate files, so they run together and conflict when the second merges.
  writeFileSync(join(scratch, 'agent.cjs'), String.raw`
const fs = require('node:fs');
const { execSync } = require('node:child_process');
const prompt = process.argv[2];
fs.appendFileSync(process.env.PROMPT_LOG, JSON.stringify(prompt) + '\n');
const commit = (m) => execSync('git add -A && git commit -qm "' + m + '"');
const stamp = (s) => fs.appendFileSync(${JSON.stringify(join(scratch, 'timeline.log'))}, s + ' ' + Date.now() + '\n');
if (prompt.includes('You are the planner')) {
  const path = /Write the plan to (\S+)/.exec(prompt)[1];
  fs.writeFileSync(path, JSON.stringify({ tasks: [
    { title: 'Add alpha', body: 'alpha', deps: [], touches: ['alpha.js'] },
    { title: 'Add beta', body: 'beta', deps: [], touches: ['beta.js'] },
    { title: 'Add gamma', body: 'gamma', deps: [1, 2], touches: ['gamma.js'] },
    { title: 'Write shared one', body: 'one', deps: [3], touches: ['one.js'] },
    { title: 'Write shared two', body: 'two', deps: [3], touches: ['two.js'] },
  ] }));
} else if (prompt.includes('You are the merger')) {
  const text = fs.readFileSync('shared.txt', 'utf8');
  fs.writeFileSync('shared.txt', text.split('\n').filter((l) => !/^(<<<<<<<|=======|>>>>>>>)/.test(l)).join('\n'));
  execSync('git add -A && git commit -q --no-edit');
} else if (prompt.includes('You are the builder')) {
  const goal = prompt.split('Implement this feature:')[1];
  const m = /(Add|Write shared) (\w+)/.exec(goal);
  stamp('start ' + m[2]);
  // alpha and beta wait for each other (up to 20s): a fixed sleep failed under load, when the second
  // worker took longer than the sleep to start. Serial runs still wait out the 20s and fail the overlap check.
  const other = { alpha: 'beta', beta: 'alpha' }[m[2]];
  const log = ${JSON.stringify(join(scratch, 'timeline.log'))};
  for (let end = Date.now() + 60000; other && Date.now() < end && !fs.readFileSync(log, 'utf8').includes('start ' + other + ' '); ) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
  if (m[1] === 'Add') fs.writeFileSync(m[2] + '.js', 'export const ' + m[2] + ' = 1;\n');
  else fs.writeFileSync('shared.txt', 'from ' + m[2] + '\n');
  stamp('end ' + m[2]);
  commit('feat: ' + m[2]);
}
`);
  setup({ workers: 2, gapRounds: 0, verifiers: 0 });
  const r = wololo(['autopilot', '--goal', 'build the things', '--plan']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /5\/5 step\(s\) landed .*\(2 workers\)/);

  // everything is on main
  for (const f of ['alpha.js', 'beta.js', 'gamma.js']) assert.ok(existsSync(join(repo, f)), `${f} merged`);
  const shared = readFileSync(join(repo, 'shared.txt'), 'utf8');
  assert.match(shared, /from one/);
  assert.match(shared, /from two/, 'the merger kept both sides');

  // alpha and beta ran at the same time; gamma started after both ended
  const at = Object.fromEntries(readFileSync(join(scratch, 'timeline.log'), 'utf8').trim().split('\n').map((l) => [l.split(' ').slice(0, 2).join(' '), Number(l.split(' ')[2])]));
  assert.ok(at['start beta'] < at['end alpha'] && at['start alpha'] < at['end beta'], 'alpha and beta overlapped');
  assert.ok(at['start gamma'] > Math.max(at['end alpha'], at['end beta']), 'gamma waited for its deps');

  // workers knew about each other; the conflict went through a merger; merges were announced
  assert.ok(prompts().some((p) => p.includes('Being built right now by other agents')), 'a builder was told what its siblings build');
  assert.ok(prompts().some((p) => p.includes('You are the merger') && p.includes('shared.txt')), 'a merger saw the conflicting file');
  const merges = readEvents(repo, 'merge');
  assert.equal(merges.filter((e) => e.ok).length, 5);
  assert.ok(merges.some((e) => e.attempts === 2), 'one merge needed a second attempt');
  const group = readTasks(repo)[0].group;
  assert.ok(messages(repo, group).some((m) => /is merged into/.test(m.text)));

  // cleaned up: no worktrees or branches left
  assert.equal(git(['worktree', 'list']).stdout.trim().split('\n').length, 1);
  assert.equal(git(['branch', '--list', 'wololo/*']).stdout.trim(), '');
  assert.ok(!existsSync(join(dirname(repo), `.${basename(repo)}-wololo-worktrees`, `${group}-01`)));
});

test('a merge whose combined result fails the gate is undone on main, fixed by a merger in the worktree, then merged', () => {
  writeFileSync(join(scratch, 'agent.cjs'), String.raw`
const fs = require('node:fs');
const { execSync } = require('node:child_process');
const prompt = process.argv[2];
fs.appendFileSync(process.env.PROMPT_LOG, JSON.stringify(prompt) + '\n');
if (prompt.includes('You are the planner')) {
  const path = /Write the plan to (\S+)/.exec(prompt)[1];
  fs.writeFileSync(path, JSON.stringify({ tasks: [{ title: 'Add a', body: 'a', deps: [], touches: ['a.flag'] }, { title: 'Add b', body: 'b', deps: [], touches: ['b.flag'] }] }));
} else if (prompt.includes('You are the merger')) {
  fs.writeFileSync('fixed', 'both flags work together\n');
  execSync('git add -A && git commit -qm "fix: a and b together"');
} else if (prompt.includes('You are the builder')) {
  const m = /Add (\w+)/.exec(prompt.split('Implement this feature:')[1]);
  fs.writeFileSync(m[1] + '.flag', '1\n');
  execSync('git add -A && git commit -qm "feat: ' + m[1] + '"');
}
`);
  // the test step fails when both flags exist without the fix: each step alone is green. It also notes
  // whether the branch itself holds that failing merge while the gate runs (v-sim-v2: workers merged the
  // branch mid-gate and took a merge that was then undone)
  const seen = join(scratch, 'branch-during-gate.log');
  writeFileSync(seen, '');
  writeFileSync(
    join(repo, 'check.cjs'),
    `const f = require('fs'); const { spawnSync } = require('child_process');
const failing = f.existsSync('a.flag') && f.existsSync('b.flag') && !f.existsSync('fixed');
const onBranch = spawnSync('git', ['symbolic-ref', '-q', 'HEAD']).status === 0;
f.appendFileSync(${JSON.stringify(seen)}, (failing && onBranch ? 'BRANCH HOLDS FAILING MERGE' : 'ok') + '\\n');
process.exit(failing ? 1 : 0);
`,
  );
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'demo', scripts: { test: 'node check.cjs' } }));
  setup({ workers: 2, gapRounds: 0, verifiers: 0 });
  const r = wololo(['autopilot', '--goal', 'flags', '--plan']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.doesNotMatch(readFileSync(seen, 'utf8'), /BRANCH HOLDS FAILING MERGE/, 'the branch only moves to a merge once its gate is green');
  assert.notEqual(git(['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim(), 'HEAD', 'the checkout is back on its branch, not left detached');
  for (const f of ['a.flag', 'b.flag', 'fixed']) assert.ok(existsSync(join(repo, f)), `${f} on main`);
  assert.ok(prompts().some((p) => p.includes('You are the merger') && p.includes('fails the gate')), 'the merger was told the merged result fails the gate');
  assert.equal(git(['status', '--porcelain', '--untracked-files=no']).stdout.trim(), '', 'main is clean');
  assert.match(git(['log', '--format=%s']).stdout, /fix: a and b together/);
});

test('a check main already fails is not the step\'s fault: the merge lands without a merger, and main is marked red', () => {
  // v-sim-v2: the full suite hung on main, so every merge gate failed on it and woke a merger agent
  writeFileSync(join(scratch, 'agent.cjs'), String.raw`
const fs = require('node:fs');
const { execSync } = require('node:child_process');
const prompt = process.argv[2];
fs.appendFileSync(process.env.PROMPT_LOG, JSON.stringify(prompt) + '\n');
if (prompt.includes('You are the planner')) {
  const path = /Write the plan to (\S+)/.exec(prompt)[1];
  fs.writeFileSync(path, JSON.stringify({ tasks: [{ title: 'Add a', body: 'a', deps: [], touches: ['a.flag'] }] }));
} else if (prompt.includes('You are the builder')) {
  fs.writeFileSync('a.flag', '1\n');
  execSync('git add -A && git commit -qm "feat: a"');
}
`);
  writeFileSync(join(repo, 'broken'), 'main is red before any step\n');
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'demo', scripts: { test: `node -e "process.exit(require('fs').existsSync('broken')?1:0)"` } }));
  setup({ workers: 2, gapRounds: 0, verifiers: 0 }, { verify: { steps: [{ name: 'unit', run: 'node -e "0"' }, { name: 'test', run: 'npm test', when: 'merge' }] } });
  // v-sim-v2 lost its rubric (and any new file not yet committed) every time a merge was undone
  writeFileSync(join(repo, 'notes.md'), 'mine, not committed yet\n');
  const r = wololo(['autopilot', '--goal', 'flags', '--plan']);
  assert.ok(existsSync(join(repo, 'notes.md')), 'undoing a merge leaves files the person has not committed');
  assert.ok(existsSync(join(repo, 'a.flag')), `a.flag merged into main\n${r.out}${r.err}`);
  assert.ok(!prompts().some((p) => p.includes('You are the merger')), 'no merger for a failure main already had');
  assert.match(r.out + r.err, /already failed on .* before this merge/);
  assert.ok(readFileSync(join(repo, '.wololo', 'state', 'main-red.json'), 'utf8').includes('"test"'));
});

test("a worker's agent has wololo's hooks in its worktree, even when the generated files were never committed", () => {
  // v-sim-v2 switched to Claude and its .claude/ stayed uncommitted: worktrees (made from the last
  // commit) had no hooks, so worker agents ran without rule checks, stop checks or the shell guard
  writeFileSync(join(scratch, 'agent.cjs'), String.raw`
const fs = require('node:fs');
const { execSync } = require('node:child_process');
const prompt = process.argv[2];
fs.appendFileSync(process.env.PROMPT_LOG, JSON.stringify(prompt) + '\n');
if (prompt.includes('You are the planner')) {
  fs.writeFileSync(/Write the plan to (\S+)/.exec(prompt)[1], JSON.stringify({ tasks: [{ title: 'Add a', body: 'a', deps: [], touches: ['a.js'] }] }));
} else if (prompt.includes('You are the builder')) {
  const s = fs.existsSync('.claude/settings.json') ? fs.readFileSync('.claude/settings.json', 'utf8') : '';
  fs.writeFileSync(${JSON.stringify(join(scratch, 'worker-saw.txt'))}, s.includes('hook claude pre-shell') && s.includes('hook claude stop') ? 'hooks' : 'none');
  fs.writeFileSync('a.js', 'export const a = 1;\n');
  execSync('git add a.js && git commit -qm "feat: a"');
}
`);
  setup({ workers: 2, gapRounds: 0, verifiers: 0 });
  // committed: omp only. Uncommitted in the main checkout: switched to claude, generated files never
  // committed. Workers must follow the main checkout's config, not the last commit's.
  const file = join(repo, 'wololo.config.json');
  const config = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...config, harnesses: ['omp'] }, null, 2));
  git(['rm', '-q', '--cached', '-r', '.claude', 'CLAUDE.md']);
  git(['add', 'wololo.config.json']);
  git(['commit', '-qm', 'omp only; generated files not committed']);
  writeFileSync(file, JSON.stringify({ ...config, harnesses: ['claude'] }, null, 2));
  assert.ok(existsSync(join(repo, '.claude', 'settings.json')), 'still on disk in the main checkout');
  const r = wololo(['autopilot', '--goal', 'a', '--plan']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(readFileSync(join(scratch, 'worker-saw.txt'), 'utf8'), 'hooks');
});

test('a plan made before parallel mode is annotated once with deps and touches, then built in parallel', async () => {
  const { writeTask } = await import('../src/features/board/store.js');
  writeFileSync(join(scratch, 'agent.cjs'), String.raw`
const fs = require('node:fs');
const { execSync } = require('node:child_process');
const prompt = process.argv[2];
fs.appendFileSync(process.env.PROMPT_LOG, JSON.stringify(prompt) + '\n');
const stamp = (s) => fs.appendFileSync(${JSON.stringify(join(scratch, 'timeline.log'))}, s + ' ' + Date.now() + '\n');
if (prompt.includes('You are the annotator')) {
  const path = /Write them to (\S+)/.exec(prompt)[1];
  fs.writeFileSync(path, JSON.stringify({ tasks: [
    { id: 'old-01', deps: [], touches: ['x.js'] },
    { id: 'old-02', deps: [], touches: ['y.js'] },
    { id: 'old-03', deps: ['old-01', 'old-02', 'old-03', 'nope'], touches: ['z.js'] },
  ] }));
} else if (prompt.includes('You are the builder')) {
  const m = /Make (\w)/.exec(prompt.split('Implement this feature:')[1]);
  stamp('start ' + m[1]);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1200);
  fs.writeFileSync(m[1] + '.js', '1\n');
  stamp('end ' + m[1]);
  execSync('git add -A && git commit -qm "feat: ' + m[1] + '"');
}
`);
  setup({ workers: 2, gapRounds: 0, verifiers: 0 });
  const now = new Date().toISOString();
  ['x', 'y', 'z'].forEach((n, i) => writeTask(repo, { id: `old-0${i + 1}`, title: `Make ${n}`, group: 'old', body: '', status: 'todo', queue: [], notes: [], seq: i + 1, goal: 'xyz', created: now, updated: now }));
  const r = wololo(['autopilot', '--group', 'old']);
  assert.equal(r.code, 0, r.out + r.err);
  const tasks = Object.fromEntries(readTasks(repo).map((t) => [t.id, t]));
  assert.deepEqual(tasks['old-01'].touches, ['x.js']);
  assert.deepEqual(tasks['old-03'].deps, ['old-01', 'old-02'], 'only earlier steps of the plan: no self, no unknown ids');
  const at = Object.fromEntries(readFileSync(join(scratch, 'timeline.log'), 'utf8').trim().split('\n').map((l) => [l.split(' ').slice(0, 2).join(' '), Number(l.split(' ')[2])]));
  assert.ok(at['start y'] < at['end x'] && at['start x'] < at['end y'], 'x and y built at once');
  assert.ok(at['start z'] > Math.max(at['end x'], at['end y']), 'z waited for both');
  assert.equal(prompts().filter((p) => p.includes('You are the annotator')).length, 1, 'annotated once');
});

test('waitReasons: each waiting step says what it waits for: an unmerged dep, or a file a running step shares', async () => {
  const { waitReasons, hotspot } = await import('../src/features/autopilot/parallel.js');
  /** @param {string} id @param {string} status @param {string[]} touches @param {string[]} [deps] */
  const s = (id, status, touches, deps = []) => /** @type {any} */ ({ id, title: `Step ${id}`, status, seq: Number(id), touches, deps });
  const plan = [s('29', 'claimed', ['src/sim/settlement.ts', 'src/sim/villager.ts']), s('30', 'todo', ['src/sim/settlement.ts', 'src/sim/mind.ts'], ['29']), s('34', 'todo', ['src/sim/settlement.ts', 'src/sim/lifecycle.ts']), s('40', 'todo', ['src/ui/hud.ts'])];
  const why = waitReasons(plan, { running: ['29'], unmerged: [], workers: 5 });
  assert.equal(why['30'], 'needs Step 29 merged');
  assert.equal(why['34'], 'shares src/sim/settlement.ts with Step 29 (running)');
  assert.equal(why['40'], undefined, 'nothing holds it: it will start');
  assert.equal(why['29'], undefined, 'running steps do not wait');

  assert.deepEqual(hotspot(plan), { file: 'src/sim/settlement.ts', steps: 3 }, 'one file most open steps change');
  assert.equal(hotspot(plan.slice(2)), undefined, 'no file shared by most steps');
});

test('seam: a hotspot file gets one registry step first; the steps that changed it depend on it and are re-annotated once it lands', async () => {
  const { addSeam, afterSeam } = await import('../src/features/autopilot/seam.js');
  const { writeTask } = await import('../src/features/board/store.js');
  setup();
  const now = new Date().toISOString();
  const mk = (/** @type {string} */ n, /** @type {string[]} */ touches, /** @type {string[]} */ deps = []) => writeTask(repo, { id: `g-${n}`, title: `Wire ${n}`, group: 'g', body: '', status: 'todo', queue: [], notes: [], seq: Number(n), deps, touches, created: now, updated: now });
  mk('1', ['src/tick.ts', 'src/needs.ts']);
  mk('2', ['src/tick.ts', 'src/mind.ts'], ['g-1']);
  mk('3', ['src/tick.ts', 'src/path.ts'], ['g-1']);
  mk('4', ['src/ui.ts']);
  const seam = addSeam(repo, 'g');
  assert.ok(seam, 'a seam step was added');
  const all = () => Object.fromEntries(readTasks(repo).map((t) => [t.id, t]));
  const t = all();
  assert.deepEqual(t[seam.id].touches, ['src/tick.ts']);
  assert.ok((t[seam.id].seq ?? 1) < 1, 'it goes first');
  assert.match(t[seam.id].body, /registry/);
  for (const id of ['g-1', 'g-2', 'g-3']) assert.ok(t[id].deps?.includes(seam.id), `${id} waits for the seam`);
  assert.ok(!t['g-4']?.deps?.includes(seam.id), 'a step that never touched the file does not wait');
  assert.equal(addSeam(repo, 'g'), undefined, 'only once per file');

  writeTask(repo, { ...t[seam.id], status: 'done' });
  assert.equal(afterSeam(repo, 'g'), 3, 'the three steps are queued for re-annotation');
  const after = all();
  for (const id of ['g-1', 'g-2', 'g-3']) assert.deepEqual(after[id].touches, [], `${id} lists its files again, now that the registry exists`);
  assert.deepEqual(after['g-4'].touches, ['src/ui.ts']);
  assert.equal(afterSeam(repo, 'g'), 0, 'once');
});
