import { writeFileSync } from 'node:fs';
import { delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureDir } from '../../core/files.js';
import { statePath } from '../../core/state.js';

const BIN = fileURLToPath(new URL('../../../bin/wololo.js', import.meta.url));

/**
 * PATH for an agent with this wololo first, so a bare `wololo` in its shell runs the same version as the run
 * that started it, not whatever older copy is installed globally.
 * @param {string} root
 * @returns {Record<string, string>}
 */
export function ownWololoPath(root) {
  const dir = statePath(root, 'bin');
  ensureDir(dir);
  writeFileSync(`${dir}/wololo.cmd`, `@"${process.execPath}" "${BIN}" %*\r\n`);
  writeFileSync(`${dir}/wololo`, `#!/bin/sh\nexec "${process.execPath}" "${BIN}" "$@"\n`, { mode: 0o755 });
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  return { [key]: `${dir}${delimiter}${process.env[key] ?? ''}` };
}
