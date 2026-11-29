import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shellEditProblem } from '../src/features/hook/shell.js';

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
