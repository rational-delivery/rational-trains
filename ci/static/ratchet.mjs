#!/usr/bin/env node
// node rational-trains/ci/static/ratchet.mjs [--report <dir>]: the static verdict, exit 1 when FAILED.
// --update [<tool> ...] [--report <dir> | --run <run>] [--raise --approved <link>]: rewrites baselines, down only without --raise.
// --changed, --mark-release and --notify-drift serve cloud-test.sh.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../../lib/config.mjs';
import { readJson } from '../../lib/files.mjs';
import { gcloudEnv } from '../../lib/gcloud.mjs';
import { productFact, productFacts } from '../../lib/product.mjs';
import { CLASS_RECORD, classLines, classRecord, idleLine, requiredLine, runClasses, servedIn } from './classes.mjs';
import { CONTEXT_FILE, addedAndRemoved, count, dict, isObject, readContextFile, toolsIn } from './context.mjs';
import { notifyDrift } from './drift.mjs';
import { excessLine, excessRow, failsRun, isExcess, setExcess, unnamedLines } from './excess.mjs';
import { functionList, isIncomplete, listFrom, withCompleteness, withFunctions } from './functions.mjs';
import { baseRef, leftToRelease, loweredRows, loweringsOf, ontoTrain, slackRoute, withLowers } from './lowered.mjs';
import { LOCKFILE, lockfileChanges, scannedLockfile } from './osv.mjs';
import { CLASSES_OFF, foundText, gatesOf, heldText, modeUnder, ratchets, saidOfRule, unenforced, unheldIn, unpoliced } from './policy.mjs';
import { RAISE_TRAILER, isApproval, openRaises, raiseReason, raisesOf as raisesIn, servedHere } from './raises.mjs';
import { notComparable, parseReading, readingOf } from './reading.mjs';
import { isProfile, isWord, scoreSaid } from '../../lib/seams/mutation.mjs';
import { NOT_RUN, causeOf, productAdapters, recordOf, registryProblems } from './registry.mjs';
import { NOT_GATED, REPO_ROOT, gateOn, loadSettings } from '../../lib/settings.mjs';
import { copyPrefix, inCopy, noProduct, productGiven, systemPrefix } from '../../lib/system-root.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = REPO_ROOT;
/** The old place, beside this file: the first product's counts until #878, a folder that holds no baseline since. */
export const OLD_BASELINE_DIR = path.join(HERE, 'baseline');

export const NO_BASELINES = 'no baselines (RT_STATIC_BASELINES=none)';
export const EMPTY_OLD_PLACE = `no baselines (the old place, ${systemPrefix()}ci/static/baseline/, holds none since #878: RT_STATIC_BASELINES names the product's own folder, or none)`;
/**
 * The product's baselines and, when it has none, why: RT_STATIC_BASELINES's place, else the old folder beside this file;
 * none for `none` or a folder in the copy, and the old folder with no baseline in it says so rather than pass as unreadable.
 * @param {ReturnType<typeof productFacts>} [facts] @param {string | null} [copy] @param {string} [old]
 * @returns {{ dir: string | null, note: string | null }}
 */
export function productBaselines(facts = productFacts(), copy = copyPrefix(), old = OLD_BASELINE_DIR) {
  const rel = facts.calibrationPlace('staticBaselines');
  const dir = rel ? path.join(ROOT, rel) : old;
  if (facts.calibrationNone('staticBaselines') || inCopy(path.relative(ROOT, dir), copy)) return { dir: null, note: NO_BASELINES };
  return path.resolve(dir) === path.resolve(old) && !toolsIn(dir).length ? { dir: null, note: EMPTY_OLD_PLACE } : { dir, note: null };
}
/** PRODUCT_NOTE: why the product lists no tool, or null; the run and the report say it. */
export const { dir: BASELINE_DIR, note: PRODUCT_NOTE } = productGiven() ? productBaselines() : { dir: null, note: noProduct() };
/** The system's own baselines: the tools over rational-trains/ itself. */
export const SYSTEM_BASELINE_DIR = path.join(HERE, 'system-baseline');
/** The system's folder relative to ROOT, where its tools and their configs are: `.` in a repository of its own. */
export const SYSTEM_DIR = path.relative(ROOT, path.resolve(HERE, '../..')) || '.';
/**
 * The product's folder, then system-baseline/ only where the system is the repository's root, copy or no copy: #878
 * @param {string | null} product @param {{ prefix?: string, system?: string }} [options]
 */
export const baselineDirs = (product, { prefix = systemPrefix(), system = SYSTEM_BASELINE_DIR } = {}) => Object.freeze([product, prefix ? null : system].filter((dir) => dir !== null));
/** Every baseline folder, the product's first. A `baselineDir` below is one folder or a list of them. */
export const BASELINE_DIRS = baselineDirs(BASELINE_DIR);
/**
 * @typedef {import('./raises.mjs').Raise} Raise
 * @typedef {import('./lowered.mjs').Lowering} Lowering
 * @typedef {{ reportDir?: string, baselineDir?: readonly string[], changed?: { files?: string[], base?: { ref?: string | null, mergeBase?: string } | null, raises?: Raise[], lowers?: Lowering[], lockfile?: string[], removed?: string[] } | null, release?: boolean, noBaselines?: string | boolean | null, kept?: string[], missing?: string, gates?: string | null, tools?: string[] | null, raise?: boolean, write?: boolean, enforcedOnly?: boolean, initialize?: boolean, keepSlack?: boolean, run?: string | null, record?: import('./policy.mjs').ClassRecord, say?: (line: string) => void }} JudgeOptions
 */
export { CONTEXT_FILE, isApproval, readContextFile };
export { driftNotice } from './drift.mjs';
export const MODES = ['off', 'report', 'enforce'];
/** The folder of a survey's report holding the report-mode baselines its stage ran by. */
export const SURVEY_BASELINES = 'survey-baseline';
const TOOL_NAME = /^[a-z][a-z0-9-]*$/;
const BASELINE_KEYS = ['tool', 'mode', 'note', 'reading', 'rules', 'reportOnly', 'functions'];
/** Places named under a failed rule in the log and on the report page; every place is in the result file. */
const SHOWN_PLACES = 20;
const dirsOf = (baselineDir) => (Array.isArray(baselineDir) ? [...baselineDir] : [baselineDir]);

/**
 * The baseline folders that cannot be read, each with why: a missing folder would list no tool and pass the run.
 * @returns {{ dir: string, reason: string }[]}
 */
function unreadableFolders(baselineDir = BASELINE_DIRS) {
  const out = [];
  for (const dir of dirsOf(baselineDir)) {
    try {
      fs.readdirSync(dir);
    } catch (error) {
      out.push({ dir, reason: `the baseline folder ${shown(dir)} cannot be read (${error?.code ?? error?.message ?? error}): no tool whose baseline is there is run or judged, so the run fails` });
    }
  }
  return out;
}

/** The tools: every <name>.json in the baseline folders, each name once. There is no other list. */
export function listTools(baselineDir = BASELINE_DIRS) {
  return [...new Set(dirsOf(baselineDir).flatMap(toolsIn))].sort();
}

export function parseBaseline(text, tool) {
  if (!TOOL_NAME.test(tool)) throw new Error(`"${tool}" is not a tool's name (lower case, digits and dashes)`);
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new Error(`not JSON (${error.message})`);
  }
  if (!isObject(data)) throw new Error('not a JSON object');
  const unknown = Object.keys(data).filter((k) => !BASELINE_KEYS.includes(k));
  if (unknown.length) throw new Error(`unknown key ${unknown.map((k) => `"${k}"`).join(', ')} (the keys are ${BASELINE_KEYS.join(', ')})`);
  if (data.tool !== tool) throw new Error(`"tool" is ${JSON.stringify(data.tool)}, and the file is ${tool}.json`);
  if (!MODES.includes(data.mode)) throw new Error(`"mode" is ${JSON.stringify(data.mode)}: it is one of ${MODES.join(', ')}`);
  if (data.note !== undefined && typeof data.note !== 'string') throw new Error('"note" is not a string');
  const rules = data.rules ?? {};
  if (!isObject(rules)) throw new Error('"rules" is not an object of rule: count');
  for (const [rule, n] of Object.entries(rules)) {
    if (!count(n)) throw new Error(`rule "${rule}" has ${JSON.stringify(n)}: a baseline is a whole number, 0 or more`);
  }
  const reportOnly = data.reportOnly ?? {};
  if (!isObject(reportOnly)) throw new Error('"reportOnly" is not an object of rule: reason');
  for (const [rule, reason] of Object.entries(reportOnly)) {
    if (typeof reason !== 'string' || !reason.trim()) throw new Error(`"reportOnly" rule "${rule}" has no reason: a rule the ratchet does not hold says why, next to it`);
    if (Object.hasOwn(rules, rule)) throw new Error(`rule "${rule}" is under both "rules" and "reportOnly": it is held, or it is not`);
  }
  return { tool, mode: data.mode, note: data.note ?? null, reading: parseReading(data.reading), rules: dict(Object.entries(rules)), reportOnly: dict(Object.entries(reportOnly)), functions: functionList(data.functions) };
}

