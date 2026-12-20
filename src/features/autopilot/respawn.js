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
  /** steps that stopped on start since the last worker that ran */
  const failing = new Set();
  return {
    /**
     * @param {string} id @param {number} started @param {number} now
     * @param {boolean} [worked]  the worker got somewhere (landed, blocked, split): never a failed start
     * @returns {boolean} the step should be blocked
     */
    stopped(id, started, now, worked = false) {
      const quick = !worked && now - started < QUICK_MS;
      const n = quick ? (streak.get(id) ?? 0) + 1 : 0;
      streak.set(id, n);
      if (quick) failing.add(id);
      else failing.clear();
      return n >= LIMIT;
    },
    /**
     * Two or more steps stop on start with no worker running in between: the agent or the machine is
     * broken (v-sim-v2: the agent CLI was logged out and every step was blocked one by one).
     */
    everywhere: () => failing.size >= 2,
  };
}
