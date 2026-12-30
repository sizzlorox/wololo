import { gitOut } from '../../core/git.js';
import { parseBase, repoDir } from '../../core/repos.js';
import { TEST_FILE } from '../guard/contract.js';

/** A line that asserts something. Kept short: the taster judges, this only points it at lines to read. */
const ASSERTION = /\bexpect\s*\(|\bassert|\.should\b|\.to(?:Be|Equal|StrictEqual|Match|Throw|Contain|HaveLength)\w*\s*\(/;

/**
 * @typedef {object} Weakened
 * @property {string} file  path from the root (a workspace repo's own path first)
 * @property {string[]} removed  assertion lines the merge removed or changed
 * @property {string[]} added  assertion lines the merge added to the same file: what replaced them, if anything
 */

/**
 * Assertion lines a merge removed or changed in test files, each file's with the assertion lines it gained,
 * so a reviewer sees before and after. A bound loosened until it cannot fail keeps the assertion count the
 * same (v-sim-v2: `campSleepers / nightSamples <= startTile.size - …` became `campSleepers <= sleepers - …`),
 * so counting assertions misses it; reading the changed lines does not. Lines only moved or reindented are
 * not changes.
 * @param {string} root
 * @param {string} before  main before the merge: heads() (a sha, or a repo map as JSON)
 * @param {string} after  main after it, the same way
 * @returns {Weakened[]}
 */
export function weakenedAssertions(root, before, after) {
  const from = parseBase(before);
  const to = parseBase(after);
  return Object.keys(to).flatMap((repo) => {
    if (!from[repo] || from[repo] === to[repo]) return [];
    const diff = gitOut(repoDir(root, repo), ['diff', '--no-color', '--no-ext-diff', '--unified=0', from[repo], to[repo]]);
    return changedAssertions(diff).map((w) => (repo === '.' ? w : { ...w, file: `${repo}/${w.file}` }));
  });
}

/**
 * @param {string} diff  `git diff --unified=0`
 * @returns {Weakened[]}
 */
function changedAssertions(diff) {
  /** @type {Map<string, { removed: string[], added: string[] }>} */
  const files = new Map();
  /** @type {{ removed: string[], added: string[] } | undefined} */
  let cur;
  let old = '';
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) cur = undefined;
    else if (!cur && line.startsWith('--- ')) old = line.slice(4).replace(/^a\//, '');
    else if (!cur && line.startsWith('+++ ')) {
      // a deleted test file lost every assertion it had: it is named by its old path
      const path = line === '+++ /dev/null' ? old : line.slice(4).replace(/^b\//, '');
      cur = TEST_FILE.test(path) ? { removed: [], added: [] } : undefined;
      if (cur) files.set(path, cur);
    } else if (cur && ASSERTION.test(line)) {
      if (line.startsWith('-')) cur.removed.push(line.slice(1).trim());
      else if (line.startsWith('+')) cur.added.push(line.slice(1).trim());
    }
  }
  return [...files].flatMap(([file, { removed, added }]) => {
    const kept = new Set(added);
    const gone = removed.filter((l) => !kept.has(l));
    if (!gone.length) return [];
    const still = new Set(removed);
    return [{ file, removed: gone, added: added.filter((l) => !still.has(l)) }];
  });
}
