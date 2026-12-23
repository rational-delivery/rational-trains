import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { config, renderTemplate } from '../../lib/config.mjs';
import { OLD_PRODUCT_LABEL, OLD_WORKTREE_PREFIX } from '../../lib/product.mjs';
import { SEAMS } from '../../lib/boundary.mjs';
import { productSettings } from './fixtures/product.mjs';
import { ENV_FILE, loadSettings, PRODUCT_FILE } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { planViews } from '../../quality/journal-install.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { sizeClass, sizeClassesOf } from '../../quality/pr-size.mjs';
import { PR_SIZE_COLUMNS, PR_SIZE_WANT, prSizeCase, prSizeRow, prSizeSql, sizePathCases } from '../../quality/pr-size-check.mjs';
import { pathClass, pathClassesOf } from '../../quality/railgun.mjs';
import { FORMAT_CASE, pathCases, RAILGUN_COLUMNS, RAILGUN_WANT, railgunCase, railgunRow, railgunSql, WEEKS_COLUMNS, WEEKS_WANT, weeksCase } from '../../quality/railgun-check.mjs';
import { declaredPrefix, developerRuns, isForeign, issueOf, sessionUsage, worktreePrefix } from '../../quality/sessions.mjs';
import { expandTwin, loadTwins, readTwin, releaseNames as twinNames } from '../../quality/sqlite-views.mjs';
import { collect, queriesOf, queryFiles, resultName } from '../../report/collect.mjs';
import { releaseAlternation, releaseNames } from '../../train/release-files.mjs';
import { releaseThrough, unsetRelease } from '../../cloud-reviewer/test/release-facts.mjs';

// The first product's service, by its folder in the seams' list.
const SERVICE = path.basename(path.dirname(Object.keys(SEAMS).find((k) => k.startsWith('services/')) ?? ''));

const HOME = '/home/dev/solution';
const D = 'rational-delivery';
const NO_PROBES = { metadata: () => null, gcloud: () => null, gitRemote: () => null };
const USAGE = { input_tokens: 2, cache_read_input_tokens: 1000, output_tokens: 100 };
const said = ({ id, cwd, tools = [] }) =>
  JSON.stringify({ type: 'assistant', cwd, requestId: id, timestamp: '2026-11-25T10:00:00Z', perTurnEffort: 'high', message: { model: 'claude-opus-5-5', usage: USAGE, content: tools.map(([name, input], i) => ({ type: 'tool_use', id: `t${i}`, name, input })) } });
const tmp = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `rt-1973-${tag}-`));

/** A checkout whose product file is `product`, read by the loader alone. @param {string} product */
function checkout(product) {
  const dir = tmp('checkout');
  fs.mkdirSync(path.join(dir, '.git'));
  fs.writeFileSync(path.join(dir, PRODUCT_FILE), product);
  fs.writeFileSync(path.join(dir, ENV_FILE), '');
  return { dir, settings: loadSettings({ env: {}, root: dir, repoRoot: dir, localDir: null, probes: NO_PROBES }) };
}

/** One machine: a lane of the first product's that worked only in its historical worktree, named for car #707, beside this deployment's own car 707. */
function machine() {
  const dir = tmp('machine');
  const old = path.join(dir, 'p', 's1', 'subagents');
  const own = path.join(dir, 'q', 's2', 'subagents');
  fs.mkdirSync(old, { recursive: true });
  fs.mkdirSync(own, { recursive: true });
  const oldLane = `${HOME}/${OLD_PRODUCT_LABEL}/.claude/worktrees/agent-r707`;
  fs.writeFileSync(path.join(dir, 'p', 's1.jsonl'), said({ id: 'c0', cwd: `${HOME}/${OLD_PRODUCT_LABEL}` }));
  fs.writeFileSync(path.join(old, 'agent-r707.jsonl'), [said({ id: 'r1', cwd: oldLane, tools: [['Bash', { command: `git worktree add -b feat/707-x ${HOME}/${OLD_WORKTREE_PREFIX}707 origin/main` }]] }), said({ id: 'r2', cwd: oldLane }), said({ id: 'r3', cwd: oldLane })].join('\n'));
  fs.writeFileSync(path.join(old, 'agent-r707.meta.json'), JSON.stringify({ description: 'Lane 1: car #707 developer' }));
  const ownLane = `${HOME}/rd/.claude/worktrees/agent-d707`;
  fs.writeFileSync(path.join(dir, 'q', 's2.jsonl'), said({ id: 'c1', cwd: `${HOME}/rd` }));
  fs.writeFileSync(path.join(own, 'agent-d707.jsonl'), said({ id: 'd1', cwd: ownLane, tools: [['Edit', { file_path: `${HOME}/rational-delivery-wt-707/README.md` }]] }));
  fs.writeFileSync(path.join(own, 'agent-d707.meta.json'), JSON.stringify({ description: 'Lane 1: car #707 developer' }));
  return dir;
}

