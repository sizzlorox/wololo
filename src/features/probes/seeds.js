import { cpSync, existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { readJson, writeJson } from '../../core/files.js';
import { globalLearnedDir } from '../learn/store.js';

/**
 * The first global probes: kinds of bug wololo's verifiers found that any page with a text box can
 * have (the todo example). Copied to the global store once, on trial like any learned item: they stay
 * only if they catch something, and go when they turn stale, flaky or never fire.
 */
const SEEDS = fileURLToPath(new URL('../../../templates/probes/', import.meta.url));

export function ensureSeeds() {
  if (!existsSync(SEEDS)) return;
  for (const id of readdirSync(SEEDS)) {
    const to = join(globalLearnedDir(), id);
    if (existsSync(join(to, 'learned.json'))) continue; // seeded once; a retired seed stays retired
    cpSync(join(SEEDS, id), to, { recursive: true });
    const meta = readJson(join(to, 'learned.json'), /** @type {any} */ ({}));
    writeJson(join(to, 'learned.json'), { ...meta, id, kind: 'probe', scope: 'global', status: 'trial', created: new Date().toISOString() });
  }
}
