// The one-page report of a cloud run: reads what run-tests.sh left in <report dir>, writes report.html and summary.json.
//   node rational-trains/ci/report.mjs <report dir> | --print < summary.json | --label-of <branch>
//   node rational-trains/ci/report.mjs --type-checked <src dir> | --format <dir>
import fs from 'node:fs';
import path from 'node:path';

import { appChecks, declaredStage, plain, readText, status } from './app-checks.mjs';
import { cpuText, readCpu } from './cpu-sample.mjs';
import { coverageByDir, coverageOf, readCoverage } from './coverage.mjs';
import { coverageSection, escape } from './report-html.mjs';
import { measuredSources } from './static/crapper.mjs';
import { classesLine, stateSaid } from './static/classes.mjs';
import { entrySaid, foundText, heldText } from './static/policy.mjs';
import { brief, MISSING_FAILS, NOT_INSTALLED, NOT_MEASURED, oneLine, placesOf, ROOT, runContext, slackLines, SURVEY_BASELINES, updateCommand, verdict as staticVerdict, withoutPlaces } from './static/ratchet.mjs';
import { productAdapters } from './static/registry.mjs';
import { brief as typingBrief, judge as judgeTyping, readAllowlist, readContext as readTypingContext, remedy, sourceFiles, shareOf, typeCheckedShare, typeCheckedText, typingLines, ALLOWLIST_FILE } from './typing.mjs';
import { config } from '../lib/config.mjs';
import { GATE_NAMES, gateOn, isDeployment, namesOf, retiredGateNote, shownName, SYSTEM_NAME } from '../lib/settings.mjs';
import { appRelative, CMD, NONE, productFact } from '../lib/product.mjs';
import { CLASS_STATE } from '../lib/seams/classes.mjs';
import { slackRoute } from './static/lowered.mjs';
import { isProfile, OUTCOMES, SAMPLES, scoreOf } from '../lib/seams/mutation.mjs';
import { lanesOf } from '../lib/seams/lanes.mjs';
import { NOT_RUN } from '../lib/test-executor/port.mjs';
import { readJson } from '../lib/files.mjs';
import { isMain } from '../lib/main.mjs';
import { endGate, readUnfinished, stoppedLines, stoppedSection } from './unfinished.mjs';
import { integrityLines } from './copy-integrity.mjs';
import { profileOf, readJunit, RETRIED_NAMED } from './junit.mjs';
import { minSec } from '../lib/time.mjs';
import { brief as briefSelection, scopeText } from './run-scope.mjs';
import { runFileUrl } from '../quality/testRuns.mjs';

const MAX_MESSAGE = 3000;
const MAX_FAILURES = 50;
const MAX_FORMAT_FILES = 50;

const clip = (s, max) => (s.length > max ? s.slice(0, max) + '\n… (cut; the full text is in vitest.txt)' : s);

export { checkDirective, isTypeChecked, typeCheckedShare, typeCheckedText } from './typing.mjs';
export { changedSection } from './report-html.mjs';

// Vitest 4 swaps a timed-out test's message for "Error: STACK_TRACE_ERROR" in its JSON report (makeTimeoutError's
// arguments are reversed; vitest.txt keeps it). Said in words, so a slow test does not read as a failure with no reason.
const STACK_TRACE_ERROR = /^Error: STACK_TRACE_ERROR$/m;
export const TIMED_OUT = 'Error: timed out (Vitest names a test or hook timeout STACK_TRACE_ERROR in its JSON report and drops the message, "Test timed out in N ms": vitest.txt has it)';
/** A failure's text with Vitest's lost timeout message said in words. */
export const readableFailure = (text) => String(text ?? '').replace(new RegExp(STACK_TRACE_ERROR.source, 'gm'), TIMED_OUT);
const isLostTimeout = (text) => STACK_TRACE_ERROR.test(String(text ?? ''));

export const SYSTEM_SKIPPED = 'skipped: tested where the system lives';

/**
 * The system checks standing in for the skipped lanes, the smoke and the copy's integrity; a garbled status reads null.
 * @param {string} dir
 */
function systemChecksOf(dir) {
  const json = (name) => {
    try {
      return JSON.parse(readText(path.join(dir, name)));
    } catch {
      return null;
    }
  };
  const smoke = json('smoke.json');
  const copy = json('copy.json');
  return {
    systemSmoke: { status: status(readText(path.join(dir, 'smoke.status'))), checks: smoke?.checks ?? null, failed: Array.isArray(smoke?.failed) ? smoke.failed : [] },
    copyIntegrity: { state: null, ...(copy && typeof copy === 'object' && !Array.isArray(copy) ? copy : {}), status: status(readText(path.join(dir, 'copy.status'))) },
  };
}

/** @param {{ status: number | null, checks: number | null, failed: string[] }} smoke */
const smokeText = (smoke) => (smoke.status === 0 ? `ok, ${smoke.checks} checks` : smoke.status === null ? 'no status' : `FAILED: ${smoke.failed.join(', ') || `exit ${smoke.status}`}`);

/** @param {{ status: number | null, state: string | null }} copy */
const copyGreen = (copy) => copy.status === 0 && (copy.state === 'ok' || copy.state === 'absent');

/** @param {{ status: number | null, state: string | null, files?: number }} copy */
const copyText = (copy) => (copyGreen(copy) ? (copy.state === 'ok' ? `ok, ${copy.files} files` : 'absent') : copy.state === null ? 'no result' : 'FAILED');

/** The type check in words: "not checked" when the lane left no status, never "0 errors". */
export function typesText(typecheck) {
  if (typecheck?.present === false) return 'absent';
  if (typecheck?.declared) return declaredText(typecheck);
  if (!typecheck || typecheck.status == null) return 'not checked';
  const errors = Number(typecheck.errors) || 0;
  if (typecheck.status !== 0 && errors === 0) return 'failed with no error line (see typecheck.txt)';
  return `${errors} error${errors === 1 ? '' : 's'}`;
}

/** The format lane, the product's `format:check` as run-tests.sh left it: the files Prettier named; `absent` fails nothing. */
export function formatLane(text, statusText) {
  const present = String(statusText ?? '').trim() !== 'absent';
  const out = plain(text);
  const files = [...out.matchAll(/^\[warn\] (.+)$/gm)].map((m) => m[1].trim()).filter((f) => !/^Code style issues /.test(f));
  const unparsed = [...new Set([...out.matchAll(/^\[error\] ([^\s>][^:]*): /gm)].map((m) => m[1].trim()))];
  return { present, status: present ? status(statusText) : null, files, unparsed };
}

/** A declared check in words (#460): its exit, and its errors only where its pattern counts them. */
function declaredText(c) {
  if (c.present === false) return 'absent';
  if (c.status == null) return 'not checked';
  const errors = c.errors == null ? 'errors not counted' : `${c.errors} error${c.errors === 1 ? '' : 's'}`;
  return `${c.status === 0 ? 'passed' : `failed (exit ${c.status})`}, ${errors}`;
}

export function formatText(f) {
  if (!f) return 'not checked';
  if (!f.present) return 'not on this branch';
  if (f.status === 0) return 'clean';
  if (f.files == null) return f.status === null ? 'no status (see format.txt)' : 'failed, its files unknown (see format.txt)';
  const n = f.files?.length ?? 0;
  const u = f.unparsed?.length ?? 0;
  if (!n && !u) return f.status === null ? 'no status (see format.txt)' : 'failed with no file named (see format.txt)';
  return [n && `${n} file${n === 1 ? '' : 's'} not formatted`, u && `${u} file${u === 1 ? '' : 's'} Prettier cannot parse`].filter(Boolean).join(', ');
}

/**
 * The product's main suite (RT_TEST_COMMAND, RT_TEST_REPORT); null when both are unset: Vitest's JSON report, as ever.
 * `ran` comes from the two values alone, never from the files a run left: a suite meant to run with no status fails.
 * @param {Record<string, string | undefined>} env
 */
export function suiteOf(env) {
  const command = env.SUITE_COMMAND?.trim() || null;
  const report = env.SUITE_REPORT?.trim() || null;
  if (!command && !report) return null;
  const ran = command ? command !== NONE : report !== NONE;
  return { command, report: report ?? (command?.startsWith(CMD) ? NONE : 'vitest-json'), ran };
}

/** Whether the suite's result is read from no report: RT_TEST_REPORT=none, or no suite at all (RT_TEST_COMMAND=none). */
const unread = (suite) => suite?.report === NONE || suite?.ran === false;

const stageGreen = (s) => s.present === false || s.status === 0;

/** The RT_GATES name of each verdict gate a product chooses (#73); the system's own checks hold under any value. */
const GATE_OF = Object.freeze({ tests: 'tests', 'suite-crash': 'tests', lint: 'lint', format: 'format', typecheck: 'typecheck', typing: 'typing' });
export const SYSTEM_CHECKS = Object.freeze(['reviewer', 'ci', 'system-smoke', 'copy-integrity']);
const STATIC_TOOLS = [...GATE_NAMES.tools, ...GATE_NAMES.system];

/**
 * Whether RT_GATES's value (null: unset) enforces a verdict gate: a product lane by lanes, static while it names a static
 * tool, the system's or one of the product's the registry knows (#461).
 * @param {string | null} gates @param {string} gate @param {readonly string[]} [productTools]
 */