// protects: [1973-80a9e1] a core default that is still the first product's prefix, or a declaration that loses the first product's old worktrees
test('[1973-80a9e1] with no deployment named the prefix is not the first product\'s; its declaration makes its old prefix and wins over any name', () => {
  assert.equal(OLD_WORKTREE_PREFIX, `${OLD_PRODUCT_LABEL}-wt-`);
  assert.equal(worktreePrefix(null, null), 'first-wt-');
  assert.notEqual(worktreePrefix(null, null), OLD_WORKTREE_PREFIX);
  assert.equal(worktreePrefix(D, null), 'rational-delivery-wt-');
  assert.equal(worktreePrefix(null, OLD_WORKTREE_PREFIX), OLD_WORKTREE_PREFIX);
  assert.equal(worktreePrefix(D, OLD_WORKTREE_PREFIX), OLD_WORKTREE_PREFIX, 'the product names its own prefix whatever its deployment is called');
  const { settings } = checkout(`RT_WORKTREE_PREFIX=${OLD_WORKTREE_PREFIX}\n`);
  assert.equal(settings.get('worktreePrefix'), OLD_WORKTREE_PREFIX);
  assert.equal(declaredPrefix({ RT_WORKTREE_PREFIX: OLD_WORKTREE_PREFIX }), OLD_WORKTREE_PREFIX);
  const old = `${HOME}/${OLD_WORKTREE_PREFIX}707/src/a.mjs`;
  assert.deepEqual([issueOf(old, worktreePrefix(null, OLD_WORKTREE_PREFIX)), isForeign(old, worktreePrefix(null, OLD_WORKTREE_PREFIX))], [707, false], "the first product's old worktrees read as its own");
  assert.deepEqual([issueOf(old, worktreePrefix(null, null)), isForeign(old, worktreePrefix(null, null))], [null, true], 'an undeclared unnamed installation reads them as another deployment\'s');
  // Historical and reserved prefixes are another deployment's whatever this one's prefix is.
  for (const own of ['rational-delivery-wt-', 'first-wt-', 'shop-wt-']) {
    assert.equal(isForeign(`${HOME}/${OLD_WORKTREE_PREFIX}707`, own), own !== OLD_WORKTREE_PREFIX, own);
    assert.equal(isForeign(`${HOME}/first-wt-707`, own), own !== 'first-wt-', own);
  }
});

