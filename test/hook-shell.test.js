import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shellEditProblem, shellLoadProblem, shellWaitProblem } from '../src/features/hook/shell.js';

// v-sim-v2: to reproduce a perf test that flakes under load, a builder wrote burn.mjs (a busy loop) and
// ran 4, then 8, copies on the person's machine. Load-sensitive failures are reproduced by injecting
// the delay into the test; load and stress testing only ever run on remote machines.
test('generating artificial load on the machine is stopped; normal parallel work is not', () => {
  const blocked = [
    'B=C:/Users/sizzl/AppData/Local/Temp/permload; for i in 1 2 3 4; do node $B/burn.mjs 100 & done DUMP=$B/load.json npx vitest run tests/perf.test.ts',
    'for i in $(seq 8); do node -e "while(true){}" & done', // wololo-ignore no-test-spinners: input to the shell guard, never executed
    'stress-ng --cpu 8 --timeout 60s',
    'for i in 1 2 3 4 5 6 7 8; do node scripts/spin.js & done; sleep 30',
    'node -e "const end=Date.now()+60000; while (Date.now() < end) {}" &', // wololo-ignore no-test-spinners: input to the shell guard, never executed
    'yes > /dev/null & yes > /dev/null &',
  ];
  for (const c of blocked) assert.match(shellLoadProblem(c) ?? '', /artificial load/, c);
  const allowed = [
    'npx vitest run tests/perf.test.ts',
    'npx tsx src/sim/balance.ts --seeds 8 --years 50 --jobs 4',
    'for f in tests/*.test.ts; do echo $f; done',
    'node scripts/check-pace.mjs & sleep 2; curl -s localhost:5173',
    'while ! curl -s localhost:5173 >/dev/null; do sleep 1; done',
    'git log --oneline -5',
  ];
  for (const c of allowed) assert.equal(shellLoadProblem(c), undefined, c);
});

// v-sim-v2, three times: an agent started the full suite in the background and polled its log
// until the agent's 45 minutes ran out. The suite hung; the agent learned nothing.
test('polling a background run is stopped; waiting for a server to come up is not', () => {
  const blocked = [
    `timeout 580 bash -c 'until grep -q "^EXIT" /tmp/vt.log; do sleep 10; done'`,
    `until grep -q "^EXIT" /tmp/vt.log 2>/dev/null; do sleep 10; done; grep -vE "^\\s+at " /tmp/vt.log | tail -80`,
    'while ! test -f done.flag; do sleep 5; done',
    'while [ ! -s out.log ]; do sleep 2; done',
    'until tail -1 run.log | grep -q passed; do sleep 30; done',
    // the same poll as a for loop: the next builder's way around the rule
    'for i in $(seq 1 55); do grep -q "^exit" "C:/Users/x/AppData/Local/Temp/claude/abc/tasks/b1.output" && break; sleep 10; done',
    'for i in {1..30}; do sleep 20; tail -3 /tmp/s3/out.log; done',
    // and the one after that: ping as a sleep
    'for i in $(seq 1 55); do n=$(wc -l < /tmp/vt/s2.txt); [ "$n" -ge 8 ] && break; ping -n 11 127.0.0.1 >/dev/null; done; cat /tmp/vt/s2.txt',
    // the poll needs a background run to start with
    'npx vitest run > /tmp/vt.log 2>&1 &',
    'nohup npm test > out.log 2>&1',
  ];
  for (const c of blocked) assert.match(shellWaitProblem(c) ?? '', /specific test files/, c);
  assert.match(shellWaitProblem('npx vitest run tests/sim/settlement.test.ts > /tmp/s.log 2>&1', true) ?? '', /in the background/, "Claude's run_in_background");
  assert.equal(shellWaitProblem('npx vite --port 5199', true), undefined, 'a dev server in the background is fine');
  assert.equal(shellWaitProblem(`git commit -qm "fix: no background test runs (vitest &, nohup)" && git push`), undefined, 'a commit message is not a command');
  const allowed = [
    'until curl -sf http://localhost:5173 >/dev/null; do sleep 1; done',
    'npx vitest run tests/sim/settlement.test.ts',
    'grep -q EXIT /tmp/vt.log && echo done',
    'for f in tests/renderer/*.test.ts; do timeout 300 npx vitest run "$f" 2>&1 | grep -E "Tests "; done',
    'sleep 2',
  ];
  for (const c of allowed) assert.equal(shellWaitProblem(c), undefined, c);
});

