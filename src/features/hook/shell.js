/**
 * Code edited through the shell loses escapes: heredocs, sed and inline scripts that write strings
 * turned /\\/g into /\/g, '\n' into a raw line break and /\.png/ into /.png/, over and over in one
 * session. A rule catches a few of the shapes afterwards; this stops the edit before it happens and
 * points at the editing tool, where escapes survive.
 */

const CODE_PATH = /(?:^|[\s"'=(/])(?:\.?\/?[\w.@-]+\/)*[\w.@-]+\.(?:[cm]?[jt]sx?|py|go|rs|rb|java|kt|cs|php|json)\b/;
/** Scratch places: writing there is not editing the project. */
const SCRATCH = /\$TEMP|\$TMPDIR|process\.env\.(?:TEMP|TMP|TMPDIR)|tmpdir\(\)|\/tmp\/|\\Temp\\|\/Temp\/|scratchpad/i;
/** Arguments that point into a scratch folder, removed before matching. */
const SCRATCH_ARGS = new RegExp(`\\S*(?:${SCRATCH.source})\\S*`, 'gi');

/**
 * An agent that starts a long run in the background and loops until its log or a file says done
 * spends its whole time limit waiting, and learns nothing when the run hangs (v-sim-v2, three times).
 * Loops that wait for a server (curl, nc) are fine: those come up in seconds.
 * @param {string} command
 * @param {boolean} [background]  the harness runs it in the background (Claude's run_in_background)
 * @returns {string | undefined}
 */
export function shellWaitProblem(command, background = false) {
  // a commit message describing a test run is not one
  command = command.replace(/(?:\s-[a-zA-Z]*m|--message)[\s=]+(?:"(?:[^"\\]|\\.)*"|'[^']*')/g, '');
  // mechlore: the gate started in the background, then `sleep 420; tail gate.log`, again and again
  const gate = /\bwololo(?:\.js)?\s+(?:gate|verify)\b/.test(command);
  const detached = background || /(?:^|[^&])&\s*(?:$|\n|;)|\bnohup\b|\bstart\s+\/b\b|Start-Process/i.test(command);
  // (or a foreground gate the CLI moved to the background after its timeout, then watched through its output file)
  const sleepThenRead = /\bsleep\s+(?:[3-9]\d|\d{3,})\b[\s\S]*?(?:;|&&)[\s\S]*\b(?:cat|tail|grep|head|ls|wc|stat)\b/.test(command);
  if ((gate && detached) || (sleepThenRead && /\blog\b|\.log\b|\.output\b|\/tasks\//.test(command)))
    return 'Run `wololo gate` in the foreground and give the shell call its longest timeout: it returns when its checks do. Started in the background and waited on with sleep, a gate that finishes early still waits out the sleep, and one that hangs never says why.';
  // the poll needs a test run in the background first: stop that, whatever the loop looks like later
  const tests = /\b(?:vitest|jest|mocha|pytest|cargo\s+test|go\s+test|npm\s+(?:run\s+)?test|npx\s+playwright)\b/.test(command);
  if (tests && (background || /(?:^|[^&])&\s*(?:$|\n|;)|\bnohup\b|\bstart\s+\/b\b|Start-Process/i.test(command)))
    return 'Do not start a test run in the background: you would only wait on it. Run the specific test files for what you changed, in the foreground, with a timeout (e.g. `timeout 300 npx vitest run tests/x.test.ts`). Large suites run in the merge gate.';
  // any loop shape (until, while, for) that waits (sleep, ping, timeout /t) and reads a file or log each time round
  const loop = /\b(?:until|while|for)\b[\s\S]*?\bdo\b[\s\S]*?\bdone\b/.exec(command)?.[0] ?? '';
  if (!/\bsleep\b|\bping\s+-[nc]\b|\btimeout\s+\/t\b|Start-Sleep/i.test(loop) || !/\b(?:grep|tail|cat|test|wc)\b|\[\s/.test(loop)) return undefined;
  return 'Do not poll a background run until it finishes: it uses up your time, and a run that hangs never says why. Run the specific test files for what you changed, in the foreground, with a timeout (e.g. `timeout 300 npx vitest run tests/x.test.ts`). Large suites run in the merge gate.';
}

/**
 * Artificial load on the person's machine: a CPU, memory or disk burner, or the same process started
 * several times in the background to saturate cores. v-sim-v2: to reproduce a perf test that flaked
 * under load, a builder wrote burn.mjs and ran 4, then 8, copies of it. Load-sensitive failures are
 * reproduced by injecting the delay into the test; load and stress tests only run on remote machines.
 * @param {string} command
 * @returns {string | undefined}
 */
export function shellLoadProblem(command) {
  // a named load tool, or a burner by name
  const tool = /\b(?:stress(?:-ng)?|cpuburn|burnP\d|prime95|mprime)\b|\b[\w-]*(?:burn|spin|hog|stress)[\w-]*\.(?:[cm]?[jt]s|py|sh)\b/i.test(command);
  // an inline busy loop: while(true){}, for(;;){}, or spinning on the clock
  const busy = /while\s*\(\s*(?:true|1)\s*\)\s*\{\s*\}|for\s*\(\s*;\s*;\s*\)\s*\{\s*\}|while\s*\(\s*Date\.now\(\)\s*<[^)]*\)\s*\{\s*\}/.test(command);
  // `yes`, or the same thing started in the background inside a loop (a fan-out of copies)
  const yes = /(?:^|[;&|]\s*)yes\s*>\s*\/dev\/null/.test(command);
  const fanOut = /\bfor\b[^;]*;\s*do\b[^;]*?\b(?:node|python3?|bash|sh)\b[^;&]*&\s*(?:done|;)/.test(command);
  if (!tool && !busy && !yes && !fanOut) return undefined;
  return 'Do not generate artificial load on this machine (CPU, memory, disk or network burners, busy loops, or copies started in the background to saturate cores): it is the person\'s own computer. Reproduce a load-sensitive failure by injecting the delay into the test (slow the code under test, or the measurement, in the test itself). Load and stress testing only runs on remote or cloud machines.';
}

/**
 * Why this shell command must not run, or undefined when it may.
 * @param {string} command
 * @returns {string | undefined}
 */
export function shellEditProblem(command) {
  const cmd = command.replace(SCRATCH_ARGS, '');
  const writesCode = [
    // cat/tee/echo/printf > file.js (<<EOF), or >> to append
    /(?:cat|tee|echo|printf)\b[^\n]*?>>?\s*["']?[^\s"'|;&]+\.(?:[cm]?[jt]sx?|py|go|rs|json)\b/,
    // tee file.js (tee writes to its arguments)
    /\btee\s+(?:-a\s+)?["']?[^\s"'|;&<>]+\.(?:[cm]?[jt]sx?|py|go|rs|json)\b/,
    // sed -i on a code file
    /\bsed\s+(?:-\w*i\w*|--in-place)\b[^|;&]*\.(?:[cm]?[jt]sx?|py|go|rs|json)\b/,
  ].some((re) => re.test(cmd));
  // an inline script (heredoc) that writes files and names a code file
  const scripted = /<<-?\s*['"]?\w+/.test(cmd) && /writeFileSync|\.write_text\(|open\([^)]*['"][wa]\+?['"]/.test(cmd) && CODE_PATH.test(cmd);
  if (!writesCode && !scripted) return undefined;
  return 'Edit code with your editing tool (Edit / Write), not a shell heredoc, sed or an inline script: those drop backslashes and escapes (/\\\\/g → /\\/g, "\\n" → a raw line break) and the result often still parses. Scratch files in a temp folder are fine.';
}
