// codebase-memory-mcp (github.com/DeusData/codebase-memory-mcp) in worktrees. It keeps one index per
// checkout path in a cache of its own, and every query names the project it asks. So a parallel step's
// agent has no index until someone makes one, picks the main checkout's from the list and reads code that
// is not its own; and the index of a removed worktree stays in the cache for good.
import { accessSync, constants, cpSync, existsSync, mkdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join, resolve, sep } from 'node:path';
import { run } from './exec.js';
import { git, gitOut } from './git.js';
import { agentMcpServers } from './mcp-servers.js';
import { statePath } from './state.js';

/** The export a repo may commit. Where it exists, every index rewrites it. */
const ARTIFACT = '.codebase-memory';
/** Indexing Vite (3,000 files) takes 6 s. A step does not wait longer than this for a bigger repo. */
const INDEX_MS = 3 * 60_000;

/** omp and opencode give the command and its arguments as one list. @param {any} s @returns {string[]} */
const serverArgv = (s) => [s?.command, s?.args].flat().filter((a) => typeof a === 'string');

/** An MCP server entry that runs codebase-memory-mcp, whatever it is named. @param {string} name @param {any} s */
const isGraph = (name, s) => serverArgv(s).length > 0 && /codebase-memory/.test(`${name} ${serverArgv(s).join(' ')}`);

/**
 * How to call the server's CLI, from the server the agents have, or undefined when they have none.
 * @param {string} root @param {string} agent @param {boolean} [lean]
 * @returns {string[] | undefined}
 */
export function codeGraph(root, agent, lean = true) {
  for (const [name, s] of Object.entries(agentMcpServers(root, agent, { lean }))) {
    if (isGraph(name, s)) return serverArgv(s);
  }
  // installed but set up for every project only (its installer's way), which lean agents leave out.
  // From absolute PATH entries outside the checkout only: an agent can write a binary of that name there.
  const inside = (/** @type {string} */ p) => [root, process.cwd()].some((d) => real(p) === real(d) || real(p).startsWith(`${real(d)}${sep}`));
  const names = process.platform === 'win32' ? [`${GRAPH_SERVER}.exe`, `${GRAPH_SERVER}.cmd`] : [GRAPH_SERVER];
  const bin = (process.env.PATH ?? '').split(delimiter)
    .filter((d) => isAbsolute(d) && !inside(d))
    .flatMap((d) => names.map((n) => join(d, n)))
    .find((f) => isExecutable(f) && !inside(f));
  return bin ? [bin] : undefined;
}

/** @param {string} f */
const isExecutable = (f) => {
  try {
    accessSync(f, constants.X_OK);
    return statSync(f).isFile();
  } catch {
    return false;
  }
};

let copies = 0;

/**
 * Give one agent run the graph: index the checkout, copy the index into `scratch`, and return its argv
 * with the graph on, plus what removes the copy. A verifier hunting in a throwaway copy of the checkout
 * reads the checkout's index: the copy holds the same files. Without a server, or for an argv that takes
 * no per-run MCP config, the argv comes back as it was.
 * @param {string} root  the checkout (a step's worktree in a parallel run) @param {string[]} argv @param {string} scratch
 * @returns {Promise<{ argv: string[], offered: boolean, drop: () => void }>}
 */
export async function attachGraph(root, argv, scratch) {
  const none = { argv, offered: false, drop: () => {} };
  if (!argv.includes('--mcp-config') || argv[argv.indexOf('--tools') + 1] === '') return none;
  const cli = codeGraph(root, 'claude');
  if (!cli) return none;
  const cache = graphCache(root);
  const project = await indexCheckout(cli, root, { cache, worktree: Boolean(process.env.WOLOLO_WORKER) });
  if (!project || !existsSync(cache)) return none;
  const copy = join(scratch, `graph-${++copies}`);
  try {
    cpSync(cache, copy, { recursive: true });
  } catch {
    rmSync(copy, { recursive: true, force: true });
    return none;
  }
  return { argv: withGraph(argv, { cli, project, copy }), offered: true, drop: () => rmSync(copy, { recursive: true, force: true }) };
}

export const GRAPH_SERVER = 'codebase-memory-mcp';
/** Tools no agent gets: wololo indexes (once, before each agent), and the rest write outside the index's copy. */
export const WRITE_TOOLS = ['index_repository', 'delete_project', 'manage_adr', 'ingest_traces'];

/**
 * wololo's own index, apart from the person's ~/.cache: agents read private copies of it, so what one
 * run does to its copy never reaches the index the next role (a verifier, a judge) reads.
 * @param {string} root
 */
export const graphCache = (root) => statePath(root, 'codegraph');

/**
 * One tool call. undefined when it failed: the graph is a help, never a reason to stop a step.
 * @param {string[]} cli @param {string} cwd @param {string[]} args @param {number} [timeoutMs] @param {string} [cache]  CBM_CACHE_DIR
 */
async function call(cli, cwd, args, timeoutMs = 30_000, cache) {
  const r = await run([...cli, 'cli', '--quiet', '--json', ...args], { cwd, timeoutMs, env: cache ? { CBM_CACHE_DIR: cache } : {} });
  try {
    const answer = JSON.parse(r.stdout);
    return answer.isError ? undefined : JSON.parse(answer.content[0].text);
  } catch {
    return undefined;
  }
}

/** @param {string} p */
const real = (p) => {
  try {
    p = realpathSync.native(p);
  } catch {
    // gone: as it was named
  }
  const s = resolve(p);
  return process.platform === 'win32' ? s.toLowerCase() : s;
};