const shown = (file) => {
  const rel = path.relative(ROOT, file);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : file;
};

/** A tool's baseline file, in the first folder when none has it; throws when two folders have it. */
export function baselineFile(baselineDir, tool) {
  const dirs = dirsOf(baselineDir);
  const found = dirs.map((dir) => path.join(dir, `${tool}.json`)).filter((file) => fs.existsSync(file));
  if (found.length > 1) throw new Error(`${tool}.json is in ${found.length} baseline folders (${found.map((f) => shown(path.dirname(f))).join(', ')}): a tool has one baseline`);
  return found[0] ?? path.join(dirs[0], `${tool}.json`);
}

export function readBaseline(baselineDir, tool) {
  const file = baselineFile(baselineDir, tool);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    throw new Error(`${path.basename(file)} cannot be read (${error.code ?? error.message})`);
  }
  try {
    return parseBaseline(text, tool);
  } catch (error) {
    throw new Error(`${path.basename(file)}: ${error.message}`);
  }
}

/** A baseline as its file's text: the keys in one order and the rules sorted, so a rewrite changes only what changed. */
export function formatBaseline(baseline) {
  const sorted = (map) => dict(Object.entries(map).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const out = { tool: baseline.tool, mode: baseline.mode };
  Object.assign(out, baseline.note != null ? { note: baseline.note } : {}, baseline.reading ? { reading: baseline.reading } : {});
  out.rules = sorted(baseline.rules);
  Object.assign(out, { reportOnly: sorted(baseline.reportOnly) }, baseline.functions ? { functions: baseline.functions } : {});
  return `${JSON.stringify(out, null, 2)}\n`;
}

const resultFile = (reportDir, tool) => path.join(reportDir, 'static', `${tool}.json`);

/** #2220: RT_STATIC_MISSING also judges an enforced tool that ran out of time or left no result. */
const missedBy = (read, enforced) => 'notInstalled' in read || (enforced && 'cause' in read);
/** #2742: the branch adds the tool, so the merge base's copy, read whole, has no declaration of it yet: never a copy that is missing, changed or unreadable. @param {any} t @returns {{ newTool?: true }} */
export const newOf = (t) => (t.newTool === true ? { newTool: true } : {});
const notRunOf = (read) => ({ ...('notInstalled' in read ? { notInstalled: read.notInstalled } : {}), ...('cause' in read ? { cause: read.cause } : {}), ...newOf(read) });

/** A tool's result as run.mjs left it: `{ ok: true, result }`, or `{ ok: false, reason }` when there is none to count. */
function readResult(reportDir, tool) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(resultFile(reportDir, tool), 'utf8'));
  } catch (error) {
    return error.code === 'ENOENT' ? { ok: false, cause: NOT_RUN.noResult, reason: 'the stage left no result for it' } : { ok: false, reason: `its result cannot be read (${error.message})` };
  }
  if (!isObject(data)) return { ok: false, reason: 'its result is not a JSON object' };
  const seconds = Number.isFinite(data.seconds) ? data.seconds : null;
  const version = typeof data.version === 'string' ? data.version : null;
  const reportOnly = typeof data.reportOnly === 'string' && data.reportOnly ? data.reportOnly : null;
  if (['did not run', 'failed', 'unavailable'].includes(data.status)) return { ok: false, ...(data.status === 'did not run' ? {} : { state: data.status }), reason: String(data.reason || 'no reason given'), ...(typeof data.notInstalled === 'string' && data.notInstalled ? { notInstalled: data.notInstalled } : {}), ...causeOf(data), ...newOf(data), ...(isProfile(data.metrics) ? { metrics: metricsIn(data) } : {}), seconds, version, reportOnly };
  if (data.status === 'not applicable') return { ok: false, notApplicable: true, reason: String(data.reason || 'no reason given'), seconds: null, version: null, reportOnly };
  if (data.status !== 'ok') return { ok: false, reason: `its result says "${data.status}", which is no count`, seconds, version, reportOnly };
  if (!isObject(data.rules)) return { ok: false, reason: 'its result has no rules', seconds, version, reportOnly };
  const rules = dict();
  for (const [rule, r] of Object.entries(data.rules)) {
    if (!isObject(r) || !count(r.count)) return { ok: false, reason: `its result has no whole count for rule "${rule}"`, seconds, version };
    rules[rule] = {
      count: r.count,
      severity: typeof r.severity === 'string' ? r.severity : null,
      places: Array.isArray(r.places) ? r.places.filter((p) => typeof p === 'string') : [],
      ...(count(r.drift) && r.drift > 0 ? { drift: Math.min(r.drift, r.count), notes: Array.isArray(r.notes) ? r.notes.filter((n) => typeof n === 'string') : [] } : {}),
      ...describedIn(r),
    };
  }
  return { ok: true, reportOnly, result: { tool, version, config: data.config, scope: data.scope, seconds, rules, metrics: metricsIn(data), reason: typeof data.reason === 'string' && data.reason ? data.reason : null, ...withFunctions(data) } };
}

/** Its numbers, and the mutation profile's words (#2604). @param {any} data */
const metricsIn = ({ metrics }) => dict(Object.entries(isObject(metrics) ? metrics : {}).filter(([name, value]) => Number.isFinite(value) || isWord(name, value)));

/** Kept apart from drift's notes (#751). */
const describedIn = (r) => ({ ...(Array.isArray(r.descriptions) ? { descriptions: r.descriptions.filter((d) => isObject(d) && typeof d.text === 'string' && d.text && (d.place === null || typeof d.place === 'string')).map((d) => ({ place: d.place, text: d.text })) } : {}), ...(count(r.descriptionsCut) && r.descriptionsCut ? { descriptionsCut: r.descriptionsCut } : {}) });

/** A place's file: "src/a.js:12" and "src/a.js:12:3" are both in src/a.js. */
export const fileOf = (place) => String(place).replace(/(:\d+){1,2}$/, '');

const uncounted = () => ({ version: null, seconds: null, total: null, held: null, rules: [], metrics: {}, increases: [], lowerable: [], drifts: [] });

export const NO_RESULT_AT_RELEASE = "a release into main does not open without every enforced tool's result";
/** NOT_MEASURED is the verdict's third word: nothing failed and no tool ran `ok`. It fails nothing, and is never read as PASSED. */
export const [NOT_MEASURED, NOT_INSTALLED, MISSING_FAILS] = ['NOT MEASURED', 'not installed on this machine', 'RT_STATIC_MISSING=fail fails the run'];

const PART_BUILD = "its coverage build is incomplete, far more measured files with no coverage than in the baseline's: no baseline is lowered from it";
const [OTHER_SAMPLE, PART_SAMPLE] = ["its baseline was read over another kind of sample: the two are not compared", 'its sample is incomplete: no baseline is lowered from it'];
/** Why a mutation run's counts lower no baseline (#2604): another kind of sample than its reading's, or one not whole. @param {any} reading @param {any} result */
const unlikeOf = (reading, { metrics, scope }) => (!isProfile(metrics) ? null : reading?.scope && scope && reading.scope.mode !== scope.mode ? OTHER_SAMPLE : metrics.complete ? null : PART_SAMPLE);

/** One rule of a tool that ran, against its baseline where the ratchet holds it. @param {string} rule @param {Record<string, any>} by */
function judgeRule(rule, { result, baseline, terms, changedFiles, release, unlike }) {
  const found = result.rules[rule] ?? { count: 0, severity: null, places: [] };
  const row = { rule, severity: found.severity, count: found.count, places: found.places, ...(found.drift ? { drift: found.drift, notes: found.notes } : {}), ...describedIn(found), ...saidOfRule(rule, terms) };
  if (rule in baseline.reportOnly) return { ...row, baseline: null, delta: null, held: false, change: 'reported', why: baseline.reportOnly[rule] };
  if (unlike === OTHER_SAMPLE) return { ...row, baseline: null, delta: null, held: false, change: 'reported', why: unlike };
  const held = ratchets(rule, terms);
  if (isExcess(rule) && !(rule in result.rules && rule in baseline.rules)) return excessRow(row, rule in result.rules, baseline.rules[rule], held);
  const allowed = baseline.rules[rule] ?? 0;
  const delta = found.count - allowed;
  // Drift: above the baseline with every finding outside the branch's change.
  const drift = delta > 0 && !release && found.drift === found.count;
  return newIn({ ...row, baseline: allowed, delta, held, change: drift ? 'drift' : delta > 0 ? 'increase' : delta < 0 ? 'decrease' : 'same' }, changedFiles, delta > 0);
}

