import { diffHint } from '../../core/repos.js';

// Prompts are thin: they point at skills (the workflow) and hand over the gate output (the facts).

/**
 * What people really do that a builder's own checks miss: each was a defect verifiers found in a built app
 * (the todo example: a click lost to a row that grew on blur, a held Enter deleting todo after todo and then
 * submitting half-typed text, a server that would not start from a linked folder). Builders get it to
 * avoid them; verifiers to try them.
 */
const USER_HABITS = [
  'Try what people really do, not only what the goal lists: hold a key down (auto-repeat), look where focus lands after something is removed, saved or cleared, press the mouse on a control while the layout is about to change, use a narrow screen, reload in the middle of a task, and start the app from an unusual path (a linked folder, spaces in the name).',
];

/**
 * What a builder needs to know about the harness, so it does not read wololo's own files and help text to
 * find out (the todo example: its first five commands read ~47k characters of rubric, generated files, CI,
 * recall, queue, board and --help, which then rode along on every later turn).
 * @param {string} bin
 */
const HARNESS_LINES = (bin) => [
  `The harness is set up already: you do not need to read .wololo/, wololo.config.json, the CI workflow or \`${bin} --help\`. What you need: \`${bin} gate\` is the bar; \`${bin} verify add <name> "<command>"\` (or \`--app-start\` and \`--app-url\` for a page to open) adds a check the gate runs from then on; \`${bin} recall "<topic>"\` finds earlier sessions on this project when you need history.`,
  SCRATCH_LINE,
  gateLine(bin),
];

/** mechlore: agents backgrounded the gate and slept 240-420 s before reading its log, 16% of a day's agent time. @param {string} bin */
const gateLine = (bin) => `Run \`${bin} gate\` in the foreground with the shell's longest timeout: it returns when its checks do. Never start it in the background and sleep until its log looks done.`;

/** mechlore: agents left full-size screenshots in /tmp that nothing removed; $TMPDIR is the run's own folder, swept after it */
const SCRATCH_LINE = 'Scratch files you make (screenshots, captures, probe scripts) go in $TMPDIR, never in /tmp or the repo: it is this run\'s own folder and is deleted after the run.';

export const VERIFIER_FOCUS = [
  'edge cases and invalid input',
  'error paths and failure handling',
  'state, concurrency and ordering',
  'the user-facing contract (API, CLI or UI) exercised end to end',
  'security and data handling',
];

/**
 * @param {string} bin
 * @param {string} failures
 * @param {{ retry?: boolean, rules?: string[] }} [opts]
 */
export function fixerPrompt(bin, failures, opts = {}) {
  return [
    'You are the fixer in an autopilot loop. The merge gate is red.',
    ...(opts.retry ? ['A previous fix attempt did not change this failure. Re-read the error, question your assumptions and try a different approach.'] : []),
    'Follow the `verify` skill (.wololo/skills/verify/SKILL.md). Fix root causes, not symptoms; never weaken a test, rule or rubric to go green.',
    'If a failure is caused by the environment (missing rule, flaky step, unclear convention), fix the environment and say so in the commit message.',
    `When \`${bin} gate\` passes, commit with a message that explains why, then stop.`,
    SCRATCH_LINE,
    gateLine(bin),
    ...(opts.rules ?? []),
    '',
    'Gate output:',
    failures,
  ].join('\n');
}

/** What counts as a defect, for whoever looks for one. */
const REAL_DEFECT = 'A real defect is one a user, the running program or real data can hit. Hand-picked extreme values (1e38, denormals, NaN) fed to internal code are not findings unless such input actually reaches it.';

/** @param {string} bin */
const defectLine = (bin) =>
  `Log each defect you fixed: \`${bin} probes defect "<what a user saw>" --reproduce "<the steps>" --generic yes|no --rare yes|no\`. Generic: yes when any app with this kind of page (a form, a list, an editor) could have it, the usual case for interaction, focus, input and layout bugs; no only when it comes from this codebase's own logic. Rare: yes when most users would never hit it (a platform you cannot run here, a timing race, an unusual setting); no when an ordinary user doing an ordinary thing hits it. Be honest about rare: a round whose finds are all rare ends the hunt.`;

