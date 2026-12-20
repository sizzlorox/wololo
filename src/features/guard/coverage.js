import { join } from 'node:path';
import { readJson, writeJson } from '../../core/files.js';
import { isWorkspace, listRepos, repoDir } from '../../core/repos.js';
import { CONFIG_FILE } from '../../core/state.js';
import { detect } from '../init/detect.js';
import { repoSteps } from '../verify/steps.js';
import { scriptsRun } from './contract.js';

/**
 * Verification grows with the project. When the project gains a test suite, a type checker, a build
 * or something people look at, the gate must run it: a gate that checks one file while the app grows
 * a renderer is how two days of green gates shipped a renderer that draws nothing.
 */

/** @typedef {import('../../core/config.js').VerifyStep} VerifyStep */
/** @typedef {Record<string, { verify?: VerifyStep[] }> | undefined} Repos  autopilot.repos */

/**
 * Checks detected in one folder that its steps do not run. A step covers a detected one when it runs
 * the same command, or runs it through package.json scripts; any app step covers the detected app step.
 * @param {string} dir @param {VerifyStep[]} steps @param {boolean} [hasApp]  an app step elsewhere covers this folder's app
 * @returns {VerifyStep[]}
 */
function uncoveredIn(dir, steps, hasApp = false) {
  const scripts = readJson(join(dir, 'package.json'), /** @type {any} */ ({})).scripts ?? {};
  const runs = steps.map((s) => s.run ?? '').filter(Boolean);
  const reached = new Set(runs.flatMap((r) => Object.keys(scriptsRun(r, scripts))));
  const bodies = new Set([...runs, ...[...reached].map((n) => scripts[n])].map((r) => r.trim()));
  return detect(dir).steps.filter((d) => {
    if (d.app) return !hasApp && !steps.some((s) => s.app);
    const run = (d.run ?? '').trim();
    const script = Object.keys(scriptsRun(run, scripts))[0];
    return !(bodies.has(run) || (script && (reached.has(script) || bodies.has(scripts[script]?.trim()))));
  });
}

/**
 * Detected checks the configured steps do not run. In a workspace each repo is detected on its own and
 * compared with that repo's steps (autopilot.repos[repo].verify, else its own wololo.config.json): the
 * workspace folder has no package.json or go.mod, so detecting there alone finds nothing. A repo's
 * missing checks carry `repo`; their commands run inside that repo, like its steps.
 * @param {string} root @param {VerifyStep[]} steps  the workspace's (or the single repo's) own steps
 * @param {Repos} [repos]  default: read from wololo.config.json
 * @returns {(VerifyStep & { repo?: string })[]}
 */
export function uncovered(root, steps, repos = readJson(join(root, CONFIG_FILE), /** @type {any} */ ({})).autopilot?.repos) {
  const own = uncoveredIn(root, steps);
  if (!isWorkspace(root)) return own;
  // an app step at the workspace root (cd fe && …) opens a repo's app as well as one inside it
  const rootApp = steps.some((s) => s.app);
  return [...own, ...listRepos(root).flatMap((repo) => uncoveredIn(repoDir(root, repo), repoSteps(root, repo, repos), rootApp).map((s) => ({ ...s, repo })))];
}

/**
 * The gate's coverage part: the project's own checks must be in the gate.
 * @param {{ root: string, config: import('../../core/config.js').Config }} ctx
 */
export function coverage(ctx) {
  const missing = uncovered(ctx.root, ctx.config.verify.steps, ctx.config.autopilot.repos);
  return {
    name: 'coverage',
    ok: !missing.length,
    detail: missing.length ? [...missing.map((s) => `${s.repo ?? 'the project'} has ${s.name} (${s.run ?? JSON.stringify(s.app)}) but the gate does not run it`), 'Add them: wololo verify adopt (autopilot adopts them on its own).'] : [],
  };
}

