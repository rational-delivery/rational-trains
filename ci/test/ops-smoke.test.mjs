// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { folderTransport, inbox } from '../../lib/inbox.mjs';
import { openDatabase } from '../../lib/sqlite.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { insertRows, readyJournal } from '../../quality/sqlite-journal.mjs';
import { lanesFile } from '../../train/beat-file.mjs';
import { allViews } from '../../train/ops/core/model.mjs';
import { refresh } from '../../train/ops/core/refresh.mjs';
import { mcpClient } from '../../train/ops/node/mcp-client.mjs';
import { readInbox, writeSnapshot } from '../../train/snapshot.mjs';
import { sourceAnswer } from './fixtures/gh-answers.mjs';

const ROOT = systemRoot();
const FIXTURES = path.join(ROOT, 'ci', 'test', 'fixtures');
const REAL_HOME = os.userInfo().homedir;
const LIMIT = 100_000;
const NOW = '2026-11-10T12:00:00.000Z';
const TRAIN = 900;
const QUALITY_TOOLS = ['scorecard', 'compute_costs', 'tests_trend', 'coverage', 'flaky_files', 'slowest_files', 'static_analysers'];
const tmp = (/** @type {string} */ name) => fs.mkdtempSync(path.join(os.tmpdir(), `ops-smoke-${name}-`));
const outsideHome = (/** @type {string} */ p) => {
  const rel = path.relative(fs.realpathSync(REAL_HOME), fs.realpathSync(p));
  return rel.startsWith('..') || path.isAbsolute(rel);
};

const HOME = tmp('home');
const STATE = path.join(HOME, '.rational-trains');
const PRODUCT = tmp('product');
const BOX = tmp('inbox');
const BIN = tmp('bin');
const MADE = [HOME, PRODUCT, BOX, BIN];
for (const dir of MADE) assert.ok(outsideHome(dir), `#1348: every folder this smoke writes or removes is a temp one, never under ${REAL_HOME}: ${dir}`);
// Inherited by every child below: this file's HOME, the SQLite journal, and no tmux of this machine asked.
Object.assign(process.env, { HOME, RT_GCP_PROJECT: 'none', DISPATCH_TMUX: path.join(BIN, 'no-tmux') });

const withRepo = (/** @type {Record<string, any[]>} */ tables) => Object.fromEntries(Object.entries(tables).map(([t, rows]) => [t, rows.map((r) => ({ ...r, repo: REPO }))]));
const ago = (/** @type {number} */ h) => new Date(Date.now() - h * 3600e3).toISOString();
const testRun = (/** @type {string} */ run_id, /** @type {number} */ h, more = {}) => ({ run_id, recorded_at: ago(h), source: 'fixture', started_at: ago(h), verdict: 'PASSED', from_summary: false, branch: 'main', commit: 'c1', vitest_seconds: 100, wall_seconds: 200, tests_total: 10, cost_usd: 0.5, ...more });
const testFile = (/** @type {string} */ run_id, /** @type {number} */ h, /** @type {string} */ status) => ({ run_id, path: 'a.test.mjs', recorded_at: ago(h), source: 'fixture', started_at: ago(h), commit: 'c1', status, seconds: 3, tests: 3 });
const BASE = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'status-source', 'journal.json'), 'utf8'));
const JOURNAL = withRepo({
  ...BASE,
  test_runs: [...BASE.test_runs, testRun('main-1', 6), testRun('main-2', 5, { verdict: 'FAILED', tests_failed: 1 }), testRun('nightly-1', 3, { coverage_build: true, coverage_lines_pct: 80, label: 'nightly' })],
  test_files: [testFile('main-1', 6, 'passed'), testFile('main-2', 5, 'failed')],
  coverage_dirs: [{ run_id: 'nightly-1', dir: 'lib', recorded_at: ago(3), source: 'fixture', started_at: ago(3), files: 4, lines_pct: 70 }],
  static_findings: [{ run_id: 's1', tool: 'eslint', kind: 'tool', rule: '(tool)', recorded_at: ago(2), source: 'build', started_at: ago(2), commit: 'c1', branch: 'main', mode: 'enforce', status: 'ok' }],
  findings: [{ pr: 1902, head: 'b'.repeat(40), finding_id: 'S1', recorded_at: NOW, source: 'car-report', round: 1, reviewer: 'sonnet', kind: 'kept', severity: 'P2', place: 'a.mjs:3', verdict: 'real', overlap_ids: [] }],
  notifications: [{ notification_id: 'dispatch:report:900:a', recorded_at: NOW, source: 'dispatch', kind: 'report', severity: 'action', train_issue: TRAIN, text: '#900 a report', pushed: true }],
});
const TODO = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'ops', 'raw.json'), 'utf8')).todo;

