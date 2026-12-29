import { resolve } from 'node:path';
import { readJson, writeJson } from '../../core/files.js';
import { git, gitOut } from '../../core/git.js';
import { heads, mainCheckout, mainHeads, parseBase, repoDir } from '../../core/repos.js';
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
 * Is an agent calling? Autopilot's agents run with WOLOLO_AGENT set, and any call over MCP is an
 * agent's, since some agent CLIs start the MCP server without the parent's environment.
 * @param {{ agent?: boolean }} ctx
 */
export const isAgent = (ctx) => !!(ctx.agent || process.env.WOLOLO_AGENT);

/**
 * Agents may raise the bar, never lower it.
 * @param {{ agent?: boolean }} ctx
 * @returns {string | undefined} why the caller may not approve a weakening
 */
export const notHuman = (ctx) => (isAgent(ctx) ? 'agents cannot approve a weaker gate; a human runs `wololo verify approve`' : undefined);

/**
 * Check the working tree against the lock. With no lock yet, today's contract becomes the lock.
 * A parallel worker checks against its branch's base commit instead: its branch predates steps
 * merged since, whose tests it simply does not have yet. The merged result is checked against the
 * lock by the main process, so nothing slips through between the two.
 *
 * Only a step's own weakenings fail its gate. Ones main already had (`inherited`: merged into a
 * worker's branch, on main before this merge, or on main when a step's worktree left it) are main's: they keep the lock where it is and fail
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
  if (process.env.WOLOLO_WORKER && opts.base) return judge(contractOf(ctx, opts.base), mainHeads(ctx.root), lockHere(ctx.root));
  const lock = lockHere(ctx.root);
  if (!lock) {
    // a trial merge (or a step's worktree) is not main: the lock is main's tests, from a tree that landed
    if (forkPoint(ctx.root) || trialBase(ctx.root)) return { ok: true, weakened: [], inherited: [], added: [], contract };
    writeLock(ctx.root, contract, 'first gate run');
    return { ok: true, weakened: [], inherited: [], added: [], contract };
  }
  // in a step's worktree, what main already had when the branch left it is main's, not the step's
  return judge(lock, opts.base ?? forkPoint(ctx.root));
}

/**
 * Approvals given from a step's worktree wait here until that step lands: keyed by the commits approved
 * (heads() JSON), so only a tree that contains them is judged by them. Applying one to the lock at once
 * made every other step in flight look like it undid it (v-sim-v2: approving the perf-test fix made
 * step 99's merge read as "tests/perf.test.ts lost assertions: 9 → 3").
 * @typedef {{ steps: Record<string, string | null>, files: Record<string, string | null>, scripts: Record<string, string | null>, tests: Record<string, number | null>, minScore?: number }} Delta
 */
const approvedFile = (/** @type {string} */ root) => statePath(mainCheckout(root), 'verify-approved.json');
/** @param {string} root @returns {Record<string, { at: string, delta: Delta }>} */
const readApproved = (root) => readJson(approvedFile(root), {});

/** The tree at `root` contains every commit in `heads` (a heads() value). @param {string} root @param {string} heads */
function contains(root, heads) {
  return Object.entries(parseBase(heads)).every(([r, sha]) => git(repoDir(root, r), ['merge-base', '--is-ancestor', sha, 'HEAD']).status === 0);
}

/** The lock as it applies to the tree at `root`: plus the approvals of steps that tree contains. @param {string} root */
function lockHere(root) {
  const lock = readLock(root)?.contract;
  if (!lock) return undefined;
  return Object.entries(readApproved(root)).filter(([heads]) => contains(root, heads)).reduce((c, [, a]) => applyDelta(c, a.delta), lock);
}

/** What changed from `base` to `now`, per entry (null: removed). @param {import('./contract.js').Contract} base @param {import('./contract.js').Contract} now @returns {Delta} */
function deltaOf(base, now) {
  /** @type {Delta} */
  const d = { steps: {}, files: {}, scripts: {}, tests: {} };
  for (const part of /** @type {const} */ (['steps', 'files', 'scripts', 'tests'])) {
    /** @type {Record<string, string | number | null>} */
    const to = d[part];
    for (const k of new Set([...Object.keys(base[part]), ...Object.keys(now[part])])) if (base[part][k] !== now[part][k]) to[k] = k in now[part] ? now[part][k] : null;
  }
  if (base.minScore !== now.minScore) d.minScore = now.minScore;
  return d;
}

