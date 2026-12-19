import { run } from '../../core/exec.js';

/** @typedef {{argv: string[], code: number, contains: string}} Probe */

/** Trusted operator input only. Do not pass case definitions to the model or store them in the repo.
 * @param {string} text @returns {Probe[]} */
export function parseCases(text) {
  const cases = JSON.parse(text);
  if (!Array.isArray(cases) || !cases.length || !cases.every(c =>
    Array.isArray(c?.argv) && c.argv.length && c.argv.every((/** @type {unknown} */ s) => typeof s === 'string')
    && c.argv[0].trim() && Number.isInteger(c.code) && typeof c.contains === 'string' && c.contains.trim()
  )) throw new Error('expected a nonempty JSON array of {argv: string[], code: integer, contains: string} on stdin');
  return cases;
}

/** @param {string} root @param {Probe[]} cases */
export async function replay(root, cases) {
  const results = [];
  for (const c of cases) {
    const result = await run(c.argv, { cwd: root, timeoutMs: 30000 });
    if (result.timedOut || result.code < 0) throw new Error('private probe did not complete');
    results.push(result.code === c.code && (result.stdout + '\n' + result.stderr).includes(c.contains));
  }
  return results;
}

/** @param {boolean[]} before @param {boolean[]} after */
export const losses = (before, after) => before.filter((ok, i) => ok && !after[i]).length;
