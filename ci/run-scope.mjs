#!/usr/bin/env node
// @ts-check
//   node rational-trains/ci/run-scope.mjs --selection <file> --app <dir> --out <file>
//                                          [--command <script | cmd:command>] [--report <kind>] [--coverage 0|1]
//                                          [--lanes <dir>] [--system-lanes run|skip] [--rt <system folder>]
// Keeps the selection for the report, and prints the paths for ONE `vitest related`, NUL-terminated; any doubt is full.
// With --lanes, an affected run's system lanes each get <dir>/<lane>, its test files NUL-terminated; a full lane gets none.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { CMD } from '../lib/product.mjs';
import { NONE } from '../lib/settings.mjs';

const USAGE = 'node rational-trains/ci/run-scope.mjs --selection <file> --app <dir> --out <file> [--command <script>] [--report <kind>] [--coverage 0|1] [--lanes <dir>] [--system-lanes run|skip] [--rt <system folder>]';
/** The one script `vitest related … --run` stands in for: the same suite, narrowed. */
const PLAIN_VITEST = /^\s*vitest(?:\s+run)?\s*$/;

/** Why a script's suite takes no selection, null when it may. @param {string} command @param {string} report */
function unselectable(command, report) {
  if (command === NONE || report === NONE) return `${command === NONE ? 'RT_TEST_COMMAND' : 'RT_TEST_REPORT'}=none: the suite cannot take a selection`;
  return report.startsWith('junit-xml:') ? `RT_TEST_REPORT=${report}: a script's suite read from JUnit reports takes no selection; a cmd: command does` : null;
}

/** The reach map's counts a car's lanes carry (#1512); undefined for none or any that cannot be read. @param {any} r */
const reachOf = (r) => (r && typeof r.commit === 'string' && Number.isInteger(r.skipped) && Number.isInteger(r.kept) ? { reach: { commit: r.commit, skipped: r.skipped, kept: r.kept } } : undefined);

/** @param {unknown} v */
const pathList = (v) => (Array.isArray(v) && v.every((p) => typeof p === 'string' && p !== '') ? /** @type {string[]} */ (v) : null);

/**
 * The system lanes' part of a selection as this run takes it; undefined for a selection that says nothing of them, or a run that
 * skips them (RT_SYSTEM_LANES=skip). A coverage build runs them whole, and so does a tree whose lane folders, under `prefix`, lack
 * a file the selection names: a test's scratch copy of the system, run in the outer run's workspace, carries its selection.
 * @param {string | null} text @param {{ coverage?: boolean, skip?: boolean, prefix?: string, exists?: (file: string) => boolean }} run
 */
function lanesScope(text, { coverage = false, skip = false, prefix = '', exists = () => true }) {
  let l;
  try {
    l = text == null ? null : JSON.parse(text)?.lanes;
  } catch {}
  if (!l || skip) return undefined;
  if (coverage) return { scope: 'full', reason: 'a coverage build runs every test' };
  if (l.scope === 'full' && typeof l.reason === 'string') return l;
  const [reviewer, ci] = [pathList(l.reviewer), pathList(l.ci)];
  if (l.scope !== 'affected' || !reviewer || !ci || !Number.isInteger(l.total)) return { scope: 'full', reason: "the selection's system lanes cannot be read" };
  const named = [...reviewer.map((f) => [f, 'cloud-reviewer']), ...ci.map((f) => [f, 'ci'])];
  const missing = named.find(([f, dir]) => !f.startsWith(`${prefix}${dir}/test/`) || !exists(f))?.[0];
  if (missing) return { scope: 'full', reason: `${missing}, which the selection names, is no lane test of this tree` };
  return { scope: 'affected', reason: String(l.reason ?? ''), total: l.total, reviewer, ci, ...reachOf(l.reach) };
}

