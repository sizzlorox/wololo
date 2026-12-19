// Read-only product observations for hillclimb. Input and output are JSON arrays of strings.
// visual <task description> -> "visual" or "nonvisual" before a diff exists.
// mcp <goal text> -> required server names in order, comma-separated, or "none".
// redirect <requested path> <landed path> -> "error" or "ok" for a web app check.
import { readFileSync } from 'node:fs';
import { seenByPeople } from '../src/features/guard/coverage.js';
import { mcpMentions } from '../src/features/guard/tools.js';
import { errorRedirect } from '../src/features/verify/app/web.js';

const inputs = JSON.parse(readFileSync(0, 'utf8'));
const outputs = inputs.map(input => {
  if (input.startsWith('visual ')) return seenByPeople(input.slice(7)) ? 'visual' : 'nonvisual';
  if (input.startsWith('mcp ')) return mcpMentions(input.slice(4)).join(',') || 'none';
  const redirect = /^redirect (\/\S*) (\/\S*)$/.exec(input);
  if (!redirect) throw new Error('Expected visual, mcp or redirect probe');
  return errorRedirect('http://localhost' + redirect[1], 'http://localhost' + redirect[2]) ? 'error' : 'ok';
});
console.log(JSON.stringify(outputs));
