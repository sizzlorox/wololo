// Test-only preload. Keep real process discovery and parentage, but advance the
// reported CPU time of marked sleeping children instead of consuming a core.
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { mock } from 'node:test';

const original = cp.spawnSync;
let sample = 0;
mock.method(cp, 'spawnSync', (/** @type {string} */ command, /** @type {string[]} */ args, /** @type {any} */ options) => {
  const result = original(command, args, options);
  const win = command === 'powershell' && args.some(a => a.includes('Get-CimInstance Win32_Process'));
  if ((!win && command !== 'ps') || typeof result.stdout !== 'string') return result;
  const seconds = ++sample;
  result.stdout = result.stdout.replace(/^(\s*\d+\s+\d+\s+)\S+(?=.*wololo-simulated-cpu)/gm,
    (_, prefix) => prefix + (win ? seconds * 1e7 : seconds));
  return result;
});
syncBuiltinESMExports();
