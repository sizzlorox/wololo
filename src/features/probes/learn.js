import { cpSync, existsSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { ensureDir, readJson, writeJson } from '../../core/files.js';
import { mainCheckout } from '../../core/repos.js';
import { statePath } from '../../core/state.js';
import { shortHash, truncate } from '../../core/text.js';
import { runAgent } from '../autopilot/agent.js';
import { agentArgv } from '../autopilot/argv.js';
import { globalLearnedDir, listLearned, saveLearned } from '../learn/store.js';
import { loggedDefects } from './command.js';
import { PROBE_MS } from './run.js';
import { selfTest } from './selftest.js';
import { allSteps } from '../verify/command.js';

/** Whether the gate opens a page probes run on: a url check, not a canvas. @param {import('../../core/types.js').Ctx} ctx */
export const opensPages = (ctx) => allSteps(ctx).some((s) => s.app?.url && s.app.probes !== false && !/canvas/.test(s.app.expect ?? ''));

/**
 * The probe writer: one generic defect a verifier fixed (logged with `wololo probes defect --generic`)
 * becomes a probe every project's page checks run, if the probe proves itself on its own fixtures
 * (fails the page with the bug, passes the page without). Repo-specific defects need nothing more: the
 * verifier's own test already guards them. At most one per call, each defect looked at once.
 */

/** @param {{ title: string, reproduce: string }} d @param {string} dir @param {string[]} known @param {string} bin */
export function probeWriterPrompt(d, dir, known, bin) {
  return [
    'You are the probe writer. A verifier found and fixed this defect in an app, and judged that any app with this kind of page could have it:',
    `  ${d.title}`,
    ...(d.reproduce ? [`  How it happened: ${d.reproduce}`] : []),
    '',
    'Write a probe: a small check wololo runs on every page its gate opens, in any project, so the next app never ships this.',
    `Files, in ${dir}:`,
    '- probe.mjs: `export default async function probe(t) { ... }` returning { ok: true } | { ok: false, detail: "what a user would see" } | { skip: "why it does not apply to this page" }. Generic: it must work on a page it has never seen, so find what it needs with t.input() (the text box people type in, or null) and t.items() (visible list items), and skip when the page has nothing it can test.',
    '  t has: open() (fresh page, storage cleared), reload({ holdScriptsMs }), stopHolding(), viewport(w, h), textScale(f), overflowX(), input(), items(), focus(sel), type(text), press(key, { repeat }), click(sel, { button, count }), ev(js), sleep(ms), url.',
    '- bad.html: the smallest page that has the defect. The probe must fail it.',
    '- good.html: the same page with the defect fixed. The probe must pass it.',
    '- learned.json: {"title": "under 60 chars, what is guaranteed", "body": "one paragraph: the defect, who hits it, and how to avoid it when building"}',
    '',
    // run 51: the writer tested with a harness of its own, its probe took ~80 s a page, and the self-test refused it
    `A probe gets ${PROBE_MS / 1000} s on each page, everything included; open() alone takes about 1.5 s, so open the page a few times at most, not once per key or button. Test the draft with \`${bin} probes try ${dir}\`, the same self-test wololo adopts it by, and fix it until that passes. Do not build your own harness.`,
    '',
    `Already probed (do not repeat): ${known.join('; ') || 'nothing yet'}. If this defect is already covered or cannot be checked generically, write learned.json as {"none": "why"} and nothing else.`,
    'Do not change any other file and do not commit.',
  ].join('\n');
}

/**
 * @param {import('../../core/types.js').Ctx} ctx @param {string} agent @param {(msg: string) => void} log
 */
export async function learnProbe(ctx, agent, log) {
  const { root, config } = ctx;
  // a probe only checks pages, so a project without one cannot show it works on the defect it came from
  if ((config.autopilot.learn ?? 'auto') !== 'auto' || !opensPages(ctx)) return;
  const seenFile = statePath(root, 'learn.json');
  const seen = readJson(seenFile, /** @type {{ handled: string[], defects?: string[] }} */ ({ handled: [] }));
  const done = new Set(seen.defects ?? []);
  const defects = loggedDefects(root).filter((d) => d.generic);
  const d = defects.find((x) => !done.has(shortHash(x.title)));
  if (!d) return;
  writeJson(seenFile, { ...seen, defects: [...done, shortHash(d.title)] });

  const dir = statePath(root, 'probe-draft');
  rmSync(dir, { recursive: true, force: true });
  ensureDir(dir);
  const known = listLearned(root).filter((i) => i.kind === 'probe').map((i) => i.title);
  log(`a verifier fixed a defect any app could have ("${truncate(d.title, 80)}"); the probe writer writes a probe for it`);
  await runAgent(ctx, agentArgv(config, agent, probeWriterPrompt(d, dir, known, config.bin), { root, role: 'skill writer' }), 'skill writer · probe', log);
  const meta = readJson(join(dir, 'learned.json'), /** @type {any} */ (null));
  if (!meta || meta.none || !meta.title || !existsSync(join(dir, 'probe.mjs'))) return log(`no probe from it: ${meta?.none ?? 'nothing written'}`);
  const self = await selfTest(dir);
  if (!self.ok) return log(`no probe from it: ${self.why}`);
  const id = `${String(meta.title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)}-${shortHash(d.title)}`;
  cpSync(dir, join(globalLearnedDir(), id), { recursive: true });
  /** @type {import('../learn/store.js').Learned} */
  const item = { id, title: truncate(String(meta.title), 60), kind: 'probe', body: String(meta.body ?? ''), trigger: { roles: [], files: [] }, scope: 'global', origin: basename(mainCheckout(root)), status: 'trial', evidence: { calls: [], runs: [], tasks: [d.title], baselineTurns: 0 }, created: new Date().toISOString() };
  saveLearned(root, item);
  log(`learned probe on trial: "${item.title}" (every project's page checks run it from now on)`);
}
