import { ownRepo } from './git.js';
import { spawn, spawnSync } from './proc.js';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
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
 * @param {{ cwd: string, timeoutMs?: number, env?: NodeJS.ProcessEnv, input?: string, onData?: (chunk: string) => void, signal?: AbortSignal, reap?: boolean | string }} opts
 *   reap: when it ends, kill what it started that is still running (see reaper); a path also records it there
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
 * @param {{ cwd: string, timeoutMs?: number, env?: NodeJS.ProcessEnv, input?: string, shell: boolean, onData?: (chunk: string) => void, signal?: AbortSignal, reap?: boolean | string }} opts
 * @returns {Promise<ExecResult>}
 */
function spawnCapture(file, args, opts) {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(file, args, {
      cwd: opts.cwd,
      env: { ...ownRepo(process.env), ...opts.env },
      shell: opts.shell,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const watch = opts.reap ? reaper(child.pid, typeof opts.reap === 'string' ? opts.reap : undefined) : undefined;
    if (opts.reap && child.pid) stopOnTerminate(child.pid);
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
      if (child.pid) stopping.delete(child.pid);
      const reaped = watch?.reap() ?? 0;
      resolve({ code: code ?? 1, stdout, stderr, ms: Date.now() - started, timedOut, ...(reaped ? { reaped } : {}) });
    });
    // a child that exits without reading its input (an agent that fails at startup) closes the pipe:
    // its exit code and stderr say what happened, an unhandled EPIPE would kill this process instead
    child.stdin.on('error', () => {});
    child.stdin.end(opts.input ?? '');
  });
}

/** Reaped runs still going: a process told to stop takes them with it instead of orphaning them. */
const stopping = new Set();
let terminateHooked = false;

/** @param {number} pid */
function stopOnTerminate(pid) {
  stopping.add(pid);
  if (terminateHooked) return;
  terminateHooked = true;
  for (const [signal, code] of /** @type {const} */ ([['SIGTERM', 143], ['SIGHUP', 129]])) {
    process.once(signal, () => {
      for (const p of stopping) killTree(p);
      process.exit(code);
    });
  }
}

/**
 * Every process: id, parent, cpu seconds used, when it started (so a reused id is not mistaken for
 * the old process) and its command line.
 * @returns {{ pid: number, ppid: number, cpu: number, started: string, cmd: string }[]}
 */
