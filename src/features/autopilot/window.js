import { homedir } from 'node:os';
import { join } from 'node:path';
import { readText } from '../../core/files.js';

/**
 * The context window of the model an agent runs, asked of the model server: what it has loaded, not
 * what the model could do (LM Studio loads a 262k model at 32k). Undefined when there is nothing to go
 * on: autopilot then works as before, sized for a big window.
 * ponytail: omp only (it runs local models; claude's are big), LM Studio and llama.cpp servers. Ollama
 * and other agents' configs when someone runs them on a small model.
 * @param {string} agent @param {string} [home]
 * @returns {Promise<{ tokens: number, from: string } | undefined>}
 */
export async function detectWindow(agent, home = homedir()) {
  if (agent !== 'omp') return undefined;
  const dir = join(home, '.omp', 'agent');
  // ponytail: line matching for the two keys needed, not a YAML parser (none installed)
  const role = /^modelRoles:\s*\n(?:[ \t]+.*\n)*?[ \t]+default:\s*(\S+)/m.exec(readText(join(dir, 'config.yml')) ?? '')?.[1];
  if (!role?.includes('/')) return undefined;
  const provider = role.slice(0, role.indexOf('/'));
  const model = role.slice(provider.length + 1).replace(/:[a-z]+$/, ''); // a thinking level suffix
  const block = new RegExp(`^  ${provider.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')}:\\s*\\n((?:(?:    .*)?\\n)*)`, 'm').exec(readText(join(dir, 'models.yml')) ?? '')?.[1] ?? '';
  const url = /^\s+baseUrl:\s*(\S+)/m.exec(block)?.[1]?.replace(/\/v1\/?$/, '').replace(/\/$/, '');
  const from = `${model} on the model server`;
  if (url) {
    const lm = await get(`${url}/api/v0/models`);
    const loaded = lm?.data?.find((/** @type {any} */ m) => m.id === model)?.loaded_context_length;
    if (loaded > 0) return { tokens: loaded, from };
    const props = await get(`${url}/props`);
    const nCtx = props?.default_generation_settings?.n_ctx ?? props?.n_ctx;
    if (nCtx > 0) return { tokens: nCtx, from };
  }
  const listed = new RegExp(`- id: ${model.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')}\\s*\\n(?:\\s+(?!- ).*\\n)*?\\s+contextWindow:\\s*(\\d+)`).exec(block)?.[1];
  return listed ? { tokens: Number(listed), from: `${model} in omp's models.yml` } : undefined;
}

/** @param {string} url @returns {Promise<any>} */
async function get(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(3000) });
    return r.ok ? await r.json() : undefined;
  } catch {
    return undefined;
  }
}
