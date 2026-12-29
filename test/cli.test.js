import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';

const BIN = resolve('bin/wololo.js');
/** @type {string} */
let repo;
/** @type {string} */
let home;

/**
 * @param {string[]} args
 * @param {{ input?: string, env?: Record<string, string> }} [opts]
 */
function wololo(args, opts = {}) {
  const { WOLOLO_AGENT, ...env } = process.env;
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd: repo, input: opts.input ?? '', encoding: 'utf8', env: { ...env, WOLOLO_HOME: home, WOLOLO_TRANSCRIPTS: join(home, 'none'), ...opts.env } });
  return { code: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) };
}

/** @param {string[]} args */
const git = (args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' });

before(() => {
  repo = mkdtempSync(join(tmpdir(), 'wololo-cli-'));
  home = mkdtempSync(join(tmpdir(), 'wololo-home-'));
  git(['init', '-q']);
  git(['config', 'user.email', 't@t']);
  git(['config', 'user.name', 't']);
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'demo', scripts: { test: 'node -e "process.exit(0)"' } }));
  writeFileSync(join(repo, 'package-lock.json'), '{}');
});

after(() => {
  rmSync(repo, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

test('root help lists supported global options', () => {
  const { code, out } = wololo(['help']);
  assert.equal(code, 0);
  assert.match(out, /--help\b/);
  assert.match(out, /--json\b/);
  assert.match(out, /--version\b/);
  assert.doesNotMatch(out, /--no-json\b/);
});

test('bottleneck help shows the transcript opt-out and a directory value', () => {
  const { code, out } = wololo(['help', 'bottleneck']);
  assert.equal(code, 0);
  assert.match(out, /--transcripts\b.*--no-transcripts\b/);
  assert.match(out, /--dir <string\[\]>/);
  assert.doesNotMatch(out, /--no-dir\b/);
});

test('hook help explains positional harness and event choices', () => {
  const { code, out } = wololo(['hook', '--help']);
  assert.equal(code, 0);
  assert.match(out, /wololo hook <harness> <event>/);
  assert.match(out, /claude \| copilot \| cursor \| gemini/);
  assert.match(out, /pre-shell \| post-edit \| stop \| session-start/);
  assert.doesNotMatch(out, /--harness/);
  assert.equal(wololo(['help', 'hook']).out, out);
});

test('init seeds .wololo and wires every harness', () => {
  const r = wololo(['init', '--bin', `node ${BIN}`]);
  assert.equal(r.code, 0, r.out + r.err);
  for (const f of ['wololo.config.json', '.wololo/rubric.json', '.wololo/skills/verify-app/SKILL.md', '.wololo/rules/no-secrets.json', 'AGENTS.md', 'CLAUDE.md', '.mcp.json', '.claude/settings.json', '.codex/config.toml', '.github/hooks/wololo.json', '.cursor/mcp.json', '.gemini/settings.json', 'opencode.json', '.github/workflows/wololo.yml'])
    assert.ok(existsSync(join(repo, f)), `missing ${f}`);
  const config = JSON.parse(readFileSync(join(repo, 'wololo.config.json'), 'utf8'));
  assert.ok(config.verify.steps.some((/** @type {{run: string}} */ s) => s.run.includes('test')));
  assert.equal(wololo(['sync', '--check']).code, 0);
  assert.equal(wololo(['rule', 'test']).code, 0);
  assert.doesNotMatch(wololo(['rule', 'list']).out, /max-lines/, 'a line budget makes agents scatter one job over many tiny files');
});

test('check and post-edit hook block rule violations with the fix', () => {
  // wololo-ignore tautological-tests: fixture string the hook must reject
  writeFileSync(join(repo, 'bad.test.js'), "test('x', () => {\n  expect(true).toBe(true);\n});\n");
  const check = wololo(['check', 'bad.test.js', '--json']);
  assert.equal(check.code, 1);
  assert.ok(JSON.stringify(check.json()).includes('tautological-tests'));

  const hook = wololo(['hook', 'claude', 'post-edit'], { input: JSON.stringify({ tool_input: { file_path: join(repo, 'bad.test.js') } }) });
  assert.equal(hook.code, 2);
  assert.match(hook.err, /tautological-tests/);

  writeFileSync(join(repo, 'bad.test.js'), "test('x', () => {\n  expect(add(1, 2)).toBe(3);\n});\n");
  assert.equal(wololo(['hook', 'claude', 'post-edit'], { input: JSON.stringify({ tool_input: { file_path: 'bad.test.js' } }) }).code, 0);
});

// wow-preview: a builder hand-wrote verify.steps and dropped the "}," closing verify; nothing said so
// until autopilot read the config after the agent had finished
test('an edit that breaks wololo.config.json is caught at once; verify add is the way to add a check', () => {
  const file = join(repo, 'wololo.config.json');
  const good = readFileSync(file, 'utf8');
  try {
    writeFileSync(file, good.replace(/("steps": \[[^\]]*\])\s*\n\s*\}/, '$1'));
    const hook = wololo(['hook', 'claude', 'post-edit'], { input: JSON.stringify({ tool_input: { file_path: file } }) });
    assert.equal(hook.code, 2, hook.out + hook.err);
    assert.match(hook.err, /wololo\.config\.json is not valid JSON.*\n.*verify add/s);
  } finally {
    writeFileSync(file, good);
  }

  const add = wololo(['verify', 'add', 'clippy', 'cargo clippy --all-targets -- -D warnings']);
  assert.equal(add.code, 0, add.out + add.err);
  const steps = JSON.parse(readFileSync(file, 'utf8')).verify.steps;
  assert.deepEqual(steps.at(-1), { name: 'clippy', run: 'cargo clippy --all-targets -- -D warnings' });
  assert.notEqual(wololo(['verify', 'add', 'clippy', 'cargo clippy']).code, 0, 'a name already taken is refused, not overwritten');
  writeFileSync(file, good);
});

test('rule add refuses rules whose examples do not hold', () => {
  const bad = wololo(['rule', 'add', 'no-console', '--pattern', 'console\\.log', '--files', '**/*.js', '--why', 'noise', '--fix', 'use the logger', '--bad', 'print("x")']);
  assert.notEqual(bad.code, 0);
  const good = wololo(['rule', 'add', 'no-console', '--pattern', 'console\\.log', '--files', 'src/**/*.js', '--why', 'noise', '--fix', 'use the logger', '--bad', 'console.log(1)', '--good', 'log.info(1)']);
  assert.equal(good.code, 0, good.out + good.err);
  assert.ok(existsSync(join(repo, '.wololo/rules/no-console.json')));
});

test('queue clusters repeated findings and the board refuses double claims', () => {
  wololo(['queue', 'add', 'agent skipped failing login test', '--kind', 'mistake']);
  wololo(['queue', 'add', 'agent skipped failing login test again', '--kind', 'mistake']);
  const patterns = wololo(['queue', 'patterns', '--json']).json();
  assert.ok(patterns.data.clusters?.length ?? patterns.data.length);

  const added = wololo(['task', 'add', 'Fix login flow', '--group', 'auth', '--json']).json();
  const id = added.data.id ?? added.data.task?.id;
  assert.ok(id);
  assert.notEqual(wololo(['task', 'add', 'Fix the login flow', '--group', 'auth']).code, 0, 'near-duplicate refused');
  assert.equal(wololo(['task', 'claim', id, '--agent', 'a']).code, 0);
  assert.notEqual(wololo(['task', 'claim', id, '--agent', 'b']).code, 0);

  // a step autopilot holds lands through autopilot (gate, verifiers, tool check), not its own agent
  const step = wololo(['task', 'add', 'Add the jump clip', '--group', 'mech', '--json']).json().data;
  const stepId = step.id ?? step.task?.id;
  assert.equal(wololo(['task', 'claim', stepId, '--agent', 'autopilot:claude']).code, 0);
  const agentDone = wololo(['task', 'done', stepId], { env: { WOLOLO_AGENT: '1' } });
  assert.notEqual(agentDone.code, 0, "autopilot's agent cannot close the step it is building");
  assert.match(agentDone.out + agentDone.err, /autopilot/);
  assert.notEqual(wololo(['task', 'claim', stepId, '--agent', 'b']).code, 0, 'the refused close leaves autopilot holding it');
  assert.notEqual(wololo(['task', 'release', stepId], { env: { WOLOLO_AGENT: '1' } }).code, 0, 'nor release it, to claim and close it itself');
  assert.notEqual(wololo(['task', 'remove', stepId], { env: { WOLOLO_AGENT: '1' } }).code, 0, 'nor remove it');
  assert.equal(wololo(['task', 'block', stepId, '--reason', 'need Sunny'], { env: { WOLOLO_AGENT: '1' } }).code, 0, 'it may still ask a human');
  assert.notEqual(wololo(['task', 'claim', stepId, '--agent', 'b'], { env: { WOLOLO_AGENT: '1' } }).code, 0, 'nor claim the blocked step away from autopilot');
  assert.notEqual(wololo(['task', 'done', stepId], { env: { WOLOLO_AGENT: '1' } }).code, 0, 'so block, claim, done does not close it either');
  const mcp = spawnSync(process.execPath, [BIN, 'mcp'], {
    cwd: repo,
    encoding: 'utf8',
    env: (({ WOLOLO_AGENT, ...e }) => ({ ...e, WOLOLO_HOME: home }))(process.env),
    input: [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'wololo_task_done', arguments: { id: stepId } } }].map((m) => JSON.stringify(m)).join('\n') + '\n',
  });
  const viaMcp = mcp.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((m) => m.id === 2);
  assert.equal(viaMcp?.result?.isError, true, 'an agent calling over MCP is an agent even when its CLI drops WOLOLO_AGENT');
  const approve = spawnSync(process.execPath, [BIN, 'mcp'], {
    cwd: repo,
    encoding: 'utf8',
    env: (({ WOLOLO_AGENT, ...e }) => ({ ...e, WOLOLO_HOME: home }))(process.env),
    input: [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'wololo_verify_approve', arguments: { yes: true } } }].map((m) => JSON.stringify(m)).join('\n') + '\n',
  });
  const approved = approve.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((m) => m.id === 2);
  assert.ok(approved?.error || approved?.result?.isError, 'no agent approves a weaker gate over MCP');
  assert.equal(wololo(['task', 'done', id], { env: { WOLOLO_AGENT: '1' } }).code, 0, 'a task autopilot does not hold closes as before');
  assert.equal(wololo(['task', 'done', stepId]).code, 0, 'a person (or autopilot itself) still can');
});

test('gate passes on a clean repo, review samples commits, autopilot dry-runs', () => {
  rmSync(join(repo, 'bad.test.js'));
  git(['add', '-A']);
  git(['commit', '-qm', 'init']);
  const gate = wololo(['gate', '--judge', 'intent=1', '--judge', 'craft=1']);
  assert.equal(gate.code, 0, gate.out + gate.err);

  const sample = wololo(['review', 'sample', '--rate', '1', '--json']).json();
  assert.ok(sample.ok);
  const sha = git(['rev-parse', 'HEAD']).stdout.trim();
  assert.equal(wololo(['review', 'record', sha, '--verdict', 'fix-env', '--note', 'missing rule']).code, 0);
  assert.match(wololo(['queue', 'list']).out, /missing rule|mistake/);

  const dry = wololo(['autopilot', '--agent', 'claude', '--dry-run']);
  assert.equal(dry.code, 0, dry.out + dry.err);
  assert.match(dry.out, /claude/);
  assert.equal(wololo(['doctor']).code === 0 || wololo(['doctor']).code === 1, true);
});
