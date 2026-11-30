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
 * @returns {string | undefined}
 */
export function shellWaitProblem(command) {
  // any loop shape (until, while, for) that sleeps and reads a file or log each time round
  const loop = /\b(?:until|while|for)\b[\s\S]*?\bdo\b[\s\S]*?\bdone\b/.exec(command)?.[0] ?? '';
  if (!/\bsleep\b/.test(loop) || !/\b(?:grep|tail|cat|test|wc)\b|\[\s/.test(loop)) return undefined;
  return 'Do not poll a background run until it finishes: it uses up your time, and a run that hangs never says why. Run the specific test files for what you changed, in the foreground, with a timeout (e.g. `timeout 300 npx vitest run tests/x.test.ts`). Large suites run in the merge gate.';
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
