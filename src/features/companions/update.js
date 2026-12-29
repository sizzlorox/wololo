import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readJson, writeJson } from '../../core/files.js';
import { git, gitOut } from '../../core/git.js';
import { COMPANIONS } from './registry.js';

/** How often autopilot asks GitHub whether a companion's main moved. */
const CHECK_MS = 24 * 3600_000;
/** wololo's own folder in the user's home (WOLOLO_HOME overrides, for tests): companion checkouts and what was installed. */
const base = () => process.env.WOLOLO_HOME ?? join(homedir(), '.wololo');
const recordFile = () => join(base(), 'companions.json');
/** @returns {Record<string, { installed?: string, latest?: string, checkedAt?: number }>} */
const records = () => readJson(recordFile(), {});
/** @param {string} name @param {object} patch */
const remember = (name, patch) => writeJson(recordFile(), { ...records(), [name]: { ...records()[name], ...patch } });

/** The commit the installed copy came from: what the tool says, else what wololo installed. @param {string} name */
export const installedCommit = (name) => COMPANIONS[name].builtFrom?.() ?? records()[name]?.installed;

/** The newest commit on the companion's main, asked at most once a day unless `fresh`; undefined offline. @param {string} name @param {boolean} [fresh] */
export function latestCommit(name, fresh = false) {
  const rec = records()[name] ?? {};
  if (!fresh && rec.latest && Date.now() - (rec.checkedAt ?? 0) < CHECK_MS) return rec.latest;
  // git gives up on a connection slower than 1 byte/s for 10 s: offline never holds a run's start long
  const r = git(homedir(), ['-c', 'http.lowSpeedLimit=1', '-c', 'http.lowSpeedTime=10', 'ls-remote', COMPANIONS[name].repo, 'refs/heads/main']);
  const latest = /^([0-9a-f]{40})/.exec(r.stdout ?? '')?.[1];
  if (latest) remember(name, { latest, checkedAt: Date.now() });
  return latest;
}

/** [installed, latest] when an installed companion's main has moved past it, else undefined. @param {string} name @param {boolean} [fresh] */
export function updateAvailable(name, fresh = false) {
  if (!COMPANIONS[name].installed()) return undefined;
  const have = installedCommit(name);
  let latest = latestCommit(name, fresh);
  // a cached answer that differs may only be stale (the companion was built from a newer main by hand): ask again
  if (latest && latest !== have && !fresh) latest = latestCommit(name, true);
  return latest && latest !== have ? /** @type {const} */ ([have, latest]) : undefined;
}

/**
 * Install a companion, or update it to its newest main: clone (or fetch) it into ~/.wololo/src/<name>
 * and run its own install. Its installer is idempotent, so an update is the same step.
 * @param {string} name @returns {{ ok: boolean, summary: string, details: string[] }}
 */
export function installLatest(name) {
  const c = COMPANIONS[name];
  const src = join(base(), 'src', name);
  mkdirSync(join(base(), 'src'), { recursive: true });
  const first = !c.installed();
  const ran = (/** @type {string} */ cwd, /** @type {string[]} */ args) => {
    const r = git(cwd, args);
    return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
  };
  const got = existsSync(join(src, '.git'))
    ? (ran(src, ['fetch', '-q', 'origin', 'main']).ok ? ran(src, ['reset', '-q', '--hard', 'FETCH_HEAD']) : { ok: false, out: 'git fetch failed' })
    : ran(base(), ['clone', '-q', c.repo, src]);
  if (!got.ok) return { ok: false, summary: `could not get ${name} from ${c.repo}`, details: [got.out] };
  const sha = gitOut(src, ['rev-parse', 'HEAD']);
  const done = c.install(src);
  if (!done.ok) return { ok: false, summary: `installing ${name} failed`, details: done.out.split('\n').slice(-20) };
  remember(name, { installed: sha, latest: sha, checkedAt: Date.now() });
  // its own output: what it changed (new hooks for Codex need trusting again in /hooks)
  return { ok: true, summary: `${name} ${first ? 'installed' : 'updated'} at ${sha.slice(0, 7)}`, details: done.out.split('\n').filter(Boolean).slice(-20) };
}

/**
 * At autopilot start: for each installed companion whose main moved, ask to update (an interactive
 * terminal) or say how. Nothing for one not installed, offline, or current.
 * @param {import('../../core/types.js').Ctx} ctx @param {(line: string) => void} log
 * @param {string[]} [names]  default every companion
 */
export async function offerUpdates(ctx, log, names = Object.keys(COMPANIONS)) {
  // the common opt-out for update checks (npm's update-notifier and others): CI, and wololo's own suite
  if (process.env.NO_UPDATE_NOTIFIER) return;
  for (const name of names) {
    const newer = updateAvailable(name);
    if (!newer) continue;
    const what = `${name} has an update (${newer[0]?.slice(0, 7) ?? 'unknown version'} → ${newer[1].slice(0, 7)})`;
    if (!ctx.prompt) {
      log(`${what}: wololo companions update ${name}`);
      continue;
    }
    const answer = (await ctx.prompt(`${what}. Update now? [y/N]`, 'n')).trim().toLowerCase();
    if (answer !== 'y' && answer !== 'yes') {
      log(`${name} not updated; wololo companions update ${name} does it later`);
      continue;
    }
    const r = installLatest(name);
    log([r.summary, ...r.details].join('; '));
  }
}
