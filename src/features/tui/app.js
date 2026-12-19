import { spawn } from '../../core/proc.js';
import { launch as launchDetached } from '../watch/actions.js';
import { box, fit, pad, painter, width } from '../watch/widgets.js';
import { editForm, form as makeForm, paster, pasted } from './input.js';
import { wrap } from './layout.js';

/**
 * The TUI shell: tabs, a status line, a key footer, and overlays (forms, confirmations, help).
 * Screens own their content; this file owns the terminal.
 *
 * @typedef {{ key: string, label: string }} Key
 *
 * @typedef {object} App   what a screen can ask of the shell
 * @property {import('../../core/types.js').Ctx} ctx
 * @property {(title: string, fields: import('./input.js').FieldSpec[], onSubmit: (values: Record<string, string>) => Promise<string | void> | string | void) => void} ask
 * @property {(text: string, onYes: () => Promise<string | void> | string | void) => void} confirm
 * @property {(args: string[]) => Promise<import('../../core/types.js').Result>} exec  run a wololo command in a child process
 * @property {(args: string[]) => void} launch   start a wololo command in the background
 * @property {(message: string) => void} say
 * @property {(id: string) => void} go
 *
 * @typedef {object} Screen
 * @property {string} [shortcut]
 * @property {string} id
 * @property {string} title
 * @property {(ctx: import('../../core/types.js').Ctx, ui: Record<string, any>) => any} load   read what to show; called every frame, keep it cheap
 * @property {(data: any, ui: Record<string, any>) => Key[]} keys
 * @property {(data: any, ui: Record<string, any>, w: number, h: number, c: import('../watch/widgets.js').Paint) => string[]} render
 * @property {(key: string, data: any, ui: Record<string, any>, app: App) => Promise<string | void> | string | void} handle
 *
 * @typedef {object} Io
 * @property {NodeJS.ReadableStream & { isTTY?: boolean, setRawMode?: (on: boolean) => void }} stdin
 * @property {{ write: (s: string) => any, columns?: number, rows?: number, _refreshSize?: () => void, on?: Function, off?: Function }} stdout
 */

// help first: when a screen has many keys the footer is cut at the right, and ? lists them all
const GLOBAL = [
  { key: '?', label: 'all keys' },
  { key: 'tab', label: 'next tab' },
  { key: 'q', label: 'quit' },
];

/**
 * Run a wololo command in a child, so its output never lands on the TUI's screen.
 * @param {string} root @param {string} entry @param {string[]} args
 * @returns {Promise<import('../../core/types.js').Result>}
 */
export function execWololo(root, entry, args) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [entry, ...args, '--json'], { cwd: root, windowsHide: true, env: { ...process.env, WOLOLO_DETACHED: '1' } });
    let out = '';
    let err = '';
    child.stdout.on('data', (b) => (out += b));
    child.stderr.on('data', (b) => (err += b));
    child.on('error', (e) => done({ ok: false, summary: e.message }));
    child.on('close', (code) => {
      try {
        const r = JSON.parse(out);
        done({ ok: r.ok, summary: r.summary, details: [...(r.details ?? []), ...(err.trim() ? ['', 'stderr:', ...err.trim().split('\n')] : [])], data: r.data });
      } catch {
        const text = `${out}${err}`.trim();
        done({ ok: code === 0, summary: text.split('\n')[0] || `exited ${code}`, details: text.split('\n').slice(1) });
      }
    });
  });
}

/**
 * @param {import('../../core/types.js').Ctx} ctx
 * @param {{ screens: Screen[], tab?: string, io?: Io, interval?: number, entry?: string, once?: boolean }} opts
 */
