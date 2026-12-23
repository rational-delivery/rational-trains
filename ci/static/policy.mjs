// The owner's policy per class (#2603), from the record of the classes (RT_ANALYSIS_CLASSES): which rules the ratchet holds at
// their baseline, and which figures a gate holds at its limit. A class with no policy asks what its tool's baseline mode does.
import { excessOf, isExcess } from './excess.mjs';

/**
 * @typedef {import('./classes.mjs').Served} Served
 * @typedef {import('./classes.mjs').ClassRecord} ClassRecord
 * @typedef {{ mode: string, served: readonly Served[], record: ClassRecord }} Terms  a tool's baseline mode, the classes it serves, the record
 * @typedef {{ rules: Record<string, any>, metrics: Record<string, number> }} Counted
 */

export const POLICIES = Object.freeze(['report', 'recommend', 'ratchet', 'gate', 'off']);
/** What a baseline's mode asks of a class with no policy. @type {Readonly<Record<string, string>>} */
export const ASKED = Object.freeze({ enforce: 'ratchet', report: 'report', off: 'off' });
export const CLASSES_OFF = 'every class it serves is off (RT_ANALYSIS_CLASSES)';

/** @param {string | undefined} policy */
export const enforces = (policy) => policy === 'ratchet' || policy === 'gate';

/** @param {ClassRecord} record @param {(policy: string | undefined) => string | undefined} f @returns {ClassRecord} */
const repoliced = (record, f) =>
  Object.fromEntries(
    Object.entries(record).map(([id, { policy, limit, ...own }]) => {
      const now = f(policy);
      return [id, { ...own, ...(now ? { policy: now } : {}), ...(now === 'gate' ? { limit } : {}) }];
    })
  );
/** For a survey, which gates nothing and measures every class. @param {ClassRecord} record */
export const unpoliced = (record) => repoliced(record, () => undefined);
/** For a report-only tool, which nothing holds. @param {ClassRecord} record */
export const unenforced = (record) => repoliced(record, (policy) => (enforces(policy) ? 'report' : policy));

/** @param {Terms} terms @returns {(c: Served) => string} */
const policyIn = ({ mode, record }) => (c) => record[c.class]?.policy ?? ASKED[mode];

/** The classes that name a rule: by its own metric, an excess by its rule's, else by `*`, which names the rest. @param {readonly Served[]} served @param {string} rule */
export function namedBy(served, rule) {
  const own = served.filter((c) => c.metric === rule || excessOf(c.metric) === rule);
  return own.length ? own : served.filter((c) => c.metric === '*');
}

/** The classes whose policies judge a rule: those that name it, or, where none does, every class of its tool. @param {readonly Served[]} served @param {string} rule */
const judging = (served, rule) => ((named) => (named.length ? named : served))(namedBy(served, rule));

/** The tool's mode as its classes' policies make it: `enforce` where any is held, `off` where all are. @param {Terms} terms */
export function modeUnder(terms) {
  if (terms.mode === 'off' || !terms.served.length) return terms.mode;
  const asked = terms.served.map(policyIn(terms));
  if (asked.every((p) => p === 'off')) return 'off';
  return asked.some(enforces) ? 'enforce' : 'report';
}

/**
 * Whether the ratchet holds a rule at its baseline: where a class that names it says so. A rule none names keeps the baseline's
 * mode while any class of its tool is held, and so does the excess of a gated rule, whose limit is not the excess's.
 * @param {string} rule @param {Terms} terms
 */
export function ratchets(rule, terms) {
  const { mode, served } = terms;
  if (mode === 'off' || !served.length) return mode === 'enforce';
  const named = namedBy(served, rule);
  const asked = judging(served, rule).map(policyIn(terms));
  if (named.length && asked.includes('ratchet')) return true;
  return mode === 'enforce' && (isExcess(rule) || !named.length) && asked.some(enforces);
}

/** What the record adds to a rule's row: the classes that hold it, and those that recommend. @param {string} rule @param {Terms} terms @returns {{ by?: string[], recommend?: string[] }} */
export function saidOfRule(rule, terms) {
  if (!terms.served.some((c) => terms.record[c.class]?.policy)) return {};
  const at = (/** @type {string} */ policy) => [...new Set(judging(terms.served, rule).filter((c) => policyIn(terms)(c) === policy).map((c) => c.class))];
  const [by, recommend] = [at('ratchet'), at('recommend')];
  return { ...(by.length ? { by } : {}), ...(recommend.length ? { recommend } : {}) };
}

/** A gate's limit for one figure: the one number, or the figure's own; null where it names no such figure. @param {number | Record<string, number> | undefined} limit @param {string} metric @returns {number | null} */
export const limitFor = (limit, metric) => (typeof limit === 'number' ? limit : limit && Object.hasOwn(limit, metric) ? limit[metric] : null);

