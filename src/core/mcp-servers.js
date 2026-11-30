import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { gitOut } from './git.js';

/**
 * The one answer to "which MCP servers will this agent have, here?". The tools check and the lean
 * Claude Code flags both ask it: two answers once let a goal pass the check and then reach an agent
 * that never had the tool.
 *
 * Each agent CLI reads its own files, in the repo and in the user's home. A server set up for one CLI
 * does nothing for another, and one set up for another project does nothing here.
 */
const SOURCES = /** @type {Record<string, { repo: string[], home: string[] }>} */ ({
  claude: { repo: ['.mcp.json'], home: ['.claude.json'] },
  omp: { repo: ['.mcp.json', '.omp/mcp.json'], home: ['.omp/agent/mcp.json'] },
  codex: { repo: ['.codex/config.toml'], home: ['.codex/config.toml'] },
  cursor: { repo: ['.cursor/mcp.json'], home: ['.cursor/mcp.json'] },
  gemini: { repo: ['.gemini/settings.json'], home: ['.gemini/settings.json'] },
  copilot: { repo: ['.vscode/mcp.json', '.mcp.json'], home: [] },
  opencode: { repo: ['opencode.json'], home: ['.config/opencode/opencode.json'] },
  amp: { repo: ['.amp/settings.json'], home: ['.config/amp/settings.json'] },
  windsurf: { repo: [], home: ['.codeium/windsurf/mcp_config.json'] },
});
/** MCP config files agent CLIs read in the repo; unknown agents (a custom autopilot.command) get these. */
export const MCP_FILES = ['.mcp.json', '.cursor/mcp.json', '.vscode/mcp.json', '.gemini/settings.json'];
const FALLBACK = { repo: MCP_FILES, home: [] };

const slash = (/** @type {string} */ p) => p.replace(/\\/g, '/').replace(/\/$/, '').toLowerCase();

/** @param {string} file @param {string} root @returns {Record<string, any>} name → server config */
function serversIn(file, root) {
  if (!existsSync(file)) return {};
  const text = readFileSync(file, 'utf8');
  if (file.endsWith('.toml')) return Object.fromEntries([...text.matchAll(/^\[mcp_servers\.([\w-]+)\]/gm)].map((m) => [m[1], {}]));
  let o;
  try {
    o = JSON.parse(text);
  } catch {
    return {}; // JSONC or hand-edited: the CLI reports its own parse errors
  }
  return { ...o.mcpServers, ...o.servers, ...o.mcp, ...o['amp.mcpServers'], ...projectScope(o, root) };
}

/**
 * The main checkout of a git worktree (a parallel worker's), or the folder itself.
 * @param {string} root
 */
function mainCheckout(root) {
  const common = gitOut(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  return basename(common) === '.git' ? dirname(common) : root;
}

/**
 * ~/.claude.json keeps servers added for one project under projects[<path>]: only this repo's. A
 * worker's worktree is the same project at another path, so it has its main checkout's too.
 * @param {any} o @param {string} root
 */
const projectScope = (o, root) => {
  const at = (/** @type {string} */ dir) => Object.entries(o.projects ?? {}).find(([p]) => slash(p) === slash(dir))?.[1]?.mcpServers ?? {};
  const main = mainCheckout(root);
  return slash(main) === slash(root) ? at(root) : { ...at(main), ...at(root) };
};

/**
 * MCP servers the agent will have in this repo, with their configs.
 * @param {string} root @param {string} agent
 * @param {{ lean?: boolean }} [opts]  lean Claude Code (autopilot.lean): the repo's and this project's servers, not the ones added for every project
 * @returns {Record<string, any>}
 */
export function agentMcpServers(root, agent, opts = {}) {
  const src = SOURCES[agent] ?? FALLBACK;
  const home = homedir();
  if (agent === 'claude' && opts.lean) return { ...serversIn(join(root, '.mcp.json'), root), ...projectScope(readConfigJson(join(home, '.claude.json')), root) };
  return Object.assign({}, ...src.repo.map((r) => serversIn(join(root, r), root)), ...src.home.map((h) => serversIn(join(home, h), root)));
}

/** Servers a lean run leaves out that a full one would have: added for every project. @param {string} root @param {string} agent */
export function leanLeavesOut(root, agent) {
  if (agent !== 'claude') return [];
  const lean = agentMcpServers(root, agent, { lean: true });
  return Object.keys(agentMcpServers(root, agent)).filter((n) => !(n in lean));
}

/** Where to add a server so this agent has it, for messages. @param {string} agent @param {boolean} [lean] */
export function whereToAdd(agent, lean) {
  if (agent === 'claude') return lean ? '.mcp.json (or `claude mcp add` in this project, without --scope user)' : '.mcp.json or ~/.claude.json';
  const src = SOURCES[agent] ?? FALLBACK;
  return [...src.repo, ...src.home.map((h) => `~/${h}`)].join(' or ');
}

/**
 * An agent CLI's JSON config, or {} when it is missing or not plain JSON (hand-edited, JSONC): the CLI reports its own parse errors.
 * @param {string} file
 * @returns {any}
 */
export function readConfigJson(file) {
  try {
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  } catch {
    return {};
  }
}
