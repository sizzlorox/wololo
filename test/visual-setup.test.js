import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/core/config.js';
import { readTasks } from '../src/features/board/store.js';
import { plan } from '../src/features/autopilot/plan.js';
import { appSetupBlocker } from '../src/features/autopilot/screens.js';
import { appBlocker, failingApps } from '../src/features/autopilot/preflight.js';
import { findBrowser } from '../src/features/verify/app/web.js';
import { LOG, prompts, repo, scratch, setup, wololo } from './helpers/autopilot-fixture.js';

// plan() runs here, in this process: give its agents what the fixture's CLI runs get
process.env.PROMPT_LOG = LOG;
process.env.WOLOLO_HOME = scratch;

// A real run: UI steps (a new button component, a details row) were built, then failed `looked` every
// time because no verify step opened the app; fixers circled and each step blocked on a human.

const PLANNER = `
const fs = require('node:fs');
const prompt = process.argv[2];
fs.appendFileSync(process.env.PROMPT_LOG, JSON.stringify(prompt) + '\\n');
if (prompt.includes('You are the planner')) {
  const path = /Write the plan to (\\S+)/.exec(prompt)[1];
  fs.writeFileSync(path, JSON.stringify({ tasks: [
    { title: 'Count votes per item', body: 'votes.js: votes counted in a 30-day window' },
    { title: 'Add a share button component', body: 'components/ShareButton.tsx', touches: ['components/ShareButton.tsx'] },
    { title: 'Show a details row on the item page', body: 'the row lists the vote count' },
  ] }));
}
`;

const ctx = () => /** @type {any} */ ({ root: repo, config: loadConfig(repo) });
const planned = (/** @type {string} */ group) => readTasks(repo).filter((t) => t.group === group).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));

test('a plan with visual steps and no app step gets a first step that adds one; every visual step waits on it', async () => {
  writeFileSync(join(scratch, 'agent.cjs'), PLANNER);
  const r = await plan(ctx(), 'claude', 'Votes on items');
  assert.ok(r.ok, JSON.stringify(r));
  const [first, ...rest] = planned(r.group);
  assert.match(first.title, /openable/);
  assert.match(first.body, /verify add \S+ --app-start .* --app-url .* --app-expect/, 'it says how to add the step');
  assert.match(first.body, /Add a share button component\n.*Show a details row/s, 'it names the visual steps');
  const byTitle = Object.fromEntries(rest.map((t) => [t.title, t]));
  assert.ok(byTitle['Add a share button component'].deps?.includes(first.id));
  assert.ok(byTitle['Show a details row on the item page'].deps?.includes(first.id));
  assert.ok(!byTitle['Count votes per item'].deps?.includes(first.id), 'a step nobody sees does not wait on it');
});

test('a plan whose project already opens the app gets no setup step', async () => {
  writeFileSync(join(scratch, 'agent.cjs'), PLANNER);
  setup({}, { verify: { steps: [{ name: 'test', run: 'npm test' }, { name: 'app', app: { start: 'node -e 0' } }] } });
  const r = await plan(ctx(), 'claude', 'Votes on items');
  assert.ok(r.ok);
  assert.equal(planned(r.group).length, 3);
  assert.ok(!planned(r.group).some((t) => /openable/.test(t.title)));
});

test('with no browser to open a web app, the run is refused, naming the visual steps and the exact verify add command', () => {
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'demo', scripts: { test: 'node -e 0' }, dependencies: { next: '15.0.0' } }));
  const steps = [{ title: 'Count votes per item', body: '' }, { title: 'Add a share button component', body: '' }];
  const no = appSetupBlocker(ctx(), steps, false);
  assert.match(no ?? '', /Add a share button component/);
  assert.doesNotMatch(no ?? '', /Count votes/);
  assert.match(no ?? '', /no Chrome, Chromium or Edge/);
  assert.match(no ?? '', /verify add screen --app-start "npx next dev -p 5199" --app-url "http:\/\/localhost:5199\/[^"]*" --app-expect "/);
  assert.equal(appSetupBlocker(ctx(), steps, true), undefined, 'with a browser the agent can add the step: no refusal');
});

test('preflight: an app step whose page redirects to an error page is reported before anything is built', { skip: !findBrowser() && 'no browser installed' }, async () => {
  writeFileSync(
    join(repo, 'server.cjs'),
    `require('node:http').createServer((q, s) => {
  if (q.url === '/items/1') { s.statusCode = 302; s.setHeader('location', '/errors/x'); return s.end(); }
  s.setHeader('content-type', 'text/html'); s.end('<body style="background:#123"><h1 style="color:#fff">Something went wrong</h1></body>');
}).listen(5297);`,
  );
  setup({}, { verify: { steps: [{ name: 'test', run: 'npm test' }, { name: 'details', app: { start: 'node server.cjs', url: 'http://127.0.0.1:5297/items/1', expect: 'h1', waitMs: 200 } }] } });
  const no = appBlocker(ctx(), await failingApps(ctx(), () => {}));
  assert.match(no ?? '', /^not started: an app step fails/);
  assert.match(no ?? '', /details: redirected from http:\/\/127\.0\.0\.1:5297\/items\/1 to http:\/\/127\.0\.0\.1:5297\/errors\/x/);
  setup({}, { verify: { steps: [{ name: 'test', run: 'npm test' }] } });
  assert.equal(appBlocker(ctx(), await failingApps(ctx(), () => {})), undefined, 'no app step: nothing to open');
});

test('an app step that fails at preflight stops the run before any agent is spawned', () => {
  // a crash, not a browser: this proves where preflight sits in the run, fast and on any machine
  setup({}, { verify: { steps: [{ name: 'test', run: 'npm test' }, { name: 'cli', app: { start: 'node -e "process.exit(3)"', waitMs: 0 } }] } });
  const r = wololo(['autopilot', '--goal', 'Add a share button']);
  assert.equal(r.code, 2, r.out + r.err);
  assert.match(r.out + r.err, /not started: an app step fails before anything is built.*\n\s+cli: /);
  assert.deepEqual(prompts(), [], 'no agent ran');
});
