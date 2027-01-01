// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { API, dependabot, lagOf, nextPage, outdated, run } from '../static/deps.mjs';
import { localCheck } from '../static/local.mjs';
import { verdict } from '../static/ratchet.mjs';
import { runStage, shape } from '../static/run.mjs';
import { staticRows } from '../../quality/testRuns.mjs';
import { loadConfig, renderTemplate } from '../../lib/config.mjs';
import { renderBuild } from '../cloud-checkout.mjs';
import { NAMES_ENV } from '../../lib/test-names.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = productRoot();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const TOKEN = 'ghp_SECRET1756token';
const made = [];
const tmp = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

/** A stand-in fetch: `pages` by URL, each `{ status, body, link }`; records each call's URL and headers. */
function standIn(pages) {
  const calls = [];
  const fetch = async (url, { headers }) => {
    calls.push({ url, headers });
    const page = pages[url];
    if (page instanceof Error) throw page;
    return { status: page.status ?? 200, ok: (page.status ?? 200) < 300, json: async () => page.body, headers: { get: (name) => (name === 'link' ? (page.link ?? null) : null) } };
  };
  return { fetch, calls };
}
const alert = (severity, name) => ({ security_advisory: { severity }, dependency: { package: { name } } });
const FIRST = `${API}/repos/o/r/dependabot/alerts?state=open&per_page=100`;
const SECOND = `${API}/repositories/1/dependabot/alerts?after=x`;
const noGh = { exec: async () => ({ code: 1, stdout: '', stderr: '' }) };
const counts = (findings) => findings.reduce((out, f) => ({ ...out, [f.rule]: (out[f.rule] ?? 0) + (f.count ?? 1) }), {});

test('#1756 Dependabot: open alerts by severity over every page, the token to GitHub alone', async () => {
  const { fetch, calls } = standIn({
    [FIRST]: { body: [alert('high', 'vite'), alert('critical', 'axios')], link: `<${SECOND}>; rel="next", <${FIRST}>; rel="first"` },
    [SECOND]: { body: [alert('high', 'vite'), alert('', 'odd')], link: '<https://evil.example/steal>; rel="next"' },
  });
  const half = await dependabot(noGh, { env: { RT_GITHUB_ALERTS_TOKEN: ` ${TOKEN}\n` }, fetch, repo: 'o/r' });
  assert.deepEqual(counts(half.findings), { 'dependabot-critical': 1, 'dependabot-high': 2, 'dependabot-medium': 0, 'dependabot-low': 0, 'dependabot-unrated': 1 });
  assert.deepEqual(half.findings.filter((f) => f.file).map((f) => f.file), ['vite', 'axios', 'vite', 'odd']);
  assert.deepEqual(calls.map((c) => c.url), [FIRST, SECOND], 'the other host is never asked');
  assert.ok(calls.every((c) => c.headers.authorization === `Bearer ${TOKEN}`));
  assert.equal(nextPage('<http://api.github.com/x>; rel="next"'), null, 'not https');
  const gh = { exec: async (cmd, args) => ({ code: cmd === 'gh' && args.join(' ') === 'auth token' ? 0 : 1, stdout: `${TOKEN}\n`, stderr: '' }) };
  const viaGh = standIn({ [FIRST]: { body: [] } });
  assert.deepEqual(counts((await dependabot(gh, { env: {}, fetch: viaGh.fetch, repo: 'o/r' })).findings), { 'dependabot-critical': 0, 'dependabot-high': 0, 'dependabot-medium': 0, 'dependabot-low': 0, 'dependabot-unrated': 0 });
  assert.equal(viaGh.calls[0].headers.authorization, `Bearer ${TOKEN}`);
});

test('#1756 Dependabot: no token, a 403, a 500 and no network, never a 0', async () => {
  const env = { RT_GITHUB_ALERTS_TOKEN: TOKEN };
  const failing = new TypeError(`fetch failed for Bearer ${TOKEN}`, { cause: { code: 'ENOTFOUND', message: TOKEN } });
  const cases = [
    [noGh, {}, {}, /^not applicable: no token/],
    [{ exec: async () => Promise.reject(new Error('gh cannot be started')) }, {}, {}, /^not applicable: no token/],
    [noGh, env, { status: 403, body: { message: TOKEN } }, /^not applicable: GitHub answered 403/],
    [noGh, env, { status: 500, body: TOKEN }, /^did not run: GitHub answered 500$/],
    [noGh, env, { body: { message: TOKEN } }, /^did not run: GitHub answered with no list/],
    [noGh, env, failing, /^did not run: GitHub could not be reached \(ENOTFOUND\)$/],
  ];
  for (const [ctx, environment, page, want] of cases) {
    const half = await dependabot(ctx, { env: environment, fetch: standIn({ [FIRST]: page }).fetch, repo: 'o/r' });
    assert.equal(half.findings, undefined);
    assert.match(half.skipped, want);
    assert.ok(!half.skipped.includes(TOKEN));
  }
});

