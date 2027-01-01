// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rateOf } from '../../quality/rates/index.mjs';
import { issueOf, price, entryOf, sessionUsage, transcriptRoots } from '../../quality/sessions.mjs';
import { kindOf, humanHours, isReleaseHead, movedLines, parseDiff, diffFiles } from '../../quality/human.mjs';
import { costRow, FIELDS } from '../../quality/project-fields.mjs';
import { backfill, backfillRow, boardTotals, recompute, trainsOf, SOURCE } from '../../quality/backfill-human.mjs';
import { renderCarSummary, renderHistory } from '../../quality/summary.mjs';
import { OLD_WORKTREE_PREFIX } from '../../lib/product.mjs';

// Their transcripts are the first product's, whose prefix its product declares (the 0.8.0 update pins it, #1973).
process.env.RT_WORKTREE_PREFIX = OLD_WORKTREE_PREFIX;

const line = (o) => JSON.stringify({ type: 'assistant', cwd: `/home/a/solution/${OLD_WORKTREE_PREFIX}564`, requestId: 'req_1', timestamp: '2026-10-07T15:00:00Z', message: { model: 'claude-opus-5-5', usage: { input_tokens: 2, cache_creation_input_tokens: 3310, cache_read_input_tokens: 852187, output_tokens: 1238, cache_creation: { ephemeral_1h_input_tokens: 3310, ephemeral_5m_input_tokens: 0 } } }, ...o });

test('a response at list prices', () => {
  const { costUsd, tokens } = price({ input_tokens: 2, cache_creation_input_tokens: 3310, cache_read_input_tokens: 852187, output_tokens: 1238, cache_creation: { ephemeral_1h_input_tokens: 3310, ephemeral_5m_input_tokens: 0 } }, 'claude-opus-5-5');
  // 2*$4 + 3310*$8 + 852187*$0.20 + 1238*$20, per million.
  assert.equal(Math.round(costUsd * 1e6), Math.round(2 * 4 + 3310 * 8 + 852187 * 0.2 + 1238 * 20));
  assert.deepEqual(tokens, { input: 2, cache_write_5m: 0, cache_write_1h: 3310, cache_read: 852187, output: 1238 });
  assert.equal(price({ cache_creation_input_tokens: 1000 }, 'claude-opus-5-5').tokens.cache_write_5m, 1000);
  assert.equal(price({ output_tokens: 1e6 }, 'claude-opus-5-5', 'fast').costUsd, 40);
  assert.equal(rateOf('claude-haiku-4-5-20251001').rate?.card.output, 5);
  assert.equal(price({ output_tokens: 10 }, '<synthetic>').costUsd, null);
  assert.equal(rateOf('claude-opus-5-7').rate, null);
  assert.equal(rateOf('claude-opus-5-5').rate?.card.input, 4);
});

test("the session's share of a car, each request once", async () => {
  assert.deepEqual([issueOf(`/x/${OLD_WORKTREE_PREFIX}560b/apps/web`), issueOf(`/x/${OLD_WORKTREE_PREFIX}564`), issueOf('/x/example-repo'), issueOf(`/x/${OLD_WORKTREE_PREFIX}abc`)], [560, 564, null, null]);
  assert.equal(entryOf(line({ type: 'user' })), null);
  assert.equal(entryOf(line({ cwd: '/home/a/solution/example-repo' })), null);
  assert.equal(entryOf(line({ message: { model: '<synthetic>', usage: { input_tokens: 0, output_tokens: 0 } } })), null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sessions-'));
  fs.mkdirSync(path.join(dir, 'p', 's1', 'subagents'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'p', 's1.jsonl'), [line({}), line({}), line({ requestId: 'req_2', cwd: `/home/a/solution/${OLD_WORKTREE_PREFIX}563` }), 'not json'].join('\n'));
  fs.writeFileSync(path.join(dir, 'p', 's1', 'subagents', 'a.jsonl'), [line({}), line({ requestId: 'req_3' })].join('\n'));
  const cacheFile = path.join(dir, 'cache.json');
  const byIssue = await sessionUsage({ root: dir, cacheFile });
  assert.deepEqual([byIssue.get(564).requests, byIssue.get(563).requests], [2, 1]);
  assert.equal((await sessionUsage({ root: dir, cacheFile })).get(564).requests, 2);
  const cheap = { models: { 'claude-opus-5-5': { input: 0, cache_write_5m: 0, cache_write_1h: 0, cache_read: 0, output: 0 } } };
  assert.equal((await sessionUsage({ root: dir, cacheFile, rates: cheap })).get(564).costUsd, 0);
});

// protects: [2863-d235f9] a machine with no RT_CLAUDE_ACCOUNTS reading another folder than ~/.claude, or none (integration)
test('[2863-d235f9] with no RT_CLAUDE_ACCOUNTS the sessions are ~/.claude/projects\'s, as before', async (t) => {
  assert.equal(process.env.RT_CLAUDE_ACCOUNTS, undefined);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'one-account-2863-'));
  const kept = process.env.HOME;
  t.after(() => {
    process.env.HOME = kept;
    fs.rmSync(home, { recursive: true, force: true });
  });
  process.env.HOME = home;
  const root = path.join(home, '.claude', 'projects');
  for (const [account, id] of [['.claude', 'req_1'], ['.claude-second', 'req_2']]) {
    fs.mkdirSync(path.join(home, account, 'projects', 'p'), { recursive: true });
    fs.writeFileSync(path.join(home, account, 'projects', 'p', 's1.jsonl'), line({ requestId: id }));
  }
  assert.deepEqual(transcriptRoots(), [root]);
  const prefix = OLD_WORKTREE_PREFIX;
  const [now, before] = [await sessionUsage({ prefix, cacheFile: path.join(home, 'a.json') }), await sessionUsage({ prefix, root, cacheFile: path.join(home, 'b.json') })];
  assert.equal(now.get(564).requests, 1);
  assert.deepEqual([...now], [...before]);
});

