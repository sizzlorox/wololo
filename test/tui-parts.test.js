import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/core/config.js';
import { openTui } from '../src/features/tui/command.js';
import { decode, editForm, form } from '../src/features/tui/input.js';
import { listDetail, windowOf, wrap } from '../src/features/tui/layout.js';
import { items } from '../src/features/tui/screens/health.js';
import { argvFor } from '../src/features/tui/screens/commands.js';
import { flatten, parseValue } from '../src/features/tui/screens/config.js';
import { saveSettings, setAt } from '../src/features/tui/settings.js';
import { spark } from '../src/features/tui/screens/usage.js';
import { fit as fitTo, painter, width } from '../src/features/watch/widgets.js';

test('Commands usage shows standalone init flags and a value for --ci', async () => {
  const root = process.cwd();
  const view = await openTui(/** @type {any} */ ({ root, config: loadConfig(root) }), { tab: 'commands', once: true });
  assert.ok(view);
  assert.match(view, /wololo init\b/);
  assert.match(view, /--force\b/);
  assert.match(view, /--yes\b/);
  assert.match(view, /--ci <string>/);
  assert.doesNotMatch(view, /--(?:force|yes|ci) <boolean>/);
});

test('Config shows automatic CPUs alongside workers and validates edits', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wololo-config-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'wololo.config.json'), '{}');
  const view = async () => {
    const snapshot = await openTui(/** @type {any} */ ({ root, config: loadConfig(root) }), { tab: 'config', once: true });
    assert.ok(snapshot);
    return snapshot;
  };
  const initial = await view();
  assert.match(initial, /autopilot\.workers = 1/);
  assert.doesNotMatch(initial, /autopilot\.cpus = 0/);
  assert.match(initial, /autopilot\.cpus = auto/);
  assert.match(saveSettings(root, { 'autopilot.cpus': 0 }), /not saved: .*cpus/);
  assert.equal(loadConfig(root).autopilot.cpus, undefined);
  saveSettings(root, { 'autopilot.cpus': 1 });
  assert.match(await view(), /autopilot\.cpus = 1/);
  saveSettings(root, { 'autopilot.cpus': undefined });
  assert.match(await view(), /autopilot\.cpus = auto/);
});

test('decode splits a chunk into keys: arrows, enter, esc, typed text; unknown escapes are dropped', () => {
  assert.deepEqual(decode('\x1b[A\x1b[Bab\r'), ['up', 'down', 'a', 'b', 'enter']);
  assert.deepEqual(decode('\x1b'), ['esc']);
  assert.deepEqual(decode('\x1b[Z\t\x7f\x03'), ['backtab', 'tab', 'backspace', 'ctrl-c']);
  assert.deepEqual(decode('\x1b[99;5uX'), ['X'], 'unknown CSI sequences vanish instead of typing garbage');
  assert.deepEqual(decode('\x1b[5~\x1b[6~'), ['pgup', 'pgdn']);
});

test('forms: type, move between fields, required fields block submit, esc cancels', () => {
  let f = form('t', [{ name: 'a', label: 'A', required: true }, { name: 'b', label: 'B', value: 'x' }]);
  let r = editForm(f, 'enter');
  r = editForm(r.form, 'enter');
  assert.equal(r.submit, undefined);
  assert.equal(r.form.error, 'A is required');
  assert.equal(r.form.at, 0, 'jumps back to the missing field');
  for (const k of ['h', 'i', 'x', 'backspace']) r = editForm(r.form, k);
  r = editForm(r.form, 'tab');
  r = editForm(r.form, 'y');
  r = editForm(r.form, 'enter');
  assert.deepEqual(r.submit, { a: 'hi', b: 'xy' });
  assert.equal(editForm(f, 'esc').cancel, true);
});

test('layout: wrap keeps words and indentation, the list window follows the cursor, panes fit the width', () => {
  assert.deepEqual(wrap('  one two three four', 12), ['  one two', '  three four']);
  assert.deepEqual(windowOf(100, 50, 10), { from: 45, to: 55 });
  assert.deepEqual(windowOf(5, 4, 10), { from: 0, to: 5 });
  const c = painter(true);
  for (const w of [60, 100, 160]) {
    const lines = listDetail({ title: 'T', rows: Array.from({ length: 50 }, (_, i) => `row ${i} ${'x'.repeat(200)}`), at: 30, detailTitle: 'D', detail: ['y'.repeat(500)] }, w, 20, c);
    assert.ok(lines.length <= 20, `${lines.length} ≤ 20 at ${w}`);
    for (const l of lines) assert.ok(width(l) <= w, `fits ${w}`);
    assert.ok(lines.some((l) => l.includes('row 30')), 'the selected row is visible');
  }
});

