// The mutation profile's words (#2604), for every reader of a mutation result: its outcomes, its score's rule and its journal
// rows. Pure, as classes.mjs is: the plugin loads the Factory Center's core, which reads them. Its table is static.schema.json.

/** @typedef {Record<string, any>} Metrics */

export const OUTCOMES = Object.freeze(['caught', 'survived', 'unviable', 'timed_out', 'skipped', 'failed']);
/** What was mutated, and how it is said: two kinds are never compared. @type {Readonly<Record<string, string>>} */
export const SAMPLES = Object.freeze({ changed: 'the changed files', share: "a night's share", whole: 'the whole code' });
export const SCORE = 'score_pct';
export const SUITE_FAILED = 'the unchanged suite failed before any mutant';
/** The profile's metrics that are words; `complete` is true or false. @type {Readonly<Record<string, readonly any[]>>} */
const WORDS = Object.freeze({ sample: Object.keys(SAMPLES), complete: [true, false], baseline: ['passed', 'failed'] });

/** @param {unknown} classes the classes a tool serves */
export const servesMutation = (classes) => Array.isArray(classes) && classes.some((c) => c?.class === 'mutation');

/** A number, or one of the profile's metrics that are words, which the profile then judges. @param {string} name @param {unknown} value */
export const isMetric = (name, value) => Number.isFinite(value) || (Object.hasOwn(WORDS, name) && ['string', 'boolean'].includes(typeof value));
/** A profile metric that is no number. @param {string} name @param {unknown} value */
export const isWord = (name, value) => Object.hasOwn(WORDS, name) && WORDS[name].includes(value);

/** @param {Metrics | null | undefined} m */
export const isProfile = (m) => Boolean(m) && OUTCOMES.every((k) => Number.isInteger(m?.[k])) && Object.keys(WORDS).every((k) => isWord(k, m?.[k]));

/** Whether any mutant came to an outcome, one no test reaches (mutator's `uncovered`) included. @param {Metrics} m */
export const anyMutant = (m) => [...OUTCOMES, 'uncovered'].some((k) => m[k] > 0);

/** The score of a whole sample, or why there is none. @param {Metrics} m @returns {{ score: number, why?: undefined } | { score: null, why: string }} */
export function scoreOf(m) {
  const ran = m.caught + m.survived;
  const left = m.files_skipped > 0 ? `${m.files_skipped} file${m.files_skipped === 1 ? '' : 's'} not finished` : 'mutants left with no outcome';
  const why = m.baseline === 'failed' ? SUITE_FAILED : !m.complete ? `incomplete: ${left}` : ran === 0 ? 'no mutant ran' : null;
  return why === null ? { score: Math.round((m.caught * 1000) / ran) / 10 } : { score: null, why };
}

/** The score with its sample. @param {Metrics} m */
export const scoreSaid = (m) => (({ score, why }) => (score === null ? `no score of ${SAMPLES[m.sample]} (${why})` : `score ${score}% of ${SAMPLES[m.sample]}`))(scoreOf(m));

/** The score, then each outcome apart, on one line. @param {Metrics} m */
export const profileSaid = (m) => `${scoreSaid(m)}, ${OUTCOMES.map((k) => `${k.replace('_', ' ')} ${m[k]}`).join(', ')}`;

/** A result's metrics as the journal's numbers: a word is a row named by it at 1 (`sample:changed`), `complete` 1 or 0. @param {Metrics} metrics @returns {[string, unknown][]} */
export const metricRows = (metrics) => Object.entries(metrics).map(([k, v]) => (typeof v === 'boolean' ? [k, Number(v)] : isWord(k, v) ? [`${k}:${v}`, 1] : [k, v]));

/** Those rows read back; none where they hold no profile, as before #2604. @param {{ rule: string, value: unknown }[]} rows @returns {Metrics | null} */
export function profileIn(rows) {
  const m = Object.fromEntries(rows.map(({ rule, value }) => ((word) => (word ? [word[1], word[2]] : [rule, rule === 'complete' ? Number(value) === 1 : Number(value)]))(/^(sample|baseline):(.+)$/.exec(rule))));
  return isProfile(m) ? m : null;
}
