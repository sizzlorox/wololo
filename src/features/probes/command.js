import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { learnedPath, listLearned, saveLearned } from '../learn/store.js';
import { statePath } from '../../core/state.js';
import { ensureSeeds } from './seeds.js';
import { judgeProbe, readResults } from './lifecycle.js';
import { selfTest } from './selftest.js';

/** Where verifiers log the defects they fixed, for the probe writer. @param {string} root */
export const defectsFile = (root) => statePath(root, 'defects.jsonl');

/**
 * The defects verifiers logged in this project, in order.
 * @param {string} root
 * @returns {{ title: string, reproduce: string, generic: boolean, rare: boolean, at: string }[]}
 */
export function loggedDefects(root) {
  if (!existsSync(defectsFile(root))) return [];
  return readFileSync(defectsFile(root), 'utf8').split('\n').filter(Boolean).flatMap((l) => {
    try {
      return [JSON.parse(l)];
    } catch {
      return [];
    }
  });
}

/** @param {string} root */
const probes = (root) => {
  ensureSeeds();
  return listLearned(root).filter((i) => i.kind === 'probe');
};

/** @type {import('../../core/types.js').Command[]} */
export const commands = [
  {
    name: 'probes',
    summary: 'Learned probes: kinds of bug verifiers found before, checked on every page the gate opens. Repo ones come from this project, global ones from any; each is kept once it catches a bug and retired when stale, flaky or never firing.',
    options: {},
    async run(_input, ctx) {
      const all = probes(ctx.root);
      const results = readResults();
      const details = all.map((p) => {
        const runs = results[p.id] ?? [];
        const fails = runs.filter((r) => !r.ok).length;
        return `${p.status.padEnd(7)} ${(p.scope ?? 'repo').padEnd(6)} ${p.title}: ${runs.length} run(s), ${fails} failed${p.reason ? `; ${p.reason}` : ''}`;
      });
      return { ok: true, summary: `${all.filter((p) => p.status !== 'retired').length} active probe(s) of ${all.length}`, details, data: all };
    },
  },
  {
    name: 'probes check',
    summary: 'Self-test every active probe on its own fixtures (it must fail bad.html and pass good.html), then judge each from what it found. A probe that no longer tells bug from fix is retired as stale.',
    options: {},
    async run(_input, ctx) {
      const details = [];
      let stale = 0;
      const results = readResults();
      for (const p of probes(ctx.root).filter((i) => i.status !== 'retired')) {
        const self = await selfTest(learnedPath(ctx.root, p));
        const verdict = judgeProbe(p, results[p.id] ?? [], self);
        if (verdict) saveLearned(ctx.root, { ...p, ...verdict, decided: new Date().toISOString() });
        if (verdict?.status === 'retired') stale++;
        details.push(`${self.ok ? 'ok   ' : 'STALE'} ${p.title}: ${self.why}${verdict ? ` -> ${verdict.status}: ${verdict.reason}` : ''}`);
      }
      return { ok: true, summary: stale ? `${stale} probe(s) retired` : 'every active probe tells its bug from its fix', details };
    },
  },
  {
    name: 'probes try',
    summary: 'Self-test a draft probe folder (probe.mjs, bad.html, good.html) exactly as wololo does before adopting it: it must fail bad.html and pass good.html, within the time limit on each.',
    args: [{ name: 'dir', description: 'The draft probe folder', required: true }],
    options: {},
    async run(input) {
      const self = await selfTest(String(input.dir));
      return { ok: self.ok, ...(self.ok ? {} : { exitCode: 1 }), summary: self.why };
    },
  },
  {
    name: 'probes defect',
    summary: 'Verifiers: log a defect you fixed. --generic yes|no: could any app with this kind of page have it? (yes feeds the probe writer.) --rare yes|no: would most users never hit it? (a round of only rare finds ends the hunt.)',
    args: [{ name: 'title', description: 'The defect, as a user would see it', required: true }],
    options: {
      reproduce: { type: 'string', description: 'How to make it happen: the steps on the page' },
      generic: { type: 'string', description: 'yes: any app with this kind of page (a form, a list, an editor) could have it; no: only this codebase' },
      rare: { type: 'string', description: 'yes: most users never hit it (a platform not tested here, a race, a rare setting); no: an ordinary user doing an ordinary thing hits it' },
    },
    async run(input, ctx) {
      // both asked every time: as an optional flag, "generic" was never given (13 defects in the todo example, 0 marked)
      const yes = (/** @type {string | undefined} */ v) => (v === 'yes' ? true : v === 'no' ? false : undefined);
      const generic = yes(input.generic);
      const rare = yes(input.rare);
      if (generic === undefined || rare === undefined) return { ok: false, exitCode: 2, summary: 'say both: --generic yes|no and --rare yes|no (see wololo help probes defect)' };
      const file = defectsFile(ctx.root);
      mkdirSync(dirname(file), { recursive: true });
      appendFileSync(file, `${JSON.stringify({ title: input.title, reproduce: input.reproduce ?? '', generic, rare, at: new Date().toISOString() })}\n`);
      return { ok: true, summary: `logged: ${input.title}${generic ? ' (generic: a probe may be learned from it)' : ''}${rare ? ' (rare)' : ''}` };
    },
  },
];
