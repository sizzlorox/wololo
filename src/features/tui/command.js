import { runApp } from './app.js';
import { autopilot } from './screens/autopilot.js';
import { hillclimb } from './screens/hillclimb.js';
import { boardScreen } from './screens/board.js';
import { commandsScreen } from './screens/commands.js';
import { configScreen } from './screens/config.js';
import { health } from './screens/health.js';
import { learnedScreen } from './screens/learned.js';
import { reviewScreen } from './screens/review.js';
import { queueScreen } from './screens/queue.js';
import { transcriptScreen } from './screens/transcript.js';
import { usage } from './screens/usage.js';

export const TABS = ['autopilot', 'hillclimb', 'transcript', 'board', 'queue', 'review', 'learned', 'health', 'usage', 'config', 'commands'];

/**
 * Open the TUI. The registry is imported here, not at the top, because it imports this file.
 * @param {import('../../core/types.js').Ctx} ctx
 * @param {{ tab?: string, interval?: number, io?: import('./app.js').Io, entry?: string, once?: boolean }} [opts]
 */
export async function openTui(ctx, opts = {}) {
  const { COMMANDS } = await import('../../registry.js');
  return runApp(ctx, { screens: [autopilot, hillclimb, transcriptScreen, boardScreen, queueScreen, reviewScreen, learnedScreen, health, usage, configScreen, commandsScreen(COMMANDS)], ...opts });
}

/** @type {import('../../core/types.js').Command[]} */
export const commands = [
  {
    name: 'tui',
    summary: 'Run wololo from one screen: autopilot, board, queue, gate/verify/check, token usage, config and every other command. `wololo` alone opens it in a terminal.',
    mcp: false,
    options: {
      tab: { type: 'string', description: `Open on this tab: ${TABS.join(', ')}`, default: 'autopilot' },
      once: { type: 'boolean', description: 'Print one plain snapshot of the selected tab and exit' },
    },
    async run(input, ctx) {
      if (input.once) {
        if (!TABS.includes(input.tab)) return { ok: false, summary: 'unknown tab: ' + input.tab, exitCode: 2 };
        const snapshot = await openTui(ctx, { tab: input.tab, once: true });
        return { ok: true, summary: '', stdout: snapshot };
      }
      if (!process.stdout.isTTY || !process.stdin.isTTY) return { ok: false, summary: 'the TUI needs an interactive terminal; use the commands directly (wololo help)', exitCode: 2 };
      await openTui(ctx, { tab: input.tab });
      return { ok: true, summary: '', stdout: '' };
    },
  },
];
