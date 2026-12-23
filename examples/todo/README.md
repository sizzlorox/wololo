# Example: one goal, a todo app

The same goal ([GOAL.md](GOAL.md)) built twice with the same model (Claude Opus):

| Build | How | Try it | Source |
| --- | --- | --- | --- |
| With wololo | `wololo init`, then `wololo autopilot --goal "$(cat GOAL.md)" --plan` | [live](https://sizzlorox.github.io/wololo/examples/with-wololo/) | [docs/examples/with-wololo](../../docs/examples/with-wololo) |
| Without wololo | One `claude -p` in a default Claude Code: no user settings, hooks, plugins, memory or MCP servers | [live](https://sizzlorox.github.io/wololo/examples/without-wololo/) | [docs/examples/without-wololo](../../docs/examples/without-wololo) |

| | With wololo | Without wololo |
| --- | --- | --- |
| Time | 62 min | 2.5 min |
| Cost (Claude Code's own figure) | $8.32 (+$0.88 lorekeeper notes) | $0.68 |
| Tests kept in the repo | 25 unit, 45 browser | 11 unit |
| Bugs still in the finished app (of the eight wololo's verifiers found) | 0 | 8 |

The [project page](https://sizzlorox.github.io/wololo/#example) has the bug list, where the time and money went round by round, and why it can be worth it.
The copies under `docs/examples/` are the apps as built, without their test files.

## Rerun it

```sh
mkdir todo && cd todo && git init
cp path/to/wololo/examples/todo/GOAL.md . && git add -A && git commit -m "docs: write the goal"
wololo init
git add -A && git commit -m "chore: set up wololo"
wololo autopilot --goal "$(cat GOAL.md)" --plan
```

For the comparison, run a plain agent on the same goal in another empty repo. Agent output varies from run to run, so your numbers and bugs will differ.

## The histories

### With wololo (62 min)

```
chore: set up wololo (npx wololo init)
docs: write the goal
chore: one worker at a time
feat: add the todo web app                                                        builder, 15 min
fix: open the right edit, keep other tabs' renames and keep the focus in sight    verifier round 1
fix: do not end an edit in the middle of the next mouse press                     verifier round 1
fix: fit very large text, refuse invisible todos and keep a half-typed one        verifier round 1
fix: keep typing when a tab is killed, focus on a double-click, serve a drive root  verifier round 2
fix: do not undo other tabs' changes after a failed save                          verifier round 2
fix: keep renames when a killed tab returns, do not end an edit on Safari's composing Enter  verifier round 3
fix: save an edit on leaving it after a right-click on macOS or Linux             verifier round 4
fix: show Hebrew and Arabic right to left in both text fields                     verifier round 4
fix: keep what is typed before the scripts arrive on a slow connection            verifier round 5
fix: do not take the focus from a new todo when an edit comes back                verifier round 5
```

### Without wololo (2.5 min)

```
docs: write the goal
Build the todo app
```
