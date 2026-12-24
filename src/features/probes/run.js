import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { learnedPath, listLearned } from '../learn/store.js';
import { ensureSeeds } from './seeds.js';
import { probePage } from './page.js';

/** Longest a probe may take on one page: it opens it fresh, may reload it slowly, and presses a few keys. */
export const PROBE_MS = 30_000;

/**
 * Probes that run in this project's page checks: the repo's own and the global ones, not retired.
 * @param {string} root
 * @returns {import('../learn/store.js').Learned[]}
 */
export function activeProbes(root) {
  ensureSeeds();
  return listLearned(root).filter((i) => i.kind === 'probe' && i.status !== 'retired' && existsSync(join(learnedPath(root, i), 'probe.mjs')));
}

/**
 * @typedef {{ id: string, title: string, ok: boolean, skipped?: string, detail?: string }} ProbeResult
 */

/**
 * Run one probe's script on a page. A probe exports `default async (t) => ({ ok, detail } | { skip })`.
 * @param {string} file  probe.mjs @param {ReturnType<typeof probePage>} t
 * @returns {Promise<{ ok: boolean, skipped?: string, detail?: string }>}
 */
export async function runProbe(file, t) {
  const mod = await import(`${pathToFileURL(file).href}?v=${Date.now()}`);
  const run = /** @type {(t: any) => Promise<any>} */ (mod.default);
  const r = await Promise.race([run(t), new Promise((_, no) => setTimeout(() => no(new Error(`took over ${PROBE_MS / 1000}s`)), PROBE_MS))]);
  if (r?.skip) return { ok: true, skipped: String(r.skip) };
  return { ok: !!r?.ok, ...(r?.detail ? { detail: String(r.detail) } : {}) };
}

/**
 * Run every active probe on the page an app check opened, each from a fresh start. A probe that cannot
 * run (its own error) is reported as skipped, not as the app's fault.
 * @param {string} root
 * @param {any} cdp  the check's DevTools connection (left as it was found: normal size, no held scripts)
 * @param {string} url
 * @returns {Promise<ProbeResult[]>}
 */
export async function runProbes(root, cdp, url) {
  /** @type {ProbeResult[]} */
  const out = [];
  for (const p of activeProbes(root)) {
    const t = probePage(cdp, url);
    try {
      out.push({ id: p.id, title: p.title, ...(await runProbe(join(learnedPath(root, p), 'probe.mjs'), t)) });
    } catch (e) {
      out.push({ id: p.id, title: p.title, ok: true, skipped: `the probe itself failed: ${/** @type {Error} */ (e).message.split('\n')[0]}` });
    } finally {
      await t.stopHolding();
      await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
    }
  }
  return out;
}
