import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson, toPosix, writeJson } from '../../core/files.js';
import { mainCheckout } from '../../core/repos.js';
import { statePath } from '../../core/state.js';
import { alive } from '../watch/view.js';

/**
 * The ratchet locks the project's checks; this locks the checker. An autopilot fixer once edited
 * src/features/guard/coverage.js in the global npm install of wololo to turn its own gate green, and
 * the step merged. So a run records a hash of wololo's own src/ when it starts, and every gate during
 * that run compares against it; the hooks refuse edits to the install outright.
 */

/** wololo's install directory: the folder holding its src/ and bin/. */
export const installDir = () => resolve(fileURLToPath(new URL('../../../', import.meta.url)));

/** Where a run's record lives: the main checkout's state, so a step's worktree reads the same one. @param {string} root */
const file = (root) => statePath(mainCheckout(root), 'wololo-self.json');

/** Every file under dir/src, path → sha1. @param {string} dir @returns {Record<string, string>} */
function hashes(dir) {
  /** @type {Record<string, string>} */
  const out = {};
  const src = join(dir, 'src');
  /** @param {string} d */
  const walk = (d) => {
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out[toPosix(relative(dir, p))] = createHash('sha1').update(readFileSync(p)).digest('hex');
    }
  };
  walk(src);
  return out;
}

/**
 * At autopilot start: remember what wololo's code is, for this run.
 * @param {string} root @param {string} [dir]  install directory @param {number} [pid]  the run's process
 */
export function recordSelf(root, dir = installDir(), pid = process.pid) {
  // autopilot on wololo itself: its src/ is the project, changing it is the work
  if (isProject(dir, root)) rmSync(file(root), { force: true });
  else writeJson(file(root), { at: new Date().toISOString(), dir, pid, files: hashes(dir) });
}

/**
 * Files of wololo's src/ that changed since the running autopilot recorded them, sorted. undefined
 * when no run is going: a record left by an ended run does not count (upgrading wololo between runs
 * is the person's call).
 * @param {string} root
 * @returns {string[] | undefined}
 */
export function selfChanged(root) {
  const rec = readJson(file(root), /** @type {{ dir: string, pid: number, files: Record<string, string> } | null} */ (null));
  // an install that is gone runs nothing: its pid alive again is another process (Windows reuses pids)
  if (!rec?.files || !alive(rec.pid) || !existsSync(join(rec.dir, 'src'))) return undefined;
  const now = hashes(rec.dir);
  return [...new Set([...Object.keys(rec.files), ...Object.keys(now)])].filter((f) => rec.files[f] !== now[f]).sort();
}

/**
 * The gate's part for it, while a run is going.
 * @param {string} root
 * @returns {{ name: string, ok: boolean, detail: string[] } | undefined}
 */
export function selfPart(root) {
  const changed = selfChanged(root);
  if (!changed) return undefined;
  return { name: 'wololo', ok: !changed.length, detail: changed.length ? [`wololo itself changed during this run: ${changed.join(', ')}; reinstall it or have a human restart the run`] : [] };
}

const MESSAGE = (/** @type {string} */ dir) => `Do not edit wololo itself (${dir}): it is the code that runs your gate, and a gate you changed proves nothing. If a wololo check is wrong, say so in your summary or \`wololo queue add --kind mistake "…"\`; a human fixes and reinstalls it.`;

/** Lower-case, forward slashes: paths compared the way Windows treats them. @param {string} p */
const norm = (p) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

/** Working on wololo itself: its source is the project, not the tool. @param {string} dir @param {string} root */
const isProject = (dir, root) => {
  const [d, r] = [norm(resolve(dir)), norm(resolve(root))];
  return d === r || r.startsWith(`${d}/`) || d.startsWith(`${r}/`);
};

/**
 * Of the paths an edit touched, those inside the wololo install.
 * @param {string[]} paths @param {string} dir  install directory @param {string} root  the project
 */
export function selfEditPaths(paths, dir, root) {
  if (isProject(dir, root)) return [];
  const d = norm(resolve(dir));
  return paths.filter((p) => isAbsolute(p) && norm(resolve(p)).startsWith(`${d}/`));
}

/** Shell words that write, move or delete files. */
const WRITES = /(^|[^<>2&])>>?|\b(tee|cp|mv|rm|rmdir|unlink|truncate|install|patch|ln)\b|\bsed\s+(-\w*i|--in-place)|\bperl\s+-\w*i|\bgit\s+(apply|checkout)\b|Set-Content|Add-Content|Out-File|Copy-Item|Move-Item|Remove-Item|New-Item|writeFileSync|appendFileSync|write_text|\bnpm\s+(link|pack)\b/i;

/**
 * Why a shell command must not run: it writes into the wololo install. Reading it is fine.
 * @param {string} command @param {string} dir  install directory @param {string} root  the project
 * @returns {string | undefined}
 */
export function selfEditProblem(command, dir, root) {
  if (isProject(dir, root)) return undefined;
  const d = norm(resolve(dir));
  // the same folder as Windows (c:/x), Git Bash (/c/x) and WSL (/mnt/c/x) write it
  const forms = [d, d.replace(/^([a-z]):/, '/$1'), d.replace(/^([a-z]):/, '/mnt/$1')];
  const cmd = norm(command);
  if (!forms.some((f) => cmd.includes(f))) return undefined;
  // the verbs, not the path: a folder named wololo-install must not read as `install`
  const verbs = forms.reduce((c, f) => c.split(f).join(' '), cmd);
  return WRITES.test(verbs) ? MESSAGE(dir) : undefined;
}

/** For the post-edit hook. @param {string[]} paths @param {string} root */
export const selfEditMessage = (paths, root) => {
  const hit = selfEditPaths(paths, installDir(), root);
  return hit.length ? `${MESSAGE(installDir())}\nRefused: ${hit.join(', ')}` : undefined;
};
