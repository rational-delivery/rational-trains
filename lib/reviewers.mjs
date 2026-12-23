// @ts-check
// The reviewers, written once: every list the tools use derives from ENTRIES, which is in the journal's order.
// `key` is never renamed: (pr, head, reviewer) is a review's key in every view. `series` is its scorecard pair, which
// one model's two harnesses may share; null: no pair yet. Which reviewers a car starts is RT_CAR_REVIEWERS, not a field.
import { cacheDir, deploymentOf } from './files.mjs';
import { modelLabel } from './model-label.mjs';
import { googleCloudOff, loadSettings, REVIEW_FOCUSES } from './settings.mjs';

export const TOOLLESS_READS = 'the changed files handed whole, no tools';

/**
 * Never throws, as carReviewers: a refused or unread value gives general and `error`.
 * @param {() => import('./settings.mjs').Settings} [load]
 * @returns {Readonly<{ focus: string, error: string | null }>}
 */
export function reviewFocus(load = loadSettings) {
  try {
    const found = load().resolve('RT_REVIEW_FOCUS');
    return Object.freeze({ focus: found && REVIEW_FOCUSES.includes(found.value) ? found.value : REVIEW_FOCUSES[0], error: null });
  } catch (error) {
    return Object.freeze({ focus: REVIEW_FOCUSES[0], error: /** @type {Error} */ (error).message });
  }
}
const FOCUS = reviewFocus();
export { REVIEW_FOCUSES };

/** RT_SONNET_MODEL's name; never throws, as reviewFocus: a refused or unread value gives the plain name. @param {() => import('./settings.mjs').Settings} [load] */
export function sonnetLabel(load = loadSettings) {
  try {
    return modelLabel(load().get('sonnetModel') ?? 'Sonnet');
  } catch {
    return 'Sonnet';
  }
}

const ENTRIES = [
  {
    key: 'sonnet', model: 'Sonnet', letter: 'S', label: sonnetLabel(), withEffort: true, billing: 'subscription', harness: 'agentic',
    reads: 'Read, Grep and Glob, no shell', gating: true, gatesCar: true, series: 'sonnet', column: 1,
  },
  // No model in the heading: it changed under the name; each journal row carries the model it ran on.
  // Per car: round 1 only, on the ChatGPT plan, never the round's gate (#1567).
  {
    key: 'codex', model: 'Codex', letter: 'C', label: 'Codex', billing: 'platform key', harness: 'agentic',
    reads: 'a shell, read-only', trainLevel: true, rule: '#1567', series: 'codex', column: 2,
  },
  // Nor here: agy's model is RT_AGY_MODEL, which changes between trains (#2096; the cloud job's REVIEW_MODEL before).
  {
    key: 'gemini', model: 'Gemini', letter: 'G', label: 'Gemini', billing: 'credits', harness: 'agentic',
    reads: "Antigravity's read-only tools, in a mount namespace", uncachedInput: true, cloud: true, rule: '#774', series: 'gemini', column: 3,
  },
  // Retired, kept for the cars it reviewed before.
  {
    key: 'deepseek', model: 'DeepSeek', letter: 'D', label: 'DeepSeek V4 Pro', withEffort: true, billing: 'platform key', harness: 'toolless',
    reads: TOOLLESS_READS, neverAgain: true, rule: '#847', series: 'deepseek', column: 5,
  },
  {
    key: 'deepseek_agentic', model: 'DeepSeek agentic', letter: 'A', label: 'DeepSeek V4 Pro, agentic', withEffort: true, billing: 'platform key', harness: 'agentic',
    reads: 'Read, Grep and Glob, no shell', neverAgain: true, rule: '#1020', series: 'deepseek', column: 6,
  },
  // Its own series, so a shadow trial leaves Gemini's numbers alone.
  {
    key: 'gemini_toolless', model: 'Gemini toolless', letter: 'T', label: 'Gemini, toolless (one request)', billing: 'credits', harness: 'toolless',
    reads: TOOLLESS_READS, neverAgain: true, uncachedInput: true, cloud: true, rule: '#1023', series: 'gemini_toolless', column: 4,
  },
  {
    key: 'kimi_agentic', model: 'Kimi', letter: 'K', label: 'Kimi, agentic', withEffort: true, billing: 'platform key', harness: 'agentic',
    reads: 'Read, Grep and Glob, no shell', neverAgain: true, rule: '#1707', series: null, column: 7,
  },
  // In no car's list and no v_cars column; a scorecard pair needs a view deployed by hand: rt#184
  {
    key: 'claude', model: 'Claude', letter: 'L', label: 'Claude, train-level', withEffort: true, billing: 'subscription', harness: 'agentic',
    reads: 'Read, Grep and Glob, no shell', trainLevel: true, trainOnly: true, series: null,
  },
];

