import { join } from 'node:path';
import { readJson } from '../../core/files.js';
import { repoDir } from '../../core/repos.js';
import { CONFIG_FILE } from '../../core/state.js';

/**
 * A workspace repo's verify steps: autopilot.repos[repo].verify, else the repo's own wololo.config.json.
 * The one place that answers this, for running the steps, the gate's coverage and adding to them.
 * @param {string} root @param {string} repo
 * @param {Record<string, { verify?: import('../../core/config.js').VerifyStep[] }> | undefined} repos  autopilot.repos
 * @returns {import('../../core/config.js').VerifyStep[]}
 */
export const repoSteps = (root, repo, repos) => repos?.[repo]?.verify ?? readJson(join(repoDir(root, repo), CONFIG_FILE), /** @type {any} */ ({}))?.verify?.steps ?? [];
