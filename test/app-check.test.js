import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { test } from 'node:test';
import { descendants, processes } from '../src/core/exec.js';
import { kindOf, runAppCheck } from '../src/features/verify/app/index.js';
import { blankness } from '../src/features/verify/app/png.js';
import { browserArgs, chromiumFrom, connect, errorRedirect, findBrowser, launch } from '../src/features/verify/app/web.js';

test('error redirects include common static and localized missing-page paths', () => {
  for (const page of ['/404.html', '/en/404-page', '/errors/not-found']) {
    assert.match(errorRedirect('https://example.org/shop', 'https://example.org' + page), /redirected from/);
  }
  assert.equal(errorRedirect('https://example.org/shop', 'https://example.org/items?status=404'), '');
});

test('error redirects recognize not_found only as a complete path segment', () => {
  const origin = 'https://example.org';
  const item = origin + '/catalog/mittens';
  for (const page of ['/en/not_found/', '/en/NOT_FOUND', '/en/not-found/', '/en/notfound/']) {
    assert.match(errorRedirect(item, origin + page), /redirected from/);
  }
  assert.equal(errorRedirect(item, origin + '/search?reason=not_found'), '');
  assert.equal(errorRedirect(item, origin + '/help/not_found_examples'), '');
  assert.equal(errorRedirect(item, origin + '/help/item_not_found'), '');
});

test('error redirects allow intentional visits to not_found', () => {
  const origin = 'https://example.org';
  assert.equal(errorRedirect(origin + '/en/not_found', origin + '/errors/404'), '');
  assert.match(errorRedirect(origin + '/help/not_found_examples', origin + '/404'), /redirected from/);
});

test('error redirects recognize 403-forbidden only as a complete path segment', () => {
  const origin = 'https://example.org';
  const payroll = origin + '/staff/payroll';
  assert.match(errorRedirect(payroll, origin + '/403-forbidden'), /redirected from/);
  assert.match(errorRedirect(origin + '/tenant/reports', origin + '/en/403-Forbidden/?next=reports'), /redirected from/);
  assert.equal(errorRedirect(origin + '/orders', origin + '/orders/403'), '');
  assert.equal(errorRedirect(origin + '/help', origin + '/help/403-forbidden-troubleshooting'), '');
  assert.equal(errorRedirect(payroll, origin + '/login?next=/403-forbidden'), '');
  assert.equal(errorRedirect(origin + '/403-forbidden', origin + '/403-forbidden/'), '');
  assert.equal(errorRedirect(origin + '/en/403-FORBIDDEN/', origin + '/errors/403'), '');
  assert.match(errorRedirect(payroll, origin + '/errors/403'), /redirected from/);
});

test('a browser may list targets before it has a debuggable page', async () => {
  const { pageSocket } = await import('../src/features/verify/app/web.js');
  const pages = [[], [{ type: 'page' }], [{ type: 'page', webSocketDebuggerUrl: 'ws://page' }]];
  assert.equal(await pageSocket(async () => pages.shift() ?? []), 'ws://page');
  await assert.rejects(pageSocket(async () => [], 1), /no debuggable page/);
});

test("the user's default browser is used when it speaks the DevTools protocol", () => {
  // Brave was the default, but wololo went for Edge because Chrome was not installed
  const yes = () => true;
  assert.equal(chromiumFrom('"C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe" --single-argument %1', yes), 'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe');
  assert.equal(chromiumFrom('C:\\Apps\\Vivaldi\\vivaldi.exe %1', yes), 'C:\\Apps\\Vivaldi\\vivaldi.exe');
  assert.equal(chromiumFrom('"C:\\Program Files\\Mozilla Firefox\\firefox.exe" -osint -url "%1"', yes), undefined, 'Firefox does not speak it: fall back');
  assert.equal(chromiumFrom('"C:\\gone\\brave.exe" %1', () => false), undefined, 'not installed any more');
  assert.equal(chromiumFrom('', yes), undefined);
});

test('a stopped browser is gone: its real process, not just the launcher wololo started', { skip: !findBrowser() && 'no browser installed' }, async () => {
  // Edge 158's msedge.exe hands off to the real browser and exits: killing the launcher left every
  // headless browser running, each rendering WebGL on the CPU, until v-sim-v2 used all of it
  const b = await launch(/** @type {string} */ (findBrowser()));
  assert.ok(b.pid, 'it knows the real browser process');
  const alive = () => {
    try {
      process.kill(/** @type {number} */ (b.pid), 0);
      return true;
    } catch {
      return false;
    }
  };
  assert.equal(alive(), true);
  await b.stop();
  assert.equal(alive(), false, 'stop() returns only once the browser is gone');
});

