import { readJson, writeJson } from '../../core/files.js';
import { statePath } from '../../core/state.js';
import { runVerify } from '../verify/command.js';

/** Verify steps known to fail on main, with the commit they were seen failing at. @param {string} root */
const file = (root) => statePath(root, 'main-red.json');

/** @param {string} root @param {string[]} names @param {string} at */
export function markRed(root, names, at) {
  writeJson(file(root), { ...readJson(file(root), {}), ...Object.fromEntries(names.map((n) => [n, at])) });
}

/**
 * The verify steps that made a merge gate red but were already red on main before the merge, or null
 * when the merge itself broke something. Only verify (and the rubric, which scores verify) may be red;
 * every failing step must fail on main too. Call with the checkout reset to main as it was (`base`).
 * ponytail: step-level, so a step that fails on main and fails worse after the merge still counts as
 * pre-existing; compare failing test names if that lets breakage through.
 * @param {import('../../core/types.js').Ctx} ctx
 * @param {{ parts: { name: string, ok: boolean, failed?: string[] }[] }} gate
 * @param {string} base  main before the merge (a stable key, e.g. its heads as JSON)
 * @returns {Promise<string[] | null>}
 */
export async function alreadyRed(ctx, gate, base) {
  const red = gate.parts.filter((p) => !p.ok);
  if (red.some((p) => p.name !== 'verify' && p.name !== 'rubric')) return null;
  const failed = red.find((p) => p.name === 'verify')?.failed ?? [];
  if (!failed.length) return null;
  /** @type {Record<string, string>} */
  const known = readJson(file(ctx.root), {});
  const unknown = failed.filter((n) => known[n] !== base);
  if (unknown.length) {
    const r = await runVerify(ctx, { steps: unknown, stage: 'merge', record: false });
    if (r.results.some((x) => x.ok) || r.results.length < unknown.length) return null;
    markRed(ctx.root, unknown, base);
  }
  return failed;
}
