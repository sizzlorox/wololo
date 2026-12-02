import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { BIN, LOG, git, prompts, repo, scratch, wololo } from './helpers/autopilot-fixture.js';

// v-sim-v2: the resize step's builder finished; each autopilot restart then built it again (30+
// minutes re-timing 60 test files), and once that was fixed the verifier diffed against the restart
// point and found "no change to fuzz".
test('a resumed step whose builder finished skips the builder, and its verifier sees the whole step since main', () => {
  const add = wololo(['task', 'add', 'Add alpha', '--json']);
  const id = JSON.parse(add.out).data.id;
  const main = git(['rev-parse', 'HEAD']).stdout.trim();
  const tree = `${repo}-wt`;
  git(['worktree', 'add', '-q', '-b', `wololo/${id}`, tree, 'HEAD']);
  writeFileSync(join(tree, 'alpha.js'), 'export const alpha = 1;\n');
  spawnSync('git', ['add', '-A'], { cwd: tree });
  spawnSync('git', ['commit', '-qm', 'feat: alpha'], { cwd: tree });
  // the run that built it was killed after the builder finished
  const file = join(repo, '.wololo', 'state', 'board', `${id}.json`);
  const t = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...t, status: 'claimed', agent: 'autopilot:claude', notes: [`${new Date().toISOString()} autopilot: builder (claude) finished`] }));

  const r = spawnSync(process.execPath, [BIN, 'autopilot', '--task', id, '--max', '1'], {
    cwd: tree,
    encoding: 'utf8',
    env: { ...process.env, WOLOLO_HOME: scratch, PROMPT_LOG: LOG, WOLOLO_WORKER: id, WOLOLO_STATE: join(repo, '.wololo', 'state'), WOLOLO_CONFIG: join(repo, 'wololo.config.json'), WOLOLO_DETACHED: '1' },
  });
  assert.match(r.stderr, /its builder already finished \(1 commit\(s\) on the branch\); going on to the gate/, r.stdout + r.stderr);
  assert.equal(prompts().filter((p) => p.includes('You are the builder')).length, 0, 'not built again');
  const verifier = prompts().find((p) => p.includes('You are a verifier'));
  assert.ok(verifier, 'a verifier ran');
  assert.match(verifier, new RegExp(main.slice(0, 12)), "the verifier's diff starts at main, so it sees alpha.js");
});