// protects: [1973-80a9e1] a lane of the first product's, isolated in its old worktree and named for a same-numbered car, costed or credited to another deployment
test('[1973-80a9e1] a named deployment attributes neither cost nor developer runs of a lane that worked only in its old worktree 707, cold and warm; the first product\'s declaration reads it as its own', async () => {
  const dir = machine();
  const theirs = worktreePrefix(D, null);
  for (const pass of ['cold', 'warm']) {
    const rd = await sessionUsage({ deployment: D, prefix: theirs, root: dir, cacheFile: path.join(dir, 'rd.json') });
    assert.deepEqual([...rd.keys()], [707], pass);
    assert.deepEqual([rd.get(707).requests, rd.get(707).agents, rd.get(707).unmapped], [1, 1, 0], `${pass}: the deployment's own lane alone`);
    const first = await sessionUsage({ deployment: null, prefix: worktreePrefix(null, null), root: dir, cacheFile: path.join(dir, 'first.json') });
    assert.equal(first.has(707), false, `${pass}: an undeclared unnamed installation reads neither lane as its car`);
    const declared = await sessionUsage({ deployment: null, prefix: worktreePrefix(null, OLD_WORKTREE_PREFIX), root: dir, cacheFile: path.join(dir, 'declared.json') });
    assert.deepEqual([...declared.keys()], [707], pass);
    assert.deepEqual([declared.get(707).requests, declared.get(707).agents], [3, 1], `${pass}: the first product's declared prefix keeps its old lane`);
  }
  // The same cache file read under each prefix in turn: an entry is never served under another prefix.
  const shared = path.join(dir, 'shared.json');
  for (const pass of ['cold', 'warm']) {
    assert.equal((await sessionUsage({ deployment: D, prefix: theirs, root: dir, cacheFile: shared })).get(707).requests, 1, pass);
    assert.equal((await sessionUsage({ deployment: null, prefix: OLD_WORKTREE_PREFIX, root: dir, cacheFile: shared })).get(707).requests, 3, pass);
  }
  const runs = developerRuns({ root: dir, deployment: D, prefix: theirs });
  assert.deepEqual(runs.get(707).files.map((f) => path.basename(f)), ['agent-d707.jsonl']);
  assert.deepEqual(runs.get(707).efforts, { high: 1 });
  assert.equal(developerRuns({ root: dir, deployment: null, prefix: worktreePrefix(null, null) }).has(707), false);
  assert.deepEqual(developerRuns({ root: dir, deployment: null, prefix: OLD_WORKTREE_PREFIX }).get(707).efforts, { high: 3 });
});

// protects: [1973-00151c] the weekly report still reading the first product's service, or a product's declared queries never run
test('[1973-00151c] queries.sql reads no product dataset, and a declared RT_REPORT_QUERIES file is read and run after the system\'s', async () => {
  const system = fs.readFileSync(path.join(systemRoot(), 'report/queries.sql'), 'utf8');
  assert.doesNotMatch(system, new RegExp(SERVICE, 'i'));
  const { dir, settings } = checkout('RT_REPORT_QUERIES=reports/weekly.sql\n');
  fs.mkdirSync(path.join(dir, 'reports'));
  fs.writeFileSync(path.join(dir, 'reports/weekly.sql'), [
    '-- The product\'s own queries, in queries.sql\'s form.',
    '',
    '-- 1. Fixture: the requests per car.',
    'SELECT car_issue, COUNT(*) AS n FROM `{{project}}.{{dataset}}.car_costs` GROUP BY car_issue ORDER BY car_issue;',
    '',
    '-- 2. Fixture: two statements, a comment after the first, a semicolon in a string and in a comment.',
    "SELECT 'a;' AS x; -- the first period",
    "SELECT 'b' AS x /* not; a split */;",
    '',
    '-- 3. Fixture: no such table.',
    'SELECT * FROM `{{project}}.{{dataset}}.no_such_table`;',
  ].join('\n'));
  const files = queryFiles({ settings, root: dir });
  assert.deepEqual(files.map((f) => [f.source, path.relative(f.source === 'system' ? systemRoot() : dir, f.file)]), [['system', 'report/queries.sql'], ['product', path.join('reports', 'weekly.sql')]]);
  assert.deepEqual(queryFiles({ settings: checkout('RT_REPORT_QUERIES=none\n').settings, root: dir }).map((f) => f.source), ['system']);
  assert.deepEqual(queryFiles({ settings: checkout('').settings, root: dir }).map((f) => f.source), ['system']);
  assert.ok(queriesOf(system, 'system').length >= 25, 'the system file splits into its numbered queries');

  const sent = [];
  const db = fixtureJournal({ rows: { car_costs: [5, 5, 7].map((car_issue, i) => ({ recorded_at: '2026-11-25T08:00:00Z', source: 'fixture', car_issue, pr: 9000 + i })) } });
  try {
    const run = async (sql) => {
      sent.push(sql);
      return db.query(sql.replaceAll(`\`${config().project}.${config().dataset}.`, '`'));
    };
    const results = await collect({ files: files.filter((f) => f.source === 'product'), run });
    assert.deepEqual(results.map(resultName), ['product-1.json', 'product-2-1.json', 'product-2-2.json', 'product-3.json']);
    assert.deepEqual(results[0].rows, [{ car_issue: '5', n: '2' }, { car_issue: '7', n: '1' }], "the journal's answer, as BigQuery's REST gives it");
    assert.deepEqual([results[1].rows, results[2].rows], [[{ x: 'a;' }], [{ x: 'b' }]], 'a semicolon ends a statement only outside a string or a comment');
    assert.ok(results[3].error && !results[3].rows, 'a failed query is its error, the rest still run');
    assert.ok(sent.every((s) => !s.includes('{{')), 'each is rendered before it runs');
  } finally {
    db.close();
  }
  const order = await collect({ files, run: async () => [], render: (t) => t });
  assert.equal(order.at(-1).source, 'product');
  assert.ok(order.findIndex((r) => r.source === 'product') > order.findLastIndex((r) => r.source === 'system'), "the product's after the system's");
});

