import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readRuns } from '../autopilot/usage.js';
import { readRun } from '../autopilot/transcript.js';
import { agentMcpServers, whereToAdd } from '../../core/mcp-servers.js';

/**
 * Tools a step depends on (an MCP server: an image generator, a database, a design tool) must be
 * there before the step starts, and actually be used before it lands. Without both, an agent told
 * to "use the PixelLab MCP" that has no such tool writes a stand-in instead and calls it done.
 */

/** Words that sit next to "MCP" / "MCP server" in prose but are not a server's name. */
const NOT_NAMES = new Set(['the', 'a', 'an', 'this', 'that', 'your', 'our', 'its', 'any', 'via', 'with', 'use', 'using', 'own', 'same', 'remote', 'local', 'http', 'stdio', 'wololo', 'is', 'are', 'was', 'be', 'to', 'for', 'and', 'or', 'of', 'in', 'on', 'it', 'if', 'as', 'by', 'from', 'config', 'configured', 'tools', 'tool', 'servers', 'server', 'calls', 'call']);

const norm = (/** @type {string} */ s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * MCP servers a text says it needs: "the `pixellab` MCP server", "PixelLab MCP", "MCP server figma".
 * @param {string} text
 * @returns {string[]} lower-case names in first-mention order
 */
export function mcpMentions(text) {
  const prefixes = [...text.matchAll(/(?:`([A-Za-z0-9][\w.-]*)`(?:['’]s)?\s+[Mm][Cc][Pp]|`?([A-Za-z][\w.-]*)`?(?:['’]s)?\s+MCP)\b/g)];
  const suffixes = [...text.matchAll(/\bMCP\s+server(?:(?::[ \t]*|\s+(?:named[ \t]+)?)`([A-Za-z0-9][\w.-]*)`|\s+`?([A-Za-z][\w.-]*)`?)/gi)];
  // A quoted prefix names this MCP already. Only another explicit quote can add a suffix name.
  const namedAt = new Set(prefixes.filter(m => m[1]).map(m => m.index + m[0].length - 'MCP'.length));
  const matches = [...prefixes, ...suffixes.filter(m => m[1] || !namedAt.has(m.index))];
  const found = new Set();
  for (const m of matches.sort((a, b) => a.index - b.index)) {
    const name = (m[1] ?? m[2]).toLowerCase();
    // Filter the original token first so an explicit "MCP server Local." stays required.
    const quoted = m[1] !== undefined;
    if (!quoted && NOT_NAMES.has(name)) continue;
    found.add(quoted ? name : name.replace(/\.+$/, ''));
  }
  return [...found];
}

/**
 * A goal plus the documents it points at (a BRIEF.md, a spec): requirements often live there.
 * @param {string} root @param {string} goal
 */
export function goalText(root, goal) {
  const docs = [...new Set(goal.match(/[\w./-]+\.(md|txt)\b/g) ?? [])].map((f) => join(root, f)).filter((f) => existsSync(f));
  return [goal, ...docs.map((f) => readFileSync(f, 'utf8'))].join('\n\n');
}

/**
 * The MCP servers one step needs: the ones it lists, when it lists them; otherwise those it names with "MCP", and the goal's servers it mentions by name
 * ("Art pass: PixelLab vertical slice" when the brief says the pixellab MCP server is there for art).
 * @param {{ title: string, body?: string, tools?: string[] }} step @param {string[]} goalServers
 */
export function stepTools(step, goalServers) {
  // a step that lists its tools says which it calls; one that only mentions a tool (a validator that
  // checks PixelLab ids) does not need it
  if (Array.isArray(step.tools)) return [...new Set(step.tools.map((t) => t.toLowerCase()))];
  const text = `${step.title}\n${step.body ?? ''}`;
  const named = goalServers.filter((g) => norm(text).includes(norm(g)));
  return [...new Set([...mcpMentions(text), ...named])];
}

/** @param {string[]} servers @param {string} root @param {string} agent @param {boolean} lean  autopilot.lean */
export const missingServers = (servers, root, agent, lean) => {
  const have = new Set(Object.keys(agentMcpServers(root, agent, { lean })).map(norm));
  return servers.filter((s) => !have.has(norm(s)));
};

/**
 * Can this goal start? Its MCP servers (named in it or in the docs it points at) must be there for the agent.
 * @param {string} root @param {string} goal @param {string} agent @param {boolean} lean  autopilot.lean
 * @returns {string | undefined} why not, and what to do
 */
export function goalBlocker(root, goal, agent, lean) {
  const absent = missingServers(mcpMentions(goalText(root, goal)), root, agent, lean);
  if (!absent.length) return undefined;
  const them = absent.length > 1 ? 'them' : 'it';
  const where = whereToAdd(agent, lean);
  return `not started: the goal needs the ${absent.join(', ')} MCP server${absent.length > 1 ? 's' : ''}, but ${agent} does not have ${them} for this project. Add ${them} to ${where}, then start the goal again. (A server set up for another CLI or another project does not count.)`;
}

/**
 * Servers no agent of this step called, judged from the transcripts of its runs.
 * @param {string} root @param {string[]} servers @param {{ task?: string, since: number }} scope
 */
export function unusedServers(root, servers, scope) {
  const runs = readRuns(root).map((r) => /** @type {any} */ (r)).filter((r) => (scope.task ? r.task === scope.task : true) && Date.parse(String(r.ts)) >= scope.since - 1000);
  const called = runs.flatMap((r) => readRun(root, String(r.transcript ?? r.id)).filter((e) => e.kind === 'call').map((e) => norm(e.tool ?? '')));
  return servers.filter((s) => !called.some((t) => t.includes(norm(s))));
}
