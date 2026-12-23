import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { connect, findBrowser, launch } from '../verify/app/web.js';
import { probePage } from './page.js';
import { runProbe } from './run.js';

const TYPES = /** @type {Record<string, string>} */ ({ '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css' });

/**
 * A probe is only trusted while it tells its two fixture pages apart: it must fail bad.html (the bug)
 * and pass good.html (the fix). Run when a probe is adopted and by `wololo probes check`; a probe that
 * no longer does (a browser changed, the script rotted) is stale and retired.
 * @param {string} dir  the probe's folder: probe.mjs, bad.html, good.html (and any files they load)
 * @returns {Promise<{ ok: boolean, why: string }>}
 */
export async function selfTest(dir) {
  const server = createServer(async (req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname)).replace(/^[\\/]+/, '');
    try {
      const body = await readFile(join(dir, path));
      res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(null)));
  const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
  const bin = findBrowser();
  if (!bin) {
    server.close();
    return { ok: false, why: 'no Chrome, Chromium or Edge to run it in' };
  }
  const browser = await launch(bin);
  try {
    const cdp = await connect(browser.ws);
    await Promise.all(['Runtime.enable', 'Page.enable'].map((m) => cdp.send(m)));
    /** @param {string} page */
    const on = async (page) => {
      const t = probePage(cdp, `http://127.0.0.1:${port}/${page}`);
      try {
        return await runProbe(join(dir, 'probe.mjs'), t);
      } finally {
        await t.stopHolding();
        await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
      }
    };
    const bad = await on('bad.html');
    const good = await on('good.html');
    cdp.close();
    if (bad.skipped || good.skipped) return { ok: false, why: `it skipped its own fixtures (${bad.skipped ?? good.skipped})` };
    if (bad.ok) return { ok: false, why: 'it passes the page that has the bug' };
    if (!good.ok) return { ok: false, why: `it fails the page without the bug: ${good.detail ?? ''}` };
    return { ok: true, why: 'fails the bug, passes the fix' };
  } catch (e) {
    return { ok: false, why: `it could not run: ${/** @type {Error} */ (e).message.split('\n')[0]}` };
  } finally {
    await browser.stop();
    server.close();
  }
}
