// The class matrix (#2589): each analysis class's one state, from the tools that serve it and the operator's record of the
// classes (RT_ANALYSIS_CLASSES). The tools and their rows are given: run.mjs's classTools() says which there are,
// ratchet.mjs what a run read, class-files.mjs what the files say.
import fs from 'node:fs';
import path from 'node:path';

import { appChecks } from '../app-checks.mjs';
import { isObject } from './context.mjs';
import { failsRun } from './excess.mjs';
import { POLICIES, enforces, figure, heldText } from './policy.mjs';
import { NOT_RUN } from './registry.mjs';
import { readJson } from '../../lib/files.mjs';
import { CLASS_STATE, reasonOf } from '../../lib/seams/classes.mjs';
import { anyMutant, isProfile, OUTCOMES, profileSaid, SCORE, scoreSaid } from '../../lib/seams/mutation.mjs';
import { ANALYSIS_CLASSES } from '../../lib/seams/validate.mjs';

/**
 * @typedef {{ class: string, metric: string, unit: string, direction: 'lower' | 'higher', pin?: string }} Served
 * @typedef {{ tool: string, classes: readonly Served[], absent?: string | null, missing?: string | null, waits?: boolean }} ClassTool
 * @typedef {{ tool: string, state: string, mode?: string | null, reason?: string | null, cause?: string, total?: number | null, passed?: boolean, notDue?: boolean, rules?: Record<string, { count: number }>, metrics?: Record<string, any>, notComparable?: string, gates?: { gate: string, baseline: number, held: boolean, change: string }[], unheld?: { class: string, why: string }[] }} Row
 * @typedef {{ metric: string, value: number, unit: string, direction: string }} Reading
 * @typedef {{ tool: string, state: string, said: string, pin: string | null, readings: Reading[], sample?: string, notComparable?: true, past?: true }} Server
 * @typedef {{ class: string, state: string, policy?: string, limit?: Limit, notComparable?: true, idle?: string, required: boolean, failed: boolean, reason: string, tools: Server[] }} ClassState
 * @typedef {number | Record<string, number>} Limit  a gate's, for every figure of its class or by figure
 * @typedef {Record<string, { inapplicable?: string, required?: true, policy?: string, limit?: Limit }>} ClassRecord
 */

const IDS = ANALYSIS_CLASSES.map((c) => c.id);
/** The setting that names the record, as its problem and its own raises (#2603) are named. */
export const CLASS_RECORD = 'RT_ANALYSIS_CLASSES';
/** The stage's record of its tools' classes in a report folder, beside static/. */
export const CLASS_TOOLS_FILE = 'static-classes.json';
const S = CLASS_STATE;
const UNREAD = Object.freeze([S.unmapped, S.failed, S.outOfBudget, S.awaiting]);
const NOT_HERE = 'not here';

/** @param {string} id @param {any} own @returns {string[]} */
function entryProblems(id, own) {
  if (!IDS.includes(id)) return [`${id} is no analysis class (${IDS.join(', ')})`];
  const keys = isObject(own) ? Object.keys(own) : [];
  if (keys.length === 1 && typeof own.inapplicable === 'string' && own.inapplicable.trim()) return [];
  const said = keys.length > 0 && keys.every((k) => ['required', 'policy', 'limit'].includes(k)) && [undefined, true].includes(own.required);
  return said ? policyProblems(id, own) : [`${id} is neither { "inapplicable": "a reason" } nor { "required": true }, with or without a "policy" and its "limit"`];
}

/** @param {string} id @param {ClassRecord[string]} own @returns {string[]} */
function policyProblems(id, { required, policy, limit }) {
  const limits = isObject(limit) ? Object.values(limit) : [limit];
  const whole = limits.length > 0 && limits.every((n) => Number.isFinite(n) && n >= 0);
  return [
    policy !== undefined && !POLICIES.includes(policy) ? `${id}'s policy is ${JSON.stringify(policy)}, not one of ${POLICIES.join(', ')}` : '',
    policy === 'gate' && !whole ? `${id} is at gate, and its limit is not a number, 0 or more, nor one per figure` : '',
    policy !== 'gate' && limit !== undefined ? `${id} has a limit, which only the policy gate holds` : '',
    policy === 'off' && required ? `${id} is required, and its policy is off` : '',
  ].filter(Boolean);
}

