import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { codeGraph, dropArtifact, forgetRemoved, indexCheckout, projectLine } from '../src/core/code-graph.js';

const temp = () => mkdtempSync(join(tmpdir(), 'wololo-graph-'));
/** @param {string} cwd @param {string[]} args */
const git = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
const repo = () => {
  const root = temp();
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 't@t');
  git(root, 'config', 'user.name', 't');
  writeFileSync(join(root, 'a.js'), 'x');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'init');
  return root;
};

/** Stands in for codebase-memory-mcp's CLI (0.13): answers in its shape, keeps its projects in a file. */
const fake = () => {
  const dir = temp();
  const db = join(dir, 'projects.json');
  const calls = join(dir, 'calls.log');
  writeFileSync(db, '[]');
  writeFileSync(calls, '');
  writeFileSync(join(dir, 'cbm.cjs'), `
const fs = require('node:fs');
if (process.argv[2] === 'config') { fs.appendFileSync(${JSON.stringify(calls)}, 'config ' + process.argv.slice(3).join(' ') + ' @' + process.env.CBM_CACHE_DIR + '\\n'); process.exit(0); }
const [cli, quiet, json, tool, ...rest] = process.argv.slice(2);
const flag = (n) => rest[rest.indexOf('--' + n) + 1];
fs.appendFileSync(${JSON.stringify(calls)}, tool + (process.env.CBM_CACHE_DIR ? ' @' + process.env.CBM_CACHE_DIR : '') + '\\n');
let all = JSON.parse(fs.readFileSync(${JSON.stringify(db)}, 'utf8'));
let out = {};
if (tool === 'list_projects') out = { projects: all };
if (tool === 'index_repository') { const p = flag('repo-path'); const name = p.replace(/[^a-z0-9]+/gi, '-'); all = [...all.filter((x) => x.name !== name), { name, root_path: p }]; out = { project: name }; }
if (tool === 'delete_project') all = all.filter((x) => x.name !== flag('project'));
fs.writeFileSync(${JSON.stringify(db)}, JSON.stringify(all));
console.log(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(out) }], isError: false }));`);
  return { cli: [process.execPath, join(dir, 'cbm.cjs')], all: () => JSON.parse(readFileSync(db, 'utf8')), calls: () => readFileSync(calls, 'utf8').split('\n').filter(Boolean) };
};

test("the CLI is the server the agents have in the project's MCP file, however it is started", () => {
  const root = repo();
  const was = process.env.PATH;
  const bin = temp();
  process.env.PATH = bin;
  try {
    assert.equal(codeGraph(root, 'claude'), undefined, 'none set up, none installed');
    writeFileSync(join(bin, 'codebase-memory-mcp'), '#!/bin/sh\n', { mode: 0o755 });
    process.env.PATH = `${bin}:/usr/bin:/bin`;
    assert.deepEqual(codeGraph(root, 'claude'), [join(bin, 'codebase-memory-mcp')], 'installed for every project only (its installer): found on PATH');
    writeFileSync(join(root, 'codebase-memory-mcp'), '#!/bin/sh\n', { mode: 0o755 });
    mkdirSync(join(root, 'bin'));
    writeFileSync(join(root, 'bin', 'codebase-memory-mcp'), '#!/bin/sh\n', { mode: 0o755 });
    process.env.PATH = `.:${join(root, 'bin')}:${bin}`;
    assert.deepEqual(codeGraph(root, 'claude'), [join(bin, 'codebase-memory-mcp')], 'never a relative PATH entry or one inside the checkout: an agent could have put it there');
  } finally {
    process.env.PATH = was;
  }
  const set = (/** @type {object} */ mcpServers) => writeFileSync(join(root, '.mcp.json'), JSON.stringify({ mcpServers }));
  set({ other: { command: 'x' }, 'codebase-memory-mcp': { command: '/opt/cbm' } });
  assert.deepEqual(codeGraph(root, 'claude'), ['/opt/cbm']);
  set({ graph: { command: 'npx', args: ['-y', 'codebase-memory-mcp'] } });
  assert.deepEqual(codeGraph(root, 'claude'), ['npx', '-y', 'codebase-memory-mcp']);
});

test("wololo indexes into its own cache with the server's auto-indexing off; a committed export is only named", async () => {
  const root = repo();
  const g = fake();
  const cache = temp();
  const name = await indexCheckout(g.cli, root, { cache });
  assert.ok(name && projectLine(name).includes(`"${name}"`));
  assert.deepEqual(g.calls(), [`config set auto_index false @${cache}`, `index_repository @${cache}`], "into wololo's cache, never the person's ~/.cache");
  mkdirSync(join(root, '.codebase-memory'));
  writeFileSync(join(root, '.codebase-memory', 'graph.db.zst'), 'x');
  git(root, 'add', '-A');
  assert.equal(await indexCheckout(g.cli, root, { cache }), name);
  assert.equal(g.calls().at(-1), `list_projects @${cache}`, 'the main checkout would rewrite its committed export: only named');
  assert.equal(await indexCheckout(g.cli, root, { cache, worktree: true }), name);
  assert.equal(g.calls().at(-1), `index_repository @${cache}`, 'a worktree has dropped it, so it is indexed');
});