export function enforced(gates, gate, productTools = []) {
  if (gate === 'static') return [...STATIC_TOOLS, ...productTools].some((tool) => gateOn(gates, tool));
  const name = gate.startsWith('product:') ? 'lanes' : GATE_OF[/** @type {keyof typeof GATE_OF} */ (gate)];
  return name === undefined || gateOn(gates, name);
}

/** An unapproved raise or an unreadable baseline fails static under any RT_GATES, as judgeTool fails it before the gates (#910), and so does a required class (#2589). @param {{ verdict: string, tools?: { state: string }[], classes?: { failed: boolean }[] }} v */
const heldByAny = (v) => (Array.isArray(v.tools) && v.tools.some((t) => t.state === 'invalid')) || v.classes?.some((c) => c.failed) === true;

/** What a run enforces and runs under RT_GATES's value, every gate and tool where it is unset (the blank smoke prints it). @param {string | null} [value] */
export const gatesInEffect = (value = productFact('gates'), productTools = productAdapters().names) => ({ value, gates: GATE_NAMES.gates.filter((n) => gateOn(value, n)), tools: [...STATIC_TOOLS, ...productTools.filter((n) => !STATIC_TOOLS.includes(n))].filter((n) => gateOn(value, n)), always: SYSTEM_CHECKS });

/**
 * The gates a run failed that RT_GATES's `gates` enforces, its verdict's own terms: the run passed when there are none.
 * @param {{ suite: object | null, vitestStatus: number | null, wroteReport: boolean, failedInReport?: boolean, lint: object, format: object, typecheck: object, typing: { failed?: boolean } | null, reviewer: object, ci: object, productLanes: { name: string, status: number | null, fail?: number | null, junit?: { state: string } }[] | null, staticAnalysis: { verdict: string, adapters?: { tools: string[] } }, systemSmoke?: { status: number | null } | null, copyIntegrity?: { status: number | null, state: string | null } | null, gates?: string | null }} run
 * @returns {string[]}
 */
export function failedGatesOf({ suite, vitestStatus, wroteReport, failedInReport = false, lint, format, typecheck, typing, reviewer, ci, productLanes, staticAnalysis, systemSmoke = null, copyIntegrity = null, gates = null }) {
  // Every status must be a 0 that was actually reported: a missing or garbled one is a failure, never a pass.
  const green = (l) => !l.present || l.status === 0;
  return [
    suiteGateOf(suite, vitestStatus, wroteReport, failedInReport),
    !stageGreen(lint) && 'lint',
    !green(format) && 'format',
    !stageGreen(typecheck) && 'typecheck',
    typing?.failed && 'typing',
    !green(reviewer) && 'reviewer',
    !green(ci) && 'ci',
    systemSmoke && systemSmoke.status !== 0 && 'system-smoke',
    copyIntegrity && !copyGreen(copyIntegrity) && 'copy-integrity',
    ...(productLanes ?? []).filter(laneFailed).map((l) => `product:${l.name}`),
    staticAnalysis.verdict === 'FAILED' && 'static',
  ].filter((gate) => typeof gate === 'string' && (enforced(gates, gate, staticTools(staticAnalysis)) || (gate === 'static' && heldByAny(staticAnalysis))));
}

/** The adapters folder's tools and the static stage's own rows, which a run with no folder still judges: #1286 @param {{ adapters?: { tools: string[] }, tools?: { tool: string }[] }} v */
const staticTools = (v) => [...(v.adapters?.tools ?? []), ...(Array.isArray(v.tools) ? v.tools.map((t) => t.tool) : [])];

/** @param {{ ran: boolean } | null} suite @param {number | null} vitestStatus @param {boolean} wroteReport @param {boolean} failedInReport */
function suiteGateOf(suite, vitestStatus, wroteReport, failedInReport) {
  // Read from no report: a suite meant to run passes on a reported 0 alone; none meant to run fails nothing.
  if (unread(suite)) return !suite.ran || vitestStatus === 0 ? null : 'tests';
  if (!wroteReport) return 'suite-crash';
  return vitestStatus === 0 && !failedInReport ? null : 'tests';
}

/** A lane fails on its exit, and a JUnit lane too on a report it could not read or a failed test in it (#459). @param {{ status: number | null, fail?: number | null, junit?: { state: string } }} l */
const laneFailed = (l) => l.status !== 0 || (!!l.junit && (l.junit.state !== 'read' || Number(l.fail) > 0));

const COUNT_UNKNOWN = 'count unknown';

/** The main suite in words when no report is read: its node --test summary's count where it printed one (#1635), else unknown. */
function suiteText(suite, statusValue, tests = null) {
  if (!suite?.ran) return 'no tests ran';
  const read = tests?.from === 'suite' ? `${tests.passed}/${tests.total} passed, ${tests.failed} failed, from its node --test summary` : COUNT_UNKNOWN;
  const what = `${read} (${suite.command.startsWith(CMD) ? 'its exit is the verdict' : 'RT_TEST_REPORT=none'}): \`${suite.command}\``;
  return statusValue == null ? `${what} reported no status` : `${what} exited ${statusValue}`;
}

/** @param {number} n */
const unsupportedText = (n) => `${n} test${n === 1 ? ' names' : 's name'} no file and no inventory maps ${n === 1 ? 'it' : 'them'}: file identity unsupported, counted in the tests and in no file`;

// #506: a lane's script may chain node --test runs, each with its own summary.
function summed(text, name) {
  const counts = [...text.matchAll(new RegExp(`^ℹ ${name} (\\d+)`, 'gm'))];
  return counts.length ? counts.reduce((n, m) => n + Number(m[1]), 0) : null;
}

export function productLanesOf(dir, value, root = process.cwd()) {
  return lanesOf(value || null, root).map(({ name, script, report }) => {
    const exit = status(readText(path.join(dir, `lane-${name}.status`)));
    const profile = profileOf(report);
    if (profile) {
      const { state, reason, totals, unsupported, retried, retriedCases } = readJunit(path.join(dir, 'junit', `lane-${name}`), profile, { suite: name });
      return { name, script, status: exit, pass: totals?.passed ?? null, fail: totals?.failed ?? null, junit: { report, state, reason, totals, unsupported, retried, retriedCases } };
    }
    const text = report === NONE ? '' : readText(path.join(dir, `lane-${name}.txt`));
    return { name, script, status: exit, pass: summed(text, 'pass'), fail: summed(text, 'fail'), ...(report === NONE ? { counted: false } : {}) };
  });
}

/** A node --test output's summed summary; `summary` false where it printed none. @param {string} text */
function nodeCounts(text) {
  const n = (name) => summed(text, name) ?? 0;
  // As Vitest counts: a cancelled test (a timeout is one) failed, a todo one is skipped.
  return { summary: summed(text, 'tests') !== null, passed: n('pass'), failed: n('fail') + n('cancelled'), skipped: n('skipped') + n('todo') };
}

/** A main suite read from no report, counted from the node --test summary in its output (#1635); null where it printed none. @param {string} dir @param {ReturnType<typeof suiteOf>} suite */
function suiteTests(dir, suite) {
  if (!unread(suite)) return null;
  const { summary, passed, failed, skipped } = nodeCounts(readText(path.join(dir, 'vitest.txt')));
  return summary ? { total: passed + failed + skipped, passed, failed, skipped, from: 'suite' } : null;
}

/**
 * No main suite: the present node --test lanes summed; null when none is present, one crashed (a status not 0, nothing counted)
 * or one wrote no node --test summary (#506: a Playwright or Vitest lane counts nothing, never 0).
 * @param {string} dir @param {{ file: string, lane: { present?: boolean, counted?: boolean, status: number | null } }[]} lanes
 */
function laneTests(dir, lanes) {
  const counts = lanes
    .filter(({ lane }) => lane.present !== false && lane.counted !== false)
    .map(({ file, lane }) => {
      const j = /** @type {{ junit?: { state: string, totals: { passed: number, failed: number, skipped: number } | null } }} */ (lane).junit;
      if (j) return { status: lane.status, summary: j.state === 'read', passed: j.totals?.passed ?? 0, failed: j.totals?.failed ?? 0, skipped: j.totals?.skipped ?? 0 };
      return { status: lane.status, ...nodeCounts(readText(path.join(dir, file))) };
    });
  if (!counts.length || counts.some((c) => !c.summary || (c.status !== 0 && !c.passed && !c.failed && !c.skipped))) return null;
  const sum = (key) => counts.reduce((n, c) => n + c[key], 0);
  const [passed, failed, skipped] = [sum('passed'), sum('failed'), sum('skipped')];
  return { total: passed + failed + skipped, passed, failed, skipped, from: 'lanes' };
}

function productLaneText(l) {
  if (l.junit && l.junit.state !== 'read') return `JUnit report unavailable (${l.junit.reason}), exit ${l.status ?? 'unreported'}`;
  if (l.status === null) return 'no status';
  const counts = l.pass !== null || l.fail !== null ? `${l.pass ?? 0} pass, ${l.fail ?? 0} fail` : null;
  if (l.status === 0) return counts ?? 'passed';
  return counts ? `${counts} (exit ${l.status})` : `failed (exit ${l.status})`;
}

const FORMAT_REMEDY = 'run `pnpm run format` at the repository root and commit the result';

/** A label for a run given none: `car-<issue>` for a car's branch, `train-<version>` for a train's, none otherwise. */
export function labelOf(branch) {
  const b = String(branch ?? '');
  const train = /^train\/([0-9][0-9A-Za-z._-]*)$/.exec(b);
  if (train) return `train-${train[1]}`;
  const car = /^[a-z]+\/([0-9]+)(?:-|$)/.exec(b);
  return car ? `car-${car[1]}` : '';
}