test('health: a result splits into selectable parts with their indented output', () => {
  const parts = items(['PASS adapters', 'FAIL verify', '    FAIL test\n    expected 1 got 2', '✗ not a git repo']);
  assert.deepEqual(parts.map((p) => p.head), ['PASS adapters', 'FAIL verify', '✗ not a git repo']);
  assert.deepEqual(parts[1].lines, ['FAIL test', 'expected 1 got 2']);
});

test('commands: form values become argv', () => {
  const cmd = /** @type {any} */ ({ name: 'queue resolve', args: [{ name: 'ids', variadic: true }], options: { drop: { type: 'boolean' }, kind: { type: 'string' }, tagList: { type: 'string[]' } } });
  assert.deepEqual(argvFor(cmd, { 'arg:ids': 'a b', drop: 'y', kind: '', tagList: 'x,y' }), ['queue', 'resolve', 'a', 'b', '--drop', '--tag-list', 'x,y']);
  assert.deepEqual(argvFor(cmd, { drop: 'n' }), ['queue', 'resolve'], 'no is no flag; blanks are left out');
});

test('config: flatten to dotted leaves, set and unset paths, typed values', () => {
  assert.deepEqual(flatten({ a: { b: 1, c: [1] }, d: 'x', e: {} }), [['a.b', 1], ['a.c', [1]], ['d', 'x'], ['e', {}]]);
  assert.deepEqual(setAt({}, 'autopilot.maxIterations', 8), { autopilot: { maxIterations: 8 } });
  assert.deepEqual(setAt({ autopilot: { maxIterations: 8 }, x: 1 }, 'autopilot.maxIterations', undefined), { x: 1 }, 'emptied parents are pruned');
  assert.equal(parseValue('8'), 8);
  assert.equal(parseValue('true'), true);
  assert.deepEqual(parseValue('["a"]'), ['a']);
  assert.equal(parseValue('claude'), 'claude');
});

test('spark shows how prompt size grew over a run, squeezed to a width', () => {
  assert.equal(spark([1, 2, 4, 8], 10), '▁▂▄█');
  assert.equal(spark(Array.from({ length: 100 }, (_, i) => i), 10).length, 10);
  assert.equal(spark([], 10), '');
});

test('the dashboard shows parallel workers (thinking, tokens), the merge queue and what the agents told each other', async () => {
  const { render } = await import('../src/features/watch/render.js');
  const now = Date.parse('2026-11-25T10:00:00Z');
  const ago = (/** @type {number} */ m) => new Date(now - m * 60_000).toISOString();
  const worker = (/** @type {string} */ role, /** @type {string} */ live) => /** @type {any} */ ({ agent: { role, started: ago(3), timeoutMinutes: 45, base: 'x', calls: 7, usage: { input: 9000, output: 400, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 3 }, live, liveOf: 'thinking' } });
  const status = /** @type {any} */ ({ pid: 1, started: ago(30), state: 'running', group: 'g', activity: [], parallel: { workers: 3, main: 'main', running: [{ id: 'g-02', title: 'Weather', started: ago(3), dir: 'x' }, { id: 'g-03', title: 'Seasons', started: ago(2), dir: 'y' }], queue: [{ id: 'g-01', title: 'Day night', state: 'conflict in 1 file(s): merger agent' }] } });
  const tasks = /** @type {any[]} */ ([{ id: 'g-01', title: 'Day night', status: 'done', group: 'g', notes: [] }, { id: 'g-02', title: 'Weather', status: 'claimed', group: 'g', notes: [] }, { id: 'g-03', title: 'Seasons', status: 'claimed', group: 'g', notes: [] }]);
  const out = render({ status, tasks, alive: true, now, width: 150, height: 50, color: false, workers: [{ id: 'g-02', title: 'Weather', started: ago(3), dir: 'x', status: worker('builder', 'rain should slow walking') }, { id: 'g-03', title: 'Seasons', started: ago(2), dir: 'y', status: worker('verifier (edge cases)', 'what if winter') }], inbox: [{ at: ago(1), from: 'g-02', title: 'Weather', text: 'added Weather::Rain to src/weather/mod.rs' }] });
  assert.match(out, /Workers · 2\/3 → main/);
  assert.match(out, /▶ Weather[\s\S]*builder · 3m · 7 calls · in 9\.0k out 400/);
  assert.match(out, /thinks: rain should slow walking/);
  assert.match(out, /Merge queue[\s\S]*Day night +conflict in 1 file\(s\): merger agent/);
  assert.match(out, /Messages between agents[\s\S]*Weather: added Weather::Rain/);
  assert.equal((out.match(/▶ (Weather|Seasons)/g) ?? []).length >= 4, true, 'both running steps are marked in the plan and the workers panel');
});

