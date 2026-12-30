import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { git, repo, scratch, setup, wololo } from './helpers/autopilot-fixture.js';

// A person pushed each merge live by hand (v-sim-v2: `git push origin HEAD:master` redeploys the game).
// With autopilot.deploy, every step that lands green and tastes clean ships itself, serial, parallel or a
// lone goal; it is the only way autopilot ships.

const SHIPPED = join(scratch, 'shipped.log');

function withDeploy(/** @type {Record<string, any>} */ autopilot) {
  const ship = join(scratch, 'ship.cjs');
  writeFileSync(ship, `require('fs').appendFileSync(${JSON.stringify(SHIPPED)}, require('child_process').execSync('git rev-parse HEAD', { encoding: 'utf8' }));`);
  writeFileSync(SHIPPED, '');
  setup({ verifiers: 0, gapRounds: 0, ...autopilot, deploy: { run: `node "${ship.replaceAll('\\', '/')}"` } });
}
const shipped = () => (existsSync(SHIPPED) ? readFileSync(SHIPPED, 'utf8').trim().split('\n').filter(Boolean) : []);

test('serial run: each landed step is deployed from the main checkout, the last at the final commit', () => {
  withDeploy({ workers: 1 });
  const r = wololo(['autopilot', '--goal', 'Add alpha and beta', '--plan']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(shipped().length, 2, 'one deploy per landed step');
  assert.match(r.out + r.err, /deployed "Add alpha"/);
  assert.equal(shipped().at(-1), git(['rev-parse', 'HEAD']).stdout.trim(), 'the last deploy shipped what the branch is now');
});

test('parallel run: each merged step is deployed after its merge', () => {
  withDeploy({ workers: 2 });
  const r = wololo(['autopilot', '--goal', 'Add alpha and beta', '--plan']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(shipped().length, 2, 'one deploy per merge');
  assert.equal(shipped().at(-1), git(['rev-parse', 'HEAD']).stdout.trim(), 'the last deploy shipped what main is now');
});

test('a lone goal, with no plan, is deployed when it lands', () => {
  withDeploy({ workers: 1 });
  const r = wololo(['autopilot', '--goal', 'Add alpha']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(shipped(), [git(['rev-parse', 'HEAD']).stdout.trim()], 'one deploy, of the landed commit');
  assert.match(r.out + r.err, /deployed "Add alpha"/);
});

test('a config that still ships with autopilot.mergeCommand is refused, naming autopilot.deploy.run', () => {
  const path = join(repo, 'wololo.config.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  writeFileSync(path, JSON.stringify({ ...config, autopilot: { ...config.autopilot, mergeCommand: 'gh pr merge --auto --squash' } }));
  const r = wololo(['autopilot', '--goal', 'Add alpha']);
  assert.notEqual(r.code, 0);
  assert.match(r.out + r.err, /autopilot\.mergeCommand/);
  assert.match(r.out + r.err, /autopilot\.deploy\.run/);
});
