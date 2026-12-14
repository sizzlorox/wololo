import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { listShots, shotPath } from '../src/features/verify/app/run.js';

// v-sim-v2: parallel workers' app checks all wrote the main checkout's shots/, so one step's judge could
// read frames another step's check had just written over its own

test("a parallel worker's shots are its own: its judge never reads another step's frames", () => {
  const root = mkdtempSync(join(tmpdir(), 'wololo-shots-'));
  const was = process.env.WOLOLO_WORKER;
  try {
    process.env.WOLOLO_WORKER = 'g-01';
    writeFileSync(shotPath({ cwd: root, root, name: 'app' }, 'png'), 'a');
    process.env.WOLOLO_WORKER = 'g-02';
    writeFileSync(shotPath({ cwd: root, root, name: 'app' }, 'png'), 'b');
    assert.deepEqual(listShots(root).map((f) => f.replace(/\\/g, '/').split('/').slice(-2).join('/')), ['g-02/app.png']);
    delete process.env.WOLOLO_WORKER;
    writeFileSync(shotPath({ cwd: root, root, name: 'app' }, 'png'), 'main');
    assert.deepEqual(listShots(root).map((f) => f.replace(/\\/g, '/').split('/').pop()), ['app.png'], 'outside a worker (the gap review): the main checkout\'s own');
  } finally {
    if (was === undefined) delete process.env.WOLOLO_WORKER;
    else process.env.WOLOLO_WORKER = was;
  }
});