test('the header says whether a run builds one step at a time or in parallel', async () => {
  const { render } = await import('../src/features/watch/render.js');
  const head = (/** @type {number} */ workers) => render(/** @type {any} */ ({ status: { pid: 1, started: new Date().toISOString(), state: 'running', activity: [], agentCli: 'omp', workers }, tasks: [], alive: true, now: Date.now(), width: 160, height: 20, color: false })).split('\n')[0];
  assert.match(head(1), /serial \(autopilot\.workers = 1\)/);
  assert.match(head(3), /parallel ×3/);
});

test('usage: a model server that never reports cached tokens shows "not reported", not 0%', async () => {
  const { usage } = await import('../src/features/tui/screens/usage.js');
  const { summarize } = await import('../src/features/autopilot/usage.js');
  const runs = [{ type: 'agent', role: 'builder', ts: new Date().toISOString(), promptChars: 900, turns: 2, input: 139203, output: 731, cacheRead: 0, cacheWrite: 0, cost: 0, contexts: [60000, 79203] }];
  const out = usage.render({ s: summarize(runs), runs, live: null }, { at: 0 }, 140, 40, painter(false)).join('\n');
  assert.match(out, /cache hits +not reported by the model server/);
  assert.doesNotMatch(out, /0% of prompt tokens/);
  assert.match(out, /cache hits +not reported\b/, 'the run detail too');
});

test('wrap never loops on a line indented wider than the pane (deep JSON in a tool result)', () => {
  const deep = `${' '.repeat(60)}"key": "value with several words in it"`;
  const out = wrap(deep, 40);
  assert.ok(out.length < 20, `${out.length} lines`);
  assert.ok(out.every((l) => l.length <= 40));
  assert.match(out.join(' '), /several words/, 'nothing is lost');
  assert.ok(wrap('x'.repeat(500), 6).length <= 100, 'a long word at a tiny width is cut, not looped on');
});

test('blocked steps say why: next to the step, in a "Needs you" panel with what to do, and in its details', async () => {
  const { render, details } = await import('../src/features/watch/render.js');
  const { blockReason } = await import('../src/features/board/store.js');
  const why = 'the builder kept waiting on `npx vitest run tests/m4.test.ts`, which takes longer than an agent may run';
  const blocked = /** @type {any} */ ({ id: 'g-02', title: 'Run the year-40 check', status: 'blocked', blockedOn: 'human', blockedWhy: why, group: 'g', notes: [] });
  const legacy = /** @type {any} */ ({ id: 'g-03', title: 'Old step', status: 'blocked', blockedOn: 'human', group: 'g', notes: ['2026-11-25T10:00:00.000Z blocked: autopilot: did not converge in 5 iterations'] });
  assert.equal(blockReason(blocked), why);
  assert.equal(blockReason(legacy), 'did not converge in 5 iterations', 'older steps: read from the notes, without the "autopilot:" prefix');
  const status = /** @type {any} */ ({ pid: 1, started: new Date().toISOString(), state: 'stopped', group: 'g', activity: [] });
  const out = render({ status, tasks: [{ id: 'g-01', title: 'Done', status: 'done', group: 'g', notes: [] }, blocked, legacy], alive: false, now: Date.now(), width: 160, height: 50, color: false });
  assert.match(out, /✗ Run the year-40 check +the builder kept waiting on/, 'next to the step in the plan');
  assert.match(out, /Needs you · 2 blocked/);
  assert.match(out, /Run the year-40 check[\s\S]*takes longer than an agent may run/, 'the full reason in the panel');
  assert.match(out, /r retry · s skip · enter details/);
  assert.match(details(blocked, 100, 20), /blocked: the builder kept waiting on/);
});

