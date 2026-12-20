// Read-only product observations for hillclimb. Input and output are JSON arrays of strings.
// visual <task description> -> "visual" or "nonvisual" before a diff exists.
// mcp <goal text> -> required server names in order, comma-separated, or "none".
// redirect <requested path> <landed path> -> "error" or "ok" for a web app check.
// help or help <registered command> -> actual CLI help. tui <tab> -> empty project snapshot.
// Use a text probe with one of these views to check user-visible affordances.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Writable } from 'node:stream';
import { seenByPeople } from '../src/features/guard/coverage.js';
import { mcpMentions } from '../src/features/guard/tools.js';
import { errorRedirect } from '../src/features/verify/app/web.js';

const inputs = JSON.parse(readFileSync(0, 'utf8'));
async function view(input) {
  const { main, makeCtx } = await import('../src/cli.js');
  const { COMMANDS } = await import('../src/registry.js');
  const { TABS, openTui } = await import('../src/features/tui/command.js');
  let output = '';
  const stdout = new Writable({ write(chunk, _, done) { output += chunk; done(); } });
  const io = {stdout, stderr:process.stderr, stdin:process.stdin, cwd:process.cwd(), env:{CI:'1'}};
  if (input === 'help' || COMMANDS.some(c => input === 'help ' + c.name) || input === 'help mcp') {
    if (await main([...input.split(' ').slice(1), '--help'], io)) throw new Error('help failed');
    return output;
  }
  const tab = TABS.find(name => input === 'tui ' + name);
  if (!tab) throw new Error('Unknown product view');
  const sandbox = mkdtempSync(join(tmpdir(), 'wololo-view-'));
  try {
    const cwd = join(sandbox, 'example');
    mkdirSync(cwd);
    writeFileSync(join(cwd, 'wololo.config.json'), '{}');
    return await openTui(makeCtx({...io, cwd}, true), {tab, once:true});
  } finally {
    rmSync(sandbox, {recursive:true, force:true});
  }
}

async function observe(input) {
  if (input === 'help' || input.startsWith('help ') || input.startsWith('tui ')) return view(input);
  if (input.startsWith('visual ')) return seenByPeople(input.slice(7)) ? 'visual' : 'nonvisual';
  if (input.startsWith('mcp ')) return mcpMentions(input.slice(4)).join(',') || 'none';
  const redirect = /^redirect (\/\S*) (\/\S*)$/.exec(input);
  if (!redirect) throw new Error('Expected visual, mcp or redirect probe');
  return errorRedirect('http://localhost' + redirect[1], 'http://localhost' + redirect[2]) ? 'error' : 'ok';
}
const outputs = [];
for (const input of inputs) outputs.push(await observe(input));
console.log(JSON.stringify(outputs));
