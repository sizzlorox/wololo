import { join } from 'node:path';
import { readJson, writeJson } from '../../core/files.js';
import { git, gitOut } from '../../core/git.js';
import { parseBase, repoDir } from '../../core/repos.js';
import { MANIFEST_FILE, statePath } from '../../core/state.js';
import { failureTail } from '../../core/text.js';
import { clip } from './budget.js';
import { allSteps, runVerify } from '../verify/command.js';
import { commands as boardCommands } from '../board/command.js';
import { writeTask } from '../board/store.js';

const board = Object.fromEntries(boardCommands.map((c) => [c.name, c]));

/** Verify steps known to fail on main, with the commit they were seen failing at. @param {string} root */
const file = (root) => statePath(root, 'main-red.json');

/**
 * Queue a step that makes main green again (once per red: task add refuses a near-duplicate).
 * v-sim-v2: main failed its planner and perf tests, and steps kept landing past it on the promise that
 * "a step that fixes it lands normally", but none was queued, so main stayed red until a person saw it.
 * @param {import('../../core/types.js').Ctx} ctx @param {string} group @param {string[]} names
 * @param {string} failures  what the gate printed @param {string} main
 * @returns {Promise<boolean>} a step was queued
 */
export async function repairRed(ctx, group, names, failures, main) {
  const r = await board['task add'].run(
    {
      title: `Make ${main} green again: ${names.join(', ')}`,
      group,
      body: [`${main} fails ${names.join(', ')}, and steps are landing past it. Find which merge broke it (git log, bisect if needed) and fix the cause; never weaken or skip a test to get green.`, '', 'What failed:', clip(failureTail(failures, 40), 4000)].join('\n'), // runners print what failed last
    },
    ctx,
  );
  // urgent: new steps wait for it instead of piling onto the red branch (v-sim-v2 run 36: it sat queued
  // while two feature steps started and landed past it)
  if (r.ok) writeTask(ctx.root, { ...r.data, urgent: true });
  return r.ok;
}

/** Main as of the last merge that passed the whole gate. @param {string} root */
const greenFile = (root) => statePath(root, 'main-green.json');

/**
 * Main passed its whole gate at `at` (a green merge moved it there): a check failing on a re-run at that
 * same commit is a flake, not red main (v-sim-v2: a perf test failed under load right after the branch
 * passed, the branch was marked red, and two steps landed without their tests passing).
 * @param {string} root @param {string} at  heads() as JSON
 */
export function markGreen(root, at) {
  writeJson(greenFile(root), { at });
}

/**
 * Main is green at `base` (heads() as JSON): it passed its whole gate there, or since then it gained only
 * wololo's own commits (a learned skill on trial: .wololo/ plus the copies sync generates from it).
 * @param {string} root @param {string} base
 */
function greenAt(root, base) {
  const at = readJson(greenFile(root), { at: '' }).at;
  if (!at || at === base) return at === base;
  /** @param {string} k  heads() as JSON (a sha, or a repo map), as the merge loop keys main */
  const heads = (k) => {
    try {
      return parseBase(JSON.parse(k));
    } catch {
      return {};
    }
  };
  const from = heads(at);
  const to = heads(base);  if (!Object.keys(to).length || Object.keys(to).some((r) => !from[r])) return false;
  return Object.keys(to).every((r) => {
    const dir = repoDir(root, r);
    if (git(dir, ['merge-base', '--is-ancestor', from[r], to[r]]).status !== 0) return false;
    const generated = new Set(Object.keys(readJson(join(dir, MANIFEST_FILE), { files: {} }).files ?? {}));
    return gitOut(dir, ['diff', '--name-only', from[r], to[r]]).split('\n').filter(Boolean).every((f) => f.startsWith('.wololo/') || generated.has(f));
  });
}

/** @param {string} root @param {string[]} names @param {string} at */
export function markRed(root, names, at) {
  writeJson(file(root), { ...readJson(file(root), {}), ...Object.fromEntries(names.map((n) => [n, at])) });
}

/**
 * Main moved from `from` to `to` by committing only wololo's own files (the uncommitted .wololo/
 * changes committed before a merge): what was red at `from` is still red at `to`.
 * @template [T=string]
 * @param {string} root @param {string} from @param {string} to @param {T[]} files  changed between them
 * @param {(f: T) => boolean} [housekeeping]  default: a path under .wololo/
 */
