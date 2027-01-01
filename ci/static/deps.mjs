// Dependabot's open alerts and the packages behind their latest release, as counts, never a gate (deps.md has the rules).
// A half that did not count writes no rule at all, never a 0; the token goes into one request header and nowhere else.
//   node rational-trains/ci/static/deps.mjs --before-tests <file>   (run-tests.sh, with the token, before the tests: #1420)
import fs from 'node:fs';
import path from 'node:path';

import { isMain } from '../../lib/main.mjs';
import { hostFor } from '../../lib/code-host/hosts.mjs';
import { errorCode } from '../../lib/files.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { managerOf } from '../runner-tag.mjs';
import { LOCKFILES } from './osv.mjs';

const { alerts: HOST_ALERTS } = hostFor({ settings: loadSettings });
export const { API, nextPage, urgentAdvisories } = HOST_ALERTS ?? {};

/** A product with no lockfile has no packages to count: not applicable. */
export const FROM_ROOT = [Object.values(LOCKFILES)];
/** @public the analysis classes it serves (#2589): run.mjs and declare.mjs read it through import(), which knip cannot follow */
export const CLASSES = Object.freeze([{ class: 'dependency-hygiene', metric: 'outdated-major', unit: 'packages', direction: 'lower' }]);

/** Why no baseline may enforce it: run.mjs refuses to run it under enforce, and the ratchet fails that baseline. */
export const REPORT_ONLY = 'deps is telemetry, never a gate (#1756): an old version is not a defect, and OSV already gates the vulnerabilities';
/** Why the check before an upload (local.mjs) does not run it. */
export const NOT_LOCAL = 'it asks GitHub and the package registry over the network and holds nothing: the cloud run counts it';
const SEVERITIES = Object.freeze(['critical', 'high', 'medium', 'low']);
const UNRATED = 'dependabot-unrated';
const LAGS = Object.freeze(['major', 'minor', 'patch']);
/** The Dependabot half run-tests.sh reads before the tests, in the run's report folder: the stage never holds the token. */
export const BEFORE_TESTS = 'dependabot.json';
const BEFORE_TESTS_MS = 60_000;
/** A run's own half is minutes old; one older than this is a past run's, left in a reused folder (#1462). */
export const BEFORE_TESTS_MAX_AGE_MS = 60 * 60_000;

const SEMVER = /^(\d+)\.(\d+)\.(\d+)/;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Dependabot's open alerts as findings, one per alert (its package as the place) and a 0 for each severity and unrated.
 * @returns {Promise<{ findings?: object[], skipped?: string }>}
 */
export async function dependabot(ctx, options = {}) {
  if (!HOST_ALERTS) return { skipped: 'not applicable: the code host keeps no alerts on dependencies' };
  const { alerts, skipped } = await HOST_ALERTS.openAlerts(ctx, options);
  if (!alerts) return { skipped };
  /** @type {object[]} */
  const found = alerts.map((alert) => {
    const [severity, name] = [HOST_ALERTS.severityOf(alert), HOST_ALERTS.packageOf(alert)];
    return { rule: SEVERITIES.includes(severity) ? `dependabot-${severity}` : UNRATED, severity: severity || null, ...(name ? { file: name } : {}) };
  });
  return { findings: [...SEVERITIES.map((s) => ({ rule: `dependabot-${s}`, severity: s, count: 0 })), { rule: UNRATED, count: 0 }, ...found] };
}

/**
 * The Dependabot half by the environment's token alone, never `gh`'s, within `ms`, written to `out` for the stage.
 * @param {string} out @param {{ env?: Record<string, string | undefined>, fetch?: typeof globalThis.fetch, ms?: number }} [options]
 */
export async function beforeTests(out, { env = process.env, fetch = globalThis.fetch, ms = BEFORE_TESTS_MS } = {}) {
  const noGh = { exec: async () => ({ code: 1, stdout: '', stderr: '' }) };
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ skipped: `did not run: GitHub did not answer within ${ms / 1000} s` }), ms);
  });
  const half = await Promise.race([dependabot(noGh, { env, fetch }).catch((error) => ({ skipped: `did not run: the read before the tests failed (${errorCode(error)})` })), late]);
  clearTimeout(timer);
  fs.writeFileSync(out, `${JSON.stringify(half)}\n`);
  return half;
}