/**
 * @param {string} bin @param {string} focus @param {string} [base]  commit the task started from
 * @param {{ large?: { name: string, why: string }[], unchanged?: string }} [opts]  large: checks the merge gate runs, not the agent;
 *   unchanged: the task, when nothing changed since it began (there is no diff to review)
 */
export function verifierPrompt(bin, focus, base, opts = {}) {
  return [
    `You are a verifier agent. Fuzz the current change with a focus on: ${focus}.`,
    'If unable to perform verification, start your final answer with WOLOLO_BLOCKED: followed by the reason.',
    // Without a base, "the current change" reads as the latest commit, which is the previous verifier's fix:
    // each verifier then fuzzes that fix deeper and the loop never converges.
    ...(opts.unchanged !== undefined
      ? [
          'Nothing changed since this task began: there is no diff to review. The builder says it was already done (by an earlier step) or did nothing. Do not block because there is no change.',
          'Check the task against the code as it is now, by running and using it. Already met: change nothing and say so. Not met: implement what is missing (a failing test first, then the code), make the gate green, and commit. Block only if you cannot do either.',
          ...(opts.unchanged ? ['The task:', opts.unchanged] : []),
        ]
      : base ? [`The change is the whole task: ${diffHint(base)} (its commits plus the working tree), not just the latest commit.`] : []),
    'Follow the `verify` and `tdd` skills. Actually run and use what was built (hands and eyes), do not just read the diff.',
    REAL_DEFECT,
    ...USER_HABITS,
    // the todo example: four rounds each found one bug and stopped, and each next verifier re-read the whole
    // project to find the next one (~40k tokens and ~5 minutes a round)
    'Hunt first, fix after: try the whole change for your focus and list every real defect you find before you fix any. Then fix them all: for each, a failing test that proves it, then the fix. Do not stop at the first defect.',
    // each full gate is ~20-90 s and autopilot runs it again before the next round anyway; skipping it per fix
    // risks a later fix breaking an earlier test, which then costs a fresh fixer agent, so: targeted, then once
    `After each fix, run only the tests that cover what you changed. Run the full \`${bin} gate\` once, after the last fix, then commit (one commit per finding is fine).`,
    // feeds the probe writer (features/probes/learn.js): a generic defect becomes a check every project's gate runs
    defectLine(bin),
    `If you find nothing real, change nothing. Do not add tautological tests or cosmetic edits: a changed tree means you found something.`,
    SCRATCH_LINE,
    gateLine(bin),
    `Gate command: ${bin} gate`,
    ...largeLine(bin, opts.large),
  ].join('\n');
}

/**
 * One of several verifiers looking at once (autopilot.hunters): it reports, one fixer then fixes.
 * @param {string} bin @param {string} focus
 * @param {{ base: string, goal: string, file: string, large?: { name: string, why: string }[] }} o  file: where its findings go
 */
export function hunterPrompt(bin, focus, o) {
  return [
    `You are a verifier agent that hunts and reports. Fuzz the current change with a focus on: ${focus}.`,
    'If unable to perform verification, start your final answer with WOLOLO_BLOCKED: followed by the reason.',
    ...(o.goal ? ['The task it must do:', o.goal] : []),
    ...(o.base ? [`The change is the whole task: ${diffHint(o.base)}, not just the latest commit.`] : []),
    'Actually run and use what was built (hands and eyes), do not just read the diff.',
    REAL_DEFECT,
    ...USER_HABITS,
    'Do not fix anything: another agent fixes everything found. This folder is a copy that is thrown away when you stop, so nothing you change here is kept.',
    `The gate (\`${bin} gate\`) just passed on this code: do not run it or the whole test suite again. Spend your time on what the tests do not cover.`,
    'Other verifiers are looking at the same time, in their own copies, with other focuses. Start any server on a free port you picked, never the project\'s usual one: theirs may be on it, and you would be testing their copy.',
    `Write what you find to ${o.file} as JSON, again after each find so nothing is lost if you are cut off: {"findings": [{"title": "what a user sees go wrong", "reproduce": "the exact steps or command, what happened and what should have", "where": "file:line when you know it", "generic": false, "rare": false}]}`,
    'Reproduce each one before you report it. generic: any app with this kind of page or command could have it. rare: most users would never hit it.',
    'Report every real defect you find, not only the first. Found none: write {"findings": []}. A hunt with no file counts as one that did not happen.',
    SCRATCH_LINE,
    ...largeLine(bin, o.large),
  ].join('\n');
}

