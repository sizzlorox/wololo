import { onPath } from '../../core/exec.js';
import { git } from '../../core/git.js';
import { listRepos, repoDir } from '../../core/repos.js';
import { runAppCheck } from '../verify/app/index.js';
import { allSteps } from '../verify/command.js';
import { agentArgv } from './argv.js';

/**
 * Why a run cannot start, checked before it is launched: a run that stops at once in the
 * background (the TUI's "new goal") looks like nothing happened.
 * @param {string} root
 * @param {import('../../core/config.js').Config} config
 * @param {string} agent
 * @returns {string | undefined} why not, and what to do
 */
export function startBlocker(root, config, agent) {
  const bin = config.autopilot.command?.length ? undefined : agentArgv(config, agent, '')[0];
  if (bin && !onPath(bin)) {
    return `not started: autopilot agent "${agent}" runs \`${bin}\`, which was not found on PATH. Install it, pass --agent <harness>, or set autopilot.agent / autopilot.command in wololo.config.json`;
  }
  // the work lands on a branch made from the current commit: with none, there is nothing to branch from
  const repos = listRepos(root);
  if (!repos.length) return 'not started: this folder is not a git repo, and autopilot builds on a branch. Run git init, commit what is there (git add -A && git commit -m "Initial commit"), then start again';
  const unborn = repos.filter((r) => git(repoDir(root, r), ['rev-parse', '--verify', '--quiet', 'HEAD']).status !== 0);
  if (unborn.length) {
    const which = unborn.includes('.') ? 'this repo has' : `${unborn.join(', ')} ${unborn.length > 1 ? 'have' : 'has'}`;
    return `not started: ${which} no commits yet, so there is no branch to build on. Commit what is there first (git add -A && git commit -m "Initial commit"), then start again`;
  }
  return undefined;
}

/**
 * Open every app step once before the first builder: an app that does not open, errors, lands on an
 * error page or lacks its expected element fails every visual step's gate after the work is done, and
 * fixers cannot fix seed data they never see. Better said up front, while a person is there.
 * @param {import('../../core/types.js').Ctx} ctx
 * @param {(msg: string) => void} log
 * @returns {Promise<{ name: string, why: string }[]>} the app steps that fail, with what they said
 */
export async function failingApps(ctx, log) {
  const failed = [];
  for (const step of allSteps(ctx).filter((s) => s.app)) {
    const app = /** @type {import('../verify/app/index.js').AppCheck} */ (step.app);
    if (app.url && !app.expect) log(`warning: app step ${step.name} has no expect: any page passes it, an error page too. Set one: an element the screen must show`);
    const r = await runAppCheck(app, { cwd: step.cwd, root: ctx.root, name: step.name });
    if (!r.ok) failed.push({ name: step.name, why: r.problems.join('\n    ') });
  }
  return failed;
}

/**
 * @param {import('../../core/types.js').Ctx} ctx
 * @param {{ name: string, why: string }[]} failed
 * @returns {string | undefined} why the run must not start
 */
export function appBlocker(ctx, failed) {
  if (!failed.length) return undefined;
  return [
    'not started: an app step fails before anything is built, so every step that changes what people see would fail the gate:',
    ...failed.map((f) => `  ${f.name}: ${f.why}`),
    `Fix the local stack (seed data, env, the dev server) or the step, check it with ${ctx.config.bin} verify --step "<name>", then start again. Or start with --fix-app: agents repair it as the first step.`,
  ].join('\n');
}
