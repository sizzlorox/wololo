import { run } from '../../core/exec.js';
import { leanLeavesOut } from '../../core/mcp-servers.js';
import { agentArgv } from './argv.js';

/**
 * What an agent loads before it does anything, measured with the exact command autopilot starts it
 * with. Every turn re-sends it, so it is the fixed cost of every turn of every agent. Real runs, so a
 * claim like "lean saves 70%" stays checkable: rerun this after changing the setup.
 */

const PROMPT = 'Reply with just: ok';

/**
 * The autopilot argv, made to answer once and report usage: JSON output instead of the event stream.
 * @param {string[]} argv @param {string} [model]
 */
export function measureArgv(argv, model) {
  const out = [...argv];
  const fmt = out.indexOf('--output-format');
  if (fmt >= 0) out.splice(fmt, 2, '--output-format', 'json');
  const verbose = out.indexOf('--verbose');
  if (verbose >= 0) out.splice(verbose, 1);
  const m = out.indexOf('--model');
  if (model && m >= 0) out[m + 1] = model;
  else if (model) out.push('--model', model);
  return out;
}

/**
 * Context tokens of the first turn, from `claude -p --output-format json` output.
 * @param {string} stdout
 * @returns {number | undefined}
 */
export function firstTurnTokens(stdout) {
  try {
    const u = JSON.parse(stdout).usage;
    return (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
  } catch {
    return undefined;
  }
}

/** @type {import('../../core/types.js').Command} */
export const measureCommand = {
  name: 'autopilot measure',
  summary: 'Measure what each agent loads before its first turn (paid again on every turn), with the exact command autopilot starts it with: lean, full, and answer-only. Runs the real agent a few times on a tiny prompt.',
  mcp: false,
  options: {
    agent: { type: 'string', description: 'Agent CLI (default: autopilot.agent)' },
    model: { type: 'string', description: 'Model for the measurement (default: haiku for claude; the fixed cost barely depends on the model)' },
  },
  async run(input, ctx) {
    const agent = input.agent ?? ctx.config.autopilot.agent;
    if (agent !== 'claude' || ctx.config.autopilot.command?.length) return { ok: false, summary: `measuring needs the claude agent (it reports usage per run); autopilot runs ${ctx.config.autopilot.command?.length ? 'a custom autopilot.command' : agent}`, exitCode: 2 };
    const model = input.model ?? 'haiku';
    /** @param {boolean} lean @param {boolean} [tools] */
    const once = async (lean, tools = true) => {
      const config = { ...ctx.config, autopilot: { ...ctx.config.autopilot, lean } };
      const argv = measureArgv(agentArgv(config, agent, PROMPT, { root: ctx.root, role: tools ? 'builder' : 'splitter', tools }), model);
      const r = await run(argv, { cwd: ctx.root, timeoutMs: 180_000 });
      return { tokens: firstTurnTokens(r.stdout), error: r.code ? (r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ') : '' };
    };
    const lean = await once(true);
    const full = await once(false);
    const answer = await once(true, false);
    const row = (/** @type {string} */ name, /** @type {{ tokens?: number, error: string }} */ r) => `${name.padEnd(12)} ${r.tokens !== undefined ? `${r.tokens.toLocaleString('en')} tokens` : `failed: ${r.error}`}`;
    const ran = [lean, full, answer].every((r) => r.tokens !== undefined);
    const saved = lean.tokens && full.tokens ? Math.round((1 - lean.tokens / full.tokens) * 100) : 0;
    // lean heavier than full means something now loads eagerly (an MCP server's schemas, once): a regression, not a saving
    const ok = ran && saved > 0;
    const left = leanLeavesOut(ctx.root, agent);
    const n = (/** @type {number | undefined} */ t) => t?.toLocaleString('en');
    return {
      ok,
      summary: !ran
        ? 'a measurement failed: the agent did not start with these flags'
        : saved > 0
          ? `lean agents start with ${n(lean.tokens)} tokens, ${saved}% less than a full start (${n(full.tokens)})`
          : `lean agents start with MORE tokens than a full start (${n(lean.tokens)} vs ${n(full.tokens)}): something loads eagerly in lean mode, likely MCP tool schemas`,
      details: [row('lean', lean), row('full', full), row('answer-only', answer), ...(left.length ? [`lean leaves out MCP servers added for every project: ${left.join(', ')}`] : [])],
      data: { lean: lean.tokens, full: full.tokens, answerOnly: answer.tokens, leftOut: left },
    };
  },
};
