import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { constants, getPriority, homedir, setPriority, tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { killTree, onPath } from '../../../core/exec.js';
import { spawn, spawnSync } from '../../../core/proc.js';
import { tail } from '../../../core/text.js';
import { blankness } from './png.js';
import { shotPath, sleep, startApp } from './run.js';
import { browserTurn, finishTurn } from './turn.js';
import { statePath } from '../../../core/state.js';
import { connect } from './devtools.js';
import { probeProblems } from '../../probes/check.js';
export { connect };

/**
 * Opening a url: a headless Chrome or Edge (already installed, driven over the DevTools protocol;
 * no dependencies). Fails on uncaught errors, console.error, assets that fail to load (404s), and the
 * expected element missing or blank.
 */

const CANDIDATES = {
  win32: ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'],
  darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
  linux: ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge'],
};

/** Browsers built on Chromium: they speak the DevTools protocol wololo drives. */
/** Prefix of the throwaway browser profiles app checks make in the system temp folder (clean sweeps old ones). */
export const BROWSER_PROFILE = 'wololo-browser-';
const CHROMIUM = /(chrome|chromium|brave|msedge|vivaldi|opera|thorium|yandex)\.exe$/i;

/**
 * The browser a shell open command starts, when it is a Chromium one that exists.
 * @param {string} command  e.g. `"C:\…\brave.exe" --single-argument %1`
 * @param {(p: string) => boolean} [exists]
 */
export function chromiumFrom(command, exists = existsSync) {
  const exe = (/^"([^"]+)"/.exec(command)?.[1] ?? command.split(/\s+/)[0] ?? '').trim();
  return exe && CHROMIUM.test(exe) && exists(exe) ? exe : undefined;
}

/**
 * The user's default browser, when it is a Chromium one (Windows: the https handler).
 * ponytail: Windows only; macOS and Linux fall through to the usual install places.
 */
function defaultBrowser() {
  if (process.platform !== 'win32') return undefined;
  const reg = (/** @type {string[]} */ args) => spawnSync('reg', ['query', ...args], { encoding: 'utf8', windowsHide: true }).stdout ?? '';
  const prog = /ProgId\s+REG_SZ\s+(\S+)/.exec(reg(['HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice', '/v', 'ProgId']))?.[1];
  if (!prog) return undefined;
  const cmd = /REG_SZ\s+(.+)/.exec(reg([`HKCR\\${prog}\\shell\\open\\command`, '/ve']))?.[1] ?? '';
  return chromiumFrom(cmd.trim());
}

/** Chrome, Chromium, Edge or Brave: WOLOLO_BROWSER, else the user's default browser when it is one of them, else the usual install places, else Playwright's cached Chromium. */
export function findBrowser() {
  return browsers()[0];
}

/** Every browser to try, in order: WOLOLO_BROWSER, the user's default, then the known installs. */
export function browsers() {
  if (process.env.WOLOLO_BROWSER) return [process.env.WOLOLO_BROWSER];
  const local = process.env.LOCALAPPDATA ? [join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe')] : [];
  const installed = [...local, ...(CANDIDATES[/** @type {keyof typeof CANDIDATES} */ (process.platform)] ?? CANDIDATES.linux)].filter((p) => (isAbsolute(p) ? existsSync(p) : onPath(p)));
  const preferred = defaultBrowser();
  return [...new Set([...(preferred ? [preferred] : []), ...installed, ...playwrightBuilds('chromium', PLAYWRIGHT_CHROMIUM)])];
}

/** Put a running browser below normal priority (never its core set); false where it refuses. @param {number} pid */
function lowered(pid) {
  try {
    setPriority(pid, constants.priority.PRIORITY_BELOW_NORMAL);
    return getPriority(pid) >= constants.priority.PRIORITY_BELOW_NORMAL;
  } catch {
    return false;
  }
}

/** Where Playwright keeps the browsers it downloads: PLAYWRIGHT_BROWSERS_PATH, else its per-platform cache. */
export function playwrightCache(env = process.env, platform = process.platform, home = homedir()) {
  if (env.PLAYWRIGHT_BROWSERS_PATH && env.PLAYWRIGHT_BROWSERS_PATH !== '0') return env.PLAYWRIGHT_BROWSERS_PATH;
  if (platform === 'win32') return env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'ms-playwright') : '';
  if (platform === 'darwin') return join(home, 'Library', 'Caches', 'ms-playwright');
  return join(env.XDG_CACHE_HOME || join(home, '.cache'), 'ms-playwright');
}

