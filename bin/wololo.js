#!/usr/bin/env node
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 5)) {
  process.stderr.write(`wololo needs Node >= 22.5 (node:path matchesGlob); this is ${process.version}\n`);
  process.exit(1);
}
const { main } = await import('../src/cli.js');

const code = await main(process.argv.slice(2), { stdout: process.stdout, stderr: process.stderr, stdin: process.stdin, cwd: process.cwd(), env: process.env });
process.exitCode = code;
