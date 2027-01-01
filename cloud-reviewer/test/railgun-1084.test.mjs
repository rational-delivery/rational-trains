// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { ID_OF } from '../../quality/journal.mjs';
import { commitRows, diffRows, FORMAT_FILE, formatCommits, linesByClass, MIN_MINUTES, NO_KINDS, NO_MOVES, parseFormatCommits, PATH_CLASSES, pathClass, pathClasses, pathClassesOf, rate, recordRailgun, releaseNames } from '../../quality/railgun.mjs';
import { FORMAT_CASE, FORMAT_LIST, PATH_CASES, RAILGUN_CASE, railgunSql } from '../../quality/railgun-check.mjs';
import { syncPr } from '../../quality/sync.mjs';
import { VIEWS } from '../../quality/journal-install.mjs';
import { SYSTEM_PROMPTS, treeFiles } from '../../lib/boundary.mjs';
import { FACTS_FILE } from './product-facts.mjs';
import { releaseThrough, unsetRelease } from './release-facts.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';
import { FACT_PLACEHOLDERS } from '../../lib/config.mjs';
import { notHeld, productSettings } from '../../ci/test/fixtures/product.mjs';
import { OLD_RELEASE_FILES } from '../../train/release-files.mjs';

const root = productRoot();
const quality = (rel) => fs.readFileSync(path.join(systemRoot(), 'quality', rel), 'utf8');
const views = () => Object.fromEntries(fs.readdirSync(path.join(systemRoot(), 'quality/views')).map((f) => [f.replace(/\.sql$/, ''), quality(`views/${f}`)]));
const H = 'a'.repeat(40);
const H2 = 'b'.repeat(40);
const C1 = '1'.repeat(40);
const C2 = '2'.repeat(40);
const M = '3'.repeat(40);

const sqlClasses = (sql) => [...sql.matchAll(/WHEN REGEXP_CONTAINS\(path, r'([^']+)'\) THEN '(\w+)'/g)].map((m) => [m[2], m[1]]);

test('#1084 the classifier: the SQL and the module agree, pattern for pattern and path for path', () => {
  const sql = sqlClasses(quality('views/railgun_lines.sql').replaceAll('{{release_files}}', FACT_PLACEHOLDERS.release_files(() => null)));
  assert.deepEqual(
    sql.map(([name]) => name),
    PATH_CLASSES.map(([name]) => name),
  );
  // JavaScript's source escapes "/"; RE2's raw string does not need to.
  assert.deepEqual(
    sql.map(([, source]) => source),
    PATH_CLASSES.map(([, re]) => re.source.replaceAll('\\/', '/')),
  );
  assert.match(quality('views/railgun_lines.sql'), /ELSE 'code'\s+END AS class/);
  const bySql = (p) => sql.find(([, source]) => new RegExp(source).test(p))?.[0] ?? 'code';
  for (const [p, want] of PATH_CASES) {
    assert.equal(pathClass(p, PATH_CLASSES), want, `railgun.mjs: ${p}`);
    assert.equal(bySql(p), want, `railgun_lines.sql: ${p}`);
  }
  assert.deepEqual([...new Set(PATH_CASES.map(([, c]) => c))].sort(), ['code', 'copy', 'docs', 'release', 'tests']);
  assert.deepEqual(linesByClass([{ filename: 'src/a.js', additions: 3, deletions: 1 }, { path: 'CHANGELOG.md', additions: 9, deletions: 0 }, { filename: 'a.test.js', additions: 2, deletions: 0 }, { filename: 'rational-trains/a.js', additions: 7, deletions: 7 }]), {
    code: { add: 3, del: 1 },
    tests: { add: 2, del: 0 },
    docs: { add: 0, del: 0 },
    release: { add: 9, del: 0 },
    copy: { add: 7, del: 7 },
  });
});

test('#1566 format-only commits: one list, the SQL and the module equal, none without the file', { skip: notHeld(FORMAT_FILE) }, () => {
  const sql = quality('views/railgun_lines.sql');
  const inSql = [...sql.match(FORMAT_LIST)[0].matchAll(/'([^']*)'/g)].map((m) => m[1]);
  assert.deepEqual(inSql, [...formatCommits(root)], `railgun_lines.sql's format list must be ${FORMAT_FILE}'s, sha for sha and in its order`);
  assert.match(sql, /IFNULL\(sha IN UNNEST\(ARRAY<STRING>\[[^\]]*\]\), FALSE\) AS format_commit/);
  assert.ok(formatCommits(root).includes('f78851cdab00a8289206030564e3d1c08a5b8197'));
  assert.deepEqual(parseFormatCommits(`# a comment\n\n${C1}\n  ${C2.toUpperCase()}  # trailing\nabc1234\n${C1}\n`), [C1, C2]);
  assert.deepEqual(parseFormatCommits(''), []);
  assert.deepEqual(formatCommits(path.join(root, 'no-such-folder')), [], 'no file: no reformat');
  assert.ok(railgunSql(views(), 'v_railgun').includes(`UNNEST(ARRAY<STRING>['${FORMAT_CASE.join("', '")}'])`));
  assert.ok(!railgunSql(views(), 'v_railgun').includes('f78851cd'));
});