/**
 * @typedef {{ key: string, model: string, letter: string, label: string, withEffort: boolean, billing: string,
 *   harness: 'agentic' | 'toolless', reads: string, focus: string, gating: boolean, gatesCar: boolean, neverAgain: boolean,
 *   trainLevel: boolean, trainOnly: boolean, uncachedInput: boolean, cloud: boolean, rule: string | null, series: string | null, column: number | null }} Reviewer
 */

/** @type {ReadonlyArray<Readonly<Reviewer>>} */
export const REVIEWERS = Object.freeze(
  ENTRIES.map((e) =>
    Object.freeze({ focus: FOCUS.focus, withEffort: false, gating: false, gatesCar: false, neverAgain: false, trainLevel: false, trainOnly: false, uncachedInput: false, cloud: false, rule: null, column: null, ...e, harness: /** @type {'agentic' | 'toolless'} */ (e.harness) }),
  ),
);
const PER_CAR = REVIEWERS.filter((r) => !r.trainOnly);

const keys = (/** @type {(r: Readonly<Reviewer>) => boolean} */ pick, list = REVIEWERS) => Object.freeze(list.filter(pick).map((r) => r.key));
const byKey = (/** @type {(r: Readonly<Reviewer>) => string} */ value) => Object.freeze(Object.fromEntries(REVIEWERS.map((r) => [r.key, value(r)])));

export const REVIEWER_KEYS = keys(() => true);
export const CAR_KEYS = keys(() => true, PER_CAR);
/** @param {unknown} key */
export const reviewerOf = (key) => REVIEWERS.find((r) => r.key === key);

export const NAMES = byKey((r) => r.model);
export const FOCUS_OF = byKey((r) => r.focus);
export const LETTER = byKey((r) => r.letter);
export const KEY_OF_LETTER = Object.freeze(Object.fromEntries(REVIEWERS.map((r) => [r.letter, r.key])));
export const KEY_OF_NAME = Object.freeze(Object.fromEntries(REVIEWERS.map((r) => [r.model, r.key])));
export const NAME_OF_LETTER = Object.freeze(Object.fromEntries(REVIEWERS.map((r) => [r.letter, r.model])));
export const BILLING = byKey((r) => r.billing);
/** @param {string} billing */
export const costNote = (billing) => (billing === 'subscription' ? 'subscription, at API prices' : billing);
export const COST_NOTE = byKey((r) => costNote(r.billing));

/**
 * @param {ReadonlyArray<{ billing: string, usd: number | null | undefined }>} runs
 * @returns {{ billing: string, usd: number, unknown: number }[]} first seen first; a run with no cost is unknown, never $0
 */
export function byBilling(runs) {
  const groups = new Map();
  for (const { billing, usd } of runs) {
    const g = groups.get(billing) ?? { billing, usd: 0, unknown: 0 };
    if (usd == null) g.unknown += 1;
    else g.usd += Number(usd);
    groups.set(billing, g);
  }
  return [...groups.values()];
}

/**
 * @param {ReadonlyArray<{ billing: string, usd: number, unknown: number }>} groups
 * @param {(usd: number) => string} money
 */
export const billingNote = (groups, money) => (groups.length === 1 ? groups[0].billing : groups.map((g) => `${g.billing} ${money(g.usd)}${g.unknown ? ` + ${g.unknown} unknown` : ''}`).join(', '));
export const HARNESS = byKey((r) => r.harness);
export const READS = byKey((r) => r.reads);

