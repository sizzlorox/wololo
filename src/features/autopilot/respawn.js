/** A worker that stops within this long of starting did no work. */
export const QUICK_MS = 15_000;
/** Quick stops in a row before the step is blocked instead of started again. */
const LIMIT = 3;

/**
 * Track workers that stop right after starting, so a step that cannot start is blocked instead of
 * restarted in a tight loop (v-sim-v2: 2,800 restarts in 25 minutes, a leaked handle each).
 */
export function quickStops() {
  /** @type {Map<string, number>} */
  const streak = new Map();
  return {
    /** @param {string} id @param {number} started @param {number} now @returns {boolean} the step should be blocked */
    stopped(id, started, now) {
      const n = now - started < QUICK_MS ? (streak.get(id) ?? 0) + 1 : 0;
      streak.set(id, n);
      return n >= LIMIT;
    },
  };
}
