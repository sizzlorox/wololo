import { sh } from '../../core/exec.js';
import { tail, truncate } from '../../core/text.js';
import { enqueue } from '../queue/store.js';

/**
 * Ship what just merged: `autopilot.deploy.run` in the main checkout, then its `check` when set. A failure
 * is queued as a finding for a person and never stops the run: the merge itself is green.
 * @param {import('../../core/types.js').Ctx} ctx
 * @param {string} title  the step that merged
 * @param {(msg: string) => void} log
 * @returns {Promise<boolean>} it deployed and its check passed; false too when no deploy is configured
 */
export async function deploy({ config, root }, title, log) {
  const d = config.autopilot.deploy;
  if (!d?.run) return false;
  const timeoutMs = (d.timeoutSec ?? config.verify.timeoutSec) * 1000;
  for (const [what, command] of /** @type {const} */ ([['deploy', d.run], ['deploy check', d.check]])) {
    if (!command) continue;
    const r = await sh(command, { cwd: root, timeoutMs });
    if (r.code === 0 && !r.timedOut) continue;
    const why = tail(`${r.stdout}\n${r.stderr}`.trim(), 20) || (r.timedOut ? `timed out after ${timeoutMs / 1000}s` : `exit ${r.code}`);
    log(`${what} failed after "${title}" merged: ${truncate(why.split('\n').at(-1) ?? '', 200)}`);
    enqueue(root, [{ kind: 'finding', source: 'wololo', tags: ['deploy'], title: `${what} failed after "${title}" merged`, body: `\`${command}\` ${r.timedOut ? 'timed out' : `exited ${r.code}`} (autopilot.deploy):\n${why}` }]);
    return false;
  }
  log(`deployed "${title}": ${d.run}${d.check ? `, then ${d.check} passed` : ''}`);
  return true;
}
