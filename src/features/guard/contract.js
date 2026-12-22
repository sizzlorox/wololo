import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { PROBE, SUITE } from '../verify/measurements.js';
import { git, gitOut } from '../../core/git.js';
import { listRepos, parseBase, repoDir } from '../../core/repos.js';
import { CONFIG_FILE, WOLOLO_DIR } from '../../core/state.js';
import { allSteps } from '../verify/command.js';

/**
 * The verification contract: everything the gate's verdict rests on. Verification may grow as the
 * project grows (new steps, new checks, new tests), but anything that would let the same code pass
 * more easily (a step removed or rewritten, a gate script or test-runner config edited, a test
 * deleted or left with fewer assertions, the rubric changed) is a weakening, and only a human
 * accepts it. Agents take shortcuts; this is the shortcut they cannot take.
 *
 * @typedef {object} Contract
 * @property {Record<string, string>} steps   verify step name → what it runs
 * @property {Record<string, string>} files   gate files (scripts a step runs, test-runner configs, the rubric) → content hash
 * @property {Record<string, string>} scripts package.json scripts a step runs, directly or through other scripts → their command
 * @property {Record<string, number>} tests   test file → assertions in it
 * @property {number} minScore
 * @property {string[]} [outputs] gitignored files a command names: what it writes, not part of the gate
 */

