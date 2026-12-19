import { availableParallelism, constants, setPriority } from 'node:os';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from './proc.js';

/**
 * The core-set mask for `cpus` cores (default: a sixth of the machine), at least 1, at most all.
 * A third (8 of 24) still left a person's games starving.
 * @param {number | undefined} cpus @param {number} [total]
 */
export function cpuMask(cpus, total = availableParallelism()) {
  const n = Math.min(total, Math.max(1, cpus ?? Math.floor(total / 6)));
  return 2 ** n - 1;
}

/** A process's core-set mask (Windows), or undefined where it cannot be read. @param {number} pid */
export function affinityOf(pid) {
  if (process.platform !== 'win32') return undefined;
  const out = spawnSync('powershell', ['-NoProfile', '-Command', `try { (Get-Process -Id ${pid} -ErrorAction Stop).ProcessorAffinity.ToInt64() } catch {}`], { encoding: 'utf8' }).stdout?.trim();
  return out ? Number(out) : undefined;
}

/**
 * What agents are told about the cores they share: the OS still reports the whole machine, so a sim
 * sized from os.cpus() runs 20 jobs on 4 cores and outlives the agent's time limit.
 * @param {number | undefined} cpus @param {number} [total]
 */
export function coresRule(cpus, total = availableParallelism()) {
  // inside the capped run the OS reports the capped cores: the run's own count, passed down, is the truth
  const n = Number(process.env.WOLOLO_CPUS) || Math.log2(cpuMask(cpus, total) + 1);
  return [`You and everything you start share ${n} CPU cores (the OS may report more; the rest are the person's). Size parallel work to that (--jobs ${n}, --maxWorkers ${n}) and keep long runs (sims, sweeps, fuzzing) to a few minutes while iterating: fewer seeds or years, then one full run at the end. Never generate artificial load here (CPU or memory burners, busy loops, saturating cores) for any reason, including reproducing a failure "under load": inject the delay into the test instead.`];
}

/** Chromium-family browsers, by process name: their core set is never changed once running. */
const BROWSER_NAMES = 'chrome|chromium|msedge|brave|opera|vivaldi|headless';

/**
 * Put the cap back on everything under `pid` and anything running from `dirs` (Git Bash breaks the
 * parent chain): Chromium starts its children with a fresh core set, and one Playwright child ran on
 * all 24 cores under a capped run. Call it periodically; one PowerShell call, Windows only (elsewhere
 * children keep the inherited set).
 * Any one of them past `maxMB` of memory is killed (with what it started) and logged as a JSON line
 * to `log`: a leaking browser grew without bound twice in a day in v-sim-v2 (5.5 GB at +67 MB/s in a
 * gate's own check; 9 GB in a bench script an agent ran) until a person noticed.
 * @param {number} pid @param {number | undefined} cpus @param {string[]} dirs
 * @param {{ maxMB?: number, log?: string }} [limit]
 */