const pnpmTree = () => {
  const dir = tmp('rt-1756-');
  fs.writeFileSync(path.join(dir, 'pnpm-lock.yaml'), '');
  return dir;
};
const said = (code, stdout, stderr = '') => ({ root: pnpmTree(), exec: async () => ({ code, stdout, stderr }) });

test('#1756 outdated: the packages behind by lag, and no registry is did not run', async () => {
  assert.deepEqual(['1.2.3>2.0.0', '1.2.3>1.4.0', '1.2.3>1.2.9', '2.0.0>1.9.9', '1.0.0-beta.1>1.0.0', 'x>1.0.0'].map((p) => lagOf({ current: p.split('>')[0], latest: p.split('>')[1] })), ['major', 'minor', 'patch', 'other', 'other', 'other']);
  assert.equal(lagOf({ wanted: '3.1.0', latest: '4.0.0' }), 'major', 'the lockfile version when nothing is installed');
  const list = { react: { current: '18.2.0', latest: '19.1.0' }, vite: { current: '7.1.0', latest: '7.3.1' }, zod: [{ current: '3.1.0', latest: '3.1.4' }] };
  const half = await outdated(said(1, ` WARN  something\n${JSON.stringify(list)}\n`));
  assert.deepEqual(counts(half.findings), { 'outdated-major': 1, 'outdated-minor': 1, 'outdated-patch': 1 });
  assert.deepEqual(half.findings.filter((f) => f.file).map((f) => f.file), ['react', 'vite', 'zod']);
  assert.deepEqual(counts((await outdated(said(0, '{}\n'))).findings), { 'outdated-major': 0, 'outdated-minor': 0, 'outdated-patch': 0 });
  const npm = tmp('rt-1756-npm-');
  fs.writeFileSync(path.join(npm, 'package-lock.json'), '{}');
  const asked = [];
  await outdated({ root: npm, exec: async (cmd, args) => (asked.push([cmd, ...args].join(' ')), { code: 0, stdout: '{}', stderr: '' }) });
  assert.deepEqual(asked, ['npm outdated --json']);
  for (const [ctx, want] of [
    [said(1, ' ERR_PNPM_META_FETCH_FAIL  GET https://registry.npmjs.org/vite: failed\n'), /^did not run: pnpm outdated left no list \(ERR_PNPM_META_FETCH_FAIL: no registry\?\)$/],
    [{ root: npm, exec: async () => ({ code: 1, stdout: '{"error":{"code":"ENOTFOUND","summary":"x"}}', stderr: '' }) }, /^did not run: npm outdated left no list \(ENOTFOUND/],
    [said(1, '{}'), /exited 1 and listed 0 packages: the two disagree/],
    [said(0, JSON.stringify(list)), /exited 0 and listed 3 packages/],
    [said(137, ''), /^did not run: pnpm outdated exited 137$/],
    [{ root: tmp('rt-1756-none-'), exec: async () => assert.fail('nothing runs without a lockfile') }, /^did not run: the repository's root has no product adapter/],
  ]) {
    const out = await outdated(ctx);
    assert.equal(out.findings, undefined);
    assert.match(out.skipped, want);
  }
});

test('#1756 run: both halves, a reason for the one not counted, and the token in no output', async () => {
  const ctx = said(0, '{}');
  const options = { env: { RT_GITHUB_ALERTS_TOKEN: TOKEN }, repo: 'o/r' };
  const both = await run(ctx, { ...options, fetch: standIn({ [FIRST]: { body: [alert('low', 'a')] } }).fetch });
  assert.equal(both.reason, null);
  assert.equal(counts(both.findings)['dependabot-low'], 1);
  const refused = await run(ctx, { ...options, fetch: standIn({ [FIRST]: { status: 403, body: { message: TOKEN } } }).fetch });
  assert.match(refused.reason, /^dependabot not applicable: GitHub answered 403/);
  assert.deepEqual(Object.keys(shape(refused).rules), ['outdated-major', 'outdated-minor', 'outdated-patch'], 'no Dependabot rule, never a 0');
  const error = await run(said(1, ' ERR_PNPM_META_FETCH_FAIL x'), { ...options, fetch: standIn({ [FIRST]: new Error(TOKEN) }).fetch }).catch((e) => e);
  assert.match(error.message, /^dependabot did not run: GitHub could not be reached \(no code\); outdated did not run: pnpm outdated left no list/);
  for (const out of [both, refused, error.message]) assert.ok(!JSON.stringify(out).includes(TOKEN));
});

// protects: [1810-3b36f1] a week whose Dependabot alerts all had a severity reading NULL, "not measured", for dependabot_unrated
test('[1810-3b36f1] a counted Dependabot half writes a 0 row for dependabot-unrated, so query 18 sums its week to 0', async () => {
  const counted = await run(said(0, '{}'), { env: { RT_GITHUB_ALERTS_TOKEN: TOKEN }, repo: 'o/r', fetch: standIn({ [FIRST]: { body: [alert('high', 'vite')] } }).fetch });
  const dir = tmp('rt-1810-deps-');
  const [reportDir, baselineDir] = [path.join(dir, 'report'), path.join(dir, 'baseline')];
  fs.mkdirSync(path.join(reportDir, 'static'), { recursive: true });
  fs.mkdirSync(baselineDir);
  fs.writeFileSync(path.join(reportDir, 'static', 'deps.json'), JSON.stringify({ tool: 'deps', status: 'ok', seconds: 1, ...shape(counted) }));
  fs.writeFileSync(path.join(baselineDir, 'deps.json'), JSON.stringify({ tool: 'deps', mode: 'report', rules: {} }));
  const rows = staticRows(verdict({ reportDir, baselineDir }), { runId: '2026-11-30T00-00-00Z_x' });
  const summed = (rule) => rows.filter((r) => r.kind === 'rule' && r.rule === rule).reduce((n, r) => (n ?? 0) + r.count, null);
  assert.deepEqual([summed('dependabot-unrated'), summed('dependabot-high'), summed('dependabot-low')], [0, 1, 0]);
  assert.ok(read(`${systemPrefix()}report/queries.sql`).includes("SUM(IF(d.rule = 'dependabot-unrated', d.count, NULL)) dependabot_unrated"));
});

function stage(mode, declares) {
  const dir = tmp('rt-1756-stage-');
  const staticDir = path.join(dir, 'static');
  const baselineDir = path.join(staticDir, 'baseline');
  fs.mkdirSync(baselineDir, { recursive: true });
  fs.writeFileSync(path.join(staticDir, 'tele.mjs'), `${declares}\nexport async function run() { return { version: null, findings: [{ rule: 'kept', file: 'left-pad' }, { rule: 'zero', count: 0 }], reason: 'one half not applicable: no token' }; }\n`);
  fs.writeFileSync(path.join(baselineDir, 'tele.json'), JSON.stringify({ tool: 'tele', mode, rules: {} }));
  return { dir, staticDir, baselineDir, reportDir: path.join(dir, 'report') };
}
const DECLARES = "export const REPORT_ONLY = 'telemetry';\nexport const NOT_LOCAL = 'the network';";

test('#1756 report-only: carried in report, refused under enforce, skipped before an upload', async () => {
  const lines = [];
  const report = stage('report', DECLARES);
  const [result] = await runStage({ root: report.dir, staticDir: report.staticDir, baselineDir: report.baselineDir, reportDir: report.reportDir, log: (l) => lines.push(l), changed: null });
  assert.deepEqual([result.status, result.reason, result.reportOnly, result.rules.kept.places], ['ok', 'one half not applicable: no token', 'telemetry', ['left-pad']]);
  assert.match(lines[0], /ok .*; one half not applicable: no token$/);
  const judged = verdict({ reportDir: report.reportDir, baselineDir: report.baselineDir });
  assert.equal(judged.verdict, 'PASSED');
  const rows = staticRows(judged, { runId: '2026-10-30T00-00-00Z_x' });
  assert.ok(rows.every((r) => r.reason === 'one half not applicable: no token'));
  assert.deepEqual(rows.filter((r) => r.kind === 'rule').map((r) => [r.rule, r.count]), [['kept', 1], ['zero', 0]]);
  assert.ok(!JSON.stringify(rows).includes('left-pad'), 'no package name in the journal');

  const enforced = stage('enforce', DECLARES);
  const [refused] = await runStage({ root: enforced.dir, staticDir: enforced.staticDir, baselineDir: enforced.baselineDir, reportDir: enforced.reportDir, log: () => {}, changed: null });
  assert.deepEqual([refused.status, refused.reason], ['did not run', 'its baseline enforces it, and it is report-only: telemetry']);
  const failed = verdict({ reportDir: enforced.reportDir, baselineDir: enforced.baselineDir });
  assert.deepEqual([failed.verdict, failed.tools[0].state], ['FAILED', 'invalid']);
  assert.match(failed.tools[0].reason, /report-only \(telemetry\)/);

  const local = await localCheck({ root: report.dir, staticDir: report.staticDir, baselineDir: report.baselineDir, concurrency: 1 });
  assert.deepEqual([local.verdict, local.skipped], ['NOT MEASURED', [{ tool: 'tele', reason: 'the network' }]]);
  const broken = stage('report', "export const REPORT_ONLY = '';");
  const [said] = await runStage({ root: broken.dir, staticDir: broken.staticDir, baselineDir: broken.baselineDir, reportDir: broken.reportDir, log: () => {}, changed: null });
  assert.match(said.reason, /sets REPORT_ONLY to something that is not a reason/);
  const deps = await import('../static/deps.mjs');
  assert.ok(deps.REPORT_ONLY && deps.NOT_LOCAL);
});

function testsBuild(appEnv, token) {
  const text = renderTemplate(read(`${systemPrefix()}ci/cloudbuild-tests.yaml`), loadConfig({ root: null, env: NAMES_ENV, probes: { metadata: () => null, gcloud: () => null, gitRemote: () => null } }));
  const dir = tmp('rt-1756-yaml-');
  fs.writeFileSync(path.join(dir, 'cloudbuild-tests.yaml'), text);
  const lines = read(`${systemPrefix()}ci/cloud-test.sh`).split('\n').filter((l) => /^if \[ "\$(app_env_secret|alerts_token)" = none \]/.test(l));
  assert.equal(lines.length, 3);
  const out = spawnSync('bash', ['-c', `set -euo pipefail\ntmp=${JSON.stringify(dir)}\napp_env_secret=${appEnv}\nalerts_token=${token}\n${lines.join('\n')}`], { encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  return fs.readFileSync(path.join(dir, 'cloudbuild-tests.yaml'), 'utf8');
}

test('#1756 the builds: the token fetched when its secret exists, the nightly by name alone', () => {
  assert.match(read(`${systemPrefix()}ci/cloud-test.sh`), /\nalerts_token=none\nif gcloud secrets describe ci-github-alerts-token --project "\$PROJECT" > \/dev\/null 2>&1; then alerts_token=ci-github-alerts-token; fi\n/);
  const both = testsBuild('rd-env', 'ci-github-alerts-token');
  assert.match(both, /secretEnv: # secrets\n {6}- APP_ENV # app-env\n {6}- RT_GITHUB_ALERTS_TOKEN # alerts-token\n/);
  assert.match(both, /secrets\/ci-github-alerts-token\/versions\/latest # alerts-token\n {6}env: RT_GITHUB_ALERTS_TOKEN # alerts-token\n/);
  const noToken = testsBuild('rd-env', 'none');
  assert.doesNotMatch(noToken, /ALERTS_TOKEN|alerts-token/);
  assert.match(noToken, /availableSecrets: # secrets\n {2}secretManager: # secrets\n/);
  const tokenOnly = testsBuild('none', 'ci-github-alerts-token');
  assert.match(tokenOnly, /secretEnv: # secrets\n {6}- RT_GITHUB_ALERTS_TOKEN # alerts-token\n {4}env:/);
  assert.match(tokenOnly, /availableSecrets: # secrets\n {2}secretManager: # secrets\n(?: {4}#[^\n]*\n)* {4}- versionName: [^\n]*ci-github-alerts-token[^\n]*\n {6}env: RT_GITHUB_ALERTS_TOKEN # alerts-token\nsubstitutions:/);
  assert.doesNotMatch(testsBuild('none', 'none'), /secretEnv|availableSecrets|secretManager/);

  const nightly = read(`${systemPrefix()}ci/coverage-daily-build.json`);
  assert.match(nightly, / -e RT_GITHUB_ALERTS_TOKEN -e /, 'by name: its value never on a command line');
  const daily = read(`${systemPrefix()}ci/coverage-daily.sh`);
  const drop = daily.split('\n').find((l) => l.trim().startsWith('node -e ') && l.includes('RT_GITHUB_ALERTS_TOKEN')).trim();
  const body = path.join(tmp('rt-1756-nightly-'), 'build.json');
  fs.writeFileSync(body, renderBuild(nightly, loadConfig({ root: null, env: NAMES_ENV })));
  const r = spawnSync('bash', ['-c', `set -euo pipefail\nbody=${JSON.stringify(body)}\n${drop}`], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const dropped = JSON.parse(fs.readFileSync(body, 'utf8'));
  assert.deepEqual(dropped.steps.find((s) => s.id === 'tests').secretEnv, ['APP_ENV', 'NTFY_TOPIC']);
  assert.deepEqual(dropped.availableSecrets.secretManager.map((s) => s.env), ['DEPLOY_KEY', 'APP_ENV', 'NTFY_TOPIC']);
});
