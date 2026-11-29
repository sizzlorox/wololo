import { homedir } from 'node:os';
import { join } from 'node:path';
import { SMALL_WINDOW_MCP_TOOLS as AGENT_MCP_TOOLS } from '../core/config.js';
import { agentMcpServers, readConfigJson } from '../core/mcp-servers.js';
import { agentFiles, mcpServer, ownedBy, upsert } from './types.js';

const ours = ownedBy('claude');

/**
 * Lean headless runs. Every turn re-sends the whole context, so what loads before the agent does
 * anything is paid on every turn of every agent: measured in this repo, 44k tokens as Claude Code
 * starts by default, 13.7k lean. Lean means: project settings only (no user plugins, hooks, global
 * CLAUDE.md or personal skills), this project's MCP servers only, and the tools agents use.
 */
// ToolSearch keeps MCP tools deferred (loaded when an agent looks one up): without it Claude Code puts
// every MCP tool schema in every turn, and PixelLab alone made a turn 139k tokens instead of 13k.
const LEAN_TOOLS = ['Bash', 'Read', 'Edit', 'Write', 'Grep', 'Glob', 'WebFetch', 'WebSearch', 'TodoWrite', 'ToolSearch'];
/** User settings that make Claude Code reach its model at all (work setups: Bedrock, Vertex, a gateway): kept when the user's settings are skipped. */
const AUTH_KEYS = ['env', 'apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport', 'otelHeadersHelper', 'forceLoginMethod'];
/** wololo's reasoning levels to Claude Code's --effort. */
const EFFORT = /** @type {Record<string, string>} */ ({ off: 'low', minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' });

/**
 * The MCP servers a lean run gets (the shared answer the tools check uses too), with wololo trimmed:
 * it serves ~50 tools, 7.6k tokens of schemas on every turn, and agents call wololo through its CLI.
 * Keep the ones an agent reaches for, unless the project already chose (mcp.tools → --tools in args).
 * @param {string} root
 */
export function leanMcpServers(root) {
  const servers = agentMcpServers(root, 'claude', { lean: true });
  const w = servers.wololo;
  if (w && Array.isArray(w.args) && !w.args.includes('--tools')) servers.wololo = { ...w, args: [...w.args, '--tools', AGENT_MCP_TOOLS.join(',')] };
  return servers;
}

/** @param {string} root @param {boolean} tools */
function leanFlags(root, tools) {
  const auth = Object.fromEntries(Object.entries(readConfigJson(join(homedir(), '.claude', 'settings.json'))).filter(([k]) => AUTH_KEYS.includes(k)));
  return [
    '--setting-sources', 'project,local',
    // a run that only answers has no ToolSearch to defer MCP tools with: give it no servers at all
    '--strict-mcp-config', '--mcp-config', JSON.stringify({ mcpServers: tools ? leanMcpServers(root) : {} }),
    '--tools', ...(tools ? LEAN_TOOLS : ['']),
    ...(Object.keys(auth).length ? ['--settings', JSON.stringify(auth)] : []),
  ];
}

/** @type {import('./types.js').Adapter} */
export default {
  id: 'claude',
  label: 'Claude Code',
  binary: 'claude',
  skillDirs: ['.claude/skills'],
  stream: ['--output-format', 'stream-json', '--verbose'],
  model: (m) => ['--model', m],
  // Headless runs have nobody to approve a prompt: acceptEdits only pre-approves edits, so every
  // bash command (git, tests, builds) was refused. Full access, like the other agents' headless modes.
  headless: (prompt, { thinking, lean = true, root = process.cwd(), tools = true } = {}) => [
    'claude', '-p', prompt, '--permission-mode', 'bypassPermissions',
    ...(lean ? leanFlags(root, tools) : []),
    ...(thinking && EFFORT[thinking] ? ['--effort', EFFORT[thinking]] : []),
  ],
  ops: (ctx) => [
    { kind: 'block', path: 'CLAUDE.md', style: 'md', content: '@AGENTS.md' },
    { kind: 'json', path: '.mcp.json', merge: (o) => ({ ...o, mcpServers: { ...o.mcpServers, wololo: mcpServer(ctx) } }) },
    {
      kind: 'json',
      path: '.claude/settings.json',
      merge: (o) => {
        const h = { ...o.hooks };
        /** @param {string} event */
        const cmd = (event) => ({ type: 'command', command: ctx.hook('claude', event) });
        h.PreToolUse = upsert(h.PreToolUse, ours, { matcher: 'Bash', hooks: [cmd('pre-shell')] });
        h.PostToolUse = upsert(h.PostToolUse, ours, { matcher: 'Edit|Write|MultiEdit|NotebookEdit', hooks: [cmd('post-edit')] });
        h.Stop = upsert(h.Stop, ours, { hooks: [cmd('stop')] });
        h.SessionStart = upsert(h.SessionStart, ours, { hooks: [cmd('session-start')] });
        return { ...o, hooks: h };
      },
    },
    ...agentFiles('.claude/agents', ctx.agents, (a) => ({ name: a.name, description: a.description })),
  ],
};