export const GATING = keys((r) => r.gating);
export const GATING_REVIEWER = /** @type {Readonly<Reviewer>} */ (REVIEWERS.find((r) => r.gatesCar)).key;

export const REPORT_ORDER = Object.freeze([...PER_CAR].sort((a, b) => Number(a.column) - Number(b.column)));
// Round 1 only, and may land after their round was saved: a late review.
export const NON_GATING = keys((r) => !r.gating, REPORT_ORDER);
export const NEVER_AGAIN = keys((r) => r.neverAgain);
export const LETTERS = REVIEWERS.map((r) => r.letter).join('');

/**
 * Never throws, since every tool imports this: a refused settings file gives the gating reviewer alone and `error`.
 * @param {() => import('./settings.mjs').Settings} [load]
 * @returns {Readonly<{ keys: readonly string[], level: string | null, error: string | null, off?: readonly string[] }>} off: the cloud ones the list named, dropped with Google Cloud off
 */
export function carReviewers(load = loadSettings) {
  try {
    const settings = load();
    const found = settings.resolve('RT_CAR_REVIEWERS');
    if (!found) throw new Error("RT_CAR_REVIEWERS is not set at any level (rational-trains/settings.defaults.conf holds the system's default)");
    const names = found.value.split(',').map((n) => n.trim());
    const listed = PER_CAR.filter((r) => names.includes(r.key));
    const off = googleCloudOff(settings) ? keys((r) => r.cloud, listed) : [];
    const kept = keys((r) => !off.includes(r.key), listed);
    return Object.freeze({ keys: kept, level: found.level, error: null, ...(off.length ? { off } : {}) });
  } catch (error) {
    return Object.freeze({ keys: Object.freeze([GATING_REVIEWER]), level: null, error: /** @type {Error} */ (error).message });
  }
}

const CAR = carReviewers();
export const CAR_DEFAULT = CAR.keys;
export const CAR_DEFAULT_LEVEL = CAR.level;
export const CAR_DEFAULT_ERROR = CAR.error;
export const CAR_DEFAULT_OFF = CAR.off ?? Object.freeze([]);
// Who round 1 starts, kept apart from who gives a round its place (#1567).
export const DUE_IN_ROUND_ONE = keys((r) => CAR_DEFAULT.includes(r.key) && !r.gatesCar, REPORT_ORDER);
// Their tokens.input is the UNCACHED part of the prompt only.
export const UNCACHED_INPUT = keys((r) => r.uncachedInput);
export const ROUND_ONE_RULES = Object.freeze(REPORT_ORDER.filter((r) => r.rule).map((r) => Object.freeze([r.key, r.model, /** @type {string} */ (r.rule)])));
export const RIDE_ORDER = Object.freeze([...keys((r) => !r.trainLevel, REPORT_ORDER), ...keys((r) => r.trainLevel, REPORT_ORDER), ...keys((r) => r.trainOnly)]);
// [series, name] in the ride's order; a shared series takes the first key's name. v_train_scorecard reads them.
export const SCORECARD_SERIES = Object.freeze(
  [
    ...new Map(
      RIDE_ORDER.map((key) => /** @type {Readonly<Reviewer>} */ (reviewerOf(key)))
        .filter((r) => r.series != null)
        .map((r) => [/** @type {string} */ (r.series), NAMES[/** @type {string} */ (r.series)] ?? r.model]),
    ).entries(),
  ].map((pair) => Object.freeze(pair)),
);
/** @param {string} series */
export const seriesKeys = (series) => keys((r) => r.series === series);

/**
 * Keyed by PR number, so each named deployment needs its own folder or two repositories' same PR numbers collide, and
 * each install of one its own (#674), or a reinstall under the name reads the rounds of the PRs it numbers again.
 * @param {string | null} [deployment] null: the first deployment's
 */
export const reviewsDir = (deployment = deploymentOf()) => cacheDir('reviews', { deployment });
