import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { git, prompts, repo, scratch, setup, wololo } from './helpers/autopilot-fixture.js';

// autopilot.hunters: verifiers that look at once in their own checkouts, then one fixer.

/** @param {string} hunter  what a hunter does (findings: write them; me: its focus) @param {string} [fixer] */
const agent = (hunter, fixer = '') => {
  writeFileSync(join(scratch, 'hunters.log'), '');
  writeFileSync(join(scratch, 'agent.cjs'), `
const fs = require('node:fs');
const { execSync } = require('node:child_process');
const p = process.argv[2];
fs.appendFileSync(process.env.PROMPT_LOG, JSON.stringify(p) + '\\n');
const log = ${JSON.stringify(join(scratch, 'hunters.log'))};
if (p.includes('You are the builder')) fs.writeFileSync('alpha.js', 'export const alpha = 1;\\n'); // left uncommitted
if (p.includes('hunts and reports')) {
  const me = /focus on: (.*)\\./.exec(p)[1];
  const file = /Write what you find to (\\S+) as JSON/.exec(p)[1];
  const findings = (...titles) => fs.writeFileSync(file, JSON.stringify({ findings: titles.map((title) => ({ title, reproduce: 'steps' })) }));
  fs.appendFileSync(log, JSON.stringify({ me, cwd: process.cwd(), tmp: process.env.TMPDIR, sees: fs.existsSync('alpha.js') }) + '\\n');
  ${hunter}
}
if (p.includes('reported the defects below')) { ${fixer} }`);
};
const hunters = () => readFileSync(join(scratch, 'hunters.log'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const fixers = () => prompts().filter((p) => p.includes('reported the defects below'));
const run = () => wololo(['autopilot', '--goal', 'Add alpha', '--max', '3']);

test('hunters look at once, each in its own checkout of the uncommitted work; one fixer gets every find', () => {
  agent(`
  // wait for the others: hunters started one after another would never meet
  const until = Date.now() + 60000;
  while (fs.readFileSync(log, 'utf8').trim().split('\\n').length < 3) {
    if (Date.now() > until) { console.log('WOLOLO_BLOCKED: the others never started'); process.exit(0); }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
  fs.writeFileSync('scribble.txt', me);
  fs.writeFileSync('alpha.js', 'broken');
  findings('defect of ' + me, 'The SAME defect!');`, "fs.writeFileSync('alpha.js', 'export const alpha = 2;\\n');");
  setup({ hunters: 3, verifierRounds: 1 });
  const r = run();
  assert.equal(r.code, 0, r.out + r.err);
  const h = hunters();
  assert.equal(h.length, 3);
  for (const key of ['me', 'cwd', 'tmp']) assert.equal(new Set(h.map((x) => x[key])).size, 3, `each has its own ${key}`);
  assert.ok(h.every((x) => x.sees && x.cwd !== repo), 'they see what the builder left uncommitted, outside the main checkout');
  assert.equal(fixers().length, 1);
  for (const x of h) assert.ok(fixers()[0].includes(`defect of ${x.me}`));
  assert.equal(fixers()[0].split('The SAME defect!').length - 1, 1, 'found three times, listed once');
  assert.match(r.out, /4 verifier finding\(s\)/);
  assert.equal(readFileSync(join(repo, 'alpha.js'), 'utf8'), 'export const alpha = 2;\n', 'only the fixer changed the code');
  assert.ok(!existsSync(join(repo, 'scribble.txt')));
  assert.equal(git(['worktree', 'list']).stdout.trim().split('\n').length, 1, 'their checkouts are gone');
  assert.ok(h.every((x) => !existsSync(x.cwd)));
});

test('hunters that find nothing land the step without a fixer', () => {
  agent('findings();');
  setup({ hunters: 2 });
  const r = run();
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(hunters().length, 2);
  assert.equal(fixers().length, 0);
});

test('a second round takes up the focuses the first did not', () => {
  agent("findings('defect ' + me);", "fs.appendFileSync('fixes.txt', 'x\\n');");
  setup({ hunters: 2, verifierRounds: 2 });
  const r = run();
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(new Set(hunters().map((h) => h.me)).size, 4);
});

for (const [what, does, why] of [
  ['writes no findings file', '', /it wrote no findings file/],
  ['writes one that cannot be read', "fs.writeFileSync(file, 'none found');", /findings file is not valid/],
  ['is blocked', "findings(); console.log('WOLOLO_BLOCKED: no browser');", /no browser/],
  ['crashes', 'findings(); process.exit(3);', /exited 3/],
]) {
  test(`a hunter that ${what} is tried once more, then stops the step: it is not a hunt that found nothing`, () => {
    agent(`if (!me.startsWith('edge')) findings(); else { ${does} }`);
    setup({ hunters: 2 });
    const r = run();
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /** @type {RegExp} */ (why));
    assert.equal(hunters().filter((h) => h.me.startsWith('edge')).length, 2);
  });
}

test('a fixer cut off half way is continued by a fresh one before the step can land', () => {
  agent("findings('one', 'two');", "if (!fs.existsSync('one.txt')) { fs.writeFileSync('one.txt', 'fixed'); process.exit(1); } fs.writeFileSync('two.txt', 'fixed');");
  setup({ hunters: 1, verifierRounds: 1 });
  const r = run();
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(fixers().length, 2);
  assert.match(fixers()[1], /A fixer before you was cut off \(exited 1\)/);
  assert.ok(existsSync(join(repo, 'two.txt')));
});
