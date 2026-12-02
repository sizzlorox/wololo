import { spawn, spawnSync } from './proc.js';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, extname } from 'node:path';

/**
 * @typedef {object} ExecResult
 * @property {number} code
 * @property {string} stdout
 * @property {string} stderr
 * @property {number} ms
 * @property {boolean} timedOut
 * @property {number} [reaped]  processes it left running that were killed (run with reap)
 */

/**
 * Run a shell command, capturing output. Never inherits stdio, so it is safe inside the MCP server.
 * @param {string} command
 * @param {{ cwd: string, timeoutMs?: number, env?: NodeJS.ProcessEnv, input?: string }} opts
 * @returns {Promise<ExecResult>}
 */
export function sh(command, opts) {
  return spawnCapture(command, [], { ...opts, shell: true });
}

/**
 * Run argv without a shell (used for agent CLIs, where prompts must not be shell-interpreted).
 * @param {string[]} argv
 * @param {{ cwd: string, timeoutMs?: number, env?: NodeJS.ProcessEnv, input?: string, onData?: (chunk: string) => void, signal?: AbortSignal, reap?: boolean }} opts
 *   reap: when it ends, kill what it started that is still running (see reaper)
 * @returns {Promise<ExecResult>}
 */
export function run(argv, opts) {
  const resolved = process.platform === 'win32' ? resolveWindows(argv[0]) : [argv[0]];
  if (!resolved) {
    const stderr = `cannot run ${argv[0]} without a shell on Windows; set autopilot.command in wololo.config.json to the agent's .exe or [interpreter, script]`;
    return Promise.resolve({ code: 1, stdout: '', stderr, ms: 0, timedOut: false });
  }
  return spawnCapture(resolved[0], [...resolved.slice(1), ...argv.slice(1)], { ...opts, shell: false });
}

/**
 * Windows can't spawn npm/bun `.cmd` shims without a shell, and a shell would mangle prompts.
 * Resolve the shim to the interpreter + script it would run.
 * @param {string} file
 * @returns {string[] | null}
 */
function resolveWindows(file) {
  const ext = extname(file).toLowerCase();
  if (ext && !['.cmd', '.bat'].includes(ext)) return [file];
  // `where npm` lists the extensionless sh script npm installs beside npm.cmd first; Windows cannot spawn it.
  const found = ext ? file : spawnSync('where', [file], { encoding: 'utf8' }).stdout?.split(/\r?\n/).map((l) => l.trim()).find((l) => /\.(exe|com|cmd|bat)$/i.test(l));
  if (!found) return [file];
  if (!/\.(cmd|bat)$/i.test(found)) return [found];
  return fromCmdShim(readFileSync(found, 'utf8'), found);
}

/**
 * Parse an npm cmd-shim into the argv prefix it runs, or null for shims we don't recognise.
 * @param {string} text
 * @param {string} shimPath
 * @param {(p: string) => boolean} [exists]
 * @returns {string[] | null}
 */
export function fromCmdShim(text, shimPath, exists = existsSync) {
  const dir = dirname(shimPath.replaceAll('\\', '/')).replaceAll('/', '\\');
  /** @param {string} p */
  const expand = (p) => p.replace(/%~?dp0%?\\?/i, `${dir}\\`);
  const call = text.split(/\r?\n/).reverse().find((l) => l.includes('%*'));
  if (!call) return null;
  const quoted = [...call.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  const target = quoted.filter((q) => /%~?dp0/i.test(q)).pop();
  if (!target) return null;
  if (!quoted.some((q) => q === '%_prog%')) return /\.exe$/i.test(target) ? [expand(target)] : null;
  const progs = [...text.matchAll(/SET\s+"_prog=([^"]+)"/gi)].map((m) => m[1]);
  const local = progs.find((p) => /%~?dp0/i.test(p));
  const fallback = progs.find((p) => !/%~?dp0/i.test(p));
  const prog = local && exists(expand(local)) ? expand(local) : fallback;
  return prog ? [prog, expand(target)] : null;
}

/**
 * @param {string} file
 * @param {string[]} args
 * @param {{ cwd: string, timeoutMs?: number, env?: NodeJS.ProcessEnv, input?: string, shell: boolean, onData?: (chunk: string) => void, signal?: AbortSignal, reap?: boolean }} opts
 * @returns {Promise<ExecResult>}
 */
function spawnCapture(file, args, opts) {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(file, args, {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      shell: opts.shell,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const watch = opts.reap ? reaper(child.pid) : undefined;
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          watch?.sample(); // what is under it now, before the tree goes
          killTree(child.pid);
        }, opts.timeoutMs)
      : undefined;
    // An abort (e.g. a stalled agent) kills the whole tree, like a timeout.
    opts.signal?.addEventListener('abort', () => killTree(child.pid), { once: true });
    child.stdout.on('data', (d) => {
      stdout += d;
      opts.onData?.(String(d));
    });
    child.stderr.on('data', (d) => {
      stderr += d;
      opts.onData?.(String(d));
    });
    child.on('error', (err) => {
      stderr += String(err.message);
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      const reaped = watch?.reap() ?? 0;
      resolve({ code: code ?? 1, stdout, stderr, ms: Date.now() - started, timedOut, ...(reaped ? { reaped } : {}) });
    });
    child.stdin.end(opts.input ?? '');
  });
}