test('the GPU-in-the-browser-process flag is for Windows only: Chromium on macOS crashes with it', () => {
  // a Mac: wololo's browser died on --in-process-gpu. The flag exists for a Windows-only reason
  // (Brave's GPU process refused the core cap), so no other platform gets it.
  assert.ok(browserArgs('/p', 'win32').includes('--in-process-gpu'));
  for (const os of ['darwin', 'linux']) assert.ok(!browserArgs('/p', os).includes('--in-process-gpu'), os);
  assert.ok(browserArgs('/p', 'darwin').includes('--user-data-dir=/p'));
});

test("the browser keeps its fresh profile's secrets in the profile, never the OS keyring", () => {
  // the cloud worker (Linux, no keyring answering on D-Bus): Chromium connected to the app's server and
  // waited on the keyring forever before sending the request, so every web app check timed out
  for (const os of ['linux', 'darwin', 'win32']) assert.ok(browserArgs('/p', os).includes('--password-store=basic'), os);
});

test('a browser that dies mid-check fails the check at once, instead of leaving it waiting forever', { skip: !findBrowser() && 'no browser installed', timeout: 60_000 }, async () => {
  // a Mac: the browser crashed and wololo never noticed; calls to a dead browser never answered
  const b = await launch(/** @type {string} */ (findBrowser()));
  const page = await connect(b.ws);
  try {
    process.kill(/** @type {number} */ (b.pid));
    const started = Date.now();
    await assert.rejects(page.send('Runtime.evaluate', { expression: 'new Promise(() => {})', awaitPromise: true }), /browser closed|crashed/);
    assert.ok(Date.now() - started < 15_000, 'noticed promptly');
    await assert.rejects(page.send('Runtime.evaluate', { expression: '1' }), /browser closed|crashed/, 'and later calls fail too');
  } finally {
    await b.stop().catch(() => {});
  }
});

test('subscribe to page crashes before sending commands, even when the socket stays open', async t => {
  let enabled = false;
  class Socket {
    onopen = () => {};
    /** @param {{data:string}} _event */
    onmessage(_event) {}
    constructor() { queueMicrotask(() => this.onopen()); }
    /** @param {string} text */
    send(text) {
      const { id, method } = JSON.parse(text);
      if (method === 'Inspector.enable') enabled = true;
      const reply = enabled && method === 'Runtime.evaluate' ? { method: 'Inspector.targetCrashed' } : { id, result: {} };
      this.onmessage({ data: JSON.stringify(reply) });
    }
    close() {}
  }
  t.mock.method(globalThis, 'WebSocket', function () { return new Socket(); });
  const page = await connect('ws://localhost/devtools/page/1');
  await assert.rejects(page.send('Runtime.evaluate'), /page crashed/);
  await assert.rejects(page.send('Page.navigate'), /page crashed/);
  page.close();
});

test('a page that crashes fails its calls at once: its socket stays open but it never answers again', { skip: !findBrowser() && 'no browser installed', timeout: 60_000 }, async () => {
  const b = await launch(/** @type {string} */ (findBrowser()));
  try {
    const page = await connect(b.ws);
    // Page.crash itself hangs on hosted Linux Chrome. Stop only the renderer
    // children of this disposable browser, leaving the browser socket live.
    const pending = page.send('Runtime.evaluate', { expression: 'new Promise(() => {})', awaitPromise: true });
    const rejected = assert.rejects(pending, /page crashed/);
    await page.send('Runtime.evaluate', { expression: '1' });
    const started = Date.now();
    if (process.platform === 'linux') {
      assert.ok(b.pid);
      const list = processes();
      const owned = new Set(descendants(b.pid, list));
      const renderers = list.filter(p => owned.has(p.pid) && p.pid !== b.pid && /(?:^|\s)--type=renderer(?:\s|$)/.test(p.cmd));
      assert.ok(renderers.length, 'found a renderer in the test browser process tree');
      for (const renderer of renderers) process.kill(renderer.pid, 'SIGKILL');
    } else {
      await assert.rejects(page.send('Page.crash'), /page crashed/);
    }
    await rejected;
    await assert.rejects(page.send('Runtime.evaluate', { expression: '1' }), /page crashed/);
    assert.ok(Date.now() - started < 15_000, 'pending and subsequent calls failed promptly');
    assert.ok((await b.processTypes()).includes('browser'), 'the browser survived the renderer crash');
    page.close();
  } finally {
    await b.stop();
  }
});