export function carryRed(root, from, to, files, housekeeping = (f) => String(f).startsWith('.wololo/')) {
  if (!files.every(housekeeping)) return;
  if (readJson(greenFile(root), { at: '' }).at === from) markGreen(root, to);
  /** @type {Record<string, string>} */
  const known = readJson(file(root), {});
  const red = Object.keys(known).filter((n) => known[n] === from);
  if (red.length) markRed(root, red, to);
}

/**
 * The main checkout's uncommitted changes were committed before a merge (heads `pre` → `before`):
 * when they were only housekeeping (wololo's own files, or a lockfile whose only change is wololo's
 * entry), main is still as red as it was.
 * @param {string} root @param {string} pre @param {string} before  heads() values
 */
export function carryCommitted(root, pre, before) {
  if (pre === before) return;
  const from = parseBase(pre);
  const to = parseBase(before);
  const changed = Object.keys(to).flatMap((r) => (from[r] === to[r] ? [] : gitOut(repoDir(root, r), ['diff', '--name-only', from[r], to[r]]).split('\n').filter(Boolean).map((f) => ({ r, f }))));
  const show = (/** @type {string} */ r, /** @type {string} */ sha, /** @type {string} */ f) => git(repoDir(root, r), ['show', `${sha}:${f}`]).stdout ?? '';
  const housekeeping = (/** @type {{ r: string, f: string }} */ { r, f }) => f.startsWith('.wololo/') || (/(^|\/)package-lock\.json$/.test(f) && onlyWololoDiffers(show(r, from[r], f), show(r, to[r], f)));
  carryRed(root, JSON.stringify(pre), JSON.stringify(before), changed, housekeeping);
}

/**
 * Two package-lock.json texts that differ only in wololo's own entry (updating wololo, a dev tool no
 * test loads, rewrites it). Anything else, or a file that does not parse, is a real change.
 * @param {string} a @param {string} b
 */
export function onlyWololoDiffers(a, b) {
  /** @param {string} text */
  const strip = (text) => {
    const lock = JSON.parse(text);
    delete lock.packages?.['node_modules/wololo'];
    for (const k of ['dependencies', 'devDependencies']) delete lock.packages?.['']?.[k]?.wololo;
    delete lock.dependencies?.wololo; // lockfile v1
    return JSON.stringify(lock);
  };
  try {
    return strip(a) === strip(b);
  } catch {
    return false;
  }
}

/**
 * The verify steps among `names` a title sets out to fix: it names the step's command (up to its own
 * ` -- ` arguments) or the step as `name`. ponytail: a text match; a title that paraphrases slips by.
 * @param {import('../../core/types.js').Ctx} ctx @param {string} title @param {string[]} names
 */
export function aimedAt(ctx, title, names) {
  const t = title.toLowerCase();
  return names.filter((n) => {
    const cmd = (allSteps(ctx).find((s) => s.name === n)?.run ?? '').split(' -- ')[0].trim().toLowerCase();
    return (cmd && t.includes(cmd)) || t.includes(`\`${n.toLowerCase()}\``);
  });
}

/**
 * The verify steps that made a merge gate red but were already red on main before the merge, or null
 * when the merge itself broke something. Only verify (and the rubric, which scores verify) may be red;
 * every failing step must fail on main too. Call with the checkout reset to main as it was (`base`).
 * ponytail: step-level, so a step that fails on main and fails worse after the merge still counts as
 * pre-existing; compare failing test names if that lets breakage through.
 * @param {import('../../core/types.js').Ctx} ctx
 * @param {{ parts: { name: string, ok: boolean, failed?: string[] }[] }} gate
 * @param {string} base  main before the merge (a stable key, e.g. its heads as JSON)
 * @param {string} [title]  the step's: a step about a red check is not done while it is red
 * @returns {Promise<string[] | null>}
 */
export async function alreadyRed(ctx, gate, base, title = '') {
  const red = gate.parts.filter((p) => !p.ok);
  if (red.some((p) => p.name !== 'verify' && p.name !== 'rubric')) return null;
  const failed = red.find((p) => p.name === 'verify')?.failed ?? [];
  if (!failed.length || aimedAt(ctx, title, failed).length) return null;
  if (greenAt(ctx.root, base)) return null;
  /** @type {Record<string, string>} */
  const known = readJson(file(ctx.root), {});
  const unknown = failed.filter((n) => known[n] !== base);
  if (unknown.length) {
    const r = await runVerify(ctx, { steps: unknown, stage: 'merge', record: false });
    if (r.results.some((x) => x.ok) || r.results.length < unknown.length) return null;
    markRed(ctx.root, unknown, base);
  }
  return failed;
}
