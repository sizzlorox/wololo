import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { defaultConfig } from '../src/core/config.js';
import { agentArgv } from '../src/features/autopilot/argv.js';
import { parseLine } from '../src/features/autopilot/activity.js';
import { entriesOf } from '../src/features/autopilot/transcript.js';

test('Codex exec requests workspace writes with supported sandbox flags', () => {
  const env = process.env;
  try {
    process.env = { ...env, WOLOLO_STATE: '', WOLOLO_CODEX_NETWORK: '0' };
    const prompt = 'build it\n\nSandbox exception to commit instructions: .git is read-only. Leave verified edits in the working tree. Wololo will commit after the gate passes. Do not block on Git writes.';
    assert.deepEqual(agentArgv(defaultConfig('/tmp/x'), 'codex', 'build it'),
      ['codex', 'exec', '--sandbox', 'workspace-write', prompt, '--json']);
  } finally {
    process.env = env;
  }
});

/** @param {Record<string, string>} [models] */
const config = (models) => {
  const c = defaultConfig('/tmp/x');
  return { ...c, autopilot: { ...c.autopilot, ...(models ? { models } : {}) } };
};

test('Codex streams replies and delegates commits to the host', () => {
  const argv = agentArgv(config(), 'codex', 'Build it');
  assert.ok(argv.includes('--json'));
  assert.ok(argv.includes('workspace-write'));
  assert.match(argv.join(' '), /Wololo will commit/);
  const reply = { type: 'item.completed', item: { type: 'agent_message', text: 'Done' } };
  assert.deepEqual(entriesOf(reply), [{ kind: 'reply', text: 'Done' }]);
  assert.equal(parseLine(JSON.stringify(reply)).text, 'Done');
});

test('Codex can write the shared board without granting network access by default', () => {
  const env = process.env;
  try {
    process.env = { ...env, WOLOLO_STATE: '/tmp/project/.wololo/state', WOLOLO_CODEX_NETWORK: '0' };
    const argv = agentArgv(config(), 'codex', 'Build it');
    assert.equal(argv[argv.indexOf('--add-dir') + 1], process.env.WOLOLO_STATE);
    assert.ok(!argv.includes('sandbox_workspace_write.network_access=true'));
    process.env.WOLOLO_CODEX_NETWORK = '1';
    assert.ok(agentArgv(config(), 'codex', 'Build it').includes('sandbox_workspace_write.network_access=true'));
  } finally {
    process.env = env;
  }
});

test('Codex input includes cache hits', () => {
  const usage = { input_tokens: 45096, cached_input_tokens: 31792, output_tokens: 74 };
  assert.deepEqual(parseLine(JSON.stringify({ type: 'turn.completed', usage })).usage,
    { input: 13304, cacheRead: 31792, cacheWrite: 0, output: 74 });
});

test('each harness gets its own model flag from autopilot.models; no model set = no flag', () => {
  assert.deepEqual(agentArgv(config({ claude: 'opus' }), 'claude', 'p').slice(-5, -3), ['--model', 'opus']);
  assert.ok(agentArgv(config({ omp: 'local-gpu/nemotron-super' }), 'omp', 'p').includes('--model=local-gpu/nemotron-super'));
  assert.ok(agentArgv(config({ codex: 'gpt-5.2' }), 'codex', 'p').join(' ').includes('--model gpt-5.2'));
  assert.ok(!agentArgv(config({ omp: 'x' }), 'claude', 'p').includes('--model'), 'another harness\'s model is not used');
  assert.ok(!agentArgv(config(), 'claude', 'p').includes('--model'));
  assert.ok(!agentArgv(config({ amp: 'some-model' }), 'amp', 'p').includes('some-model'), 'amp has no model flag');
});

test('with root, the model is read from wololo.config.json at launch: a change mid-run applies to the next agent', () => {
  const root = mkdtempSync(join(tmpdir(), 'wololo-argv-'));
  const write = (/** @type {any} */ autopilot) => writeFileSync(join(root, 'wololo.config.json'), JSON.stringify({ autopilot }));
  write({ agent: 'claude', models: { claude: 'haiku' } });
  const started = config({ claude: 'opus' }); // what the run loaded when it started
  assert.ok(agentArgv(started, 'claude', 'p', { root }).includes('haiku'));
  write({ agent: 'claude' });
  assert.ok(!agentArgv(started, 'claude', 'p', { root }).includes('--model'), 'cleared back to the default');
  writeFileSync(join(root, 'wololo.config.json'), '{ broken');
  assert.ok(agentArgv(started, 'claude', 'p', { root }).includes('opus'), 'a file mid-edit keeps the run\'s config');
});