export function summaryLines(s) {
  return [
    headLine(s),
    ...gateLines(s),
    ...settingLines(s),
    ...failureLines(s),
    ...suiteLines(s),
    ...retriedLines(s),
    ...formatLines(s),
    ...(s.staticAnalysis?.classes ? [`   STATIC ${classesLine(s.staticAnalysis.classes)}`] : []),
    ...(s.staticAnalysis?.tools ?? []).flatMap((t) => staticLines(t, s)),
    ...typingLines(s.typing).map((line) => `   ${line.replace(/^(==|!!) /, 'TYPING ')}`),
  ];
}

/** The run's tests in its head line; a count nobody took is unknown, never 0. */
function testsText(s) {
  if (s.tests?.from === 'lanes') return `tests ${s.tests.passed}/${s.tests.total} passed, ${s.tests.failed} failed, from the node --test lanes (no main suite)`;
  if (unread(s.suite)) return `tests: ${suiteText(s.suite, s.vitest?.status, s.tests)}`;
  if (s.tests.counted === false) return `tests: ${COUNT_UNKNOWN} (no ${s.suite?.report ?? 'vitest-json'} report was read)`;
  return `tests ${s.tests.passed}/${s.tests.total} passed, ${s.tests.failed} failed, ${s.files.failed} files failed`;
}

function headLine(s) {
  const lane = (l) => (l?.skipped ? SYSTEM_SKIPPED : l?.present ? `${l.pass} pass, ${l.fail} fail${l.selected != null ? ` (affected, ${l.selected} file${l.selected === 1 ? '' : 's'})` : ''}` : 'not on this branch');
  const system = s.systemSmoke ? `; system smoke ${smokeText(s.systemSmoke)}; copy integrity ${copyText(s.copyIntegrity)}` : '';
  const lint = s.lint.present === false ? 'absent' : s.lint.declared ? declaredText(s.lint) : `${s.lint.errors} errors, ${s.lint.warnings} warnings`;
  const productLanes = (s.productLanes ?? []).map((l) => `; product lane ${l.name} ${productLaneText(l)}`).join('');
  return `\n== ${s.verdict}: ${testsText(s)}; lint ${lint}; format ${formatText(s.format)}; types ${typesText(s.typecheck)}; reviewer lane ${lane(s.reviewer)}; runner lane ${lane(s.ci)}${system}; static analysis ${s.staticAnalysis ? `${s.staticAnalysis.verdict} (${s.staticAnalysis.line})` : 'not on this branch'}${productLanes}; ${s.seconds}s`;
}

function gateLines(s) {
  const out = [];
  const scope = scopeText(s);
  if (scope) out.push(`   TESTS ${scope}${s.machine ? ` on ${s.machine}` : ''}`);
  if (s.cpu) out.push(`   CPU ${cpuText(s.cpu)}`);
  if (s.failedGates?.length) out.push(`   FAILED GATES ${s.failedGates.join(', ')}`);
  for (const problem of [...(s.parts?.problems ?? []), ...(s.parts?.expired ?? [])]) out.push(`   PARTS ${problem}`);
  out.push(...stoppedLines(s.unfinished).map((line) => `   ${line}`));
  if (s.systemSmoke && s.systemSmoke.status !== 0) out.push(`   SMOKE the system did not start here (smoke.txt has why): ${s.systemSmoke.failed.join(', ') || 'no check named'}`);
  if (s.copyIntegrity && !copyGreen(s.copyIntegrity)) for (const line of copyIntegrityLines(s.copyIntegrity)) out.push(`   COPY ${line.trim()}`);
  return out;
}

function settingLines(s) {
  const out = [];
  if (s.productFacts === 'off') out.push("   PRODUCT FACTS off (RT_PRODUCT_FACTS=off): every reader took its old path, whatever rational-trains.product.conf says");
  if (s.gates != null) out.push(`   GATES RT_GATES=${s.gates}: ${s.notEnforced?.length ? `failed where it leaves them out, so failing nothing: ${s.notEnforced.join(', ')}` : 'no gate it leaves out failed'}`);
  const retired = s.gates == null ? null : retiredGateNote(s.gates);
  if (retired) out.push(`   GATES ${retired}`);
  return out;
}

function failureLines(s) {
  return [...(s.failures ?? []).map((f) => `   FAIL ${f.file} > ${f.name}${f.timedOut ? ' (timed out)' : ''}`), ...(s.brokenFiles ?? []).map((f) => `   DID NOT RUN ${f}`)];
}

function suiteLines(s) {
  const out = [];
  if (s.suite?.ran && !unread(s.suite) && s.vitest?.wroteReport === false) out.push(`   SUITE wrote no ${s.suite.report} report${junitWhy(s.junit)}, which fails the run (vitest.txt has its output)`);
  if (s.junit?.unsupported) out.push(`   SUITE ${unsupportedText(s.junit.unsupported)}`);
  if (unread(s.suite) && s.suite.ran && s.vitest?.status !== 0) out.push(`   SUITE ${suiteText(s.suite, s.vitest?.status, s.tests)}, which fails the run (vitest.txt has its output)`);
  for (const l of s.productLanes ?? []) if (laneFailed(l)) out.push(`   LANE ${l.name} (${l.script}) ${productLaneText(l)}, which fails the run (lane-${l.name}.txt has its output)`);
  for (const l of s.productLanes ?? []) if (l.junit?.unsupported) out.push(`   LANE ${l.name} ${unsupportedText(l.junit.unsupported)}`);
  return out;
}

/** @param {number} n @param {string} where @param {{ file: string, name: string }[]} cases */
function retriedLine(n, where, cases, outcome = 'passed only on a rerun') {
  const named = cases.map((c) => `${c.file} > ${c.name}`).join(', ');
  const more = n > cases.length ? `, … and ${n - cases.length} more` : '';
  return `   RETRIED ${n} test${n === 1 ? '' : 's'}${where} ${outcome}: ${named}${more}`;
}

function retriedLines(s) {
  const out = [];
  if (s.junit?.retried > 0) out.push(retriedLine(s.junit.retried, '', s.junit.retriedCases ?? []));
  const v = s.vitest?.retries;
  if (v?.passed > 0) out.push(retriedLine(v.passed, '', v.passedCases));
  if (v?.failed > 0) out.push(retriedLine(v.failed, '', v.failedCases, 'failed on every attempt'));
  for (const l of s.productLanes ?? []) if (l.junit?.retried > 0) out.push(retriedLine(l.junit.retried, ` in lane ${l.name}`, l.junit.retriedCases ?? []));
  return out;
}

/** Absent, never 0, when no report measured reruns. */
function retriedOf(junit, productLanes, vitestRetries) {
  const vitest = vitestRetries ? vitestRetries.passed + vitestRetries.failed : null;
  const counts = [junit?.retried, vitest, ...(productLanes ?? []).map((l) => l.junit?.retried)].filter((n) => typeof n === 'number');
  return counts.length ? { retried: counts.reduce((a, b) => a + b, 0) } : {};
}

// The summary keeps the first MAX_FORMAT_FILES; `count` says how many there were.
function formatLines(s) {
  if (!s.format?.present || s.format.status === 0) return [];
  const out = [...(s.format.files ?? []).map((f) => `   FORMAT ${f}`), ...(s.format.unparsed ?? []).map((f) => `   FORMAT ${f} (Prettier cannot parse it)`)];
  const named = (s.format.files?.length ?? 0) + (s.format.unparsed?.length ?? 0);
  if (s.format.count > named) out.push(`   FORMAT … and ${s.format.count - named} more (format.txt has them all)`);
  out.push(`   FORMAT to fix: ${s.format.fix ?? FORMAT_REMEDY}`);
  return out;
}

/** A row's reason under what it is called, but for a baseline a car lowered (#2341), whose reason says it. */
const invalidText = (t, called) => (t.lowers ? t.reason : `${called}: ${t.reason}`);

function staticLines(t, s) {
  const out = (t.increases ?? []).map((r) => `   STATIC ${t.tool} · ${r.rule}: ${countSaid(r)}, ${heldText(r)}`);
  if (t.notComparable) out.push(`   STATIC ${t.tool} ${t.notComparable}`);
  if (s.staticAnalysis.release && t.lowerable?.length) out.push(...slackLines(t, s.run).map((l) => `   STATIC ${l.text.replace(/^(!!)? +/, '')}`));
  if (t.state === 'invalid') out.push(`   STATIC ${t.tool}: ${invalidText(t, 'its baseline cannot be read')}`);
  if (t.state === 'did not run') out.push(`   STATIC ${t.tool} ${didNotRunText(t)}`);
  if (t.state === 'not applicable') out.push(`   STATIC ${t.tool} not applicable (fails nothing): ${t.reason}`);
  if (t.state === 'failed' || t.state === 'unavailable') out.push(`   STATIC ${t.tool} ${stateText(t)}: ${t.reason}`);
  return out;
}

/** A failed row's figure: a gate's with its unit. */
const countSaid = (r) => (r.gate ? foundText(r) : `${r.count} found`);

/** Why a tool that ran fails the run. */
const overText = (t) => {
  const over = [t.increases.some((r) => !r.gate) && 'above its baseline', t.increases.some((r) => r.gate) && "past its class's gate"].filter(Boolean);
  return over.join(', ') || 'below its baseline at a release, which fails it';
};