/**
 * The operator's record at `file` under `root`; one that cannot be read marks nothing and says why, which fails a run.
 * @param {string} root @param {string | null | undefined} file RT_ANALYSIS_CLASSES @returns {{ classes: ClassRecord, problem: string | null }}
 */
export function classRecord(root, file) {
  if (!file || file === 'none') return { classes: {}, problem: null };
  try {
    return recordIn(fs.readFileSync(path.join(root, file), 'utf8'), file);
  } catch (error) {
    return { classes: {}, problem: `${file} cannot be read as JSON (${error.code ?? error.message})` };
  }
}

/** The record a file's text holds, or its problem; throws on text that is no JSON. @param {string} text @param {string} file @returns {{ classes: ClassRecord, problem: string | null }} */
export function recordIn(text, file) {
  const data = JSON.parse(text);
  const problems = isObject(data) ? Object.entries(data).flatMap(([id, own]) => entryProblems(id, own)) : ['it is not an object of class: record'];
  return problems.length ? { classes: {}, problem: `${file}: ${problems.join('; ')}` } : { classes: data, problem: null };
}

/** The figure as the tool gave it: a rule that found nothing by its count of 0, and none for one switched off, misnamed or not counted. @param {string} metric @param {Row} row @returns {number | null} */
const givenBy = (metric, row) => (metric === '*' ? row.total : (row.metrics?.[metric] ?? row.rules?.[metric]?.count)) ?? null;

/** @param {readonly Served[]} served @param {Row} row @returns {Reading[]} */
const readingsOf = (served, row) => served.flatMap(({ metric, unit, direction }) => ((value) => (value === null ? [] : [{ metric, value, unit, direction }]))(givenBy(metric, row)));

/** @param {Reading[]} readings */
const saidBy = (readings) => readings.map((r) => (readings.length > 1 ? `${figure(r)} (${r.metric})` : figure(r))).join(', ');

/** What a tool with no reading says of its classes. @param {ClassTool} t @param {Row | undefined} row @returns {[string, string]} */
function standingOf(t, row) {
  if (!row) return t.absent || t.missing ? [NOT_HERE, t.absent ?? `not installed on this machine: ${t.missing}`] : [S.awaiting, 'it has no baseline, so no run reads it'];
  const said = row.reason || t.absent || (row.state === 'off' ? 'its baseline is off' : `it is ${row.state}`);
  if (row.state === 'off') return [NOT_HERE, said];
  if (row.state === 'not applicable') return turnedAway(t, row, said);
  if (row.state === 'mapped' || row.state === 'deferred') return t.absent ? [NOT_HERE, t.absent] : [S.mapped, said];
  return [row.cause === NOT_RUN.timedOut ? S.outOfBudget : S.failed, said];
}

/**
 * A tool not applicable on this run: `mapped` only where the run says no reading was due (`notDue`); one that waits for the
 * tests and could not be asked (no changed lines known) failed to run, or a required class would pass unread.
 * @param {ClassTool} t @param {Row} row @param {string} said @returns {[string, string]}
 */
function turnedAway(t, row, said) {
  if (t.missing) return [NOT_HERE, `not installed on this machine: ${t.missing}`];
  if (row.notDue) return [S.mapped, said];
  return [t.waits && !t.absent ? S.failed : NOT_HERE, said];
}

/** @param {ClassTool} t @param {string} id @param {Row | undefined} row @returns {Server} */
function serverOf(t, id, row) {
  const served = t.classes.filter((c) => c.class === id);
  const own = { tool: t.tool, pin: served.find((c) => c.pin)?.pin ?? null, readings: /** @type {Reading[]} */ ([]) };
  if (row?.state !== 'ok') {
    const [state, said] = standingOf(t, row);
    return { ...own, state, said };
  }
  if (id === 'mutation') return mutationServer(own, served, row);
  if (row.metrics?.files === 0) return { ...own, state: S.awaiting, said: 'it read no file' };
  const readings = readingsOf(served, row);
  if (readings.length) return { ...own, readings, state: S.measured, ...judgedAs(id, saidBy(readings), row) };
  return row.passed ? { ...own, state: S.measured, said: 'passed, nothing counted' } : { ...own, state: S.awaiting, said: `it gave no ${served.map((c) => c.metric).join(', ')}` };
}

