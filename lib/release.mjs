// Not @ts-check: the app's type check takes this file in through system-root.mjs and pin.mjs.
// What a release of the system is called and how two of them order: x.y.z, or x.y.z.w for a hotfix or a cart (w from 1).
// It imports nothing: the session hook's copy (lib/session-hook-install.mjs) carries it beside settings.mjs.

const PART = '(?:0|[1-9]\\d*)';
/** A release's own words, for a longer pattern. */
export const RELEASE_WORDS = `${PART}\\.${PART}\\.${PART}(?:\\.[1-9]\\d*)?`;
const RELEASE = new RegExp(`^${RELEASE_WORDS}$`);
/** `v<release>`, the release captured. */
export const RELEASE_TAG = new RegExp(`^v(${RELEASE_WORDS})$`);
/** A changelog's entry, its release captured. */
export const RELEASE_HEAD = new RegExp(`^## (${RELEASE_WORDS})(?![\\w.])`);

/** @param {unknown} v @returns {v is string} */
export const isRelease = (v) => typeof v === 'string' && RELEASE.test(v);

/** Numeric, part by part, a missing fourth part as 0. @param {string} a @param {string} b @returns {number} */
export function compareReleases(a, b) {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || (x[3] ?? 0) - (y[3] ?? 0);
}
