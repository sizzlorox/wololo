import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readConfigJson } from '../../core/mcp-servers.js';
import { spawnSync } from '../../core/proc.js';

/**
 * Companions: the user's own tools that plug into the agents wololo starts. wololo works the same
 * without any of them; `wololo companions update <name>` installs one from its repo's main, and
 * autopilot offers an update when main has moved. One entry each: adding a companion is one entry.
 *
 * @typedef {{ ok: boolean, out: string }} Ran
 * @typedef {object} Companion
 * @property {string} repo  git URL; its main branch is what gets installed
 * @property {string} about  one line for status
 * @property {() => boolean} installed
 * @property {(src: string) => Ran} install  build/install from a checkout at `src` (re-run on update)
 * @property {() => string | undefined} [builtFrom]  the commit the installed copy was built from, when the tool says
 * @property {{ match: RegExp, env?: Record<string, string> }} [policy]  user hooks lean workers keep (adapters/claude.js), and env those hooks need there
 */

/** @param {string} cmd @param {string[]} args @param {string} [cwd] @returns {Ran} */
export function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: 600_000 });
  return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() || String(r.error ?? '') };
}

/** The user's Claude Code hooks run a command matching `re`. @param {RegExp} re */
export const hooked = (re) => re.test(JSON.stringify(readConfigJson(join(homedir(), '.claude', 'settings.json')).hooks ?? {}));

const commissarHome = () => process.env.COMMISSAR_HOME ?? join(homedir(), '.commissar');
const commissarBin = () => join(commissarHome(), 'bin', process.platform === 'win32' ? 'commissar.exe' : 'commissar');

/** @type {Record<string, Companion>} */
export const COMPANIONS = {
  commissar: {
    repo: 'https://github.com/sizzlorox/commissar',
    about: "enforces the user's constitution through agent hooks (no artificial load, protected rules)",
    installed: () => existsSync(commissarBin()),
    install(src) {
      if (!run('go', ['version']).ok) return { ok: false, out: 'commissar is built from source and needs Go 1.26+: https://go.dev/dl' };
      // install on every update too: a release can change its hooks (Stop 10 → 120 s), and it moves the
      // running binary aside where a plain go build fails on Windows. It keeps the config and constitution,
      // and leaves settings alone when the hooks are current. -buildvcs stamps the commit (builtFrom).
      return run('go', ['run', '-buildvcs=true', './cmd/commissar', 'install'], src);
    },
    builtFrom: () => (existsSync(commissarBin()) ? /vcs\.revision=([0-9a-f]{40})/.exec(run('go', ['version', '-m', commissarBin()]).out)?.[1] : undefined),
    // a lean run never loads the user's CLAUDE.md, which commissar's start otherwise relies on
    policy: { match: /\bcommissar\b/i, env: { COMMISSAR_START: 'always' } },
  },
  lorekeeper: {
    repo: 'https://github.com/sizzlorox/lorekeeper',
    about: 'per-repo memory across sessions (qmd search over notes and docs)',
    installed: () => hooked(/lorekeeper/i),
    // workers keep its hooks too: memory read at start, a note written at the end, so what one step
    // learned reaches the next (two small model calls per agent, for the autonote)
    policy: { match: /\blorekeeper\b/i },
    install: (src) =>
      process.platform === 'win32'
        ? run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(src, 'install.ps1')], src)
        : run('bash', [join(src, 'install.sh')], src),
  },
};

/** Every companion's lean-worker policy, for the Claude adapter. */
export const POLICIES = Object.values(COMPANIONS).flatMap((c) => (c.policy ? [c.policy] : []));