const dir = mkdtempSync(join(tmpdir(), 'wololo-app-'));
const page = (/** @type {string} */ name, /** @type {string} */ body) => writeFileSync(join(dir, name), `<!doctype html><html><body style="margin:0">${body}</body></html>`);
const where = (/** @type {string} */ name) => ({ cwd: dir, root: dir, name });
const draw2d = `<canvas id="c" width="300" height="200"></canvas><script>const g = document.getElementById('c').getContext('2d'); for (let i = 0; i < 30; i++) { g.fillStyle = 'hsl(' + i * 12 + ',70%,50%)'; g.fillRect(i * 10, (i * 37) % 180, 40, 20); }</script>`;

page('good.html', draw2d);
page('webgl.html', `<canvas id="c" width="300" height="200"></canvas><script>const gl = document.getElementById('c').getContext('webgl'); gl.enable(gl.SCISSOR_TEST); for (let i = 0; i < 12; i++) { gl.scissor(i * 25, 0, 25, 200); gl.clearColor(i / 12, 1 - i / 12, 0.5, 1); gl.clear(gl.COLOR_BUFFER_BIT); }</script>`);
page('blank.html', '<canvas id="c" width="300" height="200"></canvas>');
page('broken-asset.html', `${draw2d}<img src="sprites/villager.png">`);
page('throws.html', `${draw2d}<script>undefinedRenderer.start()</script>`);
page('no-canvas.html', '<div>loading…</div>');

