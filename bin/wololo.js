#!/usr/bin/env node
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 5)) {
  process.stderr.write(`wololo needs Node >= 22.5 (node:path matchesGlob); this is ${process.version}\n`);
  // A failed pre-shell hook must block the call it guards, and 2 is the blocking code every harness reads.
  process.exit(process.argv[2] === 'hook' && process.argv[4] === 'pre-shell' ? 2 : 1);
}
const { main } = await import('../src/cli.js');

const code = await main(process.argv.slice(2), { stdout: process.stdout, stderr: process.stderr, stdin: process.stdin, cwd: process.cwd(), env: process.env });
process.exitCode = code;