/** A count cannot say which places are new: the nearest answer is those in the files this branch changed. @param {any} row @param {Set<string> | null} changedFiles @param {boolean} above */
const newIn = (row, changedFiles, above) => (above && changedFiles ? { ...row, newPlaces: row.places.filter((p) => changedFiles.has(fileOf(p))) } : row);

/** A tool that ran: its rules against their baselines, and its classes' gates against their limits (#2603). @param {Record<string, any>} by */
function judgeCounts({ head, result, baseline, terms, changed, release, inKept }) {
  const changedFiles = Array.isArray(changed?.files) ? new Set(changed.files) : null;
  const names = [...new Set([...Object.keys(result.rules), ...Object.keys(baseline.rules)])].sort();
  const unlike = unlikeOf(baseline.reading, result) ?? (isIncomplete(result.metrics, baseline.functions) ? PART_BUILD : null);
  const rules = names.map((rule) => judgeRule(rule, { result, baseline, terms, changedFiles, release, unlike }));
  const gates = gatesOf(result, terms, release).map((g) => newIn(g, changedFiles, g.change === 'increase'));
  const counted = rules.filter((r) => r.baseline !== null && !isExcess(r.rule));
  const sum = (list, key) => list.reduce((n, r) => n + r[key], 0);
  const increases = [...rules, ...gates].filter(failsRun);
  // A kept folder's decrease is no slack to lower here: rt#102
  const slack = inKept || unlike ? [] : rules.filter((r) => r.held && r.change === 'decrease');
  // #2656: only a run of the whole code lowers its mutation baseline, and the release lowers from a car's sample.
  const spared = release && slack.length > 0 && isProfile(result.metrics) && result.metrics.sample === 'whole';
  const lowerable = spared ? [] : slack;
  const [moved, unheld] = [notComparable(baseline.reading, result), unheldIn(result, terms, baseline.reportOnly)];
  return {
    ...head,
    state: 'ok',
    reason: result.reason,
    failed: increases.length > 0 || (release && lowerable.length > 0),
    version: result.version,
    seconds: result.seconds,
    total: sum(rules.filter((r) => !isExcess(r.rule)), 'count'),
    held: { count: sum(counted, 'count'), baseline: sum(counted, 'baseline'), delta: sum(counted, 'delta') },
    rules,
    metrics: result.metrics,
    increases,
    lowerable, ...(spared ? { slack } : {}),
    drifts: [...rules, ...gates].filter((r) => r.held && r.change === 'drift'),
    ...(gates.length ? { gates } : {}), ...(unheld.length ? { unheld } : {}), ...(moved ? { notComparable: moved } : {}), ...(unlike ? { unlike } : {}), ...withFunctions(result),
  };
}

/** A tool with no count to judge: not applicable, a state of its own, or did not run. @param {any} read @param {{ head: { tool: string, mode: string }, release: boolean, onMissing: string }} by */
function judgeUnread(read, { head, release, onMissing }) {
  const none = uncounted();
  if (read.notApplicable) return { ...head, state: 'not applicable', reason: read.reason, failed: false, ...none };
  const enforced = head.mode === 'enforce';
  const took = { version: read.version ?? null, seconds: read.seconds ?? null };
  // #454's matrix, #463: unavailable is red under either policy; a failed run fails where the baseline enforces it.
  if ('state' in read) return { ...head, state: read.state, reason: read.reason, failed: read.state === 'unavailable' || enforced, ...none, ...took, ...(read.metrics ? { metrics: read.metrics } : {}) };
  const [held, failsHere] = [release && enforced && !read.newTool, missedBy(read, enforced) && onMissing === 'fail'];
  return { ...head, state: 'did not run', reason: held ? `${read.reason}, and ${NO_RESULT_AT_RELEASE}` : failsHere ? `${read.reason}, and ${MISSING_FAILS}` : read.reason, failed: held || failsHere, ...notRunOf(read), ...none, ...took };
}

/**
 * One tool's verdict: `state` off (RT_GATES's `gates` leaving it out too), ok, "did not run", "not applicable" or invalid; `failed`, whether it fails the run.
 * `mode` is the baseline's as the record's policies make it (#2603): enforce where any class of the tool is held.
 * @param {string} tool @param {JudgeOptions} [options]
 */
export function judgeTool(tool, { reportDir, baselineDir = BASELINE_DIRS, changed = null, release = false, kept = keptDirs(baselineDir), missing: onMissing = 'warn', gates = null, record = recordRead().classes } = {}) {
  const none = uncounted();
  let baseline;
  let inKept;
  try {
    baseline = readBaseline(baselineDir, tool);
    inKept = kept.some((dir) => path.resolve(dir) === path.dirname(path.resolve(baselineFile(baselineDir, tool))));
  } catch (error) {
    return { tool, mode: null, state: 'invalid', reason: error.message, failed: true, ...none };
  }
  const head = { tool, mode: baseline.mode };
  const unapproved = openRaises(changed, reportDir).filter((r) => r.tool === tool);
  if (unapproved.length) return { ...head, state: 'invalid', reason: raiseReason(unapproved), failed: true, unapproved, ...none };
  if (baseline.mode === 'off' || !gateOn(gates, tool)) return { ...head, state: 'off', reason: gateOn(gates, tool) ? null : NOT_GATED, failed: false, ...none };
  const read = readResult(reportDir, tool);
  // A report-only tool is never held: a baseline that enforces it fails the run.
  if (read.reportOnly && baseline.mode === 'enforce') return { ...head, state: 'invalid', reason: `its baseline enforces it, and it is report-only (${read.reportOnly}): its mode is report or off`, failed: true, ...none };
  const terms = { mode: baseline.mode, served: servedIn(reportDir, tool), record: read.reportOnly ? unenforced(record) : record };
  head.mode = modeUnder(terms);
  if (head.mode === 'off') return { ...head, state: 'off', reason: CLASSES_OFF, failed: false, ...none };
  if (!read.ok) return judgeUnread(read, { head, release: Boolean(release), onMissing });
  return judgeCounts({ head, result: read.result, baseline, terms, changed, release, inKept });
}

/** #2475: a part's report (its part.json) defers the tools the merge of the parts runs after the tests, which have no result here. */
const deferring = (rows, reportDir, deferred = (reportDir && readJson(path.join(reportDir, 'part.json'), null)?.deferred) || []) => rows.map((t) => (t.state === 'did not run' && deferred.includes(t.tool) ? { tool: t.tool, mode: t.mode, state: 'deferred', reason: 'the merge of the parts runs it after the tests, on the whole run', failed: false, ...uncounted() } : t));

/** The operator's record of the classes (#2589), and its problem as a row that fails the run. */
const recordRead = ({ classes, problem } = classRecord(ROOT, productFact('analysisClasses')), survey = false) => ({ classes: survey ? unpoliced(classes) : classes, ...(problem ? { rows: [{ tool: CLASS_RECORD, mode: null, state: 'invalid', reason: problem, failed: true, registry: true, ...uncounted() }], counts: { classRecord: 1 } } : { rows: [], counts: {} }) });

const wordOf = (ok) => (ok ? 'PASSED' : NOT_MEASURED);

/**
 * The run's verdict: FAILED when any tool's row fails it, NOT_MEASURED when none does and none ran `ok`; `changed` is `{ files }` when the branch's files are known.
 * A release into main also fails on an enforced rule below its baseline: it leaves no slack. `adapters`: the product's,
 * whose shadow and RT_GATES names no adapter has fail it (#461), and whose revision and digest it records. `record`: the
 * operator's of the classes (#2589), a required one a run did not measure held as `missing` says, each class's policy the
 * ratchet's (#2603) but on a `survey`, which gates nothing; `checks`: the app's, read.
 * @param {Omit<JudgeOptions, 'record'> & { survey?: boolean, adapters?: import('./registry.mjs').Adapters, record?: ReturnType<typeof classRecord>, checks?: Record<string, any> }} [options]
 */
