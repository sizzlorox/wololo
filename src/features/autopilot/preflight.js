import { onPath } from '../../core/exec.js';
import { git } from '../../core/git.js';
import { listRepos, repoDir } from '../../core/repos.js';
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
