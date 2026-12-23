# Example: one goal, a todo app

The same goal ([GOAL.md](GOAL.md)) built three times with the same model (Claude Opus):

| Build | How | Try it | Source |
| --- | --- | --- | --- |
| With wololo, run 1 | `wololo init`, then `wololo autopilot --goal "$(cat GOAL.md)" --plan` | [live](https://sizzlorox.github.io/wololo/examples/with-wololo/) | [docs/examples/with-wololo](../../docs/examples/with-wololo) |
| With wololo, run 2 | The same, after the verifier and builder prompt changes in this release | [live](https://sizzlorox.github.io/wololo/examples/with-wololo-v2/) | [docs/examples/with-wololo-v2](../../docs/examples/with-wololo-v2) |
| Without wololo | One `claude -p` in a default Claude Code: no user settings, hooks, plugins, memory or MCP servers | [live](https://sizzlorox.github.io/wololo/examples/without-wololo/) | [docs/examples/without-wololo](../../docs/examples/without-wololo) |

The [project page](https://sizzlorox.github.io/wololo/#example) compares them: tokens, time, cost, tests, and the bugs each finished app still has.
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

### With wololo, run 1 (49 min)

```
Set up wololo (npx wololo init)
Write the goal
One worker at a time
feat(todos): add the static todo web app
fix(todos): keep the click that ends the edit of a long todo
fix(todos): delete only one todo while Enter is held
fix(todos): do not add a half-typed todo while Enter is held
fix(serve): start when the project is opened through a linked folder
```

### With wololo, run 2 (62 min)

```
chore: set up wololo (npx wololo init)
docs: write the goal
chore: one worker at a time
feat: add the todo web app
fix: open the right edit, keep other tabs' renames and keep the focus in sight
fix: do not end an edit in the middle of the next mouse press
fix: fit very large text, refuse invisible todos and keep a half-typed one
fix: keep typing when a tab is killed, focus on a double-click, serve a drive root
fix: do not undo other tabs' changes after a failed save
fix: keep renames when a killed tab returns, do not end an edit on Safari's composing Enter
fix: save an edit on leaving it after a right-click on macOS or Linux
fix: show Hebrew and Arabic right to left in both text fields
fix: keep what is typed before the scripts arrive on a slow connection
fix: do not take the focus from a new todo when an edit comes back
```

### Without wololo (2.5 min)

```
docs: write the goal
Build the todo app
```
