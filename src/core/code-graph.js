// codebase-memory-mcp (github.com/DeusData/codebase-memory-mcp) in worktrees. It keeps one index per
// checkout path in a cache of its own, and every query names the project it asks. So a parallel step's
// agent has no index until someone makes one, picks the main checkout's from the list and reads code that
// is not its own; and the index of a removed worktree stays in the cache for good.
import { existsSync, realpathSync, rmSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { run } from './exec.js';
import { git, gitOut } from './git.js';
import { agentMcpServers } from './mcp-servers.js';

/** The export a repo may commit. Where it exists, every index rewrites it. */
const ARTIFACT = '.codebase-memory';
/** Indexing Vite (3,000 files) takes 6 s. A step does not wait longer than this for a bigger repo. */
const INDEX_MS = 3 * 60_000;

/**
 * How to call the server's CLI, from the server the agents have, or undefined when they have none.
 * @param {string} root @param {string} agent @param {boolean} [lean]
 * @returns {string[] | undefined}
 */
export function codeGraph(root, agent, lean = true) {
  for (const [name, s] of Object.entries(agentMcpServers(root, agent, { lean }))) {
    // omp and opencode give the command and its arguments as one list
    const argv = [s?.command, s?.args].flat().filter((a) => typeof a === 'string');
    if (argv.length && /codebase-memory/.test(`${name} ${argv.join(' ')}`)) return argv;
  }
  return undefined;
}

/**
 * One tool call. undefined when it failed: the graph is a help, never a reason to stop a step.
 * @param {string[]} cli @param {string} cwd @param {string[]} args @param {number} [timeoutMs]
 */
async function call(cli, cwd, args, timeoutMs = 30_000) {
  const r = await run([...cli, 'cli', '--quiet', '--json', ...args], { cwd, timeoutMs });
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

/** @param {string[]} cli @param {string} cwd @returns {Promise<{ name: string, root_path: string }[]>} */
const projects = async (cli, cwd) => {
  const listed = (await call(cli, cwd, ['list_projects', '--format', 'json', '--limit', '1000']))?.projects;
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

/**
 * Bring the index of checkout `dir` up to date and return its project name, or undefined without one.
 * A step's worktree gets one; the main checkout's is only refreshed if a person made it, and not where
 * that would rewrite a committed export (the change would count as the step's).
 * @param {string[]} cli @param {string} dir @param {{ worktree?: boolean }} [opts]
 * @returns {Promise<string | undefined>}
 */
export async function indexCheckout(cli, dir, opts = {}) {
  if (!opts.worktree) {
    const known = (await projects(cli, dir)).find((p) => real(p.root_path) === real(dir))?.name;
    if (!known || (existsSync(join(dir, ARTIFACT)) && gitOut(dir, ['ls-files', '--', ARTIFACT]))) return known;
  }
  // --index-worktree: a person who set ignore_worktrees meant their own checkouts; this one is cleaned up
  const r = await call(cli, dir, ['index_repository', '--repo-path', dir, '--index-worktree', 'true'], INDEX_MS);
  return typeof r?.project === 'string' ? r.project : undefined;
}

/**
 * Delete the indexes of checkouts under `dir` that are gone.
 * @param {string[]} cli @param {string} cwd @param {string} dir
 * @returns {Promise<string[]>} their names
 */
export async function forgetRemoved(cli, cwd, dir) {
  const gone = (await projects(cli, cwd)).filter((p) => real(p.root_path).startsWith(`${real(dir)}${sep}`) && !existsSync(p.root_path));
  for (const p of gone) await call(cli, cwd, ['delete_project', '--project', p.name]);
  return gone.map((p) => p.name);
}

/** For every agent's prompt: whose code to ask for. @param {string | undefined} project */
export const projectLine = (project) =>
  project ? `\n\nThis code is indexed in codebase-memory-mcp as project "${project}": pass exactly that name to its tools. Other projects it lists, also ones with the same files, are other checkouts and not the code you are working on. Your own last edits can take half a minute to show: read those files directly.` : '';
