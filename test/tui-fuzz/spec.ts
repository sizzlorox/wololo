// Property-based test of `wololo tui` with Bombadil: random keys, pastes and resizes, and properties
// that must hold in every state. Each property is a bug the TUI really had. Run: npm run test:tui
import { always, eventually } from "@antithesishq/bombadil";
import { actions, extract, weighted } from "@antithesishq/bombadil/terminal";
import { CharSet } from "@antithesishq/bombadil/actions";
import { CharSets, pasteText, typeFromSet } from "@antithesishq/bombadil/terminal/defaults/actions";

// The process exits 0, and never prints bytes the terminal cannot render (U+FFFD).
export { exitSuccess, noReplacementChars } from "@antithesishq/bombadil/terminal/defaults";

const screen = extract((s) => ({
  running: s.exitStatus === null,
  rows: Array.from({ length: s.grid.size.rows }, (_, i) => s.grid.rowText(i)),
}));
/**
 * The TUI is on screen and running: its footer (" ?  all keys …"), or a form or confirmation, is
 * showing. Never judged by the tab bar: a tab bar that wraps scrolls itself off screen, and a check
 * keyed on it then passed without checking anything.
 */
const drawn = () =>
  screen.current.running &&
  screen.current.rows.some((r) => r.startsWith(" ?  all keys") || r.includes("esc cancel") || r.includes(" y  yes"));
/**
 * Layout holds once the TUI has redrawn: right after a resize the terminal shows the old frame
 * reflowed for a few milliseconds (29 at most, measured). Broken for longer is a bug. The window is
 * short because a fuzzer acts every few milliseconds: a long one never sees a layout last.
 */
const settles = (ok: () => boolean) => always(eventually(() => !drawn() || ok()).within(150, "milliseconds"));
const count = (row: string, ch: string) => row.split(ch).length - 1;

/**
 * The properties below only judge a screen drawn() recognises. If the footer's wording changed,
 * drawn() would never hold and every property would pass vacuously: this one fails instead.
 */
export const tuiRecognised = eventually(() => drawn()).within(15, "seconds");

/** The tab bar is always the first row: a frame that starts lower, or a cleared screen, is a broken redraw. */
export const tabBarOnTop = settles(() => screen.current.rows[0].startsWith(" wololo "));

const TABS = ["Autopilot", "Hillclimb", "Transcript", "Board", "Queue", "Review", "Learned", "Health", "Usage", "Config", "Commands"];
/**
 * The tab bar fits on one row. Wider than the terminal it wrapped: a title split over the first two
 * rows ("9 C" / "onfig 0 Commands"), and every row below it one lower.
 */
export const tabBarOneRow = settles(() => {
  const [r0 = "", r1 = ""] = screen.current.rows;
  return !TABS.some((t) => !r0.includes(t) && !r1.includes(t) && (r0 + r1).includes(t));
});

/**
 * Every box is closed on the right. A stray half of a colour escape once ate the panels' right
 * border; a mis-measured wide character pushes it off screen. Either leaves a corner unmatched.
 */
export const boxesClosed = settles(() => screen.current.rows.every((r) => count(r, "╭") === count(r, "╮") && count(r, "╰") === count(r, "╯")));

/** A screen never fails to load or render (the shell shows "<Tab> failed to load: …" instead). */
export const screensLoad = always(() => !drawn() || !screen.current.rows.some((r) => r.includes("failed to load:")));

/** A key handler never throws (the status line shows "error: …"). */
export const handlersDoNotThrow = always(() => !drawn() || !screen.current.rows.some((r) => /^ error: /.test(r)));

// Actions: the keys a person uses (never q or Ctrl-C, so a run explores instead of quitting at once),
// text for forms, multi-line pastes (a paste once submitted a form and typed the rest as commands),
// and resizes (everything reflows).
const navigate = actions(() => [
  { TypeText: { Regexp: "[0-9]" } },
  { TypeText: { Regexp: "\\t|\\x1b\\[Z" } },
  { TypeText: { Regexp: "\\x1b\\[[ABCD]|\\x1b\\[[56]~|\\x1b\\[[HF]" } },
]);
const commandKeys = actions(() => [{ TypeText: { Regexp: "[a-pr-zA-Z?]" } }]);
const confirmAndCancel = actions(() => [{ TypeText: { Regexp: "\\r|\\x1b" } }]);
const text = weighted([
  // printable ASCII without q (113), which quits; CJK and emoji are two columns wide
  [3, typeFromSet(CharSet.union(CharSet.fromRange(32, 112), CharSet.fromRange(114, 126)))],
  [1, typeFromSet(CharSet.union(CharSets.UNICODE_CJK, CharSets.UNICODE_EMOTICONS))],
  [1, pasteText("Finish the thing.\n\n1. Make it green.\n2. x marks the spot, s and r too\n")],
]);
const resize = actions(() => [{ Resize: { columns: [40, 220], rows: [12, 60] } }]);
/**
 * One generator, so the weights hold across kinds. At ~300 actions a second, 1 in ~100 is a resize:
 * about three a second, like a person dragging a window, so each size lasts long enough to judge.
 * (1 in 13 resized every ~40ms, and the screen could never be judged settled.)
 */
export const person = weighted([
  [32, navigate],
  [32, commandKeys],
  [16, confirmAndCancel],
  [16, text],
  [1, resize],
]);