const stateText = (t) => `${t.state === 'failed' ? 'failed its run' : 'unavailable'} (${t.failed ? 'which fails the run' : 'reported, not enforced'})`;

const didNotRunText = (t) => {
  if (!t.notInstalled) return `did not run (${t.failed ? 'which fails the run' : 'fails nothing'}): ${t.reason}`;
  return t.failed ? t.reason : `${NOT_INSTALLED}: ${t.notInstalled} (a warning; ${MISSING_FAILS})`;
};

/**
 * The summary of a run, from its files and metadata. `options` is for the tests: `baselineDir`, `changed`, `release`,
 * `adapters`; `changed` and `release` default to the context file `env.STATIC_CONTEXT` names, else null and false.
 */
export function summarise(dir, env = process.env, options = {}) {
  const suite = suiteOf(env);
  const { junit, vitest, files, wroteReport, failedInReport, failures, brokenFiles, retries } = suiteResultOf(dir, suite);
  const { lint, format, typecheck, lintText, typecheckText } = appStagesOf(dir, env);
  // The share tsc checks is no part of the verdict; the typing ratchet over it is (typing.mjs).
  const sources = env.APP_SRC ? sourceFiles(env.APP_SRC) : null;
  const typeChecked = shareOf(sources);
  const typing = typingOf(env, options, typecheck, sources);
  const selection = keptSelection(dir);
  const { reviewer, ci, system } = systemLanesOf(dir, env, selection?.lanes);
  const vitestStatus = status(env.VITEST_STATUS);
  const productLanes = env.PRODUCT_LANES ? productLanesOf(dir, env.PRODUCT_LANES) : null;
  // A survey is judged by the report-mode baselines its stage ran by, and a missing tool only warns: it fails nothing.
  const survey = env.RUN_SURVEY === '1';
  // RT_GATES as run-tests.sh hands it in, one value for the ratchet and the gates; a survey measures every tool.
  const gates = survey ? null : options.gates ?? null;
  const staticAnalysis = staticOf(dir, env, options, { survey, gates, checks: { lint, typecheck } });
  const parts = partsOf(dir);
  const run = { suite, vitestStatus, wroteReport, failedInReport, lint, format, typecheck, typing, reviewer, ci, productLanes, staticAnalysis, ...system };
  const unfinished = readUnfinished(dir);
  const { failedGates, verdict } = judged(run, gates, { ...parts, failed: [...parts.failed, ...endGate(unfinished)] });
  // Null when coverage was not taken; never part of the verdict.
  const coverageSummary = readCoverage(dir, { measured: options.measured ?? (() => measuredSources(ROOT)) });
  const cpu = readCpu(dir);
  return {
    kind: 'app-tests',
    verdict,
    failedGates,
    ...runIdsOf(env),
    ...executionOf(env),
    tests: testsOf(dir, { suite, vitest, lanes: { reviewer, ci }, productLanes }, junit),
    // From the per-file results: vitest's numTotalTestSuites counts describe blocks too.
    files: { total: files.length, failed: files.filter((f) => f.status === 'failed').length },
    vitest: { status: vitestStatus, seconds: vitestSecondsOf(vitest, files), wroteReport, ...(retries ? { retries } : {}) },
    ...coverageOf(dir, env, coverageSummary, survey),
    // Null overrides the selection the wrapper went up with: a run that kept none ran every test.
    selection,
    ...runFactsOf(env, gates, () => failedGatesOf(run).filter((g) => !failedGates.includes(g))),
    coverageDirs: coverageSummary ? coverageByDir(coverageSummary) : [],
    // Only on a run that set them, so a run with none is the summary it always was.
    ...(suite ? { suite } : {}),
    ...(productLanes ? { productLanes } : {}),
    ...parts.fields,
    ...(unfinished ? { unfinished } : {}),
    lint,
    format,
    typecheck,
    typeChecked,
    typing,
    reviewer,
    ci,
    ...system,
    staticAnalysis,
    // The release queue's one retry reads it: set only on a run the static analysis alone failed.
    ...(failedGates.length === 1 && failedGates[0] === 'static' ? { onlyStaticFailed: true } : {}),
    seconds: Number(env.RUN_SECONDS) || null,
    ...(cpu ? { cpu } : {}),
    failures,
    brokenFiles,
    slowest: slowestOf(files),
    ...junitFacts(junit),
    ...retriedOf(junit, productLanes, retries),
    lintTail: lintText.trim().split('\n').slice(-40).join('\n'),
    typecheckTail: typecheckText.trim().split('\n').slice(-40).join('\n'),
  };
}

/**
 * The run's failed gates and verdict; with a part that never ran (#2230), a gate its owner held reads absent, so only a
 * part's own failure fails the run, and with none it is not run. @param {any} run @param {string | null} gates @param {ReturnType<typeof partsOf>} parts
 */
function judged(run, gates, parts) {
  if (parts.fields.parts?.expired) return { failedGates: parts.failed, verdict: parts.failed.length ? 'FAILED' : NOT_RUN.verdict };
  const failedGates = [...failedGatesOf({ ...run, gates }), ...parts.failed];
  return { failedGates, verdict: failedGates.length ? 'FAILED' : 'PASSED' };
}

/**
 * A merged run's parts (merge-parts.mjs, #2225): their count and what kept one out of the merge, and the gate `parts` failed
 * where any did, which no RT_GATES turns off, and the parts that never ran (#2230); nothing for a run in one piece.
 * @param {string} dir @returns {{ failed: string[], fields: { parts?: { count: number | null, problems: string[], expired?: string[] } } }}
 */
function partsOf(dir) {
  const file = path.join(dir, 'parts.json');
  if (!fs.existsSync(file)) return { failed: [], fields: {} };
  const read = readJson(file);
  const problems = Array.isArray(read?.problems) ? read.problems.map(String) : ['parts.json cannot be read'];
  const expired = Array.isArray(read?.expired) ? read.expired.map(String) : [];
  return { failed: problems.length ? ['parts'] : [], fields: { parts: { count: Number(read?.count) || null, problems, ...(expired.length ? { expired } : {}) } } };
}

/** The main suite's result: its JUnit reports (#459), else Vitest's JSON where a report is read. @param {string} dir @param {ReturnType<typeof suiteOf>} suite */
function suiteResultOf(dir, suite) {
  const profile = suite?.ran ? profileOf(suite.report) : null;
  if (profile) {
    const junit = readJunit(path.join(dir, 'junit', 'suite'), profile);
    const failures = junit.failures.map((f) => ({ ...f, message: plain(f.message) }));
    return { junit, vitest: null, files: [], wroteReport: junit.state === 'read', failedInReport: Number(junit.totals?.failed) > 0, failures, brokenFiles: [], retries: null };
  }
  const vitest = unread(suite) ? null : readVitest(dir);
  const files = vitest?.testResults ?? [];
  return { junit: null, vitest, files, wroteReport: vitest !== null, failedInReport: false, ...failuresOf(files), retries: vitest ? readVitestRetries(dir) : null };
}

/** vitest-retries.mjs's records, one per test task (two same-named cases are two), split by their last attempt; null where it wrote nothing. */
function readVitestRetries(dir) {
  let tests;
  try {
    tests = JSON.parse(fs.readFileSync(path.join(dir, 'vitest-retries.json'), 'utf8')).tests;
  } catch {
    return null;
  }
  if (!Array.isArray(tests)) return null;
  const of = (state) => tests.filter((t) => t.state === state).map((t) => ({ file: appRelative(t.file), name: t.name }));
  const [passed, failed] = [of('passed'), of('failed')];
  return { passed: passed.length, failed: failed.length, passedCases: passed.slice(0, RETRIED_NAMED), failedCases: failed.slice(0, RETRIED_NAMED) };
}

/** A JUnit suite's file counts and what its reports said, in place of Vitest's. @param {ReturnType<typeof readJunit> | null} junit */
function junitFacts(junit) {
  if (!junit) return {};
  const files = { total: junit.files.length, failed: junit.files.filter((f) => f.status === 'failed').length, ...(junit.unsupported ? { unsupported: junit.unsupported } : {}) };
  const slowest = junit.files.flatMap((f) => (f.seconds === null ? [] : [{ ...f, seconds: f.seconds }])).sort((a, b) => b.seconds - a.seconds).slice(0, 10).map((f) => ({ file: f.path, seconds: f.seconds }));
  return { files, slowest, junit: { state: junit.state, reason: junit.reason, reports: junit.reports, unsupported: junit.unsupported, retried: junit.retried, retriedCases: junit.retriedCases } };
}

function readVitest(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'vitest.json'), 'utf8'));
  } catch {
    // No JSON: vitest did not get far enough to write one. The verdict says so.
    return null;
  }
}

function failuresOf(files) {
  const failures = [];
  const brokenFiles = [];
  for (const f of files) {
    const failed = (f.assertionResults ?? []).filter((t) => t.status === 'failed');
    for (const t of failed) {
      const text = plain((t.failureMessages ?? []).join('\n'));
      failures.push({ file: appRelative(f.name), name: t.fullName ?? t.title, message: readableFailure(text), ...(isLostTimeout(text) ? { timedOut: true } : {}) });
    }
    if (f.status === 'failed' && !failed.length) brokenFiles.push({ file: appRelative(f.name), message: readableFailure(plain(f.message ?? '')) });
  }
  return { failures, brokenFiles };
}