/**
 * @param {string} bin @param {import('./hunt.js').Finding[]} findings
 * @param {{ base: string, resumed?: string, rules?: string[], large?: { name: string, why: string }[] }} o  resumed: why the fixer before this one stopped
 */
export function huntFixerPrompt(bin, findings, o) {
  return [
    'You are the fixer in an autopilot loop. The merge gate is green; verifiers then tried to break the change and reported the defects below.',
    'If unable to fix them, start your final answer with WOLOLO_BLOCKED: followed by the reason.',
    ...(o.base ? [`The change they looked at: ${diffHint(o.base)}.`] : []),
    ...(o.resumed ? [`A fixer before you was cut off (${o.resumed}). See git log and git status for what it already fixed, and go on from there.`] : []),
    'Follow the `verify` and `tdd` skills. Read all of them first: they were found separately, so some may be the same defect or share a cause. For each: reproduce it with a failing test, then fix the root cause.',
    'One that does not reproduce, or that no user, running program or real data can hit, is not a defect: leave the code alone and say why in your final answer.',
    '',
    'Findings:',
    ...findings.map((f, n) => [`${n + 1}. ${f.title}`, ...(f.reproduce ? [`   reproduce: ${f.reproduce}`] : []), ...(f.where ? [`   where: ${f.where}`] : []), `   the verifier says: generic ${f.generic ? 'yes' : 'no'}, rare ${f.rare ? 'yes' : 'no'}`].join('\n')),
    '',
    `After each fix, run only the tests that cover what you changed. Run the full \`${bin} gate\` once, after the last fix, then commit (one commit per finding is fine) and stop.`,
    defectLine(bin),
    SCRATCH_LINE,
    gateLine(bin),
    ...largeLine(bin, o.large),
    ...(o.rules ?? []),
  ].join('\n');
}

/**
 * @typedef {object} Handoff  What a fresh builder needs to know about the plan it is part of.
 * @property {string} goal
 * @property {string[]} done
 * @property {string[]} next
 * @property {string} [task]
 * @property {string[]} [answers]  What a person wrote after the step was last blocked (see answers)
 */

/**
 * A person's answer to a blocked step: the notes added after its last block, minus autopilot's own.
 * @param {string[]} notes  board task notes, each `<iso time> <text>`
 */
export function answers(notes) {
  const i = notes.findLastIndex((n) => / blocked: /.test(n));
  if (i < 0) return [];
  return notes
    .slice(i + 1)
    .map((n) => n.replace(/^\S+ /, ''))
    .filter((n) => !/^(autopilot|reopened|split into|re-annotated)\b/.test(n));
}

/**
 * @param {string} bin
 * @param {string} goal
 * @param {{ handoff?: Handoff, rules?: string[], resume?: { reason: string, landed: string[], dirty?: string[] }, peers?: Peers, large?: { name: string, why: string }[], probes?: string[] }} [opts]  probes: what the gate's learned probes check, one line each
 */