export function verdict({ reportDir, baselineDir = BASELINE_DIRS, changed = null, release = false, noBaselines = /** @type {string | boolean | null} */ (baselineDir === BASELINE_DIRS ? PRODUCT_NOTE : null), kept = keptDirs(baselineDir), missing: onMissing = loadSettings().get('staticMissing') ?? 'warn', gates = null, adapters = productAdapters(), record, checks, survey = false } = {}) {
  const folders = unreadableFolders(baselineDir).map(({ dir, reason }) => ({ tool: shown(dir), mode: null, state: 'invalid', reason, failed: true, ...uncounted() }));
  const listed = listTools(baselineDir);
  const raises = openRaises(changed, reportDir);
  // A tool whose baseline file is gone is listed nowhere, and the record is no tool: their unapproved raises are rows of their own.
  const gone = new Map();
  for (const r of raises) if (!listed.includes(r.tool)) gone.set(r.tool, [...(gone.get(r.tool) ?? []), r]);
  const deleted = [...gone].map(([tool, list]) => ({ tool, mode: null, state: 'invalid', reason: raiseReason(list), failed: true, unapproved: list, ...uncounted() }));
  const registry = registryProblems(adapters, gates, listed).map(({ tool, reason }) => ({ tool, mode: null, state: 'invalid', reason, failed: true, registry: true, ...uncounted() }));
  const recorded = recordOf(adapters, registry.length);
  const own = recordRead(record, survey);
  const judged = deferring(listed.map((tool) => judgeTool(tool, { reportDir, baselineDir, changed: { ...changed, raises }, release, kept, missing: onMissing, gates, record: own.classes })), reportDir);
  const lowered = loweredRows(judged, { changed, reportDir, record: own.classes, release, survey }).map((row) => ({ ...row, ...uncounted() }));
  /** @type {(ReturnType<typeof judgeTool> & { unapproved?: Raise[], registry?: boolean, lowers?: Lowering[] })[]} */
  const tools = [...folders, ...judged, ...deleted, ...registry, ...own.rows, ...lowered];
  const of = (state) => tools.filter((t) => t.state === state).length;
  const { rows: classes, field } = runClasses({ reportDir, rows: tools, record: own.classes, release: Boolean(release), missing: onMissing, checks });
  return {
    verdict: [...tools, ...classes].some((t) => t.failed) ? 'FAILED' : wordOf(of('ok')),
    release: Boolean(release),
    base: baseRef(changed),
    tools,
    ...recorded.record,
    counts: {
      ...recorded.counts, ...own.counts,
      tools: tools.length, off: of('off'), ok: of('ok'), didNotRun: of('did not run'),
      ...(tools.some(missing) ? { missing: tools.filter(missing).length } : {}), ...(tools.some((t) => 'notInstalled' in t) ? { notInstalled: tools.filter((t) => 'notInstalled' in t).length } : {}),
      ...(of('not applicable') ? { notApplicable: of('not applicable') } : {}),
      ...Object.fromEntries([['runFailed', of('failed')], ['unavailable', of('unavailable')], ['deferred', of('deferred')]].filter(([, n]) => n)),
      invalid: of('invalid'),
      ...(tools.some((t) => t.unapproved) ? { unapproved: tools.filter((t) => t.unapproved).length } : {}),
      increases: tools.reduce((n, t) => n + t.increases.filter((r) => !r.gate).length, 0),
      ...Object.fromEntries([['gated', tools.reduce((n, t) => n + t.increases.filter((r) => r.gate).length, 0)], ['recordLowered', Number(gone.has(CLASS_RECORD))], ['lowered', lowered.length]].filter(([, n]) => n)),
      lowerable: tools.reduce((n, t) => n + t.lowerable.length, 0),
      ...(tools.some((t) => t.drifts.length) ? { drift: tools.reduce((n, t) => n + t.drifts.length, 0) } : {}),
    },
    changedKnown: Array.isArray(changed?.files), ...field,
    ...(noBaselines ? { noBaselines: typeof noBaselines === 'string' ? noBaselines : NO_BASELINES } : {}),
  };
}

/** An enforced tool whose result a release lacks; one not installed is not, since a second run installs nothing. */
const missing = (t) => t.state === 'did not run' && t.failed === true && !t.notInstalled;

/**
 * The enforced tools whose missing result alone failed a release run, from its summary.json; null otherwise.
 * @returns {{ tool: string, reason: string }[] | null}
 */
export function missingOnly(summary) {
  const tools = summary?.staticAnalysis?.tools;
  if (summary?.verdict !== 'FAILED' || summary.onlyStaticFailed !== true || !Array.isArray(tools)) return null;
  const failed = tools.filter((t) => t.failed === true);
  return failed.length && failed.every(missing) ? failed.map((t) => ({ tool: t.tool, reason: t.reason })) : null;
}

const signed = (n) => (n > 0 ? `+${n}` : String(n));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export const updateCommand = (tool, run = null) => `node ${systemPrefix()}ci/static/ratchet.mjs --update ${tool}${run ? ` --run ${run}` : ''}`;

export function placesOf(rule) {
  if (!rule.places.length) return null;
  const cut = (list) => (list.length > SHOWN_PLACES ? `${list.slice(0, SHOWN_PLACES).join(', ')} and ${list.length - SHOWN_PLACES} more` : list.join(', '));
  if (rule.newPlaces?.length) return { label: 'in the files this branch changed', text: cut(rule.newPlaces) };
  if (rule.newPlaces) return { label: 'none of its places is in a file this branch changed; its places', text: cut(rule.places) };
  return { label: 'its places (which of them are new is not known here: the changed files were not given)', text: cut(rule.places) };
}

/** #2220: a car's run names the enforced tools that did not run, which a release fails on. */
const notRunWhy = (v, c = v.counts, named = v.tools.filter((t) => !v.release && t.state === 'did not run' && t.mode === 'enforce').map((t) => t.tool).join(', ')) => [c.missing && v.release ? `${c.missing} enforced, which fails a release` : '', named && `enforced: ${named}`, c.notInstalled ? `${c.notInstalled} ${NOT_INSTALLED}` : ''].filter(Boolean).join('; ').replace(/.+/, ' ($&)');

/** The verdict's first line: its tools, then the classes whose policy holds nothing (#2603) and the required it did not measure (#2589). */
export const oneLine = (v) => [toolsLine(v), idleLine(v.classes), requiredLine(v.classes)].filter(Boolean).join('; ');

function toolsLine(v) {
  const c = v.counts;
  const parts = v.noBaselines ? [v.noBaselines] : [];
  if (!c.tools) return ['no tool', ...parts].join(': ');
  parts.push(...[[c.increases, 'rule', 'above the baseline'], [c.gated, 'figure', 'past its gate']].filter(([n]) => n).map(([n, what, where]) => `${plural(n, what)} ${where}`));
  if (c.drift) parts.push(`${plural(c.drift, 'rule')} above it by drift alone (reported)`);
  if (v.release && c.lowerable) parts.push(`${plural(c.lowerable, 'rule')} below the baseline at a release`);
  const raised = (c.unapproved ?? 0) - (c.recordLowered ?? 0);
  parts.push(...[[raised, `${plural(raised, 'baseline')} raised`], [c.recordLowered, `${CLASS_RECORD} lowered`]].filter(([n]) => n).map(([, what]) => `${what} with no approval`));
  parts.push(...[[c.registry, plural(c.registry, 'adapter')], [c.classRecord, CLASS_RECORD], [c.lowered, plural(c.lowered, 'lowered baseline')]].filter(([n]) => n).map(([, what]) => `${what} refused`));
  const unreadable = [c.unapproved, c.registry, c.classRecord, c.lowered].reduce((n, said) => n - (said ?? 0), c.invalid);
  if (unreadable > 0) parts.push(`${plural(unreadable, 'baseline')} unreadable`);
  if (c.didNotRun) parts.push(`${c.didNotRun} did not run${notRunWhy(v)}`);
  parts.push(...[[c.runFailed, 'failed its run'], [c.unavailable, 'unavailable'], [c.deferred, 'deferred to the merge of the parts']].filter(([n]) => n).map(([n, words]) => `${n} ${words}`));
  if (c.notApplicable) parts.push(`${c.notApplicable} not applicable`);
  if (c.ok) parts.push(`${c.ok} ran`);
  if (c.off) parts.push(c.off === c.tools ? 'every tool is off' : `${c.off} off`);
  return parts.join(', ');
}

