import { existsSync } from 'node:fs';
import { recordEvent, wololoPath } from '../../core/state.js';
import { formatViolation, runCheck } from '../check/engine.js';
import { runScore } from '../score/command.js';
import { runSync } from '../sync/command.js';
import { allSteps, runVerify } from '../verify/command.js';
import { ratchet } from '../guard/lock.js';
import { coverage } from '../guard/coverage.js';
import { selfPart } from '../guard/self.js';

/** @param {import('../../core/types.js').Ctx} ctx */
export function constraintPart(ctx) {
  const check = runCheck(ctx, { record: false });
  return { name: 'constraints', ok: check.ok, detail: [...check.ruleErrors, ...check.violations.filter(v => v.severity === 'error').map(formatViolation)] };
}

/**
 * The merge gate: the single answer to "can this agent merge its own code?"
 * @param {import('../../core/types.js').Ctx} ctx
 * @param {{ judge?: Record<string, number> | (() => Promise<Record<string, number>>), base?: string, pr?: boolean, visual?: boolean, strictMetrics?: boolean, onScore?: (score: Awaited<ReturnType<typeof runScore>>) => void }} [opts]  A judge callback sees the screenshots from this verification run.
 */
export async function runGate(ctx, opts = {}) {
  const started = Date.now();
  /** @type {{ name: string, ok: boolean, detail: string[], failed?: string[] }[]} */
  const parts = [];

  const sync = runSync(ctx, { check: true });
  parts.push({ name: 'adapters', ok: sync.ok, detail: [...sync.drift, ...sync.conflicts, ...sync.errors].map((d) => `drift: ${d}`) });

  parts.push(constraintPart(ctx));

  const verify = await runVerify(ctx, { record: false, ...(opts.pr ? { stage: /** @type {const} */ ('pr') } : {}) });
  parts.push({
    name: 'verify',
    ok: verify.ok,
    failed: verify.results.filter((r) => !r.ok).map((r) => r.name),
    detail: verify.configured
      ? [
          ...verify.results.filter((r) => !r.ok).map((r) => `FAIL ${r.name}\n${r.output}`),
          ...(verify.deferred?.length ? [`deferred to the merge gate (it runs them before this lands): ${verify.deferred.map((d) => `${d.name} (${d.why})`).join(', ')}`] : []),
          ...(verify.prOnly.length ? [`left to the PR gate (wololo gate --pr): ${verify.prOnly.join(', ')}`] : []),
          ...verify.skipped.map((s) => `skipped ${s.name}: ${s.why}`),
          ...verify.results.filter((r) => r.cached).map((r) => `${r.name}: passed on this same tree at ${r.cached}, not run again`),
        ]
      : ['no verify steps configured'],
  });

  if (existsSync(wololoPath(ctx.root, 'rubric.json'))) {
    const judge = typeof opts.judge === 'function' ? await opts.judge() : opts.judge;
    const score = await runScore(ctx, { verified: verify, judge, record: false, strictMetrics: opts.strictMetrics });
    opts.onScore?.(score);
    const pendingBlocks = ctx.config.gate.requireJudgment && score.pending.length > 0;
    const ok = !score.empty && score.total >= ctx.config.gate.minScore && !pendingBlocks;
    parts.push({
      name: 'rubric',
      ok,
      detail: ok ? [] : [`score ${score.total} < ${ctx.config.gate.minScore}${pendingBlocks ? ` or pending judgment: ${score.pending.join(', ')}` : ''}${score.weakest ? ` (weakest: ${score.weakest.id})` : ''}`],
    });
  }

  // the project's own checks must be in the gate: a gate that skips the test suite proves nothing
  // (a parallel worker's branch may predate them; the main process adopts them on the merged result)
  if (!process.env.WOLOLO_WORKER) parts.push(coverage(ctx));

  // a step that changes what people see is not verified until something opens the app and looks
  if (opts.visual && !allSteps(ctx).some((s) => s.app)) parts.push({ name: 'looked', ok: false, detail: ['This step changes what people see, but no verify step opens the app to look at it. Add one: wololo verify adopt (when the app can be detected), or a step like {"name": "app", "app": {"start": "<run the app>", "url": "<page>"}} ({"window": "<title>"} for a desktop app or game; neither for a CLI).'] });

  // the gate's own code: an agent that edits the installed wololo to pass proves nothing
  const self = selfPart(ctx.root);
  if (self) parts.push(self);

  // checks may grow with the project; a weaker gate passes nothing until a human accepts it
  const r = ratchet(ctx, { base: opts.base });
  const accept = 'a human reads and accepts it: wololo verify approve, then --yes (or the TUI: Health → a)';
  parts.push({
    name: 'ratchet',
    ok: r.ok,
    detail: [
      ...(r.ok ? [] : [...r.weakened, `Verification only grows. If this weakening is intended, ${accept}. Otherwise put the checks back.`]),
      ...(r.inherited.length ? [`main already had these weakenings before this step (not this step's; the lock stays until ${accept}):`, ...r.inherited.map((w) => `  ${w}`)] : []),
    ],
  });

  const ok = parts.every((p) => p.ok);
  // which tests and lines failed, not just which part: a flaky test seen once is otherwise unfindable
  const failures = Object.fromEntries(parts.filter((p) => !p.ok).map((p) => [p.name, failureLines(p.detail)]));
  // how long each check took and which were reused: what tells a slow gate from a repeated one
  const steps = Object.fromEntries(verify.results.map((r) => [r.name, r.cached ? 'cached' : r.ms]));
  recordEvent(ctx.root, { type: 'gate', ok, failed: parts.filter((p) => !p.ok).map((p) => p.name), failures, ms: Date.now() - started, stage: process.env.WOLOLO_STAGE, steps });
  return { ok, parts };
}

/**
 * The lines that name what failed (test runners' ✖ / not ok / FAIL, errors), at most 8.
 * @param {string[]} detail
 */
export function failureLines(detail) {
  const lines = detail.flatMap((d) => d.split('\n')).map((l) => l.trim());
  const named = lines.filter((l) => /^(✖|not ok\b|FAIL\b|×|--- FAIL)|\b\w*Error\b|AssertionError/.test(l));
  return [...new Set(named.length ? named : lines.filter(Boolean))].slice(0, 8).map((l) => l.slice(0, 200));
}

/** @type {import('../../core/types.js').Command[]} */
export const commands = [
  {
    name: 'gate',
    summary: 'Merge gate: adapters in sync + constraints + verify + rubric. Exit 0 means the agent may merge.',
    options: {
      judge: { type: 'string[]', description: 'Judgment scores for rubric criteria, e.g. --judge ux=0.8' },
      pr: { type: 'boolean', description: 'The PR gate: also run the review checks (verify steps marked when: pr)' },
    },
    async run(input, ctx) {
      /** @type {Record<string, number>} */
      const judge = Object.fromEntries((input.judge ?? []).map((/** @type {string} */ p) => [p.split('=')[0], Number(p.split('=')[1])]));
      const r = await runGate(ctx, { judge, pr: !!input.pr });
      return {
        ok: r.ok,
        summary: r.ok ? 'gate: PASS, safe to merge' : `gate: BLOCKED by ${r.parts.filter((p) => !p.ok).map((p) => p.name).join(', ')}`,
        details: r.parts.flatMap((p) => [`${p.ok ? 'PASS' : 'FAIL'} ${p.name}`, ...p.detail.map((d) => `    ${d.replace(/\n/g, '\n    ')}`)]),
        data: r,
      };
    },
  },
];
