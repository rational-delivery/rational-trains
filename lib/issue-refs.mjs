// @ts-check
// GitHub writes every bare #N of a text that references a transferred issue as owner/repo#N, its own repository's too: rt#87
import { config } from './config.mjs';

/** @returns {string | null} owner/name in lower case; null where none is configured, and then only a bare #N is this repository's */
export function thisRepo() {
  try {
    return config().repo.toLowerCase();
  } catch {
    return null;
  }
}

const REF = /(?:(?<![\w./-])([\w.-]+\/[\w.-]+)|(?<![\w.-]))#(\d+)\b/g;
const ROW = /^\s*\|\s*(\d+)\s*\|\s*(?:([\w.-]+\/[\w.-]+))?#(\d+)\b/;

const ours = (/** @type {string | undefined} */ named, /** @type {string | null} */ repo) => !named || named.toLowerCase() === repo;

/** @param {unknown} text @param {string | null} [repo] @returns {number[]} */
export const ownIssueRefs = (text, repo = thisRepo()) => [...String(text ?? '').matchAll(REF)].filter((m) => ours(m[1], repo)).map((m) => Number(m[2]));

/** @param {unknown} line @param {string | null} [repo] @returns {{ place: number, car: number } | null} */
export function planRow(line, repo = thisRepo()) {
  const m = String(line ?? '').match(ROW);
  return m && ours(m[2], repo) ? { place: Number(m[1]), car: Number(m[3]) } : null;
}

const WITH = /\(with ((?:[\w.-]+\/[\w.-]+)?#\d+(?:(?:\s*,\s*|\s*,?\s+and\s+)(?:[\w.-]+\/[\w.-]+)?#\d+)*)\)/g;

/**
 * The issues a plan row's car carries, its car cell's `(with #a, #b)` (#760); never the depends-on cell's numbers.
 * @param {unknown} line @param {string | null} [repo] @returns {number[]}
 */
export function carriedIssues(line, repo = thisRepo()) {
  const row = planRow(line, repo);
  const cell = String(line ?? '').split('|')[2] ?? '';
  return row ? [...new Set([...cell.matchAll(WITH)].flatMap((m) => ownIssueRefs(m[1], repo)))].filter((n) => n !== row.car) : [];
}

export const KNOWN_TITLES = [/^Known issues from train #(\d+) \(P3\)/i, /^Train #(\d+) known issues \(P3\)/i, /^Mobile sweep for train #(\d+)\b.*\bP3\b/i, /^Shrink candidates for train #(\d+) \(P3\)/i];

/** @param {unknown} title @returns {number | null} */
export function knownIssuesTrain(title) {
  for (const re of KNOWN_TITLES) {
    const m = String(title ?? '').match(re);
    if (m) return Number(m[1]);
  }
  return null;
}

// known-issue.mjs's systemListTitle: one list per product, no train's number: rt#164
const SYSTEM_KNOWN_TITLE = /^Known issues reported from [\w.-]+\/[\w.-]+$/;

/** @param {unknown} title */
export const isSystemKnownList = (title) => SYSTEM_KNOWN_TITLE.test(String(title ?? ''));

// known-issue.mjs's mark, alone on its line: prose that quotes it makes no list.
const KNOWN_MARK = /^<!-- known-issues train=(\d+) -->\s*$/m;
const BARE_KNOWN_TITLE = /^Known issues from train #(\d+)\s*$/i;

/** The train a known-issues list belongs to, null for any other issue (#2333). @param {unknown} body @param {unknown} title @returns {number | null} */
export function knownIssuesOf(body, title) {
  const m = String(body ?? '').match(KNOWN_MARK) ?? String(title ?? '').match(BARE_KNOWN_TITLE);
  return m ? Number(m[1]) : knownIssuesTrain(title);
}
