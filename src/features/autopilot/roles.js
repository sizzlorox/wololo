/**
 * Every agent role autopilot starts, by id. The ids are what autopilot.roles is keyed by (the schema
 * lists exactly these, so a misspelled role is a config error, not a setting that silently does
 * nothing) and what every agent run is started with.
 */
export const ROLES = /** @type {const} */ (['planner', 'builder', 'fixer', 'verifier', 'judge', 'improver', 'merger', 'gap reviewer', 'taster', 'annotator', 'splitter', 'skill writer']);

/** @typedef {typeof ROLES[number]} Role */

/**
 * The role a run label belongs to: labels add detail ("verifier (edge cases)", "judge · Add login").
 * Throws on a label of no known role, so a new role cannot ship without its id.
 * @param {string} label
 * @returns {Role}
 */
export function roleOf(label) {
  const id = label.replace(/\s*[(·].*$/, '').trim().toLowerCase();
  if (!(/** @type {readonly string[]} */ (ROLES).includes(id))) throw new Error(`unknown agent role "${label}": add it to ROLES in src/features/autopilot/roles.js`);
  return /** @type {Role} */ (id);
}
