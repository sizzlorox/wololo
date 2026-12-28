import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { running } from './app/turn.js';

const norm = (/** @type {string} */ s) => s.replace(/\\/g, '/').replace(/\/$/, '').toLowerCase();

/**
 * Mark a verify run of `root` as under way in `dir` (a run's shared state), for other processes to see.
 * @param {string} dir @param {string} root
 * @returns {() => void} call when the run ends
 */
export function markVerifying(dir, root) {
  const file = join(dir, 'verifying', String(process.pid));
  mkdirSync(join(dir, 'verifying'), { recursive: true });
  writeFileSync(file, root);
  return () => rmSync(file, { force: true });
}

/**
 * A running process is verifying `root`: every verify step has a time limit, so an agent waiting on
 * it is waiting, not stalled, however quiet the step is.
 * @param {string} dir @param {string} root
 */
export function verifying(dir, root) {
  try {
    return readdirSync(join(dir, 'verifying')).some((pid) => running(Number(pid)) && norm(readFileSync(join(dir, 'verifying', pid), 'utf8')) === norm(root));
  } catch {
    return false;
  }
}