const THEIR_FACTS = { RT_VERSION_FILE: 'meta/REL', RT_VERSION_MANIFEST: 'none', RT_NOTES_CHANGELOG: 'HISTORY.md', RT_NOTES_CLIENT: 'none', RT_NOTES_GENERATE: 'python3 tools/notes.py', RT_NOTES_GENERATED: 'site/notes.json' };
const sqlClasses = (sql) => [...sql.matchAll(/WHEN REGEXP_CONTAINS\(path, r'([^']+)'\) THEN '(\w+)'/g)].map((m) => [m[2], m[1]]);
const jsSources = (classes) => classes.map(([name, re]) => [name, re.source.replaceAll('\\/', '/')]);

/** @template T @param {Record<string, string>} env @param {() => Promise<T>} fn @returns {Promise<T>} */
async function withEnv(env, fn) {
  const was = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(was)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

// protects: [1973-1fe016] the check files naming a product's paths, or a product's declared release files never reaching the views BigQuery is given
test('[1973-1fe016] the checks name no service path; a declared release set reaches the BigQuery views journal-install makes, the JS and the SQLite twins alike', async () => {
  for (const file of ['quality/pr-size-check.mjs', 'quality/railgun-check.mjs']) assert.doesNotMatch(fs.readFileSync(path.join(systemRoot(), file), 'utf8'), new RegExp(SERVICE, 'i'), file);
  const theirs = releaseThrough();
  assert.deepEqual(releaseNames(theirs), ['HISTORY.md', 'REL', 'notes.json']);
  const fetchImpl = async () => new Response(JSON.stringify({ error: { code: 404, message: 'Not found: Table x' } }), { status: 404 });
  const rendered = await withEnv(THEIR_FACTS, async () => Object.fromEntries((await planViews({ names: ['v_pr_size', 'railgun_lines'], token: 't', fetchImpl, version: '0.8.0' })).map((p) => [p.view, p.sql])));
  assert.deepEqual(sqlClasses(rendered.v_pr_size), jsSources(sizeClassesOf(releaseNames(theirs))), "v_pr_size as journal-install makes it: the product's release names");
  assert.deepEqual(sqlClasses(rendered.railgun_lines), jsSources(pathClassesOf(releaseNames(theirs))), 'railgun_lines alike');
  const firstNames = releaseNames(unsetRelease());
  assert.deepEqual(firstNames.filter((n) => rendered.v_pr_size.includes(n)), [], "none of the first product's release names");
  const first = await withEnv({ RT_PRODUCT_FACTS: 'off' }, () => planViews({ names: ['v_pr_size'], token: 't', fetchImpl, version: '0.8.0' }));
  assert.ok(first[0].sql.includes(`(${releaseAlternation(unsetRelease())})$`), "the first product's release files give the view's old text");
  assert.equal(renderTemplate('{{release_files}}', config(), { fact: (k) => ({ versionFile: 'meta/REL', notesChangelog: 'HISTORY.md', notesClient: 'none', notesGenerate: 'python3 tools/notes.py', notesGenerated: 'site/notes.json' })[k] ?? null }), 'HISTORY\\.md|REL|notes\\.json');

  // The fixtures derive from the one declaration: its paths are release, the first product's names are not.
  const sizes = sizePathCases(theirs);
  const paths = pathCases(theirs);
  assert.deepEqual(sizes.filter(([, c]) => c === 'release').map(([p]) => p), ['HISTORY.md', 'meta/REL', 'site/notes.json', 'changelog.d/1254.md']);
  assert.deepEqual(sizes.filter(([p]) => sizeClass(p, sizeClassesOf(releaseNames(theirs))) !== sizes.find(([q]) => q === p)[1]), [], 'pr-size.mjs agrees');
  assert.deepEqual(paths.filter(([p, c]) => pathClass(p, pathClassesOf(releaseNames(theirs))) !== c), [], 'railgun.mjs agrees');
  assert.deepEqual(sizes.filter(([p]) => [unsetRelease().changelog, unsetRelease().client].includes(p) || p.includes(SERVICE)), [], "no first product's release file or service among the cases");
  const views = Object.fromEntries(['v_pr_size', 'railgun_lines', 'v_railgun', 'v_railgun_weeks'].map((v) => [v, fs.readFileSync(path.join(systemRoot(), 'quality/views', `${v}.sql`), 'utf8')]));
  for (const sql of [prSizeSql(views.v_pr_size, 'paths', theirs), railgunSql(views, 'paths', theirs), railgunSql(views, 'v_railgun', theirs)]) {
    assert.ok(sql.includes('HISTORY\\.md|REL|notes\\.json') && !sql.includes('{{release_files}}'), 'the fixture SQL is the declaration\'s');
  }

  // SQLite: the twins under the declaration give the same figures as the first product's case under its names.
  const twins = (files) => loadTwins().map((t) => readTwin(t.name, expandTwin(t.sql, { release_files: () => twinNames(files), time_zone: () => productSettings().get('timeZone') }).replace(/sha IN \([^)]*\)/, `sha IN (${FORMAT_CASE.map((s) => `'${s}'`).join(', ')})`), t.file));
  const stamped = (list) => list.map((r) => ({ recorded_at: '2026-10-20T08:00:00Z', source: 'fixture', ...r }));
  const repo = config().repo;
  for (const files of [unsetRelease(), theirs]) {
    const label = releaseNames(files).join(',');
    const c = prSizeCase(files);
    const size = fixtureJournal({ rows: { car_diffs: stamped(c.diffs.map((d) => ({ head: 'h', ...d }))), car_commits: stamped(c.commits.map((d) => ({ head: 'h', ...d }))) }, asRows: { cars_latest: c.cars.map((r) => ({ ...r, repo })) }, twins: twins(files) });
    assert.deepEqual(size.query(`SELECT ${PR_SIZE_COLUMNS.join(', ')} FROM v_pr_size ORDER BY pr`).map(prSizeRow), PR_SIZE_WANT, `v_pr_size, ${label}`);
    size.close();
    const r = railgunCase(files);
    const rail = fixtureJournal({ rows: { car_events: stamped(r.events), car_diffs: stamped(r.diffs), car_commits: stamped(r.commits), turn_usage: stamped(r.turns) }, asRows: { cars_latest: r.cars.map((x) => ({ ...x, repo })) }, twins: twins(files) });
    assert.deepEqual(rail.query(`SELECT ${RAILGUN_COLUMNS.join(', ')} FROM v_railgun ORDER BY first_pr`).map((x) => railgunRow(x, RAILGUN_COLUMNS)), RAILGUN_WANT, `v_railgun, ${label}`);
    rail.close();
    const weeks = fixtureJournal({ rows: { main_commits: stamped(weeksCase(files)) }, twins: twins(files) });
    assert.deepEqual(weeks.query(`SELECT ${WEEKS_COLUMNS.join(', ')} FROM v_railgun_weeks ORDER BY week`).map((x) => railgunRow(x, WEEKS_COLUMNS)), WEEKS_WANT, `v_railgun_weeks, ${label}`);
    weeks.close();
  }
});