/**
 * Every process: id, parent, when it started (so a reused id is not mistaken for the old process)
 * and its command line.
 * @returns {{ pid: number, ppid: number, started: string, cmd: string }[]}
 */
export function processes() {
  const win = process.platform === 'win32';
  const out = win
    ? spawnSync('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | % { "$($_.ProcessId) $($_.ParentProcessId) $($_.CreationDate.Ticks) $($_.CommandLine)" }'], { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 }).stdout
    : spawnSync('ps', ['-A', '-ww', '-o', 'pid=,ppid=,lstart=,args='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).stdout;
  // lstart is five words (Wed Dec  2 20:00:00 2026); the ticks one
  const startWords = win ? 1 : 5;
  return (out ?? '').split('\n').flatMap((line) => {
    const [p, pp, ...rest] = line.trim().split(/\s+/);
    return Number(p) ? [{ pid: Number(p), ppid: Number(pp), started: rest.slice(0, startWords).join(' '), cmd: rest.slice(startWords).join(' ') }] : [];
  });
}

/**
 * Stop processes started from `dir` (their command line names it) whose parent is gone: work an
 * agent or a killed run left behind. Only for folders wololo owns (a step's worktree): it never
 * judges whose a process in the person's own checkout is. Kills each orphan with what it started.
 * @param {string} dir
 * @returns {number} how many orphans were stopped
 */
export function reapOrphans(dir) {
  const norm = (/** @type {string} */ s) => s.replace(/\\/g, '/').toLowerCase();
  const here = norm(dir).replace(/\/$/, '');
  const list = processes();
  const pids = new Set(list.map((p) => p.pid));
  const orphans = list.filter((p) => p.pid !== process.pid && !pids.has(p.ppid) && norm(p.cmd).includes(here));
  for (const p of orphans) killTree(p.pid);
  return orphans.length;
}

/** A process and everything under it, from a processes() list. @param {number} pid @param {ReturnType<typeof processes>} list */
export function descendants(pid, list) {
  /** @type {Map<number, number[]>} */
  const kids = new Map();
  for (const p of list) kids.set(p.ppid, [...(kids.get(p.ppid) ?? []), p.pid]);
  const all = [pid];
  for (let i = 0; i < all.length; i++) all.push(...(kids.get(all[i]) ?? []).filter((k) => !all.includes(k)));
  return all;
}

/** @param {number} pid */
function killOne(pid) {
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  else
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // already gone
    }
}

/**
 * Kill a process and everything it spawned (agents run compilers, dev servers, sub-agents).
 * @param {number | undefined} pid
 */
export function killTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') return killOne(pid);
  for (const p of descendants(pid, processes())) killOne(p);
}

/**
 * Watch what a process spawns, to kill what outlives it: an agent that started a test run in the
 * background and then ended (or was cut off) left 96 vitest workers running in v-sim-v2.
 * ponytail: sampled every 30s, so something started and orphaned between samples is missed.
 * @param {number | undefined} pid
 */
export function reaper(pid) {
  /** @type {Map<number, string>} */
  const seen = new Map();
  const sample = () => {
    if (!pid) return;
    const list = processes();
    const by = new Map(list.map((p) => [p.pid, p]));
    for (const d of descendants(pid, list)) if (d !== pid) seen.set(d, by.get(d)?.started ?? '');
  };
  const timer = setInterval(sample, 30_000);
  timer.unref();
  return {
    sample,
    /** Kill each process seen under it that is still running (the same process: same start time). @returns {number} how many */
    reap() {
      clearInterval(timer);
      if (!seen.size) return 0; // nothing seen under it: no need to list every process again
      const alive = new Map(processes().map((p) => [p.pid, p.started]));
      const left = [...seen].filter(([p, started]) => alive.get(p) === started);
      for (const [p] of left) killOne(p);
      return left.length;
    },
  };
}

/**
 * @param {string} bin
 */
export function onPath(bin) {
  const probe = process.platform === 'win32' ? 'where' : 'which';
  return spawnSync(probe, [bin], { stdio: 'ignore' }).status === 0;
}

/**
 * Split a command string into argv (handles simple quotes). Used for the configured `bin`.
 * @param {string} command
 */
export function splitCommand(command) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(command))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}