test('width counts screen columns: tabs, CJK and emoji are wider than one; fitting never exceeds the width', () => {
  assert.equal(width('abc'), 3);
  assert.equal(width('日本'), 4, 'CJK takes two columns each');
  assert.equal(width('ok 🎉'), 5, 'emoji take two');
  assert.equal(width('a\tb'), 4, 'a tab is shown as two spaces');
  assert.equal(width('é'), 1, 'combining marks take none');
  assert.equal(width('⚠️!'), 3, 'a text symbol made emoji by VS16 takes two');
  assert.equal(width('⚠!'), 2, 'without it, one');
  for (const s of ['日本語のテキストがとても長い場合', '🎉🎉🎉🎉🎉🎉🎉🎉', 'tabs\tand\tmore\ttabs', 'plain ascii that is long enough']) {
    for (const w of [5, 8, 13]) assert.ok(width(fitTo(s, w)) <= w, `${JSON.stringify(s)} at ${w}: ${width(fitTo(s, w))}`);
  }
});

test('step details wrap the description and notes instead of cutting them, scroll, and never overflow', async () => {
  const { details } = await import('../src/features/watch/render.js');
  const long = 'Wire per-villager needs into the simulation tick so hunger, warmth and rest decay every tick and villagers act on the most urgent one; verify with the needs tests and a 5 year run.';
  const t = /** @type {any} */ ({ id: 'g-01', title: 'Wire needs 日本 🎉', status: 'blocked', blockedOn: 'human', blockedWhy: 'did not converge in 5 iterations', group: 'g', body: `${long}\n\tindented with a tab`, notes: Array.from({ length: 8 }, (_, i) => `2026-11-27T10:0${i}:00.000Z note ${i}: ${long}`) });
  const w = 50;
  const page = details(t, w, 200).split('\n');
  for (const l of page) assert.ok(width(l) <= w, `fits ${w}: ${l}`);
  const text = page.join(' ').replace(/\s+/g, ' ');
  assert.match(text, /verify with the needs tests and a 5 year run\./, 'the end of the description is shown, not cut');
  assert.match(text, /note 7: Wire per-villager/, 'notes are shown');
  const top = details(t, w, 12).split('\n');
  assert.equal(top.length, 12, 'fits the height');
  assert.match(top.at(-1) ?? '', /pgdn/, 'says there is more');
  const scrolled = details(t, w, 12, 20).split('\n');
  assert.notDeepEqual(scrolled, top, 'pgdn scrolls');
});

test('a burst of keys (a held arrow) draws once when it is through, not once per key', async () => {
  const { PassThrough } = await import('node:stream');
  const { runApp } = await import('../src/features/tui/app.js');
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {} });
  let frames = 0;
  let last = '';
  const stdout = { columns: 80, rows: 20, write: (/** @type {string} */ s) => (s.includes('\x1b[?2026h') ? ((frames++), (last = s)) : 0) };
  /** @type {import('../src/features/tui/app.js').Screen} */
  const screen = {
    id: 's',
    title: 'S',
    load: (_ctx, ui) => (ui.at ??= 0),
    keys: () => [],
    render: (at) => [`at ${at}`],
    handle: (key, _d, ui) => void (key === 'down' && ui.at++),
  };
  const done = runApp(/** @type {any} */ ({ root: '.' }), { screens: [screen], io: /** @type {any} */ ({ stdin, stdout }), interval: 60 });
  await new Promise((r) => setTimeout(r, 20));
  try {
    frames = 0;
    stdin.write('\x1b[B'.repeat(30));
    await new Promise((r) => setTimeout(r, 100));
    assert.match(last, /at 30/);
    assert.ok(frames <= 2, `${frames} frames for one burst`);
    assert.doesNotMatch(last, /working/, 'a key handled at once never flashes a busy line');
  } finally {
    stdin.write('q');
    await done;
  }
});

