import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { defaultConfig } from '../src/core/config.js';
import { agentArgv } from '../src/features/autopilot/argv.js';
import { ROLES, roleOf } from '../src/features/autopilot/roles.js';

const flag = (/** @type {string[]} */ argv, /** @type {string} */ name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);

/** A project with its own MCP server, and a home whose Claude Code has a global one, one for this project and one for another. */
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'wololo-tokens-'));
  const home = mkdtempSync(join(tmpdir(), 'wololo-home-'));
  writeFileSync(join(root, '.mcp.json'), JSON.stringify({ mcpServers: { wololo: { command: 'wololo', args: ['mcp'] } } }));
  writeFileSync(join(home, '.claude.json'), JSON.stringify({ mcpServers: { blender: {} }, projects: { [root]: { mcpServers: { pixellab: { type: 'http' } } }, 'D:/other': { mcpServers: { figma: {} } } } }));
  mkdirSync(join(home, '.claude'));
  writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ env: { CLAUDE_CODE_USE_BEDROCK: '1' }, enabledPlugins: { 'caveman@x': true }, hooks: { Stop: [] } }));
  const was = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = process.env.USERPROFILE = home;
  return { root, restore: () => Object.assign(process.env, was) };
}

test('headless Claude is lean: project settings, this project\'s MCP servers, core tools; auth survives', () => {
  const { root, restore } = setup();
  try {
    const argv = agentArgv(defaultConfig(root), 'claude', 'do it', { root });
    assert.equal(flag(argv, '--setting-sources'), 'project,local', 'no user plugins, hooks or global CLAUDE.md');
    assert.ok(argv.includes('--strict-mcp-config'));
    assert.deepEqual(Object.keys(JSON.parse(/** @type {string} */ (flag(argv, '--mcp-config'))).mcpServers).sort(), ['pixellab', 'wololo'], "the repo's and this project's servers; not the global blender or another project's figma");
    const servers = JSON.parse(/** @type {string} */ (flag(argv, '--mcp-config'))).mcpServers;
    assert.deepEqual(servers.wololo.args, ['mcp', '--tools', 'gate,verify,check,task note,queue add'], "only the wololo tools an agent uses: all ~50 schemas cost 7.6k tokens a turn");
    assert.deepEqual(argv.slice(argv.indexOf('--tools') + 1, argv.indexOf('--tools') + 4), ['Bash', 'Read', 'Edit']);
    // without ToolSearch Claude Code loads every MCP tool schema up front: PixelLab alone made a turn 139k tokens instead of 13k
    assert.ok(argv.slice(argv.indexOf('--tools') + 1).includes('ToolSearch'), 'MCP tools stay deferred');
    const answer = agentArgv(defaultConfig(root), 'claude', 'split this', { root, tools: false });
    assert.deepEqual(JSON.parse(/** @type {string} */ (flag(answer, '--mcp-config'))).mcpServers, {}, 'a run that only answers gets no MCP servers: with no tools their schemas would all load (137k tokens)');
    assert.deepEqual(JSON.parse(/** @type {string} */ (flag(argv, '--settings'))), { env: { CLAUDE_CODE_USE_BEDROCK: '1' } }, 'auth settings kept, plugins and hooks not');
    const full = agentArgv({ ...defaultConfig(root), autopilot: { ...defaultConfig(root).autopilot, lean: false } }, 'claude', 'do it', { root });
    assert.ok(!full.includes('--setting-sources') && !full.includes('--tools'), 'lean: false starts it like your own sessions');
  } finally {
    restore();
  }
});

