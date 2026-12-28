import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { scratch, setup, wololo } from './helpers/autopilot-fixture.js';

test("an agent's bare `wololo` runs the autopilot's own wololo, not an older one on PATH", () => {
  const stale = join(scratch, 'stale-bin');
  mkdirSync(stale, { recursive: true });
  writeFileSync(join(stale, 'wololo.cmd'), '@echo STALE\r\n');
  writeFileSync(join(stale, 'wololo'), '#!/bin/sh\necho STALE\n', { mode: 0o755 });
  const out = join(scratch, 'agent-wololo.txt');
  writeFileSync(join(scratch, 'agent.cjs'), `
    if (process.argv[2].includes('You are the builder')) {
      const r = require('node:child_process').spawnSync('wololo --version', { shell: true, encoding: 'utf8' });
      require('node:fs').writeFileSync(${JSON.stringify(out)}, (r.stdout || '') + (r.stderr || ''));
    }
  `);
  setup();
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  const before = process.env[key];
  process.env[key] = `${stale}${delimiter}${before}`;
  try {
    wololo(['autopilot', '--goal', 'Add alpha', '--max', '1']);
  } finally {
    process.env[key] = before;
  }
  const said = readFileSync(out, 'utf8');
  assert.doesNotMatch(said, /STALE/, said);
  assert.match(said, /\d+\.\d+\.\d+/, said);
});