test('wrap splits coloured text between characters, never inside an escape, and each line closes its colour', () => {
  const c = painter(true);
  const line = c('35', `── ← THINKING ${'─'.repeat(30)}`) + c('2', ' 11:48:49');
  for (const w of [10, 20, 33, 50]) {
    const out = wrap(line, w);
    for (const l of out) {
      const plain = l.replace(/\x1b\[[0-9;]*m/g, '');
      assert.ok(!plain.includes('\x1b'), `a broken escape at width ${w}: ${JSON.stringify(l)}`);
      assert.ok(width(l) <= w);
      const codes = l.match(/\x1b\[[0-9;]*m/g) ?? [];
      assert.ok(!codes.length || codes.at(-1) === '\x1b[0m', `colour left open at width ${w}: ${JSON.stringify(l)}`);
    }
    const text = (/** @type {string} */ s) => s.replace(/\x1b\[[0-9;]*m/g, '').replace(/\s/g, '');
    assert.equal(out.map(text).join(''), text(line), 'no text lost');
    assert.ok(out.slice(1).every((l) => l.startsWith('\x1b[')), 'a continued colour carries over');
  }
});

test('a paste is one key, line breaks and all: it never submits a form or reaches a screen as keystrokes', async () => {
  const { paster } = await import('../src/features/tui/input.js');
  const text = 'Finish Hollowmere.\r\n\r\n1. Make it green.\r\n2. x marks the spot';
  // bracketed paste (the TUI turns it on), even when the terminal splits it across chunks
  const p = paster();
  assert.deepEqual([...p(`\x1b[200~${text.slice(0, 10)}`), ...p(`${text.slice(10)}\x1b[201~`)], [`paste:${text.replace(/\r\n?/g, '\n')}`]);
  // terminals without bracketed paste: a chunk with text after a line break is a paste, not enters
  assert.deepEqual(paster()(text), [`paste:${text.replace(/\r\n?/g, '\n')}`]);
  assert.deepEqual(paster()('a\r'), ['a', 'enter'], 'typing then enter is still enter');

  let f = form('t', [{ name: 'goal', label: 'Goal', required: true }]);
  const r = editForm(f, `paste:${text.replace(/\r\n?/g, '\n')}`);
  assert.equal(r.submit, undefined, 'pasting never submits');
  assert.equal(r.form.fields[0].value, text.replace(/\r\n?/g, '\n'));
  assert.deepEqual(editForm(r.form, 'enter').submit, { goal: text.replace(/\r\n?/g, '\n') }, 'enter submits all of it');
});

test('the goal form shows a long pasted goal wrapped over many lines, not one cut-off line', async () => {
  const { PassThrough } = await import('node:stream');
  const { runApp } = await import('../src/features/tui/app.js');
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {} });
  let frame = '';
  const stdout = { columns: 100, rows: 40, write: (/** @type {string} */ s) => (s.includes('\x1b[?2026h') ? (frame = s) : 0) };
  /** @type {string[]} */
  const submitted = [];
  /** @type {import('../src/features/tui/app.js').Screen} */
  const screen = {
    id: 's',
    title: 'S',
    load: () => 0,
    keys: () => [],
    render: () => ['screen'],
    handle: (key, _d, _ui, app) => void (key === 'n' && app.ask('New goal', [{ name: 'goal', label: 'Goal', required: true }], (v) => void submitted.push(v.goal))),
  };
  const done = runApp(/** @type {any} */ ({ root: '.' }), { screens: [screen], io: /** @type {any} */ ({ stdin, stdout }), interval: 60 });
  const tick = () => new Promise((r) => setTimeout(r, 60));
  try {
    stdin.write('n');
    await tick();
    const goal = `${'word '.repeat(60)}\nSECOND LINE\nTHE END`;
    stdin.write(`\x1b[200~${goal}\x1b[201~`);
    await tick();
    const plain = frame.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');
    assert.match(plain, /SECOND LINE/);
    assert.match(plain, /THE END/, 'the end of a long goal is on screen');
    assert.match(plain, /3 lines/, 'says how much is there');
    stdin.write('\r');
    await tick();
    assert.deepEqual(submitted, [goal]);
  } finally {
    stdin.write('q');
    await done;
  }
});

test('a narrow terminal: the tab bar fits on one row and still shows the active tab; no line clears past its last column', async () => {
  const { PassThrough } = await import('node:stream');
  const { runApp } = await import('../src/features/tui/app.js');
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {} });
  let frame = '';
  const stdout = { columns: 50, rows: 12, write: (/** @type {string} */ s) => (s.includes('\x1b[?2026h') ? (frame = s) : 0) };
  /** @param {string} title @returns {import('../src/features/tui/app.js').Screen} */
  const screen = (title) => ({ id: title, title, load: () => 0, keys: () => [], render: () => ['body'], handle: () => {} });
  const screens = ['Autopilot', 'Transcript', 'Board', 'Queue', 'Review', 'Learned', 'Health', 'Usage', 'Config', 'Commands'].map(screen);
  const done = runApp(/** @type {any} */ ({ root: '.' }), { screens, tab: 'Config', io: /** @type {any} */ ({ stdin, stdout }), interval: 60 });
  await new Promise((r) => setTimeout(r, 40));
  try {
    const body = frame.slice(frame.indexOf('\x1b[H') + 3);
    const first = body.split('\n')[0].replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');
    assert.ok(width(first) <= 50, `tab bar is ${width(first)} wide on a 50-column terminal: it wraps and shifts every row`);
    assert.match(first, /Config/, 'the active tab stays in view');
    // erase-to-end after a full-width line wipes the last column in xterm-like terminals (the right border)
    assert.doesNotMatch(frame, /\x1b\[K\n/, 'lines are cleared before they are written, not after');
  } finally {
    stdin.write('q');
    await done;
  }
});

