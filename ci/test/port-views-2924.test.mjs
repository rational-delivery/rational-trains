// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { listed, placesIn } from '../../lib/code-host/outside.mjs';
import { HOSTS, sourceRepo, templatesOf, webOf } from '../../lib/code-host/remotes.mjs';
import { config, renderTemplate } from '../../lib/config.mjs';
import { validateSnapshot } from '../../lib/status-schema.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { body } from '../../quality/check-views/fixture.mjs';
import { dryRunAll, selectFor } from '../../quality/check-views/queries.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { compareView } from '../../quality/check-views/unchanged.mjs';
import { readViews, withHostUrls } from '../../quality/host-url-projections.mjs';
import { planViews } from '../../quality/journal-install.mjs';
import { journalStatements, twins, viewsUnder } from '../../quality/sqlite-views.mjs';
import { build, gather } from '../../train/snapshot.mjs';
import { lineView } from '../../train/ops/core/model.mjs';
import { GLOSSARY_URL } from '../../train/ops/node/glossary.mjs';

const ROOT = systemRoot();
const PAGE = fs.readFileSync(path.join(ROOT, 'train/ops/index.html'), 'utf8');
const VIEWS = path.join(ROOT, 'quality/views');
const VIEW = 'quality/views/v_cars.sql';
const SHA = 'a'.repeat(40);

/** A host whose issue, change and commit addresses share neither an origin nor a form, and whose rows are read from the change's own address; it answers a NULL number with its front page. */
const OTHER = (() => {
  const issue = (/** @type {string} */ repo, /** @type {number | string} */ n) => `https://tickets.example/browse?item=${n}&of=${repo}`;
  const pr = (/** @type {string} */ repo, /** @type {number | string} */ n) => `https://review.example/c/${repo}/+/${n}`;
  const commit = (/** @type {string} */ repo, /** @type {string} */ sha) => `https://git.example/${repo}.git/show/${sha}.patch`;
  const repoIn = (/** @type {string} */ url) => `REGEXP_EXTRACT(${url}, '/c/([^+]+)/[+]/')`;
  const sql = (/** @type {string} */ text) => ({
    mine: (/** @type {string} */ url) => `STARTS_WITH(${url}, 'https://review.example/c/')`,
    issue: (/** @type {{ url: string }} */ { url }, /** @type {string} */ n) => `IFNULL(CONCAT('https://tickets.example/browse?item=', CAST(${n} AS ${text}), '&of=', ${repoIn(url)}), 'https://tickets.example/')`,
    commit: (/** @type {{ url: string }} */ { url }, /** @type {string} */ sha) => `CONCAT('https://git.example/', ${repoIn(url)}, '.git/show/', ${sha}, '.patch')`,
  });
  return { issue, pr, commit, templates: { issue: issue('o/r', '{n}'), pr: pr('o/r', '{n}'), commit: commit('o/r', '{sha}') }, sql: { bigquery: sql('STRING'), sqlite: sql('TEXT') } };
})();
const BOTH = [HOSTS.github, OTHER];

const car = (/** @type {number} */ pr, o = {}) => ({ pr, repo: 'o/r', source: 'fixture', recorded_at: '2026-12-30T09:00:00Z', car_issue: pr - 100, train_issue: 9000, merge_commit: SHA, url: `https://github.com/o/r/pull/${pr}`, ...o });
const CARS = [
  car(9801),
  car(9802, { url: OTHER.pr('team/app', 9802) }),
  car(9803, { url: null }),
  car(9804, { car_issue: null, train_issue: null, merge_commit: null }),
  car(9805, { url: OTHER.pr('team/app', 9805), car_issue: null, train_issue: null, merge_commit: null }),
  car(9806, { url: null, repo: 'o/second' }),
  car(9807, { url: 'https://unknown.example/o/r/7' }),
];