/**
 * Executables of one Playwright browser kind in its cache, newest build first.
 * @param {string} kind  folder prefix, e.g. `chromium_headless_shell`
 * @param {string[]} exes  executable paths inside a build folder, per platform build
 */
export function playwrightBuilds(kind, exes, root = playwrightCache()) {
  if (!root || !existsSync(root)) return [];
  return readdirSync(root)
    .filter((d) => d.startsWith(`${kind}-`))
    .sort((a, b) => Number(b.split('-').pop()) - Number(a.split('-').pop()))
    .flatMap((d) => exes.map((exe) => join(root, d, exe)))
    .filter((p) => existsSync(p));
}

/** Playwright's headless Chromium builds on this machine, newest first (Windows). */
function playwrightShells() {
  return process.platform === 'win32' ? playwrightBuilds('chromium_headless_shell', ['chrome-headless-shell-win64/chrome-headless-shell.exe']) : [];
}

/** Playwright's full Chromium builds, newest first: a browser on machines with nothing installed. */
const PLAYWRIGHT_CHROMIUM = ['chrome-linux64/chrome', 'chrome-linux/chrome', 'chrome-win64/chrome.exe', 'chrome-win/chrome.exe', 'chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium'];

/**
 * Launch the first browser that takes the run's core cap (inside a capped run): Brave denies changing
 * its processes ("Access is denied") and ran SwiftShader on 10-15 cores. Without a cap, or when none
 * takes it, the first browser, as before.
 */
export async function openBrowser() {
  const list = browsers();
  if (!list.length) throw new Error('no browser');
  const n = Number(process.env.WOLOLO_CPUS);
  if (n && process.platform === 'win32')
    // Chromium resets its core set at start, and changing it afterwards made it leak (35 GB): below-
    // normal priority is what keeps it behind the person's own apps. The first that takes that wins;
    // installed Brave raises its own and refuses being lowered, so it is passed over.
    for (const bin of [...playwrightShells(), ...list]) {
      const b = await launch(bin);
      if (b.pid && lowered(b.pid)) return b;
      await b.stop();
    }
  return launch(list[0]);
}

/** Wait until a URL answers at all (a dev server is up). @param {string} url @param {number} ms */
async function reachable(url, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      // a dev server's first answer compiles the page (Next.js: 10s+): 2s per try never let one through
      await fetch(url, { signal: AbortSignal.timeout(30_000) });
      return true;
    } catch {
      await sleep(300);
    }
  }
  return false;
}

/** Wait until nothing answers at a URL (a server still shutting down lets go). @param {string} url @param {number} ms */
async function free(url, ms) {
  const end = Date.now() + ms;
  for (;;) {
    try {
      await fetch(url, { signal: AbortSignal.timeout(2000) });
    } catch {
      return true;
    }
    if (Date.now() >= end) return false;
    await sleep(300);
  }
}

/** @param {() => Promise<{type:string,webSocketDebuggerUrl?:string}[]>} list */
export async function pageSocket(list, attempts = 50) {
  for (let i = 0; i < attempts; i++) {
    if (i) await sleep(100);
    const url = (await list()).find(t => t.type === 'page' && t.webSocketDebuggerUrl)?.webSocketDebuggerUrl;
    if (url) return url;
  }
  throw new Error('the browser opened no debuggable page');
}

/**
 * The headless browser's command line.
 * swiftshader: WebGL renders without a GPU, so a canvas game draws in CI and over SSH too.
 * in-process-gpu (Windows only): renders inside the browser process, which keeps the run's core cap;
 * Brave's separate GPU process ran SwiftShader on 15 cores and Windows refused to cap it (protected).
 * Chromium on macOS crashes with it.
 * password-store=basic: a throwaway profile needs no OS keyring; on a Linux box where none answers on
 * D-Bus, Chromium waits on it forever before sending a page request.
 * @param {string} profile @param {string} [platform]
 */
export const browserArgs = (profile, platform = process.platform) => [
  '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--password-store=basic',
  '--use-angle=swiftshader', '--enable-unsafe-swiftshader', ...(platform === 'win32' ? ['--in-process-gpu'] : []), '--window-size=1280,800', 'about:blank',
];

