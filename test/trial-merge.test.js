import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { detach, reattach } from '../src/features/autopilot/trial-merge.js';

const repo = () => {
  const root = mkdtempSync(join(tmpdir(), 'wololo-trial-'));
  const git = (/** @type {string[]} */ args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' }).stdout.trim();
  git(['init', '-q', '-b', 'feature/x']);
  git(['config', 'user.email', 't@t']);
  git(['config', 'user.name', 't']);
  writeFileSync(join(root, 'a'), '1');
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  return { root, git };
};

test('a trial merge leaves the branch alone until it is kept', () => {
  const { root, git } = repo();
  const base = git(['rev-parse', 'HEAD']);
  detach(root, ['.']);
  assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD']), 'HEAD', 'detached for the trial');
  writeFileSync(join(root, 'a'), '2');
  git(['commit', '-qam', 'trial']);
  const trial = git(['rev-parse', 'HEAD']);
  assert.equal(git(['rev-parse', 'feature/x']), base, 'workers merging the branch now get the base, not the trial');
  assert.equal(reattach(root, true), '');
  assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD']), 'feature/x');
  assert.equal(git(['rev-parse', 'feature/x']), trial, 'kept: the branch moved to it');
  rmSync(root, { recursive: true, force: true });
});

test('a trial that fails, or a run stopped mid-gate, goes back to the branch as it was', () => {
  const { root, git } = repo();
  const base = git(['rev-parse', 'HEAD']);
  detach(root, ['.']);
  writeFileSync(join(root, 'a'), '2');
  git(['commit', '-qam', 'trial']);
  // the run is killed here; the next one starts by reattaching without the trial
  assert.equal(reattach(root, false), '');
  assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD']), 'feature/x');
  assert.equal(git(['rev-parse', 'HEAD']), base);
  assert.equal(git(['status', '--porcelain']), '', 'the checkout is the branch again');
  assert.equal(reattach(root, false), '', 'nothing open: nothing to do');
  assert.ok(!existsSync(join(root, '.wololo', 'state', 'trial-merge.json')));
  rmSync(root, { recursive: true, force: true });
});
