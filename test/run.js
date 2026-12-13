import { spawnSync } from 'node:child_process';
import { availableParallelism } from 'node:os';

// Each suite can start its own CLI, browser and watchdog. Respect inherited affinity.
const workers = Math.min(4, availableParallelism());
const result = spawnSync(process.execPath, [
  '--test', `--test-concurrency=${workers}`, '--test-reporter=dot',
  'test/**/*.test.js', ...process.argv.slice(2),
], { stdio: 'inherit', windowsHide: true });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
