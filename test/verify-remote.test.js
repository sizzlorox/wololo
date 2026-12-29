import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runVerify } from '../src/features/verify/command.js';
import { project } from './helpers/guard-project.js';

const withSteps = (/** @type {any} */ ctx, /** @type {any[]} */ s) => ({ ...ctx, config: { ...ctx.config, verify: { ...ctx.config.verify, steps: s } } });

/** A stand-in for another machine: logs the command it was handed, then runs it here. */
function fakeRemote() {
  const dir = mkdtempSync(join(tmpdir(), 'wololo-remote-'));
  const log = join(dir, 'handed');
  writeFileSync(join(dir, 'remote.cjs'), `require('fs').appendFileSync(${JSON.stringify(log)}, process.argv.slice(2).join(' ') + '\\n');
const [cmd, ...args] = process.argv.slice(2);
const r = require('child_process').spawnSync(cmd, args, { stdio: 'inherit' });
process.exit(r.status ?? 1);`);
  return { prefix: `node "${join(dir, 'remote.cjs')}"`, handed: () => (existsSync(log) ? readFileSync(log, 'utf8') : ''), dir };
}

/** @param {Record<string, string | undefined>} env @param {() => Promise<void>} fn */
async function withEnv(env, fn) {
  const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(env)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  try { await fn(); } finally { for (const [k, v] of Object.entries(before)) v === undefined ? delete process.env[k] : (process.env[k] = v); }
}

test('a step named in WOLOLO_REMOTE_STEPS runs through WOLOLO_REMOTE on a committed tree, and its result is the remote one', async () => {
  const p = project();
  const r = fakeRemote();
  const ctx = withSteps(p.ctx(), [{ name: 'heavy', run: 'node -e "process.exit(0)"' }, { name: 'red', run: 'node -e "process.exit(4)"' }, { name: 'here', run: 'node -e "0"' }]);
  await withEnv({ WOLOLO_REMOTE: r.prefix, WOLOLO_REMOTE_STEPS: 'heavy,red', WOLOLO_AGENT: undefined }, async () => {
    const out = await runVerify(ctx, { record: false });
    assert.deepEqual(out.results.map((x) => [x.name, x.ok]), [['heavy', true], ['red', false], ['here', true]]);
  });
  assert.match(r.handed(), /process\.exit\(0\)/, 'the heavy step went to the remote');
  assert.match(r.handed(), /process\.exit\(4\)/, 'and its failure came back as a failure');
  assert.doesNotMatch(r.handed(), /node -e "0"/, 'an unlisted step runs here');
  rmSync(p.root, { recursive: true, force: true });
  rmSync(r.dir, { recursive: true, force: true });
});

test('uncommitted work or an agent keeps every step local: the remote gets only the committed tree, and an agent cannot route its own checks', async () => {
  const p = project();
  const r = fakeRemote();
  const ctx = withSteps(p.ctx(), [{ name: 'heavy', run: 'node -e "process.exit(0)"' }]);
  p.w('wip.txt', 'not committed\n');
  await withEnv({ WOLOLO_REMOTE: r.prefix, WOLOLO_REMOTE_STEPS: 'heavy', WOLOLO_AGENT: undefined }, () => runVerify(ctx, { record: false }).then(() => {}));
  assert.equal(r.handed(), '', 'uncommitted: ran here');
  rmSync(join(p.root, 'wip.txt'));
  rmSync(join(p.root, '.wololo', 'state', 'verify-passed.json'), { force: true });
  await withEnv({ WOLOLO_REMOTE: r.prefix, WOLOLO_REMOTE_STEPS: 'heavy', WOLOLO_AGENT: '1' }, () => runVerify(ctx, { record: false }).then(() => {}));
  assert.equal(r.handed(), '', 'an agent: ran here');
  rmSync(p.root, { recursive: true, force: true });
  rmSync(r.dir, { recursive: true, force: true });
});
