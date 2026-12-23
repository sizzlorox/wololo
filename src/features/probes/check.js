import { basename } from 'node:path';
import { gitOut } from '../../core/git.js';
import { mainCheckout } from '../../core/repos.js';
import { recordResults } from './lifecycle.js';
import { runProbes } from './run.js';

/** The committed tree a check ran on, marked when uncommitted changes sat on top. @param {string} cwd */
const treeOf = (cwd) => `${gitOut(cwd, ['rev-parse', 'HEAD^{tree}'])}${gitOut(cwd, ['status', '--porcelain']) ? '+changes' : ''}`;

/**
 * The learned probes, as part of an app check: run each on the page the check opened, record what they
 * found (their lifecycle is judged on it), and return a problem for each that failed. The page is
 * opened again afterwards, as the check found it.
 * @param {any} cdp @param {string} url @param {{ cwd: string, root: string }} where
 * @returns {Promise<string[]>}
 */
export async function probeProblems(cdp, url, where) {
  const found = await runProbes(where.root, cdp, url);
  recordResults(found, basename(mainCheckout(where.cwd)), treeOf(where.cwd));
  await cdp.send('Page.navigate', { url });
  return found.filter((r) => !r.ok).map((r) => `probe "${r.title}" failed: ${r.detail ?? 'no detail'} (wololo probes shows how it checks; a probe that is wrong for this page: "probes": false on the check)`);
}
