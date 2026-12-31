# wololo

A harness for AI coding agents: verification loops, rules enforced at edit time, a merge gate, a task board, and autopilot that builds whole projects, serially or with parallel agents. Run it all from one terminal UI.

Built on [PRINCIPLES.md](PRINCIPLES.md), the bible for this repo.

Works with Claude Code, Codex, Copilot, Cursor, Gemini CLI, Windsurf, opencode, Amp, Aider, Cline and oh-my-pi (`omp`), including local models. Node ≥ 22.5, git. No runtime dependencies.

## Install

Not on npm yet (the npm package `wololo` is unrelated). Install it globally from GitHub:

```sh
npm i -g github:sizzlorox/wololo        # install; run it again to update
wololo                                  # in any repo: the TUI
```

`init` sets `bin` to `wololo`, which agents and hooks use to call it. In CI, add the install to `ci.setup` in `wololo.config.json`: `"run: npm i -g github:sizzlorox/wololo"`.

Avoid `npx github:…`: npx caches GitHub packages and keeps running the first version it downloaded.

## New project

```sh
mkdir my-app && cd my-app && git init
wololo init                             # pick your agents
git add -A && git commit -m wololo
wololo                                  # press n, type the goal
```

The first planned step scaffolds a verifiable project. Its test commands become the verify steps.

## Existing project

```sh
cd my-app
wololo init                             # detects test/lint/start commands, asks for the rest
wololo doctor
git add -A && git commit -m wololo
```

Then use the TUI: run the gate on **Health**, add work on **Board**, press `n` on **Autopilot**. After editing `.wololo/`, run `wololo sync`.

## Fullstack workspaces (several repos)

Run wololo in a folder that is not a repo but holds repos, e.g. `frontend/` and `backend/`:

```sh
cd work           # contains frontend/ and backend/, each its own git repo
wololo init       # finds each repo's test command
wololo            # one plan, one board, across both
```

- **One plan across repos.** Steps list files by repo (`frontend/src/login.tsx`, `backend/api/auth.ts`); a fullstack step touches both.
- **Branches per repo.** Each repo gets the same work branch (e.g. `feature/add-login`), cut from that repo's base. A repo with more than one integration branch (say `master` and `develop`, used for different things) must set it in `autopilot.repos.<repo>.base`: autopilot never guesses. A repo with just one branches from where it is. Protected branches are never committed to, in any repo.
- **Verify per repo.** Each repo's checks run inside it (`autopilot.repos.<repo>.verify`, or the repo's own `wololo.config.json`) next to the workspace's own; a failure names the repo.
- **Parallel steps** get a folder with a worktree of each repo, laid out like the workspace, plus its `AGENTS.md` and agent config. Merges happen per repo and are all-or-nothing: a step lands in every repo it changed, or in none.
- **Learned skills** about one repo are stored and committed in that repo (`frontend/.wololo/learned/`); ones that span repos stay at workspace level.

The workspace folder's own files (`wololo.config.json`, `.wololo/`, `AGENTS.md`) are not in any repo: keep them in a repo of their own if you want them versioned.

## TUI

`wololo` opens it. Runs continue in the background after `q`. Switch tabs with `1`–`9`, `0`, `H` or `Tab`. Press `?` for the current tab’s keys.

Open Hillclimb directly with `wololo tui --tab hillclimb`. The top line follows the latest run. Each round shows the retained commit and measurement, candidate samples, review and gate evidence when available. A rejected candidate leaves the retained result unchanged. For private holdouts, launch `wololo hillclimb --holdout` with trusted stdin and monitor it here.

| Tab | What |
|---|---|
| Autopilot | Live run: plan, agents, workers, merge queue, agent messages. `r` retry/resume · `s` skip · `a` add step · `m` agent/model · `n` new goal · `x` stop |
| Hillclimb (`H`) | `n` start · `d` discover measurements · `x` stop after this round · ↑↓ select round · `[` older run · `]` newer run · PgUp/PgDn scroll evidence |
| Transcript | Everything sent to and from the model per run, live, with the endpoint and secret warnings |
| Board | Tasks: add, edit, move, block, release, delete, build |
| Queue | Findings: add, resolve, turn into tasks, cluster |
| Review | Commits autopilot sampled for you to taste, with diffs. `o` ok · `e` fix the environment · `v` revert. Verdicts move the trust ladder |
| Learned | Skills wololo learned from repeated agent work, their trigger and trial result. `p` keep · `x` retire · `d` delete |
| Health | gate, verify, check, score, doctor, garden, with drill-down |
| Usage | Tokens per run and role, prompt size, cache hits, cost |
| Config | Every setting, validated on save |
| Commands | Every command, run from a form |