test('#1084 rate(): lines an hour, no figure under 5 minutes or with a moment missing', () => {
  assert.equal(MIN_MINUTES, 5);
  assert.equal(rate(300, '2026-10-20T10:00:00Z', '2026-10-20T10:30:00Z'), 600);
  assert.equal(rate(0, '2026-10-20T10:00:00Z', '2026-10-20T11:00:00Z'), 0);
  assert.equal(rate(40, '2026-10-20T10:10:00Z', '2026-10-20T10:12:00Z'), null);
  assert.equal(rate(40, '2026-10-20T10:10:00Z', '2026-10-20T10:14:59Z'), null);
  assert.equal(rate(10, '2026-10-20T10:10:00Z', '2026-10-20T10:15:00Z'), 120);
  assert.equal(rate(null, '2026-10-20T10:00:00Z', '2026-10-20T11:00:00Z'), null);
  assert.equal(rate(10, null, '2026-10-20T11:00:00Z'), null);
  assert.equal(rate(10, '2026-10-20T11:00:00Z', '2026-10-20T10:00:00Z'), null);
  const railgun = quality('views/v_railgun.sql');
  for (const name of ['rg_pure', 'rg_net', 'rg_gross', 'churn']) assert.match(railgun, new RegExp(`IF\\(s_\\w+ >= 300, [^\\n]+ AS ${name}\\b`));
  assert.match(quality('views/v_railgun_trains.sql'), /IF\(t\.seconds >= 300, t\.lines \/ \(t\.seconds \/ 3600\), NULL\) AS speed/);
});

