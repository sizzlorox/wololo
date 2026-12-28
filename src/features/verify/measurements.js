import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { run } from '../../core/exec.js';
import { readJson } from '../../core/files.js';

/** @typedef {{input: string, expected: string}} Example */
/** @typedef {{id: string, source: string, finding: string, hypothesis: string, cases: Example[], probe?: {view:string}}} Measurement */
export const PROBE = '.wololo/probe.mjs';
export const SUITE = '.wololo/measurements';

/** @param {unknown} s */
const text = s => typeof s === 'string' && s.length <= 1000 && s.trim().length > 0;

/** Only data crosses from the researcher to the project-owned probe.
 * @param {any} raw @returns {Measurement} */
export function measurement(raw) {
  const { id, source, finding, hypothesis, cases, probe } = raw ?? {};
  const wrong = [
    !(text(id) && /^[a-z][a-z0-9_-]{0,47}$/.test(id)) && 'id must match ^[a-z][a-z0-9_-]{0,47}$',
    ...Object.entries({ source, finding, hypothesis }).map(([k, v]) => !text(v) && `${k} must be 1-1000 characters of text`),
    !(Array.isArray(cases) && cases.length >= 2 && cases.length <= 8) && 'cases must be an array of 2 to 8',
  ].filter(Boolean);
  if (wrong.length) throw new Error(`invalid measurement proposal: ${wrong.join('; ')}`);
  const inputs = new Set();
  /** @type {Example[]} */
  const examples = /** @type {any[]} */ (cases).map(c => {
    if (!text(c?.input) || !text(c.expected)) throw new Error('invalid measurement case: input and expected must be 1-1000 characters of text');
    if (inputs.has(c.input)) throw new Error(`duplicate measurement case: ${c.input.slice(0, 80)}`);
    inputs.add(c.input);
    return { input: c.input, expected: c.expected };
  });
  const spec = { id, source, finding, hypothesis, cases: examples };
  if (probe === undefined) return spec;
  const wrongProbe = [
    !(text(probe?.view) && Object.keys(probe).length === 1) && 'probe must be exactly {view: text}',
    cases.length < 3 && 'a text probe needs at least 3 cases',
    !examples.every(c => ['present','absent'].includes(c.expected)) && 'a text probe case expects "present" or "absent"',
  ].filter(Boolean);
  if (wrongProbe.length) throw new Error(`invalid text probe: ${wrongProbe.join('; ')}`);
  return { ...spec, probe: {view:probe.view} };
}

/** @param {string} root */
export function measurements(root) {
  const dir = join(root, SUITE);
  if (!existsSync(dir)) return [];
  if (!lstatSync(dir).isDirectory()) throw new Error('expected a measurements directory');
  return readdirSync(dir).filter(f => f.endsWith('.json')).sort().map(f => {
    const path = join(dir, f);
    if (!lstatSync(path).isFile()) throw new Error('expected a regular measurement file');
    const spec = measurement(readJson(path, null));
    if (f !== spec.id + '.json') throw new Error('measurement id does not match its filename');
    return spec;
  });
}

/** @param {string} root @param {Measurement[]} specs */
export async function observe(root, specs) {
  if (!specs.length) return [];
  if (!lstatSync(join(root, PROBE)).isFile()) throw new Error('missing regular probe.mjs');
  const inputs = specs.flatMap(s => s.probe ? [s.probe.view] : s.cases.map(c => c.input));
  const r = await run([process.execPath, PROBE], { cwd: root, timeoutMs: 30000, input: JSON.stringify(inputs) });
  if (r.code !== 0 || r.timedOut) throw new Error(`measurement probe failed: ${r.stderr.slice(-300)}`);
  const outputs = JSON.parse(r.stdout);
  if (!Array.isArray(outputs) || outputs.length !== inputs.length || !outputs.every(s => typeof s === 'string')) {
    throw new Error('probe must return one string per input');
  }
  let i = 0;
  return specs.map(spec => {
    const view = spec.probe ? outputs[i++] : undefined;
    const actual = spec.cases.map(c => view === undefined ? outputs[i++] : view.includes(c.input) ? 'present' : 'absent');
    const hits = spec.cases.filter((c, index) => c.expected === actual[index]).length;
    return { id: spec.id, actual, hits, total: actual.length };
  });
}

/** Only the proposed measurement may have misses, and only on the original checkout.
 * @param {string} root @param {Measurement[]} specs @param {{id:string,actual:string[]}} [baseline] */
export async function counts(root, specs, baseline) {
  const results = await observe(root, specs);
  for (const result of results) {
    if (result.id === baseline?.id) {
      if (JSON.stringify(result.actual) !== JSON.stringify(baseline.actual)) throw new Error('measurement baseline changed');
    } else if (result.hits !== result.total) throw new Error(`${result.id} passed ${result.hits}/${result.total}`);
  }
  return Object.fromEntries(results.map(s => [s.id, s.hits]));
}

/** @param {string} root @returns {Promise<import('./command.js').StepResult[]>} */
export async function verifyMeasurements(root) {
  const start = Date.now();
  try {
    const specs = measurements(root);
    if (!specs.length) return [];
    await counts(root, specs);
    return [{ name: 'measurements', ok: true, code: 0, ms: Date.now() - start, timedOut: false, output: '' }];
  } catch (e) {
    return [{ name: 'measurements', ok: false, code: 1, ms: Date.now() - start, timedOut: false, output: String(e) }];
  }
}
