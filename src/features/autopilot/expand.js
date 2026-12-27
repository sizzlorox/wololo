import { join } from 'node:path';
import { lstatSync } from 'node:fs';
import { writeJson } from '../../core/files.js';
import { measurement, observe, PROBE, SUITE } from '../verify/measurements.js';
import { researchSource } from './evidence.js';
import { replyJson } from './research.js';
import { readEvents } from '../../core/state.js';

/** Share rejection counts across runs. Only reuse feedback from this run.
 * @param {string} root */
export function proposalHistory(root) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  /** @type {Map<string, string[]>} */
  const byTarget = new Map();
  /** @type {{target: string, detail: string}[]} */
  const recent = [];
  /** @param {string} target */
  function count(target) {
    const attempts = counts.get(target) ?? 0;
    counts.delete(target);
    counts.set(target, attempts + 1);
    if (counts.size > 20) {
      const oldest = [...counts.keys()][0];
      counts.delete(oldest);
      byTarget.delete(oldest);
    }
  }
  for (const e of readEvents(root, 'hillclimb')) {
    if (typeof e.target !== 'string' || !/^[a-z][a-z0-9_-]{0,47}$/.test(e.target) || e.expansion?.spec?.id !== e.target) continue;
    if (e.ok === false) count(e.target);
    if (e.ok === true) counts.delete(e.target);
  }
  return {
    /** @param {string} target */
    accept(target) {
      counts.delete(target);
      byTarget.delete(target);
    },
    /** @param {string} target @param {string} detail */
    reject(target, detail) {
      if (target !== 'expansion') {
        count(target);
        byTarget.set(target, [...(byTarget.get(target) ?? []), detail].slice(-3));
      }
      recent.push({ target, detail });
      if (recent.length > 3) recent.shift();
    },
    /** @param {string} target */
    feedback: target => byTarget.get(target) ?? [],
    plan: () => [
      'Prefer a different workflow over previously rejected targets, including renamed variants. Revisit a gap only with a materially different approach.',
      'Recent rejected targets and counts across runs: ' + JSON.stringify(Object.fromEntries(counts)),
      'Recent rejections for planning only: ' + JSON.stringify(recent.filter(p => p.target === 'expansion' || counts.has(p.target))),
    ].join('\n'),
  };
}

/** @typedef {import('../verify/measurements.js').Measurement} Measurement */
/** @typedef {import('../score/command.js').Criterion} Criterion */

/** @param {Criterion[]} metrics @param {Record<string,number>} values */
export function saturated(metrics, values) {
  return metrics.every(({id, min = 0, max = 1}) => (values[id] - min) / (max - min) >= 1);
}

/** @param {Measurement} spec @returns {Criterion} */
export function criterion(spec) {
  return { type: 'metric', id: spec.id, min: 0, max: spec.cases.length, question: spec.finding };
}

/**
 * The independent reviewer gets only the inputs. The parent compares both sets of labels
 * and demands reproducible examples of a gap and of working behavior before any edits.
 * @param {string} root @param {string} base @param {Measurement[]} saved @param {Criterion[]} criteria
 * @param {(role: string, prompt: string) => Promise<string>} ask
 * @param {string} feedback
 * @param {Measurement} [retry] Recheck the original cases from scratch after a rejected implementation.
 */
export async function expand(root, base, saved, criteria, ask, feedback, retry) {
  const spec = retry ?? measurement(replyJson(await ask('planner', [
    `Expand measurement coverage. Read ${PROBE} for the input and output contract. Research a user-visible gap beyond ${criteria.map(c => c.id).join(', ')}.`,
    'No edits. Cite a real repo-relative file:line supporting intended behavior. Supply 2–8 distinct inputs for one workflow, with a failing example and a passing control. No scripts, commands or secrets.',
    'Use a new failing input. Existing controls may be reused unchanged. Explain the expected behavior, the failure and a falsifiable fix.',
    feedback,
    'Prefer an uncovered product surface. For a text response you may design a new probe by adding "probe":{"view":"one supported input"} to the JSON. Each case input then means a literal case-sensitive substring of that response. Expected is present or absent. Include a working positive, a working negative and a failing example. Check meaningful user behavior, never incidental phrasing.',
    'Text views already covered: ' + JSON.stringify(saved.flatMap(s => s.probe ? [s.probe.view] : [])),
    'Return only JSON {"id":"lowercase_id","source":"file:line","finding":"...","hypothesis":"...","cases":[{"input":"...","expected":"..."}]}.',
  ].join('\n'))));
  if (criteria.some(c => c.id.toLowerCase() === spec.id)) throw new Error('duplicate measurement id');
  if (/^https?:/i.test(spec.source) || !researchSource(root, base, spec.source)) throw new Error('invalid measurement citation');
  const previous = new Map(saved.filter(s => s.probe?.view === spec.probe?.view).flatMap(s => s.cases.map(c => [c.input, c.expected])));
  if (spec.cases.some(c => previous.has(c.input) && previous.get(c.input) !== c.expected)) throw new Error('conflicting expectation');
  if (spec.cases.every(c => previous.has(c.input))) throw new Error('repeated measurement inputs');
  const review = replyJson(await ask('verifier', [
    `Validate these inputs against the product contract independently. Read ${PROBE} and the docs and tests. No edits. Predict intended outputs in input order, not current behavior.`,
    'Reject ambiguous, trivial, unsafe or irrelevant cases. Cite evidence for your predictions.',
    ...(spec.probe ? ['For ' + JSON.stringify(spec.probe) + ' predict present or absent for each literal case-sensitive substring of the response.'] : []),
    JSON.stringify(spec.cases.map(c => c.input)),
    'Return only JSON {"pass":true,"outputs":["..."],"evidence":"..."}',
  ].join('\n')));
  if (review?.pass !== true || typeof review.evidence !== 'string' || !review.evidence.trim()
    || JSON.stringify(review.outputs) !== JSON.stringify(spec.cases.map(c => c.expected))) {
    throw new Error('independent measurement review disagreed: ' + String(review?.evidence ?? 'no evidence'));
  }
  const [first] = await observe(root, [spec]);
  const [second] = await observe(root, [spec]);
  if (JSON.stringify(first.actual) !== JSON.stringify(second.actual)) throw new Error('unstable measurement baseline');
  if (!first.hits || first.hits === first.total) throw new Error('need both a reproducible gap and a passing control');
  if (spec.probe && new Set(first.actual.filter((value, i) => value === spec.cases[i].expected)).size !== 2) {
    throw new Error('text probe needs working positive and negative controls');
  }
  return { spec, review, baseline: first };
}

/** Write only validated data, after rejecting all agent edits to the verification policy.
 * @param {string} root @param {Measurement} spec */
export function saveMeasurement(root, spec) {
  const folder = join(root, SUITE);
  const dir = lstatSync(folder, { throwIfNoEntry: false });
  const name = SUITE + '/' + spec.id + '.json';
  if (!lstatSync(join(root, '.wololo')).isDirectory() || (dir && !dir.isDirectory()) || lstatSync(join(root, name), {throwIfNoEntry:false})) {
    throw new Error('unsafe measurement destination');
  }
  writeJson(join(root, name), spec);
  return name;
}
