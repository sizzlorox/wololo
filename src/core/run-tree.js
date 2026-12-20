/**
 * Which processes belong to a run, from one snapshot of the process table. Pure, so it can be tested
 * without starting processes.
 *
 * v-sim-v2, 2026-12-17: the keeper's memory ceiling killed the person's World of Warcraft three times.
 * Windows keeps a dead parent's ID on its children; once that ID was reused by a run process, WoW (older
 * than the run) looked like the run's child, was capped to the run's cores, and from then on "carries
 * the cap" kept it in the run.
 *
 * @typedef {{ pid: number, ppid: number, created: number, name: string, command: string, affinity: number, low: boolean, mb: number }} Proc
 *   created: start time (ms); affinity: core-set mask; low: below-normal or idle priority; mb: working set
 */

/** What a run starts, by executable name: only these may be adopted as capped orphans. */
const TOOLS = /^(node|bash|sh|cmd|git|esbuild|python3?|uv|npm|npx|tsx|vitest|chrome-headless-shell|claude|codex)(\.exe)?$/i;

/**
 * @param {Proc[]} table @param {number} pid the run @param {string[]} dirs the run's worktrees @param {number} mask the run's cap
 * @returns {{ ours: Set<number>, killable: Set<number> }} ours: to keep capped; killable: provably the run's (may be killed for memory)
 */
export function runTree(table, pid, dirs, mask) {
  const byPid = new Map(table.map((p) => [p.pid, p]));
  /** @type {Map<number, Proc[]>} */
  const kids = new Map();
  for (const p of table) kids.set(p.ppid, [...(kids.get(p.ppid) ?? []), p]);
  /** a child must have started after its parent: an older one only inherited a reused parent ID */
  const childrenOf = (/** @type {number} */ id) => (kids.get(id) ?? []).filter((k) => k.pid !== id && k.created >= (byPid.get(id)?.created ?? Infinity));
  /** @param {number[]} roots */
  const walk = (roots) => {
    /** @type {Set<number>} */
    const seen = new Set();
    const queue = [...roots];
    while (queue.length) {
      const id = /** @type {number} */ (queue.shift());
      if (seen.has(id)) continue;
      seen.add(id);
      for (const k of childrenOf(id)) queue.push(k.pid);
    }
    seen.delete(pid);
    return seen;
  };
  const lowerDirs = dirs.map((d) => d.replace(/\\/g, '/').toLowerCase()).filter(Boolean);
  const fromDirs = table.filter((p) => lowerDirs.some((d) => p.command.replace(/\\/g, '/').toLowerCase().includes(d))).map((p) => p.pid);
  const killable = walk([pid, ...fromDirs]);
  // Git Bash breaks the parent chain: a tool carrying the run's cap is kept capped, but never killed on a guess
  const live = new Set(table.map((p) => p.pid));
  const orphans = table.filter((p) => !live.has(p.ppid) && p.affinity === mask && p.low && TOOLS.test(p.name)).map((p) => p.pid);
  const ours = new Set([...killable, ...walk(orphans)]);
  return { ours, killable };
}

/**
 * What the run left behind once it is gone: every process seen as the run's in an earlier snapshot that
 * is still alive (same ID and start time, so a reused ID is not the run's), plus what runs from its
 * worktrees. v-sim-v2, 2026-12-20: stopping the run left a 1.3 GB balance sim, a gate and esbuild running.
 * @param {Proc[]} table @param {Map<number, number>} seen pid -> start time @param {string[]} dirs @param {number} self never this one (the keeper)
 * @returns {Proc[]}
 */
export function leftovers(table, seen, dirs, self) {
  const fromDirs = runTree(table, -1, dirs, -1).killable;
  return table.filter((p) => p.pid !== self && (seen.get(p.pid) === p.created || fromDirs.has(p.pid)));
}

/**
 * Which of the run's processes to kill for memory: any past `maxMB`; and when the machine is below
 * `minFreeMB` free with none past it, the run's biggest (a PC hung with nothing in its logs).
 * @param {Proc[]} table @param {Set<number>} killable @param {number} freeMB
 * @param {{ maxMB?: number, minFreeMB?: number }} limit
 * @returns {Proc[]}
 */
export function memoryKills(table, killable, freeMB, limit) {
  const mine = table.filter((p) => killable.has(p.pid));
  const over = limit.maxMB ? mine.filter((p) => p.mb > /** @type {number} */ (limit.maxMB)) : [];
  if (over.length || !limit.minFreeMB || freeMB >= limit.minFreeMB) return over;
  const biggest = [...mine].sort((a, b) => b.mb - a.mb)[0];
  return biggest ? [biggest] : [];
}