test('an agent gets the graph from a private copy, with read tools only, told its project', async () => {
  const { withGraph, WRITE_TOOLS } = await import('../src/core/code-graph.js');
  const lean = ['claude', '-p', 'Build it', '--strict-mcp-config', '--mcp-config', JSON.stringify({ mcpServers: { other: { command: 'x' } } }), '--tools', 'Bash', 'Read'];
  const out = withGraph(lean, { cli: ['/opt/cbm', '--flag'], project: 'my-proj', copy: '/tmp/run/cbm' });
  const servers = JSON.parse(out[out.indexOf('--mcp-config') + 1]).mcpServers;
  assert.deepEqual(servers['codebase-memory-mcp'], { command: '/opt/cbm', args: ['--flag'], env: { CBM_CACHE_DIR: '/tmp/run/cbm' } }, 'its own copy of the index');
  assert.deepEqual(servers.other, { command: 'x' }, 'the other servers stay');
  const denied = out[out.indexOf('--disallowedTools') + 1].split(',');
  for (const t of WRITE_TOOLS) assert.ok(denied.includes(`mcp__codebase-memory-mcp__${t}`), `${t} is not an agent's to call`);
  assert.match(out[out.indexOf('-p') + 1], /^Build it[\s\S]*project "my-proj"/);
  // mechlore: the server connected for every agent, and 0 of 8 builder and verifier runs ever called it
  const told = out[out.indexOf('-p') + 1];
  assert.match(told, /Before you read or grep source files to find code, ask the graph/, 'it says when to use it');
  assert.match(told, /ToolSearch.*select:mcp__codebase-memory-mcp__search_graph,mcp__codebase-memory-mcp__trace_path,mcp__codebase-memory-mcp__get_code_snippet/, 'and how to load its tools, which Claude Code defers');
  const renamed = ['claude', '-p', 'x', '--strict-mcp-config', '--mcp-config', JSON.stringify({ mcpServers: { graph: { command: 'npx', args: ['codebase-memory-mcp'] }, cbm: { command: '/usr/bin/codebase-memory-mcp' } } }), '--tools', 'Bash'];
  const graphed = withGraph(renamed, { cli: ['/opt/cbm'], project: 'p', copy: '/c' });
  const only = JSON.parse(graphed[graphed.indexOf('--mcp-config') + 1]).mcpServers;
  assert.deepEqual(Object.keys(only), ['codebase-memory-mcp'], 'the same server under another name (its own cache, every tool) is taken out');
  const answerOnly = ['claude', '-p', 'x', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--tools', ''];
  assert.deepEqual(withGraph(answerOnly, { cli: ['/opt/cbm'], project: 'p', copy: '/c' }), answerOnly, 'a run with no tools gets no server');
  assert.deepEqual(withGraph(['codex', 'exec', 'x'], { cli: ['/opt/cbm'], project: 'p', copy: '/c' }), ['codex', 'exec', 'x'], 'harnesses without a per-run MCP config are left alone');
});

test('a server that fails or answers nonsense gives no project and stops nothing', async () => {
  const root = repo();
  for (const cli of [['no-such-binary-here'], [process.execPath, '-e', 'console.log("hello")'], [process.execPath, '-e', 'process.exit(1)']]) {
    assert.equal(await indexCheckout(cli, root, { worktree: true }), undefined);
    assert.deepEqual(await forgetRemoved(cli, root, root), []);
  }
  assert.equal(projectLine(undefined), '');
});

test('only indexes of removed checkouts under the worktrees folder are deleted', async () => {
  const g = fake();
  const trees = temp();
  const elsewhere = temp();
  for (const d of [join(trees, 'gone'), join(trees, 'here'), elsewhere, `${trees}-other`]) {
    mkdirSync(d, { recursive: true });
    await indexCheckout(g.cli, d, { worktree: true });
  }
  for (const d of [join(trees, 'gone'), elsewhere, `${trees}-other`]) rmSync(d, { recursive: true });
  assert.equal((await forgetRemoved(g.cli, trees, trees)).length, 1);
  assert.deepEqual(g.all().map((/** @type {any} */ p) => p.root_path), [join(trees, 'here'), elsewhere, `${trees}-other`], "a person's own indexes are theirs");
});

test('steps do not rewrite a committed export: parallel merges do not conflict on it, and main can still change it', () => {
  const root = repo();
  const art = join('.codebase-memory', 'graph.db.zst');
  mkdirSync(join(root, '.codebase-memory'));
  writeFileSync(join(root, art), 'v1');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'export');
  const dir = `${root}-wt`;
  git(root, 'worktree', 'add', '-q', '-b', 'step', dir);
  dropArtifact(dir);
  assert.ok(!existsSync(join(dir, art)), 'with none there the indexer writes none');
  assert.equal(git(dir, 'status', '--porcelain').stdout, '');
  appendFileSync(join(dir, 'a.js'), 'y');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'step');
  assert.equal(git(dir, 'show', '--name-only', '--format=').stdout.trim(), 'a.js', 'not committed as deleted');
  writeFileSync(join(root, art), 'v2');
  git(root, 'commit', '-qam', 'export 2');
  assert.equal(git(dir, 'merge', '--no-edit', 'main').status, 0, "main's newer one merges in");
  assert.equal(git(root, 'merge', '--no-edit', 'step').status, 0);
  assert.equal(readFileSync(join(root, art), 'utf8'), 'v2');
});