export function builderPrompt(bin, goal, opts = {}) {
  const h = opts.handoff;
  const r = opts.resume;
  return [
    'You are the builder in an autopilot loop.',
    'If unable to implement or verify the task, start your final answer with WOLOLO_BLOCKED: followed by the reason.',
    ...(h
      ? [
          '',
          `This is one small step of a larger plan. Overall goal: ${h.goal}`,
          `Already done: ${h.done.length ? h.done.join('; ') : 'nothing yet'}`,
          ...(h.next.length ? [`Later steps (do NOT build them now): ${h.next.join('; ')}`] : []),
          ...(h.task ? [`Your board task is ${h.task}: read its notes with \`${bin} task list --json\` if you are resuming.`] : []),
          ...(h.answers?.length ? ['This step was blocked and a person answered. Their decision overrides anything else here:', ...h.answers.map((a) => `- ${a}`)] : []),
        ]
      : []),
    '',
    ...(opts.peers ? peerLines(bin, opts.peers) : []),
    'Implement this feature:',
    '',
    goal,
    '',
    ...(r
      ? [
          `The previous builder did not finish (${r.reason}). Continue from where it stopped; do not start over.`,
          r.landed.length ? `It committed: ${r.landed.join('; ')}` : 'It committed nothing.',
          ...(r.dirty?.length ? [`It left these uncommitted (git status): ${r.dirty.join(', ')}`] : []),
          'Check `git status` and `git diff` for uncommitted work it left, keep what is good, and finish the rest. Commit small steps as you go so progress survives if you are cut off too.',
          'Keep your context small: read only the line ranges you need (search first), never whole large files or full command output, and commit as soon as something compiles.',
          '',
        ]
      : []),
    ...HARNESS_LINES(bin),
    'Follow the `grill` skill to pin down done and how it will be verified (answer from the codebase and `recall`; there is no human to ask), then the `tdd` skill: red, green, refactor. No tautological tests.',
    'Prove it works with the `verify-app` skill: run and use it, do not just read the code. Keep the checks you write: a check that lives only in a temp folder protects nothing after you stop.',
    `Done when \`${bin} gate\` passes. Commit with a message that states the intent and how it was verified, then stop.`,
    'Verifier agents will try to break your change next, including these:',
    ...USER_HABITS,
    ...(opts.probes?.length
      ? ['The gate also runs these learned probes on every page it opens (kinds of bug found in earlier projects); build so they pass, and make each one an acceptance case in your grill brief:', ...opts.probes.map((p) => `- ${p}`)]
      : []),
    ...largeLine(bin, opts.large),
    ...(opts.rules ?? []),
  ].join('\n');
}

/**
 * The large checks (fuzz suites, long runs): agents that ran and polled them themselves spent their
 * whole time limit waiting. The merge gate runs them; agents test what they changed.
 * @param {string} bin @param {{ name: string, why: string }[] | undefined} large
 */
export function largeLine(bin, large) {
  if (!large?.length) return [];
  return [`Large checks run in the merge gate, not by you: ${large.map((l) => `${l.name} (${l.why})`).join(', ')}. Do not run or wait on them: test what you changed with the specific test files, and use \`${bin} gate\`, which leaves them to the merge gate.`];
}

/**
 * How to read a watched app (`<name>.png`, then `<name>-t<N>s.png` frames N seconds later): judge the
 * behaviour across the sequence against what the goal describes, not each still on its own. v-sim-v2:
 * its villagers looked static and nothing like the brief's town going about its work; every still passed.
 * @param {string[]} shots
 */
export function watched(shots) {
  if (!shots.some((s) => /-t\d+s\.png$/.test(s))) return [];
  return [
    'Files ending in -t<N>s.png are the same view N seconds after the file without the suffix: together they are a watched sequence. Judge the behaviour across it as the person watching the app would, against what the goal and the docs it points at describe (who does what, how things move, how work gets done). Activity the goal describes that does not show across the frames is a defect: a scene that barely changes, characters standing around or animating in place, work that never visibly progresses. Say what the goal describes and what the frames show.',
    ...(shots.some((s) => /-b\d+\.png$/.test(s))
      ? ['Files ending in -b<N>.png are consecutive frames a tenth of a second apart, taken right after the sequence. Compare them in order for how things move and how fast time passes, the way a person watching would feel it: things should move a little between them, never jump across the screen (teleporting), and a clock or date on screen should advance at a pace that suits the app at its normal speed (v-sim-v2 at 1x raced and its villagers teleported; frames seconds apart never showed it).']
      : []),
  ];
}

/**
 * @param {string} bin
 * @param {string} goal
 * @param {string} planPath
 * @param {{ window?: string, maxTasks: number, rules?: string[], blind?: boolean, size?: string, parallel?: number }} opts
 */