export function logLines(v, { run = null } = {}) {
  const lines = [`== static analysis: ${v.verdict}: ${oneLine(v)}`, ...classLines(v.classes)];
  if (v.adapters) lines.push(`   the product's adapters: ${v.adapters.folder} at ${v.adapters.revision ?? 'the working tree'}, ${v.adapters.digest ?? 'no digest'}`);
  const pad = (s, n) => String(s).padEnd(n);
  for (const t of v.tools) {
    const head = `   ${pad(t.tool, 10)} ${pad(t.mode ?? '?', 8)}`;
    if (t.state === 'off') {
      lines.push(t.reason ? `${head} ${t.reason}` : head.trimEnd());
      continue;
    }
    if (t.state === 'invalid') {
      lines.push(t.unapproved ? `!! ${t.tool}: a raise with no approval fails the run: ${t.reason}` : t.registry ? `!! ${t.tool}: ${t.reason}` : `!! ${t.tool}: its baseline cannot be read, which fails the run: ${t.reason}`);
      continue;
    }
    if (t.state === 'not applicable') {
      lines.push(`${head} NOT APPLICABLE ${t.reason} (fails nothing)`);
      continue;
    }
    const seconds = t.seconds == null ? '' : `${t.seconds.toFixed(1)} s`;
    if (t.state !== 'ok') {
      const said = { failed: 'failed its run', unavailable: 'is unavailable', deferred: 'deferred' }[t.state] ?? 'did not run';
      lines.push(t.notInstalled && !t.failed ? `${head} ${t.reason} (a warning; ${MISSING_FAILS})` : t.failed ? `!! ${t.tool} ${said}${seconds ? ` (${seconds})` : ''}: ${t.reason}` : `${head} ${said.toUpperCase()} ${seconds ? `(${seconds}) ` : ''}${t.reason} (${t.state === 'failed' ? 'reported, not enforced' : 'fails nothing'})`);
      continue;
    }
    lines.push(...countLines(t, `${head} ${pad(seconds, 8)}`, { release: v.release, run }));
  }
  return lines;
}

/** A tool that ran, in the log: its count, what is above its baseline or past its gate, what drifted, and what can be lowered. @param {any} t @param {string} head @param {{ release: boolean, run: string | null }} o */
function countLines(t, head, { release, run }) {
  const against = t.held.baseline || t.held.count ? `, baseline ${t.held.baseline} (${signed(t.held.delta)})` : '';
  const lines = [`${head} ${plural(t.total, 'finding')}${against}${t.version ? `, version ${t.version}` : ''}${[t.reason, isProfile(t.metrics) && scoreSaid(t.metrics), t.notComparable].map((said) => (said ? `; ${said}` : '')).join('')}`];
  for (const r of t.increases) {
    lines.push(excessLine(t.tool, r) ?? `!! ${t.tool} · ${r.rule}: ${foundText(r)}, ${heldText(r)} (${signed(r.delta)})`);
    const where = placesOf(r);
    if (where) lines.push(`      ${where.label}: ${where.text}`);
  }
  lines.push(...unnamedLines(t, updateCommand(t.tool, run)));
  for (const r of t.drifts) {
    lines.push(`== ${t.tool} · ${r.rule}: ${foundText(r)}, ${heldText(r)} (${signed(r.delta)}), every one on what this branch did not change: reported, not failed; a release fails on it (#1781)`);
    if (r.notes?.length) lines.push(`      new advisories since the baseline are among: ${r.notes.join(', ')}`);
  }
  if (t.lowerable.length && release) lines.push(...slackLines(t, run).map((l) => l.text));
  const slack = release ? (t.slack ?? []) : t.lowerable;
  const route = slackRoute(t, release);
  if (slack.length) lines.push(`      the baseline can be lowered (${slack.map((r) => `${r.rule} ${r.baseline} → ${r.count}`).join(', ')})${route.said}${route.command ? `: ${updateCommand(t.tool, run)}` : ''}`);
  return lines;
}

/** What fails a release run for one tool: each enforced rule below its baseline, then the command that lowers it. */
export function slackLines(t, run = null) {
  return [
    ...t.lowerable.map((r) => ({ bad: true, text: `!! ${t.tool} · ${r.rule}: ${plural(r.count, 'finding')}, and the baseline still allows ${r.baseline}: a release into main leaves no slack` })),
    { bad: false, text: `      lower it: ${updateCommand(t.tool, run)} (train-release.mjs does it at the release)` },
  ];
}

/** The verdict without the places and the unchanged rules: what summary.json keeps. */
export function brief(v) {
  const pick = (r) => ({ rule: r.rule, count: r.count, baseline: r.baseline, ...(r.gate ? { gate: r.gate, direction: r.direction, unit: r.unit } : {}), ...(r.by ? { by: r.by } : {}) });
  /** The rules above their baseline whose class only recommends (#2603), for the car report. */
  const recommended = (t) => t.rules.filter((r) => r.recommend && r.change === 'increase').map((r) => ({ ...pick(r), classes: r.recommend }));
  return {
    verdict: v.verdict,
    release: Boolean(v.release),
    base: v.base,
    line: oneLine(v),
    counts: v.counts,
    ...(v.noBaselines ? { noBaselines: v.noBaselines } : {}),
    ...(v.adapters ? { adapters: v.adapters } : {}), ...(v.classes ? { classes: v.classes } : {}),
    tools: v.tools.map((t) => ({
      tool: t.tool,
      mode: t.mode,
      state: t.state,
      reason: t.reason,
      failed: t.failed, ...withLowers(t), ...(t.notInstalled ? { notInstalled: t.notInstalled } : {}), ...newOf(t),
      version: t.version,
      seconds: t.seconds,
      total: t.total,
      baseline: t.held?.baseline ?? null,
      delta: t.held?.delta ?? null,
      increases: t.increases.map(pick),
      lowerable: t.lowerable.map(pick),
      ...(t.drifts.length ? { drift: t.drifts.map((r) => ({ ...pick(r), notes: r.notes ?? [] })) } : {}), ...withFunctions(t), ...withCompleteness(t),
      ...(t.notComparable ? { notComparable: t.notComparable } : {}), ...(isProfile(t.metrics) ? { mutation: t.metrics } : {}), ...((list) => (list.length ? { recommended: list } : {}))(recommended(t)),
    })),
  };
}

/** The verdict with every rule's count and no place or description: what static-verdict.json keeps, for the store (static_findings). */
export const withoutPlaces = (v) => ({ ...v, tools: v.tools.map(({ functions: _places, ...t }) => ({ ...t, rules: t.rules.map(unplaced), increases: t.increases.map(unplaced), lowerable: t.lowerable.map(unplaced), ...(t.slack ? { slack: t.slack.map(unplaced) } : {}), drifts: t.drifts.map(unplaced), ...(t.gates ? { gates: t.gates.map(unplaced) } : {}) })) });
const unplaced = (r) => Object.fromEntries(Object.entries(r).filter(([key]) => !['places', 'newPlaces', 'descriptions', 'descriptionsCut'].includes(key)));

const notHeld = (/** @type {any} */ r, /** @type {boolean} */ enforcedOnly) => enforcedOnly && !r.held;

/**
 * A judged tool's rules as its baseline is rewritten: down to the run's counts, up only under `raise`. Under `enforcedOnly` a
 * rule the ratchet does not hold stays as it is, and under `keepSlack` one the release lowers (#2341), named in `kept`. @param {any} t @param {ReturnType<typeof parseBaseline>} baseline @param {{ raise: boolean, initialize: boolean, enforcedOnly: boolean, keepSlack: boolean }} how
 */
function rewritten(t, baseline, { raise, initialize, enforcedOnly, keepSlack }) {
  const kept = leftToRelease(t, keepSlack);
  const left = (/** @type {any} */ r) => kept.includes(r) || notHeld(r, enforcedOnly);
  const rules = dict(t.rules.filter((r) => left(r) && r.rule in baseline.rules).map((r) => [r.rule, baseline.rules[r.rule]]));
  /** @type {Record<'lowered' | 'raised' | 'refused', { rule: string, baseline: number, count: number }[]>} */
  const moves = { lowered: [], raised: [], refused: [] };
  const above = raise ? 'raised' : 'refused';
  const uncounted = (/** @type {any} */ r) => isExcess(r.rule) || (r.baseline === null && r.why !== t.unlike);
  for (const r of t.rules.filter((row) => !left(row))) {
    if (isExcess(r.rule)) setExcess(rules, r, { raise, initialize }, moves);
    if (uncounted(r)) continue;
    if (r.count !== r.baseline) moves[r.count < r.baseline ? 'lowered' : above].push(r);
    const allowed = raise ? r.count : Math.min(r.count, r.baseline);
    if (allowed > 0) rules[r.rule] = allowed;
  }
  return { rules, kept, ...moves };
}

/** Where and when a run's counts were taken: its name says; else this checkout's commit, today. @param {string | null | undefined} run */
function takenAt(run) {
  const at = parseRunName(run);
  if (at) return { commit: `${at.commit}${at.dirty ? '-dirty' : ''}`, date: at.time.slice(0, 10) };
  const git = gitIn(ROOT);
  let commit = null;
  try {
    commit = run ? null : `${git(['rev-parse', '--short', 'HEAD']).trim()}${git(['status', '--porcelain']).trim() ? '-dirty' : ''}`;
  } catch {
    // No checkout here: the reading names its date alone.
  }
  return { commit, date: new Date().toISOString().slice(0, 10) };
}

