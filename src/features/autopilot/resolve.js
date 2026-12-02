import { git } from '../../core/git.js';
import { MANIFEST_FILE } from '../../core/state.js';
import { readManifest } from '../sync/manifest.js';
import { runSync } from '../sync/command.js';

/**
 * Finish a merge whose only conflicts are wololo's generated files (the manifest and the files it
 * lists): take main's side, then regenerate them with sync. They are rewritten from .wololo/ sources
 * anyway, so nothing an agent could decide is lost. Leaves any other conflict for the merger.
 * @param {import('../../core/types.js').Ctx} ctx
 * @param {string} dir  the repo, mid-merge
 * @param {string[]} conflicts  paths relative to dir
 * @returns {boolean} the merge is finished
 */
export function resolveGenerated(ctx, dir, conflicts) {
  if (!conflicts.length) return false;
  // main's manifest names what is generated (the conflicted copy has markers in it)
  if (conflicts.includes(MANIFEST_FILE)) git(dir, ['checkout', '--ours', '--', MANIFEST_FILE]);
  const generated = new Set([MANIFEST_FILE, ...Object.keys(readManifest(dir).files)]);
  if (!conflicts.every((f) => generated.has(f))) return false;
  git(dir, ['checkout', '--ours', '--', ...conflicts]);
  git(dir, ['add', '--', ...conflicts]);
  if (git(dir, ['commit', '-q', '--no-edit', '--no-verify']).status !== 0) return false;
  runSync({ ...ctx, root: dir }, {});
  if (git(dir, ['status', '--porcelain']).stdout.trim()) {
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-q', '--no-verify', '-m', 'wololo: sync generated files after merge']);
  }
  return true;
}
