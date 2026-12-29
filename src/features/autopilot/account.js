import { rmSync } from 'node:fs';
import { readJson, writeJson } from '../../core/files.js';
import { statePath } from '../../core/state.js';

/** Shared by every worker of a run (they share the state folder). */
const FILE = 'account-down.json';

/**
 * The account error an agent of this run hit (see accountProblem in agent.js), or ''. While set, no
 * agent starts: each would fail the same way until a person fixes the account.
 * @param {string} root
 */
export const accountDown = (root) => /** @type {{ reason: string }} */ (readJson(statePath(root, FILE), { reason: '' })).reason;

/** @param {string} root @param {string} reason */
export const markAccountDown = (root, reason) => writeJson(statePath(root, FILE), { reason, ts: new Date().toISOString() });

/** A new run tries the account again. @param {string} root */
export const clearAccountDown = (root) => rmSync(statePath(root, FILE), { force: true });