const [NOT_ENFORCED, NO_COUNT] = ['not enforced', ['did not run', 'failed', 'unavailable']];

/** Why a tool's baseline is not rewritten from this run, as its entry; null where it is. @param {any} t @param {{ named: boolean, enforcedOnly: boolean, raise: boolean }} how */
function passedOver(t, { named, enforcedOnly, raise }) {
  const entry = { tool: t.tool, state: t.state, wrote: false };
  if (t.state === 'invalid') return { ...entry, error: t.reason };
  if (enforcedOnly && t.mode !== 'enforce') return { ...entry, state: NOT_ENFORCED, skipped: `it is in ${t.mode}, not enforce` };
  // #2656: a raise takes another kind of sample, never part of one.
  const part = t.state === 'ok' && isProfile(t.metrics) && !t.metrics.complete ? PART_SAMPLE : null;
  const unlike = part ?? (raise ? null : t.unlike);
  if (t.state === 'ok' && !unlike) return null;
  const why = unlike ?? (t.state === 'off' ? (t.reason ?? 'it is off: set its mode to report, run it, then update') : t.state === 'not applicable' ? `it is not applicable here (${t.reason})` : `it ${t.state === 'did not run' ? 'did not run' : `has no count to judge, ${t.state}`} (${t.reason})`);
  return { ...entry, reason: t.reason, ...(named ? { error: why } : { skipped: why }) };
}

/**
 * Rewrites baselines from the results in `reportDir`, only down unless `raise`: a new finding is fixed, not written in, and
 * only a raise takes the run's reading (#2603). `write: false` only says what would be written; `enforcedOnly` passes over
 * every tool not in enforce; `keepSlack`, a car's, leaves what the release lowers; `say` is told, before a tool's file is written, that the run does not compare with its reading.
 * @param {JudgeOptions} [options]
 */
export function update({ reportDir, baselineDir = BASELINE_DIRS, tools = null, raise = false, write = true, enforcedOnly = false, gates = null, initialize = true, keepSlack = false, run, record = recordRead().classes, say = () => {} } = {}) {
  const [known, named] = [listTools(baselineDir), tools?.length ? tools : null];
  /** @type {{ tool: string, state?: string, reason?: string, wrote: boolean, error?: string, skipped?: string, file?: string, text?: string, notComparable?: string, sample?: string, kept?: { rule: string, baseline: number, count: number }[], lowered?: { rule: string, baseline: number, count: number }[], raised?: { rule: string, baseline: number, count: number }[], refused?: { rule: string, baseline: number, count: number }[] }[]} */
  const entries = [];
  for (const tool of named ?? known) {
    if (!known.includes(tool)) {
      entries.push({ tool, wrote: false, error: `no baseline file for it in ${dirsOf(baselineDir).map(shown).join(' or ')}` });
      continue;
    }
    const t = judgeTool(tool, { reportDir, baselineDir, gates, record });
    entries.push(passedOver(t, { named: Boolean(named), enforcedOnly, raise }) ?? rewrite(t, { reportDir, baselineDir, raise, write, enforcedOnly, initialize, keepSlack, run, say }));
  }
  return { entries, ok: entries.every((e) => !e.error && !e.refused?.length) };
}

/** One tool's baseline written from its run, as its entry. @param {any} t @param {Record<string, any>} how update()'s options */
function rewrite(t, { reportDir, baselineDir, raise, write, enforcedOnly, initialize, keepSlack, run, say }) {
  const { tool, notComparable: moved } = t;
  const baseline = readBaseline(baselineDir, tool);
  const { rules, ...moves } = rewritten(t, baseline, { raise, initialize, enforcedOnly, keepSlack });
  const reading = raise ? readingOf(takenAt(run), readResult(reportDir, tool).result) : baseline.reading;
  const text = formatBaseline({ ...baseline, rules, reading, ...listFrom(t, { run, refused: moves.refused, commitOf: parseRunName }) });
  const file = baselineFile(baselineDir, tool);
  const wrote = text !== fs.readFileSync(file, 'utf8');
  const [was, now] = [baseline.reading, reading].map((r) => r?.scope?.mode);
  const sample = isProfile(t.metrics) && now && now !== was ? `${was ?? 'any'} → ${now}` : null;
  if (moved) say(comparedLine({ tool, notComparable: moved }));
  if (wrote && write) fs.writeFileSync(file, text);
  return { tool, state: t.state, wrote, file: shown(file), text, ...(moved ? { notComparable: moved } : {}), ...(sample ? { sample } : {}), ...moves };
}

/** A tool whose run does not compare with its baseline's reading, as it is said before a rewrite (#2603). @param {{ tool: string, notComparable: string }} e */
const comparedLine = (e) => `== ${e.tool}: ${e.notComparable}`;

export function updateLines({ entries }) {
  const lines = [];
  const moves = (list) => list.map((r) => `${r.rule} ${r.baseline ?? 'not held'} → ${r.count}`).join(', ');
  for (const e of entries) {
    if (e.error) lines.push(`!! ${e.tool}: not updated: ${e.error}`);
    else if (e.skipped) lines.push(`   ${e.tool}: passed over: ${e.skipped}`);
    else {
      const did = [e.lowered.length && `lowered ${moves(e.lowered)}`, e.raised.length && `RAISED ${moves(e.raised)}`, e.kept.length && `left ${moves(e.kept)} to the train's release`, e.sample && `took another sample, ${e.sample}`].filter(Boolean).join('; ');
      lines.push(`   ${e.tool}: ${did || 'nothing to lower'}${e.wrote ? ` (${e.file ?? `${e.tool}.json`} rewritten)` : ''}`);
      if (e.refused.length) {
        lines.push(`!! ${e.tool}: NOT raised: ${moves(e.refused)}. A new finding is fixed, not written into the baseline. A tool's first baseline, or an increase the CEO approved, is written with --raise --approved <the link to the approving comment>.`);
      }
    }
  }
  return lines;
}

/** The reports folder with Google Cloud off, else null: the bucket. */
const localReports = () => (config().cloud ? null : config().reportsDir);

/** A copy, never the run's own folder: lowerBaselines removes what it is given. */
export function fetchRun(run, { exec = execFileSync, tmp = os.tmpdir(), reports = localReports() } = {}) {
  if (!/^[A-Za-z0-9_.:-]+$/.test(String(run))) throw new Error(`"${run}" is not a run's folder name`);
  const dir = fs.mkdtempSync(path.join(tmp, 'static-run-'));
  if (reports) fs.cpSync(path.join(reports, run, 'static'), path.join(dir, 'static'), { recursive: true });
  else exec('gcloud', ['storage', 'cp', '--recursive', `gs://${config().reportsBucket}/${run}/static`, dir], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 120_000, env: gcloudEnv() });
  return dir;
}

/** A cloud run's folder name, `<UTC time>_<branch tag>_<short commit>[-dirty]_<6 hex>`, in its parts; null otherwise. */
export function parseRunName(name) {
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z)_(.+)_([0-9a-f]{7,40})(-dirty)?_([0-9a-f]{6})$/.exec(String(name ?? ''));
  return m ? { time: m[1], branchTag: m[2], commit: m[3], dirty: Boolean(m[4]) } : null;
}

/** @param {(string | undefined)[]} names @param {string} commit */
const lastClean = (names, commit) =>
  names
    .filter((name) => {
      const run = parseRunName(name);
      return run && !run.dirty && commit.startsWith(run.commit);
    })
    .sort()
    .at(-1) ?? null;

/** @param {string} reports @returns {string[]} */
function runsWithSummary(reports) {
  try {
    return fs.readdirSync(reports).filter((name) => fs.existsSync(path.join(reports, name, 'summary.json')));
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw new Error(`the reports folder ${reports} could not be read (${error?.message ?? error})`);
  }
}

/** The last clean run of exactly `commit` (a full SHA) with a summary.json, or null; throws on an unreadable bucket or folder. */
export function findRun(commit, { exec = execFileSync, reports = localReports(), bucket = reports ? null : config().reportsBucket } = {}) {
  if (!/^[0-9a-f]{40}$/.test(String(commit))) throw new Error(`"${commit}" is not a full commit`);
  if (reports) return lastClean(runsWithSummary(reports), commit);
  let out;
  try {
    out = exec('gcloud', ['storage', 'ls', `gs://${bucket}/*_${commit.slice(0, 7)}*/summary.json`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000, env: gcloudEnv() });
  } catch (error) {
    const said = `${error?.stderr ?? ''} ${error?.message ?? ''}`;
    if (/matched no objects/i.test(said)) return null;
    throw new Error(`the reports bucket gs://${bucket} could not be read (${String(error?.stderr || error?.message || error).trim().split('\n').slice(-1)[0]})`);
  }
  return lastClean(String(out).split('\n').map((line) => line.trim().match(/^gs:\/\/[^/]+\/([^/]+)\/summary\.json$/)?.[1]), commit);
}

