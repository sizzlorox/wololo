import { statSync } from 'node:fs';
import { readEvents, statePath } from '../../../core/state.js';
import { climbStatus, stopClimb } from '../../autopilot/climb-status.js';
import { retainedResults } from '../../autopilot/evidence.js';
import { fit } from '../../watch/widgets.js';
import { listDetail, moveIn } from '../layout.js';

/** Agent output is data, including escape sequences. @param {unknown} value */
const plain = value => String(value ?? '').replace(/[\x00-\x1f\x7f-\x9f]/g, ' ');

/** @param {any} event */
function report(event) {
  if (!event) return ['Press n to start from a clean checkout.', 'Press d to research possible measurements.', 'Runs continue when you close the TUI.'];
  const { reason, research, samples, target, before, after, review, holdout, expansion } = event;
  const lines = [reason];
  if (event.retryOf) lines.push('Retry of round ' + event.retryOf + ' from the retained version');
  if (event.retained) {
    const value = event.retained.values[target];
    lines.push('Retained ' + event.retained.head?.slice(0, 10) + (value == null ? '' : ' · ' + target + ' = ' + value));
  }
  if (after) lines.push('Gate recheck · ' + target + '  ' + before.values[target] + ' → ' + after.values[target]);
  for (const p of event.proposals ?? []) lines.push(p.id, p.workflow, p.measure, p.guard, p.source, ' ');
  if (samples?.length) {
    lines.push('Baseline → candidate · margin ' + event.margin);
    for (const id of new Set([target, ...Object.keys(samples[0].before)])) {
      const pairs = samples.map((/** @type {any} */ s) => s.before[id] + ' → ' + s.after[id]);
      lines.push(id + '  ' + pairs.join('  |  '));
    }
  }
  if (holdout) lines.push('Holdouts passed  ' + holdout.before.filter(Boolean).length + ' → ' + holdout.after.filter(Boolean).length + '/' + holdout.after.length);
  if (review) lines.push('Independent review · ' + (review.pass ? 'pass' : 'reject'), review.evidence);
  if (expansion) lines.push('New measurement · ' + expansion.spec.id, expansion.review?.evidence);
  lines.push(research?.finding, research?.hypothesis, research?.source);
  for (const [name, result] of [['Baseline', before], ['Candidate', after]]) {
    if (result) lines.push(name + ' checks', ...result.checks.map((/** @type {any} */ check) => (check.ok ? 'PASS ' : 'FAIL ') + check.name), ...Object.values(result.notes ?? {}));
  }
  if (event.retained) {
    lines.push('All retained measurements', ...Object.entries(event.retained.values).map(([id, value]) => id + ' = ' + value));
  }
  lines.push(event.ts, event.base, event.candidate);
  return lines.filter(Boolean).map(plain);
}

/** @param {string} root @param {Record<string, any>} ui */
function history(root, ui) {
  const file = statSync(statePath(root, 'events.jsonl'), { throwIfNoEntry: false });
  const stamp = file?.size + '/' + file?.mtimeMs;
  if (ui.stamp !== stamp) {
    /** @type {Map<string, any[]>} */
    const runs = new Map();
    for (const event of readEvents(root).reverse()) {
      if (!['hillclimb', 'hillclimb-discovery'].includes(event.type)) continue;
      if (!runs.has(event.branch)) runs.set(event.branch, []);
      runs.get(event.branch)?.push(event);
    }
    for (const events of runs.values()) {
      if (events[0].type !== 'hillclimb') continue;
      const results = retainedResults([...events].reverse());
      events.forEach((e, i) => e.retained = results.rounds.at(-1 - i));
    }
    ui.runs = runs;
    ui.stamp = stamp;
  }
  return /** @type {Map<string, any[]>} */ (ui.runs);
}