async function deployment() {
  fs.mkdirSync(path.join(PRODUCT, '.git'));
  for (const part of ['lib', 'quality', 'train', path.join('cloud-reviewer', 'lib'), 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(ROOT, part), path.join(PRODUCT, 'rational-trains', part), { recursive: true });
  fs.cpSync(path.join(FIXTURES, 'status-source', 'inbox'), BOX, { recursive: true });
  fs.mkdirSync(STATE, { recursive: true });
  fs.writeFileSync(lanesFile(TRAIN, STATE), JSON.stringify({ 1: 903 }));
  fs.writeFileSync(path.join(STATE, 'usage-cache.json'), JSON.stringify({ read_at: Date.parse(NOW) / 1000 - 60, five_hour: { left: 70, resets_at: new Date(Date.now() + 2 * 3_600_000).toISOString() }, seven_day: { left: 55, resets_at: new Date(Date.now() + 4 * 86_400_000).toISOString() } }));
  const fx = fixtureJournal({ rows: JOURNAL });
  try {
    const out = await writeSnapshot({ by: 'heartbeat', train: TRAIN, dir: STATE, env: { RT_INBOX: 'folder:/nowhere' }, send: () => true, warn: (l) => assert.fail(l), queryImpl: (sql) => Promise.resolve(fx.query(sql)), now: () => new Date(NOW), versionsImpl: () => null, closeoutImpl: () => null, cfg: () => ({ repo: REPO, deployment: null }), labelImpl: () => null, inboxImpl: () => readInbox({ box: () => inbox(folderTransport(BOX)) }) });
    assert.equal(out.local, path.join(STATE, 'snapshot.json'));
  } finally {
    fx.close();
  }
  const db = openDatabase(path.join(STATE, 'journal.db'));
  readyJournal(db);
  let n = 0;
  for (const [table, rows] of Object.entries(JOURNAL)) insertRows(table, rows, { idOf: () => String((n += 1)), db });
  db.close();
  fs.writeFileSync(path.join(BIN, 'gh'), `#!${process.execPath}\nconst [, at] = process.argv.slice(2);\nif (at.startsWith('/user/starred/')) process.exit(0);\nprocess.stdout.write(at.startsWith('repos/') ? ${JSON.stringify(sourceAnswer())} : ${JSON.stringify(JSON.stringify({ data: { repository: { discussion: TODO.data } } }))});\n`, { mode: 0o755 });
}

/** @param {any} v */
const filled = (v) => v != null && (Array.isArray(v) ? v.length > 0 : typeof v !== 'object' || (Object.keys(v).length > 0 && v.ok !== false && !v.error));
const unfilled = (/** @type {Record<string, any>} */ views) => Object.keys(views).filter((k) => !filled(views[k]));

/** @param {Record<string, any>} views */
const oversize = (views) => Object.entries(views).flatMap(([k, v]) => (['details', 'quality_detail'].includes(k) ? Object.entries(v).map(([n, d]) => [`${k} #${n}`, JSON.stringify(d).length]) : [[k, JSON.stringify(v).length]])).filter(([, n]) => Number(n) >= LIMIT);

/** @param {import('node:child_process').ChildProcess} child @returns {Promise<string>} */
const started = (child) => new Promise((resolve, reject) => {
  let out = '';
  const timer = setTimeout(() => reject(new Error(`no address in 30 s: ${out}`)), 30_000);
  const said = (/** @type {Buffer} */ d) => {
    out += d;
    const m = /Factory Center on (http:\/\/127\.0\.0\.1:\d+\/)/.exec(out);
    if (m) {
      clearTimeout(timer);
      resolve(m[1]);
    }
  };
  child.stdout?.on('data', said);
  child.stderr?.on('data', said);
  child.on('exit', (code) => reject(new Error(`exited ${code}: ${out}`)));
});

/** @param {string} at @param {string} html */
async function modulesServed(at, html) {
  const specs = (/** @type {string} */ text) => [...text.matchAll(/^import [^;]*? from '([^']+\.mjs)';$/gm)].map((m) => m[1]);
  /** @type {Map<string, number>} */
  const seen = new Map();
  const queue = specs(html).map((s) => new URL(s, at).href);
  while (queue.length) {
    const url = /** @type {string} */ (queue.shift());
    if (seen.has(url.slice(at.length))) continue;
    const r = await fetch(url);
    seen.set(url.slice(at.length), r.status);
    if (r.ok) queue.push(...specs(await r.text()).map((s) => new URL(s, url).href));
  }
  return Object.fromEntries(seen);
}

// protects: a deployment whose journal and snapshot reach the status MCP but not the Factory Center's views, its page or a mod's 100,000 characters (#1284)
test('#1284 a deployment through the status MCP to the Factory Center: every tool answers, every view filled, under 100 KB, and served by the page', { timeout: 180_000 }, async () => {
  /** @type {import('node:child_process').ChildProcess | null} */
  let server = null;
  try {
    await deployment();
    /** @type {Record<string, any>} */
    const answers = {};
    const client = mcpClient({ product: PRODUCT, server: path.join(PRODUCT, 'rational-trains', 'train', 'status', 'mcp-server.mjs'), timeoutMs: 60_000 });
    let raw;
    try {
      raw = await refresh(async (name, args) => (answers[name] ??= await client.call(name, args)), null, { mode: 'full', todo: TODO });
      raw.star = { state: 'none', error: null, repo: 'omicron-soft/rational-trains', read_at: new Date().toISOString() };
    } finally {
      client.stop();
    }
    assert.deepEqual(Object.entries(answers).filter(([, r]) => !r.ok).map(([name, r]) => `${name}: ${r.error}`), [], 'every tool the refresh asks answers');
    assert.deepEqual(['status', 'health', 'notifications', 'train_figures', 'findings', ...QUALITY_TOOLS].filter((name) => !answers[name]), [], 'the refresh asks each');
    const { status, health, notifications, findings } = Object.fromEntries(Object.entries(answers).map(([k, r]) => [k, r.data]));
    assert.deepEqual(status.status.trains.map((/** @type {any} */ t) => [t.train, t.cars.map((/** @type {any} */ c) => [c.car, c.state])]), [[TRAIN, [[901, 'merged'], [902, 'blocked'], [903, 'working']]]]);
    assert.equal(status.snapshot.file, path.join(STATE, 'snapshot.json'), "the deployment's own snapshot, under this file's HOME");
    assert.ok(health.checked.some((/** @type {any} */ c) => c.signal === 'journal' && c.ok === true), JSON.stringify(health.checked));
    assert.deepEqual(notifications.notifications.map((/** @type {any} */ x) => x.notification_id), ['dispatch:report:900:a']);
    assert.deepEqual(findings.findings.map((/** @type {any} */ f) => [f.car_issue, f.finding_id]), [[902, 'S1']]);
    assert.deepEqual([answers.tests_trend.data.journal.store, answers.slowest_files.data.files.length, answers.coverage.data.builds.length], ['sqlite', 1, 1]);

    const views = allViews(raw);
    assert.deepEqual(unfilled(views), [], 'every view is filled');
    assert.deepEqual(oversize(views), [], 'each view under 100 KB');
    assert.deepEqual([Object.keys(views.details), Object.keys(views.quality_detail), views.usage.five.left_pct], [[String(TRAIN)], [String(TRAIN)], 70]);

    server = spawn(process.execPath, [path.join(PRODUCT, 'rational-trains', 'train', 'ops', 'server.mjs'), '--product', PRODUCT, '--port', '0'], { env: { ...process.env, PATH: `${BIN}${path.delimiter}${process.env.PATH}`, RT_TODO_LIST: 'https://github.com/example-owner/example-repo/discussions/7' }, stdio: ['ignore', 'pipe', 'pipe'] });
    const at = await started(server);
    const page = await fetch(at);
    const html = await page.text();
    assert.deepEqual([page.status, /<title>Factory Center<\/title>/.test(html)], [200, true]);
    assert.doesNotMatch(html, /(['"`])\/(?:core\/|events|refresh|train-quality|view\.json)/, '#1416: every URL the page asks for is relative, so it works under the hub\'s /d/<deployment>/');
    const modules = await modulesServed(at, html);
    assert.ok('core/diff.mjs' in modules, JSON.stringify(modules));
    assert.deepEqual(Object.entries(modules).filter(([, code]) => code !== 200), [], 'every module the page loads is served');
    assert.equal((await fetch(`${at}refresh?mode=full`, { method: 'POST' })).status, 202);
    let served = null;
    for (let i = 0; i < 600 && !(served?.refresh?.mode === 'journal' && !unfilled(served.views).length); i += 1) {
      await new Promise((res) => setTimeout(res, 100));
      const r = await fetch(`${at}view.json`);
      served = r.status === 200 ? await r.json() : null;
    }
    assert.equal(served?.refresh?.mode, 'journal', 'the journal read the page asked for is published');
    assert.deepEqual(Object.keys(served.views).sort(), Object.keys(views).sort());
    assert.deepEqual(unfilled(served.views), [], 'every view the page reads is filled');
    assert.deepEqual(oversize(served.views), [], 'each view served under 100 KB');
    assert.deepEqual([served.views.line.running.map((/** @type {any} */ t) => t.n), served.views.todo.ok, served.views.usage.five.left_pct], [[TRAIN], true, 70]);
    assert.match(String(served.views.line.meta.system_urls.glossary), /\/docs\/glossary\.md$/, "#2924: the hub gives the page the words' address");
    assert.deepEqual(fs.readdirSync(PRODUCT).sort(), ['.git', 'rational-trains'], 'nothing written into the product');
    assert.ok(fs.existsSync(path.join(STATE, 'ops-center.json')), "its record in this file's state folder");
    assert.deepEqual(((t) => [t.source, t.state, t.data.url])(JSON.parse(fs.readFileSync(path.join(STATE, 'ops-center.json'), 'utf8')).todo), ['the status MCP (todo)', 'listed', TODO.data.url], "#1298: the Discussion read through the status MCP's todo, never beside it");
  } finally {
    server?.kill();
    for (const dir of MADE) {
      assert.ok(outsideHome(dir), dir);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});
