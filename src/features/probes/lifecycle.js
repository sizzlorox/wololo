import { join } from 'node:path';
import { readJson, writeJson } from '../../core/files.js';
import { globalLearnedDir } from '../learn/store.js';

/**
 * What probes found, on this machine, across projects: the evidence their lifecycle is judged on.
 * @typedef {{ project: string, tree: string, ok: boolean, at: string }} ProbeRun
 */
const file = () => join(globalLearnedDir(), '..', 'probe-results.json');
/** Runs kept per probe. */
const KEEP = 300;
/** A probe that never failed in this many runs over this many projects catches nothing anyone writes. */
const NEVER_RUNS = 40;
const NEVER_PROJECTS = 5;

/** @returns {Record<string, ProbeRun[]>} */
export const readResults = () => readJson(file(), {});

/**
 * Record what each probe found on one page check. Skipped probes are not evidence either way.
 * @param {{ id: string, ok: boolean, skipped?: string }[]} results @param {string} project @param {string} tree
 */
export function recordResults(results, project, tree) {
  const all = readResults();
  const at = new Date().toISOString();
  for (const r of results) if (!r.skipped) all[r.id] = [...(all[r.id] ?? []), { project, tree, ok: r.ok, at }].slice(-KEEP);
  writeJson(file(), all);
}

/**
 * Judge a probe from its runs. Retired when stale (its self-test no longer tells bug from fix) or flaky
 * (pass and fail on the very same tree); kept once it caught a bug that was then fixed (failed on one
 * tree, passed on a later one in the same project); retired when it never failed across many projects.
 * @param {import('../learn/store.js').Learned} item @param {ProbeRun[]} runs
 * @param {{ ok: boolean, why: string }} [self]  the latest self-test, when one ran
 * @returns {{ status: 'kept' | 'retired', reason: string } | undefined}
 */
export function judgeProbe(item, runs, self) {
  if (item.status === 'retired') return undefined;
  if (self && !self.ok) return { status: 'retired', reason: `stale: ${self.why}` };
  const byTree = new Map();
  for (const r of runs) byTree.set(`${r.project} ${r.tree}`, [...(byTree.get(`${r.project} ${r.tree}`) ?? []), r.ok]);
  const flaky = [...byTree.entries()].find(([, oks]) => oks.includes(true) && oks.includes(false));
  if (flaky) return { status: 'retired', reason: `flaky: passed and failed on the same code (${flaky[0]})` };
  if (item.status !== 'trial') return undefined;
  const caught = runs.find((r, i) => !r.ok && runs.slice(i + 1).some((later) => later.ok && later.project === r.project && later.tree !== r.tree));
  if (caught) return { status: 'kept', reason: `caught a bug in ${caught.project} that was then fixed` };
  const projects = new Set(runs.map((r) => r.project));
  if (runs.length >= NEVER_RUNS && projects.size >= NEVER_PROJECTS && runs.every((r) => r.ok)) return { status: 'retired', reason: `never failed in ${runs.length} runs across ${projects.size} projects` };
  return undefined;
}