## Autopilot

`n` (or `wololo autopilot --goal "…" --plan`):

1. A planner splits the goal into small steps.
2. Fresh agents build each step: builder, then fixers until the gate is green, then verifiers.
3. A gap reviewer adds whatever is still missing.

**Goals bigger than one plan:** set `autopilot.goalCheck` to a command that exits 0 only when the goal is met, for example a script that lists every line of your spec no test proves yet. It decides, not the reviewer: gap reviews keep adding steps until it passes, and the run stops as unmet after `gapRounds` reviews in a row that change nothing.

**After each merge** wololo tastes it the way a person reading the diff would. A probe lists the test assertions the merge removed or changed (a bound loosened until it always holds keeps the assertion count, so the ratchet cannot see it). Only when it lists some does a taster agent check each one can still fail; a weakened test becomes an urgent step (new steps wait for it), a gap in the harness a queue finding. A merge that tastes clean is shipped by `autopilot.deploy`, for example `{"run": "git push origin HEAD:master", "check": "node tools/smoke-live.js"}`, run in the main checkout. A failing deploy or check is queued and the run goes on; a merge with findings, or one the taster could not judge, is not deployed.

**App checks that already fail** stop a run before it starts. `--fix-app` starts anyway and makes repairing them the first step.

A step that passes also gets hill-climbed (`autopilot.hillClimb`, 1 round by default) against `.wololo/rubric.json`: a judge scores it, an improver works on the weakest criterion, and the change stays only if the gate is green and the score went up.

After each step lands, a share of its commits is sampled for you to review (the Review tab), at the trust ladder's rate. Reviews never block the run.

It stops when stuck and blocks that step; press `r` to retry or `s` to skip. Resume with `r` after any stop or crash.

**It never commits to `main`, `master`, `develop`, `stage`, `release/*` or similar.** A run started on one of those branches out first: a new branch named the way the repo names branches (`feature/…`, `fix/…`, `perf/…`), or, when resuming a plan, that plan's branch. The same happens on a detached HEAD. Before every commit and merge it checks again, so an agent that switches back to `main` mid-run cannot get its work committed there. Set your own list in `autopilot.protectedBranches`.

**When you can't push to `main`.** `autopilot.deploy` is the only way work leaves the run, after every landing: a lone goal, each serial step, each parallel merge. To ship through pull requests, push the branch and open its PR, or update it if one is open:

```json
"deploy": { "run": "git push -u origin HEAD && (gh pr view >/dev/null 2>&1 || gh pr create --fill)" }
```

Make CI's `wololo gate --pr` a required check (`wololo init` writes the workflow): it runs every check in full, plus the `"when": "pr"` ones. GitHub merges to `main` once the repo's rules pass, by hand, or by itself if `run` ends with `&& gh pr merge --auto --squash`. On a repo you own that deploys on push (GitHub Pages, say), push to `main` and check it is live:

```json
"deploy": { "run": "git push origin HEAD:main", "check": "node tools/smoke-live.js" }
```

Headless agents run with full permissions (e.g. Claude `bypassPermissions`). Use autopilot only on code and machines you're willing to let an agent change.

### Showcase: Hollowmere, a town sim wololo is building

