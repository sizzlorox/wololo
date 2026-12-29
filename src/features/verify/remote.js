import { gitOut } from '../../core/git.js';

/**
 * A verify step's command, sent to another machine when this one is set up for it: WOLOLO_REMOTE is a
 * command prefix that runs what follows on the committed tree of the current repo (a LAN worker, a CI
 * box), WOLOLO_REMOTE_STEPS names the steps to send. Where a check runs is the machine's choice, not
 * the project's: the check itself is unchanged. Only a committed tree goes (the remote sees commits, not
 * the working copy), and never from an agent, which could point its own checks at a runner that lies.
 * @param {{ name: string, cwd: string }} step @param {string} cmd
 */
export function remoteCommand(step, cmd) {
  const prefix = process.env.WOLOLO_REMOTE;
  const names = (process.env.WOLOLO_REMOTE_STEPS ?? '').split(',').map((s) => s.trim());
  if (!prefix || process.env.WOLOLO_AGENT || !names.includes(step.name)) return cmd;
  if (gitOut(step.cwd, ['status', '--porcelain'])) return cmd;
  return `${prefix} ${cmd}`;
}