/** @param {string[]} cli @param {string} cwd @param {string} [cache] @returns {Promise<{ name: string, root_path: string }[]>} */
const projects = async (cli, cwd, cache) => {
  const listed = (await call(cli, cwd, ['list_projects', '--format', 'json', '--limit', '1000'], 30_000, cache))?.projects;
  return Array.isArray(listed) ? listed.filter((p) => typeof p?.name === 'string' && typeof p.root_path === 'string') : [];
};

/**
 * A worktree gives up a committed export: each step would commit its own rewrite of one binary file and
 * every merge would conflict on it. Marked skip-worktree and absent, as in a sparse checkout: git still has
 * it, and the indexer writes an export only where there is one.
 * @param {string} dir  a throwaway worktree
 */
export function dropArtifact(dir) {
  const tracked = gitOut(dir, ['ls-files', '--', ARTIFACT]).split('\n').filter(Boolean);
  if (!tracked.length || git(dir, ['update-index', '--skip-worktree', '--', ...tracked]).status !== 0) return;
  for (const f of tracked) rmSync(join(dir, f), { force: true });
}

/** Indexing runs one at a time in this process; a cold index of a big repo is hundreds of MB. */
let indexing = Promise.resolve();

/**
 * Bring the index of checkout `dir` up to date in `cache` and return its project name, or undefined
 * without one. The server's own auto-indexing goes off first: wololo indexes before each agent, and every
 * agent's server indexing on start is the spike this avoids. The main checkout is not indexed where that
 * would rewrite a committed export (the change would count as the step's).
 * @param {string[]} cli @param {string} dir @param {{ cache?: string, worktree?: boolean }} [opts]
 * @returns {Promise<string | undefined>}
 */
export async function indexCheckout(cli, dir, opts = {}) {
  const done = indexing.then(async () => {
    if (!opts.worktree && existsSync(join(dir, ARTIFACT)) && gitOut(dir, ['ls-files', '--', ARTIFACT])) {
      return (await projects(cli, dir, opts.cache)).find((p) => real(p.root_path) === real(dir))?.name;
    }
    if (opts.cache) {
      mkdirSync(opts.cache, { recursive: true });
      await run([...cli, 'config', 'set', 'auto_index', 'false'], { cwd: dir, timeoutMs: 30_000, env: { CBM_CACHE_DIR: opts.cache } });
    }
    // --index-worktree: a person who set ignore_worktrees meant their own checkouts; this one is cleaned up
    const r = await call(cli, dir, ['index_repository', '--repo-path', dir, '--index-worktree', 'true'], INDEX_MS, opts.cache);
    return typeof r?.project === 'string' ? r.project : undefined;
  });
  indexing = done.catch(() => undefined);
  return done;
}

/**
 * Delete the indexes of checkouts under `dir` that are gone.
 * @param {string[]} cli @param {string} cwd @param {string} dir @param {string} [cache]
 * @returns {Promise<string[]>} their names
 */
export async function forgetRemoved(cli, cwd, dir, cache) {
  const gone = (await projects(cli, cwd, cache)).filter((p) => real(p.root_path).startsWith(`${real(dir)}${sep}`) && !existsSync(p.root_path));
  for (const p of gone) await call(cli, cwd, ['delete_project', '--project', p.name], 30_000, cache);
  return gone.map((p) => p.name);
}

/**
 * The agent's argv with the graph on: its server reads `copy` (CBM_CACHE_DIR), the tools that write
 * are refused, and the prompt names its project. Only for a harness that takes a per-run MCP config
 * (lean Claude Code) and a run with tools; any other argv comes back unchanged.
 * @param {string[]} argv @param {{ cli: string[], project: string, copy: string }} g
 */
export function withGraph(argv, g) {
  const at = argv.indexOf('--mcp-config');
  const tools = argv.indexOf('--tools');
  const prompt = argv.indexOf('-p');
  if (at < 0 || prompt < 0 || (tools >= 0 && argv[tools + 1] === '')) return argv;
  const config = JSON.parse(argv[at + 1]);
  const server = { command: g.cli[0], ...(g.cli.length > 1 ? { args: g.cli.slice(1) } : {}), env: { CBM_CACHE_DIR: g.copy } };
  // the same server under another name would read the person's cache and offer every tool: only ours stays
  const others = Object.fromEntries(Object.entries(config.mcpServers ?? {}).filter(([name, s]) => !isGraph(name, s)));
  const out = [...argv];
  out[at + 1] = JSON.stringify({ ...config, mcpServers: { ...others, [GRAPH_SERVER]: server } });
  out[prompt + 1] = `${argv[prompt + 1]}${projectLine(g.project)}`;
  return [...out, '--disallowedTools', WRITE_TOOLS.map((t) => `mcp__${GRAPH_SERVER}__${t}`).join(',')];
}

/**
 * For every agent's prompt: when to use the graph, how to load its tools, and whose code to ask for.
 * mechlore: told only the project's name, 0 of 8 builder and verifier runs ever called it, though the
 * server connected for each; Claude Code defers MCP tools until ToolSearch loads them.
 * @param {string | undefined} project
 */
export const projectLine = (project) => {
  if (!project) return '';
  const tools = ['search_graph', 'trace_path', 'get_code_snippet'].map((t) => `mcp__${GRAPH_SERVER}__${t}`).join(',');
  return `\n\nThis code is indexed in a code graph (the ${GRAPH_SERVER} tools) as project "${project}". Before you read or grep source files to find code, ask the graph: search_graph finds a function, class or symbol by name, trace_path shows what calls it and what it calls, get_code_snippet reads just that code. Load its tools first with ToolSearch, query "select:${tools}". Pass exactly "${project}" as the project. Other projects it lists, also ones with the same files, are other checkouts. Your own last edits are not in it yet: read those files directly.`;
};