/** What the profile's words and its score already say, so no reading of them is said twice. */
const PROFILED = new Set([...OUTCOMES, 'score', SCORE, 'mutant-survived']);

/**
 * A mutation tool's reading (#2604): its score with its sample or why there is none, each outcome apart, then any figure of its
 * own; awaiting where no mutant came to an outcome, and failed where the result is not the profile's.
 * @param {Pick<Server, 'tool' | 'pin' | 'readings'>} own @param {readonly Served[]} served @param {Row} row @returns {Server}
 */
function mutationServer(own, served, row) {
  const m = row.metrics ?? {};
  if (!isProfile(m)) return { ...own, state: S.failed, said: 'its result does not hold the mutation profile' };
  if (!anyMutant(m)) return { ...own, state: S.awaiting, said: scoreSaid(m) };
  const readings = readingsOf(served, row);
  const more = readings.filter((r) => !PROFILED.has(r.metric));
  return { ...own, readings, sample: m.sample, state: S.measured, ...judgedAs('mutation', [profileSaid(m), saidBy(more)].filter(Boolean).join(', '), row) };
}

/** A reading as the run judged it (#2603): past its class's gate, not held as its class asks, or taken otherwise than its baseline's. @param {string} id @param {string} said @param {Row} row */
function judgedAs(id, said, { notComparable, gates = [], unheld = [] }) {
  const past = gates.filter((g) => g.gate === id && failsRun(g));
  const notes = [...past.map(heldText), ...unheld.filter((u) => u.class === id).map((u) => u.why), notComparable].filter(Boolean);
  return { said: [said, ...notes].join(', '), ...(past.length ? { past: /** @type {const} */ (true) } : {}), ...(notComparable ? { notComparable: /** @type {const} */ (true) } : {}) };
}

/** One state from the tools': measured where any one measured it, never green from none. @param {string[]} states */
function stateOf(states) {
  if (!states.length) return S.unmapped;
  if (states.includes(S.measured)) return S.measured;
  const broke = states.filter((s) => s === S.failed || s === S.outOfBudget);
  if (broke.length) return broke.includes(S.failed) ? S.failed : S.outOfBudget;
  return states.includes(S.mapped) ? S.mapped : S.awaiting;
}

/**
 * The matrix: each class of the catalogue, its one state, the tools that serve it and why. `rows`: a run's judged tools and
 * checks, or what the files say of each tool with a baseline. Only the record makes a class inapplicable.
 * @param {{ tools: readonly ClassTool[], rows: readonly Row[], record?: ClassRecord }} given @returns {ClassState[]}
 */
export function classMatrix({ tools, rows, record = {} }) {
  const at = new Map(rows.map((r) => [r.tool, r]));
  return IDS.map((id) => {
    const { inapplicable, policy, limit, required } = record[id] ?? {};
    if (inapplicable) return { class: id, state: S.inapplicable, required: false, failed: false, reason: inapplicable, tools: [] };
    if (policy === 'off') return { class: id, state: S.unmapped, policy, required: false, failed: false, reason: 'its policy is off', tools: [] };
    const servers = tools.filter((t) => t.classes.some((c) => c.class === id)).map((t) => serverOf(t, id, at.get(t.tool)));
    const here = servers.filter((s) => s.state !== NOT_HERE);
    const shown = here.length ? here : servers;
    const marks = { ...(policy ? { policy } : {}), ...(limit === undefined ? {} : { limit }), ...(here.some((s) => s.notComparable) ? { notComparable: /** @type {const} */ (true) } : {}) };
    return { class: id, state: stateOf(here.map((s) => s.state)), ...marks, required: required === true, failed: here.some((s) => s.past), reason: reasonOf(shown) || 'no tool declares it', tools: shown };
  });
}

