/**
 * What a probe gets to drive a page: real key and mouse input through the browser, plus the few
 * generic finds a probe needs on an app it has never seen (the text box people type in, list items).
 * One per probe run, on the page the app check opened.
 */

const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
const KEYS = /** @type {Record<string, number>} */ ({ Enter: 13, Escape: 27, Tab: 9, ' ': 32, Backspace: 8 });

/**
 * @param {{ send: (method: string, params?: object) => Promise<any>, on: (f: (method: string, params: any) => void) => void }} cdp
 * @param {string} url  the page under test
 */
export function probePage(cdp, url) {
  /** @param {string} js */
  const ev = async (js) => {
    const r = await cdp.send('Runtime.evaluate', { expression: js, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result?.value;
  };
  /** @param {string} sel */
  const at = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  let held = 0;
  cdp.on((method, p) => {
    // only the page that is holding answers: earlier probes' pages share this connection
    if (method === 'Fetch.requestPaused' && held) setTimeout(() => cdp.send('Fetch.continueRequest', { requestId: p.requestId }).catch(() => {}), held);
  });
  const t = {
    url,
    sleep,
    ev,
    /** Open the page fresh: storage cleared, then loaded again. */
    async open() {
      await cdp.send('Page.navigate', { url });
      await sleep(500);
      await ev('try { localStorage.clear(); sessionStorage.clear(); } catch {}');
      await cdp.send('Page.reload', { ignoreCache: true });
      await sleep(800);
    },
    /** Reload; holdScriptsMs holds every script response that long (a slow connection). */
    async reload(/** @type {{ holdScriptsMs?: number }} */ o = {}) {
      held = o.holdScriptsMs ?? 0;
      if (held) await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*.js', requestStage: 'Response' }, { urlPattern: '*.mjs', requestStage: 'Response' }] });
      await cdp.send('Page.reload', { ignoreCache: true });
      await sleep(held ? 300 : 800);
    },
    async stopHolding() {
      held = 0;
      await cdp.send('Fetch.disable').catch(() => {});
    },
    async viewport(/** @type {number} */ width, /** @type {number} */ height) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
    },
    /** The browser's text size, as a person sets it (1 = normal, 2 = doubled). */
    async textScale(/** @type {number} */ f) {
      await ev(`document.documentElement.style.fontSize = '${f * 100}%'`);
      await sleep(200);
    },
    /** How far the page scrolls sideways (0 = it fits). */
    overflowX: () => ev('document.documentElement.scrollWidth - document.documentElement.clientWidth'),
    /**
     * The text box people type into: the first visible text input or textarea. Returns a selector for it,
     * or null when the page has none (probes about typing then skip).
     */
    input: () => ev(`(() => { const e = [...document.querySelectorAll('input:not([type]), input[type=text], input[type=search], textarea')].find((x) => x.offsetParent !== null && !x.disabled && !x.readOnly); if (!e) return null; e.setAttribute('data-wololo-probe', 'input'); return '[data-wololo-probe=input]'; })()`),
    /** Visible items people see in lists (li or role=listitem). */
    items: () => ev(`[...document.querySelectorAll('li, [role=listitem]')].filter((e) => e.offsetParent !== null).map((e) => e.textContent.trim())`),
    focus: (/** @type {string} */ sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.focus()`),
    /** Type into the focused element, as one paste-like insertion. */
    type: (/** @type {string} */ text) => cdp.send('Input.insertText', { text }),
    /** Press a key; repeat adds that many auto-repeat presses before it is let go (a held key). */
    async press(/** @type {string} */ key, /** @type {{ repeat?: number }} */ o = {}) {
      const base = { key, code: key === ' ' ? 'Space' : key, windowsVirtualKeyCode: KEYS[key] ?? 0, ...(key === 'Enter' ? { text: '\r' } : {}) };
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base });
      for (let i = 0; i < (o.repeat ?? 0); i++) {
        await sleep(35);
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, autoRepeat: true });
      }
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
      await sleep(120);
    },
    async click(/** @type {string} */ sel, /** @type {{ button?: 'left' | 'right', count?: number }} */ o = {}) {
      const p = await at(sel);
      if (!p) throw new Error(`nothing matches ${sel}`);
      for (let n = 1; n <= (o.count ?? 1); n++) {
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...p, button: o.button ?? 'left', clickCount: n });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...p, button: o.button ?? 'left', clickCount: n });
      }
      await sleep(120);
    },
  };
  return t;
}