test("lean Claude keeps the companions' hooks (commissar, lorekeeper) and no others; without them nothing changes", () => {
  const { root, restore } = setup();
  try {
    const home = /** @type {string} */ (process.env.HOME);
    const pol = (/** @type {string} */ verb) => ({ type: 'command', command: `"$HOME/.commissar/bin/commissar.exe" ${verb} claude` });
    const lore = { type: 'command', command: 'powershell -File "C:\\Users\\u\\.claude\\hooks\\lorekeeper-autonote.ps1"' };
    writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({
      env: { A: '1' },
      hooks: {
        PreToolUse: [{ matcher: 'Bash|Edit', hooks: [pol('hook'), { type: 'command', command: 'caveman-guard' }] }],
        SessionStart: [{ hooks: [pol('start')] }, { hooks: [{ type: 'command', command: 'some-statusline start' }] }],
        SessionEnd: [{ hooks: [lore] }],
        Stop: [{ hooks: [pol('review')] }],
      },
    }));
    const settings = (/** @type {any} */ o) => JSON.parse(/** @type {string} */ (flag(agentArgv(defaultConfig(root), 'claude', 'p', { root, ...o }), '--settings')));
    assert.deepEqual(settings({}), {
      env: { A: '1', COMMISSAR_START: 'always' }, // a lean run never loads the CLAUDE.md commissar would otherwise rely on
      hooks: { PreToolUse: [{ matcher: 'Bash|Edit', hooks: [pol('hook')] }], SessionStart: [{ hooks: [pol('start')] }], SessionEnd: [{ hooks: [lore] }], Stop: [{ hooks: [pol('review')] }] },
    }, 'the companions\' hooks as the user installed them (lorekeeper\'s autonote too); caveman and others stay out');
    assert.deepEqual(settings({ tools: false }).hooks, { SessionStart: [{ hooks: [pol('start')] }] }, 'a run with no tools only needs what it starts with');
    process.env.WOLOLO_WORKER = '1';
    const worker = settings({});
    delete process.env.WOLOLO_WORKER;
    assert.equal(worker.hooks.PreToolUse.length, 2, "a worker's peer hook joins the policy hook; neither replaces the other");
    writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ env: { A: '1' }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'some-statusline end' }] }] } }));
    assert.deepEqual(settings({}), { env: { A: '1' } }, 'no companion installed: as before');
  } finally {
    restore();
  }
});

test('roles pick a model per agent CLI and a thinking level; the rest keep the defaults', () => {
  const { root, restore } = setup();
  try {
    const config = defaultConfig(root);
    config.autopilot.models = { claude: 'opus' };
    config.autopilot.roles = { verifier: { models: { claude: 'haiku' }, thinking: 'low' }, judge: { thinking: 'high' } };
    assert.equal(roleOf('verifier (edge cases and invalid input) · Add login'), 'verifier');
    assert.throws(() => roleOf('reviewer'), /unknown agent role/, 'a role without an id cannot ship');
    const v = agentArgv(config, 'claude', 'p', { root, role: 'verifier (edge cases)' });
    assert.equal(flag(v, '--model'), 'haiku');
    assert.equal(flag(v, '--effort'), 'low');
    const j = agentArgv(config, 'claude', 'p', { role: 'judge · Art pass' });
    assert.equal(flag(j, '--model'), 'opus', 'no model for the judge: the harness default');
    assert.equal(flag(j, '--effort'), 'high');
    const b = agentArgv(config, 'claude', 'p', { role: 'builder' });
    assert.equal(flag(b, '--model'), 'opus');
    assert.equal(flag(b, '--effort'), undefined);
    const omp = agentArgv(config, 'omp', 'p', { role: 'verifier' });
    assert.ok(!omp.some((a) => a.includes('haiku')), "the verifier's Claude model is never handed to omp");
    assert.equal(flag(omp, '--thinking'), 'low', 'the thinking level applies to any agent');
    config.autopilot.roles.verifier = { models: { claude: 'haiku', omp: 'local-gpu/muse-glimmer' } };
    assert.ok(agentArgv(config, 'omp', 'p', { role: 'verifier' }).includes('--model=local-gpu/muse-glimmer'));
  } finally {
    restore();
  }
});

test('a parallel worker gets one --settings: its peer hooks and the lean auth settings together', () => {
  const { root, restore } = setup();
  process.env.WOLOLO_WORKER = 'step-1';
  try {
    const argv = agentArgv(defaultConfig(root), 'claude', 'p', { root });
    assert.equal(argv.filter((a) => a === '--settings').length, 1);
    const s = JSON.parse(/** @type {string} */ (flag(argv, '--settings')));
    assert.ok(s.hooks.PreToolUse && s.env.CLAUDE_CODE_USE_BEDROCK);
  } finally {
    delete process.env.WOLOLO_WORKER;
    restore();
  }
});

