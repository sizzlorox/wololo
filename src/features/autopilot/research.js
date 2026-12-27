import { researchSource } from './evidence.js';
import { replyJson } from './reply.js';

export const discoveryPrompt = [
  'Research this product read-only. Use its docs, CLI, user reports and history to identify 3 to 5 distinct reproducible user problems.',
  'Prioritize important ordinary workflows with a measurable gap. Include concrete inputs, expected results, a higher-is-better count of successful cases, and a guard against gaming each measure.',
  'Use quick, deterministic, offline functional probes. No benchmarks, load tests, commands that modify user state, or edits.',
  'Return only JSON {"metrics":[{"id":"short_id","source":"relative/file:line","workflow":"user problem and example inputs","measure":"expected behavior and how to count it","guard":"regression to prevent"}]}.',
].join('\n');

/** Proposed workflows are data only. No generated commands become executable config.
 * @param {string} root @param {string} base @param {string} reply */
export function proposals(root, base, reply) {
  const { metrics } = replyJson(reply);
  if (!Array.isArray(metrics) || !metrics.length || metrics.length > 10) throw new Error('expected 1–10 proposed metrics');
  const ids = new Set();
  return metrics.map(({ id, source, workflow, measure, guard }) => {
    if (![id, source, workflow, measure, guard].every(s => typeof s === 'string' && s.trim())
      || !/^[a-z][a-z0-9_-]*$/i.test(id) || ids.has(id) || !researchSource(root, base, source)) throw new Error('invalid or duplicate metric proposal');
    ids.add(id);
    return { id, source, workflow, measure, guard };
  });
}

/** Prefer untried outcomes, then the weakest. Revisit the least recently tried on a plateau.
 * @param {import('../score/command.js').Criterion[]} metrics @param {Record<string, number>} values @param {string[]} history */
export function chooseMetric(metrics, values, history) {
  const ranked = metrics.map(({ id, min = 0, max = 1 }) => ({
    id, score: (values[id] - min) / (max - min), last: history.lastIndexOf(id),
  }));
  return ranked.sort((a, b) => Number(a.score >= 1) - Number(b.score >= 1) || a.last - b.last || a.score - b.score)[0].id;
}