/** A class's figure in one run, `*` the count of every rule it names; null where the run did not give it. @param {Counted} run @param {Served} c @param {readonly Served[]} served */
function figureOf({ rules, metrics }, c, served) {
  if (c.metric === '*') {
    const own = Object.entries(rules).filter(([rule]) => !isExcess(rule) && namedBy(served, rule).includes(c)).map(([, r]) => r);
    const sum = (/** @type {'count' | 'drift'} */ key) => own.reduce((n, r) => n + (r[key] ?? 0), 0);
    return { count: sum('count'), drift: sum('drift'), places: own.flatMap((r) => r.places), notes: own.flatMap((r) => r.notes ?? []) };
  }
  const rule = rules[c.metric];
  const count = metrics[c.metric] ?? rule?.count;
  return count === undefined ? null : { count, drift: rule?.drift ?? 0, places: rule?.places ?? [], notes: rule?.notes ?? [] };
}

/**
 * Each gated figure of a run, as a row the ratchet judges beside its rules: `baseline` is the limit, held in the figure's own
 * direction. Every finding of it outside the branch's change is drift, as a rule's is (#1781).
 * @param {Counted} run @param {Terms} terms @param {boolean} release
 */
export function gatesOf(run, terms, release) {
  return terms.served.flatMap((c) => {
    const own = terms.record[c.class];
    const limit = own?.policy === 'gate' ? limitFor(own.limit, c.metric) : null;
    const read = limit === null ? null : figureOf(run, c, terms.served);
    if (limit === null || !read) return [];
    const past = c.direction === 'higher' ? read.count < limit : read.count > limit;
    const drift = !release && read.drift > 0 && read.drift === read.count;
    return [{ rule: c.metric, gate: c.class, direction: c.direction, unit: c.unit, severity: null, count: read.count, places: read.places, baseline: limit, delta: Math.round((read.count - limit) * 1000) / 1000, held: true, change: !past ? 'same' : drift ? 'drift' : 'increase', ...(read.notes.length ? { notes: read.notes } : {}) }];
  });
}

/**
 * What a tool's classes ask to be held and one run could not hold, each with why: a ratchet over a metric or a `reportOnly`
 * rule, which no baseline counts, and a gate over a figure the run did not give, named in `missed`.
 * @param {Counted} run @param {Terms} terms @param {Record<string, string>} reportOnly @returns {{ class: string, why: string, missed?: string[] }[]}
 */
export function unheldIn(run, terms, reportOnly) {
  const counted = (/** @type {Served} */ c) => c.metric === '*' || (!(c.metric in reportOnly) && (!(c.metric in run.metrics) || c.metric in run.rules));
  return [...new Set(terms.served.map((c) => c.class))].flatMap((id) => {
    const { policy, limit } = terms.record[id] ?? {};
    const mine = terms.served.filter((c) => c.class === id);
    if (policy === 'ratchet') return mine.some(counted) ? [] : [{ class: id, why: 'no baseline counts it, so its ratchet holds nothing (a gate would)' }];
    const missed = mine.filter((c) => policy === 'gate' && limitFor(limit, c.metric) !== null && !figureOf(run, c, terms.served)).map((c) => c.metric);
    return missed.length ? [{ class: id, why: `its gate was given no ${missed.join(', ')}`, missed }] : [];
  });
}

/** A figure with its unit: 83 findings, 1 finding, 1.2%. @param {{ value: number, unit: string }} r */
export const figure = ({ value, unit }) => (unit === '%' ? `${value}%` : `${value} ${value === 1 && /^\w+s$/.test(unit) ? unit.slice(0, -1) : unit}`);
/** What a judged row found. @param {{ count: number, unit?: string }} r */
export const foundText = (r) => figure({ value: r.count, unit: r.unit ?? 'findings' });
/** What holds a judged row, and at what. @param {{ baseline: number, gate?: string, direction?: string, by?: string[] }} r */
export const heldText = (r) => (r.gate ? `the gate of ${r.gate} ${r.direction === 'higher' ? 'asks for at least' : 'allows'} ${r.baseline}` : `the baseline allows ${r.baseline}${r.by ? ` (held by ${r.by.join(', ')})` : ''}`);

/** A record's entry in words: `required, gate at 0`. @param {ClassRecord[string] | undefined} own */
export function entrySaid({ inapplicable, required, policy, limit } = {}) {
  if (inapplicable) return 'inapplicable';
  const at = limit === undefined ? '' : ` at ${typeof limit === 'number' ? limit : Object.entries(limit).map(([metric, n]) => `${metric} ${n}`).join(', ')}`;
  return [required && 'required', policy && `${policy}${at}`].filter(Boolean).join(', ');
}