test('the human equivalent formula', () => {
  assert.deepEqual(['quality/sync.mjs', 'cloud-reviewer/test/x.test.mjs', 'docs/designs/a.md', 'CHANGELOG.md', 'supabase/migrations/20261010000000_x.sql', 'apps/web/src/utils/docDates.generated.json', 'pnpm-lock.yaml', 'VERSION', 'apps/web/package.json'].map(kindOf), ['code', 'tests', 'docs', 'docs', 'migration', 'skip', 'skip', 'skip', 'skip']);
  // 1 (PR) + 1.5*2 (rounds) + 200/20 + (70+0)/35 + 100/50 + 2 + 40/20 = 22
  assert.equal(humanHours({ rounds: 2, files: [{ path: 'tools/a.mjs', additions: 180, deletions: 40 }, { path: 'tools/test/a.test.mjs', additions: 70, deletions: 0 }, { path: 'docs/a.md', additions: 100, deletions: 0 }, { path: 'supabase/migrations/1.sql', additions: 40, deletions: 0 }, { path: 'pnpm-lock.yaml', additions: 5000, deletions: 3000 }] }), 22);
});

const fileDiff = ({ path: p, added = [], deleted = [], created = false, removed = false }) => [
  `diff --git a/${p} b/${p}`,
  created ? 'new file mode 100644' : removed ? 'deleted file mode 100644' : 'index 1111111..2222222 100644',
  `--- ${created ? '/dev/null' : `a/${p}`}`,
  `+++ ${removed ? '/dev/null' : `b/${p}`}`,
  `@@ -1,${deleted.length} +1,${added.length} @@`,
  ...deleted.map((l) => `-${l}`),
  ...added.map((l) => `+${l}`),
];
const githubCounts = (lines) => lines.map(({ path: p, additions, deletions }) => ({ path: p, additions, deletions }));

test('a release PR is 0 h, and only its hours are', () => {
  assert.deepEqual(['train/0.5.1', 'train/0.5.3', 'fix/713-human-hours', 'feat/train-x', null].map(isReleaseHead), [true, true, false, false, false]);
  const files = [{ path: 'apps/web/src/a.js', additions: 9000, deletions: 800 }, { path: 'docs/a.md', additions: 400, deletions: 0 }];
  assert.equal(humanHours({ files, rounds: 2, head: 'train/0.5.1' }), 0);
  const release = costRow({ pr: 703, car: { car_issue: 504, train_issue: null, branch: 'train/0.5.1' }, reviews: [{ round: '1', source: 'car-report', cost_usd: '2.5' }], tests: [{ cost_usd: '0.4' }], files, session: { requests: 10, costUsd: 1, unpriced: 0 }, newest: true });
  assert.deepEqual([release.human_hours, release.review_cost_usd, release.test_cost_usd, release.api_price_usd], [0, '2.500', '0.400', '3.900']);
  const car = costRow({ pr: 733, car: { car_issue: 458, train_issue: 708, branch: 'fix/458-property-load-order' }, files, newest: false });
  assert.equal(car.human_hours, humanHours({ files }));
  assert.equal(costRow({ pr: 703, car: { car_issue: 504, branch: null }, files, head: 'train/0.5.1', newest: false }).human_hours, 0);
});

