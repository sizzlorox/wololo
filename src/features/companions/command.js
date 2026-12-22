import { COMPANIONS } from './registry.js';
import { installedCommit, installLatest, updateAvailable } from './update.js';

const names = Object.keys(COMPANIONS);

/** @type {import('../../core/types.js').Command[]} */
export const commands = [
  {
    name: 'companions',
    summary: `Optional tools that plug into the agents wololo starts (${names.join(', ')}): installed, current? wololo works the same without them.`,
    options: {},
    async run() {
      const details = names.map((n) => {
        const c = COMPANIONS[n];
        if (!c.installed()) return `${n}: not installed (wololo companions update ${n}); ${c.about}`;
        const newer = updateAvailable(n, true);
        const have = installedCommit(n)?.slice(0, 7) ?? 'unknown version';
        return `${n}: ${have}${newer ? `, ${newer[1].slice(0, 7)} is out (wololo companions update ${n})` : ', current'}`;
      });
      return { ok: true, summary: `${names.filter((n) => COMPANIONS[n].installed()).length} of ${names.length} companion(s) installed`, details };
    },
  },
  {
    name: 'companions update',
    summary: "Install a companion, or update it to its repo's newest main (its own installer, re-run). Autopilot offers this when main has moved.",
    args: [{ name: 'name', description: `Which: ${names.join(', ')}`, required: true }],
    options: {},
    async run(input) {
      if (!COMPANIONS[input.name]) return { ok: false, summary: `no companion ${input.name} (there are: ${names.join(', ')})`, exitCode: 2 };
      return installLatest(input.name);
    },
  },
];
