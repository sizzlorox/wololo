import { availableParallelism, constants, setPriority } from 'node:os';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from './proc.js';
import { leftovers, memoryKills, runTree } from './run-tree.js';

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
 * @param {{ maxMB?: number, minFreeMB?: number, log?: string }} [limit]  minFreeMB: below this much free memory the run's biggest process is killed
 * @returns {import('./run-tree.js').Proc[]} the run's processes still alive (for sweep once the run ends)
 */
export function enforce(pid, cpus, dirs, limit = {}) {
  if (process.platform !== 'win32') return [];
  const n = cpus ?? (Number(process.env.WOLOLO_CPUS) || Math.log2(cpuMask(undefined) + 1));
  const mask = 2 ** n - 1;
  const snap = snapshot();
  if (!snap) return [];
  const { ours, killable } = runTree(snap.table, pid, dirs, mask);
  const kill = limit.log ? memoryKills(snap.table, killable, snap.freeMB, limit) : [];
  const lines = kill.map((p) => killLine(p, limit.log, { limitMB: limit.maxMB, freeMB: snap.freeMB }));
  // only tighten: a process already held to fewer cores (a test, a person's own choice) is left alone.
  // A browser only gets lowered priority: changing a running Chromium's core set made it leak (~70 MB/s,
  // 35 GB in one v-sim-v2 app check, until the machine ran out of memory).
  const killed = new Set(kill.map((p) => p.pid));
  const cap = [...ours].filter((id) => !killed.has(id));
  if (cap.length)
    lines.push(`foreach ($i in @(${cap.join(',')})) { try { $g = Get-Process -Id $i -ErrorAction Stop; if ($g.ProcessName -match '${BROWSER_NAMES}') { if ($g.PriorityClass -notin 'BelowNormal','Idle') { $g.PriorityClass = 'BelowNormal' } } elseif (($g.ProcessorAffinity.ToInt64() -bor ${mask}) -ne ${mask}) { $g.ProcessorAffinity = [IntPtr]${mask}; $g.PriorityClass = 'BelowNormal' } } catch {} }`);
  if (lines.length) spawnSync('powershell', ['-NoProfile', '-Command', lines.join('\n')], { stdio: 'ignore' });
  return snap.table.filter((p) => killable.has(p.pid) && !killed.has(p.pid));
}

/**
 * Kill what a finished run left running (see leftovers) and log each as a JSON line to `log`.
 * @param {Map<number, number>} seen pid -> start time of every process seen as the run's @param {string[]} dirs @param {string} [log]
 * @returns {import('./run-tree.js').Proc[]} what was killed
 */
export function sweep(seen, dirs, log) {
  if (process.platform !== 'win32') return [];
  const snap = snapshot();
  if (!snap) return [];
  const left = leftovers(snap.table, seen, dirs, process.pid);
  if (left.length) spawnSync('powershell', ['-NoProfile', '-Command', left.map((p) => killLine(p, log, { reason: 'run ended' })).join('\n')], { stdio: 'ignore' });
  return left;
}

/** taskkill for one process and what it started, plus its log line when there is a log. @param {import('./run-tree.js').Proc} p @param {string | undefined} log @param {object} why */
function killLine(p, log, why) {
  const kill = `taskkill /PID ${p.pid} /T /F 2>$null | Out-Null`;
  if (!log) return kill;
  const entry = JSON.stringify({ at: new Date().toISOString(), pid: p.pid, name: p.name, mb: p.mb, ...why, command: p.command.slice(0, 300) });
  return `${kill}; Add-Content -LiteralPath '${String(log).replace(/'/g, "''")}' -Value '${entry.replace(/'/g, "''")}'`;
}

/**
 * The process table and free memory, in one PowerShell call (Windows).
 * @returns {{ table: import('./run-tree.js').Proc[], freeMB: number } | undefined}
 */
function snapshot() {
  const script = [
    '$out = foreach ($p in Get-CimInstance Win32_Process) { $a = 0; $low = $false; try { $g = Get-Process -Id $p.ProcessId -ErrorAction Stop; $a = $g.ProcessorAffinity.ToInt64(); $low = $g.PriorityClass -in \'BelowNormal\',\'Idle\' } catch {}',
    '  [pscustomobject]@{ pid = [int]$p.ProcessId; ppid = [int]$p.ParentProcessId; created = $(if ($p.CreationDate) { [long]($p.CreationDate.ToUniversalTime() - [datetime]\'1970-01-01\').TotalMilliseconds } else { 0 }); name = "$($p.Name)"; command = "$($p.CommandLine)"; affinity = $a; low = $low; mb = [int]($p.WorkingSetSize / 1MB) } }',
    '@{ freeMB = [int]((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1KB); table = @($out) } | ConvertTo-Json -Compress -Depth 3',
  ].join('\n');
  const r = spawnSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return parseSnapshot(String(r.stdout));
}

/**
 * Windows PowerShell 5.1 leaves control characters raw in JSON strings: one process with one in its
 * command line made every snapshot unreadable, and the keeper silently capped and killed nothing.
 * @param {string} text @returns {{ table: import('./run-tree.js').Proc[], freeMB: number } | undefined}
 */
export function parseSnapshot(text) {
  try {
    // eslint-disable-next-line no-control-regex
    return JSON.parse(text.trim().replace(/[\u0000-\u001f]/g, ' '));
  } catch {
    return undefined;
  }
}

/**
 * Start the cap keeper (keeper.js) for the run `pid`: it re-applies the cap every `ms` from its own
 * process and exits when the run is gone. Windows only (elsewhere children keep the inherited set).
 * Returns the keeper's pid: it runs outside the run's process tree.
 * @param {number} pid @param {number | undefined} cpus @param {string[]} dirs @param {number} [ms]
 * @param {{ maxMB?: number, minFreeMB?: number, log?: string }} [limit]  memory ceilings (see enforce)
 */
export function startKeeper(pid, cpus, dirs, ms = 10_000, limit = {}) {
  const n = cpus ?? (Number(process.env.WOLOLO_CPUS) || undefined);
  const file = fileURLToPath(new URL('./keeper.js', import.meta.url));
  // not in the run's folder: it outlives the run by up to `ms`, and a folder a process sits in cannot be
  // deleted on Windows (a bench run's temp folder failed with EPERM); a deleted one breaks its spawns
  const env = { ...process.env, ...(limit.maxMB ? { WOLOLO_KEEPER_MAX_MB: String(limit.maxMB) } : {}), ...(limit.minFreeMB ? { WOLOLO_KEEPER_MIN_FREE_MB: String(limit.minFreeMB) } : {}), ...(limit.log ? { WOLOLO_KEEPER_LOG: limit.log } : {}) };
  const r = spawnSync(process.execPath, [file, '--launch', String(pid), String(n ?? ''), String(ms), ...dirs], { encoding: 'utf8', windowsHide: true, cwd: dirname(file), env });
  return Number(r.stdout?.trim()) || undefined;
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
