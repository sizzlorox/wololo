// A verifier round with autopilot.hunters: several verifiers look for defects at once, each in its own
// worktree and changing nothing, then one fixer fixes everything they found. The todo example's five rounds
// in a row took 43 of its 62 minutes, each a fresh agent that read the project again to look at one thing.
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { git, gitOut, workingTree } from '../../core/git.js';
import { listRepos, repoDir } from '../../core/repos.js';
import { CONFIG_FILE, scratchDir, statePath } from '../../core/state.js';
import { tail } from '../../core/text.js';
import { removeWorktree, shareDeps } from '../../core/worktree.js';
import { mirrorWorkspace } from './mirror.js';
import { huntFixerPrompt, hunterPrompt } from './prompts.js';

/**
 * @typedef {{ title: string, reproduce?: string, where?: string, generic?: boolean, rare?: boolean }} Finding
 * @typedef {(role: string, prompt: string, at?: { cwd: string, env: Record<string, string> }) => Promise<{ blocked?: string, unfinished?: string }>} Spawn
 */

/**
 * A throwaway checkout of `root` as it is now, uncommitted and untracked work included (that is what the
 * gate passed): a worktree per repo, on a commit no branch points at.
 * @param {string} root @param {string} dir
 */
function checkout(root, dir) {
  const repos = listRepos(root);
  if (repos[0] !== '.') mkdirSync(dir, { recursive: true });
  for (const r of repos) {
    const from = repoDir(root, r);
    const to = repoDir(dir, r);
    const tree = workingTree(from);
    const commit = tree && tree === gitOut(from, ['rev-parse', 'HEAD^{tree}'])
      ? 'HEAD'
      : tree && gitOut(from, ['-c', 'user.name=wololo', '-c', 'user.email=wololo@localhost', 'commit-tree', tree, '-p', 'HEAD', '-m', 'autopilot: what the verifiers look at']);
    const added = commit ? git(from, ['worktree', 'add', '-q', '--detach', to, commit]) : undefined;
    if (added?.status !== 0) throw new Error(`could not make a verifier's worktree of ${from}: ${tail(added?.stderr ?? 'its working tree could not be read', 2)}`);
    shareDeps(join(from, 'node_modules'), to);
  }
  if (repos[0] !== '.') mirrorWorkspace(root, dir, repos);
}

/** @param {string} root @param {string} dir */
function discard(root, dir) {
  const repos = listRepos(root);
  for (const r of repos) removeWorktree(repoDir(root, r), repoDir(dir, r));
  if (repos[0] !== '.') removeWorktree(root, dir); // unlinks the mirrored workspace folders first
}

/**
 * What a hunter wrote, or undefined when it wrote nothing that can be read: that is a hunt that did not
 * happen, never one that found nothing.
 * @param {string} file @returns {Finding[] | undefined}
 */
export function readFindings(file) {
  try {
    const { findings } = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(findings) || findings.some((f) => typeof f?.title !== 'string' || !f.title.trim())) return undefined;
    return findings;
  } catch {
    return undefined;
  }
}

/** The same defect reported by two hunters in the same words, once. @param {Finding[]} all */
const unique = (all) => [...new Map(all.map((f) => [f.title.toLowerCase().replace(/\W+/g, ' ').trim(), f])).values()];

let hunts = 0;

/**
 * Hunt with every focus at once. A hunter that is cut off, blocked or reports nothing readable gets one
 * more try; if that fails too and it found nothing, the hunt failed (`failed` says why).
 * @param {string} root
 * @param {{ bin: string, base: string, goal: string, focuses: string[], large?: { name: string, why: string }[], spawn: Spawn, log: (msg: string) => void }} o
 * @returns {Promise<{ findings: Finding[], failed?: string }>}
 */
export async function hunt(root, o) {
  /** @param {string} focus */
  const one = async (focus) => {
    /** @type {Finding[]} */
    const found = [];
    let why = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      // its own $TMPDIR too: two hunters each writing $TMPDIR/probe.mjs would run each other's
      const own = join(scratchDir(), `hunt-${++hunts}`);
      const dir = join(own, 'repo');
      const tmp = join(own, 'tmp');
      const file = join(own, 'findings.json');
      mkdirSync(tmp, { recursive: true });
      try {
        checkout(root, dir);
        const env = { TMPDIR: tmp, WOLOLO_STATE: statePath(root), WOLOLO_CONFIG: process.env.WOLOLO_CONFIG ?? join(root, CONFIG_FILE) };
        const r = await o.spawn(`verifier (${focus})`, hunterPrompt(o.bin, focus, { base: o.base, goal: o.goal, file, large: o.large }), { cwd: dir, env });
        const wrote = readFindings(file);
        found.push(...(wrote ?? []));
        why = r.blocked || r.unfinished || (wrote ? '' : existsSync(file) ? 'its findings file is not valid' : 'it wrote no findings file');
      } catch (e) {
        why = /** @type {Error} */ (e).message;
      } finally {
        discard(root, dir);
        rmSync(own, { recursive: true, force: true, maxRetries: 2 });
      }
      if (!why) break;
      o.log(`verifier (${focus}) did not finish its hunt: ${why}${attempt ? '' : '; one more try'}`);
    }
    return { found, failed: why && !found.length ? `${focus}: ${why}` : '' };
  };
  const all = await Promise.all(o.focuses.map(one));
  const findings = unique(all.flatMap((h) => h.found));
  // in the log whatever happens next, so a run that stops here has not lost them
  for (const f of findings) o.log(`found: ${f.title}`);
  return { findings, failed: all.map((h) => h.failed).filter(Boolean).join('; ') || undefined };
}

/**
 * One fixer for everything the hunters found. Cut off, a fresh one continues: landing with half the
 * known defects fixed is not an option.
 * @param {{ bin: string, base: string, findings: Finding[], tries: number, rules?: string[], large?: { name: string, why: string }[], spawn: Spawn }} o
 * @returns {Promise<string>} why it did not finish, or ''
 */
export async function fixFindings(o) {
  let why = '';
  for (let n = 0; n <= o.tries; n++) {
    const r = await o.spawn('fixer', huntFixerPrompt(o.bin, o.findings, { base: o.base, resumed: why, rules: o.rules, large: o.large }));
    if (r.blocked) return r.blocked;
    why = r.unfinished ?? '';
    if (!why) break;
  }
  return why;
}
