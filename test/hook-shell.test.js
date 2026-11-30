import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shellEditProblem, shellWaitProblem } from '../src/features/hook/shell.js';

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
  ];
  for (const c of blocked) assert.match(shellWaitProblem(c) ?? '', /specific test files/, c);
  const allowed = [
    'until curl -sf http://localhost:5173 >/dev/null; do sleep 1; done',
    'npx vitest run tests/sim/settlement.test.ts',
    'grep -q EXIT /tmp/vt.log && echo done',
    'for f in tests/renderer/*.test.ts; do timeout 300 npx vitest run "$f" 2>&1 | grep -E "Tests "; done',
    'sleep 2',
  ];
  for (const c of allowed) assert.equal(shellWaitProblem(c), undefined, c);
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