export function plannerPrompt(bin, goal, planPath, opts) {
  return [
    'You are the planner in an autopilot loop. Do not write any code.',
    '',
    'Goal:',
    goal,
    '',
    'Read just enough of the repo to understand it (search, do not read everything), then split the goal into small, ordered steps.',
    'Do not run the test suite, the build or the app: knowing that they fail is enough to plan the step that fixes them, and the steps you plan run them (each one is checked by the gate). A suite that hangs would only cost you the plan.',
    ...(opts.window
      ? [
          'Do not browse the web, fetch docs or research now: your context is small. If the goal needs research (a game, an engine, an API), make it the first step(s), each writing short notes to docs/notes/<topic>.md (under 100 lines) that later steps read.',
          'Write the plan file within your first few actions, then refine it only if you have room.',
          ...(opts.rules ?? []),
        ]
      : []),
    ...(opts.blind ? ['Plan from the goal alone: your previous attempt ran out of context or time. Do not open files, browse or run commands; just write the plan file.'] : []),
    `Each step is built later by a fresh agent${opts.window ? ` with a ${opts.window}` : ''} that knows only the goal, the titles of finished steps and its own step. So each step must:`,
    `- be small: ${opts.size ?? 'a few files, one behaviour'}, finishable in one sitting;`,
    '- leave the repo working: the gate passes after every step;',
    '- be verifiable on its own: say exactly how done will be checked (which test or command);',
    '- be ordered so that every step only depends on earlier ones.',
    '- if it needs an MCP server or outside tool the goal names (an image generator, a database), list it in "tools": ["name"]; wololo checks it is there before the step starts and that the step really used it.',
    ...(opts.parallel && opts.parallel > 1
      ? [
          `Up to ${opts.parallel} steps are built at the same time, each by its own agent on its own branch, then merged. So for every step also give:`,
          '- "deps": the numbers (1-based) of the earlier steps it really needs; [] when it needs none. Fewer deps = more runs in parallel.',
          '- "touches": the exact files it will change, test files included (e.g. "src/time/mod.rs", "tests/time.rs", "Cargo.toml"). Not whole dirs. Steps whose touches overlap never run at once; shared files like a manifest or main entry point count.',
          '- If most steps would edit one central file (a main loop, a list of systems), make step 1 turn it into a registry each later step plugs into, and keep that file out of the later steps\' touches.',
        ]
      : []),
    `Use at most ${opts.maxTasks} steps. Prefer fewer when the goal is small.`,
    '',
    `Write the plan to ${planPath} as JSON: {"tasks": [{"title": "imperative, under 80 chars", "body": "what to build, constraints, and how done is verified", "tools": []${opts.parallel && opts.parallel > 1 ? ', "deps": [1], "touches": ["src/area/"]' : ''}}]}`,
    `Do not create board tasks yourself and do not commit; wololo (${bin}) reads the file.`,
  ].join('\n');
}

/**
 * @param {string} bin
 * @param {string} goal
 * @param {string[]} done  titles of the steps that landed
 * @param {string[]} markers  unfinished-work markers found by `git grep` (file:line: text)
 * @param {string} gapsPath
 * @param {{ window?: string, maxTasks: number, rules?: string[], size?: string, waiting?: string[], planned?: string[], shots?: string[], goalCheck?: string, unmet?: string }} opts  waiting: steps blocked on a person, with why; planned: other open steps; shots: what the app showed; goalCheck, unmet: the project's goal check and what it still finds missing
 */