/** Words that say a step changes what people see. */
const VISUAL = /\b(render(er|ing)?|screens?|ui|hud|menus?|sprites?|assets?|art|artwork|visuals?|draw(ing|s)?|display|camera|animations?|pages?|layout|css|styles?|themes?|icons?|images?|textures?|tiles?|screenshots?|graphics|dashboard|buttons?|modals?|dialogs?|tooltips?|toolbars?|sidebars?|navbars?|panels?)\b/i;
/** "window" is a screen only next to app, browser or desktop: "a 30-day window" is not. */
const WINDOW = /\b(app|browser|desktop)\b(\W+\w+){0,3}?\W+windows?\b|\bwindows?\b(\W+\w+){0,3}?\W+(app|browser|desktop)\b/i;

/**
 * Files people see, by stack: components, pages, views, styles, assets, markup, game scenes and shaders.
 * API routes under a pages/app folder are not screens.
 */
const UI_FILE = /(^|\/)(components?|pages|app|views?|screens?|layouts?|widgets|ui|styles?|css|assets|public|static|templates|sprites?|textures?|shaders?|render(er)?)\/|\.(tsx|jsx|vue|svelte|astro|css|scss|sass|less|html?|svg|png|jpe?g|gif|webp|ico|tscn|tres|shader|glsl|wgsl|hlsl|uxml|uss|xaml|storyboard|xib)$/i;
const NOT_UI_FILE = /(^|\/)api\/|\.(test|spec)\.[cm]?[jt]sx?$/i;

/** @param {string} file  a changed path */
export const uiFile = (file) => UI_FILE.test(file) && !NOT_UI_FILE.test(file);

/**
 * Whether a step changes what people see. What it changes decides: a diff that touches no UI file is
 * not visual, whatever its text says (an i18n step quoting an API contract's "window" and "pages" was
 * blocked by `looked` forever). Before there is a diff, its words decide; file names and paths in them
 * (ui.test, src/renderer/x.ts) say where code is, not that people see it.
 * @param {string} text  a step's title and body
 * @param {string[]} [changed]  files the step changed so far
 */
export const seenByPeople = (text, changed = []) => {
  if (changed.length) return changed.some(uiFile);
  // A trailing period or ellipsis ends prose. Only an internal or leading dot can start an extension or dotfile.
  const words = text.split(/\s+/).filter((token) => {
    const bare = token.replace(/(?<=\.)["'”’)\]}]+$/, '');
    return !/\/|\.[^.]/.test(bare);
  }).join(' ');
  return VISUAL.test(words) || WINDOW.test(words) || /(?<![\w\\-])border-radius(?![\w\\-])/i.test(words);
};

/**
 * Add the uncovered checks to wololo.config.json (adding is always allowed; only removing needs a human).
 * A name already taken by a different step gets a suffix, so nothing configured is replaced. In a
 * workspace a repo's checks go to autopilot.repos.<repo>.verify (starting from the steps it has now,
 * its own wololo.config.json's included, so none of them is dropped).
 * @param {string} root
 * @returns {(VerifyStep & { repo?: string })[]} what was added
 */
export function adoptMissing(root) {
  const path = join(root, CONFIG_FILE);
  const raw = readJson(path, /** @type {any} */ ({}));
  /** @type {VerifyStep[]} */
  const steps = [...(raw.verify?.steps ?? [])];
  /** @type {Repos} */
  const repos = raw.autopilot?.repos;
  /** @type {Record<string, VerifyStep[]>} */
  const perRepo = {};
  const add = uncovered(root, raw.verify?.steps ?? [], repos).map(({ repo, ...s }) => {
    const into = repo ? (perRepo[repo] ??= [...repoSteps(root, repo, repos)]) : steps;
    let name = s.name;
    for (let i = 2; into.some((x) => x.name === name); i++) name = `${s.name}-${i}`;
    into.push({ ...s, name });
    return { ...s, name, ...(repo ? { repo } : {}) };
  });
  if (!add.length) return add;
  const next = { ...raw, verify: { ...raw.verify, steps } };
  if (Object.keys(perRepo).length) {
    const merged = { ...repos, ...Object.fromEntries(Object.entries(perRepo).map(([r, verify]) => [r, { ...repos?.[r], verify }])) };
    next.autopilot = { ...raw.autopilot, repos: merged };
  }
  writeJson(path, next);
  return add;
}