export function enforce(pid, cpus, dirs, limit = {}) {
  if (process.platform !== 'win32') return;
  const n = cpus ?? (Number(process.env.WOLOLO_CPUS) || Math.log2(cpuMask(undefined) + 1));
  const mask = 2 ** n - 1;
  const quoted = dirs.map((d) => `'${d.replace(/\\/g, '/').toLowerCase().replace(/'/g, "''")}'`).join(',');
  const script = [
    '$all = Get-CimInstance Win32_Process; $kids = @{}',
    'foreach ($p in $all) { $k = [int]$p.ParentProcessId; if (-not $kids[$k]) { $kids[$k] = @() }; $kids[$k] += [int]$p.ProcessId }',
    // Follow our tree and worktrees. Only use the inherited cap as a hint for
    // orphans left by Git Bash. Other live runs can share the same cap.
    '$live = @{}; foreach ($p in $all) { $live[[int]$p.ProcessId] = $true }',
    `$q = @(${pid}); foreach ($p in $all) { if ($live[[int]$p.ParentProcessId]) { continue }; try { $g = Get-Process -Id $p.ProcessId -ErrorAction Stop; if ($g.ProcessorAffinity.ToInt64() -eq ${mask} -and $g.PriorityClass -in 'BelowNormal','Idle') { $q += $g.Id } } catch {} }`,
    `$dirs = @(${quoted}); foreach ($p in $all) { $c = "$($p.CommandLine)".Replace('\\', '/').ToLower(); foreach ($d in $dirs) { if ($d -and $c.Contains($d)) { $q += [int]$p.ProcessId } } }`,
    '$ids = @(); while ($q.Count) { $x = $q[0]; $q = @($q | Select-Object -Skip 1); if ($ids -contains $x) { continue }; $ids += $x; if ($kids[$x]) { $q += $kids[$x] } }',
    // only tighten: a process already held to fewer cores (a test, a person's own choice) is left alone.
    // A browser only gets lowered priority: changing a running Chromium's core set made it leak (~70 MB/s,
    // 35 GB in one v-sim-v2 app check, until the machine ran out of memory).
    ...(limit.maxMB && limit.log
      ? [
          `foreach ($i in ($ids | Select-Object -Unique)) { if ($i -eq ${pid}) { continue }; try { $g = Get-Process -Id $i -ErrorAction Stop; if ($g.WorkingSet64 -gt ${Math.round(limit.maxMB)}MB) { $c = "$(($all | Where-Object ProcessId -eq $i).CommandLine)"; taskkill /PID $i /T /F | Out-Null; Add-Content -LiteralPath '${limit.log.replace(/'/g, "''")}' -Value (@{ at = (Get-Date).ToString('o'); pid = $i; name = $g.ProcessName; mb = [int]($g.WorkingSet64 / 1MB); limitMB = ${Math.round(limit.maxMB)}; command = $c.Substring(0, [Math]::Min(300, $c.Length)) } | ConvertTo-Json -Compress) } } catch {} }`,
        ]
      : []),
    `foreach ($i in ($ids | Select-Object -Unique)) { if ($i -eq ${pid}) { continue }; try { $g = Get-Process -Id $i -ErrorAction Stop; if ($g.ProcessName -match '${BROWSER_NAMES}') { if ($g.PriorityClass -notin 'BelowNormal','Idle') { $g.PriorityClass = 'BelowNormal' } } elseif (($g.ProcessorAffinity.ToInt64() -bor ${mask}) -ne ${mask}) { $g.ProcessorAffinity = [IntPtr]${mask}; $g.PriorityClass = 'BelowNormal' } } catch {} }`,
  ].join('\n');
  spawnSync('powershell', ['-NoProfile', '-Command', script], { stdio: 'ignore' });
}

/**
 * Start the cap keeper (keeper.js) for the run `pid`: it re-applies the cap every `ms` from its own
 * process and exits when the run is gone. Windows only (elsewhere children keep the inherited set).
 * @param {number} pid @param {number | undefined} cpus @param {string[]} dirs @param {number} [ms]
 * @param {{ maxMB?: number, log?: string }} [limit]  memory ceiling per process (see enforce)
 */
export function startKeeper(pid, cpus, dirs, ms = 10_000, limit = {}) {
  const n = cpus ?? (Number(process.env.WOLOLO_CPUS) || undefined);
  const file = fileURLToPath(new URL('./keeper.js', import.meta.url));
  // not in the run's folder: it outlives the run by up to `ms`, and a folder a process sits in cannot be
  // deleted on Windows (a bench run's temp folder failed with EPERM); a deleted one breaks its spawns
  const env = { ...process.env, ...(limit.maxMB ? { WOLOLO_KEEPER_MAX_MB: String(limit.maxMB) } : {}), ...(limit.log ? { WOLOLO_KEEPER_LOG: limit.log } : {}) };
  const child = spawn(process.execPath, [file, String(pid), String(n ?? ''), String(ms), ...dirs], { stdio: 'ignore', detached: true, cwd: dirname(file), env });
  child.unref();
  return child;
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