export function gapReviewPrompt(bin, goal, done, markers, gapsPath, opts) {
  return [
    'You are the gap reviewer in an autopilot loop. Do not write any code.',
    '',
    'Goal:',
    goal,
    '',
    'Steps that landed (each passed the gate):',
    ...done.map((t) => `- ${t}`),
    '',
    ...(markers.length ? ['Unfinished-work markers in the code (TODO, FIXME, stubs):', ...markers.map((m) => `- ${m}`), ''] : []),
    ...(opts.shots?.length
      ? [
          'What the app showed in the last gate (open and look at each, as the person using it would):',
          ...opts.shots.map((s) => `- ${s}`),
          ...watched(opts.shots),
          'Also run the app and watch it over time (game days, not one frame): things the goal says happen must happen, not just appear in a still.',
          '',
        ]
      : []),
    ...(opts.waiting?.length ? ['Steps waiting on a person (do not add them again or work around them; they resume when the person acts):', ...opts.waiting.map((w) => `- ${w}`), ''] : []),
    ...(opts.planned?.length ? ['Steps already planned or being built (do not add them again, under any title):', ...opts.planned.map((w) => `- ${w}`), ''] : []),
    ...(opts.unmet
      ? [
          `The goal is NOT met: \`${opts.goalCheck}\` decides that, not you, and it still fails. What it printed:`,
          opts.unmet,
          'Plan the steps that make it pass for real, in the order they depend on each other. Never plan a step that changes the check, or only its records, to make it pass.',
          '',
        ]
      : []),
    'Compare the goal with what the repo actually does. Find what is missing or only half built: features the goal names that do not exist, stubs and placeholders, markers above, flows that do not work end to end. Run the app or its tests if that tells you more.',
    'Search and sample; do not read everything.',
    ...(opts.window ? [`Your context is small (${opts.window}): look at git log --oneline and targeted searches, and write the findings file early.`, ...(opts.rules ?? [])] : []),
    'Do not repeat a landed step unless it is really broken; then say exactly what is broken.',
    `Each gap becomes a step built by a fresh agent, so make each one small (${opts.size ?? 'a few files, one behaviour'}), verifiable on its own and ordered. At most ${opts.maxTasks}; the most important first.`,
    '',
    `Write your findings to ${gapsPath} as JSON: {"tasks": [{"title": "imperative, under 80 chars", "body": "what is missing, how done is verified"}]}`,
    ...(opts.unmet ? [] : ['If the goal is fully met, write {"tasks": []}.']),
    `Do not create board tasks yourself and do not commit; wololo (${bin}) reads the file.`,
  ].join('\n');
}

/**
 * @param {string} bin
 * @param {{ title: string, ranges: string[], flagged: import('./weakened.js').Weakened[] }} merge  the step that merged, how to see its diff, and the assertion lines it removed or changed per test file
 * @param {string} findingsPath
 */
export function tasterPrompt(bin, merge, findingsPath) {
  return [
    'You are the taster in an autopilot loop: a step just merged with its gate green, and it removed or changed test assertions. Do not write any code.',
    '',
    `Step: ${merge.title}`,
    `Its diff: ${merge.ranges.join('; ')}`,
    '',
    'Assertions it removed or changed, per test file, with the assertion lines it added to that file:',
    ...merge.flagged.flatMap((f) => ['', `${f.file}`, ...f.removed.map((l) => `- before: ${l}`), ...(f.added.length ? f.added.map((l) => `+ after:  ${l}`) : ['+ after:  (no assertion added in this file)'])]),
    '',
    'For each one, read the test and the code it guards, and answer: when the behaviour it guards breaks, can the test as it is now still fail? A bound loosened until it always holds, an assertion on a value the test computed itself, a check moved behind a condition that never runs, or a test deleted with nothing in its place are weakenings. A rename, a refactor that keeps the same guarantee, or a test replaced by a stronger one elsewhere is fine: say nothing about those.',
    'A weakening in the project is a "product" finding: say what it no longer catches and how to make it able to fail again, without loosening anything else. A weakness in how the harness let it through (its gate or ratchet should have caught it) is a "harness" finding.',
    '',
    `Write your findings to ${findingsPath} as JSON: {"findings": [{"kind": "product" | "harness", "title": "imperative, under 80 chars", "body": "what it no longer catches, before and after, how to fix it"}]}`,
    'If every change still guards what it did, write {"findings": []}.',
    `Do not create board tasks or queue items yourself and do not commit; wololo (${bin}) reads the file.`,
  ].join('\n');
}

