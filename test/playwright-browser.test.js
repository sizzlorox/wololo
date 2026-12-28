import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { playwrightBuilds, playwrightCache } from '../src/features/verify/app/web.js';

test("Playwright's cache: PLAYWRIGHT_BROWSERS_PATH first, else the platform's cache folder", () => {
  assert.equal(playwrightCache({ PLAYWRIGHT_BROWSERS_PATH: '/w/cache' }, 'linux', '/h'), '/w/cache');
  assert.equal(playwrightCache({}, 'linux', '/h'), join('/h', '.cache', 'ms-playwright'));
  assert.equal(playwrightCache({ XDG_CACHE_HOME: '/x' }, 'linux', '/h'), join('/x', 'ms-playwright'));
  assert.equal(playwrightCache({}, 'darwin', '/h'), join('/h', 'Library', 'Caches', 'ms-playwright'));
  assert.equal(playwrightCache({ LOCALAPPDATA: 'C:/L' }, 'win32', '/h'), join('C:/L', 'ms-playwright'));
  assert.equal(playwrightCache({ PLAYWRIGHT_BROWSERS_PATH: '0' }, 'linux', '/h'), join('/h', '.cache', 'ms-playwright'));
});

test('cached builds: the newest Chromium that has its executable, never the headless shell', () => {
  const root = mkdtempSync(join(tmpdir(), 'wololo-pw-'));
  try {
    for (const [dir, exe] of [['chromium-1200', 'chrome-linux64/chrome'], ['chromium-1255', 'chrome-linux64/chrome'], ['chromium-1300', 'chrome-linux64/other'], ['chromium_headless_shell-1255', 'chrome-linux64/chrome']]) {
      mkdirSync(join(root, dir, exe, '..'), { recursive: true });
      writeFileSync(join(root, dir, exe), '');
    }
    assert.deepEqual(playwrightBuilds('chromium', ['chrome-linux64/chrome'], root), [join(root, 'chromium-1255', 'chrome-linux64/chrome'), join(root, 'chromium-1200', 'chrome-linux64/chrome')]);
    assert.deepEqual(playwrightBuilds('chromium', ['chrome-linux64/chrome'], join(root, 'missing')), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