test('a file split into several costs only its new lines', () => {
  const tests = Array.from({ length: 600 }, (_, i) => `  it('case ${i}', () => expect(f(${i})).toBe(${i}));`);
  const blanks = Array.from({ length: 50 }, () => '');
  const header = (name) => Array.from({ length: 20 }, (_, i) => `// ${name}: split from a.test.jsx by describe block, line ${i}`);
  const text = [
    ...fileDiff({ path: 'apps/web/src/test/a.test.jsx', deleted: [...tests, ...blanks, ...blanks], removed: true }),
    ...fileDiff({ path: 'apps/web/src/test/a.one.test.jsx', added: [...header('one'), ...tests.slice(0, 300).map((l) => `  ${l}`), ...blanks], created: true }),
    ...fileDiff({ path: 'apps/web/src/test/a.two.test.jsx', added: [...header('two'), ...tests.slice(300).map((l) => `\t${l}`), ...blanks], created: true }),
  ].join('\n');
  const lines = parseDiff(text);
  assert.deepEqual(lines.map((l) => [l.path, l.additions, l.deletions]), [['apps/web/src/test/a.test.jsx', 0, 700], ['apps/web/src/test/a.one.test.jsx', 370, 0], ['apps/web/src/test/a.two.test.jsx', 370, 0]]);
  const files = githubCounts(lines);
  // Before: 1 + (700/2 + 370 + 370)/35 = 32.1 -> 32.
  assert.equal(humanHours({ files }), 32);
  // Now: 600 pairs at a tenth, the 40 header lines and 100 blank lines added
  // as written, the 100 blank lines deleted at half: 1 + (60 + 140 + 50)/35 = 8.1 -> 8.
  assert.deepEqual([...movedLines(lines).entries()].map(([p, m]) => [p.split('/').pop(), m.added, m.deleted]), [['a.test.jsx', 0, 600], ['a.one.test.jsx', 300, 0], ['a.two.test.jsx', 300, 0]]);
  assert.equal(humanHours({ files, lines }), 8);
});

test('moved lines: a multiset, never above the old price', () => {
  const m = movedLines([
    { path: 'a.js', added: [], deleted: ['x', 'x', 'x', '', '   ', 'dup'] },
    { path: 'b.js', added: ['x', ' x', 'x\t', 'x', 'x', '', ' ', 'lock'], deleted: ['dup'] },
    { path: 'pnpm-lock.yaml', added: ['dup'], deleted: ['lock'] },
    { path: 'c.js', added: ['dup', 'dup', 'dup'], deleted: [] },
  ]);
  assert.deepEqual([...m.entries()], [['a.js', { added: 0, deleted: 4 }], ['b.js', { added: 3, deleted: 1 }], ['c.js', { added: 2, deleted: 0 }]]);
  const own = movedLines([{ path: 'a.js', added: [], deleted: ['dup'] }, { path: 'b.js', added: ['dup'], deleted: ['dup'] }]);
  assert.deepEqual([own.get('a.js').deleted, own.get('b.js').deleted], [0, 1]);
  const files = [{ path: 'new.js', additions: 2, deletions: 0 }];
  const lines = [{ path: 'old.js', added: [], deleted: Array.from({ length: 400 }, (_, i) => `line ${i}`) }, { path: 'new.js', added: Array.from({ length: 400 }, (_, i) => `line ${i}`), deleted: [] }];
  assert.ok(humanHours({ files, lines }) <= humanHours({ files }));
  const ordinary = [{ path: 'tools/a.mjs', additions: 180, deletions: 40 }, { path: 'tools/test/a.test.mjs', additions: 70, deletions: 0 }, { path: 'docs/a.md', additions: 100, deletions: 0 }, { path: 'supabase/migrations/1.sql', additions: 40, deletions: 0 }];
  const distinct = ordinary.map((f) => ({ path: f.path, added: Array.from({ length: f.additions }, (_, i) => `${f.path} new ${i}`), deleted: Array.from({ length: f.deletions }, (_, i) => `${f.path} old ${i}`) }));
  assert.equal(humanHours({ rounds: 2, files: ordinary, lines: distinct }), 22);
});