test('#1084 the rows: raw lines in the shape of their tables, a merge commit kept apart', () => {
  const schema = (t) => JSON.parse(quality(`schema/${t}.json`));
  const diffs = diffRows({
    pr: 1131,
    carIssue: 1046,
    head: H,
    recordedAt: '2026-10-16T12:00:00.000Z',
    files: [
      { filename: 'rational-trains/quality/railgun.mjs', status: 'added', additions: 250, deletions: 0 },
      { filename: 'docs/new.md', previous_filename: 'docs/old.md', status: 'renamed', additions: 0, deletions: 0 },
      { filename: '', status: 'added', additions: 1, deletions: 0 },
    ],
  });
  assert.equal(diffs.length, 2, 'a file with no path is no row');
  assert.deepEqual(diffs[1], { pr: 1131, car_issue: 1046, head: H, path: 'docs/new.md', previous_path: 'docs/old.md', status: 'renamed', additions: 0, deletions: 0, ...NO_KINDS, ...NO_MOVES, recorded_at: '2026-10-16T12:00:00.000Z', source: 'sync' });
  const commits = commitRows({
    pr: 1131,
    carIssue: 1046,
    head: H,
    recordedAt: '2026-10-16T12:00:00.000Z',
    commits: [
      { sha: C1, parents: [{ sha: M }], commit: { committer: { date: '2026-10-16T10:00:00Z' } }, stats: { additions: 12, deletions: 2 }, files: [{ filename: 'a.js', status: 'modified', additions: 10, deletions: 2 }, { filename: 'a.test.js', status: 'added', additions: 2, deletions: 0 }] },
      { sha: M, parents: [{ sha: C1 }, { sha: C2 }], commit: { committer: { date: '2026-10-16T11:00:00Z' } }, files: [{ filename: 'other.js', additions: 999, deletions: 0 }] },
      { sha: 'not-a-sha' },
    ],
  });
  assert.deepEqual(
    commits.map((r) => [r.sha.slice(0, 1), r.path, r.parents, r.additions, r.deletions, r.committed_at]),
    [
      ['1', null, 1, 12, 2, '2026-10-16T10:00:00.000Z'],
      ['1', 'a.js', 1, 10, 2, '2026-10-16T10:00:00.000Z'],
      ['1', 'a.test.js', 1, 2, 0, '2026-10-16T10:00:00.000Z'],
      ['3', null, 2, null, null, '2026-10-16T11:00:00.000Z'],
    ],
  );
  for (const [table, rows] of [['car_diffs', diffs], ['car_commits', commits]]) {
    const columns = schema(table);
    const names = columns.map((c) => c.name);
    for (const row of rows) {
      for (const key of Object.keys(row)) assert.ok(names.includes(key), `${table}: ${key} is no column`);
      for (const c of columns.filter((c) => c.mode === 'REQUIRED')) assert.ok(row[c.name] != null, `${table}: ${c.name} is required`);
      assert.ok(ID_OF[table](row).endsWith(':2026-10-16T12:00:00.000Z'));
    }
    assert.ok(!names.some((n) => /class|rate|rg_|speed/.test(n)), `${table} stores no computation`);
  }
  assert.notEqual(ID_OF.car_commits(commits[0]), ID_OF.car_commits(commits[1]), "a commit's own row and its file rows are different rows");
  assert.throws(() => diffRows({ pr: 1, head: 'nope', files: [] }), /PR and head/);
  assert.throws(() => commitRows({ pr: null, head: H, commits: [] }), /PR and head/);
});

const fakeGh = ({ files = [{ filename: 'src/a.js', status: 'modified', additions: 5, deletions: 1 }], commits = [{ sha: C1, parents: [{ sha: M }], commit: { message: 'm', author: { date: '2026-10-16T10:00:00Z' }, committer: { date: '2026-10-16T10:00:00Z' } } }], failFiles = false } = {}) => {
  const calls = [];
  const gh = (args) => {
    calls.push(args.join(' '));
    const url = args.at(-1);
    if (failFiles && /\/files\?/.test(url)) throw new Error('gh: HTTP 502');
    if (/\/pulls\/\d+\/files\?/.test(url)) return [files];
    if (/\/pulls\/\d+\/commits\?/.test(url)) return [commits];
    if (/\/commits\/[0-9a-f]{40}\?/.test(url)) return { stats: { additions: 5, deletions: 1 }, files };
    throw new Error(`unexpected call: ${args.join(' ')}`);
  };
  return { gh, calls };
};
const NODE = { number: 1131, mergedAt: '2026-10-16T12:00:00Z', headRefOid: H };

