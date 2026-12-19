import { randomUUID } from 'node:crypto';
import { readJson, writeJson } from '../../core/files.js';
import { statePath } from '../../core/state.js';
import { alive } from '../watch/view.js';

/** @param {string} root @param {string} branch */
export function stopClimb(root, branch) {
  writeJson(statePath(root, 'hillclimb-stop.json'), branch);
}

/** @param {string} root @param {string} branch */
const stopping = (root, branch) => readJson(statePath(root, 'hillclimb-stop.json'), '') === branch;

/** @param {string} root */
export function climbStatus(root) {
  const saved = readJson(statePath(root, 'hillclimb.json'), /** @type {any} */ (null));
  if (!saved?.running) return saved;
  if (!alive(saved.pid)) return { ...saved, running: false, phase: 'Interrupted during ' + saved.phase };
  return { ...saved, stopping: stopping(root, saved.branch) };
}

/** @param {string} root */
export function beginClimb(root) {
  if (climbStatus(root)?.running) throw new Error('Hillclimb already running');
  const branch = 'hillclimb/' + randomUUID();
  /** @param {string} phase @param {boolean} [running] */
  function update(phase, running = true) {
    writeJson(statePath(root, 'hillclimb.json'), { branch, pid: process.pid, phase, running });
  }
  update('Checking checkout');
  return { branch, update, stopping: () => stopping(root, branch) };
}