// protects: git's -U0 diff read as files and lines: a content line that starts like a header stays content
test('the diff reader', () => {
  const text = [
    'diff --git a/x.js b/x.js',
    'index 1111111..2222222 100644',
    '--- a/x.js',
    '+++ b/x.js',
    '@@ -1,2 +1 @@',
    '-++i;',
    '---x',
    '+++j;',
    '\\ No newline at end of file',
    'diff --git a/old.js b/new.js',
    'similarity index 100%',
    'rename from old.js',
    'rename to new.js',
    'diff --git a/i.png b/i.png',
    'Binary files a/i.png and b/i.png differ',
    ...fileDiff({ path: 'gone.js', deleted: ['a', 'b'], removed: true }),
  ].join('\n');
  assert.deepEqual(
    parseDiff(text).map((f) => [f.path, f.added, f.deleted]),
    [['x.js', ['++j;'], ['++i;', '--x']], ['new.js', [], []], ['i.png', [], []], ['gone.js', [], ['a', 'b']]],
  );
  const calls = [];
  let have = false;
  const git = (args) => {
    calls.push(args[0] === '-c' ? args[2] : args[0]);
    if (args[0] === 'cat-file') {
      if (!have) throw new Error('missing');
      return '';
    }
    if (args[0] === 'fetch') {
      have = true;
      return '';
    }
    return fileDiff({ path: 'a.js', added: ['b'], deleted: ['a'] }).join('\n');
  };
  assert.deepEqual(diffFiles('fd298d93', { git }).map((f) => [f.path, f.additions, f.deletions]), [['a.js', 1, 1]]);
  assert.deepEqual(calls, ['cat-file', 'fetch', 'cat-file', 'diff']);
  assert.equal(diffFiles('fd298d93', { git: () => { throw new Error('no such commit'); } }), null);
  assert.equal(diffFiles('not a sha; rm -rf /', { git: () => assert.fail('never run') }), null);
});

test('project-fields: a release PR, and a PR with moved lines', async () => {
  const { projectFields } = await import('../../quality/project-fields.mjs');
  const run = async ({ branch, view, diffImpl }) => {
    const car = { pr: 703, car_issue: 504, train_issue: null, branch, merge_commit: 'abc1234', opened_at: '2026-10-09T08:50:47.000Z' };
    const written = [];
    const gh = (args) => (args[1] === 'view' && args[0] === 'pr' ? JSON.stringify(view) : args[0] === 'project' && args[1] === 'view' ? 'P' : args[0] === 'project' ? JSON.stringify({ fields: Object.keys(FIELDS).map((name, i) => ({ name, id: `F${i}` })) }) : args[0] === 'issue' ? 't' : JSON.stringify({ data: { repository: { issue: { url: 'u', projectItems: { nodes: [{ id: 'I', project: { number: 2 } }] } } } } }));
    const r = await projectFields(703, { post: true, gh, readCarImpl: async () => ({ car, events: [], reviews: [{ round: '1', source: 'car-report', cost_usd: '1' }], tests: [{ cost_usd: '0.5', verdict: 'PASSED' }] }), queryImpl: async () => [], sessionsImpl: async () => new Map([[504, { requests: 1, costUsd: 2, unpriced: 0 }]]), recordImpl: async (t) => (written.push(...t.car_costs), { ok: true }), diffImpl, token: 't', startImpl: async () => null });
    return { r, row: written[0] };
  };
  const files = [{ path: 'tools/a.mjs', additions: 400, deletions: 400 }];
  const quiet = process.stderr.write;
  process.stderr.write = () => true;
  try {
    const release = await run({ branch: 'train/0.5.1', view: { files, headRefName: 'train/0.5.1', mergeCommit: { oid: 'abc1234' } }, diffImpl: () => assert.fail('a release PR is not read') });
    assert.deepEqual([release.row.human_hours, release.row.api_price_usd, release.r.values['Human equivalent (h)']], [0, '3.500', 0]);
    // 400 lines moved within the file: 1 + 1.5 + 40/20 = 4.5, where GitHub's counts alone give 1 + 1.5 + 600/20 = 32.5.
    const block = Array.from({ length: 400 }, (_, i) => `const v${i} = ${i};`);
    const seen = [];
    const moved = await run({ branch: 'feat/1-x', view: { files, headRefName: 'feat/1-x', mergeCommit: { oid: 'abc1234' } }, diffImpl: (sha) => (seen.push(sha), [{ path: 'tools/a.mjs', added: block, deleted: block }]) });
    assert.deepEqual([moved.row.human_hours, seen], [4.5, ['abc1234']]);
    const unread = await run({ branch: 'feat/1-x', view: { files, headRefName: 'feat/1-x', mergeCommit: null }, diffImpl: () => null });
    assert.equal(unread.row.human_hours, 32.5);
  } finally {
    process.stderr.write = quiet;
  }
});