/** @type {import('../app.js').Screen} */
export const hillclimb = {
  id: 'hillclimb', title: 'Hillclimb', shortcut: 'H',
  load({ root }, ui) {
    let status = climbStatus(root);
    if (ui.pending && ui.pending.previous === status?.branch) {
      if (Date.now() < ui.pending.until) status = { pending: true, phase: 'Starting Hillclimb' };
      else status = { phase: 'No start reported. Check .wololo/state/hillclimb.out' };
    } else ui.pending = null;
    const runs = history(root, ui);
    const ids = [...runs.keys()];
    if (status?.running && !runs.has(status.branch)) ids.unshift(status.branch);
    const branch = ids.includes(ui.branch) ? ui.branch : ids[0];
    const rounds = runs.get(branch) ?? [];
    const at = Math.max(0, rounds.findIndex(e => e.round === ui.round));
    return { status, ids, branch, rounds, at };
  },
  keys({ status }) {
    if (status?.pending) return [];
    return [
      ...(status?.running ? [{ key: 'x', label: 'stop after round' }] : [{ key: 'n', label: 'start' }, { key: 'd', label: 'discover' }]),
      { key: '↑↓', label: 'round' }, { key: '[ ]', label: 'older/newer' }, { key: 'pgup/dn', label: 'report' },
    ];
  },
  render({ status, ids, branch, rounds, at }, ui, w, h, c) {
    const phase = (status?.stopping ? 'Stopping · ' : '') + (status?.phase ?? 'Ready');
    const current = rounds[at];
    const discovery = current?.type === 'hillclimb-discovery';
    const kept = rounds.filter((/** @type {any} */ e) => e.ok).length;
    const title = discovery ? 'Discovery' : kept + '/' + rounds.length + ' kept';
    const rows = rounds.map((/** @type {any} */ e) => discovery ? (e.ok ? 'Proposals' : 'Failed') :
      '#' + e.round + (e.ok ? '  KEEP  ' : '  REJECT  ') + plain(e.target));
    return [
      c(status?.running ? '36' : '1', fit(' ' + plain(phase), w)),
      fit(branch ? ' Run ' + (ids.indexOf(branch) + 1) + '/' + ids.length + ' · ' + plain(branch) : ' No reports yet', w),
      ...listDetail({ title, rows, at, detailTitle: discovery ? 'Research' : 'Evidence',
        detail: !current && status?.running ? ['Waiting for the first round to finish.'] : report(current),
        scroll: ui.scroll, clamped: n => ui.scroll = n }, w, h - 2, c),
    ];
  },
  handle(key, { status, ids, branch, rounds, at }, ui, app) {
    if (status?.pending) return;
    if (key === 'pgdn' || key === 'pgup') ui.scroll = Math.max(0, (ui.scroll ?? 0) + (key === 'pgdn' ? 6 : -6));
    if (key === '[' || key === ']') {
      const index = moveIn(ids.indexOf(branch), key === '[' ? 1 : -1, ids.length);
      ui.branch = index ? ids[index] : undefined;
      ui.round = undefined;
      ui.scroll = 0;
    }
    if (['up', 'down', 'j', 'k'].includes(key)) {
      const index = moveIn(at, key === 'down' || key === 'j' ? 1 : -1, rounds.length);
      ui.round = index ? rounds[index].round : undefined;
      ui.scroll = 0;
    }
    if (status?.running) {
      if (key === 'x' && !status.stopping) app.confirm('Stop the live Hillclimb after this round?', () => stopClimb(app.ctx.root, status.branch));
      return;
    }
    /** @param {string[]} args */
    const start = args => {
      ui.branch = ui.round = undefined;
      ui.scroll = 0;
      app.launch(['hillclimb', ...args]);
      ui.pending = { previous: status?.branch, until: Date.now() + 10000 };
    };
    if (key === 'd') app.confirm('Ask the agent to propose measurements?', () => start(['--discover']));
    if (key === 'n') app.ask('Start Hillclimb', [
      { name: 'max', label: 'Rounds', hint: 'Blank uses project default, 0 runs until stopped' },
      { name: 'metric', label: 'Metric ID', hint: 'Blank selects automatically' },
      { name: 'margin', label: 'Minimum gain', hint: 'Blank requires strict improvement' },
    ], f => {
      const args = [];
      if (f.max && (!Number.isSafeInteger(+f.max) || +f.max < 0)) return 'Use a nonnegative whole round count';
      if (f.margin && (!Number.isFinite(+f.margin) || +f.margin < 0)) return 'Use a nonnegative margin';
      for (const name of ['max', 'metric', 'margin']) if (f[name].trim()) args.push('--' + name, f[name].trim());
      return start(args);
    });
  },
};