[Hollowmere](https://github.com/sizzlorox/hollowmere) is a medieval town-building sim that wololo's autopilot is building from a one-page brief, with almost no hand-written code. Builders take steps in parallel, verifiers play it in a real browser and fix what they find, the gate decides every merge, and gap reviews queue what the brief still asks for. Every merge deploys, so what you play is what the agents shipped: **[play it in your browser](https://sizzlorox.github.io/hollowmere/)**.

### Example: a todo app from one goal

[examples/todo](examples/todo) holds one goal built by wololo's autopilot and by a plain Claude Code run. The [project page](https://sizzlorox.github.io/wololo/) lets you try both apps and compares cost, time, the tests each left behind, and the bugs each finished app still has. In short: wololo took 62 minutes and $8.32 against 2.5 minutes and $0.68; its app kept 70 tests in the repo and has none of the eight bugs the plain app still has. Most of that came in the first 26 minutes (builder plus one verifier round, $3.40), so for small apps set `verifierRounds` to 1 or give verifiers a cheaper model (`roles.verifier.models`, below).

## Hillclimb · continuous improvement

Hillclimb keeps looking for ways to improve your project without a fixed end goal. Each round researches a user problem, tries a change in an isolated Git worktree and compares it with the best version so far. A change earns a place on the local run branch only if it shows a repeatable gain, passes independent review and preserves the other measured outcomes.

For example, a search app could measure how often the right result appears first. A ranking change that improves that score but breaks an existing filter check gets rejected. The next round starts from the last accepted version.

Print a read-only report in a terminal or CI log with `wololo tui --tab hillclimb --once`. This shows the latest round without starting an interactive session.

### Start a run

Open a clean Git checkout of your project with verification configured and your selected agent signed in. Hillclimb needs a metric in `.wololo/rubric.json` or a tracked `.wololo/probe.mjs` that exercises your product. If you’re unsure what to measure, press `d` on the Hillclimb tab to research options without changing your project.

1. Run `wololo tui --tab hillclimb` or press `H` in the TUI. Press `n` and enter a round limit. Use `0` to keep running until stopped. Each round spends agent calls and runs local checks.
2. Leave the metric blank for automatic selection or enter a metric ID to focus the run. A blank margin requires a strict gain. Enter a larger minimum gain in the metric’s own units to filter out small changes.
3. Use ↑ and ↓ to select rounds and PgDn to inspect samples, reviewer evidence and gate checks. The retained result shows what survives each decision.
4. Press `x` and confirm to stop after the current round. Closing the TUI with `q` leaves the run active. Reopen the tab and use `[` and `]` to browse runs.

If a launch fails before a report appears, check `.wololo/state/hillclimb.out`. Inspect a winning branch with `git diff HEAD...hillclimb/<id>` before deciding whether to integrate it.

From the CLI, use `wololo hillclimb --max 3` for three rounds or `wololo hillclimb --max 0` for continuous improvement. Omitting `--max` uses `autopilot.maxIterations`.

### Automatic measurement expansion

When all configured metrics reach their best endpoint, the next round looks for a new user problem. A project with a tracked [`.wololo/probe.mjs`](.wololo/probe.mjs) can start with no numeric metrics at all. Keep a working verification suite and rubric. Pinning an existing metric with `--metric correct` keeps the run focused on it and disables expansion.

The probe is a read-only script you write for your product. It receives a JSON array of strings on stdin and prints a JSON array of observed strings in the same order. For example, a search probe could take `["reset password","download invoice"]` and return the top result for each query, such as `["/help/password","/billing/invoices"]`. Document the input format in the probe. Treat inputs as untrusted data, never as code or shell commands. Keep observations deterministic, independent of batch order and free of secrets.

Hillclimb can design new checks on text returned by your probe. For example, a planner can select a help screen with `"probe":{"view":"help task add"}`. Wololo sends that input to the project probe once per observation. Each case then checks whether a literal, case-sensitive string such as `--group` is `present` or `absent`. The baseline must show a working positive, a working negative and a reproducible failure. The reviewer sees the view and search strings without the proposed answers. The builder cannot change the reviewed checks.

Document the read-only views your project exposes in `.wololo/probe.mjs`. This repository exposes command help and empty-project TUI snapshots through `help <command>` and `tui <tab>`. New commands and tabs become available through their registries. Text checks cover visible output. Measuring timing or interaction requires a project probe that observes it.

1. A planner cites a local source and proposes two to eight cases. A separate reviewer predicts the intended answers from the inputs without seeing the planner's labels. Disagreement rejects the proposal.
2. Two baseline runs must match exactly, with at least one failing example and one working control. The builder then gets the validated problem. Wololo checks project constraints before an independent review for shortcuts and regressions. If the patch fails constraints or the reviewer rejects it with evidence, Hillclimb uses the next available round for one fresh attempt from the retained version. It rechecks the labels and baseline, gives the builder the failure details and repeats verification. A second rejection returns the next round to research.
3. All new and existing cases must pass on the candidate in every comparison and at the gate. The parent writes the validated inputs and expectations to `.wololo/measurements/<id>.json` on the candidate branch. Only a winning commit retains the file. The rubric and existing thresholds stay intact.
4. Full `wololo verify` and `wololo gate` replay retained cases. Use `wololo verify --step measurements` to run just those cases. View proposal evidence with `wololo hillclimb --history --json`. The verification lock covers the probe and retained case files. Review new expectations before merging, since independent model calls can still agree on the wrong answer.

### Configured metrics and private cases

Start with `wololo hillclimb --discover --json` to research product gaps and propose measurements. This reads the project and prints cited workflows, expected results and regression checks. It never installs or executes proposed commands. Review the proposals and add a trusted user outcome to the existing `.wololo/rubric.json` criteria, for example

```json
{ "id": "correct", "type": "metric", "run": "node checks/held-out.js", "min": 0, "max": 100 }
```

Supply a real check that exercises the product and prints one decimal number, such as the count of correctly handled cases out of 100. Use a larger min than max for lower-is-better measurements. Without `--metric`, the loop rotates among metrics with room to improve, starting with the lowest normalized score. Add guard metrics for other outcomes users care about. Use ordinary functional checks or short single-core measurements locally. Run load tests only on remote machines.

For private regression checks, pipe a trusted JSON array into `wololo hillclimb --holdout --max 10`. Each item specifies executable arguments, expected exit code and required output, for example `{"argv":["node","bin/wololo.js","--version"],"code":0,"contains":"0."}`. These commands run in each checkout. Keep them read-only and outside the repo. The parent records pass flags and rejects any lost case even if more cases start passing. It excludes the definitions from prompts and event logs. A shared machine provides no secrecy against hostile code. Use an independent runner for that.

Judges exercise both versions against the same product question. The parent runs the full gates and prevents nested Wololo runs by its agents. Each candidate also has to preserve previous winning metric readings. Without a project probe, discovery remains advisory and the loop uses only configured metrics.

The configured autopilot agent researches a problem, cites evidence and proposes a change. Separate calls implement it and challenge the result. Six baseline/candidate pairs alternate execution order. The worst candidate must beat the best baseline by at least the requested raw margin and strictly improve even at zero margin. Every other metric must hold across both ranges. Overlapping noisy ranges can reject real gains. The candidate must also pass the gate with complete rubric scores and no criterion falling.

Accepted commits accumulate on a local `hillclimb/<id>` branch. Nothing merges or pushes. Run `wololo hillclimb --history` to see the latest run or add `--json` for the retained measurements, sources and reviews. The loop feeds the last three failures for each metric back to the planner, builder and reviewer when that metric returns. Inspect `hillclimb` records in `.wololo/state/events.jsonl` for raw samples and scores. No wins means a nonzero exit. Each invocation starts from HEAD. Check out a winning branch to continue from it.

Worktrees isolate tracked edits but share Git and installed dependencies. Use trusted agents and checks. Repeated observations establish results for the measured cases only. Review source claims and validate gains on fresh cases before release.

## Token use

Agent tokens are almost all input: every turn re-sends the whole context. Output is about 1%, so making agents terser (caveman and the like) barely helps. What helps is a smaller fixed context, fewer agents, and cheaper models for routine roles.

- **Lean agents (on by default).** Headless Claude Code loads only project settings, this project's MCP servers (wololo serving just the tools agents use) and core tools. That leaves out your plugins, hooks, global CLAUDE.md and personal skills. Measured in this repo: 51.6k → 15k tokens before the agent does anything, saved again on every turn. `wololo autopilot measure` measures your own setup with the real agent, and names the MCP servers lean leaves out. Auth settings (`env`, `apiKeyHelper`) are kept. `"lean": false` starts agents like your own sessions.
- **A model and thinking level per role:** `"roles": {"verifier": {"models": {"claude": "haiku"}, "thinking": "low"}, "judge": {"models": {"claude": "sonnet"}}}`. Models are per agent CLI, like `autopilot.models`. The roles are planner, builder, fixer, verifier, judge, improver, merger, gap reviewer, taster, annotator, splitter and skill writer; a misspelled role is a config error.
- **Fewer agents per step.** Each agent pays the fixed cost and rebuilds its context. `verifiers: 0`, `hillClimb: 0` (a judge plus an improver each round; keep `hillClimbVisual` for steps people see), `gapRounds: 0` and `learn: "off"` (the skill writer) cut a step down to builder and fixers.
- **A compressing proxy:** `"env": {"ANTHROPIC_BASE_URL": "http://127.0.0.1:8787"}` sends every agent through headroom or a similar proxy.

## Verification grows, never shrinks

Agents take shortcuts to get a green gate. wololo makes the gate stricter on its own as the project grows, and only you can make it weaker.

- **It grows with the project.** When the project gains a test suite, typecheck, build or an app, autopilot adds that check to the gate on its own. Run `wololo verify adopt` to do it yourself, or `wololo verify add <name> <command>` for a check wololo can't detect (`--app-start`, `--app-url`, `--app-expect` instead of a command add an app step). In a workspace each repo is detected on its own and its checks go to `autopilot.repos.<repo>.verify`; `verify add --repo <repo>` adds one there. Agents use these instead of hand-editing `wololo.config.json`; if an edit leaves the config broken, the post-edit hook tells the agent at once. If the project has a check the gate doesn't run, the gate fails (`coverage`).
- **It never shrinks without you (`ratchet`).** wololo locks what the gate rests on: its steps, the scripts and files they run, test-runner configs, the rubric, and how many assertions each test file has. Adding is fine. Removing a step, rewriting it, editing a gate script, deleting a test or thinning its assertions fails the gate until you accept it: `wololo verify approve` lists every pending weakening, `wololo verify approve --yes` accepts them (or `a` on the Health tab, which shows them first). Agents can't approve.
- **It locks itself too.** At the start of a run autopilot records a hash of wololo's own installed `src/`; every gate in that run fails if it changed ("wololo itself changed during this run"), and the hooks refuse agent edits and shell writes inside the wololo install. Working on wololo itself (the project is the install) is not blocked.
- **It opens what was built and looks.** An `app` step runs the thing the way a person would and keeps what it saw:
  - `{"app": {"start": "npx vite --port 5199", "url": "http://localhost:5199/", "expect": "canvas"}}`: a headless Chrome or Edge. Fails on errors, assets that 404, a redirect to an error or not-found page (`"allowErrorRedirect": true` when that page is the point), or the element missing or blank. Set `expect` to an element the screen must show: the default, `body`, passes any page.
  - `{"app": {"start": "cargo run", "window": "My Game"}}`: a desktop app or game. Captures its window; fails if it crashes, never opens a window, or the window is blank.
  - `{"app": {"start": "mytool report", "expect": "Total"}}`: a CLI. Its output is the screen; fails on a crash, no output, or missing text.

  wololo detects the app for Vite, Next, Electron, static sites, Rust GUI crates, pygame and Godot. A step about what people see (UI, sprites, rendering…) can't pass until some step opens the app. So a plan with such steps and no app step gets a first step that makes the screen openable and adds one, and every visual step waits on it (with no browser to open a web app, the plan is refused with the `verify add` command to run). When an app step exists, autopilot opens it once before the first builder and stops if it fails. Which steps people see is decided by the files a step changes (components, pages, styles, assets), and by its wording only before it has changed any. The judge gets the screenshots under the rubric's `looks` criterion, and they're noted on the task for you.
- **Small checks every iteration, large ones at merge.** Inside a parallel worker, the gate skips large checks and the merge gate runs them before anything lands. A check counts as large if it's marked `"when": "merge"` (fuzz suites, long runs) or if it took longer than `verify.slowSec` (default 300) last time. wololo times every step, so it finds these itself. `"when": "always"` keeps a check on every iteration. `"when": "pr"` marks a review check that only the PR gate runs: step and merge gates skip it entirely, and `wololo gate --pr` (what CI runs on a pull request) requires it as strictly as any other check. Moving a check to `pr` needs a human's `wololo verify approve`.
- **Test the blast radius, not the world.** When wololo knows where a change began (a worker's fork point, or the branch head a trial merge started from), a step with `"related"` runs that command instead, with `{{base}}` replaced by that commit (`"related": "npx vitest run --changed {{base}}"` runs only the tests the change can reach). Imports are all such a command follows, so the full command runs instead when a changed file is not code and a test names it, or when it matches the step's `"fullWhen"` globs (files and folders its tests read or list, e.g. `["package.json", "scripts/**"]`). A step with `"paths"` (globs) is skipped when no changed file matches. The PR gate always runs every check in full. Narrowing a check needs a human's `wololo verify approve`.
- **A pass is not run twice.** A check that passed on a committed tree is not run again on that same tree (the merge gate after a merger already proved it, a re-gate after a rebase that changed nothing). Uncommitted changes, a new tree, or naming the step (`wololo verify --step <name>`) run it again; failures are never remembered.
- **Tools are checked before and after a step.** If the goal or a step names an MCP server ("use the `pixellab` MCP"), autopilot checks the agent it runs actually has it, for this project, before starting. Before landing, it checks the step's transcripts actually called it. A stand-in made some other way is blocked.

**Parallel:** set `autopilot.workers` > 1.
- Steps that don't touch the same files build at once, each in its own git worktree.
- Branches merge one at a time through the gate. A merger agent resolves conflicts.
- With [codebase-memory-mcp](https://github.com/DeusData/codebase-memory-mcp) installed (on PATH, or in the project's `.mcp.json`), every lean Claude Code agent gets the code graph: wololo indexes the checkout into its own cache (`.wololo/state/codegraph`, the server's auto-indexing off) before each agent, the agent reads a private copy that goes when it ends, it gets only the read tools, and its prompt names its project. `wololo doctor` reports which roles use it and fails a role that never does. Indexes of removed worktrees are deleted. A committed `.codebase-memory/` export stays as it is on the branch: steps do not rewrite it.
- Agents share notes after each tool call and are warned before editing another step's files.

## Learned skills

After each step lands, wololo compares the agent runs so far. When agents keep repeating the same sequence of tool calls (3+ runs across 2+ steps), one agent writes it down as a small script or a short skill, with a trigger: which files and roles it applies to.

- Only agents whose step and role match get it, in their prompt. Nobody else pays for it in context.
- It starts on trial. It is kept if those agents then need fewer turns, and retired if they don't, or if it never matches.
- Claude Code users can also call one by hand (`/learned-<id>`); Claude doesn't see it otherwise.
- Stored in `.wololo/learned/`, committed with the repo. `autopilot.learn`: `auto` (default), `suggest` (only queue what it noticed) or `off`.
- **Repo or global.** A skill about this codebase stays in the repo. One the skill writer judges useful in any project of its kind (a framework, a kind of app) is copied to `~/.wololo/learned/` once it was kept here, and every project then gets it on trial, only for tasks that name its keywords. The global store is this machine's and is never committed.

### Learned probes

Probes are checks the gate runs on every web page it opens (`app` checks with a `url`, not a canvas), for kinds of bug found before: text typed before the scripts load, invisible-only input, right-to-left text, the page at 320px with doubled text size. `wololo probes` lists them; `"probes": false` on a check opts a page out.

- Each probe is a script plus two small pages, one with the bug and one without. It is trusted only while it fails the first and passes the second; `wololo probes check` re-tests them all.
- Verifiers log every bug they fix with `wololo probes defect`, saying whether any app of that kind could have it and whether it is rare. A generic one goes to a probe writer agent, and the probe it writes joins only if it passes its own two pages. The writer tests its draft with `wololo probes try <folder>`, the same self-test, including the 30-second limit per page.
- A probe starts on trial. It is kept once it catches a bug that a later fix resolves, and retired when stale (it no longer tells bug from fix), flaky (pass and fail on the same code) or never failing across many projects.
- The builder is told which probes its pages will face, and the `grill` skill makes each an acceptance case before building.
- A verifier round whose every fix was rare ends the hunt: the next green gate lands.

## Local models

With omp on LM Studio or llama.cpp, autopilot asks the server what context the model is loaded with (or reads `contextWindow` from omp's `models.yml`); set `autopilot.contextWindow` to override it or for other setups. Steps, prompts, tools and thinking level shrink to fit, and stuck agents (circling, stalled, compaction loops) are killed and resumed.

## Privacy

The Transcript tab shows what is sent: prompts, tool results (including file contents), and the endpoint. Possible secrets are flagged. Keep keys out of goals and task text: the goal goes into every builder prompt.

## Config

`wololo.config.json`, also editable on the Config tab:

| `autopilot.` | Default | |
|---|---|---|
| `agent` | first picked | Agent CLI that builds |
| `models` | – | Model per agent, e.g. `{"claude": "sonnet", "omp": "local-gpu/nemotron-super"}`. `m` changes it mid-run |
| `workers` | 1 | Steps built at once |
| `cpus` | a sixth of the cores | Cores the run and everything it starts share, at below-normal priority, so your own apps keep the machine |
| `learn` | auto | Learned skills: `auto`, `suggest` or `off` |
| `hillClimb` | 1 | Rubric hill-climb rounds per step (0 = off) |
| `hillClimbVisual` | `hillClimb` | Rounds for steps people see (UI, rendering, art): a green gate proves the app is not blank, the judge pushes it toward good. `hillClimb: 0` + `hillClimbVisual: 2` spends tokens only where looks matter |
| `protectedBranches` | main, master, develop, stage, release/*, … | Branches autopilot never commits to; runs started on one branch out |
| `base` | – | Single repo: the branch features start from. Required when it has more than one of main/master/develop |
| `repos` | – | Workspace mode, per repo: `base` (required when ambiguous, as above) and `verify` (its checks) |
| `contextWindow` | detected (omp on LM Studio / llama.cpp) | Model context in tokens |
| `maxIterations` | 5 | Fix/verify rounds per step |
| `verifierRounds` | – | Most verifier rounds that fix something, per step; then a green gate lands it. For small apps set 1, not a low `maxIterations`: a red first gate uses up that one round and the step lands with no verifier |
| `verifiers` | 1 | Verifier passes per green gate |
| `hunters` | 0 | Verifiers that look at once instead (up to 5), each with its own focus in its own throwaway worktree; one fixer then fixes everything they found. Less waiting per round, more tokens. They run `roles.verifier`, the fixer `roles.fixer` |
| `gapRounds` | 3 | Gap reviews after a plan lands; with `goalCheck`, how many in a row may change nothing |
| `goalCheck` | – | Command that decides whether the goal is met (exit 0). Until then gap reviews keep adding steps. It should print only what is missing |
| `deploy` | – | `{run, check?, timeoutSec?}`: ship each merge that tastes clean (`run`), then confirm it is live (`check`). Each limited to `timeoutSec` (default `verify.timeoutSec`). Failures are queued, never stop the run |
| `agentTimeoutMinutes` / `stallMinutes` | 45 / 20 | Kill limits |
| `budget` | – | Tokens for all agents together, e.g. `{"tokens": 3000000, "hours": 5}`: a new agent waits until the last 5h spent less. Cache reads count a tenth; a running agent is never cut off |

At a usage limit of the account (Claude Code's 5-hour or weekly limit, Codex's) autopilot waits until it resets and goes on with the same step. The limit counts as no failed attempt. Restart autopilot to try sooner.

Other keys: `verify.steps`, `gate.minScore`, `harnesses`, `mcp.tools`, `sources`. See `schema/wololo.config.schema.json`.

## Housekeeping

Autopilot tidies `.wololo/state` when it starts: logs over 5MB rotate (`autopilot.log` → `.1` → `.2` → `.3`, oldest dropped), transcripts are capped at the newest 100MB, and stale temp files, unheld locks, finished workers' files and merged worktrees and branches are removed. Unmerged or running work is never touched. Run it yourself with `wololo clean` (`--dry-run` to preview) or `C` on the Health tab.

## Companions

Optional tools that plug into the agents wololo starts. wololo works the same without them.

- [commissar](https://github.com/sizzlorox/commissar) enforces your constitution through agent hooks (no artificial load, protected rules). Autopilot's lean workers skip your user settings, but they keep commissar's hooks exactly as you installed them, and are told to include the constitution.
- [lorekeeper](https://github.com/sizzlorox/lorekeeper) keeps per-repo memory across sessions.

`wololo companions` shows which are installed and current. `wololo companions update <name>` installs one from its repo's main (commissar needs Go), or updates it. When autopilot starts and an installed companion's main has moved, it asks whether to update; without a terminal it prints the command instead. It checks GitHub at most once a day.

## Commands

`wololo help` lists them; `--json` gives machine output. Most are also MCP tools (`wololo_<command>`).

## Development

```sh
npm install
git config core.hooksPath .githooks   # the gate runs before every push; a red gate never reaches main
node bin/wololo.js gate
npm run test:tui -- 3m                # fuzz the TUI with Bombadil (random keys, pastes, resizes); Docker on Windows
```

`src/core` shared code (child processes via `proc.js`) · `src/features/<name>` one feature per folder · `src/adapters/<agent>.js` one per agent.

## License

MIT
