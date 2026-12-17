/** @type {import('./types.js').Adapter} */
export default {
  id: 'codex',
  label: 'OpenAI Codex CLI',
  binary: 'codex',
  skillDirs: ['.agents/skills'],
  model: (m) => ['--model', m],
  stream: ['--json'],
  headless: (prompt) => ['codex', 'exec', '--sandbox', 'workspace-write',
    ...(process.env.WOLOLO_STATE ? ['--add-dir', process.env.WOLOLO_STATE] : []),
    ...(process.env.WOLOLO_CODEX_NETWORK === '1' ? ['-c', 'sandbox_workspace_write.network_access=true'] : []),
    `${prompt}\n\nSandbox exception to commit instructions: .git is read-only. Leave verified edits in the working tree. Wololo will commit after the gate passes. Do not block on Git writes.`],
  ops: (ctx) => [
    {
      kind: 'block',
      path: '.codex/config.toml',
      style: 'hash',
      content: `[mcp_servers.wololo]\ncommand = ${JSON.stringify(ctx.mcp.command)}\nargs = ${JSON.stringify(ctx.mcp.args)}`,
    },
  ],
  notes: ['Codex reads AGENTS.md natively and loads project .codex/config.toml only for trusted projects.'],
};
