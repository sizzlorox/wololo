import { readJson, writeJson } from '../../core/files.js';
import { gitOut } from '../../core/git.js';
import { mainCheckout, mainHeads, parseBase, repoDir } from '../../core/repos.js';
import { statePath } from '../../core/state.js';
import { compare, contractOf } from './contract.js';

/**
 * The locked contract lives in the main checkout's state (a parallel worker reads it through
 * WOLOLO_STATE), not in the repo: an agent's branch cannot carry a loosened copy of it.
 * ponytail: per checkout, so CI starts from a fresh lock; commit it if CI must enforce the ratchet too.
 *
 * @typedef {{ at: string, by: string, contract: import('./contract.js').Contract }} Lock
 */
// from a step's worktree too: the main checkout's (a human approving a step's change there)
const file = (/** @type {string} */ root) => statePath(mainCheckout(root), 'verify-lock.json');

/** @param {string} root @returns {Lock | null} */
export const readLock = (root) => readJson(file(root), /** @type {Lock | null} */ (null));

/** @param {string} root @param {import('./contract.js').Contract} contract @param {string} by */
export function writeLock(root, contract, by) {
  writeJson(file(root), { at: new Date().toISOString(), by, contract });
}

/**
 * Agents run with WOLOLO_AGENT set: they may raise the bar, never lower it.
 * @returns {string | undefined} why the caller may not approve a weakening
 */
export const notHuman = () => (process.env.WOLOLO_AGENT ? 'agents cannot approve a weaker gate; a human runs `wololo verify approve`' : undefined);

/**
 * Check the working tree against the lock. With no lock yet, today's contract becomes the lock.
 * A parallel worker checks against its branch's base commit instead: its branch predates steps
 * merged since, whose tests it simply does not have yet. The merged result is checked against the
 * lock by the main process, so nothing slips through between the two.
 *
 * Only a step's own weakenings fail its gate. Ones main already had (`inherited`: merged into a
 * worker's branch, or on main before this merge) are main's: they keep the lock where it is and fail
 * every gate run without a base (a human's, the pre-push hook's) until a human accepts them, but they
 * do not block every step in the meantime. v-sim-v2: one unapproved weakening on main sent each
 * step to a merger agent and then to a human.
 * @param {import('../../core/types.js').Ctx} ctx @param {{ base?: string }} [opts]
 * @returns {{ ok: boolean, weakened: string[], inherited: string[], added: string[], contract: import('./contract.js').Contract }}
 */
export function ratchet(ctx, opts = {}) {
  const contract = contractOf(ctx);
  /** @param {import('./contract.js').Contract} from @param {string} [already] heads where weakenings were already there @param {import('./contract.js').Contract} [approved] the lock */
  const judge = (from, already, approved) => {
    const { weakened, added } = compare(from, contract);
    const theirs = new Set(already ? compare(from, contractOf(ctx, already)).weakened : []);
    // a human approved the current state (from the step's worktree): what the lock no longer finds weaker
    // is accepted. Matched by subject, the text before the values ("test file x lost assertions: 3 → 1").
    const subject = (/** @type {string} */ w) => w.split(': ')[0];
    const pending = approved ? new Set(compare(approved, contract).weakened.map(subject)) : undefined;
    const own = weakened.filter((w) => !theirs.has(w) && (!pending || pending.has(subject(w))));
    return { ok: own.length === 0, weakened: own, inherited: weakened.filter((w) => theirs.has(w)), added, contract };
  };
  // ponytail: a worker always runs in a worktree of main; outside one, mainHeads is its own HEAD and nothing would count
  if (process.env.WOLOLO_WORKER && opts.base) return judge(contractOf(ctx, opts.base), mainHeads(ctx.root), readLock(ctx.root)?.contract);
  const lock = readLock(ctx.root);
  if (!lock) {
    writeLock(ctx.root, contract, 'first gate run');
    return { ok: true, weakened: [], inherited: [], added: [], contract };
  }
  return judge(lock.contract, opts.base);
}

/**
 * Where a worktree's branch left main (heads() format), or undefined outside a worktree.
 * @param {string} root
 */
function forkPoint(root) {
  if (mainCheckout(root) === root) return undefined;
  const main = parseBase(mainHeads(root));
  const fork = Object.fromEntries(Object.entries(main).map(([r, sha]) => [r, gitOut(repoDir(root, r), ['merge-base', 'HEAD', sha])]));
  return Object.keys(fork).length === 1 && fork['.'] ? fork['.'] : JSON.stringify(fork);
}

/**
 * What `verify approve` would accept, and the lock it would write. From the main checkout: every
 * weakening against the lock, and the tree as it is. From a step's worktree: only what that step
 * changed since its branch left main, applied to the lock, so another step's pending approval or a
 * test main gained since the fork is neither listed nor undone (v-sim-v2: step 99's approve listed
 * step 97's approved move in reverse; a worktree cut before step 95 listed its new test as deleted).
 * @param {import('../../core/types.js').Ctx} ctx
 * @returns {{ weakened: string[], added: string[], next: import('./contract.js').Contract }}
 */
export function approvable(ctx) {
  const now = contractOf(ctx);
  const lock = readLock(ctx.root)?.contract;
  const fork = forkPoint(ctx.root);
  if (!lock) return { weakened: [], added: [], next: now };
  if (!fork) return { ...compare(lock, now), next: now };
  const base = contractOf(ctx, fork);
  const subject = (/** @type {string} */ w) => w.split(': ')[0];
  const mine = compare(base, now);
  const own = new Set(mine.weakened.map(subject));
  const { weakened, added } = compare(lock, now);
  /** @type {import('./contract.js').Contract} */
  const next = { ...lock, steps: { ...lock.steps }, files: { ...lock.files }, scripts: { ...lock.scripts }, tests: { ...lock.tests } };
  for (const part of /** @type {const} */ (['steps', 'files', 'scripts', 'tests'])) {
    /** @type {Record<string, string | number>} */
    const to = next[part];
    for (const k of new Set([...Object.keys(base[part]), ...Object.keys(now[part])])) {
      if (base[part][k] === now[part][k]) continue;
      if (k in now[part]) to[k] = now[part][k];
      else delete to[k];
    }
  }
  if (base.minScore !== now.minScore) next.minScore = now.minScore;
  return { weakened: weakened.filter((w) => own.has(subject(w))), added: added.filter((a) => mine.added.includes(a)), next };
}

/**
 * Raise the lock to what landed: only ever after a green gate with nothing weakened, so the bar
 * moves up with the project and never down.
 * @param {import('../../core/types.js').Ctx} ctx @param {string} by
 */
export function raise(ctx, by) {
  const r = ratchet(ctx);
  if (r.ok) writeLock(ctx.root, r.contract, by);
  return r;
}