/**
 * The release's lowering: every enforced baseline down to its counts, never up; `write: false` writes nothing.
 * Returns { lowered, files, writes, didNotRun, passedOver, above, invalid, notComparable }; `above` is a count over its baseline, never raised.
 * @param {JudgeOptions} [options]
 */
export function releaseLowering({ reportDir, baselineDir = BASELINE_DIRS, write = true, run = null, record } = {}) {
  // Its writer may print its answer as JSON on stdout (update-release.mjs), so what goes before a write is said on stderr.
  const say = write ? (/** @type {string} */ line) => console.error(line) : undefined;
  const { entries } = update({ reportDir, baselineDir, raise: false, write, enforcedOnly: true, initialize: false, run, record, say });
  const moves = (e, list) => list.map((r) => ({ tool: e.tool, rule: r.rule, before: r.baseline, after: r.count }));
  return {
    lowered: entries.flatMap((e) => moves(e, e.lowered ?? [])),
    files: entries.filter((e) => e.wrote && e.file).map((e) => e.file),
    writes: entries.filter((e) => e.wrote && e.file).map((e) => [path.resolve(ROOT, e.file), e.text]),
    didNotRun: entries.filter((e) => NO_COUNT.includes(e.state)).map((e) => ({ tool: e.tool, reason: e.reason })),
    passedOver: entries.filter((e) => e.skipped && ![...NO_COUNT, NOT_ENFORCED].includes(e.state)).map((e) => ({ tool: e.tool, reason: e.skipped })),
    above: entries.flatMap((e) => moves(e, e.refused ?? [])),
    invalid: entries.filter((e) => e.error).map((e) => ({ tool: e.tool, reason: e.error })),
    notComparable: entries.flatMap((e) => (e.notComparable ? [{ tool: e.tool, notComparable: e.notComparable }] : [])),
  };
}

/** Whether the system is a folder of the product recorded as a copy, whose system-baseline/ only the system's own release lowers: rt#93 */
export const isCopy = ({ root = ROOT, systemDir = SYSTEM_DIR } = {}) => copyPrefix({ root, prefix: systemDir === '.' ? '' : `${systemDir}/` }) !== null;

/** The folders of `baselineDir` inside the copy's system folder, system-baseline/ and the unset fallback baseline/ alike: rt#98 */
export function keptDirs(baselineDir = BASELINE_DIRS, { copy = isCopy(), systemBaselineDir = SYSTEM_BASELINE_DIR } = {}) {
  if (!copy) return [];
  const system = path.resolve(systemBaselineDir, '../../..');
  return dirsOf(baselineDir).filter((dir) => {
    const rel = path.relative(system, path.resolve(dir));
    return !rel.startsWith('..') && !path.isAbsolute(rel);
  });
}

/**
 * The release's lowering from the cloud run of exactly `commit`; throws, having written nothing, when there is none.
 * @param {{ commit?: string, write?: boolean, baselineDir?: readonly string[], systemBaselineDir?: string, copy?: boolean, findRunImpl?: (commit: string) => string | null, fetchRunImpl?: (run: string) => string }} [options]
 */
export function lowerBaselines({ commit, write = true, baselineDir = BASELINE_DIRS, systemBaselineDir = SYSTEM_BASELINE_DIR, copy = isCopy(), findRunImpl = findRun, fetchRunImpl = fetchRun } = {}) {
  const run = findRunImpl(commit);
  if (!run) {
    throw new Error(`no cloud run of ${String(commit).slice(0, 8)} in the reports bucket, and the release lowers the static baselines from exactly that commit's counts, never an older run's (#1381): run ${systemPrefix()}ci/cloud-test.sh from this worktree, clean, at this commit, then release`);
  }
  const kept = keptDirs(baselineDir, { copy, systemBaselineDir });
  const lowered = dirsOf(baselineDir).filter((dir) => dir && !kept.includes(dir));
  // #564: a run of a product with no baselines writes no static/, so there is nothing to fetch.
  if (!lowered.length) return { run, lowered: [], files: [], writes: [], didNotRun: [], above: [], invalid: [], notComparable: [], kept: kept.map(shown), noBaselines: PRODUCT_NOTE ?? NO_BASELINES };
  const reportDir = fetchRunImpl(run);
  try {
    return { run, ...releaseLowering({ reportDir, baselineDir: lowered, write, run }), kept: kept.map(shown) };
  } finally {
    fs.rmSync(reportDir, { recursive: true, force: true });
  }
}

/** An enforced tool whose count the release could not take, though nothing broke (#2656). @param {{ tool: string, reason: string }} t */
const passedSaid = (t) => `${t.tool} was passed over, its baseline left as it is: ${t.reason}`;

export function releaseLines(r) {
  const list = (moves) => moves.map((m) => `${m.tool} · ${m.rule}: ${m.before} → ${m.after}`).join(', ');
  const lines = [...(r.notComparable ?? []).map(comparedLine), `== static baselines, from the cloud run ${r.run}: ${r.lowered.length ? `lowered ${list(r.lowered)}` : `nothing to lower${r.noBaselines ? `: ${r.noBaselines}` : ''}`}`];
  for (const dir of r.kept ?? []) lines.push(`== ${dir}/ is left as it is: the system here is a recorded copy, and only the system's own release lowers its baselines`);
  for (const t of r.didNotRun) lines.push(`!! ${t.tool} did not run in ${r.run} (${t.reason}): its baseline is left as it is`);
  for (const t of r.passedOver ?? []) lines.push(`== ${passedSaid(t)}`);
  for (const t of r.invalid) lines.push(`!! ${t.tool}: its baseline cannot be read, left as it is, and the release PR's cloud run will fail on it: ${t.reason}`);
  if (r.above.length) lines.push(`!! above the baseline in ${r.run}, NOT raised (a release never raises; the release PR's cloud run will fail on it): ${list(r.above)}`);
  return lines;
}

export function releaseSection(r) {
  const head = `**Static baselines**, lowered from the cloud run \`${r.run}\`, the released commit's: a release into main leaves no slack.`;
  const lines = [head, '', ...(r.lowered.length ? r.lowered.map((m) => `- ${m.tool} · ${m.rule}: ${m.before} → ${m.after}`) : [r.noBaselines ? `Nothing to lower: ${r.noBaselines}.` : 'Nothing to lower.'])];
  const left = [...(r.notComparable ?? []).map((t) => `${t.tool}: ${t.notComparable}`), ...r.didNotRun.map((t) => `${t.tool} did not run in that run: its baseline is left as it is`), ...r.invalid.map((t) => `${t.tool}'s baseline cannot be read: left as it is`), ...r.above.map((m) => `${m.tool} · ${m.rule}: ${m.after} found, above its ${m.before}, not raised`)];
  const notes = [...(r.passedOver ?? []).map((t) => `- ${passedSaid(t)}`), ...left.map((l) => `- !! ${l}`)];
  if (notes.length) lines.push('', ...notes);
  return lines.join('\n');
}

export const readRelease = (root) => readContextFile(path.join(root, CONTEXT_FILE)).release;

