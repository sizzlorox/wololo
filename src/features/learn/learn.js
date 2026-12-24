import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { median } from '../../core/stats.js';
import { basename, join } from 'node:path';
import { mainCheckout } from '../../core/repos.js';
import { ensureDir, readJson, readText, writeJson } from '../../core/files.js';
import { git } from '../../core/git.js';
import { spawnSync } from '../../core/proc.js';
import { MANIFEST_FILE, statePath } from '../../core/state.js';
import { shortHash, truncate } from '../../core/text.js';
import { runAgent } from '../autopilot/agent.js';
import { agentArgv } from '../autopilot/argv.js';
import { listRuns, readRun } from '../autopilot/transcript.js';
import { readRuns } from '../autopilot/usage.js';
import { enqueue } from '../queue/store.js';
import { runSync } from '../sync/command.js';
import { detect, normalizeCall } from './detect.js';
import { judgeProbe, readResults } from '../probes/lifecycle.js';
import { learnProbe } from '../probes/learn.js';
import { baseRole, decide, globalLearnedDir, learnedPath, listLearned, MAX_BODY, saveLearned } from './store.js';

/** Runs looked at for patterns: recent enough to reflect how the repo is built now. */
const WINDOW = 80;
const ROLES = ['builder', 'fixer', 'verifier', 'merger'];

/**
 * Recent agent runs with their normalized tool calls, step and turns.
 * @param {string} root
 * @returns {import('./detect.js').RunCalls[]}
 */
export function collectRuns(root) {
  const usage = new Map(readRuns(root).map((u) => [u.id, u]));
  return listRuns(root)
    .slice(0, WINDOW)
    .map((r) => {
      const u = /** @type {any} */ (usage.get(r.id));
      const calls = readRun(root, r.id)
        .filter((e) => e.kind === 'call')
        .map((e) => normalizeCall(e.tool ?? '', e.text, [root]));
      return { id: r.id, role: baseRole(r.role), task: u?.task, calls, turns: u?.turns ?? 0 };
    })
    .filter((r) => ROLES.includes(r.role) && r.calls.length);
}

/**
 * @param {import('./detect.js').Pattern} p
 * @param {{ path: string }} o
 */
export function drafterPrompt(p, o) {
  return [
    'You are the skill writer in an autopilot loop. Agents building this repo keep repeating the same steps. Write it down once so later agents reuse it instead of working it out again.',
    '',
    `Repeated in ${p.runs.length} agent runs across ${p.tasks.length} steps (roles: ${p.roles.join(', ')}):`,
    ...p.calls.map((c, i) => `  ${i + 1}. ${c}`),
    '',
    'Look at the repo as much as you need, then choose the cheapest thing that removes the repetition:',
    '- "script": a small Node.js script (.mjs, no dependencies, works on Windows, macOS and Linux) that does the repeated steps and prints a short result. The body is one or two lines telling agents to run {{script}} and what its output means.',
    `- "skill": short, concrete instructions for agents doing this kind of work: what to run, what to check, the pitfalls. Under ${MAX_BODY} characters.`,
    '- "none": this is ordinary work (e.g. reading a file before editing it) and nothing reusable would save time.',
    'Say when it applies: "files", the files or dirs it is about ([] = any), and "roles", from builder, fixer, verifier, merger ([] = any). Narrow is better: it is only shown to matching agents.',
    'Say its "scope": "repo" when it is about this codebase (its files, scripts, conventions), "global" only when it would help in any project of this kind (a language, a framework, a kind of app). A global one also needs "words": 2 to 5 words a task names when it applies (e.g. "localStorage", "drag and drop"); it goes to other projects only after it proved itself here.',
    '',
    `Write ${o.path} as JSON: {"kind": "script" | "skill" | "none", "title": "under 60 chars", "body": "...", "files": [], "roles": [], "scope": "repo" | "global", "words": [], "script": "the .mjs source, only for kind script"}`,
    'Do not change any other file and do not commit.',
  ].join('\n');
}

/**
 * Validate a draft and adopt it on trial. Returns the item, or why it was not adopted.
 * @param {string} root @param {import('./detect.js').Pattern} p @param {any} d @param {number} baselineTurns
 * @returns {import('./store.js').Learned | string}
 */