/** A class's state as it is shown: one read otherwise than its baseline (#2603) says so. @param {ClassState} c */
export const stateSaid = (c) => (c.notComparable ? `${c.state} (not comparable)` : c.state);

/**
 * Why a measured class's ratchet or gate can hold nothing, as the record and the tools stand: no tool the ratchet holds
 * serves it, each that read it being report-only or a check of the app's; or none gives a figure its limit names. One that
 * serves it and did not run this time, or was not due, is the missing tool's rules to judge; one that is off holds nothing,
 * whether anything else read the class or not (#2656).
 * @param {ClassState} c @param {{ tools: readonly ClassTool[], rows: readonly Row[] }} by
 */
function idleOf(c, { tools, rows }) {
  if (!enforces(c.policy)) return '';
  const off = tools.filter((t) => t.classes.some((s) => s.class === c.class) && rows.some((r) => r.tool === t.tool && r.state === 'off')).map((t) => t.tool);
  if (c.state !== S.measured && !off.length) return '';
  const held = new Set(rows.filter((r) => r.mode === 'enforce' && r.state !== 'off' && (r.state !== 'not applicable' || r.notDue)).map((r) => r.tool));
  const given = new Set(tools.filter((t) => held.has(t.tool)).flatMap((t) => t.classes.filter((s) => s.class === c.class).map((s) => s.metric)));
  const read = c.tools.filter((t) => t.state === S.measured).map((t) => t.tool);
  const why = [read.length && `${read.join(', ')} read it, report-only or the app's own check`, off.length && `${off.join(', ')} ${off.length === 1 ? 'is' : 'are'} off`].filter(Boolean);
  if (!given.size) return `${why.join(', ')}, and no tool the ratchet holds serves it`;
  const lost = isObject(c.limit) ? Object.keys(c.limit).filter((metric) => !given.has(metric)) : [];
  return lost.length ? `no tool the ratchet holds gives ${lost.join(', ')}, which its limit names (they give ${[...given].join(', ')})` : '';
}

/**
 * The app's lint or type check as a tool's row: read where it passed or counted what failed it, never by a failed exit alone.
 * @param {string} tool @param {{ present?: boolean, status: number | null, errors?: number | null, warnings?: number }} c @returns {Row}
 */
function checkRow(tool, c) {
  if (c.present === false) return { tool, state: 'not applicable' };
  const total = c.errors == null ? null : c.errors + (c.warnings ?? 0);
  if (c.status === 0 || (c.status !== null && total)) return { tool, state: 'ok', total, passed: c.status === 0 };
  if (c.status === null) return { tool, state: 'did not run', reason: 'it left no exit status' };
  return { tool, state: 'did not run', reason: `it exited ${c.status} and counted nothing`, ...(c.status === 124 ? { cause: NOT_RUN.timedOut } : {}) };
}

/**
 * A run's matrix: the tools its stage recorded, their judged rows, the figures their own results give and the app's checks. A required class it did not measure
 * is held as an enforced tool that did not run (#2220): failed under RT_STATIC_MISSING=fail, and at a release under either. A
 * class past its gate, or whose policy can hold nothing, fails the run (#2603).
 * None, and no field for the verdict to carry, where the stage left no record: a part whose stage is another's, or a
 * report with none and nothing required.
 * @param {{ reportDir?: string, rows: readonly any[], record?: ClassRecord, release?: boolean, missing?: string, checks?: Record<string, any> }} run
 * @returns {{ rows: ClassState[], field: { classes?: ClassState[] } }}
 */
export function runClasses({ release = false, missing = 'warn', ...run }) {
  const read = readClasses(run);
  if (!read) return { rows: [], field: {} };
  const classes = read.map((c) => ({ ...c, failed: c.failed || Boolean(c.idle) || (c.required && UNREAD.includes(c.state) && (release || missing === 'fail')) }));
  return { rows: classes, field: { classes } };
}