const slowestOf = (files) =>
  files
    .map((f) => ({ file: appRelative(f.name), seconds: Math.round(((f.endTime ?? 0) - (f.startTime ?? 0)) / 100) / 10 }))
    .sort((a, b) => b.seconds - a.seconds)
    .slice(0, 10);

function vitestSecondsOf(vitest, files) {
  const ends = files.map((f) => f.endTime ?? 0);
  return vitest?.startTime && ends.length ? Math.round((Math.max(...ends) - vitest.startTime) / 1000) : null;
}

function appStagesOf(dir, env) {
  const { checks, declared, ...read } = appChecks(dir, { lint: env.LINT_STATUS, typecheck: env.TYPECHECK_STATUS });
  // Prettier's where none is declared, as appChecks reads ESLint and tsc.
  const fix = checks.find((c) => c.name === 'format')?.fix;
  const formatOutput = readText(path.join(dir, 'format.txt'));
  const formatRead = declared.format ? declaredStage(env.FORMAT_STATUS, formatOutput, declared.format) : formatLane(formatOutput, env.FORMAT_STATUS);
  const format = { ...formatRead, ...(fix ? { fix } : {}), tail: formatOutput.trim().split('\n').slice(-40).join('\n') };
  return { ...read, format };
}

/** The typing ratchet, against the base TYPING_CONTEXT names: a run given none is not judged. */
function typingOf(env, options, typecheck, sources) {
  if (!env.APP_SRC || typecheck.present === false) return null;
  return judgeTyping({
    files: sources,
    context: options.typingContext !== undefined ? options.typingContext : env.TYPING_CONTEXT ? readTypingContext(env.TYPING_CONTEXT) : null,
    allowlist: readAllowlist(path.dirname(path.resolve(env.APP_SRC))),
  });
}

/** The system's node --test lanes, each its status ("absent" on a branch from before it), its counts and, run affected, its files. */
function systemLanesOf(dir, env, lanes) {
  // run-tests.sh says whether it skipped the system's lanes: a skipped status without it is a lane with no status.
  const systemSkipped = env.SYSTEM_LANES === 'skip';
  const lane = (name, statusText) => {
    if (systemSkipped && statusText === 'skipped') return { present: false, skipped: true, status: null, pass: 0, fail: 0 };
    const text = readText(path.join(dir, `${name}.txt`));
    const present = statusText !== 'absent';
    const selected = lanes?.scope === 'affected' ? { selected: lanes[name] } : {};
    return { present, status: present ? status(statusText) : null, pass: summed(text, 'pass') ?? 0, fail: summed(text, 'fail') ?? 0, ...selected };
  };
  return { reviewer: lane('reviewer', env.REVIEWER_STATUS), ci: lane('ci', env.CI_STATUS), system: systemSkipped ? systemChecksOf(dir) : null };
}

/**
 * The ratchet's verdict over <dir>/static. Its context comes only from the file env.STATIC_CONTEXT names,
 * never found at the root, where the CI lane's fixtures run too.
 */
function staticOf(dir, env, options, { survey, gates, checks }) {
  const context = runContext(env);
  // RT_STATIC_MISSING as the run handed it in, which a merge's own process may lack (#2225); unset, the settings' value.
  const missing = survey ? 'warn' : ['warn', 'fail'].find((v) => v === env.RT_STATIC_MISSING);
  return staticVerdict({ reportDir: dir, baselineDir: options.baselineDir ?? (survey ? path.join(dir, SURVEY_BASELINES) : undefined), noBaselines: survey ? false : undefined, missing, changed: options.changed === undefined ? context.changed : options.changed, release: options.release === undefined ? context.release : options.release, gates, adapters: options.adapters, record: options.record, checks, survey });
}

const runIdsOf = (env) => ({
  label: env.RUN_LABEL || null,
  branch: env.RUN_BRANCH || null,
  commit: env.RUN_COMMIT || null,
  version: env.RUN_VERSION || null,
  buildId: env.BUILD_ID || null,
  region: env.BUILD_ID ? config().region : null,
  run: env.RUN_DIR || null,
  ...(env.RUN_MACHINE ? { machine: env.RUN_MACHINE } : {}),
});

/**
 * #2168: where the run ran, Cloud Build by its own names, a run on this machine as its launcher chose it (RUN_RUNNER), and the
 * Node it ran on, read here inside the run, never the host's that records it.
 * @param {Record<string, string | undefined>} env
 */
function executionOf(env) {
  const local = env.RUN_RUNNER ? { runner: env.RUN_RUNNER, runnerLocation: env.RUN_RUNNER_LOCATION || null, ...(env.RUN_FELL_BACK_FROM ? { fellBackFrom: env.RUN_FELL_BACK_FROM, fallbackReason: env.RUN_FALLBACK_REASON || null } : {}) } : {};
  return { ...(env.BUILD_ID ? { runner: 'cloud-build', runnerLocation: env.RUN_MACHINE || null } : local), nodeVersion: process.versions.node };
}

function testsOf(dir, { suite, vitest, lanes: { reviewer, ci }, productLanes }, junit = null) {
  const fromSummaries = suite?.ran === false ? laneTests(dir, [{ file: 'reviewer.txt', lane: reviewer }, { file: 'ci.txt', lane: ci }, ...(productLanes ?? []).map((l) => ({ file: `lane-${l.name}.txt`, lane: l }))]) : suiteTests(dir, suite);
  const read = fromSummaries ?? junit?.totals;
  if (read) return read;
  if (!vitest) return { total: null, passed: null, failed: null, skipped: null, counted: false };
  return { total: vitest.numTotalTests ?? 0, passed: vitest.numPassedTests ?? 0, failed: vitest.numFailedTests ?? 0, skipped: (vitest.numPendingTests ?? 0) + (vitest.numTodoTests ?? 0) };
}

/** run-scope.mjs's selection as this run took it, its system lanes' counts in place of their files; null for none. */
function keptSelection(dir) {
  try {
    return briefSelection(JSON.parse(readText(path.join(dir, 'test-selection.json'))));
  } catch {
    return null;
  }
}

/** @param {Record<string, string | undefined>} env @param {string | null} gates @param {() => string[]} notEnforced */
function runFactsOf(env, gates, notEnforced) {
  // The build has no settings file: the launcher hands RT_SYSTEM_NAME in (#470).
  const systemName = SYSTEM_NAME.test(env.RUN_SYSTEM_NAME ?? '') && env.RUN_SYSTEM_NAME?.trim() ? env.RUN_SYSTEM_NAME : null;
  return {
    // Null for a build that did not say (an older wrapper), which read the facts on.
    productFacts: env.RT_PRODUCT_FACTS === 'off' ? 'off' : env.RT_PRODUCT_FACTS === 'on' ? 'on' : null,
    // Only on a run RT_GATES narrowed, so an unset one's summary is the one it always was.
    ...(gates != null ? { gates, notEnforced: notEnforced() } : {}),
    // Only on a named deployment's run, so the first deployment's summary is the one it always was.
    ...(isDeployment(env.RUN_DEPLOYMENT) ? { deployment: env.RUN_DEPLOYMENT } : {}),
    ...(systemName ? { systemName } : {}),
  };
}

function formatSection(s) {
  const f = s.format;
  if (!f?.present || f.status === 0) return '';
  const list = (files) => `<pre>${escape(files.join('\n'))}</pre>`;
  return `<h2>Format</h2>
<p class="bad"><b>${escape(formatText(f))}, which fails the run.</b> To fix: ${escape(f.fix ?? FORMAT_REMEDY)}.${f.declared ? '' : ' <code>rational-trains/</code> is outside it (<code>.prettierignore</code>).'}</p>
${f.files?.length ? `<p>Not formatted:</p>${list(f.files)}` : ''}
${f.unparsed.length ? `<p>Prettier cannot parse:</p>${list(f.unparsed)}` : ''}
${!f.files?.length && !f.unparsed.length ? `<pre>${escape(f.tail || 'the format check wrote no output.')}</pre>` : ''}`;
}

/** @param {{ reason: string | null } | undefined} junit */
const junitWhy = (junit) => (junit?.reason ? ` (${junit.reason})` : '');

/** The main suite's section: "Vitest did not finish" with no JSON report; a named suite's failure with its command. */
function suiteSection(s) {
  if (!s.suite) return !s.vitest.wroteReport ? '<h2>Vitest did not finish</h2><p>No JSON report was written: the suite crashed or never started. See <code>vitest.txt</code>.</p>' : '';
  const shell = s.suite.command?.startsWith(CMD) ? s.suite.command.slice(CMD.length) : null;
  const command = s.suite.command ? `<code>${escape(shell ?? `pnpm run ${s.suite.command}`)}</code>` : 'The suite';
  if (!unread(s.suite)) {
    if (s.vitest.wroteReport) return '';
    return `<h2>The main suite wrote no report</h2><p class="bad">${command} wrote no ${escape(s.suite.report)} report (RT_TEST_REPORT)${escape(junitWhy(s.junit))}, which fails the run: it crashed, never started, or does not write one. See <code>vitest.txt</code>.</p>`;
  }
  if (!s.suite.ran && s.tests?.from === 'lanes') return '<h2>No main suite</h2><p class="sub">The product names no main suite (RT_TEST_COMMAND=none, or RT_TEST_REPORT=none with no command), so its tests are counted from its node --test lanes, summed. The run is judged on them and the rest.</p>';
  if (!s.suite.ran) return '<h2>No tests ran</h2><p class="sub">The product names no main suite (RT_TEST_COMMAND=none, or RT_TEST_REPORT=none with no command), so none ran and none was counted. The run is judged on the rest.</p>';
  if (s.vitest.status === 0) return '';
  return `<h2>The main suite failed</h2><p class="bad">${command} ${s.vitest.status == null ? 'reported no status' : `exited ${escape(s.vitest.status)}`}, which fails the run. Its result is read from no report (RT_TEST_REPORT=none), so no test is named here: see <code>vitest.txt</code>.</p>`;
}

