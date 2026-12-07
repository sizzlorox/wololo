import { availableParallelism, constants, setPriority } from 'node:os';
import { spawnSync } from './proc.js';

/**
 * The core-set mask for `cpus` cores (default: a sixth of the machine), at least 1, at most all.
 * A third (8 of 24) still left a person's games starving.
 * @param {number | undefined} cpus @param {number} [total]
 */
export function cpuMask(cpus, total = availableParallelism()) {
  const n = Math.min(total, Math.max(1, cpus ?? Math.floor(total / 6)));
  return 2 ** n - 1;
}

/**
 * What agents are told about the cores they share: the OS still reports the whole machine, so a sim
 * sized from os.cpus() runs 20 jobs on 4 cores and outlives the agent's time limit.
 * @param {number | undefined} cpus @param {number} [total]
 */
export function coresRule(cpus, total = availableParallelism()) {
  // inside the capped run the OS reports the capped cores: the run's own count, passed down, is the truth
  const n = Number(process.env.WOLOLO_CPUS) || Math.log2(cpuMask(cpus, total) + 1);
  return [`You and everything you start share ${n} CPU cores (the OS may report more; the rest are the person's). Size parallel work to that (--jobs ${n}, --maxWorkers ${n}) and keep long runs (sims, sweeps, fuzzing) to a few minutes while iterating: fewer seeds or years, then one full run at the end.`];
}

/**
 * Run a process below normal priority on a capped set of cores. Processes it starts afterwards
 * inherit both, so throttling the autopilot covers every agent, gate, test run and sim under it:
 * the person's own apps keep the machine. Best effort: where the OS refuses, nothing changes.
 * ponytail: core sets on Windows and Linux (taskset) only; macOS has no affinity, priority still applies.
 * @param {number} pid @param {number | undefined} cpus
 */
export function throttle(pid, cpus) {
  try {
    setPriority(pid, constants.priority.PRIORITY_BELOW_NORMAL);
  } catch {
    // not allowed here
  }
  const mask = cpuMask(cpus);
  // what it starts inherits the cap and would recompute a share of the capped cores: hand down the count
  if (pid === process.pid) process.env.WOLOLO_CPUS = String(Math.log2(mask + 1));
  if (process.platform === 'win32') spawnSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).ProcessorAffinity = [IntPtr]${mask}`], { stdio: 'ignore' });
  else if (process.platform === 'linux') spawnSync('taskset', ['-p', mask.toString(16), String(pid)], { stdio: 'ignore' });
}