/**
 * Start the browser headless with a fresh profile and return its DevTools page socket.
 * @param {string} bin
 */
export async function launch(bin) {
  const profile = mkdtempSync(join(tmpdir(), BROWSER_PROFILE));
  // a browser that never started still made its profile
  const drop = () => rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  const child = spawn(bin, browserArgs(profile), { stdio: ['ignore', 'ignore', 'pipe'] });
  let err = '';
  child.stderr?.on('data', (b) => (err += b));
  /** @type {Error | undefined} */
  let failed;
  child.on('error', (e) => (failed = e));
  // the port is in <profile>/DevToolsActivePort: Edge 158 no longer prints "DevTools listening on" to stderr
  let port = '';
  for (const end = Date.now() + 20000; !port && Date.now() < end && !failed; await sleep(100)) {
    try {
      port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0].trim();
    } catch {
      // not written yet; on a starved core Chromium says where it listens on stderr well before the file
      port = /DevTools listening on ws:\/\/[^/]*:(\d+)\//.exec(err)?.[1] ?? '';
    }
  }
  if (!port) {
    killTree(child.pid);
    try { drop(); } catch { /* clean sweeps what is still held */ }
    throw failed ?? new Error(`the browser did not start: ${err.slice(-300)}`);
  }
  const http = `http://127.0.0.1:${port}`;
  // The process wololo spawned may be a launcher that already exited (Edge 158's msedge.exe): ask the
  // browser itself for its process, so stop() can make sure that one is gone.
  const signal = AbortSignal.timeout(15000);
  const control = await fetch(`${http}/json/version`, { signal })
    .then(r => r.json()).then(v => {
      if (!v || typeof v !== 'object' || !('webSocketDebuggerUrl' in v) || typeof v.webSocketDebuggerUrl !== 'string') throw new Error('missing browser socket');
      return connect(v.webSocketDebuggerUrl);
    })
    .catch(e => { killTree(child.pid); try { drop(); } catch { /* clean sweeps it */ } throw e; });
  /** @type {number | undefined} */
  const pid = (await control.send('SystemInfo.getProcessInfo').catch(() => null))?.processInfo?.find((/** @type {any} */ p) => p.type === 'browser')?.id ?? child.pid;
  // never change a running browser's core set or priority: re-capping one (in-process SwiftShader) made
  // v-sim-v2's page grow ~70 MB/s, 35 GB in one app check, until the machine ran out of memory. Started
  // from the capped run it inherits the cap; one that does not (Brave) is not used (openBrowser).
  const browser = {
    pid,
    /** The kinds of process the browser runs (browser, renderer, GPU, utility), from the browser itself. */
    processTypes: async () => /** @type {string[]} */ (((await control.send('SystemInfo.getProcessInfo').catch(() => null))?.processInfo ?? []).map((/** @type {any} */ p) => p.type)),
    /** Close the browser and return once its process is gone (killed if it does not close). */
    stop: async () => {
      await Promise.race([control.send('Browser.close').catch(() => {}), sleep(3000)]);
      control.close();
      for (const id of new Set([pid, child.pid])) {
        for (let i = 0; i < 30 && alive(id); i++) await sleep(100);
        if (alive(id)) killTree(id);
      }
      for (let i = 0; i < 50 && alive(pid); i++) await sleep(100);
      if (alive(pid)) throw new Error(`the browser (pid ${pid}) would not stop`);
      try {
        drop(); // retried: on Windows the browser's helpers hold the profile for a moment after it exits
      } catch {
        // still held: wololo clean (run at every autopilot start) sweeps profiles over 6 hours old.
        // Windows never empties the temp folder by itself, so leaving it to the OS left 1,710 of them.
      }
    },
  };
  try {
    const ws = await pageSocket(async () => {
      const targets = await (await fetch(`${http}/json/list`, { signal })).json();
      return Array.isArray(targets) ? targets : [];
    });
    return { ...browser, ws };
  } catch (error) {
    await browser.stop();
    throw error;
  }
}

/** @param {number | undefined} pid */
function alive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const ERROR_PATH = /error|not-?found|(?<!\d)404(?!\d)|\/(?:403-forbidden|503-service-unavailable|not_found)(?:\/|$)/i;