const NAMES = ['issue_url', 'train_url', 'merge_url'];
/** What each store's view answers over CARS: SQLite's own view, and the expressions of BigQuery's file over the same rows; with no hosts, the installed ones. @param {readonly import('../../quality/host-url-projections.mjs').UrlHost[]} [hosts] */
function answered(hosts) {
  const under = viewsUnder('v_cars');
  const own = hosts && twins().filter((t) => under.includes(t.name)).map((t) => ({ ...t, sql: withHostUrls(t.sql, 'sqlite', hosts) }));
  const db = fixtureJournal({ rows: { cars: CARS }, twins: own });
  try {
    const exprs = NAMES.map((name) => new RegExp(`^  (CASE .+ END) AS ${name},$`, 'm').exec(readViews(VIEWS, hosts).v_cars)?.[1] ?? assert.fail(`${name}: no expression in ${VIEW}`));
    const read = (/** @type {string} */ sql) => db.query(sql).map((r) => [Number(r.pr), ...NAMES.map((n) => r[n])]);
    return {
      sqlite: read(`SELECT pr, ${NAMES.join(', ')} FROM v_cars ORDER BY pr`),
      bigquery: read(`SELECT c.pr, ${exprs.map((e, i) => `${e} AS ${NAMES[i]}`).join(', ')} FROM cars_latest AS c ORDER BY c.pr`),
    };
  } finally {
    db.close();
  }
}
const [TODAYS, MIXED, ALONE] = [undefined, BOTH, [OTHER]].map((hosts) => {
  /** @type {ReturnType<typeof answered> | undefined} */
  let kept;
  return () => (kept ??= answered(hosts));
});

const github = (/** @type {string} */ repo, /** @type {number} */ pr) => [pr, `https://github.com/${repo}/issues/${pr - 100}`, `https://github.com/${repo}/issues/9000`, `https://github.com/${repo}/commit/${SHA}`];
const none = (/** @type {number} */ pr) => [pr, null, null, null];

/** The page's own link functions, run as the page runs them. */
function page(/** @type {any} */ meta) {
  const [from, to] = [PAGE.indexOf('const esc = '), PAGE.indexOf('const ago = ')];
  const line = (/** @type {string} */ name) => new RegExp(`^const ${name} = .*`, 'm').exec(PAGE)?.[0] ?? assert.fail(`the page declares ${name}`);
  const made = new Function(`${PAGE.slice(from, to)}\n${['upText', 'urlLink', 'goLink'].map(line).join('\n')}\nreturn { takeUrls, link, prLink, md, upText, goLink };`)();
  made.takeUrls(meta);
  return made;
}

/** The page's facts over a snapshot as its server reads it. @param {Record<string, any>} snapshot */
const metaOf = (snapshot) => lineView({ calls: { status: { ok: true, data: { snapshot: { repo: snapshot.repo, at: snapshot.at }, status: snapshot.status } } } }).meta;
const AT = '2026-12-30T10:00:00Z';
const STATE = { by: /** @type {const} */ ('reader'), at: AT, repo: 'o/r', deployment: null, rowsAt: null, journalError: 'not read', dispatcher: null, beats: {}, lanes: {}, versions: null, closeoutReviewers: null };
const a = (/** @type {string} */ url, /** @type {string} */ text) => `<a href="${url}" target="_blank" rel="noopener">${text}</a>`;

const drawn = (/** @type {any} */ p) => [p.link(7), p.md('see #123'), p.prLink(8), p.goLink(9), p.upText('since #45', 'team/system')];
const TODAY = [
  a('https://github.com/o/r/issues/7', '#7'),
  `see ${a('https://github.com/o/r/issues/123', '#123')}`,
  '<a class="c-pr" href="https://github.com/o/r/pull/8" target="_blank" rel="noopener"><small>PR #8</small></a>',
  '<span class="golink"><a href="https://github.com/o/r/issues/9" target="_blank" rel="noopener" title="Open https://github.com/o/r/issues/9 in a new window">#9 ↗</a><button class="copy" data-copy="https://github.com/o/r/issues/9" title="Copy https://github.com/o/r/issues/9">⧉</button></span>',
  `since ${a('https://github.com/team/system/issues/45', '#45')}`,
];
const GLOSSARY = 'https://github.com/omicron-soft/rational-trains/blob/main/docs/glossary.md';

// protects: a link of the page or of a view that moved on GitHub (integration)
test("[2924-ae751e] on GitHub each link of the page and of both views is today's, byte for byte", async (t) => {
  const got = TODAYS();
  const want = [github('o/r', 9801), none(9802), github('o/r', 9803), none(9804), none(9805), github('o/second', 9806), none(9807)];
  assert.deepEqual(got, { sqlite: want, bigquery: want });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'port-views-2924-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cfg = () => ({ repo: 'o/r', repoOwner: 'o', repoName: 'r', codeHost: /** @type {const} */ ('github'), deployment: null });
  const { state } = await gather({ by: 'reader', dir, cfg, queryImpl: async () => [], versionsImpl: () => null, closeoutImpl: () => null, inboxImpl: async () => [], labelImpl: () => null, telemetryImpl: () => ({}) });
  const snapshot = build(null, { ...STATE, urls: state.urls });
  assert.deepEqual(validateSnapshot(snapshot), []);
  assert.deepEqual(snapshot.status.deployment.urls, { issue: 'https://github.com/o/r/issues/{n}', pr: 'https://github.com/o/r/pull/{n}', commit: 'https://github.com/o/r/commit/{sha}' });
  const meta = metaOf(snapshot);
  assert.deepEqual(drawn(page(meta)), TODAY);
  assert.equal(GLOSSARY_URL, GLOSSARY);
  assert.match(PAGE, /\$\('#tabWords'\)\.href = SYSTEM_URLS\.glossary;/);
});

