import { metricValue } from '../score/command.js';
import { git } from '../../core/git.js';
import { readEvents } from '../../core/state.js';

/** Report the incumbent after each decision, never the measurements of a rejected patch.
 * @param {string} root */
export function climbHistory(root) {
  const events = readEvents(root, 'hillclimb');
  const branch = events.at(-1)?.branch;
  if (!branch) return { ok: true, summary: 'No hillclimb rounds recorded', data: { rounds: [] } };
  const run = events.filter(e => e.branch === branch);
  const { baseline, kept, rounds } = retainedResults(run);
  return {
    ok: true, summary: `${branch} · kept ${kept}/${rounds.length}`,
    details: [`start ${run[0].base.slice(0, 8)} ${JSON.stringify(baseline)}`, ...rounds.map(r =>
      `${r.round} ${r.target ?? '-'} ${r.kept ? 'kept' : 'rejected'} ${r.head.slice(0, 8)} ${r.kept ? JSON.stringify(r.values) : r.reason}`)],
    data: { branch, baseline, rounds },
  };
}

/** Chronological decisions for one run. @param {any[]} run */
export function retainedResults(run) {
  const baseline = { ...run[0].initial };
  if (run[0].expansion) delete baseline[run[0].target];
  let values = baseline;
  let kept = 0;
  const rounds = run.map(e => {
    if (e.ok) {
      values = e.after.values;
      kept++;
    }
    return {
      round: e.round, target: e.target, kept: e.ok, head: e.ok ? e.candidate : e.base,
      values, reason: e.reason, source: e.research?.source, review: e.review, holdout: e.holdout, expansion: e.expansion,
    };
  });
  return { baseline, kept, rounds };
}

/** Check the citation, leaving relevance and remote content to the reviewer.
 * @param {string} root @param {string} base @param {string} source */
export function researchSource(root, base, source) {
  if (/^https?:\/\/\S+$/i.test(source) && URL.canParse(source)) return true;
  const match = /^([^:\n]+):([1-9]\d*)$/.exec(source);
  if (!match) return false;
  const file = git(root, ['cat-file', 'blob', base + ':' + match[1]]);
  return file.status === 0 && !!file.stdout.split('\n')[Number(match[2]) - 1]?.trim();
}

/** @typedef {import('../score/command.js').Criterion} Criterion */
/** @typedef {Record<string, number>} Values */
/** @typedef {{ before: Values, after: Values }} Pair */

/** @param {Criterion[]} metrics @param {string} root */
export async function measure(metrics, root) {
  const entries = [];
  for (const m of metrics) entries.push([m.id, await metricValue(m, root, true)]);
  return Object.fromEntries(entries);
}

/**
 * Compare ranges, so a lucky outlier cannot win. Direction comes from the rubric.
 * @param {Criterion[]} metrics @param {Pair[]} samples @param {string} target @param {number} margin
 */
export function compare(metrics, samples, target, margin) {
  if (samples.length < 6 || !metrics.some(m => m.id === target)) return 'insufficient evidence';
  for (const m of metrics) {
    const direction = Math.sign((m.max ?? 1) - (m.min ?? 0));
    const before = samples.map(p => direction * p.before[m.id]);
    const after = samples.map(p => direction * p.after[m.id]);
    if (!direction || ![...before, ...after].every(Number.isFinite)) return `invalid evidence: ${m.id}`;
    const gain = Math.min(...after) - Math.max(...before);
    if (m.id === target) {
      if (gain <= 0 || gain < margin) return `no repeatable gain: ${m.id}`;
    } else if (gain < 0) return `regression or noise: ${m.id}`;
  }
  return '';
}
