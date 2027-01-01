import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { readRuns } from '../autopilot/usage.js';
import { readRun } from '../autopilot/transcript.js';
import { agentMcpServers, whereToAdd } from '../../core/mcp-servers.js';

/**
 * Tools a step depends on (an MCP server: an image generator, a database, a design tool) must be
 * there before the step starts, and actually be used before it lands. Without both, an agent told
 * to "use the PixelLab MCP" that has no such tool writes a stand-in instead and calls it done.
 */

/** Words that sit next to "MCP" / "MCP server" in prose but are not a server's name. */
const NOT_NAMES = new Set(['the', 'a', 'an', 'this', 'that', 'your', 'our', 'its', 'any', 'via', 'with', 'use', 'using', 'own', 'same', 'remote', 'local', 'http', 'stdio', 'wololo', 'is', 'are', 'was', 'be', 'to', 'for', 'and', 'or', 'of', 'in', 'on', 'it', 'if', 'as', 'by', 'from', 'config', 'configured', 'tools', 'tool', 'servers', 'server', 'calls', 'call', 'another', 'other', 'each', 'every', 'some', 'all', 'both', 'no', 'one', 'second', 'new', 'which', 'what']);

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
    // "<x> MCP client" is about a client of a server (mechlore: "when another MCP client disconnects"), not one to need
    if (!quoted && /^\s+clients?\b/i.test(text.slice(m.index + m[0].length))) continue;
    found.add(quoted ? name : name.replace(/\.+$/, ''));
  }
  return [...found];
}

/**
 * A goal plus the documents it points at (a BRIEF.md, a spec): requirements often live there. Not the
 * harness's own files: they say how agents work here, and the seeded verify-app skill's "e.g. Playwright
 * MCP" stopped a goal that only pointed at it.
 * @param {string} root @param {string} goal
 */
export function goalText(root, goal) {
  const docs = [...new Set(goal.match(/[\w./-]+\.(md|txt)\b/g) ?? [])].filter((f) => !/^(\.\/)?\.wololo\//.test(f)).map((f) => join(root, f)).filter((f) => existsSync(f));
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

const SHELL_TOOL = /bash|shell|exec|command|terminal/i;
const SCRIPT = /\.(?:py|js|mjs|cjs|ts|sh|rb)$/;
const INTERPRETER = /^(?:python[\d.]*|node|bash|sh|zsh|ruby|deno|bun|tsx|ts-node)$/;
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];

/** hostname and effective port of a URL, or undefined when it does not parse @param {string} s */
const endpoint = (s) => {
  if (!URL.canParse(s)) return undefined;
  const u = new URL(s);
  return { host: u.hostname, port: u.port || (u.protocol === 'https:' ? '443' : '80') };
};

/** What may stand before the program itself: a variable, or a wrapper that runs the rest of the line. */
const ASSIGNMENT = /^[A-Za-z_]\w*=/;
const WRAPPER = /^(?:time|timeout|nohup|env|nice|exec)$/;
/** an interpreter option after which the next word is not a script it runs */
const NO_SCRIPT = /^-[cem]$/;

/** Scripts a command runs: argv[0] of a segment, or an interpreter's first argument. @param {string} command */
const ranScripts = (command) => command.split(/&&|\|\||[;|&()\n]/).flatMap((seg) => {
  const words = seg.trim().split(/\s+/);
  while (words.length && (ASSIGNMENT.test(words[0]) || WRAPPER.test(words[0]))) {
    const wrapper = words.shift() ?? '';
    // the wrapper's own options and numbers: timeout -k 5 60
    while (WRAPPER.test(wrapper) && /^(?:-|\d)/.test(words[0] ?? '')) words.shift();
  }
  const [first = '', ...rest] = words;
  if (SCRIPT.test(first)) return [first];
  if (!INTERPRETER.test(basename(first))) return [];
  const at = rest.findIndex((w) => !w.startsWith('-') || NO_SCRIPT.test(w));
  return at >= 0 && SCRIPT.test(rest[at]) ? [rest[at]] : [];
});

/**
 * Does a shell command run a repo script that talks to this HTTP server, itself or through a script
 * beside it that it names (`from client import URL`)? A project's own client of the server uses it
 * as much as the agent's mcp__ call does. Only URL literals count, so a client that builds its URL
 * from parts, or is reached through a package import elsewhere, is not seen; script paths resolve
 * from the repo root, not from a `cd` earlier in the command.
 * @param {string} root @param {string} command @param {string} url
 */
export function reachesServer(root, command, url) {
  const want = endpoint(url);
  if (!want) return false;
  const hosts = LOOPBACK.includes(want.host) ? LOOPBACK : [want.host];
  const real = realpathSync(root);
  const inRepo = (/** @type {string} */ f) => {
    const rel = relative(real, realpathSync(f));
    return !!rel && !rel.startsWith('..') && !isAbsolute(rel);
  };
  const queue = [...new Set(ranScripts(command))].map((f) => resolve(root, f));
  const seen = new Set();
  while (queue.length) {
    const file = /** @type {string} */ (queue.shift());
    if (seen.has(file) || !existsSync(file) || !statSync(file).isFile() || !inRepo(file)) continue;
    seen.add(file);
    const text = readFileSync(file, 'utf8');
    const urls = (text.match(/https?:\/\/[^\s'"`)<>]+/g) ?? []).map(endpoint);
    if (urls.some((u) => u && hosts.includes(u.host) && u.port === want.port)) return true;
    const words = new Set(text.match(/\b[A-Za-z_][\w-]*\b/g));
    const ext = extname(file);
    queue.push(...readdirSync(dirname(file)).filter((f) => extname(f) === ext && words.has(basename(f, ext))).map((f) => join(dirname(file), f)));
  }
  return false;
}

/** A shell call's command: transcripts keep its input as JSON ({"command": ...}) or as the plain command. @param {string} text */
const commandOf = (text) => {
  try {
    return String(JSON.parse(text).command ?? text);
  } catch {
    return text;
  }
};

/**
 * Servers no agent of this step called, judged from the transcripts of its runs: an mcp__ call, or a
 * shell command that runs a repo script reaching the server's URL. A board task is every run with its id,
 * also from before a stop and a resume; a lone goal has no id, so it is every run since it started.
 * @param {string} root @param {string[]} servers @param {{ task?: string, since: number, agent?: string, lean?: boolean }} scope
 */
export function unusedServers(root, servers, scope) {
  const runs = readRuns(root).map((r) => /** @type {any} */ (r)).filter((r) => (scope.task ? r.task === scope.task : Date.parse(String(r.ts)) >= scope.since - 1000));
  const calls = runs.flatMap((r) => readRun(root, String(r.transcript ?? r.id)).filter((e) => e.kind === 'call'));
  const configs = Object.entries(scope.agent ? agentMcpServers(root, scope.agent, { lean: scope.lean }) : {});
  const urlOf = (/** @type {string} */ s) => configs.find(([name]) => norm(name) === norm(s))?.[1]?.url;
  return servers.filter((s) => {
    if (calls.some((e) => norm(e.tool ?? '').includes(norm(s)))) return false;
    const url = urlOf(s);
    return !(typeof url === 'string' && calls.some((e) => SHELL_TOOL.test(e.tool ?? '') && reachesServer(root, commandOf(e.text ?? ''), url)));
  });
}