/** @param {{ reportDir?: string, rows: readonly any[], record?: ClassRecord, checks?: Record<string, any> }} run @returns {ClassState[] | null} */
function readClasses({ reportDir, rows, record = {}, checks }) {
  if (!reportDir) return null;
  const recorded = readJson(path.join(reportDir, CLASS_TOOLS_FILE), null);
  const lost = !Array.isArray(recorded);
  if (lost && (!Object.values(record).some((r) => r.required) || fs.existsSync(path.join(reportDir, 'part.json')))) return null;
  const read = checks ?? appChecks(reportDir);
  // Run by hand or by a local survey, the stage has no check beside it.
  const beside = (/** @type {string} */ name) => (checks || fs.existsSync(path.join(reportDir, `${name}.status`)) ? checkRow(name, read[name]) : { tool: name, state: 'mapped', reason: 'every run runs it, and this was none' });
  const stage = 'static-stage';
  if (lost) return classMatrix({ tools: [{ tool: stage, classes: IDS.map((id) => ({ class: id, metric: '*', unit: 'findings', direction: 'lower' })) }], rows: [{ tool: stage, state: 'did not run', reason: 'it left no record of its tools' }], record });
  const by = { tools: recorded, rows: [...rows.map((r) => ownFigures(reportDir, r)), ...['lint', 'typecheck'].map(beside)] };
  return classMatrix({ ...by, record }).map((c) => ((idle) => (idle ? { ...c, idle } : c))(idleOf(c, by)));
}

/** A judged row with its result file's own rules and metrics, never the rules the ratchet adds at 0 from a baseline. @param {string} reportDir @param {any} row @returns {Row} */
function ownFigures(reportDir, row) {
  const { rules, metrics, notDue } = readJson(path.join(reportDir, 'static', `${row.tool}.json`)) ?? {};
  return { ...row, rules, metrics, notDue };
}

/** The classes a run's tool serves: its result's own, else the stage's record, where it left no result. @param {string | undefined} reportDir @param {string} tool @returns {readonly Served[]} */
export function servedIn(reportDir, tool) {
  if (!reportDir) return [];
  const own = readJson(path.join(reportDir, 'static', `${tool}.json`))?.classes ?? [readJson(path.join(reportDir, CLASS_TOOLS_FILE), [])].flat().find((t) => t?.tool === tool)?.classes;
  return Array.isArray(own) ? own : [];
}

/** The classes in one line, each not measured by name. @param {readonly ClassState[]} classes */
export function classesLine(classes) {
  const said = [S.measured, `${S.measured} (not comparable)`, S.unmapped, S.awaiting, S.failed, S.outOfBudget, S.mapped, S.inapplicable].flatMap((state) => {
    const ids = classes.filter((c) => stateSaid(c) === state).map((c) => c.class);
    const words = state === S.mapped ? 'mapped, no reading due' : state;
    return ids.length ? [`${ids.length} ${words}${state === S.measured || state === S.inapplicable ? '' : ` (${ids.join(', ')})`}`] : [];
  });
  return `classes: ${said.join(', ')}`;
}

/** That line as the log prints it, under the verdict; none where the run read no classes. @param {readonly ClassState[] | undefined} classes */
export const classLines = (classes) => (classes ? [`   ${classesLine(classes)}`] : []);

/** The classes whose ratchet or gate can hold nothing, for the run's first line; '' where there is none. @param {readonly ClassState[] | null | undefined} classes */
export const idleLine = (classes) => (classes ?? []).flatMap((c) => (c.idle ? [`the ${c.policy} of ${c.class} holds nothing, which fails the run: ${c.idle}`] : [])).join('; ');

/** The required classes a run did not measure, for its first line; '' where there is none. @param {readonly ClassState[] | null | undefined} classes */
export function requiredLine(classes) {
  const unread = (classes ?? []).filter((c) => c.required && UNREAD.includes(c.state));
  if (!unread.length) return '';
  return `required and not measured: ${unread.map((c) => `${c.class} (${c.state})`).join(', ')}${unread.some((c) => c.failed) ? ', which fails the run' : ''}`;
}