/** A PNG of w x h RGB pixels from a colour function, to test the blank detector without a screen. */
function png(/** @type {number} */ w, /** @type {number} */ h, /** @type {(x: number, y: number) => number[]} */ at) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(at(x, y), y * (w * 3 + 1) + 1 + x * 3);
  const chunk = (/** @type {string} */ type, /** @type {Buffer} */ body) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(body.length);
    return Buffer.concat([len, Buffer.from(type), body, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

test('the check browser draws WebGL in its own process: no separate GPU process to escape the core cap', { skip: (process.platform !== 'win32' || !findBrowser()) && 'windows with a browser', timeout: 120_000 }, async () => {
  // v-sim-v2: Brave's GPU process ran SwiftShader on 15 cores under a 4-core run; Windows denied
  // capping it (raised priority, protected), while the browser process itself kept the cap
  const { connect } = await import('../src/features/verify/app/web.js');
  const b = await launch(/** @type {string} */ (findBrowser()));
  try {
    const page = await connect(b.ws);
    const drew = await page.send('Runtime.evaluate', { returnByValue: true, expression: "(() => { const g = document.createElement('canvas').getContext('webgl'); if (!g) return false; g.clearColor(1, 0, 0, 1); g.clear(g.COLOR_BUFFER_BIT); return true; })()" });
    page.close();
    assert.equal(drew.result.value, true, 'WebGL works, so the GPU side is in use');
    const types = await b.processTypes();
    assert.ok(types.includes('browser'), types.join());
    assert.ok(!types.includes('GPU') && !types.includes('gpu-process'), `a separate GPU process: ${types.join()}`);
  } finally {
    await b.stop();
  }
});

test('in a capped run the check browser is put below normal priority, and its core set is left as Chromium chose', { skip: (process.platform !== 'win32' || !findBrowser()) && 'windows with a browser', timeout: 120_000 }, async () => {
  // v-sim-v2: re-capping a running browser's cores (in-process SwiftShader) made it grow ~70 MB/s, 35 GB
  // in one app check, until the machine ran out of memory. Chromium resets its core set at start, so a
  // cap cannot be inherited; below-normal priority keeps it behind the person's own apps instead.
  const { spawnSync } = await import('node:child_process');
  const { openBrowser } = await import('../src/features/verify/app/web.js');
  const ps = (/** @type {string} */ c) => spawnSync('powershell', ['-NoProfile', '-Command', c], { encoding: 'utf8' }).stdout.trim();
  const prev = process.env.WOLOLO_CPUS;
  /** @param {string | undefined} cpus */
  const open = async (cpus) => {
    if (cpus === undefined) delete process.env.WOLOLO_CPUS;
    else process.env.WOLOLO_CPUS = cpus;
    const b = await openBrowser();
    const seen = { mask: ps(`(Get-Process -Id ${b.pid}).ProcessorAffinity.ToInt64()`), prio: ps(`(Get-Process -Id ${b.pid}).PriorityClass`) };
    await b.stop();
    return seen;
  };
  try {
    const free = await open(undefined);
    const capped = await open('2');
    assert.equal(capped.mask, free.mask, 'its core set is the one Chromium chose: nothing changed it');
    assert.match(capped.prio, /BelowNormal|Idle/, 'below normal priority');
  } finally {
    if (prev === undefined) delete process.env.WOLOLO_CPUS;
    else process.env.WOLOLO_CPUS = prev;
  }
});

test('one app check for any project: a url opens a browser, a window title a desktop app, otherwise a terminal', () => {
  assert.equal(kindOf({ url: 'index.html' }), 'web');
  assert.equal(kindOf({ start: 'cargo run', window: 'My Game' }), 'window');
  assert.equal(kindOf({ start: 'mytool --help' }), 'terminal');
});

test('blank detection reads real PNGs: one colour is blank, a drawn picture is not', () => {
  assert.equal(blankness(png(40, 30, () => [20, 20, 20]))?.blank, true);
  assert.equal(blankness(png(100, 100, (x, y) => (x > 97 && y > 97 ? [255, 255, 255] : [0, 0, 128])))?.blank, true, 'a resize grip in the corner is still blank');
  assert.equal(blankness(png(40, 30, (x, y) => [x * 6, y * 8, 128]))?.blank, false);
  assert.equal(blankness(png(40, 30, (x) => (x < 30 ? [0, 0, 128] : [200, 50, 0])))?.blank, false, 'a quarter drawn is not blank');
  assert.equal(blankness(png(40, 30, (x) => (x < 20 ? [255, 0, 0] : [0, 0, 255])), { x: 0, y: 0, width: 10, height: 30 })?.blank, true, 'only the region asked about');
});

test('terminal apps: what they print is the screen; crashes, silence and missing text fail', { timeout: 60_000 }, async () => {
  const ok = await runAppCheck({ start: 'node -e "console.log(\'Villagers: 12  Food: 340\')"', expect: 'Villagers' }, where('cli-ok'));
  assert.deepEqual(ok.problems, []);
  assert.match(readFileSync(/** @type {string} */ (ok.screenshot), 'utf8'), /Food: 340/, 'the screen text is kept');
  const crash = await runAppCheck({ start: 'node -e "throw new TypeError(\'boom\')"' }, where('cli-crash'));
  assert.match(crash.problems.join('\n'), /exited with 1[\s\S]*crashed: TypeError: boom/);
  const silent = await runAppCheck({ start: 'node -e ""' }, where('cli-silent'));
  assert.match(silent.problems.join('\n'), /printed nothing/);
  const missing = await runAppCheck({ start: 'node -e "console.log(\'hi\')"', expect: 'Villagers' }, where('cli-missing'));
  assert.match(missing.problems.join('\n'), /never shows "Villagers"/);
  const tui = await runAppCheck({ start: 'node -e "console.log(\'dashboard\'); setInterval(() => {}, 1000)"', waitMs: 4000 }, where('cli-tui'));
  assert.deepEqual(tui.problems, [], 'a program that keeps running is judged on what it showed, then stopped');
  assert.match((await runAppCheck({}, where('nothing'))).problems.join(), /nothing to run/);
});

test('a command that has not shown what it must is waited for past waitMs, up to settleMs', { timeout: 60_000 }, async () => {
  // mechlore: checks that load a level in a running editor were killed at the default 3 s
  const slow = (/** @type {number} */ ms) => `node -e "console.log('loading'); setTimeout(() => console.log('KIT: OK'), ${ms})"`;
  const r = await runAppCheck({ start: slow(2000), expect: 'KIT: OK', waitMs: 200 }, where('cli-slow'));
  assert.deepEqual(r.problems, []);
  const cut = await runAppCheck({ start: slow(20_000), expect: 'KIT: OK', waitMs: 200, settleMs: 500 }, where('cli-too-slow'));
  assert.match(cut.problems.join('\n'), /never shows "KIT: OK"/, 'the wait ends');
});

test('a failed terminal step keeps what it printed: the last lines in the message, the whole screen apart from the next run', { timeout: 60_000 }, async () => {
  // mechlore: mech-editor printed nothing twice and turn-editor failed once; neither left anything that said why
  const at = where('cli-kept');
  const failed = await runAppCheck({ start: 'node -e "console.log(\'loading rig\'); console.log(\'KIT: FAIL part SM_head missing\'); process.exit(1)"', expect: 'KIT: OK' }, at);
  const said = failed.problems.join('\n');
  assert.match(said, /last output:[\s\S]*KIT: FAIL part SM_head missing/, 'the reason is in the message the agent and the log see');
  const kept = /full output: (\S+)/.exec(said)?.[1] ?? '';
  assert.match(readFileSync(kept, 'utf8'), /loading rig[\s\S]*SM_head missing/);
  await runAppCheck({ start: 'node -e "console.log(\'KIT: OK\')"', expect: 'KIT: OK' }, at);
  assert.match(readFileSync(kept, 'utf8'), /SM_head missing/, 'a later run that passes does not overwrite it');
});

const browser = findBrowser();

test('a page that takes seconds to draw (a dev server compiling, data loading) is waited for, not failed', { skip: !findBrowser() && 'no browser installed', timeout: 180_000 }, async () => {
  // a user's work project: its pages took ~12s to finish loading, and the check, looking once after a
  // fixed 3s, failed every time
  page('slow.html', `<div id="app"></div><script>setTimeout(()=>{document.getElementById('app').innerHTML='<canvas width="200" height="100"></canvas>';const g=document.querySelector('canvas').getContext('2d');['#fff','#0a0','#00c','#fc0'].forEach((c,i)=>{g.fillStyle=c;g.fillRect(i*50,0,50,100)})},8000)</script>`);
  const r = await runAppCheck({ url: 'slow.html', expect: 'canvas', watchMs: 0 }, where('slow'));
  assert.deepEqual(r.problems, []);
  page('never.html', '<div id="app">loading…</div>');
  assert.match((await runAppCheck({ url: 'never.html', expect: 'canvas', watchMs: 0, waitMs: 300, settleMs: 3000 }, where('never'))).problems.join(), /nothing matches "canvas"/, 'one that never draws still fails, once the wait is up');
});

test('a drawn app is watched: frames spread over a stretch of time, so judges see behaviour, not a still', { skip: !findBrowser() && 'no browser installed', timeout: 180_000 }, async () => {
  // v-sim-v2: villagers looked static and nothing like the brief's town going about its work; one or two
  // stills cannot show that, so no judge or gap reviewer ever said so
  // Walk the square across successive rows. Even delayed captures cannot revisit
  // a position within the test timeout (150 columns x 50 rows at 10 ticks/s).
  page('moving.html', `<canvas width="200" height="100"></canvas><script>
    const g = document.querySelector('canvas').getContext('2d');
    let tick = 0;
    setInterval(() => {
      ['#fff', '#0a0', '#00c', '#fc0'].forEach((c, i) => {
        g.fillStyle = c;
        g.fillRect(i * 50, 0, 50, 100);
      });
      g.fillStyle = '#c00';
      g.fillRect(tick % 150, Math.floor(tick / 150), 50, 50);
      tick++;
    }, 100);
  </script>`);
  const r = await runAppCheck({ url: 'moving.html', expect: 'canvas', waitMs: 300, watchMs: 3000, frames: 3 }, where('moving'));
  assert.deepEqual(r.problems, []);
  const shot = /** @type {string} */ (r.screenshot);
  const seq = [1, 2, 3].map((s) => shot.replace(/\.png$/, `-t${s}s.png`));
  assert.ok(seq.every((f) => existsSync(f)), `frames at 1s, 2s and 3s are kept next to the first: ${seq.join(', ')}`);
  assert.notDeepEqual(readFileSync(seq[2]), readFileSync(shot), 'and show later moments');
  assert.deepEqual(r.frames, seq, 'the result lists them, in order');
  // v-sim-v2: at 1x villagers teleported and the clock raced, and frames a second apart could not show it
  const burst = [1, 2, 3, 4].map((n) => shot.replace(/\.png$/, `-b${n}.png`));
  assert.deepEqual(r.burst, burst, 'then a burst of consecutive frames, a tenth of a second apart');
  assert.ok(burst.every((f) => existsSync(f)));
  assert.notDeepEqual(readFileSync(burst[0]), readFileSync(burst[3]), 'close enough together to see how things move');
  const captures = [shot, ...seq, ...burst];
  assert.equal(new Set(captures.map((file) => readFileSync(file, 'base64'))).size, captures.length,
    'each capture shows a distinct moment of the moving fixture');
});

test('web apps: a page that draws passes with a screenshot; blank, broken assets, errors and missing elements fail', { timeout: 180_000 }, async () => {
  if (!browser) {
    const r = await runAppCheck({ url: 'good.html' }, where('none'));
    assert.match(r.problems.join(), /no Chrome, Chromium or Edge found/, 'without a browser the check fails loudly, never passes silently');
    return;
  }
  // these check opening and judging, not watching (its own test above): watchMs 0
  const good = await runAppCheck({ url: 'good.html', expect: 'canvas', waitMs: 300, watchMs: 0 }, where('good'));
  assert.deepEqual(good.problems, []);
  assert.ok(good.screenshot && existsSync(good.screenshot) && statSync(good.screenshot).size > 1000, 'a real screenshot is kept');
  assert.deepEqual((await runAppCheck({ url: 'webgl.html', expect: 'canvas', waitMs: 500, watchMs: 0 }, where('webgl'))).problems, [], 'WebGL draws headless too (a game renderer)');
  // pages meant to fail: a short settleMs, or each waits the default minute for a drawing that never comes
  assert.match((await runAppCheck({ url: 'blank.html', expect: 'canvas', waitMs: 300, settleMs: 1000 }, where('blank'))).problems.join('\n'), /"canvas" is blank/);
  assert.match((await runAppCheck({ url: 'broken-asset.html', expect: 'canvas', waitMs: 300 }, where('asset'))).problems.join('\n'), /villager\.png/, 'an asset that fails to load is named');
  assert.match((await runAppCheck({ url: 'throws.html', expect: 'canvas', waitMs: 300, settleMs: 1000 }, where('throws'))).problems.join('\n'), /uncaught: ReferenceError: undefinedRenderer/);
  assert.match((await runAppCheck({ url: 'no-canvas.html', expect: 'canvas', waitMs: 300, settleMs: 1000 }, where('missing'))).problems.join('\n'), /nothing matches "canvas"/);
  assert.deepEqual((await runAppCheck({ url: 'broken-asset.html', expect: 'canvas', waitMs: 300, watchMs: 0, allow: ['villager.png'] }, where('allowed'))).problems, [], 'allow ignores a known problem');
});

test('web apps: the app is started first; a 404 from it fails, and a server that dies says so', { timeout: 180_000 }, async () => {
  if (!browser) return;
  writeFileSync(
    join(dir, 'server.mjs'),
    `import { createServer } from 'node:http'; import { readFileSync } from 'node:fs';
createServer((q, s) => { try { s.end(readFileSync('.' + (q.url === '/' ? '/good.html' : q.url))); } catch { s.statusCode = 404; s.end('no'); } }).listen(5291);`,
  );
  page('good-with-missing.html', `${draw2d}<script src="/main.js"></script>`);
  assert.deepEqual((await runAppCheck({ start: 'node server.mjs', url: 'http://127.0.0.1:5291/', expect: 'canvas', waitMs: 300, watchMs: 0 }, where('served'))).problems, []);
  assert.match((await runAppCheck({ start: 'node server.mjs', url: 'http://127.0.0.1:5291/good-with-missing.html', expect: 'canvas', waitMs: 300 }, where('served-404'))).problems.join('\n'), /404 http:\/\/127\.0\.0\.1:5291\/main\.js/);
  assert.match((await runAppCheck({ start: 'node -e "process.exit(3)"', url: 'http://127.0.0.1:5292/', waitMs: 0 }, where('dies'))).problems.join('\n'), /exited \(3\) before/);
  assert.match((await runAppCheck({ start: 'node -e "setTimeout(() => {}, 1e6)"', url: 'http://127.0.0.1:5293/', waitMs: 0, readyMs: 1500 }, where('never'))).problems.join('\n'), /never answered/);
});

test('two checks on the same port at once each test their own server: the turn covers the server too', { timeout: 180_000 }, async () => {
  if (!browser) return;
  // v-sim-v2: parallel worktrees ran the same app steps on the same port (5199); a check could reach the
  // other worktree's server, and two Vite servers raced on one deps cache (504s)
  writeFileSync(
    join(dir, 'own.mjs'),
    `import { createServer } from 'node:http'; import { readFileSync } from 'node:fs';
const me = process.argv[2];
const srv = createServer((q, s) => { if (q.url !== '/' + me) { s.statusCode = 404; return s.end('not mine'); } s.setHeader('content-type', 'text/html'); s.end(readFileSync('./good.html')); });
srv.on('error', () => process.exit(4)); srv.listen(5295);`,
  );
  const check = (/** @type {string} */ me) => runAppCheck({ start: `node own.mjs ${me}`, url: `http://127.0.0.1:5295/${me}`, expect: 'canvas', waitMs: 300, watchMs: 0 }, where(`own-${me}`));
  const [a, b] = await Promise.all([check('a'), check('b')]);
  assert.deepEqual(a.problems, []);
  assert.deepEqual(b.problems, []);
});

test('web apps: a page that redirects to an error or not-found page fails, unless the step opts out', { timeout: 180_000 }, async () => {
  if (!browser) return;
  // a real run: every details page redirected to /errors/not-found (the local seed data was incomplete),
  // and the check passed, because the error page has a body too
  writeFileSync(
    join(dir, 'redirect.mjs'),
    `import { createServer } from 'node:http'; import { readFileSync } from 'node:fs';
createServer((q, s) => {
  const to = { '/items/1': '/errors/not-found', '/old': '/' }[q.url];
  if (to) { s.statusCode = 302; s.setHeader('location', to); return s.end(); }
  s.setHeader('content-type', 'text/html'); s.end(readFileSync('./good.html'));
}).listen(5294);`,
  );
  const check = { start: 'node redirect.mjs', expect: 'canvas', waitMs: 300, watchMs: 0 };
  const notFound = await runAppCheck({ ...check, url: 'http://127.0.0.1:5294/items/1' }, where('redirect-404'));
  assert.match(notFound.problems.join('\n'), /redirected from http:\/\/127\.0\.0\.1:5294\/items\/1 to http:\/\/127\.0\.0\.1:5294\/errors\/not-found/);
  assert.deepEqual((await runAppCheck({ ...check, url: 'http://127.0.0.1:5294/old' }, where('redirect-ok'))).problems, [], 'a redirect to a page that is not an error is fine');
  assert.deepEqual((await runAppCheck({ ...check, url: 'http://127.0.0.1:5294/items/1', allowErrorRedirect: true }, where('redirect-allowed'))).problems, [], 'allowErrorRedirect: the step means to open that page');
});

/** A real window: a WinForms form, drawn or left blank (Windows only; other platforms capture the screen). */
const form = (/** @type {string} */ title, /** @type {boolean} */ drawn) =>
  `powershell -NoProfile -Command "Add-Type -AssemblyName System.Windows.Forms; $f = New-Object Windows.Forms.Form; $f.Text = '${title}'; $f.BackColor = 'Navy'; ${drawn ? "foreach ($i in 0..11) { $p = New-Object Windows.Forms.Panel; $p.BackColor = [Drawing.Color]::FromArgb(($i * 20), (255 - $i * 20), 90); $p.SetBounds(($i * 25), ($i * 10), 40, 60); $f.Controls.Add($p) };" : ''} [void]$f.ShowDialog()"`;

test('desktop apps: the window is found and captured; blank windows, no window and crashes fail', { timeout: 180_000, skip: process.platform !== 'win32' && 'window capture by title is tested on Windows' }, async () => {
  const drawn = await runAppCheck({ start: form('wololo drawn', true), window: 'wololo drawn', waitMs: 1500 }, where('win-drawn'));
  assert.deepEqual(drawn.problems, []);
  assert.ok(drawn.screenshot && statSync(drawn.screenshot).size > 500);
  const blank = await runAppCheck({ start: form('wololo blank', false), window: 'wololo blank', waitMs: 1500 }, where('win-blank'));
  assert.match(blank.problems.join('\n'), /window is blank/);
  const crash = await runAppCheck({ start: 'node -e "console.error(\'Error: no GPU adapter\'); process.exit(2)"', window: '*', waitMs: 500 }, where('win-crash'));
  assert.match(crash.problems.join('\n'), /exited \(2\) without showing a window[\s\S]*no GPU adapter/);
  const none = await runAppCheck({ start: 'node -e "setTimeout(() => {}, 1e6)"', window: 'never-opens', waitMs: 500, readyMs: 1500 }, where('win-none'));
  assert.match(none.problems.join('\n'), /no window titled "never-opens"/);
});