const tile = (label, value, tone = /** @type {boolean | 'warn'} */ (false)) => `<div class="tile${tone === 'warn' ? ' warn' : tone ? ' bad' : ''}"><div class="v">${escape(value)}</div><div class="l">${escape(label)}</div></div>`;

function testTiles(s) {
  const files = tile('test files failed', `${s.files.failed} / ${s.files.total}`, s.files.failed > 0);
  return [
    ...(s.tests.counted === false ? [tile('tests', COUNT_UNKNOWN, 'warn'), files] : [tile('tests passed', `${s.tests.passed} / ${s.tests.total}`), tile('tests failed', s.tests.failed, s.tests.failed > 0), files, tile('skipped', s.tests.skipped)]),
    tile('vitest', minSec(s.vitest.seconds), !s.vitest.wroteReport),
    ...(s.junit?.unsupported ? [tile('tests with no file identity', s.junit.unsupported, true)] : []),
  ].join('\n');
}

const laneTiles = (t) => `${tile('tests passed, the lanes summed', `${t.passed} / ${t.total}`)}
${tile('tests failed', t.failed, t.failed > 0)}
${tile('skipped', t.skipped)}`;

function typingTile(t) {
  if (t.state === 'not judged') return ['not judged', true];
  if (t.state === 'invalid') return ['allowlist unreadable', true];
  if (!t.failed) return ['nothing new', false];
  const n = t.unchecked.length;
  return [[t.fell && 'share fell', n && `${n} file${n === 1 ? '' : 's'} unchecked`].filter(Boolean).join(' · '), true];
}