/** @param {import('./contract.js').Contract} c @param {Delta} d @returns {import('./contract.js').Contract} */
function applyDelta(c, d) {
  /** @type {import('./contract.js').Contract} */
  const next = { ...c, steps: { ...c.steps }, files: { ...c.files }, scripts: { ...c.scripts }, tests: { ...c.tests }, minScore: d.minScore ?? c.minScore };
  for (const part of /** @type {const} */ (['steps', 'files', 'scripts', 'tests'])) {
    /** @type {Record<string, string | number>} */
    const to = next[part];
    for (const [k, v] of Object.entries(d[part])) {
      if (v === null) delete to[k];
      else to[k] = v;
    }
  }
  return next;
}

/**
 * Where a worktree's branch left main (heads() format), or undefined outside a worktree.
 * @param {string} root
 */
export function forkPoint(root) {
  if (resolve(mainCheckout(root)) === resolve(root)) return undefined; // git answers with / on Windows
  const main = parseBase(mainHeads(root));
  const fork = Object.fromEntries(Object.entries(main).map(([r, sha]) => [r, gitOut(repoDir(root, r), ['merge-base', 'HEAD', sha])]));
  return Object.keys(fork).length === 1 && fork['.'] ? fork['.'] : JSON.stringify(fork);
}

/**
 * The main checkout is on autopilot's trial merge (a detached HEAD whose gate has not passed yet): the
 * branch heads it started from (heads() format), or undefined. The tree may never land; the lock must
 * not take it (another project: a lock written mid-trial held tests main never had, read as "deleted").
 * @param {string} root
 */
export function trialBase(root) {
  if (resolve(mainCheckout(root)) !== resolve(root)) return undefined;
  /** @type {Record<string, string>} */
  const on = readJson(statePath(root, 'trial-merge.json'), {});
  const shas = Object.fromEntries(Object.entries(on).filter(([, b]) => b !== 'HEAD').map(([r, b]) => [r, gitOut(repoDir(root, r), ['rev-parse', b])]));
  if (!Object.keys(shas).length) return undefined;
  return Object.keys(shas).length === 1 && shas['.'] ? shas['.'] : JSON.stringify(shas);
}

/**
 * What `verify approve` would accept, and the lock it would write. From the main checkout: every
 * weakening against the lock, and the tree as it is. From a step's worktree: only what that step
 * changed since its branch left main, applied to the lock, so another step's pending approval or a
 * test main gained since the fork is neither listed nor undone (v-sim-v2: step 99's approve listed
 * step 97's approved move in reverse; a worktree cut before step 95 listed its new test as deleted).
 * The worktree's approval waits (see readApproved) until the step lands; the main checkout's is the lock.
 * @param {import('../../core/types.js').Ctx} ctx
 * @returns {{ weakened: string[], added: string[], accept: () => void }}
 */
export function approvable(ctx) {
  const now = contractOf(ctx);
  const lock = lockHere(ctx.root);
  // mid trial merge, an approval is the merge's: it waits for the merge to land like a worktree's
  const fork = forkPoint(ctx.root) ?? trialBase(ctx.root);
  if (!lock || !fork) return { ...(lock ? compare(lock, now) : { weakened: [], added: [] }), accept: () => writeLock(ctx.root, now, 'human') };
  const base = contractOf(ctx, fork);
  const subject = (/** @type {string} */ w) => w.split(': ')[0];
  const mine = compare(base, now);
  const own = new Set(mine.weakened.map(subject));
  const { weakened, added } = compare(lock, now);
  const accept = () => writeJson(approvedFile(ctx.root), { ...readApproved(ctx.root), [heads(ctx.root)]: { at: new Date().toISOString(), delta: deltaOf(base, now) } });
  return { weakened: weakened.filter((w) => own.has(subject(w))), added: added.filter((a) => mine.added.includes(a)), accept };
}

/**
 * Raise the lock to what landed: only ever after a green gate with nothing weakened, so the bar
 * moves up with the project and never down. Approvals of steps that landed are in it now.
 * @param {import('../../core/types.js').Ctx} ctx @param {string} by
 */
export function raise(ctx, by) {
  const r = ratchet(ctx);
  if (!r.ok) return r;
  writeLock(ctx.root, r.contract, by);
  const approved = readApproved(ctx.root);
  const landed = Object.keys(approved).filter((h) => contains(ctx.root, h));
  if (landed.length) writeJson(approvedFile(ctx.root), Object.fromEntries(Object.entries(approved).filter(([h]) => !landed.includes(h))));
  return r;
}
