import { existsSync, readdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { median } from '../../core/stats.js';
import { dirname, join } from 'node:path';
import { readJson, writeJson } from '../../core/files.js';
import { overlaps, prefix } from '../autopilot/areas.js';
import { isWorkspace, listRepos } from '../../core/repos.js';

/**
 * Learned skills: workflows wololo saw agents repeat, written down once and handed only to the
 * agents whose step and role match (never listed to every agent, so they cost no context elsewhere).
 * Committed with the repo in .wololo/learned/<id>/learned.json (+ run.mjs for a script).
 *
 * @typedef {object} Learned
 * @property {string} id
 * @property {string} title
 * @property {'skill' | 'script' | 'probe'} kind  probe: a check the gate runs on pages (features/probes), not handed to agents
 * @property {string} body        instructions; {{script}} stands for the command that runs run.mjs
 * @property {{ roles: string[], files: string[], words?: string[] }} trigger  empty = any; words: a global skill applies when the step's text names one
 * @property {'repo' | 'global'} [scope]  global: kept in ~/.wololo/learned and given to every project (promoted after it was kept in one)
 * @property {string} [origin]   the project a global item was learned in
 * @property {boolean} [globalCandidate]  the skill writer judged it useful in any project: promoted once kept here
 * @property {'trial' | 'kept' | 'retired'} status
 * @property {string} [reason]   why it was kept or retired
 * @property {{ calls: string[], runs: string[], tasks: string[], baselineTurns: number }} evidence
 * @property {string} created
 * @property {string} [decided]
 * @property {string} [repo]     set when read from a repo of a workspace: the skill is that repo's
 */

/** Most learned skills handed to one agent, and the longest body: they share its context. */
export const MAX_PER_AGENT = 3;
export const MAX_BODY = 1500;
/** Matched runs needed to judge a trial; agent runs in a matching role after which a skill that never fired is retired. */
const JUDGE_AFTER = 3;
const NEVER_AFTER = 15;

/**
 * Always the main repo's: a parallel worker's worktree was branched before newer skills existed.
 * @param {string} root
 */
export const learnedDir = (root) => join(process.env.WOLOLO_CONFIG ? dirname(process.env.WOLOLO_CONFIG) : root, '.wololo', 'learned');

/**
 * Learned items that apply to any project (WOLOLO_HOME overrides, for tests): skills promoted from a
 * repo where they were kept, and probes. Never committed with a repo; this machine's own.
 */
export const globalLearnedDir = () => join(process.env.WOLOLO_HOME ?? join(homedir(), '.wololo'), 'learned');

/** @param {string} dir @returns {Learned[]} */
function readDir(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .map((id) => readJson(join(dir, id, 'learned.json'), /** @type {Learned | null} */ (null)))
    .filter((x) => x !== null);
}

/** The workspace root, also from inside a parallel worker. @param {string} root */
const mainRoot = (root) => (process.env.WOLOLO_CONFIG ? dirname(process.env.WOLOLO_CONFIG) : root);

/**
 * Learned skills: the project's own, plus in a workspace each repo's (committed with that repo).
 * A repo's skills store paths relative to the repo; here they are prefixed ("frontend/src/") so
 * triggers match workspace paths.
 * @param {string} root
 * @param {boolean} [own]  this checkout's skills (for sync), not the main repo's
 * @returns {Learned[]}
 */
export function listLearned(root, own = false) {
  const base = own ? root : mainRoot(root);
  const mine = readDir(join(base, '.wololo', 'learned'));
  const repos = isWorkspace(base) ? listRepos(base) : [];
  const theirs = repos.flatMap((repo) => readDir(join(base, repo, '.wololo', 'learned')).map((i) => ({ ...i, repo, trigger: { ...i.trigger, files: i.trigger.files.map((f) => `${repo}/${f}`) } })));
  // a global item is about any project: its file trigger names no file of this one
  const global = own ? [] : readDir(globalLearnedDir()).map((i) => ({ ...i, scope: /** @type {const} */ ('global'), trigger: { ...i.trigger, files: [] } }));
  return [...mine, ...theirs, ...global].sort((x, y) => x.created.localeCompare(y.created));
}

/**
 * Where a learned skill belongs: in a workspace, a skill whose trigger files all sit in one repo is
 * that repo's (and is committed with it); anything else is the workspace's.
 * @param {string} root @param {Learned} item
 * @returns {string | undefined} the repo
 */
export function scopeOf(root, item) {
  if (item.scope === 'global') return undefined;
  if (item.repo) return item.repo;
  const base = mainRoot(root);
  if (!isWorkspace(base) || !item.trigger.files.length) return undefined;
  const repos = new Set(item.trigger.files.map((f) => f.replace(/\\/g, '/').split('/')[0]));
  const [only] = repos;
  return repos.size === 1 && listRepos(base).includes(only) ? only : undefined;
}

/** @param {string} root @param {Learned} item */
export function saveLearned(root, item) {
  if (item.scope === 'global') return writeJson(join(globalLearnedDir(), item.id, 'learned.json'), item);
  const repo = scopeOf(root, item);
  const base = mainRoot(root);
  if (!repo) return writeJson(join(learnedDir(root), item.id, 'learned.json'), item);
  const { repo: _r, ...rest } = item;
  const files = item.trigger.files.map((f) => f.replace(/\\/g, '/').slice(repo.length + 1));
  writeJson(join(base, repo, '.wololo', 'learned', item.id, 'learned.json'), { ...rest, trigger: { ...item.trigger, files } });
}

/** Where a learned skill's files live (its folder). @param {string} root @param {Learned} item */
export const learnedPath = (root, item) => {
  if (item.scope === 'global') return join(globalLearnedDir(), item.id);
  const repo = scopeOf(root, item);
  return repo ? join(mainRoot(root), repo, '.wololo', 'learned', item.id) : join(learnedDir(root), item.id);
};

/** @param {string} root @param {string} id */
export function removeLearned(root, id) {
  const item = listLearned(root).find((i) => i.id === id);
  rmSync(item ? learnedPath(root, item) : join(learnedDir(root), id), { recursive: true, force: true });
}

/** builder, fixer, verifier (…), from a run's role label. @param {string} role */
export const baseRole = (role) => role.split(/ [(·]/)[0].trim();

/**
 * Does a learned skill apply to this agent?
 * @param {Learned} item
 * @param {{ role: string, touches: string[], text: string }} at  the agent's role, its step's areas and text
 */
export function matches(item, at) {
  if (item.status === 'retired' || item.kind === 'probe') return false;
  const { roles, files, words = [] } = item.trigger;
  if (roles.length && !roles.includes(baseRole(at.role))) return false;
  if (words.length && !words.some((w) => at.text.toLowerCase().includes(w.toLowerCase()))) return false;
  if (!files.length) return true;
  return (at.touches.length > 0 && overlaps(at.touches, files)) || files.some((f) => prefix(f) && at.text.replace(/\\/g, '/').includes(prefix(f)));
}

/**
 * Judge a trial from the agent runs since it was adopted. Kept when the runs it was handed to took
 * fewer turns than the runs it was learned from; retired when they did not, or when it never fired.
 * ponytail: turns across different steps is a rough measure; compare per role and step size if it misjudges
 * @param {Learned} item
 * @param {{ role: string, ts: string, turns: number, learned?: string[] }[]} runs  agent runs, any order
 * @returns {{ status: 'kept' | 'retired', reason: string } | undefined}
 */
export function decide(item, runs) {
  // probes are judged by what they catch (features/probes/lifecycle.js), not by agents' turns
  if (item.status !== 'trial' || item.kind === 'probe') return undefined;
  const since = runs.filter((r) => String(r.ts) >= item.created);
  const matched = since.filter((r) => r.learned?.includes(item.id) && r.turns > 0);
  if (matched.length >= JUDGE_AFTER) {
    const now = median(matched.map((r) => r.turns));
    const before = item.evidence.baselineTurns;
    if (!before || now < before) return { status: 'kept', reason: `matched runs took ${now} turns (median) vs ${before || '?'} before` };
    return { status: 'retired', reason: `no gain: matched runs took ${now} turns (median) vs ${before} before` };
  }
  const eligible = since.filter((r) => !item.trigger.roles.length || item.trigger.roles.includes(baseRole(r.role)));
  if (!matched.length && eligible.length >= NEVER_AFTER) return { status: 'retired', reason: `never matched in ${eligible.length} agent runs` };
  return undefined;
}

/**
 * The learned skills for one agent, as prompt text, and their ids (recorded with its usage).
 * @param {string} root
 * @param {{ role: string, touches?: string[], text?: string }} at
 */
export function learnedFor(root, at) {
  const picked = listLearned(root)
    .filter((i) => matches(i, { role: at.role, touches: at.touches ?? [], text: at.text ?? '' }))
    .sort((a, b) => (a.status === 'kept' ? 0 : 1) - (b.status === 'kept' ? 0 : 1))
    .slice(0, MAX_PER_AGENT);
  if (!picked.length) return { text: '', ids: [] };
  const text = [
    '',
    'Learned from earlier agents, in this repo or (marked global) in other projects (use it instead of working it out again):',
    ...picked.map((i) => `\n### ${i.title}${i.scope === 'global' ? ' (global)' : ''}\n${i.body.slice(0, MAX_BODY).replaceAll('{{script}}', `node "${join(learnedPath(root, i), 'run.mjs').replace(/\\/g, '/')}"`)}`),
  ].join('\n');
  return { text, ids: picked.map((i) => i.id) };
}
