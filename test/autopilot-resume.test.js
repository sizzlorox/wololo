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

// v-sim-v2, 2026-12-21: the animal step was blocked after its builder finished, then released. Its
// builder ran again with nothing left to change, and the verifier, diffing from the restart, blocked
// the step: "there is nothing to verify".
test('a released step built again with no new changes still gives its verifier the whole step since main', () => {
  const add = wololo(['task', 'add', 'Add alpha', '--json']);
  const id = JSON.parse(add.out).data.id;
  const main = git(['rev-parse', 'HEAD']).stdout.trim();
  const tree = `${repo}-wt`;
  git(['worktree', 'add', '-q', '-b', `wololo/${id}`, tree, 'HEAD']);
  writeFileSync(join(tree, 'alpha.js'), 'export const alpha = 1;\n');
  spawnSync('git', ['add', '-A'], { cwd: tree });
  spawnSync('git', ['commit', '-qm', 'feat: alpha'], { cwd: tree });
  const file = join(repo, '.wololo', 'state', 'board', `${id}.json`);
  const t = JSON.parse(readFileSync(file, 'utf8'));
  const at = new Date().toISOString();
  writeFileSync(file, JSON.stringify({ ...t, status: 'todo', notes: [`${at} autopilot: builder (claude) finished`, `${at} blocked: autopilot: the gate failed on something else`] }));
  // every agent finds nothing left to do
  writeFileSync(join(scratch, 'agent.cjs'), "require('node:fs').appendFileSync(process.env.PROMPT_LOG, JSON.stringify(process.argv[2]) + '\\n');\n");

  const r = spawnSync(process.execPath, [BIN, 'autopilot', '--task', id, '--max', '1'], {
    cwd: tree,
    encoding: 'utf8',
    env: { ...process.env, WOLOLO_HOME: scratch, PROMPT_LOG: LOG, WOLOLO_WORKER: id, WOLOLO_STATE: join(repo, '.wololo', 'state'), WOLOLO_CONFIG: join(repo, 'wololo.config.json'), WOLOLO_DETACHED: '1' },
  });
  assert.ok(prompts().some((p) => p.includes('You are the builder')), 'the block reopened it: built again');
  const verifier = prompts().find((p) => p.includes('You are a verifier'));
  assert.ok(verifier, `a verifier ran: ${r.stdout}${r.stderr}`);
  assert.match(verifier, new RegExp(main.slice(0, 12)), "the verifier's diff starts where the branch left main, so it sees alpha.js");
});