/**
 * What a run tests: `text` the selection file's (null: none reached it), `command` and `report` as run-tests.sh reads them; the
 * system lanes' part beside the suite's, whatever the suite takes (#1229).
 * @param {{ text: string | null, root: string, command?: string, report?: string, script?: string | null, coverage?: boolean, skip?: boolean, prefix?: string, exists?: (file: string) => boolean }} run
 * @returns {{ selection: Record<string, any>, related: string[] }}
 */
export function runScope(run) {
  const { selection, related } = suiteScope(run);
  const { lanes: _raw, ...suite } = selection;
  const lanes = lanesScope(run.text, run);
  return { selection: lanes ? { ...suite, lanes } : suite, related };
}

/** @param {Parameters<typeof runScope>[0]} run @returns {{ selection: Record<string, any>, related: string[] }} */
function suiteScope({ text, root, command = '', report = '', script = null, coverage = false }) {
  const full = (/** @type {string} */ reason) => ({ selection: { version: 1, scope: 'full', reason, base: null, changed: [], always: [] }, related: [] });
  const forced = coverage ? 'a coverage build runs every test' : null;
  if (text == null) return full(forced ?? 'no selection reached this run');
  let s;
  try {
    s = JSON.parse(text);
  } catch (error) {
    return full(forced ?? `the selection cannot be read: ${/** @type {Error} */ (error).message}`);
  }
  if (s?.scope === 'full' && typeof s.reason === 'string') return { selection: s, related: [] };
  if (forced) return full(forced);
  if (s?.scope !== 'affected') return full(`the selection's scope is ${JSON.stringify(s?.scope ?? null)}`);
  const changed = pathList(s.changed);
  const always = pathList(s.always);
  if (!changed?.length || !always) return full('the selection names no changed file');
  // #458: a cmd: suite is handed the selection whatever its report.
  const own = command.startsWith(CMD);
  const cannot = own ? null : unselectable(command, report);
  if (cannot) return full(cannot);
  if (command && !own && !PLAIN_VITEST.test(script ?? '')) return full(`the \`${command}\` script runs \`${script ?? 'nothing'}\`, not \`vitest run\`: it cannot take a selection`);
  return { selection: s, related: [...new Set([...changed, ...always])].map((p) => path.resolve(root, p)) };
}

/** A lane's selected files: a list's length (the selection file's), a count (a summary's), else null. @param {unknown} v */
export const laneCount = (v) => (Array.isArray(v) ? v.length : Number.isInteger(v) ? /** @type {number} */ (v) : null);

/** @typedef {{ scope: string, reason: string, total?: number | null, reviewer?: number | null, ci?: number | null, reach?: { commit: string, skipped: number, kept: number } }} LanesBrief */

/** @param {any} l @returns {LanesBrief | null} */
const lanesBrief = (l) => {
  if (!l || !['affected', 'full'].includes(l.scope)) return null;
  const reason = String(l.reason ?? '');
  return l.scope === 'full' ? { scope: 'full', reason } : { scope: 'affected', reason, total: laneCount(l.total), reviewer: laneCount(l.reviewer), ci: laneCount(l.ci), ...reachOf(l.reach) };
};

/**
 * A selection as summary.json and the wrapper's record keep it, the system lanes' counts in place of their files; null for none.
 * @param {any} s
 * @returns {{ scope: 'affected' | 'full', reason: string, testFiles: number | null, lanes?: LanesBrief } | null}
 */
export function brief(s) {
  if (!s || !['affected', 'full'].includes(s.scope)) return null;
  const lanes = lanesBrief(s.lanes);
  return { scope: s.scope, reason: String(s.reason ?? ''), testFiles: Number.isInteger(s.testFiles) ? s.testFiles : null, ...(lanes ? { lanes } : {}) };
}

