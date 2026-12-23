// @ts-check
// One item's answer in the deployment check: mine and well, mine and wrong, not this deployment's, or well with a warning.
/** @typedef {{ ok: boolean | null, note?: string, warn?: boolean }} Verdict */

/** @param {string} [note] */
export const ok = (note) => ({ ok: true, note });
export const bad = (/** @type {string} */ note) => ({ ok: false, note });
export const notMine = (/** @type {string} */ note) => ({ ok: null, note });
export const warn = (/** @type {string} */ note) => ({ ok: true, note, warn: true });