test('fit makes one line: a message carrying a pasted multi-line goal must not grow the frame', () => {
  const c = painter(true);
  for (const s of ['started: Finish it.\n\n1. Make it green.\r\n2. ship', c('33', 'a\nb')]) {
    const out = fitTo(s, 40);
    assert.ok(!/[\r\n]/.test(out), JSON.stringify(out));
  }
  assert.equal(fitTo('a\nb', 10), 'a b');
});

test('a resize whose signal never arrives: the TUI asks the terminal and redraws for its real size', async () => {
  const { PassThrough } = await import('node:stream');
  const { runApp } = await import('../src/features/tui/app.js');
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {} });
  const { EventEmitter } = await import('node:events');
  let frame = '';
  let real = [193, 30];
  // like Node's tty.WriteStream: columns/rows change only when _refreshSize asks the terminal (on
  // SIGWINCH, normally), which then emits 'resize'
  const stdout = Object.assign(new EventEmitter(), {
    columns: 193,
    rows: 30,
    write: (/** @type {string} */ s) => (s.includes('\x1b[?2026h') ? (frame = s) : 0),
  });
  Object.assign(stdout, {
    _refreshSize() {
      if (real[0] === stdout.columns && real[1] === stdout.rows) return;
      [stdout.columns, stdout.rows] = real;
      stdout.emit('resize');
    },
  });
  /** @type {import('../src/features/tui/app.js').Screen} */
  const screen = { id: 's', title: 'S', load: () => 0, keys: () => [], render: (_d, _ui, w) => [`width ${w}`], handle: () => {} };
  const done = runApp(/** @type {any} */ ({ root: '.' }), { screens: [screen], io: /** @type {any} */ ({ stdin, stdout }), interval: 60 });
  await new Promise((r) => setTimeout(r, 30));
  try {
    real = [121, 30]; // the terminal shrank; its signal never arrives, and nobody presses a key
    await new Promise((r) => setTimeout(r, 150));
    assert.match(frame, /width 121\b/, 'redrawn for the size the terminal has, within the 50ms check');
  } finally {
    stdin.write('q');
    await done;
  }
});

test('after a resize the screen is repainted once more, for terminals that reflow it after the first redraw', async () => {
  const { PassThrough } = await import('node:stream');
  const { EventEmitter } = await import('node:events');
  const { runApp } = await import('../src/features/tui/app.js');
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {} });
  let frames = 0;
  const stdout = Object.assign(new EventEmitter(), { columns: 120, rows: 30, write: (/** @type {string} */ s) => void (s.includes('\x1b[?2026h') && frames++) });
  /** @type {import('../src/features/tui/app.js').Screen} */
  const screen = { id: 's', title: 'S', load: () => 0, keys: () => [], render: () => ['same content'], handle: () => {} };
  const done = runApp(/** @type {any} */ ({ root: '.' }), { screens: [screen], io: /** @type {any} */ ({ stdin, stdout }), interval: 60 });
  await new Promise((r) => setTimeout(r, 30));
  try {
    stdout.columns = 90;
    frames = 0;
    stdout.emit('resize');
    assert.equal(frames, 1, 'redrawn at once');
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(frames, 2, 'and once more after the terminal settled, although nothing changed');
  } finally {
    stdin.write('q');
    await done;
  }
});