// protects: [1810-d92ce8] the backfill's train status and car summary read from a local copy that has not pulled the rows it just wrote
test('the backfill: only the hours change, the rest copied as it is', async () => {
  const latest = { pr: '626', recorded_at: '1791500000', source: 'project-fields', car_issue: '474', review_cost_usd: '3.100', test_cost_usd: '0.900', session_requests: '812', session_cost_usd: '61.234', api_price_usd: '65.234', human_hours: '237' };
  assert.deepEqual(backfillRow(latest, 98.5, '2026-10-10T08:00:00.000Z'), { pr: 626, recorded_at: '2026-10-10T08:00:00.000Z', source: SOURCE, car_issue: 474, review_cost_usd: '3.100', test_cost_usd: '0.900', session_requests: 812, session_cost_usd: '61.234', api_price_usd: '65.234', human_hours: 98.5 });
  const release = recompute({ cost: { pr: '703', car_issue: '504', human_hours: '296.5' }, car: { branch: 'train/0.5.1', train_issue: null }, files: [{ path: 'a.js', additions: 5000, deletions: 0 }] });
  assert.deepEqual([release.old, release.next, release.changed], [296.5, 0, true]);
  assert.match(release.why[0], /release PR \(train\/0\.5\.1\)/);
  const drift = recompute({ cost: { pr: '9', car_issue: '8', human_hours: '2' }, car: { branch: 'feat/8-x', train_issue: '7' }, reviews: [{ round: '1', source: 'car-report' }, { round: null, source: 'codex-train' }], files: [{ path: 'a.js', additions: 20, deletions: 0 }], lines: [{ path: 'a.js', added: ['k'], deleted: [] }] });
  assert.deepEqual([drift.next, drift.why], [3.5, ["the old formula on today's inputs gives 3.5 h (rounds now 1) +1.5 h"]]);
  assert.deepEqual(trainsOf([release, drift]), [7, 504]);
  const carPrs = new Map([[474, [626]], [605, [639, 640]]]);
  assert.deepEqual([...boardTotals([474, 605], { rows: [{ pr: 626, car_issue: 474, human_hours: 98.5 }, { pr: 640, car_issue: 605, human_hours: 43 }], carPrs })], [[474, 98.5]]);

  const block = Array.from({ length: 70 }, (_, i) => `expect(v${i}).toBe(${i});`);
  const files = { 626: [{ path: 't/a.test.js', additions: 70, deletions: 70 }], 703: [{ path: 'a.js', additions: 3500, deletions: 0 }], 733: [{ path: 'b.js', additions: 20, deletions: 0 }] };
  const stored = [
    { pr: '626', recorded_at: '1', source: 'project-fields', car_issue: '474', review_cost_usd: '3.100', test_cost_usd: '0.900', session_requests: null, session_cost_usd: null, api_price_usd: null, human_hours: '4' },
    { pr: '703', recorded_at: '1', source: 'project-fields', car_issue: '504', review_cost_usd: '0.500', test_cost_usd: '0.300', session_requests: '0', session_cost_usd: '0.000', api_price_usd: '0.800', human_hours: '176' },
    { pr: '733', recorded_at: '1', source: 'project-fields', car_issue: '458', review_cost_usd: '1.000', test_cost_usd: '0.500', session_requests: '5', session_cost_usd: '1.000', api_price_usd: '2.500', human_hours: '2' },
  ];
  const priced = { ...stored[0], recorded_at: '2', session_requests: '812', session_cost_usd: '61.234', api_price_usd: '65.234' };
  const cars = [
    { pr: '626', car_issue: '474', train_issue: '616', branch: 'feat/474-split-slow-tests', merge_commit: 'aaaaaaa', merged_at: '1791500000' },
    { pr: '703', car_issue: '504', train_issue: null, branch: 'train/0.5.1', merge_commit: 'bbbbbbb', merged_at: '1791500000' },
    { pr: '733', car_issue: '458', train_issue: '708', branch: 'fix/458-x', merge_commit: 'ccccccc', merged_at: '1791500000' },
  ];
  const go = async (post, { store = stored, onBoard = { 474: 4, 504: 0, 458: 2 } } = {}) => {
    let costReads = 0;
    const queryImpl = async (q) => {
      if (/FROM `\{\{project\}\}\.\{\{dataset\}\}\.car_costs_latest` WHERE repo = '\{\{repo\}\}' ORDER BY pr/.test(q)) return store;
      if (/review_runs_latest/.test(q)) return [];
      if (/SELECT pr, car_issue FROM `\{\{project\}\}\.\{\{dataset\}\}\.cars_latest` WHERE car_issue IN/.test(q)) return cars.map(({ pr, car_issue }) => ({ pr, car_issue }));
      if (/cars_latest/.test(q)) return cars;
      if (/car_costs_latest` WHERE pr IN/.test(q)) return (costReads++, [priced, store[1]]);
      if (/car_costs_latest` WHERE car_issue IN/.test(q)) return store === stored ? [priced, ...store.slice(1)] : store;
      return [];
    };
    const writes = { rows: [], graphql: [], status: [], history: 0, summaries: [], stores: [] };
    const gh = (args) => {
      if (args[0] === 'pr') {
        const pr = Number(args[2]);
        const car = cars.find((c) => Number(c.pr) === pr);
        return JSON.stringify({ files: files[pr], headRefName: car.branch, mergeCommit: { oid: car.merge_commit } });
      }
      if (args[0] === 'project' && args[1] === 'view') return 'P';
      if (args[0] === 'project') return JSON.stringify({ fields: Object.keys(FIELDS).map((name, i) => ({ name, id: `F${i}` })) });
      const q = args.find((a) => String(a).startsWith('query=')) ?? '';
      if (/^query=mutation/.test(q)) return (writes.graphql.push(q), '{}');
      const issue = Number(args.find((a) => /^n=/.test(String(a)))?.slice(2));
      return JSON.stringify({ data: { repository: { issue: { url: 'u', projectItems: { nodes: [{ id: `I${issue}`, project: { number: 2 }, fieldValues: { nodes: [{ number: onBoard[issue], field: { id: 'F14', name: 'Human equivalent (h)' } }] } }] } } } } });
    };
    const log = [];
    const r = await backfill({
      post,
      gh,
      queryImpl,
      token: 't',
      settleMs: 0,
      diffImpl: (sha) => (sha === 'aaaaaaa' ? [{ path: 't/a.test.js', added: block, deleted: block }] : sha === 'bbbbbbb' ? assert.fail('a release PR is not read') : [{ path: 'b.js', added: ['new'], deleted: [] }]),
      recordImpl: async (t) => (writes.rows.push(...t.car_costs), { ok: true }),
      statusImpl: async (train, o) => (writes.status.push(train), writes.stores.push(['status', o.from]), { ok: true }),
      hasStatusImpl: (train) => (train === 616 ? { id: 1 } : null),
      summaryImpl: async (pr, o) => (writes.summaries.push(pr), writes.stores.push(['summary', o.from]), { ok: true }),
      hasSummaryImpl: (issue) => (issue === 474 ? { id: 2 } : null),
      historyImpl: async () => (writes.history++, { ok: true, issue: 557 }),
      log: (s) => log.push(s),
      now: () => '2026-10-10T08:00:00.000Z',
    });
    return { r, writes, log, costReads };
  };
  const dry = await go(false);
  assert.deepEqual(dry.r.changes.map((c) => [c.pr, c.old, c.next]), [[626, 4, 1], [703, 176, 0]]);
  assert.ok(dry.log.some((l) => /^#626 \(car #474, train #616\): 4 → 1 h · 70 moved lines −3 h$/.test(l)), dry.log.join('\n'));
  assert.deepEqual([dry.writes.rows.length, dry.writes.graphql.length, dry.writes.status.length, dry.writes.history], [0, 0, 0, 0]);
  const wet = await go(true);
  assert.deepEqual(wet.writes.rows.map((w) => [w.pr, w.human_hours, w.session_cost_usd, w.api_price_usd, w.source]), [[626, 1, '61.234', '65.234', SOURCE], [703, 0, '0.000', '0.800', SOURCE]]);
  assert.equal(wet.writes.graphql.length, 1);
  assert.match(wet.writes.graphql[0], /itemId: "I474".*number: 1 }/s);
  assert.deepEqual([wet.writes.status, wet.writes.history], [[616], 1]);
  assert.deepEqual(wet.writes.summaries, [626]);
  assert.deepEqual(wet.writes.stores, [['status', 'write'], ['summary', 'write']], 'both read the store its rows went to');
  assert.ok(wet.log.includes('car #504: no summary comment, none made'), wet.log.join('\n'));
  const done = [{ ...priced, recorded_at: '3', source: SOURCE, human_hours: 1 }, { ...stored[1], recorded_at: '3', source: SOURCE, human_hours: 0 }, stored[2]];
  const again = await go(true, { store: done });
  assert.deepEqual([again.r.changes.length, again.writes.rows.length, again.costReads], [0, 0, 0]);
  assert.deepEqual(again.writes.graphql.map((q) => q.match(/itemId: "(I\d+)"/)[1]), ['I474']);
  assert.deepEqual([again.writes.status, again.writes.history], [[616], 1]);
});

// protects: the session counts on the newest PR only; an unknown part makes the price unknown
test("a PR's cost row", () => {
  const reviews = [{ round: '1', source: 'car-report', cost_usd: '1.2' }, { round: null, source: 'codex-train', cost_usd: '0.4' }];
  const tests = [{ cost_usd: '0.2' }];
  const session = { requests: 151, costUsd: 12.62, unpriced: 0 };
  const row = costRow({ pr: 549, car: { car_issue: 488 }, reviews, tests, files: [], session, newest: true, recordedAt: '2026-10-07T15:00:00.000Z' });
  assert.deepEqual([row.review_cost_usd, row.test_cost_usd, row.session_requests, row.session_cost_usd, row.api_price_usd, row.human_hours], ['1.600', '0.200', 151, '12.620', '14.420', 2.5]);
  const older = costRow({ pr: 548, car: { car_issue: 488 }, reviews, tests, session, newest: false });
  assert.deepEqual([older.session_cost_usd, older.api_price_usd], ['0.000', '1.800']);
  assert.equal(costRow({ pr: 549, car: { car_issue: 488 }, reviews, tests, session: null, newest: true }).api_price_usd, null);
});

test('the summary and the history show them', () => {
  const car = { pr: 549, car_issue: 488, version: '0.1.207', state: 'MERGED' };
  assert.match(renderCarSummary({ car, costs: { api_price_usd: '16.691', api_unknown: '0', session_cost_usd: '12.62', human_hours: '65' } }), /\*\*For reference:\*\* at commercial prices \$16\.69, of which the Claude session that drove the car \$12\.62 · human equivalent 65 h/);
  assert.match(renderCarSummary({ car, costs: { api_price_usd: '3', api_unknown: '1', session_cost_usd: null, human_hours: '5' } }), /at commercial prices unknown \(a part has no price\)/);
  const body = renderHistory({ trains: [{ train_issue: '485', started_at: '2026-10-07T00:00:00Z', cars: '9', merged: '9', api_price_usd: '120.5', api_price_unknown: '1', human_hours: '310.5', to_pay_usd: '0' }] });
  assert.match(body.split('\n').find((l) => l.startsWith('| [#485]')), /\| \$120\.50 \+ 1 unknown \| 311 \|$/);
});

test('project-fields: a redone car, totals in memory, a missing transcript', async () => {
  const { projectFields } = await import('../../quality/project-fields.mjs');
  const car = { pr: 549, car_issue: 488, train_issue: null, version: '0.1.207', opened_at: '2026-10-07T08:50:47.000Z' };
  const readCarImpl = async () => ({ car, events: [], reviews: [{ round: '1', source: 'car-report', cost_usd: '1' }], tests: [{ cost_usd: '0.5', verdict: 'PASSED' }] });
  const older = { pr: '548', car_issue: '488', review_cost_usd: '2', test_cost_usd: '1', session_requests: '40', session_cost_usd: '9', api_price_usd: '12', human_hours: '10' };
  const written = [];
  const recordImpl = async (t) => (written.push(...t.car_costs), { ok: true });
  const queryImpl = (stored) => async (sql) => (sql.includes('FROM `{{project}}.{{dataset}}.cars_latest`') ? [{ pr: '548', opened_at: '1791360000' }] : sql.includes('pr != 549') ? [older] : stored);
  const gh = (args) => (args[1] === 'view' && args[0] === 'pr' ? JSON.stringify({ files: [], headRefName: 'feat/1-x', mergeCommit: null }) : args[0] === 'project' && args[1] === 'view' ? 'P' : args[0] === 'project' ? JSON.stringify({ fields: Object.keys(FIELDS).map((name, i) => ({ name, id: `F${i}` })) }) : args[0] === 'issue' ? 't' : JSON.stringify({ data: { repository: { issue: { url: 'u', projectItems: { nodes: [{ id: 'I', project: { number: 2 } }] } } } } }));
  const sessionsImpl = async () => new Map([[488, { requests: 151, costUsd: 12.62, unpriced: 0 }]]);
  const errs = [];
  const write = process.stderr.write;
  process.stderr.write = (s) => (errs.push(String(s)), true);
  let r;
  try {
    r = await projectFields(549, { post: true, gh, readCarImpl, queryImpl: queryImpl([]), sessionsImpl, recordImpl, token: 't', startImpl: async () => null });
  } finally {
    process.stderr.write = write;
  }
  assert.equal(r.ok, true, errs.join(""));
  assert.deepEqual(written.map((w) => [w.pr, w.session_cost_usd, w.api_price_usd]), [[549, '12.620', '14.120'], [548, '0.000', '3.000']]);
  assert.equal(r.values['API price (USD)'], 17.12);
  written.length = 0;
  await projectFields(549, { post: true, gh, readCarImpl, queryImpl: queryImpl([{ session_requests: '151', session_cost_usd: '12.62' }]), sessionsImpl: async () => new Map(), recordImpl, token: 't', startImpl: async () => null });
  assert.equal(written[0].session_cost_usd, '12.620');
});

test('project-fields: an older unknown session, and a PR with no row yet', async () => {
  const { projectFields } = await import('../../quality/project-fields.mjs');
  const car = { pr: 549, car_issue: 488, train_issue: null, version: '0.1.207', opened_at: '2026-10-07T08:50:47.000Z' };
  const readCarImpl = async () => ({ car, events: [], reviews: [{ round: '1', source: 'car-report', cost_usd: '1' }], tests: [{ cost_usd: '0.5', verdict: 'PASSED' }] });
  const older = { pr: '548', car_issue: '488', review_cost_usd: '2', test_cost_usd: '1', session_requests: null, session_cost_usd: null, api_price_usd: null, human_hours: '10' };
  const gh = (args) => (args[1] === 'view' && args[0] === 'pr' ? JSON.stringify({ files: [], headRefName: 'feat/1-x', mergeCommit: null }) : args[0] === 'project' && args[1] === 'view' ? 'P' : args[0] === 'project' ? JSON.stringify({ fields: Object.keys(FIELDS).map((name, i) => ({ name, id: `F${i}` })) }) : args[0] === 'issue' ? 't' : JSON.stringify({ data: { repository: { issue: { url: 'u', projectItems: { nodes: [{ id: 'I', project: { number: 2 } }] } } } } }));
  const sessionsImpl = async () => new Map([[488, { requests: 151, costUsd: 12.62, unpriced: 0 }]]);
  const run = async (others, rows) => {
    const written = [];
    const queryImpl = async (sql) => (sql.includes('FROM `{{project}}.{{dataset}}.cars_latest`') ? others : sql.includes('pr != 549') ? rows : []);
    const r = await projectFields(549, { post: true, gh, readCarImpl, queryImpl, sessionsImpl, recordImpl: async (t) => (written.push(...t.car_costs), { ok: true }), token: 't', startImpl: async () => null });
    return { r, written };
  };
  const quiet = process.stderr.write;
  process.stderr.write = () => true;
  try {
    const a = await run([{ pr: '548', opened_at: '1791360000' }], [older]);
    assert.deepEqual(a.written.map((w) => [w.pr, w.session_cost_usd, w.api_price_usd]), [[549, '12.620', '14.120'], [548, '0.000', '3.000']]);
    assert.equal(a.r.values['API price (USD)'], 17.12);
    const b = await run([{ pr: '548', opened_at: '1791360000' }, { pr: '547', opened_at: '1791350000' }], [older]);
    assert.equal(b.r.values['API price (USD)'], null);
    assert.equal(b.r.values['Human equivalent (h)'], null);
  } finally {
    process.stderr.write = quiet;
  }
});