/** The half beforeTests wrote in `reportDir`, or null where it wrote none (no token in the run's environment) or a past run's is there. */
function readBefore(reportDir) {
  if (!reportDir) return null;
  const file = path.join(reportDir, BEFORE_TESTS);
  let half;
  try {
    if (Date.now() - fs.statSync(file).mtimeMs > BEFORE_TESTS_MAX_AGE_MS) return null;
    half = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    return error?.code === 'ENOENT' ? null : { skipped: `did not run: ${BEFORE_TESTS} cannot be read (${error instanceof SyntaxError ? 'not JSON' : errorCode(error)})` };
  }
  return Array.isArray(half?.findings) || typeof half?.skipped === 'string' ? half : { skipped: `did not run: ${BEFORE_TESTS} holds no half` };
}

/** How far a package is behind: major, minor or patch, or other (a pre-release, ahead of latest, a version that cannot be read). */
export function lagOf(entry) {
  const from = SEMVER.exec(String(entry?.current ?? '')) ?? SEMVER.exec(String(entry?.wanted ?? ''));
  const to = SEMVER.exec(String(entry?.latest ?? ''));
  if (!from || !to) return 'other';
  const at = [1, 2, 3].find((i) => Number(from[i]) !== Number(to[i]));
  return at && Number(to[at]) > Number(from[at]) ? LAGS[at - 1] : 'other';
}

/**
 * The packages behind their latest release as findings, one per package (its name as the place) and a 0 for each lag.
 * @returns {Promise<{ findings?: object[], skipped?: string }>}
 */
export async function outdated(ctx) {
  let manager;
  try {
    manager = managerOf(ctx.root);
  } catch (error) {
    return { skipped: `did not run: ${error.message}` };
  }
  const args = manager === 'pnpm' ? ['outdated', '--recursive', '--format', 'json', '--loglevel', 'error', '--config.fetch-retries=1'] : ['outdated', '--json'];
  let said;
  try {
    said = await ctx.exec(manager, args);
  } catch (error) {
    return { skipped: `did not run: ${error.message}` };
  }
  const { code, stdout, stderr } = said;
  if (code !== 0 && code !== 1) return { skipped: `did not run: ${manager} outdated exited ${code}` };
  const at = stdout.search(/^\{/m);
  let data = null;
  try {
    data = at === -1 ? null : JSON.parse(stdout.slice(at));
  } catch {
    // Not JSON: said below, with the error's code.
  }
  const failure = isObject(data?.error) ? data.error.code : /\b(ERR_PNPM_[A-Z_]+|E[A-Z]{3,15})\b/.exec(`${stdout}\n${stderr}`)?.[1];
  if (!isObject(data) || isObject(data.error)) return { skipped: `did not run: ${manager} outdated left no list${failure ? ` (${failure}: no registry?)` : ''}` };
  const entries = Object.entries(data);
  if ((code === 1) !== (entries.length > 0)) return { skipped: `did not run: ${manager} outdated exited ${code} and listed ${entries.length} packages: the two disagree` };
  const findings = LAGS.map((lag) => ({ rule: `outdated-${lag}`, count: 0 }));
  for (const [name, value] of entries) findings.push({ rule: `outdated-${lagOf(Array.isArray(value) ? value[0] : value)}`, file: name });
  return { findings };
}

export async function run(ctx, options = {}) {
  /** @type {[string, { findings?: object[], skipped?: string }][]} */
  const halves = [
    ['dependabot', readBefore(ctx.reportDir) ?? (await dependabot(ctx, options))],
    ['outdated', await outdated(ctx)],
  ];
  const skipped = halves.filter(([, half]) => half.skipped).map(([name, half]) => `${name} ${half.skipped}`);
  if (skipped.length === halves.length) throw new Error(skipped.join('; '));
  return { version: null, findings: halves.flatMap(([, half]) => half.findings ?? []), metrics: {}, reason: skipped.join('; ') || null };
}

if (isMain(import.meta.url)) {
  const [flag, out] = process.argv.slice(2);
  if (flag !== '--before-tests' || !out) {
    console.error('usage: node deps.mjs --before-tests <file>');
    process.exit(64);
  }
  beforeTests(out).then(() => process.exit(0));
}
