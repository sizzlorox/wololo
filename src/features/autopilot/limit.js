import { rmSync } from 'node:fs';
import { readJson, writeJson } from '../../core/files.js';
import { statePath } from '../../core/state.js';

/** Shared by every worker of a run (they share the state folder). */
const FILE = 'usage-limit.json';
/** When the agent CLI gives no time a program can read: how long until the next agent tries. */
const LOOK_AGAIN_MS = 30 * 60_000;
/** A limit's text at the start of what the CLI says last: an agent may write about limits, too. */
const HIT = /^(?:error: )?(?:you've hit your\b[^\n]*\blimit|claude ai usage limit reached|(?:\w+ )?usage limit reached)[^\n]*/im;

/** @typedef {{ until: number, why: string }} Limit  until: ms since 1970 */

/**
 * The usage limit of the account that turned an agent away, if one did. Claude Code says when it resets in
 * a `rate_limit_event`; the time in its message is written for people ("resets Jan 3, 4pm (Asia/Taipei)").
 * @param {{ code: number | null, stdout: string, stderr: string }} r @param {number} now
 * @returns {Limit | undefined}
 */
export function usageLimit(r, now) {
  let resets = 0;
  let last = '';
  const plain = [];
  for (const line of r.stdout.split(/\r?\n/)) {
    if (!line.startsWith('{')) {
      plain.push(line);
      continue;
    }
    if (!line.includes('rate_limit_event') && !line.includes('"result"')) continue;
    try {
      const e = JSON.parse(line);
      if (e.type === 'rate_limit_event') resets = e.rate_limit_info?.status === 'rejected' ? Number(e.rate_limit_info.resetsAt) || 0 : 0;
      if (e.type === 'result' && e.is_error) last = String(e.result ?? '');
    } catch {
      // cut off mid-line
    }
  }
  if (r.code === 0 && !last) return undefined;
  const why = HIT.exec(last)?.[0] ?? HIT.exec([...plain.slice(-20), r.stderr].join('\n'))?.[0];
  if (!why) return undefined;
  const until = (resets || Number(/\|(\d{10})\b/.exec(why)?.[1]) || 0) * 1000;
  return { until: until > now ? until : now + LOOK_AGAIN_MS, why: why.trim() };
}

/** @param {string} root @param {Limit} limit */
export const markLimit = (root, limit) => writeJson(statePath(root, FILE), limit);

/** A new run tries at once: a person may have raised the plan since. @param {string} root */
export const clearLimit = (root) => rmSync(statePath(root, FILE), { force: true });

/**
 * Wait until the limit resets. The clock is read again and again instead of one long timer: a computer
 * that slept does not oversleep, and removing the file ends the wait.
 * @param {string} root @param {(limit: Limit) => void} waiting  called once, when there is something to wait for
 * @returns {Promise<boolean>} whether it waited
 */
export async function untilReset(root, waiting) {
  let told = false;
  for (;;) {
    const limit = /** @type {Limit} */ (readJson(statePath(root, FILE), { until: 0, why: '' }));
    const left = limit.until - Date.now();
    if (!(left > 0)) break;
    if (!told) waiting(limit);
    told = true;
    await new Promise((r) => setTimeout(r, Math.min(left, 30_000)));
  }
  if (told) clearLimit(root);
  return told;
}