export function adopt(root, p, d, baselineTurns) {
  if (!d || typeof d !== 'object') return 'no draft written';
  if (d.kind === 'none') return 'the skill writer found nothing reusable';
  if (d.kind !== 'skill' && d.kind !== 'script') return `unknown kind "${d.kind}"`;
  const title = typeof d.title === 'string' ? d.title.trim() : '';
  const body = typeof d.body === 'string' ? d.body.trim() : '';
  if (!title || !body) return 'the draft has no title or body';
  if (body.length > MAX_BODY) return `the body is ${body.length} characters (max ${MAX_BODY})`;
  if (d.kind === 'script' && (typeof d.script !== 'string' || !d.script.trim() || !body.includes('{{script}}'))) return 'a script draft needs the script and {{script}} in its body';
  const strings = (/** @type {unknown} */ x) => (Array.isArray(x) ? x.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim()) : []);
  const id = `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)}-${shortHash(p.key)}`;
  const files = strings(d.files);
  const dir = learnedPath(root, /** @type {any} */ ({ id, trigger: { roles: [], files } }));
  if (d.kind === 'script') {
    ensureDir(dir);
    writeFileSync(join(dir, 'run.mjs'), d.script);
    const check = spawnSync(process.execPath, ['--check', join(dir, 'run.mjs')], { encoding: 'utf8' });
    if (check.status !== 0) {
      rmSync(dir, { recursive: true, force: true });
      return `the script does not parse: ${truncate(check.stderr ?? '', 200)}`;
    }
  }
  /** @type {import('./store.js').Learned} */
  const item = {
    id,
    title: truncate(title, 60),
    kind: d.kind,
    body,
    trigger: { roles: strings(d.roles).filter((r) => ROLES.includes(r)), files, ...(d.scope === 'global' ? { words: strings(d.words).slice(0, 5) } : {}) },
    // proven here first: a global one is copied to every project only once it was kept (promote)
    ...(d.scope === 'global' && d.kind === 'skill' ? { globalCandidate: true } : {}),
    status: 'trial',
    evidence: { calls: p.calls, runs: p.runs, tasks: p.tasks, baselineTurns },
    created: new Date().toISOString(),
  };
  saveLearned(root, item);
  return item;
}

/**
 * After a step lands: judge trials, then look for a new repeated workflow and, in `auto` mode,
 * have one agent write it down and adopt it on trial (`suggest` only queues it). At most one new
 * skill per call, and each pattern is handled once.
 * @param {import('../../core/types.js').Ctx} ctx
 * @param {string} agent
 * @param {(msg: string) => void} log
 */