// protects: a row's links written by the installation's host, or by another row's (integration)
test("[2924-f3abe8] a second host's row has that host's issue, train and commit addresses, beside GitHub's in the same view", () => {
  const { sqlite } = MIXED();
  assert.deepEqual(sqlite.slice(0, 2), [github('o/r', 9801), [9802, OTHER.issue('team/app', 9702), OTHER.issue('team/app', 9000), OTHER.commit('team/app', SHA)]]);
  assert.deepEqual(sqlite.slice(2), [github('o/r', 9803), none(9804), none(9805), github('o/second', 9806), none(9807)], 'no address of a pull request is GitHub\'s, a number not there is no link, an unknown host has none');
});

// protects: a page whose links are gone, or a wrong host's, over an older release's snapshot (unit)
test("[2924-f1e02c] a snapshot with no addresses shows today's links; one that could not read them shows none", () => {
  const older = build(null, STATE);
  assert.ok(!('urls' in older.status.deployment));
  assert.deepEqual(drawn(page(metaOf(older))), TODAY);
  const unread = build(null, { ...STATE, urls: null });
  assert.deepEqual(validateSnapshot(unread), []);
  const words = ['#7', 'see #123', '<small>PR #8</small>', '#9'];
  assert.deepEqual(drawn(page(metaOf(unread))).slice(0, 4), words, 'the words, with no address made up');

  const open = page(metaOf(older));
  open.takeUrls(JSON.parse(JSON.stringify(lineView({}).meta)));
  assert.deepEqual(drawn(open), TODAY, 'a read with no snapshot keeps the page as it was');
  open.takeUrls(metaOf(unread));
  assert.deepEqual(drawn(open).slice(0, 4), words, 'a snapshot whose host could not be read keeps no older address');
});

// protects: the two stores' views answering apart on the same rows (integration)
test('[2924-3a6aa9] both views answer alike on one set of rows, whatever hosts are known', () => {
  for (const answers of [TODAYS, MIXED, ALONE]) {
    const { sqlite, bigquery } = answers();
    assert.deepEqual(bigquery, sqlite);
    assert.equal(sqlite.length, CARS.length);
  }
});

