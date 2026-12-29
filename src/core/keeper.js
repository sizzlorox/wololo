// Keeps a run's core cap on everything under it, from a process of its own: the run blocks on
// synchronous checks, and a timer in it could not fire while a Playwright GPU process used 10 cores.
// node keeper.js <pid> <cpus> <ms> [dir...]  — exits when <pid> is gone.
// node keeper.js --launch …  starts the keeper and exits at once, printing its pid: the keeper then has no
// living parent, so stopping the run with taskkill /T (which walks parent links) cannot take it down too.
import { fileURLToPath } from 'node:url';
import { spawn } from './proc.js';
import { enforce, sweep } from './throttle.js';

if (process.argv[2] === '--launch') {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...process.argv.slice(3)], { stdio: 'ignore', detached: true, windowsHide: true });
  child.unref();
  process.stdout.write(String(child.pid));
  process.exit(0);
}

const [pid, cpus, ms, ...dirs] = process.argv.slice(2);
/** every process seen as the run's: pid -> start time. When the run is gone, what is still alive is killed. */
const seen = new Map();
const alive = () => {
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch {
    return false;
  }
};
const tick = () => {
  if (!alive()) {
    // a stopped or reaped run left its sims, gates and browsers running unwatched (v-sim-v2, 2026-12-20)
    sweep(seen, dirs, process.env.WOLOLO_KEEPER_LOG);
    process.exit(0);
  }
  // and a memory ceiling per process (startKeeper passes it): a leak dies, not the person's machine
  const live = enforce(Number(pid), Number(cpus) || undefined, dirs, { maxMB: Number(process.env.WOLOLO_KEEPER_MAX_MB) || undefined, minFreeMB: Number(process.env.WOLOLO_KEEPER_MIN_FREE_MB) || undefined, log: process.env.WOLOLO_KEEPER_LOG });
  // ponytail: never pruned; a few ints per process the run ever started, fine for a day-long run
  for (const p of live) seen.set(p.pid, p.created);
};
tick();
setInterval(tick, Number(ms) || 10_000);