function typingSection(s) {
  const t = s.typing;
  if (!t) return '';
  const list = (files) => `<pre>${escape(files.join('\n'))}</pre>`;
  const base = t.base?.ref ?? (t.base?.mergeBase ? String(t.base.mergeBase).slice(0, 8) : 'the base');
  const share = (x) => (x ? `${x.checked} of ${x.total} (${x.pct}%)` : 'not counted');
  if (t.state === 'not judged') return `<h2>Typing ratchet</h2><p class="bad">Not judged, which fails nothing: ${escape(t.reason)}</p>`;
  if (t.state === 'invalid') return `<h2>Typing ratchet</h2><p class="bad">The allowlist cannot be read, which fails the run: ${escape(t.reason)}</p>`;
  return `<h2>Typing ratchet</h2>
<p>${escape(share(t.share))} source files type-checked; <code>${escape(base)}</code> ${escape(share(t.base?.share))}. ${escape(t.changed)} changed source file${t.changed === 1 ? '' : 's'}.</p>
${t.fell ? `<p class="bad"><b>The share fell below <code>${escape(base)}</code>'s, which fails the run.</b>${t.lost.length ? ' Type-checked there, not here:' : ''}</p>${t.lost.length ? list(t.lost) : ''}` : ''}
${t.unchecked.length ? `<p class="bad"><b>Changed and not type-checked, which fails the run</b> (${escape(remedy())}):</p>${list(t.unchecked)}` : ''}
${t.allowed.length ? `<p>Changed, not type-checked, and in the allowlist:</p><table>${t.allowed.map((a) => `<tr><td><code>${escape(a.file)}</code></td><td>${escape(a.reason)}</td></tr>`).join('')}</table>` : ''}
${t.stale.length ? `<p class="sub">The allowlist can lose: ${t.stale.map((x) => `<code>${escape(x.file)}</code> (${escape(x.why)})`).join(', ')}</p>` : ''}
<p class="sub">A run fails when the share falls below its base's, or when a source file it changed is not type-checked and <code>${escape(ALLOWLIST_FILE)}</code> in the app's folder does not name it with its reason (the product's TypeScript page says when one may).</p>`;
}

/** @param {{ state: string | null, status: number | null }} copy @returns {string[]} */
const copyIntegrityLines = (copy) => (copy.state === 'failed' ? integrityLines(/** @type {any} */ (copy)) : [`copy integrity: ${copy.state ?? 'no result'}, exit ${copy.status ?? 'unreported'} (copy.txt has the output)`]);

function systemSection(s) {
  if (!s.systemSmoke || (s.systemSmoke.status === 0 && copyGreen(s.copyIntegrity))) return '';
  const smoke = s.systemSmoke.status === 0 ? '' : `<p class="bad">The system did not start in this tree: ${escape(smokeText(s.systemSmoke))} (smoke.txt has why).</p>`;
  const copy = copyGreen(s.copyIntegrity) ? '' : `<pre>${escape(copyIntegrityLines(s.copyIntegrity).join('\n'))}</pre>`;
  return `<h2>The system in this tree</h2>\n${smoke}${copy}`;
}

const atRelease = (v) => (v.release ? ' at a release' : '');

const invalidTile = (c) => (c.lowered ? `${c.lowered} baseline lowered` : `${c.invalid} baseline unreadable`);

function staticTile(v) {
  if (v.verdict === NOT_MEASURED) return [`not measured: ${oneLine(v)}`, 'warn'];
  const c = v.counts;
  const over = [[c.increases, 'above baseline'], [c.gated, 'past a gate']].filter(([n]) => n).map(([n, words]) => `${n} ${words}`).join(', ');
  if (over || c.invalid) return [over || invalidTile(c), true];
  const lost = (v.classes ?? []).filter((k) => k.failed).map((k) => k.class);
  if (lost.length) return [`${lost.join(', ')}: not held, or not measured`, true];
  if (v.release && c.lowerable) return [`${c.lowerable} below baseline at a release`, true];
  if (c.missing) return [`${c.missing} enforced did not run${atRelease(v)}`, true];
  if (c.notInstalled) return [`${c.notInstalled} ${NOT_INSTALLED}`, true];
  if (c.didNotRun) return [`${c.didNotRun} did not run`, true];
  const states = [[c.runFailed, 'failed its run'], [c.unavailable, 'unavailable']].filter(([n]) => n).map(([n, words]) => `${n} ${words}`);
  if (states.length) return [states.join(', '), v.verdict === 'FAILED'];
  const notApplicable = c.notApplicable ? `${c.notApplicable} not applicable` : '';
  return [`${c.ok} ran, nothing new${notApplicable && `, ${notApplicable}`}`, false];
}

const MAX_RULES = 200;

/** The class matrix at the head of the static section (#2589); a class nothing measured is never drawn as the measured are. @param {Record<string, any>} v */
function classTable(v) {
  if (!v.classes) return '<p class="sub">By class: not read, the static stage left no record of its tools.</p>\n';
  const quiet = [CLASS_STATE.measured, CLASS_STATE.inapplicable, CLASS_STATE.mapped];
  const cell = (/** @type {string} */ html, bad = false) => (bad ? '<td class="bad">' : '<td>') + html + '</td>';
  const said = (t) => '<code>' + escape(t.tool) + '</code>' + escape(`${t.pin ? ` (pinned ${t.pin})` : ''}: ${t.said}`);
  const rows = v.classes.map((c) => [cell(escape(`${c.class}${entrySaid(c) ? ` (${entrySaid(c)})` : ''}`)), cell(escape(`${stateSaid(c)}${c.idle ? `, and its ${c.policy} holds nothing: ${c.idle}` : ''}${c.failed ? ', which fails the run' : ''}`), c.failed || !quiet.includes(c.state)), cell(c.tools.map(said).join('<br>') || escape(c.reason))].join(''));
  const head = ['class', 'state', 'measured by, or why not'].map((h) => cell('<b>' + h + '</b>')).join('');
  return '<h3>By class</h3>\n<table><tr>' + [head, ...rows].join('</tr><tr>') + '</tr></table>\n';
}

/** Each mutation result (#2604), its score only beside its own sample, its outcomes apart. @param {Record<string, any>} v */
function mutationTable(v) {
  const read = v.tools.filter((/** @type {any} */ t) => isProfile(t.metrics));
  if (!read.length) return '';
  const row = (/** @type {unknown[]} */ cells, tag = 'td') => '<tr>' + cells.map((c) => '<' + tag + '>' + escape(c) + '</' + tag + '>').join('') + '</tr>';
  const rows = read.map((/** @type {any} */ { tool, metrics: m }) => row([tool, SAMPLES[m.sample], scoreOf(m).why ?? `${scoreOf(m).score}%`, ...OUTCOMES.map((k) => m[k]), m.uncovered ?? '–']));
  const head = row(['tool', 'sample', 'score', ...OUTCOMES.map((k) => k.replace('_', ' ')), 'uncovered'], 'th');
  return '<h3>Mutation</h3>\n<table>' + [head, ...rows].join('') + '</table>\n<p class="sub">A score is caught / (caught + survived) of its own sample: one of the changed files, one of a night\'s share and one of the whole code are never compared.</p>\n';
}

function staticSection(s) {
  const v = s.staticAnalysis;
  if (!v) return '';
  const signed = (n) => (n > 0 ? `+${n}` : String(n));
  const num = (n) => (n == null ? '–' : escape(n));
  const statusCell = (t) => {
    if (t.state === 'invalid') return `<td class="bad">${escape(invalidText(t, 'baseline unreadable, which fails the run'))}</td>`;
    if (t.state === 'did not run' && t.notInstalled && !t.failed) return `<td class="bad">${escape(t.reason)}: a warning (${escape(MISSING_FAILS)})</td>`;
    if (t.state === 'did not run') return `<td class="bad">did not run${t.failed ? ', which fails the run' : ''}: ${escape(t.reason)}</td>`;
    if (t.state === 'not applicable') return `<td>not applicable: ${escape(t.reason)}</td>`;
    const own = t.state === 'failed' || t.state === 'unavailable';
    const moved = t.notComparable ? `; ${escape(t.notComparable)}` : '';
    if (t.failed && !own) return '<td class="bad">' + overText(t) + moved + '</td>';
    return `<td${t.failed ? ' class="bad"' : ''}>${escape(own ? stateText(t) : t.state)}${t.reason ? `: ${escape(t.reason)}` : ''}${moved}</td>`;
  };
  const described = (r) => {
    const lines = (r.descriptions ?? []).map((d) => (d.place ? `${d.place}: ${d.text}` : d.text));
    if (r.descriptionsCut) lines.push(`and ${r.descriptionsCut} more description${r.descriptionsCut === 1 ? '' : 's'}, past the tool's cap`);
    return lines.length ? `<pre>${escape(lines.join('\n'))}</pre>` : '';
  };
  /** A rule nobody holds is on no list of increases: its places no description names are said here (#2649). */
  const alsoAt = (r) => {
    if (r.held || !r.places) return '';
    const named = new Set((r.descriptions ?? []).map((d) => d.place));
    const where = placesOf({ places: r.places.filter((p) => !named.has(p)), newPlaces: [] });
    return where ? '<pre>' + escape(where.text) + '</pre>' : '';
  };
  const rows = v.tools
    .map(
      (t) =>
        `<tr><td><code>${escape(t.tool)}</code></td><td>${escape(t.mode ?? '?')}</td>${statusCell(t)}<td class="n">${t.seconds == null ? '–' : `${escape(t.seconds.toFixed(1))} s`}</td><td class="n">${num(t.total)}</td><td class="n">${num(t.held?.baseline)}</td><td class="n${t.failed ? ' bad' : ''}">${t.held ? escape(signed(t.held.delta)) : '–'}</td><td>${escape(t.version ?? '')}</td></tr>`
    )
    .join('');
  const increases = v.tools
    .flatMap((t) =>
      t.increases.map((r) => {
        const where = placesOf(r);
        return `<details open><summary><code>${escape(t.tool)} · ${escape(r.rule)}</code> ${escape(countSaid(r))}, ${escape(heldText(r))} (${escape(signed(r.delta))})</summary>${where ? `<pre>${escape(where.label)}:\n${escape(where.text)}</pre>` : ''}${described(r)}</details>`;
      })
    )
    .join('\n');
  const lowerable = v.tools
    .map((t) => ({ tool: t.tool, slack: t.slack ?? t.lowerable, fails: v.release && !t.slack, route: slackRoute(t, v.release) }))
    .filter((t) => t.slack.length)
    .map((t) => `<p${t.fails ? ' class="bad"' : ''}><code>${escape(t.tool)}</code>: ${t.fails ? 'a release into main leaves no slack, and ' : ''}the baseline can be lowered (${escape(t.slack.map((r) => `${r.rule} ${r.baseline} → ${r.count}`).join(', '))})${t.route.said}${t.route.command ? ': <code>' + escape(updateCommand(t.tool, s.run)) + '</code>' : ''}</p>`)
    .join('\n');
  const perRule = v.tools
    .filter((t) => t.state === 'ok' && (t.rules.length || Object.keys(t.metrics).length))
    .map((t) => {
      const metrics = Object.entries(t.metrics)
        .map(([name, value]) => `${escape(name)} ${escape(value)}`)
        .join(' · ');
      const ruleRows = t.rules
        .slice(0, MAX_RULES)
        .map(
          (r) =>
            `<tr><td><code>${escape(r.rule)}</code></td><td>${escape(r.severity ?? '')}</td><td class="n">${escape(r.count)}</td><td class="n">${r.baseline === null ? 'not held' : escape(r.baseline)}</td><td class="n${r.held && r.change === 'increase' ? ' bad' : ''}">${r.delta === null ? '' : escape(signed(r.delta))}</td></tr>`
        )
        .join('');
      const ruleNotes = t.rules
        .slice(0, MAX_RULES)
        .map((r) => ({ rule: r.rule, where: described(r) + alsoAt(r) }))
        .filter((r) => r.where)
        .map((r) => `<p><code>${escape(r.rule)}</code>, where:</p>${r.where}`)
        .join('');
      return `<details><summary><code>${escape(t.tool)}</code>: ${escape(t.rules.length)} rules${t.rules.length > MAX_RULES ? `, first ${MAX_RULES}` : ''}${metrics ? ` · ${metrics}` : ''}</summary><table><tr><td><b>rule</b></td><td><b>severity</b></td><td class="n"><b>found</b></td><td class="n"><b>baseline</b></td><td class="n"><b>change</b></td></tr>${ruleRows}</table>${ruleNotes}</details>`;
    })
    .join('\n');
  return `<h2>Static analysis</h2>
${classTable(v)}${mutationTable(v)}${v.noBaselines ? `<p>${escape(v.noBaselines)}: the product's tools are not run, and nothing of the product's is held.</p>\n` : ''}${v.tools.length ? `<table><tr><td><b>tool</b></td><td><b>mode</b></td><td><b>status</b></td><td class="n"><b>time</b></td><td class="n"><b>findings</b></td><td class="n"><b>baseline</b></td><td class="n"><b>change</b></td><td><b>version</b></td></tr>${rows}</table>` : '<p class="sub">No tool on this branch.</p>'}
${increases ? `${v.counts.gated ? '<p><b>Above the baseline or past a gate, which fails the run:</b></p>' : '<p><b>Above the baseline, which fails the run:</b></p>'}\n${increases}` : ''}
${lowerable}
${perRule}
<p class="sub">A tool in <code>enforce</code> fails the run when a rule's count is above its baseline in <code>rational-trains/ci/static/baseline/</code> (the product's code) or <code>rational-trains/ci/static/system-baseline/</code> (the system's own, the <code>rt-</code> tools). A tool that is off, in <code>report</code>, or not applicable fails nothing. One that did not run fails nothing in a car's run, and an enforced one fails a release into main, which does not open without every enforced tool's result; the release queue's run into a train branch needs that result too. A count below its baseline is lowered by the train's release, on the merged tree: a car's run fails on a baseline the car lowered. One not installed on the machine that ran it, and an enforced one that ran out of time or left no result, is a warning named on the first line, or fails the run under <code>RT_STATIC_MISSING=fail</code>.</p>`;
}

/** A lint or type check's tile: in words where it is absent or declared (#460), else ESLint's or tsc's counts. */
const checkTile = (c, label, text, counts) => (c?.present === false || c?.declared ? tile(label, text, c.present !== false && c.status !== 0) : tile(...counts));

function stageTiles(s) {
  return [
    s.tests?.from === 'lanes' ? laneTiles(s.tests) : unread(s.suite) ? tile('main suite', suiteText(s.suite, s.vitest.status, s.tests), s.suite.ran && s.vitest.status !== 0) : testTiles(s),
    tile('whole run', minSec(s.seconds)),
    checkTile(s.lint, 'lint', declaredText(s.lint), ['lint errors / warnings', `${s.lint.errors} / ${s.lint.warnings}`, s.lint.status !== 0]),
    tile('format', formatText(s.format), !!s.format?.present && s.format.status !== 0),
    checkTile(s.typecheck, 'type check', typesText(s.typecheck), ['type errors', s.typecheck?.errors ?? '–', s.typecheck?.status !== 0]),
    tile('source files type-checked', s.typeChecked ? `${s.typeChecked.checked} / ${s.typeChecked.total} · ${s.typeChecked.pct}%` : 'not counted'),
    s.typing ? tile('typing ratchet', ...typingTile(s.typing)) : '',
  ].join('\n');
}

const systemLaneTile = (label, l) => (l.skipped ? tile(label, SYSTEM_SKIPPED) : l.present ? tile(label, `${l.pass} pass · ${l.fail} fail`, l.status !== 0) : tile(label, 'not on this branch'));

function laneTilesOf(s) {
  return [
    systemLaneTile('reviewer lane', s.reviewer),
    systemLaneTile('runner lane', s.ci),
    s.systemSmoke ? `${tile('system smoke', smokeText(s.systemSmoke), s.systemSmoke.status !== 0)}\n${tile('copy integrity', copyText(s.copyIntegrity), !copyGreen(s.copyIntegrity))}` : '',
    `${s.staticAnalysis ? tile('static analysis', ...staticTile(s.staticAnalysis)) : tile('static analysis', 'not on this branch')}${(s.productLanes ?? []).map((l) => `\n${tile(`product lane ${l.name}`, productLaneText(l), laneFailed(l))}${l.junit?.unsupported ? `\n${tile(`tests with no file identity in lane ${l.name}`, l.junit.unsupported, true)}` : ''}`).join('')}`,
  ].join('\n');
}

const failureRow = (f, what) => `<details open><summary><code>${escape(f.file)}</code> ${what}</summary><pre>${escape(clip(f.message, MAX_MESSAGE))}</pre></details>`;

function resultSections(s) {
  const failureRows = s.failures
    .slice(0, MAX_FAILURES)
    .map((f) => failureRow(f, escape(f.name)))
    .join('\n');
  const brokenRows = s.brokenFiles.map((f) => failureRow(f, 'did not run')).join('\n');
  return [
    stoppedSection(s.unfinished),
    s.parts?.problems.length ? '<h2>The parts</h2><p class="bad">' + escape(`The merge of ${s.parts.count ?? '?'} parts is not this run's whole result, which fails the run:`) + '</p><pre>' + escape(s.parts.problems.join('\n')) + '</pre>' : '',
    suiteSection(s),
    s.failures.length ? `<h2>Failed tests (${s.failures.length}${s.failures.length > MAX_FAILURES ? `, first ${MAX_FAILURES}` : ''})</h2>\n${failureRows}` : '',
    s.brokenFiles.length ? `<h2>Test files that did not run (${s.brokenFiles.length})</h2>\n${brokenRows}` : '',
    s.lint.present !== false && (s.lint.status !== 0 || s.lint.warnings) ? `<h2>Lint</h2><pre>${escape(s.lintTail)}</pre>` : '',
    formatSection(s),
    s.typecheck?.present !== false && s.typecheck?.status !== 0 ? `<h2>Type check</h2><pre>${escape(s.typecheckTail || 'tsc wrote no output and reported no status: the lane did not run.')}</pre>` : '',
    typingSection(s),
    systemSection(s),
    staticSection(s),
  ].join('\n');
}

/** The report page for a summary. Every value from a run is escaped. */
export function renderReport(s) {
  const title = shownName('tests', { ...namesOf(config), deployment: s.deployment ?? null, ...(s.systemName ? { name: s.systemName } : {}) });
  const buildUrl = s.buildId ? `https://console.cloud.google.com/cloud-build/builds;region=${config().region}/${s.buildId}?project=${config().project}` : null;
  const runFile = (name) => (s.run ? runFileUrl(s.run, name) : null);
  const ok = s.verdict === 'PASSED';
  const meta = [
    ['Label', s.label],
    ['Branch', s.branch],
    ['Commit', s.commit],
    ['Version', s.version],
    ['Build', s.buildId],
    ['Machine', s.machine],
    ['Product facts', s.productFacts],
    ['RT_GATES', s.gates],
    ['Static adapters', s.staticAnalysis?.adapters && `${s.staticAnalysis.adapters.folder} at ${s.staticAnalysis.adapters.revision ?? 'the working tree'}, ${s.staticAnalysis.adapters.digest ?? 'no digest'}`],
  ].filter(([, v]) => v);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)} ${escape(s.verdict.toLowerCase())}</title>