/** Marks a context file as a release run's (cloud-test.sh --release); a file that is missing or unreadable becomes one that says only that. */
export function markRelease(file) {
  let context = {};
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (isObject(data)) context = data;
  } catch {
    // None, or not JSON: the mark stands alone, and the changed files are not known.
  }
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ version: 1, ...context, release: true }, null, 2)}\n`);
}

/** The files that differ from the merge base, uncommitted and untracked included: what a cloud run uploads. */
export function changedFiles({ mergeBase, git }) {
  const list = (out) => out.split('\0').filter(Boolean);
  const tracked = list(git(['diff', '--name-only', '-z', '--diff-filter=ACMRT', mergeBase, '--']));
  const untracked = list(git(['ls-files', '-z', '--others', '--exclude-standard']));
  return [...new Set([...tracked, ...untracked])].sort();
}

/** Every raise of the branch, over the run's baseline folders (raises.mjs). @param {Omit<Parameters<typeof raisesIn>[0], 'baselineDirs'> & { baselineDirs?: string | readonly string[] }} options */
export const raisesOf = ({ root = ROOT, baselineDirs = BASELINE_DIRS, ...options }) => raisesIn({ root, baselineDirs, ...options });

/**
 * `{ lockfile }`, the lockfile's packages the branch added or changed, or nothing when that cannot be worked out.
 * @param {{ mergeBase: string, git: (args: string[]) => string, files: string[], root: string }} options
 */
function lockfileOf({ mergeBase, git, files, root }) {
  /** @type {{ file: string, format?: string }} */
  let lock = { file: LOCKFILE };
  try {
    const scanned = scannedLockfile(root);
    if ('notApplicable' in scanned) return { lockfile: [] };
    lock = scanned;
  } catch {
    // Two installing lockfiles, or a declaration that cannot be read: osv reads none of them.
  }
  if (!files.includes(lock.file)) return { lockfile: [] };
  try {
    return { lockfile: lockfileChanges(git(['show', `${mergeBase}:${lock.file}`]), fs.readFileSync(path.join(root, lock.file), 'utf8'), lock.file, lock.format) };
  } catch {
    return {};
  }
}

/**
 * The context cloud-test.sh uploads: the flag guard's merge base, the changed files, what they raise and what they lower; `served`: servedHere's.
 * @param {{ flagContext: any, git: (args: string[]) => string, root?: string, baselineDirs?: string | readonly string[], repoUrl?: string, copy?: string | null, served?: Record<string, readonly import('./policy.mjs').Served[]> }} options
 * @returns {{ version: number, error?: string, base?: { ref: string | null, mergeBase: string }, files?: string[], removed?: string[], added?: string[], lockfile?: string[], raises?: Raise[], lowers?: Lowering[] }}
 */
export function buildContext({ flagContext, git, root = ROOT, baselineDirs = BASELINE_DIRS, repoUrl, copy = copyPrefix(), served = {} }) {
  const base = flagContext?.base;
  if (!base?.mergeBase) return { version: 1, error: `no merge base to compare with${base?.error ? ` (${base.error})` : ''}` };
  try {
    const files = changedFiles({ mergeBase: base.mergeBase, git });
    return { version: 1, base: { ref: base.ref ?? null, mergeBase: base.mergeBase }, files, ...addedAndRemoved({ mergeBase: base.mergeBase, git }), ...lockfileOf({ mergeBase: base.mergeBase, git, files, root }), raises: raisesOf({ mergeBase: base.mergeBase, git, files, root, baselineDirs, repoUrl, copy, served }), lowers: loweringsOf({ base, git, files, root, baselineDirs, copy }) };
  } catch (error) {
    return { version: 1, error: String(error?.stderr || error?.message || error).trim().split('\n')[0].slice(0, 200) };
  }
}

export const readContext = (root) => readContextFile(path.join(root, CONTEXT_FILE)).changed;

export const CONTEXT_ENV = 'STATIC_CONTEXT';

/**
 * The judged run's context, read only from the file `env.STATIC_CONTEXT` names, never found at ROOT, where the CI
 * lane's fixtures also run: a caller that names nothing gets no changed files and no release.
 */
export function runContext(env = process.env) {
  const file = env?.[CONTEXT_ENV];
  return file ? readContextFile(path.resolve(file)) : { changed: null, release: false };
}

/** The context's raises in a few words, for the --changed line. @param {Raise[] | undefined} raises */
const raisedLine = (raises = []) => (raises.length ? `; ${plural(raises.length, 'raised baseline rule')}, ${raises.filter((r) => !r.approved).length} with no approval` : '');

const gitIn = (cwd) => (args) => execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });

/** buildContext with the classes each tool serves, which the raise check reads beside a record (#2603). @param {{ flagContext: any, git: (args: string[]) => string }} o */
async function contextHere({ flagContext, git }) {
  const mergeBase = flagContext?.base?.mergeBase;
  return buildContext({ flagContext, git, served: mergeBase ? await servedHere({ mergeBase, git }) : {} });
}

/** In a checkout with no uploaded context (a local run): worked out here, with git. Null when it cannot be, and in the cloud, where the tree has no .git. */
async function localContext(root) {
  if (!fs.existsSync(path.join(root, '.git'))) return null;
  try {
    const { collect } = await import('../flag-context.mjs');
    const context = await contextHere({ flagContext: collect({ cwd: root, withApprovals: false }), git: gitIn(root) });
    return Array.isArray(context.files) ? context : null;
  } catch {
    return null;
  }
}

/** Whether `--update` runs in a car's checkout, over its own baselines. @param {string | undefined} baseline the folder given by hand @returns {Promise<boolean>} */
const inCar = async (baseline) => !baseline && ontoTrain((await localContext(ROOT))?.base);

function parseArgs(argv) {
  const flags = { tools: [] };
  const valued = ['--report', '--run', '--baseline', '--flag-context', '--out', '--mark-release', '--approved', '--notify-drift'];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (valued.includes(arg)) {
      if (argv[i + 1] === undefined) throw new Error(`${arg} needs a value`);
      flags[arg.slice(2)] = argv[(i += 1)];
    } else if (['--update', '--raise', '--changed'].includes(arg)) flags[arg.slice(2)] = true;
    else if (arg.startsWith('--')) throw new Error(`unknown option ${arg}`);
    else flags.tools.push(arg);
  }
  return flags;
}

async function main(argv) {
  let flags;
  try {
    flags = parseArgs(argv);
  } catch (error) {
    console.error(`${error.message}\nnode ${systemPrefix()}ci/static/ratchet.mjs [--report <dir>] | --update [<tool> ...] [--report <dir> | --run <cloud run>] [--raise --approved <link>] | --changed --flag-context <file> --out <file> | --mark-release <file> | --notify-drift <record file>`);
    return 2;
  }
  const baselineDir = flags.baseline ? path.resolve(flags.baseline) : BASELINE_DIRS;

  if (flags['notify-drift']) return notifyDrift(path.resolve(flags['notify-drift']));

  if (flags['mark-release']) {
    markRelease(flags['mark-release']);
    console.log('== static context: a release into main: an enforced rule below its baseline fails this run (#1381)');
    return 0;
  }

  if (flags.changed) {
    if (!flags.out || !flags['flag-context']) {
      console.error('--changed needs --flag-context <file> and --out <file>');
      return 2;
    }
    let flagContext = null;
    try {
      flagContext = JSON.parse(fs.readFileSync(flags['flag-context'], 'utf8'));
    } catch {
      // No flag context: the context below says there is no merge base.
    }
    const context = await contextHere({ flagContext, git: gitIn(ROOT) });
    fs.mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true });
    fs.writeFileSync(flags.out, `${JSON.stringify(context, null, 2)}\n`);
    console.log(context.error ? `== static context: the changed files are not known (${context.error}): a failed rule will list every place` : `== static context: ${plural(context.files.length, 'file')} changed against ${context.base.ref ?? context.base.mergeBase.slice(0, 8)}${raisedLine(context.raises)}`);
    return 0;
  }

  if (flags.update) {
    if (flags.raise && !isApproval(flags.approved)) {
      console.error(`!! not updated: --raise needs --approved <link>, the link to the CEO's comment approving the raise on an issue, PR or Discussion of ${config().repoUrl}${flags.approved ? ` (${flags.approved} is not one)` : ''} (#1704)`);
      return 1;
    }
    if (flags.approved && !flags.raise) {
      console.error('--approved goes with --raise: lowering a baseline needs no approval');
      return 2;
    }
    let reportDir;
    try {
      reportDir = flags.run ? fetchRun(flags.run) : path.resolve(flags.report ?? path.join(ROOT, 'report'));
    } catch (error) {
      console.error(`!! the run's results could not be copied: ${String(error?.stderr || error?.message || error).trim().split('\n').slice(-1)[0]}`);
      return 1;
    }
    const done = update({ reportDir, baselineDir, tools: flags.tools, raise: Boolean(flags.raise), gates: productFact('gates'), keepSlack: await inCar(flags.baseline), run: flags.run, say: console.log });
    for (const line of updateLines(done)) console.log(line);
    if (done.entries.some((e) => e.raised?.length || e.sample)) console.log(`== commit the raise with this trailer in the commit message; the ratchet holds a raise without it (#1704):\n${RAISE_TRAILER}: ${flags.approved}`);
    return done.ok ? 0 : 1;
  }

  const reportDir = path.resolve(flags.report ?? path.join(ROOT, 'report'));
  const context = runContext(process.env);
  const v = verdict({ reportDir, baselineDir, changed: context.changed ?? (await localContext(ROOT)), release: context.release, gates: productFact('gates'), ...(process.env.RUN_SURVEY === '1' ? { missing: 'warn', survey: true } : {}) });
  for (const line of logLines(v, { run: process.env.RUN_DIR || null })) console.log(line);
  return v.verdict === 'FAILED' ? 1 : 0;
}

// Never a top-level await: servedHere loads run.mjs, which imports this file back, and a cycle into a pending one never settles.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
