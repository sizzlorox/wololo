import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { COMPANIONS } from '../src/features/companions/registry.js';
import { installLatest, offerUpdates, updateAvailable } from '../src/features/companions/update.js';

/** A companion whose repo is a local git repo on main, and whose install copies install.txt somewhere. */
function fake() {
  const repo = mkdtempSync(join(tmpdir(), 'wololo-comp-repo-'));
  const target = join(mkdtempSync(join(tmpdir(), 'wololo-comp-out-')), 'installed.txt');
  const g = (/** @type {string[]} */ a) => spawnSync('git', a, { cwd: repo, encoding: 'utf8' }).stdout.trim();
  g(['init', '-q', '-b', 'main']);
  g(['config', 'user.email', 't@t']);
  g(['config', 'user.name', 't']);
  const commit = (/** @type {string} */ v) => {
    writeFileSync(join(repo, 'install.txt'), v);
    g(['add', '-A']);
    g(['commit', '-qm', v]);
    return g(['rev-parse', 'HEAD']);
  };
  const first = commit('v1');
  process.env.WOLOLO_HOME = mkdtempSync(join(tmpdir(), 'wololo-comp-home-'));
  COMPANIONS.fake = {
    repo,
    about: 'a test companion',
    installed: () => existsSync(target),
    install: (src) => (writeFileSync(target, readFileSync(join(src, 'install.txt'))), { ok: true, out: '' }),
  };
  return { target, first, commit, done: () => delete COMPANIONS.fake };
}

test('a companion not installed is never offered; installing it records the commit it came from', async () => {
  const f = fake();
  /** @type {string[]} */
  const said = [];
  // only the fake: the real companions on this machine are never installed or updated by a test
  await offerUpdates(/** @type {any} */ ({ prompt: async () => 'y' }), (l) => said.push(l), ['fake']);
  assert.deepEqual(said, [], 'not installed: wololo works without it, and says nothing');
  assert.equal(updateAvailable('fake'), undefined);
  const r = installLatest('fake');
  assert.equal(r.ok, true, r.details.join('\n'));
  assert.equal(r.summary, `fake installed at ${f.first.slice(0, 7)}`);
  assert.equal(readFileSync(f.target, 'utf8'), 'v1');
  assert.equal(updateAvailable('fake', true), undefined, 'current');
  f.done();
});

test("when a companion's main moves, autopilot asks: no keeps it, yes updates it; without a terminal it says how", async () => {
  const f = fake();
  installLatest('fake');
  const second = f.commit('v2');
  assert.deepEqual(updateAvailable('fake', true), [f.first, second]);
  /** @type {string[]} */
  const said = [];
  const log = (/** @type {string} */ l) => said.push(l);
  await offerUpdates(/** @type {any} */ ({}), log, ['fake']);
  assert.ok(said.includes(`fake has an update (${f.first.slice(0, 7)} → ${second.slice(0, 7)}): wololo companions update fake`), said.join('\n'));
  /** @type {string[]} */
  const asked = [];
  await offerUpdates(/** @type {any} */ ({ prompt: async (/** @type {string} */ q) => (asked.push(q), 'n') }), log, ['fake']);
  assert.match(asked.join('\n'), /fake has an update .*Update now\? \[y\/N\]/);
  assert.equal(readFileSync(f.target, 'utf8'), 'v1', 'no: left alone');
  await offerUpdates(/** @type {any} */ ({ prompt: async () => 'y' }), log, ['fake']);
  assert.equal(readFileSync(f.target, 'utf8'), 'v2', 'yes: updated');
  assert.equal(updateAvailable('fake', true), undefined);
  f.done();
});

test('a companion installed past the cached latest is not offered an "update" back to it: the cache is asked again', () => {
  // commissar built from its main by hand (fe8e0e6) while wololo's day-old cache still named the commit
  // before it (49b139b): the run said "commissar has an update (fe8e0e6 → 49b139b)", a downgrade
  const f = fake();
  installLatest('fake');
  assert.equal(updateAvailable('fake'), undefined, 'the cache now names the installed commit');
  const second = f.commit('v2');
  COMPANIONS.fake.builtFrom = () => second;
  assert.equal(updateAvailable('fake'), undefined, 'installed is main: no update, though the cache still had the old one');
  f.done();
});

test("a companion whose main was rewritten (force-pushed) still updates: wololo's own copy is reset, not pulled", () => {
  // commissar squashed its history to one commit; a cached checkout cannot fast-forward past that
  const f = fake();
  installLatest('fake');
  const repo = COMPANIONS.fake.repo;
  spawnSync('git', ['checkout', '-q', '--orphan', 'fresh'], { cwd: repo });
  spawnSync('git', ['commit', '-qm', 'squashed'], { cwd: repo });
  spawnSync('git', ['branch', '-q', '-M', 'main'], { cwd: repo });
  writeFileSync(join(repo, 'install.txt'), 'v3');
  spawnSync('git', ['commit', '-qam', 'v3'], { cwd: repo });
  const r = installLatest('fake');
  assert.equal(r.ok, true, r.details.join('\n'));
  assert.equal(readFileSync(f.target, 'utf8'), 'v3');
  f.done();
});
