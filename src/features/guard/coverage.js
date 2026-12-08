import { join } from 'node:path';
import { readJson, writeJson } from '../../core/files.js';
import { CONFIG_FILE } from '../../core/state.js';
import { detect } from '../init/detect.js';
import { scriptsRun } from './contract.js';

/**
 * Verification grows with the project. When the project gains a test suite, a type checker, a build
 * or something people look at, the gate must run it: a gate that checks one file while the app grows
 * a renderer is how two days of green gates shipped a renderer that draws nothing.
 */

/**
 * Detected checks the configured steps do not run. A step covers a detected one when it runs the
 * same command, or runs it through package.json scripts; any app step covers the detected app step.
 * @param {string} root @param {import('../../core/config.js').VerifyStep[]} steps
 * @returns {import('../../core/config.js').VerifyStep[]}
 */
export function uncovered(root, steps) {
  const scripts = readJson(join(root, 'package.json'), /** @type {any} */ ({})).scripts ?? {};
  const runs = steps.map((s) => s.run ?? '').filter(Boolean);
  const reached = new Set(runs.flatMap((r) => Object.keys(scriptsRun(r, scripts))));
  const bodies = new Set([...runs, ...[...reached].map((n) => scripts[n])].map((r) => r.trim()));
  return detect(root).steps.filter((d) => {
    if (d.app) return !steps.some((s) => s.app);
    const run = (d.run ?? '').trim();
    const script = Object.keys(scriptsRun(run, scripts))[0];
    return !(bodies.has(run) || (script && (reached.has(script) || bodies.has(scripts[script]?.trim()))));
  });
}

/**
 * The gate's coverage part: the project's own checks must be in the gate.
 * @param {{ root: string, config: import('../../core/config.js').Config }} ctx
 */
export function coverage(ctx) {
  const missing = uncovered(ctx.root, ctx.config.verify.steps);
  return { name: 'coverage', ok: !missing.length, detail: missing.length ? [...missing.map((s) => `the project has ${s.name} (${s.run ?? JSON.stringify(s.app)}) but the gate does not run it`), 'Add them: wololo verify adopt (autopilot adopts them on its own).'] : [] };
}

/** Words that say a step changes what people see. */
const VISUAL = /\b(render(er|ing)?|screens?|ui|hud|menus?|sprites?|assets?|art|artwork|visuals?|draw(ing|s)?|display|camera|animations?|pages?|layout|css|styles?|themes?|icons?|images?|textures?|tiles?|screenshots?|graphics|dashboard)\b/i;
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
  const words = text.replace(/\S*[./]\S*/g, ' ');
  return VISUAL.test(words) || WINDOW.test(words);
};

/**
 * Add the uncovered checks to wololo.config.json (adding is always allowed; only removing needs a human).
 * A name already taken by a different step gets a suffix, so nothing configured is replaced.
 * @param {string} root
 * @returns {import('../../core/config.js').VerifyStep[]} what was added
 */
export function adoptMissing(root) {
  const path = join(root, CONFIG_FILE);
  const raw = readJson(path, /** @type {any} */ ({}));
  /** @type {import('../../core/config.js').VerifyStep[]} */
  const steps = raw.verify?.steps ?? [];
  const add = uncovered(root, steps).map((s) => {
    let name = s.name;
    for (let i = 2; steps.some((x) => x.name === name); i++) name = `${s.name}-${i}`;
    return { ...s, name };
  });
  if (add.length) writeJson(path, { ...raw, verify: { ...raw.verify, steps: [...steps, ...add] } });
  return add;
}