test('#1084 recordRailgun: once per head, REST only, after the merge, never throwing', async () => {
  const writes = [];
  const recordImpl = async (tables) => (writes.push(tables), { ok: true, written: Object.fromEntries(Object.entries(tables).map(([t, r]) => [t, r.length])) });

  const open = fakeGh();
  assert.deepEqual(await recordRailgun({ ...NODE, mergedAt: null }, { gh: open.gh, recordImpl, env: {} }), { ok: true, skipped: 'not merged' });
  assert.deepEqual(open.calls, []);
  assert.equal((await recordRailgun(NODE, { gh: open.gh, recordImpl, env: { RT_QUALITY_OFF: '1' } })).skipped, 'quality data off');
  assert.deepEqual(open.calls, []);

  const fresh = fakeGh();
  const first = await recordRailgun(NODE, { carIssue: 1046, gh: fresh.gh, recordImpl, env: {}, seenImpl: async () => ({ diffs: 0, commits: 0 }) });
  assert.equal(first.ok, true);
  assert.deepEqual(first.written, { car_diffs: 1, car_commits: 2 });
  assert.equal(writes[0].car_diffs[0].car_issue, 1046);
  assert.ok(fresh.calls.every((c) => c.startsWith('api ') && !c.includes('graphql')), fresh.calls.join('\n'));
  assert.deepEqual(fresh.calls, [
    'api --paginate --slurp repos/example-owner/example-repo/pulls/1131/files?per_page=100',
    'api --paginate --slurp repos/example-owner/example-repo/pulls/1131/commits?per_page=100',
    `api repos/example-owner/example-repo/commits/${C1}?per_page=100&page=1`,
  ]);

  const seen = fakeGh();
  const again = await recordRailgun(NODE, { gh: seen.gh, recordImpl, env: {}, seenImpl: async () => ({ diffs: 1, commits: 1 }) });
  assert.equal(again.skipped, 'seen');
  assert.equal(seen.calls.length, 2, 'a head seen costs its files and commit-list calls and nothing more');
  assert.equal(writes.length, 1);

  const half = fakeGh();
  await recordRailgun(NODE, { gh: half.gh, recordImpl, env: {}, seenImpl: async () => ({ diffs: 1, commits: 0 }) });
  assert.deepEqual([writes[1].car_diffs.length, writes[1].car_commits.length], [0, 2], 'only the table without the head');
  // A commit's own row goes after its file rows: a write cut between batches leaves it uncounted, never counted short.
  assert.deepEqual(writes[1].car_commits.map((r) => r.path), ['src/a.js', null]);

  const unreadable = fakeGh();
  await recordRailgun(NODE, { gh: unreadable.gh, recordImpl, env: {}, seenImpl: async () => null });
  assert.deepEqual([writes[2].car_diffs.length, writes[2].car_commits.length], [1, 2]);

  const two = [
    { filename: 'src/a.js', status: 'modified', additions: 5, deletions: 1 },
    { filename: 'src/b.js', status: 'added', additions: 7, deletions: 0 },
  ];
  const short = fakeGh({ files: two });
  await recordRailgun(NODE, { gh: short.gh, recordImpl, env: {}, seenImpl: async () => ({ diffs: 1, commits: 1 }) });
  assert.deepEqual([writes[3].car_diffs.map((r) => r.path), writes[3].car_commits.length], [['src/a.js', 'src/b.js'], 0]);
  assert.ok(!short.calls.some((c) => c.includes(`/commits/${C1}`)), "a whole commits table costs no commit's call");
  writes.splice(3, 1);

  const warned = [];
  const failing = fakeGh({ failFiles: true });
  const failed = await recordRailgun(NODE, { gh: failing.gh, recordImpl, env: {}, seenImpl: async () => assert.fail('the journal is asked only after the files'), warn: (l) => warned.push(l) });
  assert.equal(failed.ok, false);
  assert.match(warned[0], /PR #1131 lines not recorded \(gh: HTTP 502\)/);
  const odd = await recordRailgun(NODE, { gh: () => ({ check_runs: [] }), recordImpl, env: {}, seenImpl: async () => assert.fail('not asked'), warn: () => {} });
  assert.match(odd.error, /not a list/);
  assert.equal(writes.length, 3);

  const merged = fakeGh({ commits: [{ sha: M, parents: [{ sha: C1 }, { sha: C2 }], commit: { message: 'm', author: { date: '2026-10-16T11:00:00Z' }, committer: { date: '2026-10-16T11:00:00Z' } } }] });
  await recordRailgun({ ...NODE, headRefOid: H2 }, { gh: merged.gh, recordImpl, env: {}, seenImpl: async () => ({ diffs: 0, commits: 0 }) });
  assert.ok(!merged.calls.some((c) => c.includes(`/commits/${M}`)));
  assert.deepEqual(writes[3].car_commits.map((r) => [r.path, r.parents, r.additions]), [[null, 2, null]]);
});

test("#1726 recordRailgun: again rewrites a seen head's diff and not its commits; a table without the kinds columns takes the rows without them", async () => {
  const sent = [];
  const warned = [];
  const counted = (tables) => ({ ok: true, written: { car_diffs: tables.car_diffs.length, car_commits: tables.car_commits.length } });
  const seen = async () => ({ diffs: 1, commits: 1 });
  const again = fakeGh();
  const rewritten = await recordRailgun(NODE, { gh: again.gh, recordImpl: async (t) => counted(t), env: {}, seenImpl: seen, again: true });
  assert.deepEqual(rewritten.written, { car_diffs: 1, car_commits: 0 });
  assert.ok(!again.calls.some((c) => c.includes(`/commits/${C1}`)));
  assert.equal((await recordRailgun(NODE, { gh: fakeGh().gh, recordImpl: async (t) => counted(t), env: {}, seenImpl: seen })).skipped, 'seen');

  const refused = '{"reason":"invalid","location":"comment_additions","message":"no such field: comment_additions."}';
  const behind = async (tables) => (sent.push(tables), 'comment_additions' in tables.car_diffs[0] ? { ok: false, error: `car_diffs: row 0 refused: [${refused}]`, written: {} } : counted(tables));
  const old = await recordRailgun(NODE, { gh: fakeGh().gh, recordImpl: behind, env: {}, seenImpl: async () => ({ diffs: 0, commits: 0 }), warn: (l) => warned.push(l) });
  assert.deepEqual([old.ok, old.written, sent.length], [true, { car_diffs: 1, car_commits: 2 }, 2]);
  assert.ok([...Object.keys(NO_KINDS), ...Object.keys(NO_MOVES)].every((k) => !(k in sent[1].car_diffs[0])) && 'moved_deletions' in sent[0].car_diffs[0] && sent[1].car_diffs[0].additions === 5);
  assert.deepEqual(warned, ['PR #1131: car_diffs written without its comment, blank and moved lines (bash rational-trains/quality/setup.sh --tables adds the columns)']);

  const down = await recordRailgun(NODE, { gh: fakeGh().gh, recordImpl: async () => ({ ok: false, error: 'car_diffs: 503' }), env: {}, seenImpl: async () => null, warn: (l) => warned.push(l) });
  assert.equal(down.ok, false);
  assert.equal(warned.at(-1), 'PR #1131 lines not recorded (car_diffs: 503); nothing else is affected');
});

test('#1084 sync.mjs hands the merged PR to the lines writer, with its car', async () => {
  const node = {
    number: 1131,
    title: 'fix(trains): developer_effort from the transcript (#1046)',
    state: 'MERGED',
    url: 'https://github.com/example-owner/example-repo/pull/1131',
    createdAt: '2026-10-16T10:00:00Z',
    mergedAt: '2026-10-16T12:00:00Z',
    headRefName: 'fix/1046-developer-effort',
    headRefOid: H,
    baseRefName: 'train/0.5.19.2',
    mergeCommit: null,
    closingIssuesReferences: { nodes: [{ number: 1046, url: 'https://github.com/example-owner/example-repo/issues/1046', createdAt: '2026-10-15T00:00:00Z', body: '', parent: { number: 1093, body: '' } }] },
    commits: { nodes: [] },
  };
  const ghRepo = (args) => (args[0] === 'repo' ? { owner: { login: 'example-owner' }, name: 'example-repo' } : args[1] === 'graphql' ? { data: { repository: { pullRequest: node } } } : { check_runs: [] });
  const handed = [];
  const written = [];
  const synced = await syncPr(1131, {
    gh: ghRepo,
    recordImpl: async (t) => (written.push(t), { ok: true }),
    env: {},
    defaultsImpl: async () => null,
    ranImpl: () => null,
    railgunImpl: async (n, o) => (handed.push([n.number, n.mergedAt, o.carIssue, o.source]), { ok: false, error: 'boom' }),
  });
  assert.equal(synced.ok, true, 'the car row is written whatever the lines did');
  assert.deepEqual(handed, [[1131, '2026-10-16T12:00:00Z', 1046, 'sync']]);
  assert.equal(written[0].cars[0].pr, 1131);
  assert.deepEqual(synced.lines, { ok: false, error: 'boom' });
});

test('#1084 setup.sh makes the two tables and five views; the fixtures read no production table', () => {
  const setup = quality('setup.sh');
  assert.match(setup, /^table car_diffs recorded_at pr,path "/m);
  assert.match(setup, /^table car_commits recorded_at pr,sha "/m);
  const at = (v) => VIEWS.indexOf(v);
  for (const v of ['car_diffs_latest', 'car_commits_latest', 'railgun_lines', 'v_railgun', 'v_railgun_trains']) assert.ok(at(v) >= 0, `${v} is not deployed`);
  assert.ok(at('cars_latest') < at('v_railgun') && at('car_events_latest') < at('v_railgun') && at('turn_usage_latest') < at('v_railgun'), 'a new journal lays each view after those it reads');
  assert.ok(at('car_diffs_latest') < at('railgun_lines') && at('car_commits_latest') < at('railgun_lines') && at('railgun_lines') < at('v_railgun') && at('v_railgun') < at('v_railgun_trains'));
  const sql = views();
  for (const what of ['paths', 'v_railgun', 'v_railgun_trains']) {
    const text = railgunSql(sql, what);
    assert.ok(!text.includes('{{project}}.{{dataset}}'), `${what}: a production table is still read`);
    assert.ok(!/CREATE OR REPLACE VIEW/.test(text));
  }
  assert.equal((railgunSql(sql, 'v_railgun').match(/STRUCT\(/g) ?? []).length, RAILGUN_CASE.cars.length + RAILGUN_CASE.events.length + RAILGUN_CASE.turns.length + RAILGUN_CASE.diffs.length + RAILGUN_CASE.commits.length);
  assert.match(sql.v_railgun, /IFNULL\(developer_effort, 'no effort data'\) AS effort/);
  assert.match(sql.v_railgun, /IF\(developer_effort IS NULL, IFNULL\(developer_model, 'no model data'\),/);
  assert.ok(!/'medium'/.test(sql.v_railgun), 'no level is ever assumed');
});

const METRIC = /railgun|\bRG[ -](pure|net|gross)\b|\blines (an|per) hour\b|\d\s*l\/h\b/i;
const PROMPT_BUILDERS = [
  'rational-trains/train/dispatch.mjs', // the conductor's start prompt
  'rational-trains/cloud-reviewer/lib/prompt.mjs', // every reviewer's task
  'rational-trains/cloud-reviewer/review.mjs',
  'rational-trains/cloud-reviewer/claude-pr.mjs',
  'rational-trains/cloud-reviewer/codex-pr.mjs',
  'rational-trains/cloud-reviewer/codex-train.mjs',
  'rational-trains/cloud-reviewer/deepseek-train.mjs',
  'rational-trains/cloud-reviewer/lib/claude-train-pr.mjs',
  'rational-trains/cloud-reviewer/lib/direct.mjs',
  'rational-trains/cloud-reviewer/lib/train-run.mjs', // the train-wide review's focus
  'rational-trains/lib/prompts.mjs', // The loader of the words below
];

test('#1084 anti-Goodhart: the metric is in no prompt, no lane brief and no done-when', { skip: notHeld('CLAUDE.md') }, () => {
  const files = treeFiles(root);
  assert.ok(files.length > 500, `the tree was not listed: ${files.length} files`);
  const surfaces = files.filter(
    (f) =>
      f.startsWith('.claude/') ||
      f.startsWith('rational-trains/skills/') ||
      ['CLAUDE.md', 'AGENTS.md'].includes(path.basename(f)) ||
      f.startsWith('rational-trains/instructions/') ||
      f.startsWith(SYSTEM_PROMPTS) ||
      f === FACTS_FILE ||
      f.startsWith('.github/ISSUE_TEMPLATE/') ||
      PROMPT_BUILDERS.includes(f) ||
      (/^rational-trains\/.*prompt[^/]*\.mjs$/i.test(f) && !f.includes('/test/')),
  );
  for (const f of PROMPT_BUILDERS) assert.ok(surfaces.includes(f), `${f} is gone: name its successor here`);
  for (const f of ['CLAUDE.md', 'AGENTS.md', '.github/ISSUE_TEMPLATE/autopilot-train.md', 'rational-trains/skills/train-groom/SKILL.md', '.claude/skills/train-groom/SKILL.md', 'rational-trains/instructions/trains.md', `${SYSTEM_PROMPTS}review/task.txt`, `${SYSTEM_PROMPTS}conductor/start.txt`, FACTS_FILE]) assert.ok(surfaces.includes(f), `${f} was not read`);
  const named = surfaces.filter((f) => METRIC.test(fs.readFileSync(path.join(root, f), 'utf8')));
  assert.deepEqual(named, [], `the metric is named where a developer or a reviewer reads it: ${named.join(', ')}`);
  const lanes = fs.readFileSync(path.join(root, 'docs/designs/train-lanes.md'), 'utf8');
  const brief = lanes.match(/^## 5\. The lane brief\n([\s\S]*?)^## /m)?.[1] ?? '';
  assert.match(brief, /\*\*the car:\*\*/, 'the lane brief section was not found');
  assert.doesNotMatch(brief, METRIC);
  for (const said of ['Railgun', 'RG net', 'rg-gross', 'aim for 400 lines an hour', 'RG 412 l/h']) assert.match(said, METRIC);
  assert.doesNotMatch('the car of #1084 and its lines', METRIC);
});

test("#1597 the release class is the product's release files; unset or off, today's", () => {
  const sources = (classes) => classes.map(([name, re]) => [name, re.source]);
  const old = sources(PATH_CLASSES);
  assert.deepEqual(sources(pathClassesOf(releaseNames(unsetRelease()))), old, "unset: today's classifier");
  assert.deepEqual(sources(pathClassesOf(releaseNames(releaseThrough('RT_PRODUCT_FACTS=off\n')))), old, "off: today's, whatever the product's file says");
  assert.equal(pathClass(productSettings().get('notesClient'), pathClasses()), 'release', "set: the product's own client notes");
  assert.deepEqual(releaseNames(unsetRelease()), ['CHANGELOG.md', 'VERSION', path.basename(OLD_RELEASE_FILES.notesGenerated), path.basename(OLD_RELEASE_FILES.notesClient)], 'the manifest is code, never a release file');

  const theirs = pathClassesOf(releaseNames(releaseThrough()));
  for (const p of ['meta/REL', 'HISTORY.md', 'site/notes.json', 'changelog.d/1597.md', 'pnpm-lock.yaml']) assert.equal(pathClass(p, theirs), 'release', p);
  assert.equal(pathClass('VERSION', theirs), 'code', "the first product's version file is another product's code");
  assert.equal(pathClass(OLD_RELEASE_FILES.notesGenerated, theirs), 'code');
  assert.equal(pathClass(OLD_RELEASE_FILES.notesClient, theirs), 'docs', 'a Markdown file that is not their notes');
  assert.equal(pathClass('site/notesXjson', theirs), 'code', 'a name is matched as written, its dot no wildcard');
  const lines = linesByClass([{ path: 'VERSION', additions: 1, deletions: 1 }, { path: 'meta/REL', additions: 2, deletions: 0 }]);
  assert.deepEqual([lines.release, lines.code], [{ add: 1, del: 1 }, { add: 2, del: 0 }]);
});