/**
 * @param {{ goal: string, title: string, body: string, why: string, dirty: string[], failures: string }} step
 * @param {{ window?: string, maxSteps: number, rules?: string[], size?: string }} opts
 */
export function splitterPrompt(step, opts) {
  return [
    'You are the splitter in an autopilot loop. Do not write code and do not use tools: everything you need is below.',
    '',
    `Overall goal: ${step.goal}`,
    '',
    `This step was too big for one agent${opts.window ? ` with a ${opts.window}` : ''}: the builder ${step.why}.`,
    `Step: ${step.title}`,
    ...(step.body ? [step.body] : []),
    '',
    step.dirty.length ? `It left this work uncommitted (git, with sizes): ${step.dirty.join(', ')}` : 'It left no uncommitted work.',
    ...(step.failures ? ['Verification currently fails with:', step.failures] : ['Verification currently passes.']),
    '',
    `Split what is LEFT of this step into 2 to ${opts.maxSteps} smaller steps, in order. Each is built by a fresh agent that sees only the goal, the titles of finished steps and its own step, so each must:`,
    `- be ${opts.size ?? 'at most 2 or 3 files and one behaviour (types first, then one system at a time, then wiring)'};`,
    '- leave the repo working: the gate passes after every step;',
    '- say in its body which files it touches and how done is verified.',
    'If the uncommitted work does not build, the first step is to make it build and commit it (fix or trim it, do not extend it; revert what cannot be fixed quickly).',
    ...(opts.rules ?? []),
    '',
    'Reply with only the JSON, no other text: {"tasks": [{"title": "imperative, under 80 chars", "body": "files, behaviour, how done is verified"}]}',
    'Keep it short: think briefly, then answer.',
  ].join('\n');
}

/**
 * @typedef {object} Peers  the other steps being built at the same time
 * @property {string} task        this step's board id
 * @property {string[]} touches   the files and dirs this step owns
 * @property {{ id: string, title: string, touches: string[] }[]} others
 */

/** @param {string} bin @param {Peers} p */
function peerLines(bin, p) {
  return [
    '',
    'You are one of several agents building this plan at the same time, each on its own git branch in its own worktree. Your work is merged into the main branch when your gate passes.',
    p.touches.length ? `Your step owns: ${p.touches.join(', ')}. Stay inside it where you can.` : 'Keep your changes to the files this step needs.',
    ...(p.others.length ? ['Being built right now by other agents (do not change their files):', ...p.others.map((o) => `- ${o.title} (${o.id}): ${o.touches.join(', ') || 'files not declared'}`)] : []),
    `When you change something another step may use (a type, a function signature, a shared file), say so: \`${bin} task note ${p.task} "<what changed>"\`. Messages from the other agents may appear after your tool calls; act on the ones that affect you.`,
    '',
  ];
}

/**
 * A step's branch no longer merges cleanly into the main branch, or the merged result fails the gate.
 * @param {string} bin
 * @param {{ title: string, main: string, conflicts: string[], failures?: string, landed: string[], large?: { name: string, why: string }[] }} m
 */
export function mergerPrompt(bin, m) {
  return [
    'You are the merger in a parallel autopilot run.',
    '',
    `This worktree holds the branch for the step "${m.title}". Other steps landed on ${m.main} since it started${m.landed.length ? `: ${m.landed.join('; ')}` : ''}.`,
    ...(m.conflicts.length
      ? [
          `\`git merge ${m.main}\` was started here and stopped on conflicts in: ${m.conflicts.join(', ')}.`,
          'Resolve every conflict so that BOTH sides keep working: the other steps already landed and passed their gate, and this step must still do what it set out to do. Do not drop either side to make it compile.',
          'Then `git add` the files and `git commit --no-edit` to finish the merge.',
        ]
      : [`The branch merges, but the merged result fails the gate. \`git merge ${m.main}\` has been done here; fix the code so both this step and the landed steps work.`]),
    ...(m.failures ? ['', 'Gate output:', m.failures, ''] : []),
    ...largeLine(bin, m.large),
    `Done when \`${bin} gate\` passes in this worktree and everything is committed. Do not start new features.`,
  ].join('\n');
}