test('autopilot.env reaches every agent process (a compressing proxy, a gateway)', async () => {
  const { runAgent } = await import('../src/features/autopilot/agent.js');
  const root = mkdtempSync(join(tmpdir(), 'wololo-env-'));
  const { spawnSync } = await import('node:child_process');
  spawnSync('git', ['init', '-q'], { cwd: root });
  const out = join(root, 'env.txt');
  const config = defaultConfig(root);
  config.autopilot.env = { ANTHROPIC_BASE_URL: 'http://127.0.0.1:8787' };
  await runAgent(/** @type {any} */ ({ root, config }), [process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(out)}, process.env.ANTHROPIC_BASE_URL + ' ' + process.env.WOLOLO_AGENT)`], 'builder', () => {});
  assert.equal(readFileSync(out, 'utf8'), 'http://127.0.0.1:8787 1');
});

test("an agent's shell waits as long as a gate takes, instead of moving it to the background", async () => {
  // mechlore: Claude Code moved a foreground `wololo gate` to the background after its timeout, and the
  // builder then slept 240 s at a time on its output file
  const { runAgent } = await import('../src/features/autopilot/agent.js');
  const root = mkdtempSync(join(tmpdir(), 'wololo-shell-wait-'));
  const { spawnSync } = await import('node:child_process');
  spawnSync('git', ['init', '-q'], { cwd: root });
  const out = join(root, 'env.txt');
  const config = defaultConfig(root);
  config.autopilot.agentTimeoutMinutes = 180;
  await runAgent(/** @type {any} */ ({ root, config }), [process.execPath, '-e', `const e = process.env; require('fs').writeFileSync(${JSON.stringify(out)}, [e.BASH_DEFAULT_TIMEOUT_MS, e.BASH_MAX_TIMEOUT_MS, e.CLAUDE_CODE_AUTO_BACKGROUND_TIMEOUT_MS].join(' '))`], 'builder', () => {});
  assert.equal(readFileSync(out, 'utf8'), '600000 10800000 10800000', 'ten minutes by default; up to the agent limit, never moved to the background before it');
});

test('a lean agent reads a private copy of the code graph, indexed for it first, and the copy is gone after it', async () => {
  const { runAgent } = await import('../src/features/autopilot/agent.js');
  const { readRuns } = await import('../src/features/autopilot/usage.js');
  const { spawnSync } = await import('node:child_process');
  const root = mkdtempSync(join(tmpdir(), 'wololo-graph-agent-'));
  spawnSync('git', ['init', '-q'], { cwd: root });
  const cbm = join(root, 'cbm.cjs');
  writeFileSync(cbm, `const fs = require('fs'); const p = require('path');
if (process.argv[2] === 'config') process.exit(0);
fs.mkdirSync(process.env.CBM_CACHE_DIR, { recursive: true });
fs.writeFileSync(p.join(process.env.CBM_CACHE_DIR, 'index.db'), 'graph');
console.log(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ project: 'the-project' }) }] }));`);
  writeFileSync(join(root, '.mcp.json'), JSON.stringify({ mcpServers: { 'codebase-memory-mcp': { command: process.execPath, args: [cbm] } } }));
  const seen = join(root, 'seen.json');
  const agent = join(root, 'agent.cjs');
  writeFileSync(agent, `const fs = require('fs'); const a = process.argv;
