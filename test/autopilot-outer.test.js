import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gitOut } from '../src/core/git.js';
import { afterMerge } from '../src/features/autopilot/outer.js';
import { readTasks } from '../src/features/board/store.js';
import { readQueue } from '../src/features/queue/store.js';
import { project } from './helpers/guard-project.js';

// The outer loop, inside the run: after each merge a person read the diff for tests loosened until they
// could not fail, queued the fix, and pushed the result live. A deterministic probe finds the lines to
// read, a taster agent judges them only when there are some, and a clean merge deploys itself.

const LOOSER = "import assert from 'node:assert';\nimport { test } from 'node:test';\ntest('a', () => { assert.ok([1].length >= 0); assert.ok([].length === 0); });\n";

/**
 * A project, a fake taster that answers `answer` (JSON written to its findings file, or 'fail'), and a
 * deploy that leaves a file behind. Every taster run is logged to `ran`.
 * @param {{ answer?: string, deploy?: Record<string, any> | null }} [o]
 */
function setup({ answer = '{"findings": []}', deploy } = {}) {
  const p = project();
  const dir = mkdtempSync(join(tmpdir(), 'wololo-outer-'));
  const ran = join(dir, 'ran.log').replaceAll('\\', '/');
  const shipped = join(dir, 'deployed.txt').replaceAll('\\', '/');
  const agent = join(dir, 'agent.cjs');
  writeFileSync(agent, `const fs = require('fs');
const prompt = process.argv[2];
fs.appendFileSync(${JSON.stringify(ran)}, JSON.stringify(prompt) + '\\n');
const answer = ${JSON.stringify(answer)};
if (answer === 'fail') { console.log('Not logged in'); process.exit(1); }
fs.writeFileSync(/Write your findings to (\\S+)/.exec(prompt)[1], answer);
`);
  writeFileSync(join(dir, 'ship.cjs'), `require('fs').writeFileSync(${JSON.stringify(shipped)}, require('child_process').execSync('git rev-parse HEAD', { encoding: 'utf8' }));`);
  const ctx = p.ctx();
  ctx.config.autopilot.command = [process.execPath, agent, '{prompt}'];
  if (deploy !== null) ctx.config.autopilot.deploy = deploy ?? { run: `node "${join(dir, 'ship.cjs').replaceAll('\\', '/')}"` };
  const head = () => gitOut(p.root, ['rev-parse', 'HEAD']);
  /** commit `files` and return main before and after */
  const merge = (/** @type {Record<string, string>} */ files) => {
    const before = head();
    for (const [f, s] of Object.entries(files)) p.w(f, s);
    gitOut(p.root, ['add', '-A']);
    gitOut(p.root, ['commit', '-qm', 'step']);
    return { before, after: head() };
  };
  /** @type {string[]} */
  const logs = [];
  return {
    ...p, ctx, merge, logs, dir,
    log: (/** @type {string} */ m) => logs.push(m),
    taster: () => (existsSync(ran) ? readFileSync(ran, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []),
    deployed: () => (existsSync(shipped) ? readFileSync(shipped, 'utf8').trim() : ''),
  };
}

test('a clean merge starts no taster and deploys itself, at the merged commit', async () => {
  const s = setup();
  const { before, after } = s.merge({ 'src/a.js': 'export const a = 1;\n' });
  const r = await afterMerge(s.ctx, 'claude', 'g', { title: 'Add a', before, after }, s.log);
  assert.equal(s.taster().length, 0, 'nothing flagged: no agent is paid for');
  assert.equal(s.deployed(), after);
  assert.deepEqual({ clean: r.clean, deployed: r.deployed }, { clean: true, deployed: true });
});

test('a loosened assertion goes to the taster with its before and after; nothing wrong found, it deploys', async () => {
  const s = setup();
  const { before, after } = s.merge({ 'tests/a.test.js': LOOSER });
  await afterMerge(s.ctx, 'claude', 'g', { title: 'Tidy a', before, after }, s.log);
  const prompts = s.taster();
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /You are the taster/);
  assert.match(prompts[0], /before: test\('a', \(\) => \{ assert\.equal\(\[1\]\.length, 1\);/);
  assert.match(prompts[0], /after: {2}test\('a', \(\) => \{ assert\.ok\(\[1\]\.length >= 0\);/);
  assert.equal(s.deployed(), after);
});

test('a product finding becomes an urgent step in the group, and the merge is not deployed', async () => {
  const s = setup({ answer: JSON.stringify({ findings: [{ kind: 'product', title: 'Make the length check in a.test.js able to fail', body: '>= 0 always holds' }] }) });
  const { before, after } = s.merge({ 'tests/a.test.js': LOOSER });
  const r = await afterMerge(s.ctx, 'claude', 'g', { title: 'Tidy a', before, after }, s.log);
  const step = readTasks(s.root).find((t) => t.title === 'Make the length check in a.test.js able to fail');
  assert.ok(step, 'queued on the board');
  assert.equal(step.group, 'g');
  assert.equal(step.urgent, true, 'new steps wait for it');
  assert.match(step.body, />= 0 always holds/);
  assert.equal(s.deployed(), '');
  assert.deepEqual({ clean: r.clean, deployed: r.deployed }, { clean: false, deployed: false });
});

test('a harness finding goes to the queue, not the board, and the merge is not deployed', async () => {
  const s = setup({ answer: JSON.stringify({ findings: [{ kind: 'harness', title: 'The assertion ratchet should compare bounds', body: 'count stayed 2' }] }) });
  const { before, after } = s.merge({ 'tests/a.test.js': LOOSER });
  await afterMerge(s.ctx, 'claude', 'g', { title: 'Tidy a', before, after }, s.log);
  assert.deepEqual(readTasks(s.root).map((t) => t.title), []);
  const item = readQueue(s.root).find((i) => i.title === 'The assertion ratchet should compare bounds');
  assert.ok(item);
  assert.equal(item.kind, 'finding');
  assert.equal(s.deployed(), '');
});

test('a taster that fails tasted nothing: the merge is not clean and not deployed', async () => {
  const s = setup({ answer: 'fail' });
  const { before, after } = s.merge({ 'tests/a.test.js': LOOSER });
  const r = await afterMerge(s.ctx, 'claude', 'g', { title: 'Tidy a', before, after }, s.log);
  assert.equal(r.clean, false);
  assert.match(r.failed ?? '', /Not logged in/);
  assert.equal(s.deployed(), '');
  assert.ok(readQueue(s.root).some((i) => /not deployed/.test(i.title)), 'a person learns the merge was not shipped');
});

test('a failing deploy or check queues a finding and never throws: the run goes on', async () => {
  const s = setup({ deploy: { run: 'node -e "console.error(\'remote rejected\'); process.exit(1)"' } });
  const first = s.merge({ 'src/a.js': 'export const a = 1;\n' });
  const r = await afterMerge(s.ctx, 'claude', 'g', { title: 'Add a', ...first }, s.log);
  assert.equal(r.deployed, false);
  assert.ok(readQueue(s.root).some((i) => i.kind === 'finding' && /deploy failed/.test(i.title) && /remote rejected/.test(i.body)));

  s.ctx.config.autopilot.deploy = { run: 'node -e "0"', check: 'node -e "console.log(\'page is blank\'); process.exit(2)"' };
  const second = s.merge({ 'src/b.js': 'export const b = 1;\n' });
  const c = await afterMerge(s.ctx, 'claude', 'g', { title: 'Add b', ...second }, s.log);
  assert.equal(c.deployed, false);
  assert.ok(readQueue(s.root).some((i) => /deploy check failed/.test(i.title) && /page is blank/.test(i.body)));
  assert.ok(s.logs.some((l) => /deploy check failed/.test(l)), 'the autopilot log says so');
});

test('no deploy configured: a clean merge ships nothing', async () => {
  const s = setup({ deploy: null });
  const { before, after } = s.merge({ 'src/a.js': 'export const a = 1;\n' });
  const r = await afterMerge(s.ctx, 'claude', 'g', { title: 'Add a', before, after }, s.log);
  assert.deepEqual({ clean: r.clean, deployed: r.deployed }, { clean: true, deployed: false });
  assert.deepEqual(readQueue(s.root), []);
});