/** `; system lanes affected, N of M files: reviewer R, ci C (reason)` or `; system lanes full (reason)`; empty where the suite's reason is theirs. @param {{ reason: string, lanes?: LanesBrief | null }} s */
function lanesText({ reason, lanes: l }) {
  if (!l || (l.scope === 'full' && l.reason === reason)) return '';
  if (l.scope !== 'affected') return `; system lanes full (${l.reason})`;
  const [r, c] = [laneCount(l.reviewer), laneCount(l.ci)];
  const skipped = l.reach ? `, ${l.reach.skipped} unbounded skipped by reach` : '';
  return `; system lanes affected, ${r == null || c == null ? '?' : r + c} of ${l.total ?? '?'} files: reviewer ${r ?? '?'}, ci ${c ?? '?'}${skipped} (${l.reason})`;
}

/**
 * A run's scope: `affected, N of M files (reason)` or `full (reason)`, then its system lanes' where the selection names them;
 * null for a run with no selection.
 * @param {{ selection?: { scope: string, reason: string, testFiles?: number | null, lanes?: LanesBrief } | null, vitest?: { wroteReport?: boolean }, files?: { total?: number }, suite?: { command?: string | null } } | null | undefined} run
 */
export function scopeText(run) {
  const s = run?.selection;
  if (!s) return null;
  if (s.scope !== 'affected') return `full (${s.reason})${lanesText(s)}`;
  if (run?.suite?.command?.startsWith(CMD)) return `affected, handed to the command (${s.reason})${lanesText(s)}`;
  const ran = run?.vitest?.wroteReport === false ? null : run?.files?.total;
  return `affected, ${ran ?? '?'} of ${s.testFiles ?? '?'} files (${s.reason})${lanesText(s)}`;
}

/**
 * Where a run ran (#2168): its runner and where, and a fallback with its reason; null for a run that names none.
 * @param {{ runner?: string | null, runnerLocation?: string | null, fellBackFrom?: string | null, fallbackReason?: string | null } | null | undefined} run
 */
export function runnerText(run) {
  if (!run?.runner) return null;
  const fell = run.fellBackFrom ? `, fallen back from ${run.fellBackFrom}${run.fallbackReason ? ` (${run.fallbackReason})` : ''}` : '';
  return `runner ${run.runner}${run.runnerLocation ? ` on ${run.runnerLocation}` : ''}${fell}`;
}

/** @param {string} file */
const readText = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};

/** @param {string[]} argv @param {{ cwd?: string, print?: (s: string) => void }} [io] */
function main(argv, { cwd = process.cwd(), print = (s) => process.stdout.write(s) } = {}) {
  /** @type {Record<string, string | undefined>} */
  let values;
  try {
    const text = { type: /** @type {const} */ ('string') };
    ({ values } = parseArgs({ args: argv, options: { selection: text, app: text, out: text, command: text, report: text, coverage: text, lanes: text, 'system-lanes': text, rt: text } }));
    if (!values.selection || !values.app || !values.out) throw new Error('--selection, --app and --out are needed');
  } catch (error) {
    process.stderr.write(`${/** @type {Error} */ (error).message}\nusage: ${USAGE}\n`);
    return 2;
  }
  let script = null;
  try {
    if (values.command) script = JSON.parse(readText(path.resolve(cwd, values.app, 'package.json')) ?? '{}').scripts?.[values.command] ?? null;
  } catch {}
  const { selection, related } = runScope({ text: readText(path.resolve(cwd, values.selection)), root: cwd, command: values.command, report: values.report, script, coverage: values.coverage === '1', skip: values['system-lanes'] === 'skip', prefix: !values.rt || values.rt === '.' ? '' : `${values.rt}/`, exists: (f) => fs.existsSync(path.resolve(cwd, f)) });
  fs.writeFileSync(path.resolve(cwd, values.out), `${JSON.stringify(selection, null, 2)}\n`);
  if (values.lanes && selection.lanes?.scope === 'affected') {
    for (const lane of ['reviewer', 'ci']) fs.writeFileSync(path.resolve(cwd, values.lanes, lane), selection.lanes[lane].map((/** @type {string} */ p) => `${p}\0`).join(''));
  }
  print(related.map((p) => `${p}\0`).join(''));
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