export function processes() {
  const win = process.platform === 'win32';
  const probe = win
    ? spawnSync('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | % { "$($_.ProcessId) $($_.ParentProcessId) $($_.KernelModeTime + $_.UserModeTime) $($_.CreationDate.Ticks) $($_.CommandLine)" }'], { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 })
    : spawnSync('ps', ['-A', '-ww', '-o', 'pid=,ppid=,time=,lstart=,args='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  // The measurement process is itself a child. Its startup time is not agent progress.
  const out = probe.stdout;
  // lstart is five words (Wed Dec  2 20:00:00 2026); the ticks one
  const startWords = win ? 1 : 5;
  // windows: 100ns units; ps: [[dd-]hh:]mm:ss
  const seconds = (/** @type {string} */ t) => (win ? Number(t) / 1e7 : t.split(/[-:]/).map(Number).reduce((s, n, i, a) => s + n * [86400, 3600, 60, 1].slice(-a.length)[i], 0)) || 0;
  return (out ?? '').split('\n').flatMap((line) => {
    const [p, pp, cpu, ...rest] = line.trim().split(/\s+/);
    if (Number(p) === probe.pid) return [];
    return Number(p) ? [{ pid: Number(p), ppid: Number(pp), cpu: seconds(cpu ?? ''), started: rest.slice(0, startWords).join(' '), cmd: rest.slice(startWords).join(' ') }] : [];
  });
}

/**
 * CPU seconds used so far by what this process started and, in a folder wololo owns (`owned`: a
 * step's worktree), by anything running from `dir` and what that started: through Git Bash a test
 * run or sim loses its parent chain. A rising total means an agent waiting on it is not stalled.
 * @param {string} dir @param {boolean} owned
 */
export function busyTime(dir, owned) {
  const norm = (/** @type {string} */ s) => s.replace(/\\/g, '/').toLowerCase();
  const here = norm(dir).replace(/\/$/, '');
  const list = processes();
  const roots = [process.pid, ...(owned ? list.filter((p) => norm(p.cmd).includes(here)).map((p) => p.pid) : [])];
  const pids = new Set(roots.flatMap((r) => descendants(r, list)));
  pids.delete(process.pid);
  return list.reduce((s, p) => s + (pids.has(p.pid) ? p.cpu : 0), 0);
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
  const by = new Map(list.map((p) => [p.pid, p]));
  const mine = new Set(descendants(process.pid, list));
  // an orphan root counts when anything in its tree runs from dir: through Git Bash the root is
  // `bash … npx vite preview`, and only the node under it names the worktree. Never a tree this process
  // is in: Git Bash's own shells look parentless too, and one of them may be our ancestor.
  const orphans = list.filter((p) => {
    if (p.pid <= 1 || mine.has(p.pid)) return false;
    // Unix reparents orphans to init. A launch service can also have PID 1 as parent.
    const adopted = process.platform !== 'win32' && p.ppid === 1;
    if (!adopted && pids.has(p.ppid)) return false;
    if (adopted && !norm(p.cmd).includes(here) && !/^(?:\S*\/)?(?:node|bash|sh|zsh)\s/.test(p.cmd)) return false;
    const tree = descendants(p.pid, list);
    return !tree.includes(process.pid) && tree.some((d) => norm(by.get(d)?.cmd ?? '').includes(here));
  });
  for (const p of orphans) killTree(p.pid);
  return orphans.length;
}

/** A process and everything under it, from a processes() list. @param {number} pid @param {ReturnType<typeof processes>} list */
export function descendants(pid, list) {
  const starts = new Map(list.map(p => [p.pid, p.started]));
  /** @type {Map<number, number[]>} */
  const kids = new Map();
  for (const p of list) {
    // Windows retains the original parent ID even after reuse. Creation ticks
    // exceed Number's exact range. Unix lstart strings are not numeric ticks.
    const parent = starts.get(p.ppid);
    if (parent && /^\d+$/.test(parent) && /^\d+$/.test(p.started) && BigInt(parent) > BigInt(p.started)) continue;
    kids.set(p.ppid, [...(kids.get(p.ppid) ?? []), p.pid]);
  }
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
 * @param {string} [file]  also kept here (pid → start time), so a run killed before reap() leaves the
 *   list behind for reapRecorded(); several agents may share one file
 */
export function reaper(pid, file) {
  /** @type {Map<number, string>} */
  const seen = new Map();
  /** @param {(all: Record<string, string>) => void} change */
  const record = (change) => {
    if (!file) return;
    const all = readRecord(file);
    change(all);
    try {
      writeFileSync(file, JSON.stringify(all));
    } catch {
      // a record, not a reason to stop an agent
    }
  };
  const sample = () => {
    if (!pid) return;
    const list = processes();
    const by = new Map(list.map((p) => [p.pid, p]));
    if (!by.has(pid)) return;
    for (const d of descendants(pid, list)) if (d !== pid) seen.set(d, by.get(d)?.started ?? '');
    if (seen.size) record((all) => Object.assign(all, Object.fromEntries(seen)));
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
      record((all) => {
        for (const p of seen.keys()) delete all[p];
      });
      return left.length;
    },
  };
}

/** @param {string} file @returns {Record<string, string>} */
function readRecord(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

/**
 * Kill what a reaper recorded in `file` and is still running (same pid and start time): what agents of a
 * run that was killed started. Clears the file.
 * @param {string} file
 * @returns {number} how many were stopped
 */
export function reapRecorded(file) {
  const all = readRecord(file);
  if (!Object.keys(all).length) return 0;
  const alive = new Map(processes().map((p) => [p.pid, p.started]));
  const left = Object.entries(all).filter(([p, started]) => alive.get(Number(p)) === started);
  for (const [p] of left) killOne(Number(p));
  try {
    writeFileSync(file, '{}');
  } catch {
    // tried
  }
  return left.length;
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
