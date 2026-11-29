import { createHash } from 'node:crypto';
import { dirty } from '../../core/repos.js';
import { readJson, writeJson } from '../../core/files.js';
import { statePath } from '../../core/state.js';
import { TEST_FILE } from '../guard/contract.js';
import { generatedPaths } from '../sync/manifest.js';

/**
 * TDD at the moment it matters: an agent finishing with changed code and no changed test is asked,
 * once, whether behaviour changed. Not a hard block: a pure refactor needs no new test, and that is a
 * judgment the agent makes and says. Asked once per set of changed files, so no harness can loop on it.
 */

const CODE = /\.(?:[cm]?[jt]sx?|py|go|rs|rb|java|kt|swift|cs|php)$/;

/**
 * The question to ask, or undefined when there is nothing to ask (tests changed too, no code changed,
 * or this exact change was already asked about).
 * @param {string} root
 * @returns {string | undefined}
 */
export function testFirstQuestion(root) {
  const changed = dirty(root).map((l) => l.slice(3).trim().replace(/^"|"$/g, '').split(' -> ').pop() ?? '');
  const generated = new Set(generatedPaths(root));
  const code = changed.filter((f) => CODE.test(f) && !generated.has(f));
  const tests = code.filter((f) => TEST_FILE.test(f));
  const source = code.filter((f) => !TEST_FILE.test(f));
  if (!source.length || tests.length) return undefined;
  const file = statePath(root, 'tdd-asked.json');
  const key = createHash('sha1').update(source.sort().join('\n')).digest('hex').slice(0, 12);
  if (readJson(file, /** @type {{ key?: string }} */ ({})).key === key) return undefined;
  writeJson(file, { key, at: new Date().toISOString() });
  return [
    `You changed code (${source.slice(0, 5).join(', ')}${source.length > 5 ? ', …' : ''}) and no test.`,
    'TDD: if behaviour changed, write the test that fails without your change, watch it fail, then make it pass.',
    'If it is a pure refactor, docs-in-code, or not testable here, say which in your reply and finish again.',
  ].join('\n');
}
