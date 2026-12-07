import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { detectWindow } from '../src/features/autopilot/window.js';

// A 33k local model got plan steps sized for a frontier model unless autopilot.contextWindow was set
// by hand. The window is what the model server has loaded, so ask it.

/** @param {(path: string) => unknown} reply @returns {Promise<{ url: string, close: () => void }>} */
const serve = (reply) =>
  new Promise((resolve) => {
    const s = createServer((req, res) => {
      const body = reply(req.url ?? '');
      res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' });
      res.end(body ? JSON.stringify(body) : '');
    }).listen(0, '127.0.0.1', () => {
      const a = /** @type {import('node:net').AddressInfo} */ (s.address());
      resolve({ url: `http://127.0.0.1:${a.port}`, close: () => s.close() });
    });
  });

/** an omp home whose default model is `provider/model`, served at `url` */
const ompHome = (/** @type {string} */ url, /** @type {string} */ extra = '') => {
  const home = mkdtempSync(join(tmpdir(), 'wololo-window-'));
  mkdirSync(join(home, '.omp', 'agent'), { recursive: true });
  writeFileSync(join(home, '.omp', 'agent', 'config.yml'), 'modelRoles:\n  advisor: anthropic/claude-x:high\n  default: local/qwopus-27b\nsetupVersion: 3\n');
  writeFileSync(join(home, '.omp', 'agent', 'models.yml'), `providers:\n  other:\n    baseUrl: http://127.0.0.1:1/v1\n  local:\n    baseUrl: ${url}/v1\n    api: openai-completions\n${extra}`);
  return home;
};

test('omp on LM Studio: the context the model is loaded with', async () => {
  const lm = await serve((p) => (p === '/api/v0/models' ? { data: [{ id: 'other', loaded_context_length: 4096 }, { id: 'qwopus-27b', state: 'loaded', loaded_context_length: 32768, max_context_length: 262144 }] } : undefined));
  try {
    assert.deepEqual(await detectWindow('omp', ompHome(lm.url)), { tokens: 32768, from: 'qwopus-27b on the model server' });
  } finally {
    lm.close();
  }
});

test('omp on llama.cpp: the server\'s n_ctx', async () => {
  const ll = await serve((p) => (p === '/props' ? { default_generation_settings: { n_ctx: 16384 } } : undefined));
  try {
    assert.equal((await detectWindow('omp', ompHome(ll.url)))?.tokens, 16384);
  } finally {
    ll.close();
  }
});

test('a window listed for the model in omp\'s models.yml is used when the server says nothing', async () => {
  const quiet = await serve(() => undefined);
  try {
    const home = ompHome(quiet.url, '    models:\n      - id: qwopus-27b\n        contextWindow: 65536\n');
    assert.equal((await detectWindow('omp', home))?.tokens, 65536);
  } finally {
    quiet.close();
  }
});

test('nothing to go on (another agent, no omp config, server down): undefined, never a guess', async () => {
  assert.equal(await detectWindow('claude', ompHome('http://127.0.0.1:1')), undefined);
  assert.equal(await detectWindow('omp', mkdtempSync(join(tmpdir(), 'wololo-window-empty-'))), undefined);
  assert.equal(await detectWindow('omp', ompHome('http://127.0.0.1:1')), undefined);
});