/**
 * "redirected from <asked> to <landed>" when the page ended up on an error or not-found path it
 * was not asked for, else ''.
 * @param {string} asked @param {string} landed
 */
export function errorRedirect(asked, landed) {
  if (!landed || landed === asked) return '';
  const path = (/** @type {string} */ u) => {
    try {
      return new URL(u).pathname;
    } catch {
      return u;
    }
  };
  return ERROR_PATH.test(path(landed)) && !ERROR_PATH.test(path(asked)) ? `redirected from ${asked} to ${landed}` : '';
}

/**
 * Open the page and judge it.
 * @param {import('./index.js').AppCheck} check @param {import('./index.js').Where} where
 * @returns {Promise<import('./index.js').AppResult>}
 */
export async function runWeb(check, where) {
  if (!findBrowser()) return { ok: false, problems: ['no Chrome, Chromium or Edge found to open the app; install one or set WOLOLO_BROWSER to its path'] };
  const target = check.url ?? '';
  const url = /^https?:|^file:/.test(target) ? target : pathToFileURL(resolve(where.cwd, target)).href;
  const allow = check.allow ?? [];
  const allowed = (/** @type {string} */ s) => allow.some((a) => s.includes(a));
  /** @type {string[]} */
  const problems = [];
  let server;
  let browser;
  /** @type {(() => void) | undefined} */
  let handOn;
  try {
    // one app check at a time across the run, its server included: browsers render on ~10 cores, and
    // parallel worktrees run the same steps on the same port and dev-server cache (see turn.js)
    handOn = await browserTurn(statePath(where.root));
    if (check.start) {
      // something already answering there would be checked instead of the app, then vanish mid-check
      // (v-sim-v2: Vite with --strictPort exited on the taken port 5199; the page loaded from another
      // server, whose modules then failed with ERR_CONNECTION_REFUSED when it stopped)
      // ponytail: 15s covers a server shutting down; one that stays is reported, not waited out
      if (/^https?:/.test(url) && !(await free(url, 15_000))) return { ok: false, problems: [`something else already answers at ${url} before \`${check.start}\` started: stop it, or give this check its own port`] };
      server = startApp(check.start, where.cwd);
      const up = await Promise.race([reachable(url, check.readyMs ?? 90_000), server.exited.then(() => false)]);
      if (!up) return { ok: false, problems: [server.exit() !== null ? `\`${check.start}\` exited (${server.exit()}) before ${url} answered:\n${tail(server.output(), 20)}` : `the app never answered at ${url} after \`${check.start}\``] };
    }
    browser = await openBrowser();
    const cdp = await connect(browser.ws);
    /** @type {Map<string, string>} */
    const urls = new Map();
    cdp.on((method, p) => {
      if (method === 'Network.requestWillBeSent') urls.set(p.requestId, p.request.url);
      let problem = '';
      if (method === 'Inspector.targetCrashed') problem = 'the page crashed (the browser killed its renderer)';
      else if (method === 'Runtime.exceptionThrown') problem = `uncaught: ${p.exceptionDetails.exception?.description ?? p.exceptionDetails.text}`;
      else if (method === 'Runtime.consoleAPICalled' && p.type === 'error') problem = `console.error: ${p.args.map((/** @type {any} */ a) => a.value ?? a.description ?? '').join(' ')}`;
      // the browser asks for /favicon.ico on its own; a missing one is not the app's doing
      else if (method === 'Network.responseReceived' && p.response.status >= 400 && !p.response.url.endsWith('/favicon.ico')) problem = `${p.response.status} ${p.response.url}`;
      else if (method === 'Network.loadingFailed' && !p.canceled) problem = `failed to load (${p.errorText}): ${urls.get(p.requestId) ?? p.requestId}`;
      if (problem && !allowed(problem)) problems.push(problem.slice(0, 300));
    });
    await Promise.all(['Runtime.enable', 'Network.enable', 'Page.enable'].map((m) => cdp.send(m)));
    const loaded = new Promise((ok) => cdp.on((method) => method === 'Page.loadEventFired' && ok(true)));
    const nav = await cdp.send('Page.navigate', { url });
    if (nav.errorText) return { ok: false, problems: [`cannot open ${url}: ${nav.errorText}`] };
    if (!(await Promise.race([loaded, sleep(30_000).then(() => false)]))) problems.push(`the page did not finish loading within 30s: ${url}`);
    await sleep(check.waitMs ?? 3000);

    // an error page has a body too: a details page that redirects to /errors/not-found (seed data
    // missing) passed every check while showing nothing the step built
    const landed = String((await cdp.send('Runtime.evaluate', { returnByValue: true, expression: 'location.href' })).result.value ?? '');
    const redirect = errorRedirect(url, landed);
    if (redirect && !check.allowErrorRedirect) problems.push(`${redirect}: the page this check opens shows an error, not the screen (missing local data or a broken route?). A step that means to open that page sets "allowErrorRedirect": true`);

    const selector = check.expect ?? 'body';
    const look = async () => {
      const b = /** @type {{ x: number, y: number, width: number, height: number } | null} */ ((await cdp.send('Runtime.evaluate', { returnByValue: true, expression: `(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()` })).result.value);
      const shot = Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
      return { box: b, png: shot, drawn: !!b && b.width >= 2 && b.height >= 2 && !blankness(shot, b)?.blank };
    };
    // waits until it is drawn (up to settleMs), then judges: a page still loading data or compiling on a
    // dev server's first visit (a user's took ~12s) failed every time when looked at once after waitMs
    let seen = await look();
    for (const end = Date.now() + (check.settleMs ?? 60_000); !seen.drawn && Date.now() < end; ) {
      await sleep(1000);
      seen = await look();
    }
    const { box, png } = seen;
    const file = shotPath(where, 'png');
    writeFileSync(file, png);
    if (!box) problems.push(`nothing matches "${selector}": the app did not render what this check expects`);
    else if (box.width < 2 || box.height < 2) problems.push(`"${selector}" has no size (${Math.round(box.width)}x${Math.round(box.height)}): it is not on screen`);
    else {
      const b = blankness(png, box);
      if (b?.blank) problems.push(`"${selector}" is blank (one colour covers ${Math.round(b.share * 100)}% of it): nothing was drawn`);
    }
    // learned probes: kinds of bug verifiers found before (a held key, invisible input, doubled text), each
    // run from a fresh start on the page this check opened. Not on a canvas: they drive text boxes and lists.
    if (!problems.length && check.probes !== false && !/canvas/.test(selector)) problems.push(...(await probeProblems(cdp, url, where)));
    // a drawn app (a canvas: a game, a sim) is watched: frames spread over watchMs, kept as
    // <name>-t<N>s.png, so judges see behaviour over time, not a still. v-sim-v2: animals walked in
    // place, then villagers looked static and nothing like the brief; stills never showed either.
    // (not a page that already failed: frames add nothing to "it does not open")
    const watchMs = problems.length ? 0 : (check.watchMs ?? (/canvas/.test(selector) ? 30_000 : 0));
    const count = watchMs > 0 ? Math.max(1, check.frames ?? 6) : 0;
    /** @type {string[]} */
    const frames = [];
    for (let i = 1; i <= count; i++) {
      await sleep(watchMs / count);
      const at = shotPath(where, 'png').replace(/\.png$/, `-t${Math.round((i * watchMs) / count / 1000)}s.png`);
      writeFileSync(at, Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
      frames.push(at);
    }
    // then a burst a tenth of a second apart (<name>-b<N>.png): frames a second or more apart cannot show
    // how things move (v-sim-v2 at 1x: villagers teleported and the clock raced; no judge could see it)
    /** @type {string[]} */
    const burst = [];
    for (let i = 1; count && i <= (check.burst ?? 4); i++) {
      await sleep(100);
      const at = shotPath(where, 'png').replace(/\.png$/, `-b${i}.png`);
      writeFileSync(at, Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
      burst.push(at);
    }
    cdp.close();
    return { ok: problems.length === 0, problems, screenshot: file, ...(frames.length ? { frames } : {}), ...(burst.length ? { burst } : {}) };
  } catch (e) {
    return { ok: false, problems: [...problems, `could not open the app: ${/** @type {Error} */ (e).message}`] };
  } finally {
    const app = server;
    await finishTurn(browser?.stop, async () => {
      if (!app) return;
      app.stop();
      await Promise.race([app.exited, sleep(5000)]);
    }, handOn);
  }
}