// protects: a host's address left by hand in the page or a view, or its list left behind (unit)
test("[2924-30bb76] none of the page's and the views' places is outside the ports, and their list is gone", () => {
  const files = ['train/ops/index.html', VIEW, 'quality/views-sqlite/v_cars.sql'].map((f) => ({ file: f, rel: f }));
  assert.deepEqual(placesIn(files, (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')), []);
  assert.deepEqual(listed().filter((e) => e.list === 'views.txt' || files.some((f) => f.file === e.file)), []);
});

// protects: an address built from another's prefix on a host where the three have nothing in common (integration)
test('[2924-fce8a4] a host whose three addresses each have another form gets its own on the page and in both views', () => {
  const snapshot = build(null, { ...STATE, urls: OTHER.templates });
  assert.deepEqual(validateSnapshot(snapshot), []);
  const meta = metaOf(snapshot);
  assert.deepEqual(meta.urls, OTHER.templates);
  const at = (/** @type {number} */ n) => OTHER.issue('o/r', n).replace('&', '&amp;');
  const [link, md, pr, go, system] = drawn(page(meta));
  assert.deepEqual([link, md, pr], [a(at(7), '#7'), `see ${a(at(123), '#123')}`, `<a class="c-pr" href="${OTHER.pr('o/r', 8)}" target="_blank" rel="noopener"><small>PR #8</small></a>`]);
  assert.ok(go.includes(`href="${at(9)}"`) && go.includes(`data-copy="${at(9)}"`), go);
  assert.equal(system, TODAY[4], "the system's own issue stays on its source's host");
  assert.ok(PAGE.includes('${c.pr ? ` ${prLink(c.pr)}` : \'\'}') && PAGE.includes("${outLink(gh(x.context.where.issue), 'Read the whole step ↗')}"), 'a car and a step are drawn by those functions');

  const want = [9802, OTHER.issue('team/app', 9702), OTHER.issue('team/app', 9000), OTHER.commit('team/app', SHA)];
  const { sqlite, bigquery } = ALONE();
  assert.deepEqual([sqlite[1], bigquery[1]], [want, want]);
});

/** The checker's context over `sql`, each planned text kept. @param {Record<string, string>} sql */
function planner(sql) {
  /** @type {string[]} */
  const planned = [];
  const lines = /** @type {[boolean | null, string][]} */ ([]);
  const all = new Set(Object.keys(sql));
  return {
    planned,
    lines,
    ctx: { sql, tables: [], haveRepo: all, have: new Map(), keyed: [], plan: async (/** @type {any} */ q) => void planned.push(q), say: (/** @type {boolean | null} */ ok, /** @type {string} */ line) => void lines.push([ok, line]), hold: assert.fail, note: assert.fail },
  };
}
const ruled = (/** @type {string} */ text) => [text.includes("STARTS_WITH(c.url, 'https://github.com/')"), text.includes("STARTS_WITH(c.url, 'https://review.example/c/')")];

// protects: check-views or the queue planning a view that is not the one the installer makes (unit)
test("check-views reads its files and --against's as the installer makes them, and the queue's dry run plans that text", async (t) => {
  const sql = readViews(VIEWS, BOTH);
  assert.ok(Object.values(sql).every((text) => !text.includes('{{host_url')) && sql.v_cars.includes('`{{project}}.{{dataset}}.cars_latest`'), "the addresses alone are filled: the configuration's names stay for the reading that follows");

  const { planned, lines, ctx } = planner(sql);
  await dryRunAll(selectFor([VIEW]), ctx);
  assert.deepEqual([planned.length, lines], [1, [[true, 'v_cars: dry run over its changed files']]]);
  assert.deepEqual([ruled(planned[0]), planned[0].includes('{{host_url')], [[true, true], false]);
  for (const file of ['quality/host-url-projections.mjs', 'lib/code-host/github/web.mjs']) assert.equal(selectFor([file]), null, `${file} changes what a view says: every view is planned`);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'port-views-2924-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = fs.readFileSync(path.join(ROOT, VIEW), 'utf8');
  const written = file.replace('{{host_url:issue c.car_issue}}', "CONCAT('https://old.example/', CAST(c.car_issue AS STRING))");
  fs.writeFileSync(path.join(dir, 'v_cars.sql'), written);
  const against = readViews(dir, BOTH);
  assert.ok(against.v_cars.includes("CONCAT('https://old.example/', CAST(c.car_issue AS STRING)) AS issue_url"), 'an address written out is read as it is');
  /** @type {string[]} */
  const asked = [];
  const run = async (/** @type {string} */ q) => (asked.push(q), [{ differ: 0, files_rows: 1, other_rows: 1 }]);
  assert.equal((await compareView('v_cars', sql, { tables: [], haveRepo: new Set(), against, other: 'the files', run })).ok, true);
  assert.deepEqual([asked.length, asked[0].includes('{{host_url'), asked[0].split('REGEXP_EXTRACT(c.url').length - 1], [1, false, 5], 'three addresses of the files and two of the other side');
});

// protects: an installer that makes a view of a text check-views never read (integration)
test('the installer makes both stores\' views of that text: the BigQuery plan and the SQLite statements', async () => {
  const [plan] = await planViews({ names: ['v_cars'], token: 't', fetchImpl: async () => new Response('Not found: Table', { status: 404 }), version: '0.8.15', billing: null });
  assert.equal(plan.sql, body(renderTemplate(readViews(VIEWS).v_cars, config())).trim());
  assert.ok(plan.sql.includes("STARTS_WITH(c.url, 'https://github.com/')") && !plan.sql.includes('{{'));
  const made = journalStatements().texts.find(([twin]) => twin.name === 'v_cars')?.[1].map((s) => s.sql).join('\n') ?? '';
  assert.ok(made.includes("starts_with(c.url, 'https://github.com/')") && !made.includes('{{'));
  assert.equal(templatesOf(sourceRepo('o/r')).commit.replace('{sha}', SHA), webOf(sourceRepo('o/r')).commit(SHA), "a template is its host's own address");
});
