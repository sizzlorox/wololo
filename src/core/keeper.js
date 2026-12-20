// Keeps a run's core cap on everything under it, from a process of its own: the run blocks on
// synchronous checks, and a timer in it could not fire while a Playwright GPU process used 10 cores.
// node keeper.js <pid> <cpus> <ms> [dir...]  — exits when <pid> is gone.
import { enforce } from './throttle.js';

const [pid, cpus, ms, ...dirs] = process.argv.slice(2);
const alive = () => {
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch {
    return false;
  }
};
const tick = () => {
  if (!alive()) process.exit(0);
  // and a memory ceiling per process (startKeeper passes it): a leak dies, not the person's machine
  enforce(Number(pid), Number(cpus) || undefined, dirs, { maxMB: Number(process.env.WOLOLO_KEEPER_MAX_MB) || undefined, minFreeMB: Number(process.env.WOLOLO_KEEPER_MIN_FREE_MB) || undefined, log: process.env.WOLOLO_KEEPER_LOG });
};
tick();
setInterval(tick, Number(ms) || 10_000);