export async function learn(ctx, agent, log) {
  const { root, config } = ctx;
  const mode = config.autopilot.learn ?? 'auto';
  if (mode === 'off') return;

  const usage = readRuns(root);
  for (const item of listLearned(root)) {
    const verdict = decide(item, /** @type {any} */ (usage));
    if (!verdict) continue;
    saveLearned(root, { ...item, ...verdict, decided: new Date().toISOString() });
    log(`learned skill "${item.title}" ${verdict.status}: ${verdict.reason}`);
    const promoted = verdict.status === 'kept' ? promote(root, item) : undefined;
    if (promoted) log(`learned skill "${item.title}" helps beyond this repo: every project gets it now, on trial (${promoted.id})`);
    enqueue(root, [{ title: `learned skill ${verdict.status}: ${item.title}`, body: verdict.reason, kind: 'finding', source: 'wololo', tags: ['learned'] }]);
    // a retired skill's Claude Code copy goes too, or every gate after this reports drift
    runSync(ctx, {});
    commitLearned(root, `wololo: learned skill ${verdict.status}: ${item.title}`);
  }

  // probes are judged on what they found across projects, then a new one may be learned from a defect
  const found = readResults();
  for (const item of listLearned(root).filter((i) => i.kind === 'probe')) {
    const verdict = judgeProbe(item, found[item.id] ?? []);
    if (!verdict) continue;
    saveLearned(root, { ...item, ...verdict, decided: new Date().toISOString() });
    log(`probe "${item.title}" ${verdict.status}: ${verdict.reason}`);
  }
  await learnProbe(ctx, agent, log);

  const seenFile = statePath(root, 'learn.json');
  /** @type {{ handled: string[], defects?: string[] }} the probe writer keeps its list here too */
  const seen = readJson(seenFile, { handled: [] });
  const known = new Set([...seen.handled, ...listLearned(root).map((i) => shortHash(i.evidence.calls.join('\n')))]);
  const runs = collectRuns(root);
  const p = detect(runs).find((x) => !known.has(shortHash(x.key)));
  if (!p) return;
  writeJson(seenFile, { ...seen, handled: [...seen.handled, shortHash(p.key)] });
  const baseline = median(runs.filter((r) => p.runs.includes(r.id)).map((r) => r.turns ?? 0).filter((t) => t > 0));
  const what = `${p.calls.length} step(s) repeated in ${p.runs.length} runs across ${p.tasks.length} steps: ${p.calls.join(' → ')}`;

  if (mode === 'suggest') {
    enqueue(root, [{ title: `repeated workflow: ${truncate(p.calls.join(' → '), 80)}`, body: `${what}\nSet autopilot.learn to "auto" to have wololo write it down as a skill.`, kind: 'finding', source: 'wololo', tags: ['learned'] }]);
    log(`noticed a repeated workflow (${what}); queued it (autopilot.learn = suggest)`);
    return;
  }

  log(`noticed a repeated workflow (${what}); the skill writer writes it down`);
  const path = statePath(root, 'learn-draft.json');
  ensureDir(statePath(root));
  rmSync(path, { force: true });
  await runAgent(ctx, agentArgv(config, agent, drafterPrompt(p, { path }), { root, role: 'skill writer' }), 'skill writer', log);
  let draft = null;
  try {
    draft = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
  } catch {
    // not JSON: reported below
  }
  const r = adopt(root, p, draft, baseline);
  if (typeof r === 'string') {
    log(`no learned skill from it: ${r}`);
    return;
  }
  log(`learned skill on trial: "${r.title}" (${r.kind}; for ${r.trigger.roles.join(', ') || 'any role'} on ${r.trigger.files.join(', ') || 'any files'})`);
  // Claude Code also gets it as a manually invoked skill; keep the generated files in sync for the gate
  runSync(ctx, {});
  commitLearned(root, `wololo: learned skill on trial: ${r.title}`);
}

/**
 * A repo skill the skill writer judged useful in any project, now kept here: copy it to the global
 * store on trial, so other projects get it and judge it on their own agents. Scripts stay in their repo
 * (they run that repo's files). Not twice: a global item with the same id is left alone.
 * @param {string} root @param {import('./store.js').Learned} item
 * @returns {import('./store.js').Learned | undefined}
 */
export function promote(root, item) {
  if (!item.globalCandidate || item.kind !== 'skill' || item.scope === 'global') return undefined;
  if (existsSync(join(globalLearnedDir(), item.id, 'learned.json'))) return undefined;
  const { globalCandidate: _c, repo: _r, decided: _d, reason: _why, ...rest } = item;
  /** @type {import('./store.js').Learned} */
  const global = { ...rest, scope: 'global', origin: basename(mainCheckout(root)), status: 'trial', created: new Date().toISOString(), trigger: { ...item.trigger, files: [] } };
  saveLearned(root, global);
  return global;
}

/**
 * Commit learned skills and the files sync made from them, and nothing else: the checkout may hold
 * a person's work. Uncommitted, worktrees and clones never get them, while the manifest naming
 * their copies is swept into the next merge.
 * @param {string} root @param {string} message
 */
export function commitLearned(root, message) {
  const names = (/** @type {string} */ json) => {
    try {
      return Object.keys(JSON.parse(json).files ?? {});
    } catch {
      return [];
    }
  };
  const generated = new Set([MANIFEST_FILE, ...names(readText(join(root, MANIFEST_FILE)) ?? ''), ...names(git(root, ['show', `HEAD:${MANIFEST_FILE}`]).stdout ?? '')]);
  const paths = (git(root, ['status', '--porcelain', '-z', '-uall']).stdout ?? '')
    .split('\0')
    .map((e) => e.slice(3))
    .filter((f) => f && (f.startsWith('.wololo/learned/') || generated.has(f)));
  if (!paths.length) return;
  git(root, ['add', '-A', '--', ...paths]);
  git(root, ['commit', '-q', '--no-verify', '-m', message, '--', ...paths]);
}
