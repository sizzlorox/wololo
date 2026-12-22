import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { ADAPTERS } from '../../adapters/index.js';
import { loadConfig } from '../../core/config.js';
import { readText, writeText } from '../../core/files.js';
import { roleOf } from './roles.js';

/** @param {string} path @param {string} content */
const writeIfChanged = (path, content) => {
  if (readText(path) !== content) writeText(path, content);
};

/** @param {string} root @returns {Record<string, string> | undefined} */
function currentModels(root) {
  try {
    return loadConfig(root).autopilot.models ?? {};
  } catch {
    return undefined; // an invalid file mid-edit: keep the run's config
  }
}

const PEERS = fileURLToPath(new URL('./peers/peers.cjs', import.meta.url));
const PEERS_OMP = fileURLToPath(new URL('./peers/peers-omp.js', import.meta.url));

/**
 * A parallel worker (WOLOLO_WORKER set) loads the peer hook for this run only: claims checked before
 * edits, messages from the other agents after every tool call. Harnesses without per-run hooks get
 * the other agents' notes in their prompt only.
 * @param {string} agent
 * @returns {string[]}
 */
export function peerArgs(agent) {
  if (!process.env.WOLOLO_WORKER) return [];
  if (agent === 'omp') return [`--hook=${PEERS_OMP}`];
  if (agent === 'claude') {
    const cmd = (/** @type {string} */ mode) => [{ type: 'command', command: `node ${JSON.stringify(PEERS)} ${mode}` }];
    return ['--settings', JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Edit|Write|MultiEdit|NotebookEdit', hooks: cmd('pre') }], PostToolUse: [{ matcher: '*', hooks: cmd('post') }] } })];
  }
  return [];
}

/**
 * Several `--settings` flags (lean auth settings, a parallel worker's peer hooks) become one: the
 * CLI keeps only one of them.
 * @param {string[]} argv
 */
function mergeSettings(argv) {
  const at = argv.flatMap((a, i) => (a === '--settings' ? [i] : []));
  if (at.length < 2) return argv;
  const merged = at.reduce((o, i) => {
    const s = JSON.parse(argv[i + 1]);
    // per event, both lists: the user's policy hooks and a worker's peer hooks both watch PreToolUse
    const hooks = { ...o.hooks };
    for (const [event, groups] of Object.entries(s.hooks ?? {})) hooks[event] = [...(hooks[event] ?? []), ...groups];
    return { ...o, ...s, hooks };
  }, /** @type {any} */ ({}));
  if (!Object.keys(merged.hooks).length) delete merged.hooks;
  return [...argv.filter((_, i) => !at.includes(i) && !at.includes(i - 1)), '--settings', JSON.stringify(merged)];
}

/**
 * The argv that runs one headless agent turn with this prompt.
 * @param {import('../../core/config.js').Config} config
 * @param {string} agent
 * @param {string} prompt
 * @param {{ tools?: boolean, root?: string, role?: string }} [opts]  tools: false for a run that only answers;
 *   root: read the model from wololo.config.json now (the TUI can change it while autopilot runs);
 *   role: the run's role id or label ("verifier (edge cases)"), picking autopilot.roles[role]: a cheaper model or less thinking for routine roles
 */
export function agentArgv(config, agent, prompt, opts = {}) {
  if (config.autopilot.command?.length) return config.autopilot.command.map((a) => a.replaceAll('{prompt}', prompt));
  const adapter = ADAPTERS[agent];
  if (!adapter?.headless) throw new Error(`agent "${agent}" has no headless mode; set autopilot.command in wololo.config.json`);
  const role = opts.role ? config.autopilot.roles?.[roleOf(opts.role)] : undefined;
  // a role's model is per agent CLI, like autopilot.models: "haiku" means nothing to omp.
  // The file as it is now wins, including a model cleared back to the default.
  const model = role?.models?.[agent] ?? ((opts.root && currentModels(opts.root)) || config.autopilot.models || {})[agent];
  const { role: _role, ...rest } = opts;
  const run = { contextWindow: config.autopilot.contextWindow, thinking: role?.thinking ?? config.autopilot.thinking, lean: config.autopilot.lean ?? true, ...rest };
  if (opts.root) for (const f of adapter.runFiles?.(run) ?? []) writeIfChanged(join(opts.root, f.path), f.content);
  const headless = adapter.headless(prompt, run);
  return mergeSettings([...headless, ...(model && adapter.model ? adapter.model(model) : []), ...(adapter.stream ?? []), ...peerArgs(agent)]);
}