const s = JSON.parse(a[a.indexOf('--mcp-config') + 1]).mcpServers['codebase-memory-mcp'];
const copy = s && s.env.CBM_CACHE_DIR;
fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ copy, has: !!copy && fs.existsSync(copy + '/index.db'), prompt: a[a.indexOf('-p') + 1], denied: a[a.indexOf('--disallowedTools') + 1] }));`);
  const argv = [process.execPath, agent, '-p', 'Build it', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--tools', 'Bash'];
  await runAgent(/** @type {any} */ ({ root, config: defaultConfig(root) }), argv, 'builder', () => {});
  const s = JSON.parse(readFileSync(seen, 'utf8'));
  assert.ok(s.has, 'it had the index');
  assert.ok(!s.copy.startsWith(join(root, '.wololo', 'state', 'codegraph')), "a copy, not wololo's index itself");
  assert.ok(!existsSync(s.copy), 'the copy went with the run');
  assert.match(s.prompt, /project "the-project"/);
  assert.match(s.denied, /index_repository/);
  assert.equal(readRuns(root).at(-1)?.graph, true, 'the run is recorded as offered the graph');
});

test("every agent's scratch files go to this run's own folder, which exists before it starts", async () => {
  // mechlore: agents left 1280x800 and 2744x1818 screenshots in /tmp, and nothing ever removed them
  const { runAgent } = await import('../src/features/autopilot/agent.js');
  const { scratchDir } = await import('../src/core/state.js');
  const root = mkdtempSync(join(tmpdir(), 'wololo-scratch-'));
  const { spawnSync } = await import('node:child_process');
  spawnSync('git', ['init', '-q'], { cwd: root });
  const out = join(root, 'tmp.txt');
  await runAgent(/** @type {any} */ ({ root, config: defaultConfig(root) }), [process.execPath, '-e', `const fs = require('fs'); fs.writeFileSync(${JSON.stringify(out)}, process.env.TMPDIR + ' ' + fs.existsSync(process.env.TMPDIR))`], 'builder', () => {});
  assert.equal(readFileSync(out, 'utf8'), `${scratchDir()} true`);
  assert.match(scratchDir(), new RegExp(`wololo-scratch-${process.pid}-[A-Za-z0-9]{6}$`), 'unguessable, so no one can make it first');
  assert.equal(statSync(scratchDir()).mode & 0o077, 0, 'private to this user');
});

test('the schema lists exactly the roles autopilot starts, and a misspelled role is a config error', async () => {
  const { readFileSync, writeFileSync, mkdtempSync } = await import('node:fs');
  const { loadConfig } = await import('../src/core/config.js');
  const schema = JSON.parse(readFileSync('schema/wololo.config.schema.json', 'utf8'));
  assert.deepEqual(Object.keys(schema.properties.autopilot.properties.roles.properties), [...ROLES]);
  const root = mkdtempSync(join(tmpdir(), 'wololo-roles-'));
  writeFileSync(join(root, 'wololo.config.json'), JSON.stringify({ autopilot: { roles: { verifiers: { thinking: 'low' } } } }));
  assert.throws(() => loadConfig(root), /unknown key "verifiers"/);
  writeFileSync(join(root, 'wololo.config.json'), JSON.stringify({ autopilot: { roles: { verifier: { model: 'haiku' } } } }));
  assert.throws(() => loadConfig(root), /unknown key "model"/, 'models are per agent CLI: {"models": {"claude": "haiku"}}');
});

test('the planner plans from what it reads; it does not run the suite, the build or the app', async () => {
  // a planner ran a hung test suite again and again, 25 turns and 1.2M tokens without a plan
  const { plannerPrompt } = await import('../src/features/autopilot/prompts.js');
  const p = plannerPrompt('wololo', 'Finish the game', '.wololo/state/plan.json', { maxTasks: 30 });
  assert.match(p, /Do not run the test suite, the build or the app/);
  assert.match(p, /the steps you plan run them/);
});

test('autopilot measure runs the real autopilot command, answering once in JSON, and reads the first turn', async () => {
  const { measureArgv, firstTurnTokens } = await import('../src/features/autopilot/measure.js');
  const argv = ['claude', '-p', 'x', '--tools', 'Bash', '--model', 'opus', '--output-format', 'stream-json', '--verbose'];
  assert.deepEqual(measureArgv(argv, 'haiku'), ['claude', '-p', 'x', '--tools', 'Bash', '--model', 'haiku', '--output-format', 'json']);
  assert.deepEqual(measureArgv(['claude', '-p', 'x'], 'haiku'), ['claude', '-p', 'x', '--model', 'haiku']);
  assert.equal(firstTurnTokens(JSON.stringify({ usage: { input_tokens: 4, cache_read_input_tokens: 10000, cache_creation_input_tokens: 5076 } })), 15080);
  assert.equal(firstTurnTokens('Error: unknown option'), undefined);
});
