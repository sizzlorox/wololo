import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runAppCheck } from '../src/features/verify/app/index.js';
import { findBrowser } from '../src/features/verify/app/web.js';

test("a port another process already serves fails the check instead of testing that process's page", { skip: !findBrowser() && 'no browser installed', timeout: 60_000 }, async () => {
  // v-sim-v2: Vite (--strictPort) exited on a taken 5199, the page loaded from the other server, and its
  // modules failed with ERR_CONNECTION_REFUSED once that server stopped
  const dir = mkdtempSync(join(tmpdir(), 'wololo-port-'));
  const foreign = createServer((_, s) => s.end('<canvas></canvas>')).listen(5296);
  try {
    const r = await runAppCheck({ start: 'node -e "setTimeout(() => {}, 1e6)"', url: 'http://127.0.0.1:5296/', expect: 'canvas', waitMs: 0, watchMs: 0 }, { cwd: dir, root: dir, name: 'taken' });
    assert.match(r.problems.join('\n'), /something else already answers at http:\/\/127\.0\.0\.1:5296\//);
  } finally {
    foreign.close();
  }
});
