import assert from 'node:assert/strict';
import { test } from 'node:test';
import { builderPrompt, verifierPrompt } from '../src/features/autopilot/prompts.js';

test('a verifier hunts the whole change before fixing, and tries what people really do', () => {
  // the todo example: four verifier rounds each found one bug and stopped; each next one re-read everything
  const v = verifierPrompt('wololo', 'edge cases and invalid input', 'abc');
  assert.match(v, /list every real defect you find before you fix any/);
  assert.match(v, /Do not stop at the first defect/);
  assert.match(v, /hold a key down \(auto-repeat\)/);
  assert.match(v, /where focus lands after something is removed/);
  // targeted tests per fix, the full gate once at the end (it is ~20-90 s and autopilot runs it again anyway)
  assert.match(v, /After each fix, run only the tests that cover what you changed\. Run the full `wololo gate` once, after the last fix/);
});

test('builders, fixers and verifiers are told to run the gate in the foreground, not to background it and sleep', async () => {
  const { fixerPrompt } = await import('../src/features/autopilot/prompts.js');
  for (const p of [builderPrompt('wololo', 'Add a todo app'), verifierPrompt('wololo', 'edge cases and invalid input', 'abc'), fixerPrompt('wololo', 'test failed')]) {
    assert.match(p, /Run `wololo gate` in the foreground with the shell's longest timeout/);
  }
});

test('builders, fixers and verifiers put scratch files in $TMPDIR, not /tmp or the repo', async () => {
  const { fixerPrompt } = await import('../src/features/autopilot/prompts.js');
  for (const p of [builderPrompt('wololo', 'Add a todo app'), verifierPrompt('wololo', 'edge cases and invalid input', 'abc'), fixerPrompt('wololo', 'test failed')]) {
    assert.match(p, /Scratch files you make \(screenshots, captures, probe scripts\) go in \$TMPDIR, never in \/tmp or the repo/);
  }
});

test('a builder is told what it needs about the harness instead of reading it, and to keep its checks', () => {
  // the todo example: the builder's first commands read ~47k characters of wololo's own files and --help
  const b = builderPrompt('npx wololo', 'Add a todo app');
  assert.match(b, /you do not need to read \.wololo\/, wololo\.config\.json, the CI workflow or `npx wololo --help`/);
  assert.match(b, /`npx wololo verify add <name> "<command>"`/);
  assert.match(b, /a check that lives only in a temp folder protects nothing/);
  assert.match(b, /Verifier agents will try to break your change next, including these:\nTry what people really do/);
});