<style>
:root { --bg:#fbfaf7; --fg:#1d1b18; --muted:#6b665e; --line:#e4e0d8; --ok:#1f7a4d; --warn:#8a5a00; --bad:#b3261e; --card:#fff; }
@media (prefers-color-scheme: dark) { :root { --bg:#141311; --fg:#ece8e1; --muted:#a39d93; --line:#2e2b27; --ok:#5cc38f; --warn:#e0b04f; --bad:#f2867d; --card:#1c1a17; } }
* { box-sizing: border-box; }
body { margin:0; background:var(--bg); color:var(--fg); font:15px/1.5 system-ui, -apple-system, Segoe UI, sans-serif; }
main { max-width: 960px; margin: 0 auto; padding: 24px 16px 48px; }
h1 { font-size: 22px; margin: 0 0 4px; } h1 .verdict { color: var(${ok ? '--ok' : '--bad'}); }
h2 { font-size: 16px; margin: 28px 0 8px; } h3 { font-size: 14px; margin: 12px 0 4px; }
.sub, .l { color: var(--muted); font-size: 13px; }
.tiles { display:grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 8px; margin-top: 16px; }
.tile { background:var(--card); border:1px solid var(--line); border-radius:8px; padding:10px 12px; }
.tile .v { font-size: 20px; font-weight: 600; font-variant-numeric: tabular-nums; } .tile.bad .v { color: var(--bad); } .tile.warn .v { color: var(--warn); }
table { border-collapse: collapse; width: 100%; font-variant-numeric: tabular-nums; }
td { border-bottom: 1px solid var(--line); padding: 4px 8px 4px 0; vertical-align: top; } td.n { text-align: right; white-space: nowrap; } td.bad, p.bad { color: var(--bad); }
code { font: 13px ui-monospace, SFMono-Regular, Menlo, monospace; overflow-wrap: anywhere; }
pre { background:var(--card); border:1px solid var(--line); border-radius:6px; padding:10px; overflow-x:auto; font:12px/1.45 ui-monospace, Menlo, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
details { margin: 6px 0; } summary { cursor: pointer; }
a { color: inherit; }
</style></head><body><main>
<h1>${escape(title)}: <span class="verdict">${escape(s.verdict)}</span></h1>
<div class="sub">${meta.map(([k, v]) => `${escape(k)} <code>${escape(v)}</code>`).join(' · ')}</div>${scopeText(s) ? `\n<p><b>Tests: ${escape(scopeText(s))}</b></p>` : ''}${s.cpu ? '\n<p>CPU: ' + escape(cpuText(s.cpu)) + '</p>' : ''}
<div class="tiles">
${stageTiles(s)}
${laneTilesOf(s)}
</div>
${resultSections(s)}
${coverageSection(s, runFile)}
<h2>Slowest test files</h2>
<table>${s.slowest.map((f) => `<tr><td><code>${escape(f.file)}</code></td><td class="n">${escape(f.seconds)} s</td></tr>`).join('')}</table>
<h2>Everything else</h2>
<p class="sub">${[
    buildUrl && `<a href="${escape(buildUrl)}">Build and its full log</a>`,
    ...['vitest.txt', 'lint.txt', 'format.txt', 'typecheck.txt', 'reviewer.txt', 'ci.txt', ...(s.systemSmoke ? ['smoke.txt', 'copy.txt'] : []), ...(s.productLanes ?? []).map((l) => `lane-${l.name}.txt`), 'static.txt', 'static-verdict.json', 'summary.json', ...(s.cpu ? ['cpu.tsv', 'cpu-marks.tsv'] : [])].map((n) => runFile(n) && `<a href="${escape(runFile(n))}">${n}</a>`),
  ]
    .filter(Boolean)
    .join(' · ')}</p>
</main></body></html>
`;
}

/**
 * Writes a run's report.html, summary.json, static-verdict.json and its status, the only place a passing one is written: after
 * every lane was read. Returns the short summary. `options` as summarise's.
 * @param {string} dir @param {Record<string, string | undefined>} [env] @param {Record<string, any>} [options]
 */
export function writeReport(dir, env = process.env, options = { gates: productFact('gates') }) {
  const summary = summarise(dir, env, options);
  fs.writeFileSync(path.join(dir, 'report.html'), renderReport(summary));
  const { lintTail, typecheckTail, ...rest } = summary;
  // The per-directory figures and every rule's count stay in the report and BigQuery (coverage_dirs, static_findings).
  const { coverageDirs, coverageNotLoaded, staticAnalysis, ...kept } = rest;
  fs.writeFileSync(path.join(dir, 'static-verdict.json'), JSON.stringify(withoutPlaces(staticAnalysis), null, 2));
  // The first MAX_FORMAT_FILES of each kind, and how many in all; format.txt has every one.
  const { tail: _formatTail, files: formatFiles, unparsed, ...formatRest } = kept.format;
  const format = { ...formatRest, count: (formatFiles?.length ?? 0) + unparsed.length, files: formatFiles?.slice(0, MAX_FORMAT_FILES) ?? null, unparsed: unparsed.slice(0, MAX_FORMAT_FILES) };
  const short = { ...kept, format, staticAnalysis: brief(staticAnalysis), typing: typingBrief(kept.typing), failures: kept.failures.slice(0, 20).map(({ file, name, timedOut }) => ({ file, name, ...(timedOut ? { timedOut } : {}) })), brokenFiles: kept.brokenFiles.map(({ file }) => file) };
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(short, null, 2));
  fs.writeFileSync(path.join(dir, 'status'), summary.verdict === 'PASSED' ? '0\n' : '1\n');
  return short;
}

if (isMain(import.meta.url) && process.argv[2] === '--type-checked') {
  process.stdout.write(typeCheckedText(typeCheckedShare(process.argv[3])) + '\n');
} else if (isMain(import.meta.url) && process.argv[2] === '--format') {
  const dir = process.argv[3];
  process.stdout.write(formatText(appStagesOf(dir, { FORMAT_STATUS: readText(path.join(dir, 'format.status')) }).format) + '\n');
} else if (isMain(import.meta.url) && process.argv[2] === '--label-of') {
  process.stdout.write(labelOf(process.argv[3]));
} else if (isMain(import.meta.url) && process.argv[2] === '--print') {
  process.stdout.write(summaryLines(JSON.parse(fs.readFileSync(0, 'utf8'))).join('\n') + '\n');
} else if (isMain(import.meta.url)) {
  process.stdout.write(JSON.stringify(writeReport(process.argv[2])) + '\n');
}
