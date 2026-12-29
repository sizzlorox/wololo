import { GRAPH_SERVER } from '../../core/code-graph.js';
import { readRun } from '../autopilot/transcript.js';
import { readRuns } from '../autopilot/usage.js';

/** Runs offered the graph before a role that never calls it fails: fewer is too few to tell. */
const ENOUGH = 3;
const DAY = 24 * 3600_000;

/** "verifier (edge cases…)" and "builder · <step>" are the verifier and the builder. @param {string} role */
const roleName = (role) => role.split(' (')[0].split(' · ')[0];

/**
 * Per role, the agent runs since `since` that were offered the code graph and those that called it.
 * @param {string} root @param {number} since  ms epoch
 * @returns {{ role: string, offered: number, used: number }[]}
 */
export function graphUse(root, since) {
  /** @type {Map<string, { role: string, offered: number, used: number }>} */
  const rows = new Map();
  for (const r of readRuns(root).map((x) => /** @type {any} */ (x))) {
    if (!r.graph || Date.parse(String(r.ts)) < since) continue;
    const role = roleName(String(r.role ?? '?'));
    const row = rows.get(role) ?? { role, offered: 0, used: 0 };
    row.offered++;
    if (readRun(root, String(r.transcript ?? r.id)).some((e) => e.kind === 'call' && (e.tool ?? '').startsWith(`mcp__${GRAPH_SERVER}__`))) row.used++;
    rows.set(role, row);
  }
  return [...rows.values()].sort((a, b) => a.role.localeCompare(b.role));
}

/**
 * The doctor's line on the last day's use of the graph, or undefined when no run was offered it.
 * @param {string} root @returns {[boolean, string] | undefined}
 */
export function graphCheck(root) {
  const rows = graphUse(root, Date.now() - DAY);
  if (!rows.length) return undefined;
  const never = rows.filter((r) => r.offered >= ENOUGH && r.used === 0);
  const use = rows.map((r) => `${r.role} ${r.used}/${r.offered}`).join(', ');
  return [never.length === 0, never.length
    ? `code graph offered but unused in the last day: ${never.map((r) => `${r.role} never called it in ${r.offered} run(s)`).join('; ')} (runs that used it: ${use})`
    : `code graph used in the last day (runs that used it): ${use}`];
}