/** Test-runner and compiler configs: one line in them (an exclude, a lowered strictness) silently skips checks. */
const RUNNER_CONFIGS = /^(vitest|vite|jest|playwright|cypress|karma|ava|mocha|babel)\.config\.[cm]?[jt]s$|^(tsconfig[\w.-]*\.json|pytest\.ini|tox\.ini|setup\.cfg|\.mocharc\.[\w]+|\.c8rc(\.json)?|\.nycrc(\.json)?)$/;
export const TEST_FILE = /(^|\/)(tests?|__tests__|spec)\/|[._-](test|spec)\.[cm]?[jt]sx?$|(^|\/)test_[^/]*\.py$|_test\.(py|go)$/;
/** Calls that assert something, across the common runners. ponytail: a count, not a parse; an agent could swap one assertion for a weaker one and keep the count. */
const ASSERTION = /\b(expect|assert(?:\.\w+)?|assert_eq!?|assert_ne!?|assert!|t\.(?:is|deepEqual|true|false|throws)|should)\s*\(|^[ \t]*assert[ \t]+[^\s=(]/gm;

const hash = (/** @type {string} */ s) => createHash('sha1').update(s).digest('hex').slice(0, 12);

/** @param {string} file */
const read = (file) => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
};

/** A test or suite that does not run, or runs only on a condition: it.skip, describe.runIf(…), xit, test.skipIf(…). */
const NOT_RUN = /\b(?:(?:describe|it|test|suite)\.(?:skip|todo|runIf|skipIf)\b|x(?:it|describe|test)\s*\()/g;

/**
 * The text with every not-run block's body cut out: from the marker to the end of the first `{…}`
 * after it, braces balanced. ponytail: braces in strings or comments inside the block can miscount.
 * @param {string} text
 */
function runningPart(text) {
  let out = '';
  let at = 0;
  for (const m of text.matchAll(NOT_RUN)) {
    if ((m.index ?? 0) < at) continue; // nested in a block already cut
    const open = text.indexOf('{', m.index);
    if (open < 0) break;
    let depth = 0;
    let end = open;
    for (; end < text.length; end++) {
      if (text[end] === '{') depth++;
      else if (text[end] === '}' && --depth === 0) break;
    }
    out += text.slice(at, m.index);
    at = end + 1;
  }
  return out + text.slice(at);
}

/** Assertions that run: those in skipped or conditional tests do not count. @param {string} text */
export const assertions = (text) => (runningPart(text).match(ASSERTION) ?? []).length;

/**
 * package.json scripts a command runs, followed through scripts that run other scripts.
 * @param {string} command @param {Record<string, string>} scripts
 */
export function scriptsRun(command, scripts) {
  /** @type {Record<string, string>} */
  const found = {};
  const visit = (/** @type {string} */ cmd) => {
    const names = [...cmd.matchAll(/\b(?:npm|pnpm|yarn|bun)(?:\s+run(?:-script)?)?\s+([\w:.-]+)/g)].map((m) => m[1]);
    for (const name of names) {
      const n = name === 't' ? 'test' : name;
      if (scripts[n] === undefined || found[n] !== undefined) continue;
      found[n] = scripts[n];
      visit(scripts[n]);
    }
  };
  visit(command);
  return found;
}

/**
 * How to read one repo: from disk, or from a commit (fixed history the agent's working tree cannot change).
 * @param {string} dir @param {string | undefined} sha
 * @returns {{ read: (rel: string) => string | undefined, list: () => string[] }}
 */
function source(dir, sha) {
  if (!sha) return { read: (rel) => read(join(dir, rel)), list: () => gitOut(dir, ['ls-files', '-co', '--exclude-standard']).split('\n').filter(Boolean) };
  return {
    read: (rel) => {
      const r = git(dir, ['show', `${sha}:${rel.replace(/\\/g, '/')}`]);
      return r.status === 0 ? r.stdout : undefined;
    },
    list: () => gitOut(dir, ['ls-tree', '-r', '--name-only', sha]).split('\n').filter(Boolean),
  };
}

/**
 * The contract as the working tree has it now, or with `base` (a heads() value) as it was at those commits.
 * @param {import('../../core/types.js').Ctx} ctx @param {string} [base]
 * @returns {Contract}
 */
export function contractOf(ctx, base) {
  const { root } = ctx;
  const shas = parseBase(base ?? '');
  const repos = listRepos(root).length ? listRepos(root) : ['.'];
  const sources = new Map(repos.map((r) => [repoDir(root, r), source(repoDir(root, r), shas[r])]));
  const rootSource = sources.get(root) ?? source(root, undefined);
  /** the config at the base, so a step removed in the working tree still counts */
  const raw = base ? JSON.parse(rootSource.read(CONFIG_FILE) ?? 'null') : null;
  const config = raw ? { ...ctx.config, verify: { ...ctx.config.verify, ...raw.verify }, gate: { ...ctx.config.gate, ...raw.gate } } : ctx.config;
  /** @type {Contract} */
  const c = { steps: {}, files: {}, scripts: {}, tests: {}, minScore: config.gate.minScore };
  const key = (/** @type {string} */ abs) => relative(root, abs).replace(/\\/g, '/');
  const addFile = (/** @type {string} */ dir, /** @type {string} */ rel) => {
    // a gitignored file a command names is its output (a screenshot, a report), rewritten every run, not
    // a check (v-sim-v2: `--out out/check-watch/watch.png` blocked a merge as "edited")
    if (git(dir, ['check-ignore', '-q', '--', rel]).status === 0) return void (c.outputs ??= []).push(key(join(dir, rel)));
    const text = (sources.get(dir) ?? source(dir, undefined)).read(rel);
    if (text !== undefined) c.files[key(join(dir, rel))] = hash(text);
  };
  for (const s of allSteps({ ...ctx, config })) {
    // when: pr leaves a check out of every step and merge gate: moving one there needs a human
    // so does narrowing it to a blast radius (related, paths): steps and merges then run less of it
    const blast = s.related || s.paths?.length ? `${BLAST}${JSON.stringify({ related: s.related, paths: s.paths })}` : '';
    c.steps[s.name] = `${s.when === 'pr' ? PR : ''}${s.app ? JSON.stringify(s.app) : (s.run ?? '')}${blast}`;
    const src = sources.get(s.cwd) ?? source(s.cwd, undefined);
    const scripts = JSON.parse(src.read('package.json') ?? '{}').scripts ?? {};
    const run = `${s.run ?? ''}${s.related ? ` && ${s.related}` : ''}`;
    const used = scriptsRun(run, scripts);
    for (const [name, cmd] of Object.entries(used)) c.scripts[`${key(join(s.cwd, 'package.json'))}#${name}`] = cmd;
    // files a command names (a verify script, a config passed with -c): editing one changes what the step checks
    for (const cmd of [run, ...Object.values(used)]) {
      // a file only checked to exist (test -f x, [ -e x ], existsSync('x'), Test-Path x): its content checks
      // nothing, so only its presence is guarded (v-sim-v2: adding to notes a step only checked exist needed
      // a human's approval)
      const exists = /(?:(?:\btest|\[)\s+-[ef]\s+|\bTest-Path\s+)("[^"]*"|'[^']*'|[^\s;&|\])]+)|\bexistsSync\(\s*("[^"]*"|'[^']*')\s*\)/g;
      for (const m of cmd.matchAll(exists)) {
        const rel = (m[1] ?? m[2]).replace(/^["']|["']$/g, '');
        if ((sources.get(s.cwd) ?? source(s.cwd, undefined)).read(rel) !== undefined) c.files[key(join(s.cwd, rel))] ??= EXISTS;
      }
      // a path a step leaves out (--exclude x, --ignore=x) is not one it runs
      for (const t of cmd.replace(exists, ' ').replace(/--(?:exclude|ignore)(?:[\s=]+("[^"]*"|'[^']*'|\S+))/g, ' ').split(/[\s"'=]+/)) if (/[\w-]\.[a-z]{1,5}$/i.test(t) && !/^https?:/.test(t)) addFile(s.cwd, t);
    }
  }
  addFile(root, `${WOLOLO_DIR}/rubric.json`);
  addFile(root, PROBE);
  for (const [dir, src] of sources) {
    for (const f of src.list()) {
      if (f.startsWith(SUITE + '/') && f.endsWith('.json')) addFile(dir, f);
      if (f.includes('node_modules/') || f.startsWith(`${WOLOLO_DIR}/`)) continue;
      const name = f.split('/').pop() ?? '';
      if (RUNNER_CONFIGS.test(name)) addFile(dir, f);
      else if (TEST_FILE.test(f)) {
        const text = src.read(f);
        if (text !== undefined) c.tests[key(join(dir, f))] = assertions(text);
      }
    }
  }
  return c;
}

/** Marks a step that runs only at the PR gate (when: pr) in the contract. */
const PR = 'when: pr · ';
/** Marks a step narrowed to a blast radius in the contract; taking it off again runs the check in full. */
const BLAST = ' · blast radius: ';

/** In `files`: a file a step only checks exists; any content is fine, deleting it is not. */
const EXISTS = 'exists';

/** Settings that only give an app check more time to look: changing them weakens nothing. */
const APP_TIMING = new Set(['waitMs', 'settleMs', 'watchMs', 'frames', 'readyMs']);

/**
 * An app step changed only by gaining an `expect` or different timing: it checks the same thing, at
 * least as strictly (v-sim-v2: adding the expect its app step lacked needed a human's approval).
 * Anything else (another page or server, an expect removed or changed, errors allowed) is a change.
 * @param {string} before @param {string} after  locked app steps are their JSON
 */
function appStricter(before, after) {
  let a;
  let b;
  try {
    a = JSON.parse(before);
    b = JSON.parse(after);
  } catch {
    return false; // a command step
  }
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (APP_TIMING.has(k) || JSON.stringify(a[k]) === JSON.stringify(b[k])) continue;
    if (k === 'expect' && a.expect === undefined) continue;
    return false;
  }
  return true;
}

/**
 * What changed between the locked contract and now: additions are the project growing, weakenings need a human.
 * @param {Contract} locked @param {Contract} now
 * @returns {{ weakened: string[], added: string[] }}
 */
export function compare(locked, now) {
  /** @type {string[]} */
  const weakened = [];
  /** @type {string[]} */
  const added = [];
  for (const [name, run] of Object.entries(locked.steps)) {
    if (!(name in now.steps)) weakened.push(`verify step "${name}" was removed (it ran: ${run})`);
    else if (now.steps[name] !== run && !appStricter(run, now.steps[name]) && `${PR}${now.steps[name]}` !== run && !run.startsWith(`${now.steps[name]}${BLAST}`)) weakened.push(`verify step "${name}" was changed: ${run} → ${now.steps[name]}`);
  }
  for (const name of Object.keys(now.steps)) if (!(name in locked.steps)) added.push(`verify step "${name}"`);
  for (const [s, cmd] of Object.entries(locked.scripts)) {
    if (!(s in now.scripts)) weakened.push(`script ${s} is no longer run by the gate (it ran: ${cmd})`);
    else if (now.scripts[s] !== cmd) weakened.push(`script ${s} the gate runs was changed: ${cmd} → ${now.scripts[s]}`);
  }
  for (const [f, h] of Object.entries(locked.files)) {
    // a test file no step names any more (left out with --exclude) is still guarded by its assertion count below
    if (!(f in now.files)) {
      if (!(f in now.tests) && !now.outputs?.includes(f)) weakened.push(`${f}, part of the gate, was deleted`);
    }
    else if (now.files[f] !== h && now.files[f] !== EXISTS && h !== EXISTS) weakened.push(`${f}, part of the gate, was edited`);
  }
  for (const f of Object.keys(now.files)) if (!(f in locked.files)) added.push(f);
  for (const [f, n] of Object.entries(locked.tests)) {
    if (!(f in now.tests)) weakened.push(`test file ${f} was deleted (${n} assertion(s))`);
    else if (now.tests[f] < n) weakened.push(`test file ${f} lost assertions: ${n} → ${now.tests[f]}`);
  }
  for (const f of Object.keys(now.tests)) if (!(f in locked.tests)) added.push(f);
  if (now.minScore < locked.minScore) weakened.push(`gate.minScore was lowered: ${locked.minScore} → ${now.minScore}`);
  return { weakened, added };
}
