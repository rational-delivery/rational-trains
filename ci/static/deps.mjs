// Dependabot's open alerts and the packages behind their latest release, as counts, never a gate (deps.md has the rules).
// A half that did not count writes no rule at all, never a 0; the token goes into one request header and nowhere else.
//   node rational-trains/ci/static/deps.mjs --before-tests <file>   (run-tests.sh, with the token, before the tests: #1420)
import fs from 'node:fs';
import path from 'node:path';

import { isMain } from '../../cloud-reviewer/lib/main.mjs';
import { config } from '../../lib/config.mjs';
import { copyPrefix, inCopy } from '../../lib/system-root.mjs';
import { managerOf } from '../runner-tag.mjs';
import { LOCKFILES } from './osv.mjs';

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
export const API = 'https://api.github.com';
/** 100 alerts a page: more pages than this is a list that cannot be the repository's, and is not counted. */
const MAX_PAGES = 50;
/** The Dependabot half run-tests.sh reads before the tests, in the run's report folder: the stage never holds the token. */
export const BEFORE_TESTS = 'dependabot.json';
const BEFORE_TESTS_MS = 60_000;
/** A run's own half is minutes old; one older than this is a past run's, left in a reused folder (#1462). */
export const BEFORE_TESTS_MAX_AGE_MS = 60 * 60_000;

const SEMVER = /^(\d+)\.(\d+)\.(\d+)/;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** A network error's code (ENOTFOUND, ECONNREFUSED), never its message: a message can carry a URL or a header. */
const codeOf = (error) => [error?.cause?.code, error?.code].find((c) => typeof c === 'string' && /^[A-Z_]{3,40}$/.test(c)) ?? 'no code';

/** @param {{ exec: Function }} ctx @param {Record<string, string | undefined>} env @returns {Promise<string | null>} */
async function tokenOf(ctx, env) {
  const set = env.RT_GITHUB_ALERTS_TOKEN?.trim();
  if (set) return set;
  try {
    const said = await ctx.exec('gh', ['auth', 'token']);
    return said.code === 0 && said.stdout.trim() ? said.stdout.trim() : null;
  } catch {
    return null;
  }
}

/** The Link header's next page, only on GitHub's API: the token is never sent to another host. */
export function nextPage(link) {
  const next = /<([^>]+)>;\s*rel="next"/.exec(String(link ?? ''))?.[1];
  if (!next) return null;
  return new URL(next).origin === API ? next : null;
}

/**
 * Dependabot's open alerts over every page, the system's copy left out, or why they were not read.
 * @returns {Promise<{ alerts?: Record<string, any>[], skipped?: string }>}
 */
async function openAlerts(ctx, { env = process.env, fetch = globalThis.fetch, repo = `${config().repoOwner}/${config().repoName}`, copy = copyPrefix() } = {}) {
  const token = await tokenOf(ctx, env);
  if (!token) return { skipped: 'not applicable: no token (RT_GITHUB_ALERTS_TOKEN, or `gh auth token` on a developer machine)' };
  const alerts = [];
  let url = `${API}/repos/${repo}/dependabot/alerts?state=open&per_page=100`;
  for (let page = 0; url; page += 1) {
    if (page === MAX_PAGES) return { skipped: `did not run: more than ${MAX_PAGES} pages of alerts` };
    let res;
    try {
      res = await fetch(url, { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' } });
    } catch (error) {
      return { skipped: `did not run: GitHub could not be reached (${codeOf(error)})` };
    }
    if ([401, 403, 404].includes(res.status)) return { skipped: `not applicable: GitHub answered ${res.status} (the token cannot read Dependabot alerts, or they are off)` };
    if (!res.ok) return { skipped: `did not run: GitHub answered ${res.status}` };
    const list = await res.json().catch(() => null);
    if (!Array.isArray(list)) return { skipped: 'did not run: GitHub answered with no list of alerts' };
    alerts.push(...list.filter((alert) => !inCopy(String(alert?.dependency?.manifest_path ?? ''), copy)));
    url = nextPage(res.headers.get('link'));
  }
  return { alerts };
}

const severityOf = (alert) => String(alert?.security_advisory?.severity ?? '').toLowerCase();
const text = (value) => (typeof value === 'string' && value ? value : null);

/**
 * Dependabot's open alerts as findings, one per alert (its package as the place) and a 0 for each severity and unrated.
 * @returns {Promise<{ findings?: object[], skipped?: string }>}
 */
export async function dependabot(ctx, options = {}) {
  const { alerts, skipped } = await openAlerts(ctx, options);
  if (!alerts) return { skipped };
  /** @type {object[]} */
  const found = alerts.map((alert) => {
    const [severity, name] = [severityOf(alert), text(alert?.dependency?.package?.name)];
    return { rule: SEVERITIES.includes(severity) ? `dependabot-${severity}` : UNRATED, severity: severity || null, ...(name ? { file: name } : {}) };
  });
  return { findings: [...SEVERITIES.map((s) => ({ rule: `dependabot-${s}`, severity: s, count: 0 })), { rule: UNRATED, count: 0 }, ...found] };
}

/**
 * The open critical and high alerts, each package and advisory once: its vulnerable range and first patched version, null
 * where GitHub names none (#2608).
 * @returns {Promise<{ advisories?: { package: string, severity: string, id: string, range: string | null, fixed: string | null }[], skipped?: string }>}
 */
export async function urgentAdvisories(ctx, options = {}) {
  const { alerts, skipped } = await openAlerts(ctx, options);
  if (!alerts) return { skipped };
  const urgent = alerts.filter((alert) => ['critical', 'high'].includes(severityOf(alert)));
  const advisories = urgent.map((alert) => ({
    package: text(alert.dependency?.package?.name) ?? 'a package GitHub does not name',
    severity: severityOf(alert),
    id: text(alert.security_advisory?.ghsa_id) ?? 'no advisory id',
    range: text(alert.security_vulnerability?.vulnerable_version_range),
    fixed: text(alert.security_vulnerability?.first_patched_version?.identifier),
  }));
  return { advisories: [...new Map(advisories.map((a) => [`${a.package}\n${a.id}\n${a.range}`, a])).values()] };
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
  const half = await Promise.race([dependabot(noGh, { env, fetch }).catch((error) => ({ skipped: `did not run: the read before the tests failed (${codeOf(error)})` })), late]);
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
    return error?.code === 'ENOENT' ? null : { skipped: `did not run: ${BEFORE_TESTS} cannot be read (${error instanceof SyntaxError ? 'not JSON' : codeOf(error)})` };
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
