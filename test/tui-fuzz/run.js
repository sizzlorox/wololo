// Fuzz `wololo tui` with Bombadil (test/tui-fuzz/spec.ts): random keys, pastes and resizes in a
// throwaway repo whose agent does nothing, so no key the fuzzer presses can touch a real repo or spend tokens.
//   npm run test:tui -- [time limit, default 2m]
// Bombadil runs on Linux and macOS. Elsewhere (Windows) this runs itself in Docker (node:22).
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BIN = join(REPO, 'bin', 'wololo.js');
const BOMBADIL = join(REPO, 'node_modules', '@antithesishq', 'bombadil', 'bin', 'bombadil.js');
const limit = process.argv[2] ?? '2m';

/** @param {string} cmd @param {string[]} args @param {import('node:child_process').SpawnSyncOptions} [opts] */
const sh = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', ...opts });

if (!['linux', 'darwin'].includes(process.platform)) {
  if (sh('docker', ['version'], { stdio: 'ignore' }).status !== 0) {
    console.error('Bombadil runs on Linux and macOS. On this machine, start Docker (Docker Desktop) and run this again.');
    process.exit(2);
  }
  // The repo is copied into the container (node_modules included: Bombadil's Linux binary ships in its
  // npm package) and runs from there: a Windows folder mounted into Docker is so slow to read that the
  // TUI stalled on it, which no real terminal would. Only the results are written back to the mount.
  const inside = `tar -C /w --exclude=./.git --exclude=./.wololo/state -cf - . | (mkdir -p /app && tar -C /app -xf -) && cd /app && TUI_FUZZ_OUT=/w/.wololo/state/tui-fuzz node test/tui-fuzz/run.js ${JSON.stringify(limit)}`;
  const r = sh('docker', ['run', '--rm', '-t', '-v', `${REPO}:/w`, 'node:22-bookworm', 'sh', '-c', inside], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}

// a throwaway project: wololo set up, an agent that does nothing, something on every tab
const root = mkdtempSync(join(tmpdir(), 'wololo-tui-fuzz-'));
const env = { ...process.env, HOME: root, WOLOLO_HOME: join(root, '.wololo-home') };
const wololo = (/** @type {string[]} */ args) => sh(process.execPath, [BIN, ...args], { cwd: root, env });
const git = (/** @type {string[]} */ args) => sh('git', args, { cwd: root, env });
git(['init', '-q']);
git(['config', 'user.email', 'fuzz@example.invalid']);
git(['config', 'user.name', 'fuzz']);
writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'tui-fuzz', scripts: { test: 'node -e 0' } }));
if (wololo(['init', '--bin', `node ${BIN}`, '--harness', 'claude', '--ci', 'none']).status !== 0) throw new Error('wololo init failed in the scratch repo');
const configFile = join(root, 'wololo.config.json');
const config = JSON.parse(readFileSync(configFile, 'utf8'));
config.autopilot = { ...config.autopilot, command: [process.execPath, '-e', '0'], hillClimb: 0, verifiers: 0 };
writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`);
wololo(['sync']);
for (const t of ['Add a mill', 'Wire the renderer to the sim', 'Tune food decay per season']) wololo(['task', 'add', t, '--group', 'plan-fuzz', '--body', `${t}, verified by a test`]);
wololo(['queue', 'add', 'flaky pathfinding test', '--kind', 'bug', '--body', 'fails 1 in 20']);
git(['add', '-A']);
git(['commit', '-qm', 'scratch project for the TUI fuzzer']);

const out = join(process.env.TUI_FUZZ_OUT ?? join(REPO, '.wololo', 'state', 'tui-fuzz'), new Date().toISOString().replace(/[:.]/g, '-'));
mkdirSync(dirname(out), { recursive: true });
console.log(`fuzzing wololo tui for ${limit} in ${root}; results in ${out}`);
const r = sh(process.execPath, [BOMBADIL, 'terminal', 'test', `--time-limit=${limit}`, `--specification=${join(REPO, 'test', 'tui-fuzz', 'spec.ts')}`, `--output-path=${out}`,
  // act once the screen has been quiet 30ms: at most a few dozen actions a second, a fast person. At the
  // default 5ms it typed ~250 keys a second, each forcing a redraw, and resizes queued behind them.
  '--quiescence-timeout-ms=30', process.execPath, BIN, 'tui'], { cwd: root, env, stdio: 'inherit' });
// traces run to megabytes each: keep the newest five (names sort by time)
for (const old of readdirSync(dirname(out)).sort().slice(0, -5)) rmSync(join(dirname(out), old), { force: true });
process.exit(r.status ?? 1);
