import { existsSync, lstatSync, readdirSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { git, gitOut } from '../../core/git.js';
import { listRepos, repoDir } from '../../core/repos.js';
import { removeWorktree } from '../../core/worktree.js';
import { rotate } from '../../core/rotate.js';
import { SCRATCH, statePath } from '../../core/state.js';
import { alive } from '../watch/view.js';
import { readTasks } from '../board/store.js';
import { BROWSER_PROFILE } from '../verify/app/web.js';
import { tmpdir } from 'node:os';

const MB = 1024 * 1024;
const HOUR = 3600_000;

/**
 * Housekeeping for .wololo/state and parallel worktrees: bounded, idempotent, and never touches
 * work that is running or not merged.
 * - logs over maxLogMB rotate (log → log.1 … log.3, oldest dropped)
 * - transcripts are capped by total size, oldest first (usage records stay: they are tiny)
 * - temp files older than an hour, locks nobody holds, finished workers' files go
 * - worktrees and wololo/* branches already merged into the current branch go
 * @param {string} root
 * @param {{ dryRun?: boolean, maxRunsMB?: number, maxLogMB?: number, worktrees?: boolean }} [opts]
 * @returns {{ freed: number, actions: string[] }}
 */
export function clean(root, opts = {}) {
  const { dryRun = false, maxRunsMB = 100, maxLogMB = 5, worktrees = true } = opts;
  /** @type {string[]} */
  const actions = [];
  let freed = 0;
  const size = (/** @type {string} */ f) => {
    try {
      return statSync(f).size;
    } catch {
      return 0;
    }
  };
  /** @param {string} f @param {string} why */
  const remove = (f, why) => {
    const n = statSync(f).isDirectory() ? 0 : size(f);
    actions.push(`${dryRun ? 'would remove' : 'removed'} ${f.slice(root.length + 1) || f} (${why})`);
    freed += n;
    if (!dryRun) rmSync(f, { recursive: true, force: true });
  };
  const ls = (/** @type {string} */ dir) => (existsSync(dir) ? readdirSync(dir) : []);
  const state = statePath(root);

  // logs: rotate, keeping 3 older generations (log.1 newest)
  const logs = ['autopilot.log', 'autopilot.out', 'agent-stream.log', 'events.jsonl'].map((f) => join(state, f)).concat(ls(join(state, 'workers')).filter((f) => f.endsWith('.log')).map((f) => join(state, 'workers', f)));
  for (const f of logs) {
    if (size(f) <= maxLogMB * MB) continue;
    actions.push(`${dryRun ? 'would rotate' : 'rotated'} ${f.slice(root.length + 1)} (${(size(f) / MB).toFixed(1)}MB → ${basename(f)}.1)`);
    if (!dryRun) freed += rotate(f, maxLogMB * MB);
  }

  // browser profiles app checks left in the system temp folder (a failed launch, a killed run, a profile
  // still held when the check ended): Windows never empties it, and 1,710 piled up. One in use is newer,
  // or locked and skipped.
  let profiles = 0;
  for (const name of ls(tmpdir()).filter((n) => n.startsWith(BROWSER_PROFILE))) {
    const dir = join(tmpdir(), name);
    try {
      if (Date.now() - statSync(dir).mtimeMs < 6 * HOUR) continue;
      if (!dryRun) rmSync(dir, { recursive: true, force: true, maxRetries: 2 });
      profiles++;
    } catch {
      // held by a running browser, or gone already
    }
  }
  if (profiles) actions.push(`${dryRun ? 'would remove' : 'removed'} ${profiles} old browser profile(s) from ${tmpdir()}`);

  // agents' scratch folders (screenshots, probe scripts) of runs that are gone; a running one keeps its own
  // (the temp folder is shared: only our own real folders of the exact shape, never a link or a file)
  for (const name of ls(tmpdir())) {
    const pid = new RegExp(`^${SCRATCH}(\\d+)-[A-Za-z0-9]{6}$`).exec(name)?.[1];
    const dir = join(tmpdir(), name);
    try {
      const s = pid ? lstatSync(dir) : undefined;
      if (!s?.isDirectory() || (process.getuid && s.uid !== process.getuid()) || alive(Number(pid))) continue;
      remove(dir, 'scratch of a run that ended');
    } catch {
      // gone already, or not ours to remove
    }
  }

  // transcripts: newest first, until the size cap
  const runsDir = join(state, 'runs');
  let total = 0;
  for (const f of ls(runsDir).filter((x) => x.endsWith('.jsonl')).sort().reverse()) {
    total += size(join(runsDir, f));
    if (total > maxRunsMB * MB) remove(join(runsDir, f), `transcripts over ${maxRunsMB}MB`);
  }

  // stale temp files, anywhere in state
  /** @param {string} dir @returns {string[]} */
  const tmps = (dir) => ls(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? tmps(p) : f.endsWith('.tmp') ? [p] : [];
  });
  for (const f of tmps(state)) if (Date.now() - statSync(f).mtimeMs > HOUR) remove(f, 'stale temp file');

  // locks and worker files for steps no one is building
  const tasks = new Map(readTasks(root).map((t) => [t.id, t]));
  for (const f of ls(join(state, 'board')).filter((x) => x.endsWith('.lock'))) {
    const t = tasks.get(f.slice(0, -5));
    if (!t || t.status !== 'claimed') remove(join(state, 'board', f), 'lock nobody holds');
  }
  for (const f of ls(join(state, 'workers'))) {
    const t = tasks.get(f.replace(/\.(log|json)$/, ''));
    if (!t || t.status === 'done') remove(join(state, 'workers', f), 'finished worker');
  }
  for (const f of ls(join(state, 'inbox')).filter((x) => /\.(cursor|warned\.json)$/.test(x))) {
    const t = tasks.get(f.replace(/\.(cursor|warned\.json)$/, ''));
    if (!t || t.status === 'done') remove(join(state, 'inbox', f), 'finished worker');
  }

  // merged worktrees and branches, in each repo (a workspace step has a worktree per repo)
  if (worktrees) {
    const repos = listRepos(root);
    const trees = join(dirname(root), `.${basename(root)}-wololo-worktrees`);
    for (const r of repos) {
      const d = repoDir(root, r);
      if (!dryRun) git(d, ['worktree', 'prune']);
      for (const branch of gitOut(d, ['branch', '--list', 'wololo/*', '--format=%(refname:short)']).split('\n').filter(Boolean)) {
        if (git(d, ['merge-base', '--is-ancestor', branch, 'HEAD']).status !== 0) continue; // unmerged work: never
        const id = branch.slice('wololo/'.length);
        const dir = r === '.' ? join(trees, id) : join(trees, id, r);
        // A step that just started has a branch with no commits yet: "merged" to git, but running.
        // Only a finished (or removed) step's worktree goes, and never one with uncommitted files.
        const t = tasks.get(id);
        if (t && t.status !== 'done') continue;
        if (existsSync(dir) && gitOut(dir, ['status', '--porcelain'])) continue;
        actions.push(`${dryRun ? 'would remove' : 'removed'} merged worktree and branch ${branch}${r === '.' ? '' : ` in ${r}`}`);
        if (dryRun) continue;
        if (existsSync(dir)) removeWorktree(d, dir);
        git(d, ['branch', '-D', branch]);
      }
    }
    // a workspace step folder whose repo worktrees are all gone
    if (repos[0] !== '.' && !dryRun) {
      for (const id of ls(trees)) {
        const dir = join(trees, id);
        if (repos.some((r) => existsSync(join(dir, r)))) continue;
        const t = tasks.get(id);
        if (t && t.status !== 'done') continue;
        removeWorktree(root, dir);
        actions.push(`removed empty step folder ${id}`);
      }
    }
  }
  return { freed, actions };
}
