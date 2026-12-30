import { existsSync, rmSync } from 'node:fs';
import { ensureDir, readJson } from '../../core/files.js';
import { parseBase } from '../../core/repos.js';
import { statePath } from '../../core/state.js';
import { tail, truncate } from '../../core/text.js';
import { commands as boardCommands } from '../board/command.js';
import { writeTask } from '../board/store.js';
import { enqueue } from '../queue/store.js';
import { runAgent } from './agent.js';
import { agentArgv } from './argv.js';
import { deploy } from './deploy.js';
import { tasterPrompt } from './prompts.js';
import { weakenedAssertions } from './weakened.js';

const board = Object.fromEntries(boardCommands.map((c) => [c.name, c]));
const MAX_FINDINGS = 5;

/**
 * @typedef {object} Merge
 * @property {string} title  the step that merged
 * @property {string} before  main before the merge: heads()
 * @property {string} after  main after it: heads()
 */

/**
 * The outer loop after a merge, so a person no longer reads each diff and ships it: taste what merged,
 * turn what is wrong into work, and deploy it when nothing is.
 * @param {import('../../core/types.js').Ctx} ctx
 * @param {string} agent
 * @param {string} group  where a fix step goes
 * @param {Merge} merge
 * @param {(msg: string) => void} log
 * @returns {Promise<{ clean: boolean, findings: number, failed?: string, deployed: boolean }>}
 */
export async function afterMerge(ctx, agent, group, merge, log) {
  const t = await taste(ctx, agent, group, merge, log);
  return { ...t, deployed: t.clean && (await deploy(ctx, merge.title, log)) };
}

/**
 * Probe the merge for test assertions it removed or changed; only when there are some, a taster agent
 * judges whether each can still fail. Its findings become an urgent step (the project) or a queue item
 * (the harness). A taster that failed tasted nothing, so the merge is not clean.
 * @param {import('../../core/types.js').Ctx} ctx @param {string} agent @param {string} group @param {Merge} merge
 * @param {(msg: string) => void} log
 * @returns {Promise<{ clean: boolean, findings: number, failed?: string }>}
 */
async function taste(ctx, agent, group, merge, log) {
  const { config, root } = ctx;
  const flagged = weakenedAssertions(root, merge.before, merge.after);
  if (!flagged.length) return { clean: true, findings: 0 };
  const path = statePath(root, 'taste.json');
  ensureDir(statePath(root));
  rmSync(path, { force: true });
  const from = parseBase(merge.before);
  const ranges = Object.entries(parseBase(merge.after)).filter(([r, sha]) => from[r] && from[r] !== sha).map(([r, sha]) => `git diff ${from[r]} ${sha}${r === '.' ? '' : ` (in ${r})`}`);
  log(`"${merge.title}" removed or changed assertions in ${flagged.map((f) => f.file).join(', ')}: a taster checks they can still fail`);
  const ran = await runAgent(ctx, agentArgv(config, agent, tasterPrompt(config.bin, { title: merge.title, ranges, flagged }, path), { root, role: 'taster' }), `taster · ${merge.title}`, log);
  const raw = existsSync(path) ? readJson(path, /** @type {any} */ (null)) : null;
  if (!Array.isArray(raw?.findings)) {
    const why = ran.code !== 0 || ran.timedOut || ran.unfinished ? tail(`${ran.stdout}\n${ran.stderr}`.trim(), 3) || `exit ${ran.code}` : 'it wrote no findings file';
    log(`taster failed, so "${merge.title}" was not tasted and is not deployed: ${why}`);
    enqueue(root, [{ kind: 'finding', source: 'wololo', tags: ['taste'], title: `"${merge.title}" not tasted, so not deployed`, body: `The taster could not judge the assertions it changed in ${flagged.map((f) => f.file).join(', ')} (${ranges.join('; ')}):\n${why}` }]);
    return { clean: false, findings: 0, failed: why };
  }
  /** @type {{ kind: string, title: string, body: string }[]} */
  const findings = raw.findings
    .filter((/** @type {any} */ f) => typeof f?.title === 'string' && f.title.trim())
    .slice(0, MAX_FINDINGS)
    .map((/** @type {any} */ f) => ({ kind: f.kind === 'harness' ? 'harness' : 'product', title: truncate(f.title, 120), body: `${typeof f.body === 'string' ? f.body : ''}\n\nFound tasting "${merge.title}" (${ranges.join('; ')}).`.trim() }));
  for (const f of findings) {
    if (f.kind === 'harness') {
      enqueue(root, [{ kind: 'finding', source: 'taster', tags: ['taste'], title: f.title, body: f.body }]);
      continue;
    }
    const r = await board['task add'].run({ title: f.title, group, body: `${f.body}\n\nMake it able to fail again; never loosen another test to get there.` }, ctx);
    // urgent: new steps wait for it instead of building on a test that no longer guards anything
    if (r.ok) writeTask(root, { ...r.data, urgent: true });
  }
  log(findings.length ? `taster: ${findings.length} finding(s) in "${merge.title}": ${findings.map((f) => `${f.kind}: ${f.title}`).join('; ')}` : `taster: the assertions "${merge.title}" changed still guard what they did`);
  return { clean: !findings.length, findings: findings.length };
}