export async function runApp(ctx, opts) {
  const io = opts.io ?? { stdin: process.stdin, stdout: process.stdout };
  const out = io.stdout;
  const entry = opts.entry ?? process.argv[1];
  const screens = opts.screens;
  let digit = 0;
  const shortcuts = screens.map(s => s.shortcut ?? String(++digit % 10));
  let active = Math.max(0, screens.findIndex((s) => s.id === opts.tab));
  /** @type {Record<string, Record<string, any>>} */
  const uis = Object.fromEntries(screens.map((s) => [s.id, {}]));
  /** @type {{ form: import('./input.js').Form, onSubmit: (v: Record<string, string>) => any } | null} */
  let asking = null;
  /** @type {{ text: string, onYes: () => any } | null} */
  let confirming = null;
  let help = false;
  let message = '';
  let busy = '';
  const c = painter(!opts.once);

  /**
   * Wait for quick work so keys apply in order; past 150ms let it finish in the background,
   * so a long command (gate takes minutes) never freezes navigation.
   * @param {Promise<void>} p
   */
  const settle = (p) => Promise.race([p, new Promise((r) => setTimeout(r, 150))]);

  /** @param {() => Promise<any> | any} run @param {string} what */
  const track = async (run, what) => {
    let p;
    try {
      p = run();
    } catch (e) {
      message = `error: ${/** @type {Error} */ (e).message}`;
      return;
    }
    // handled at once (navigation): no busy line, so no flicker and no extra frames
    if (!(p instanceof Promise)) {
      if (typeof p === 'string' && p) message = p;
      return;
    }
    busy = what;
    draw();
    try {
      const m = await p;
      if (typeof m === 'string' && m) message = m;
    } catch (e) {
      message = `error: ${/** @type {Error} */ (e).message}`;
    } finally {
      busy = '';
      draw();
    }
  };

  /** @type {App} */
  const app = {
    ctx,
    ask: (title, fields, onSubmit) => {
      asking = { form: makeForm(title, fields), onSubmit };
    },
    confirm: (text, onYes) => {
      confirming = { text, onYes };
    },
    exec: (args) => {
      busy = `running wololo ${args.join(' ')}`;
      draw();
      return execWololo(ctx.root, entry, args);
    },
    launch: (args) => launchDetached(ctx.root, args, entry),
    say: (m) => {
      message = m;
    },
    go: (id) => {
      const i = screens.findIndex((s) => s.id === id);
      if (i >= 0) active = i;
    },
  };

  /** @param {string[]} body @param {string[]} panel @param {number} w */
  const overlay = (body, panel, w) => {
    const top = Math.max(0, Math.floor((body.length - panel.length) / 3));
    const left = Math.max(0, Math.floor((w - width(panel[0] ?? '')) / 2));
    return body.map((l, i) => (i >= top && i < top + panel.length ? fit(' '.repeat(left) + panel[i - top], w) : l));
  };

  /** the last frame written: unchanged frames are skipped */
  let last = '';
  /**
   * Ask the terminal its size (one ioctl); a change emits 'resize'. ponytail: Node's own _refreshSize,
   * the only call that asks (getWindowSize returns the cached size); drop it when Node exposes one.
   */
  const refreshSize = () => /** @type {{ _refreshSize?: () => void }} */ (out)._refreshSize?.();
  const draw = () => {
    // the terminal's size now, not as of the last resize signal: under a stream of keys a frame was
    // drawn for the old size before the signal was handled (see sizeWatch below)
    refreshSize();
    // Some terminals and multiplexers do not report a size: never assume wider than is likely there
    const w = opts.once ? 120 : out.columns || Number(process.env.COLUMNS) || 80;
    const h = opts.once ? 30 : out.rows || Number(process.env.LINES) || 24;
    const screen = screens[active];
    const ui = uis[screen.id];
    let data;
    let lines;
    try {
      data = screen.load(ctx, ui);
      lines = screen.render(data, ui, w, h - 3, c);
    } catch (e) {
      if (opts.once) throw e;
      data = null;
      lines = [c('31', ` ${screen.title} failed to load: ${/** @type {Error} */ (e).message}`)];
    }
    // one row, whatever the width: a wrapped tab bar pushed every row down. Tabs left of the active
    // one give way first, so the active tab stays in view; then the rest is cut.
    const tab = (/** @type {Screen} */ s, /** @type {number} */ i) => c(i === active ? '7' : '2', ` ${shortcuts[i]} ${s.title} `);
    let from = 0;
    const bar = () => `${c('1', ' wololo ')} ${from ? c('2', '‹') : ''}${screens.slice(from).map((s, i) => tab(s, from + i)).join('')}`;
    while (from < active && width(bar()) > w) from++;
    const head = wrap(bar(), w)[0] ?? '';
    let body = lines.slice(0, h - 3);
    while (body.length < h - 3) body.push('');
    const pw = Math.min(w - 4, 90);
    if (asking) {
      const f = asking.form;
      // two lines per field; keep the active one in view when the form is taller than the screen
      const fit2 = Math.max(1, Math.floor((h - 10) / 2));
      const from = Math.max(0, Math.min(f.at - Math.floor(fit2 / 2), f.fields.length - fit2));
      const rows = f.fields.slice(from, from + fit2).flatMap((x, j) => {
        const i = from + j;
        const lineCount = x.value ? x.value.split('\n').length : 0;
        const label = `${i === f.at ? c('33', '›') : ' '} ${x.label}${x.required ? '*' : ''}${lineCount > 1 ? c('2', `  ${lineCount} lines, ${x.value.length} chars`) : ''}`;
        if (i !== f.at) return [label, `   ${x.value ? x.value.split('\n')[0] : c('2', x.hint ?? '')}`];
        // the field being edited wraps; a long one (a pasted goal) shows its end, where typing goes
        const room = Math.max(3, h - 12 - 2 * (Math.min(fit2, f.fields.length) - 1));
        const wrapped = x.value.split('\n').flatMap((l) => wrap(l, pw - 8));
        const shown = wrapped.slice(-room);
        shown[shown.length - 1] = `${shown.at(-1) ?? ''}${c('7', ' ')}`;
        return [label, ...(wrapped.length > room ? [c('2', `   … ${wrapped.length - room} more line(s) above`)] : []), ...shown.map((l) => `   ${l}`)];
      });
      const more = f.fields.length > fit2 ? [c('2', `field ${f.at + 1}/${f.fields.length}`)] : [];
      body = overlay(body, box(f.title, [...rows, ...more, '', f.error ? c('31', f.error) : c('2', 'tab/↑↓ move · enter next/submit · esc cancel')], pw, c), w);
    } else if (confirming) {
      body = overlay(body, box('Confirm', [confirming.text, '', `${c('7', ' y ')} yes   ${c('7', ' n ')} no`], pw, c), w);
    } else if (help) {
      const keys = [...(data ? screen.keys(data, ui) : []), ...GLOBAL.slice(1), { key: '1-9, 0', label: 'jump to tab' },
        ...screens.filter(s => s.shortcut).map(s => ({ key: s.shortcut ?? '', label: s.title }))];
      body = overlay(body, box(`Help · ${screen.title}`, [...keys.map((k) => `${pad(k.key, 10)} ${k.label}`), '', c('2', 'esc close')], Math.min(pw, 60), c), w);
    }
    const status = busy ? c('33', ` ⟳ ${busy}…`) : message ? ` ${message}` : '';
    const keys = asking || confirming ? [] : [GLOBAL[0], ...(data ? screen.keys(data, ui) : []), ...GLOBAL.slice(1)];
    const footer = keys.map((k) => `${c('7', ` ${k.key} `)} ${k.label}`).join(' ');
    // clear each line before writing it, never after: in xterm, erase-to-end while the cursor waits in
    // the last column (pending wrap) erases that column too, the boxes' right border. (Bombadil's
    // terminal does not do this, so the fuzzer cannot show it; xterm documents it.)
    const rows = [head, ...body.map((l) => fit(l, w)), fit(status, w), fit(footer, w)];
    if (opts.once) return rows.map(l => l.trimEnd()).join('\n');
    const frame = rows.map((l) => `\x1b[2K${l}`).join('\n');
    if (frame === last) return undefined; // most ticks change nothing: writing it anyway is what flickers
    last = frame;
    // Overwrite in place (home, clear each line's leftover, clear below) instead of clearing the
    // screen first; the synchronized-update brackets make the terminal show the frame all at once.
    // every row is in the frame (body padded to the height) and clears itself first: nothing to erase after it
    out.write(`\x1b[?2026h\x1b[H${frame}\x1b[?2026l`);
    return undefined;
  };

  /** @param {string} key */
  const onKey = async (key) => {
    if (key === 'ctrl-c') return true;
    // a paste only means something in a form; anywhere else its letters would run commands
    if (pasted(key) !== undefined && !asking) {
      message = 'paste into a form (n for a new goal, a for a step), not into the screen';
      return false;
    }
    if (asking) {
      const r = editForm(asking.form, key);
      const a = asking;
      if (r.cancel) asking = null;
      else if (r.submit) {
        asking = null;
        const values = r.submit;
        await settle(track(() => a.onSubmit(values), 'working'));
      } else asking = { ...a, form: r.form };
      return false;
    }
    if (confirming) {
      const conf = confirming;
      if (key === 'y') {
        confirming = null;
        await settle(track(() => conf.onYes(), 'working'));
      } else if (key === 'n' || key === 'esc') confirming = null;
      return false;
    }
    if (help) {
      help = false;
      return false;
    }
    if (key === 'q') return true;
    if (key === '?') help = true;
    else if (key === 'tab') active = (active + 1) % screens.length;
    else if (key === 'backtab') active = (active + screens.length - 1) % screens.length;
    else if (shortcuts.includes(key)) active = shortcuts.indexOf(key);
    else {
      const screen = screens[active];
      const ui = uis[screen.id];
      let data;
      try {
        data = screen.load(ctx, ui);
      } catch {
        return false;
      }
      if (busy && !['up', 'down', 'pgup', 'pgdn', 'home', 'end', 'left', 'right'].includes(key)) {
        message = `still ${busy}; wait for it to finish`;
        return false;
      }
      message = '';
      await settle(track(() => screen.handle(key, data, ui, app), 'working'));
    }
    return false;
  };

  if (opts.once) return draw();
  // 2004h: bracketed paste, so a paste arrives as one piece of text, not as keystrokes
  out.write('\x1b[?1049h\x1b[?25l\x1b[?2004h');
  draw();
  const timer = setInterval(draw, Math.max(0.2, opts.interval ?? 1) * 1000);
  // columns/rows only change when the resize signal arrives, and the fuzzer saw signals that never
  // did: with nobody typing, nothing redraws. Ask the terminal every 50ms too.
  const sizeWatch = setInterval(refreshSize, 50);
  // a resize reflows everything: clear once, then redraw. Then repaint once more when the terminal has
  // settled: some apply their own resize after our redraw arrived and reflow it into a broken layout,
  // and an unchanged frame is never written again on its own.
  /** @type {NodeJS.Timeout | undefined} */
  let settled;
  const repaint = () => {
    last = '';
    out.write('\x1b[2J');
    draw();
  };
  const resized = () => {
    repaint();
    clearTimeout(settled);
    settled = setTimeout(repaint, 120);
  };
  out.on?.('resize', resized);
  await new Promise((done) => {
    const stdin = io.stdin;
    const quit = () => {
      clearInterval(timer);
      clearInterval(sizeWatch);
      clearTimeout(settled);
      out.off?.('resize', resized);
      stdin.setRawMode?.(false);
      stdin.pause();
      stdin.removeAllListeners('data');
      out.write('\x1b[?2004l\x1b[?25h\x1b[?1049l');
      done(undefined);
    };
    stdin.setRawMode?.(true);
    stdin.resume();
    // Keys apply one at a time, in order, even when a handler awaits a child process.
    // A burst (a held arrow, a paste) draws once, after its last key.
    let queue = Promise.resolve(false);
    let pending = 0;
    const keysOf = paster();
    stdin.on('data', (b) => {
      for (const key of keysOf(b.toString())) {
        pending++;
        queue = queue.then(async (stop) => {
          pending--;
          if (stop) return true;
          const end = await onKey(key);
          if (end) quit();
          else if (!pending) draw();
          return end;
        });
      }
    });
  });
  return undefined;
}