// mechlore: builders started the gate in the background and slept 240-420 s before reading its log, often
// again and again: 16% of a day's agent time, and a gate done in 4 minutes still waited out the sleep
test('the gate is run in the foreground: not started in the background, not waited on with a sleep', () => {
  const blocked = [
    'wololo gate > "$TMPDIR/gate.log" 2>&1 &',
    'nohup node bin/wololo.js gate > /tmp/g.log 2>&1 &',
    'sleep 420; cat $TMPDIR/gate.log | tail -30',
    'sleep 295 && tail -20 "$TMPDIR/gate3.log"',
    // a foreground gate the CLI moved to the background after its timeout, then watched
    'sleep 240; ls -la /private/tmp/claude-501/x/e4990a0f/tasks/bk4qq70bf.output',
  ];
  for (const c of blocked) assert.match(shellWaitProblem(c) ?? '', /`wololo gate` in the foreground/, c);
  assert.match(shellWaitProblem('wololo gate 2>&1 | tail -25', true) ?? '', /in the foreground/, "Claude's run_in_background");
  for (const c of ['wololo gate 2>&1 | tail -25', 'timeout 590 wololo gate', 'sleep 5; curl -sf localhost:5173', 'cat $TMPDIR/gate.log | tail -30', 'sleep 30; git log --oneline | grep -v skill']) {
    assert.equal(shellWaitProblem(c), undefined, c);
  }
});

// The commands that lost escapes in one real session, and the ones that must keep working.
test('editing code through the shell is stopped; running things and scratch files are not', () => {
  const blocked = [
    "cat >> test/guard.test.js <<'EOF'\ntest('x', () => {});\nEOF",
    "cat > src/features/verify/app/web.js <<'EOF'\nexport const a = 1;\nEOF",
    "sed -i 's/a/b/' src/features/tui/app.js",
    "node - <<'EOF'\nconst fs=require('fs');const p='src/features/guard/contract.js';let s=fs.readFileSync(p,'utf8');fs.writeFileSync(p,s.replace('a','b'));\nEOF",
    "python -X utf8 - <<'EOF'\np='src/core/repos.js'; s=open(p,encoding='utf8').read()\nopen(p,'w',encoding='utf8').write(s)\nEOF",
    'tee package.json < /dev/null',
    "echo 'export const x = /\\s+/;' >> src/a.js",
    "printf 'a\\n' > test/b.test.js",
  ];
  for (const c of blocked) assert.match(shellEditProblem(c) ?? '', /editing tool/, c.split('\n')[0]);

  const allowed = [
    'npm test 2>&1 | tail -5',
    'node bin/wololo.js gate',
    "git commit -q -m 'fix: x'",
    'cat src/core/repos.js | head -20',
    "grep -n 'writeFileSync' src/features/hook/tdd.js",
    `cat > "$TEMP/bench.mjs" <<'EOF'\nimport fs from 'node:fs';\nEOF`,
    "node - <<'EOF'\nconst fs=require('fs');fs.writeFileSync(process.env.TEMP+'/out.json', '{}');\nEOF",
    "sed -n 1,40p src/features/tui/app.js",
    "node -e \"console.log(require('./package.json').version)\"",
  ];
  for (const c of allowed) assert.equal(shellEditProblem(c), undefined, c.split('\n')[0]);
});
