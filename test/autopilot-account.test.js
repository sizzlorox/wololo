import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { FAKE_AGENT, prompts, scratch, setup, tasks, wololo } from './helpers/autopilot-fixture.js';

// mechlore: the subscription lapsed mid-run; every builder exited 1 with the billing message, and autopilot
// split the step twice into "Get the uncommitted work building" and "Finish: ..." tasks nobody had asked for
const LAPSED = `${FAKE_AGENT}
if (prompt.includes('You are the builder')) {
  process.stderr.write("Claude Code can't use your Claude subscription, usually because your plan has ended or a payment is past due\\n");
  process.exit(1);
}
`;

test('an agent that cannot use its account stops the step for a person: no retries, no splits', () => {
  setup({ contextWindow: 32000 });
  writeFileSync(join(scratch, 'agent.cjs'), LAPSED);
  const r = wololo(['autopilot', '--goal', 'Build the alpha/beta module', '--plan']);
  assert.notEqual(r.code, 0);
  assert.match(r.out + r.err, /account|subscription/i);
  assert.equal(prompts().filter((p) => p.includes('You are the builder')).length, 1, 'one builder, not a retry or a split per failure');
  const blocked = tasks('blocked');
  assert.equal(blocked.length, 1);
  assert.match(blocked[0].blockedWhy ?? '', /subscription/);
  assert.ok(![...tasks('todo'), ...blocked].some((/** @type {{title: string}} */ t) => /^Finish:|uncommitted work/.test(t.title)), 'the step is not split');
});
