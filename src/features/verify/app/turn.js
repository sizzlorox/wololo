import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { join } from 'node:path';

/**
 * @param {(() => Promise<void>) | undefined} stopBrowser
 * @param {() => Promise<void>} stopServer
 * @param {(() => void) | undefined} release
 */
export async function finishTurn(stopBrowser, stopServer, release) {
  const errors = [];
  for (const stop of [stopBrowser, stopServer, release]) {
    try {
      await stop?.();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length) throw new AggregateError(errors, errors.map(String).join('\n'));
}

/**
 * Wait for the browser turn in `dir` (a run's shared state): browser checks take turns, across the
 * run's processes. A browser renders a canvas in software on every core it likes (its core set is never
 * changed: that leaked), so two at once took ~20 cores; one at a time, ~10, at below-normal priority.
 * A turn whose holder is no longer running is taken over.
 * @param {string} dir
 * @returns {Promise<() => void>} call to hand the turn on
 */
export async function browserTurn(dir) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'browser.turn');
  for (;;) {
    try {
      const fd = openSync(file, 'wx');
      writeSync(fd, String(process.pid));
      closeSync(fd);
      return () => rmSync(file, { force: true });
    } catch {
      // taken: by someone still running?
      let holder = 0;
      try {
        holder = Number(readFileSync(file, 'utf8')) || 0;
      } catch {
        continue; // let go just now
      }
      if (!running(holder)) {
        rmSync(file, { force: true });
        continue;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

/**
 * A running process holds the browser turn in `dir`: a gate waiting for it is queued, not stuck.
 * @param {string} dir
 */
export function turnTaken(dir) {
  try {
    return running(Number(readFileSync(join(dir, 'browser.turn'), 'utf8')) || 0);
  } catch {
    return false;
  }
}

/** A process with this id is running. @param {number} pid */
export function running(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return /** @type {NodeJS.ErrnoException} */ (e).code === 'EPERM';
  }
}
