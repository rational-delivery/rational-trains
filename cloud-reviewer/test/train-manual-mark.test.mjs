import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  MANUAL_MARK,
  ensureTrainOption,
  hasMark,
  isManualCar,
  labelOf,
  manualLineDone,
  manualLineOf,
  manualOf,
  optionName,
  unrecordedLineNote,
  prFiles,
  namesAt,
  readManual,
  trainLabel,
  truthRef,
  trainSteps,
  withFlagsOf,
  withMark,
} from '../../quality/project-fields.mjs';
import { trainBoard } from '../../quality/train-board.mjs';
import { markTable, trainMarks } from '../../quality/train-marks.mjs';
import { productRoot } from '../../lib/system-root.mjs';

const ROOT = productRoot();
// No journal and no close-outs in these tests: a test never reaches BigQuery or GitHub's search.
const OFFLINE = { journalImpl: async () => { throw new Error('no journal in this test'); }, closeOutsImpl: () => new Map() };
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

const NOTHING = { body: '**Manual:** none', cars: [], migrations: [], functions: [] };

test("the label: the mark after the flags, before the closing dot", () => {
  assert.equal(MANUAL_MARK, '\u{1FAF5}\u{26CF}\u{FE0F}');
  assert.equal(trainLabel({ kind: 'cart', started: '2026-10-09', shortName: 'Cart', version: '0.5.3', flags: 1, manual: true }), '🛒 · 2026-10-09 · Cart · v0.5.3 · 🚩 · 🫵⛏️ ·');
  assert.equal(trainLabel({ kind: 'cart', started: '2026-10-09', shortName: 'Cart', version: '0.5.3', manual: true }), '🛒 · 2026-10-09 · Cart · v0.5.3 · 🫵⛏️ ·');
  assert.equal(trainLabel({ started: '2026-10-07', shortName: 'Valuables Post-Launch', version: '0.5.3', flags: 2, manual: true }), '🚅 · 2026-10-07 · Valuables Post-Launch · v0.5.3 · 🚩🚩 · 🫵⛏️ ·');
  assert.equal(trainLabel({ kind: 'ambulance', started: '2026-10-09', shortName: 'Ambulance #1', manual: true }), '🚑💉 · 2026-10-09 · Ambulance #1 · 🫵⛏️ ·');
  for (const manual of [false, null, undefined]) assert.equal(trainLabel({ kind: 'cart', started: 'd', shortName: 'N', version: '0.5.3', flags: 1, manual }), '🛒 · d · N · v0.5.3 · 🚩 ·');
  const issue = { title: 'Autopilot train: Cart', body: '**Kind:** cart\n**Short name:** Cart\n**Version:** 0.5.3', cars: [] };
  assert.deepEqual(labelOf({ train: 708, issue, started: '2026-10-09', versions: [], registry: '', manual: true }), { label: '🛒 · 2026-10-09 · Cart · v0.5.3 · 🫵⛏️ ·', relabel: true });
  assert.deepEqual(labelOf({ train: 708, issue, started: '2026-10-09', versions: [], registry: '' }), { label: '🛒 · 2026-10-09 · Cart · v0.5.3 ·', relabel: true });
});

test('withFlagsOf puts kept flags before the mark', () => {
  assert.equal(withFlagsOf('🛒 · d · Cart · v0.5.3 · 🫵⛏️ ·', '🛒 · d · Cart · v0.5.3 · 🚩🚩 ·'), '🛒 · d · Cart · v0.5.3 · 🚩🚩 · 🫵⛏️ ·');
  assert.equal(withFlagsOf('🛒 · d · Cart · v0.5.3 · 🫵⛏️ ·', '🛒 · d · Cart · v0.5.3 · 🚩🚩 · 🫵⛏️ ·'), '🛒 · d · Cart · v0.5.3 · 🚩🚩 · 🫵⛏️ ·');
  assert.equal(withFlagsOf('🛒 · d · Cart · 🚩 · 🫵⛏️ ·', 'old · 🚩🚩🚩 ·'), '🛒 · d · Cart · 🚩🚩🚩 · 🫵⛏️ ·', 'more flags before: the run grows in place');
  assert.equal(withFlagsOf('🛒 · d · Cart · 🚩🚩 · 🫵⛏️ ·', 'old · 🚩 ·'), '🛒 · d · Cart · 🚩🚩 · 🫵⛏️ ·', 'fewer before: the label as it is');
  assert.equal(withFlagsOf('🚅 · d · N ·', '🚅 · d · N · 🚩🚩 · 🫵⛏️ ·'), '🚅 · d · N · 🚩🚩 ·');
});

test('the mark on and off, and the name an option gets', () => {
  const plain = '🚅 · 2026-10-09 · Train Ops · v0.5.2 ·';
  const marked = '🚅 · 2026-10-09 · Train Ops · v0.5.2 · 🫵⛏️ ·';
  assert.equal(withMark(plain, true), marked);
  assert.equal(withMark(marked, true), marked, 'once');
  assert.equal(withMark(marked, false), plain);
  assert.equal(withMark(plain, false), plain);
  assert.equal(withMark('🚄 2026-10-07 · #588 · Phase 4 close-out (#584 →…', true), '🚄 2026-10-07 · #588 · Phase 4 close-out (#584 →… · 🫵⛏️ ·', 'a name from before #605');
  assert.equal(withMark(withMark('🚄 2026-10-07 · #588 · x', true), false), '🚄 2026-10-07 · #588 · x ·');
  assert.deepEqual([hasMark(marked), hasMark(plain), hasMark(null)], [true, false, false]);
  // A name GitHub stored without the U+FE0F still carries the mark: kept as stored, removable.
  const stored = marked.replace('\u{FE0F}', '');
  assert.notEqual(stored, marked);
  assert.deepEqual([hasMark(stored), withMark(stored, true), withMark(stored, false)], [true, stored, plain]);

  const label = '🚅 · 2026-10-09 · Train Ops · v0.5.2 · 🫵⛏️ ·';
  assert.equal(optionName({ old: plain, label, manual: true }), marked);
  assert.equal(optionName({ old: marked, label: plain, manual: false }), plain);
  assert.equal(optionName({ old: marked, label: plain, manual: null }), marked);
  assert.equal(optionName({ old: plain, label: plain, manual: null }), plain);
  assert.equal(optionName({ old: marked, label: plain }), marked, 'a caller that read no steps');
  assert.equal(optionName({ old: '🚅 · 2026-10-09 · Old name · 🚩 ·', label: 'ignored', relabel: false, manual: true }), '🚅 · 2026-10-09 · Old name · 🚩 · 🫵⛏️ ·');
  assert.equal(optionName({ old: '🚅 · 2026-10-09 · Old name · 🚩 · 🫵⛏️ ·', label: 'ignored', relabel: false, manual: false }), '🚅 · 2026-10-09 · Old name · 🚩 ·');
  assert.equal(optionName({ old: '🚅 · 2026-10-09 · Old name · 🫵⛏️ ·', label: 'ignored', relabel: false, manual: null }), '🚅 · 2026-10-09 · Old name · 🫵⛏️ ·');
  assert.equal(optionName({ old: '🛒 · d · Cart · 🚩🚩 ·', label: '🛒 · d · Cart · 🫵⛏️ ·', manual: true }), '🛒 · d · Cart · 🚩🚩 · 🫵⛏️ ·');
});

test('the Manual line: none and done close it', () => {
  assert.equal(manualLineOf("**Manual:** after the release, the owner installs the dispatcher's cron (`rational-trains/train/dispatch.sh --install`, in manual mode)."), "after the release, the owner installs the dispatcher's cron (rational-trains/train/dispatch.sh --install, in manual mode)");
  assert.equal(manualLineOf('**Manual:** none'), 'none');
  assert.equal(manualLineOf('Manual: None.'), 'None');
  assert.equal(manualLineOf('**Manual:** done (2026-10-09): the cron installed'), 'done (2026-10-09): the cron installed');
  assert.equal(manualLineOf('**Manual:** <none, or what the owner does>'), null);
  assert.equal(manualLineOf('<!--\n**Manual:** before the start, x\n-->\n**Short name:** A'), null);
  assert.equal(manualLineOf('**Manual, after the train (the owner, in manual mode, dev first):**\n- apply x'), null);
  assert.equal(manualLineOf(''), null);
  for (const line of ['none', 'None', 'done', 'Done: all of it', 'done, 2026-10-09']) assert.equal(manualLineDone(line), true, line);
  for (const line of ['decided at step 0, from the owner\'s decisions', 'before the start, PostHog', 'nonetheless', 'undone']) assert.equal(manualLineDone(line), false, line);
  for (const title of ['Valuables 8/8 (manual, final): schema migration', 'New Release Process 0 (manual, before the train)', 'Watchlist 3/3 (Manual, after the train)']) assert.equal(isManualCar(title), true, title);
  for (const title of ['Autopilot train (draft): Service 0.5.5 (#688 manual, #689)', 'manual mode docs', null]) assert.equal(isManualCar(title), false, String(title));
});

// protects: [2085-da582c] each rule's label, a function's in the words that name no product
test('manualOf: each rule alone, none, done, and unread', () => {
  assert.deepEqual(manualOf(NOTHING), { manual: false, open: [], done: [{ rule: 'line', what: 'none' }], unread: [] });
  assert.equal(manualOf({ ...NOTHING, body: '' }).manual, false, 'no line at all: no step');
  assert.deepEqual(manualOf({ ...NOTHING, body: '**Manual:** before the start, the owner sets PostHog\'s billing limits to $0.' }).open, [{ rule: 'line', what: "before the start, the owner sets PostHog's billing limits to $0" }]);
  assert.equal(manualOf({ ...NOTHING, body: '**Manual:** done: billing limits set.' }).manual, false);
  const car = { number: 688, title: 'Service 0 (manual, before the train): the GCP script', open: true };
  assert.deepEqual(manualOf({ ...NOTHING, cars: [car, { number: 689, title: 'Service 1', open: true }] }).open, [{ rule: 'car', what: '#688' }]);
  assert.equal(manualOf({ ...NOTHING, cars: [{ ...car, open: false }] }).manual, false);
  assert.deepEqual(manualOf({ ...NOTHING, migrations: [{ file: '20261016000000_x.sql', applied: false }] }).open, [{ rule: 'migration', what: '20261016000000_x.sql' }]);
  assert.equal(manualOf({ ...NOTHING, migrations: [{ file: '20261016000000_x.sql', applied: true }] }).manual, false);
  assert.deepEqual(manualOf({ ...NOTHING, functions: [{ name: 'property-price-suggest', deployed: false }] }).open, [{ rule: 'function', what: 'property-price-suggest' }]);
  assert.equal(manualOf({ ...NOTHING, functions: [{ name: 'property-price-suggest', deployed: true }] }).manual, false);
  for (const part of [{ body: null }, { cars: null }, { migrations: null }, { functions: null }, { migrations: [{ file: 'a.sql', applied: null }] }, { functions: [{ name: 'f', deployed: null }] }, { cars: [{ number: 1, title: 'X (manual)', open: null }] }, { cars: [{ number: 1, title: null, open: true }] }]) {
    assert.equal(manualOf({ ...NOTHING, ...part }).manual, null, JSON.stringify(part));
  }
  assert.equal(manualOf({}).manual, null, 'nothing read');
  const both = manualOf({ body: '**Manual:** after the release, x', cars: null, migrations: null, functions: null });
  assert.equal(both.manual, true);
  assert.deepEqual(both.unread, ['the cars', 'the migrations', 'the Supabase functions']);
});

test("the steps a train's files leave", () => {
  const files = [
    { pr: 2, mergedAt: '2026-10-09T12:31:14Z', path: 'supabase/functions/property-price-suggest/index.ts', change: 'MODIFIED' },
    { pr: 1, mergedAt: '2026-10-09T05:14:18Z', path: 'supabase/functions/property-price-suggest/index.ts', change: 'MODIFIED' },
    { pr: 1, mergedAt: '2026-10-09T05:14:18Z', path: 'supabase/functions/_shared/openai.ts', change: 'MODIFIED' },
    { pr: 1, mergedAt: '2026-10-09T05:14:18Z', path: 'supabase/migrations/20261014000000_watchlist.sql', change: 'ADDED' },
    { pr: 1, mergedAt: '2026-10-09T05:14:18Z', path: 'supabase/migrations/20261016000000_gone.sql', change: 'ADDED' },
    { pr: 2, mergedAt: '2026-10-09T12:31:14Z', path: 'supabase/migrations/20261016000000_gone.sql', change: 'DELETED' },
    { pr: 2, mergedAt: '2026-10-09T12:31:14Z', path: 'supabase/migrations/20261017000000_renamed.sql', change: 'RENAMED' },
    { pr: 2, mergedAt: '2026-10-09T12:31:14Z', path: 'supabase/migrations/20261015000000_holdings_import_coverage.sql', change: 'MODIFIED' },
    { pr: 2, mergedAt: '2026-10-09T12:31:14Z', path: 'supabase/functions/old-one/index.ts', change: 'DELETED' },
    { pr: 1, mergedAt: '2026-10-09T05:14:18Z', path: 'supabase/functions/country-inflation/helper.ts', change: 'DELETED' },
    { pr: 2, mergedAt: '2026-10-09T12:31:14Z', path: 'supabase/migrations/README.md', change: 'ADDED' },
  ];
  assert.deepEqual(trainSteps(files), {
    migrations: [
      { file: '20261014000000_watchlist.sql', version: '20261014000000' },
      { file: '20261017000000_renamed.sql', version: '20261017000000' },
    ],
    functions: [
      { name: 'property-price-suggest', since: '2026-10-09T12:31:14Z' },
      { name: 'country-inflation', since: '2026-10-09T05:14:18Z' },
      { name: 'old-one', since: '2026-10-09T12:31:14Z' },
    ],
  });
  assert.deepEqual(trainSteps([]), { migrations: [], functions: [] });
});

const http404 = () => Object.assign(new Error('Command failed: gh api'), { stderr: 'gh: Not Found (HTTP 404)' });

// `tree`: { ref: { dir: [names] } } per branch; `ahead`: how far each branch is ahead of main.
const commitSaid = (sha) => JSON.stringify({ sha, parents: [], author: null, commit: { message: '', author: { name: 'x', email: 'x@example.com', date: '2026-10-09T00:00:00Z' }, committer: { date: '2026-10-09T00:00:00Z' } } });

function standIn({ body = '**Manual:** none', cars = [], prs = {}, rest = {}, options = [], tree = {}, ahead = {}, merged = {}, tips = {} } = {}) {
  const calls = [];
  let opts = options;
  const gh = (args) => {
    calls.push(args);
    if (args[0] === 'pr' && args[1] === 'list') {
      const [of, base] = ['--head', '--base'].map((name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null));
      return JSON.stringify(of ? (tips[of]?.mergedHeads ?? []).map((headRefOid) => ({ headRefOid, isCrossRepository: false })) : (merged[base] ?? []).map((number) => ({ number })));
    }
    const tip = String(args[1] ?? '').match(/\/commits\/refs\/heads\/(.+)$/);
    if (args[0] === 'api' && tip) return commitSaid(tips[tip[1]]?.sha ?? '0'.repeat(40));
    const compare = String(args[1] ?? '').match(/\/compare\/main\.\.\.(.+)$/);
    if (args[0] === 'api' && compare) {
      if (!(compare[1] in ahead)) throw http404();
      return String(ahead[compare[1]]);
    }
    const contents = String(args[1] ?? '').match(/\/contents\/(.+)\?ref=(.+)$/);
    if (args[0] === 'api' && contents) {
      const names = tree[contents[2]]?.[contents[1]];
      if (!names) throw http404();
      return names.join('\n');
    }
    const q = String(args.find((a) => String(a).startsWith('query=')) ?? '');
    if (q.includes('subIssues(first: 100) { nodes { number title state repository')) {
      const repository = { nameWithOwner: 'example-owner/example-repo' };
      return JSON.stringify({ data: { repository: { issue: { repository, title: 'Autopilot train: T', body, createdAt: '2026-10-09T10:00:00Z', subIssues: { nodes: cars.map((c) => ({ ...c, repository })) } } } } });
    }
    if (q.includes(': pullRequest(number:')) {
      const repository = {};
      for (const [, n] of q.matchAll(/p(\d+): pullRequest/g)) if (prs[n]) repository[`p${n}`] = prs[n];
      return JSON.stringify({ data: { repository } });
    }
    if (args[0] === 'api' && args[1] === '--paginate') return rest[String(args[2]).match(/pulls\/(\d+)\//)[1]] ?? '';
    if (q.startsWith('query=query { node(')) return JSON.stringify({ data: { node: { options: opts } } });
    if (q.includes('updateProjectV2Field')) {
      opts = [...q.matchAll(/\{ (?:id: "([^"]+)", )?name: "([^"]+)", color: (\w+), description: "([^"]*)" \}/g)].map(([, id, name, color, description]) => ({ id: id ?? 'oNew', name, color, description }));
      return JSON.stringify({ data: { updateProjectV2Field: { projectV2Field: { options: opts } } } });
    }
    if (args[0] === 'project' && args[1] === 'view') return 'P';
    if (args[0] === 'project' && args[1] === 'field-list') return JSON.stringify({ fields: [{ id: 'PVTSSF_lAHODiDm884BjIEozhku5XA', name: 'Train', options: (opts ?? []).map((o) => ({ id: o.id, name: o.name })) }, { id: 'C', name: 'Car #' }] });
    if (q.includes('projectItems')) return JSON.stringify({ data: { repository: { issue: { url: 'u', projectItems: { nodes: [{ id: 'I', project: { number: 2 } }] } } } } });
    return '{}';
  };
  return { gh, calls, options: () => opts };
}

const pr = (mergedAt, files, totalCount = files.length, baseRefName = 'main') => ({ merged: mergedAt != null, mergedAt, baseRefName, files: { totalCount, nodes: files.map(([path, changeType]) => ({ path, changeType })) } });

test("the train's PR files, read surely", () => {
  const { gh, calls } = standIn({
    prs: {
      1: pr('2026-10-09T05:14:18Z', [['a.js', 'MODIFIED']]),
      2: pr(null, [['supabase/migrations/20261016000000_x.sql', 'ADDED']]),
      3: pr('2026-10-09T06:00:00Z', [['b.js', 'ADDED']], 140),
    },
    rest: { 3: 'added\tsupabase/migrations/20261016000000_big.sql\nremoved\tc.js\n'.repeat(1) + Array.from({ length: 138 }, (_, i) => `modified\tf${i}.js`).join('\n') },
  });
  const files = prFiles([1, 2, 3, 3], { gh });
  assert.equal(calls.filter((a) => String(a.at(-1)).includes(': pullRequest(')).length, 1, 'one request for all three');
  assert.deepEqual(files.filter((f) => f.pr === 1), [{ pr: 1, mergedAt: '2026-10-09T05:14:18Z', base: 'main', path: 'a.js', change: 'MODIFIED' }]);
  assert.equal(files.some((f) => f.pr === 2), false, 'an unmerged PR adds nothing');
  assert.equal(files.filter((f) => f.pr === 3).length, 140);
  assert.deepEqual(files.find((f) => f.path.endsWith('_big.sql')), { pr: 3, mergedAt: '2026-10-09T06:00:00Z', base: 'main', path: 'supabase/migrations/20261016000000_big.sql', change: 'ADDED' });
  assert.equal(files.find((f) => f.path === 'c.js').change, 'DELETED');
  // 26 PRs: two requests.
  const many = standIn({ prs: Object.fromEntries(Array.from({ length: 26 }, (_, i) => [i + 1, pr('2026-10-09T05:00:00Z', [])])) });
  prFiles(Array.from({ length: 26 }, (_, i) => i + 1), { gh: many.gh });
  assert.equal(many.calls.length, 2);
  assert.throws(() => prFiles([9], { gh: () => JSON.stringify({ errors: [{ message: 'rate limited' }] }) }), /could not be read \(rate limited\)/);
  assert.throws(() => prFiles([9], { gh: standIn({ prs: {} }).gh }), /PR #9 could not be read/);
  assert.throws(() => prFiles([3], { gh: standIn({ prs: { 3: pr('2026-10-09T06:00:00Z', [], 140) }, rest: { 3: 'added\tx.js' } }).gh }), /1 of its 140 files read/);
  assert.deepEqual(prFiles([], { gh: () => assert.fail('no PRs, no request') }), []);
});

test('readManual: every rule from its source, a failed read unread', async () => {
  const prs = {
    501: pr('2026-10-09T05:14:18Z', [['supabase/migrations/20261014000000_watchlist.sql', 'ADDED'], ['supabase/functions/property-price-suggest/index.ts', 'MODIFIED']]),
    502: pr('2026-10-09T12:31:14Z', [['supabase/functions/property-price-suggest/index.ts', 'MODIFIED']]),
  };
  const queryImpl = async (sql) => (/_latest` WHERE train_issue IN \(504\)/.test(sql) ? [] : (assert.match(sql, /cars_latest` WHERE train_issue = 504 AND repo = '\{\{repo\}\}'$/), [{ pr: '501' }, { pr: '502' }]));
  const applied = async ({ files }) => (assert.deepEqual(files, [{ version: '20261014000000', name: '20261014000000_watchlist.sql' }]), { envs: { dev: { missing: [] }, prod: { missing: [] } } });
  const at = (iso) => async () => new Map([['property-price-suggest', Date.parse(iso)]]);
  const cars = [{ number: 502, title: 'Watchlist 3/3 (manual, after the train)', state: 'CLOSED' }, { number: 500, title: 'Watchlist 1/3', state: 'CLOSED' }];
  const tree = { main: { 'supabase/migrations': ['20261014000000_watchlist.sql'], 'supabase/functions': ['_shared', 'property-price-suggest'] } };
  const { gh } = standIn({ cars, prs, tree });
  // Everything done: deployed at 13:38, after the last change merged at 12:31.
  const done = await readManual(504, { gh, queryImpl, ledgerImpl: applied, functionsImpl: at('2026-10-09T13:38:28Z') });
  assert.equal(done.manual, false);
  assert.deepEqual(done.done.map((s) => s.rule), ['line', 'car', 'migration', 'function']);
  assert.deepEqual((await readManual(504, { gh, queryImpl, ledgerImpl: applied, functionsImpl: at('2026-10-09T08:00:00Z') })).open, [{ rule: 'function', what: 'property-price-suggest' }]);
  assert.equal((await readManual(504, { gh, queryImpl, ledgerImpl: applied, functionsImpl: async () => new Map() })).manual, true);
  const missing = async () => ({ envs: { dev: { missing: [] }, prod: { missing: [{ version: '20261014000000', name: 'watchlist' }] } } });
  assert.deepEqual((await readManual(504, { gh, queryImpl, ledgerImpl: missing, functionsImpl: at('2026-10-09T13:38:28Z') })).open, [{ rule: 'migration', what: '20261014000000_watchlist.sql' }]);
  const noLedger = async () => ({ envs: { dev: { error: 'no token' }, prod: { error: 'no Management API token' } } });
  const r = await readManual(504, { gh, queryImpl, ledgerImpl: noLedger, functionsImpl: async () => { throw new Error('HTTP 401'); } });
  assert.equal(r.manual, null);
  assert.deepEqual(r.unread, ['20261014000000_watchlist.sql on production', 'property-price-suggest on production']);
  assert.equal((await readManual(504, { gh, queryImpl, ledgerImpl: async () => { throw new Error('x'); }, functionsImpl: at('2026-10-09T13:38:28Z') })).manual, null);
  const down = async () => { throw new Error('query: 503'); };
  assert.equal((await readManual(504, { gh, queryImpl: down })).manual, null);
  const openCar = standIn({ cars: [{ ...cars[0], state: 'OPEN' }], prs, tree });
  assert.equal((await readManual(504, { gh: openCar.gh, queryImpl: down })).manual, true);
  const plain = standIn({ prs: { 9: pr('2026-10-09T05:00:00Z', [['src/x.js', 'MODIFIED']]) } });
  const quiet = await readManual(708, { gh: plain.gh, queryImpl: async () => [{ pr: '9' }], ledgerImpl: () => assert.fail('no ledger read'), functionsImpl: () => assert.fail('no functions read') });
  assert.equal(quiet.manual, false);
  assert.equal((await readManual(708, { gh: plain.gh })).unread.includes('the migrations'), true);
  const nothing = await readManual(708, { gh: () => '{}', queryImpl: () => assert.fail('nothing after an unread train') });
  assert.deepEqual(nothing, { manual: null, open: [], done: [], unread: ['the train issue', 'the cars', 'the migrations', 'the Supabase functions'] });
  const given = await readManual(708, { issue: { body: '**Manual:** after the release, x', subIssues: [] }, gh: () => assert.fail('no issue read'), queryImpl: down, journal: { trains: new Map(), steps: new Map() } });
  assert.deepEqual(given.open, [{ rule: 'line', what: 'after the release, x' }]);
  const blind = await readManual(708, { issue: { body: '**Manual:** after the release, x', subIssues: [] }, gh: () => assert.fail('no issue read'), queryImpl: down });
  assert.deepEqual([blind.manual, blind.open, blind.unread.includes('the journal')], [null, [], true]);
});

test('a step about a file the repo no longer has is no step', async () => {
  const applied = async () => ({ envs: { prod: { missing: [] } } });
  const store = async () => [{ pr: '1' }, { pr: '2' }];
  // S2: PR 1 adds 20261013000000_a.sql, PR 2 renames it to 20261014000000_a.sql: only the new name is a step.
  const renamed = standIn({
    prs: { 1: pr('2026-10-09T05:00:00Z', [['supabase/migrations/20261013000000_a.sql', 'ADDED']]), 2: pr('2026-10-09T06:00:00Z', [['supabase/migrations/20261014000000_a.sql', 'RENAMED']]) },
    tree: { main: { 'supabase/migrations': ['20261012000000_z.sql', '20261014000000_a.sql'] } },
  });
  const asked = [];
  const r2 = await readManual(1, { gh: renamed.gh, queryImpl: store, ledgerImpl: async ({ files }) => (asked.push(...files.map((f) => f.version)), { envs: { prod: { missing: [] } } }) });
  assert.deepEqual(asked, ['20261014000000']);
  assert.deepEqual(r2.done, [{ rule: 'line', what: 'none' }, { rule: 'migration', what: '20261014000000_a.sql' }]);
  assert.equal(r2.manual, false);
  // S1: an old train changed `foo`; a later train removed it from the repo, and it is gone from production: no step.
  const gone = standIn({ prs: { 1: pr('2026-10-07T05:00:00Z', [['supabase/functions/foo/index.ts', 'MODIFIED']]) }, tree: { main: { 'supabase/functions': ['_shared', 'bar'] } } });
  const r1 = await readManual(1, { gh: gone.gh, queryImpl: async () => [{ pr: '1' }], ledgerImpl: applied, functionsImpl: async () => new Map([['bar', 1]]) });
  assert.equal(r1.manual, false);
  assert.deepEqual(r1.open, []);
  const fresh = standIn({ prs: { 1: pr('2026-10-09T05:00:00Z', [['supabase/functions/assistant/index.ts', 'ADDED']], 1, 'train/0.5.5') }, tree: { 'train/0.5.5': { 'supabase/functions': ['assistant'] }, main: { 'supabase/functions': [] } }, ahead: { 'train/0.5.5': 3 } });
  assert.deepEqual((await readManual(1, { gh: fresh.gh, queryImpl: async () => [{ pr: '1' }], functionsImpl: async () => new Map() })).open, [{ rule: 'function', what: 'assistant' }]);
  const released = standIn({ prs: { 1: pr('2026-10-09T05:00:00Z', [['supabase/functions/assistant/index.ts', 'ADDED']], 1, 'train/0.5.5') }, tree: { 'train/0.5.5': { 'supabase/functions': ['assistant'] }, main: { 'supabase/functions': [] } }, ahead: { 'train/0.5.5': 0 } });
  assert.equal((await readManual(1, { gh: released.gh, queryImpl: async () => [{ pr: '1' }], functionsImpl: async () => new Map() })).manual, false);
  const helper = standIn({ prs: { 1: pr('2026-10-09T05:00:00Z', [['supabase/functions/bar/helper.ts', 'DELETED']]) }, tree: { main: { 'supabase/functions': ['bar'] } } });
  const before = await readManual(1, { gh: helper.gh, queryImpl: async () => [{ pr: '1' }], functionsImpl: async () => new Map([['bar', Date.parse('2026-10-09T04:00:00Z')]]) });
  assert.deepEqual(before.open, [{ rule: 'function', what: 'bar' }]);
  const after = await readManual(1, { gh: helper.gh, queryImpl: async () => [{ pr: '1' }], functionsImpl: async () => new Map([['bar', Date.parse('2026-10-09T06:00:00Z')]]) });
  assert.equal(after.manual, false);
  const odd = standIn({ prs: { 1: pr('2026-10-09T05:00:00Z', [['supabase/functions/bar/index.ts', 'MODIFIED']]) }, tree: { main: { 'supabase/functions': ['bar'] } } });
  const r3 = await readManual(1, { gh: odd.gh, queryImpl: async () => [{ pr: '1' }], functionsImpl: async () => new Map([['bar', NaN]]) });
  assert.equal(r3.manual, null);
  assert.deepEqual(r3.unread, ['bar on production']);
  const broken = standIn({ prs: { 1: pr('2026-10-09T05:00:00Z', [['supabase/functions/bar/index.ts', 'MODIFIED']]) } });
  const ghBroken = (args) => {
    if (String(args[1] ?? '').includes('/contents/')) throw Object.assign(new Error('x'), { stderr: 'HTTP 502' });
    return broken.gh(args);
  };
  assert.equal((await readManual(1, { gh: ghBroken, queryImpl: async () => [{ pr: '1' }], functionsImpl: async () => new Map() })).manual, null);
  const t = standIn({ ahead: { 'train/0.5.3': 2, 'train/0.5.2': 0 }, tree: { main: { 'supabase/migrations': ['a.sql'] } } });
  assert.equal(truthRef(['main', 'train/0.5.2', 'train/0.5.3', null], { gh: t.gh }), 'train/0.5.3');
  assert.equal(truthRef(['main', 'train/0.5.2'], { gh: t.gh }), 'main');
  assert.equal(truthRef(['train/0.4.9'], { gh: t.gh }), 'main', 'a branch gone from GitHub');
  assert.throws(() => truthRef(['train/x'], { gh: () => 'null' }), /could not be compared/);
  assert.deepEqual([...namesAt('main', 'supabase/migrations', { gh: t.gh })], ['a.sql']);
  assert.deepEqual([...namesAt('main', 'supabase/functions', { gh: t.gh })], [], 'no such directory: none');
});

test("an old train's option: the mark in place, its id kept", () => {
  const L = '🚅 · 2026-10-09 · Train Ops · v0.5.2 ·';
  const base = [
    { id: 'o708', name: '🛒 · 2026-10-09 · Cart · v0.5.3 ·', description: 'train #708', color: 'GRAY' },
    { id: 'o707', name: L, description: 'train #707', color: 'GRAY' },
    { id: 'o588', name: '🚄 2026-10-07 · #588 · Phase 4 close-out', description: 'train #588', color: 'BLUE' },
  ];
  const sent = [];
  let options = base;
  const gh = (args) => {
    const q = args.find((a) => a.startsWith('query='));
    if (q.startsWith('query=query { node(')) return JSON.stringify({ data: { node: { options } } });
    sent.push(q);
    return JSON.stringify({ data: { updateProjectV2Field: { projectV2Field: { options: [] } } } });
  };
  const fields = [{ id: 'FT', name: 'Train' }];
  assert.equal(ensureTrainOption({ projectId: 'P', fields, train: 707, label: `${L.slice(0, -2)} · 🫵⛏️ ·`, manual: true, gh }), 'o707');
  assert.equal(sent.length, 1);
  assert.match(sent[0], /singleSelectOptions: \[\{ id: "o708", name: "🛒 · 2026-10-09 · Cart · v0\.5\.3 ·", color: GRAY, description: "train #708" \}, \{ id: "o707", name: "🚅 · 2026-10-09 · Train Ops · v0\.5\.2 · 🫵⛏️ ·", color: GRAY, description: "train #707" \}, \{ id: "o588", name: "🚄 2026-10-07 · #588 · Phase 4 close-out", color: BLUE, description: "train #588" \}\]/);
  options = base.map((o) => (o.id === 'o707' ? { ...o, name: `${L.slice(0, -2)} · 🫵⛏️ ·` } : o));
  sent.length = 0;
  assert.equal(ensureTrainOption({ projectId: 'P', fields, train: 707, label: L, manual: false, gh }), 'o707');
  assert.match(sent[0], /\{ id: "o707", name: "🚅 · 2026-10-09 · Train Ops · v0\.5\.2 ·", color: GRAY, description: "train #707" \}/);
  sent.length = 0;
  assert.equal(ensureTrainOption({ projectId: 'P', fields, train: 707, label: L, manual: null, gh }), 'o707');
  assert.equal(ensureTrainOption({ projectId: 'P', fields, train: 707, label: L, gh }), 'o707', 'a caller that read no steps');
  assert.equal(sent.length, 0);
  options = base.map((o) => (o.id === 'o707' ? { ...o, name: `${L.slice(0, -2)} · 🫵⛏ ·` } : o));
  assert.equal(ensureTrainOption({ projectId: 'P', fields, train: 707, label: `${L.slice(0, -2)} · 🫵⛏️ ·`, manual: true, gh }), 'o707');
  assert.equal(sent.length, 0);
  options = base;
  assert.equal(ensureTrainOption({ projectId: 'P', fields, train: 588, label: 'ignored', relabel: false, manual: true, gh }), 'o588');
  assert.match(sent[0], /\{ id: "o588", name: "🚄 2026-10-07 · #588 · Phase 4 close-out · 🫵⛏️ ·", color: BLUE, description: "train #588" \}/);
});

test('train-board sets the mark, or keeps it when unread', async () => {
  const L = '🛒 · 2026-10-09 · Cart · v0.5.3 ·';
  const run = async (manual, name) => {
    const s = standIn({ options: [{ id: 'o708', name, description: 'train #708', color: 'GRAY' }] });
    const json = () => ({ data: { repository: { issue: { title: 'Autopilot train: 🛒 Cart', body: '**Kind:** cart\n**Short name:** Cart\n**Version:** 0.5.3', createdAt: '2026-10-09T10:00:00Z', subIssues: { nodes: [] } } } } });
    const seen = [];
    const r = await trainBoard(708, { post: true, gh: s.gh, json, startImpl: async () => '2026-10-09', versionsImpl: async () => [], tokenImpl: () => 't', manualImpl: async (train, opts) => (seen.push([train, opts.token]), { manual }), sleep() {}, moveImpl: async () => {} });
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(seen, [[708, 't']]);
    return s.options().find((o) => o.id === 'o708').name;
  };
  assert.equal(await run(true, L), '🛒 · 2026-10-09 · Cart · v0.5.3 · 🫵⛏️ ·');
  assert.equal(await run(null, `${L.slice(0, -2)} · 🫵⛏️ ·`), '🛒 · 2026-10-09 · Cart · v0.5.3 · 🫵⛏️ ·');
  assert.equal(await run(false, `${L.slice(0, -2)} · 🫵⛏️ ·`), L);
});

test('train-marks: the backfill, one write or none', async () => {
  const options = [
    { id: 'o708', name: '🛒 · 2026-10-09 · Cart · v0.5.3 ·', description: 'train #708', color: 'GRAY' },
    { id: 'o707', name: '🚅 · 2026-10-09 · Train Ops · v0.5.2 ·', description: 'train #707', color: 'GRAY' },
    { id: 'o616', name: '🚅 · 2026-10-08 · New Release Process · 🚩 · 🫵⛏️ ·', description: 'train #616', color: 'GRAY' },
    { id: 'o588', name: '🚄 2026-10-07 · #588 · Phase 4 close-out', description: '', color: 'BLUE' },
    { id: 'oX', name: 'Not a train', description: '', color: 'GRAY' },
  ];
  const readings = {
    708: { manual: false, open: [], done: [{ rule: 'line', what: 'none' }], unread: [] },
    707: { manual: true, open: [{ rule: 'line', what: 'after the release, the owner installs the cron' }], done: [], unread: [] },
    616: { manual: false, open: [], done: [{ rule: 'car', what: '#611' }], unread: [] },
    588: { manual: null, open: [], done: [], unread: ['the migrations'] },
  };
  const manualImpl = async (train) => readings[train];
  const dry = standIn({ options });
  const r = await trainMarks({ ...OFFLINE, gh: dry.gh, tokenImpl: () => 't', manualImpl });
  assert.equal(r.wrote, false);
  assert.equal(dry.calls.filter((a) => String(a.at(-1)).includes('mutation')).length, 0);
  assert.deepEqual(r.changed.map((c) => [c.train, c.name]), [
    [707, '🚅 · 2026-10-09 · Train Ops · v0.5.2 · 🫵⛏️ ·'],
    [616, '🚅 · 2026-10-08 · New Release Process · 🚩 ·'],
  ]);
  const table = markTable(r.rows);
  assert.match(table, /^\| train \| rules hit \| open steps \| done \| label \|$/m);
  assert.match(table, /^\| #707 \| Manual line \| Manual line "after the release, the owner installs the cron" \| — \| `🚅 · 2026-10-09 · Train Ops · v0\.5\.2 ·` → `🚅 · 2026-10-09 · Train Ops · v0\.5\.2 · 🫵⛏️ ·` \|$/m);
  assert.match(table, /^\| #588 \| — \| none; not read: the migrations \(the mark stays as it is\) \| — \| `🚄 2026-10-07 · #588 · Phase 4 close-out` \(unchanged\) \|$/m);
  const live = standIn({ options });
  const posted = await trainMarks({ ...OFFLINE, post: true, gh: live.gh, tokenImpl: () => 't', manualImpl });
  assert.equal(posted.wrote, true);
  const writes = live.calls.filter((a) => String(a.at(-1)).includes('updateProjectV2Field'));
  assert.equal(writes.length, 1);
  assert.deepEqual(live.options().map((o) => [o.id, o.name, o.color]), [
    ['o708', '🛒 · 2026-10-09 · Cart · v0.5.3 ·', 'GRAY'],
    ['o707', '🚅 · 2026-10-09 · Train Ops · v0.5.2 · 🫵⛏️ ·', 'GRAY'],
    ['o616', '🚅 · 2026-10-08 · New Release Process · 🚩 ·', 'GRAY'],
    ['o588', '🚄 2026-10-07 · #588 · Phase 4 close-out', 'BLUE'],
    ['oX', 'Not a train', 'GRAY'],
  ]);
  assert.equal(live.options().find((o) => o.id === 'o588').description, 'train #588', 'an old option gets its description with the write');
  const again = await trainMarks({ ...OFFLINE, post: true, gh: live.gh, tokenImpl: () => 't', manualImpl });
  assert.equal(again.wrote, false);
  assert.equal(live.calls.filter((a) => String(a.at(-1)).includes('updateProjectV2Field')).length, 1);
  const asked = [];
  await trainMarks({ ...OFFLINE, trains: [707], gh: standIn({ options }).gh, tokenImpl: () => { throw new Error('no gcloud'); }, manualImpl: async (t, opts) => (asked.push([t, opts.token]), readings[t]) });
  assert.deepEqual(asked, [[707, null]]);
  await assert.rejects(trainMarks({ ...OFFLINE, post: true, gh: standIn({ options: null }).gh, manualImpl }), /could not be read/);
});

// protects: [2085-42e6a2] the design page's headings for the manual marks, in the words that name no product
test('the templates carry the Manual line, and the docs the rules', () => {
  for (const [file, open] of [['.github/ISSUE_TEMPLATE/autopilot-train.md', false], ['.github/ISSUE_TEMPLATE/ambulance-train.md', true]]) {
    const text = read(file);
    const lines = text.split('\n');
    const at = (name) => lines.findIndex((l) => l.startsWith(`**${name}:**`));
    assert.ok(at('Manual') > at('State') && at('Manual') - at('State') <= 2, `${file}: Manual stands right under State`);
    assert.equal(manualOf({ ...NOTHING, body: text }).manual, open, file);
    assert.match(lines[at('Manual')], /`· 🫵⛏️ ·`.*start the line with `done`.*train-marks\.mjs --train <this issue> --post/);
  }
  const doc = read('docs/designs/quality-metrics.md');
  assert.match(doc, /### The owner's hand: `· 🫵⛏️ ·` \(live since #715\)/);
  for (const word of ['**The train issue\'s `**Manual:**` line**', '**A manual car:**', '**A migration file the train added**', '**A Supabase function the train changed**', 'starts with `done`', '**A failed read never adds it and never takes it off**', 'train-marks.mjs --train <T> --post']) assert.ok(doc.includes(word), word);
  assert.match(doc, /\*\*the mark of the train's kind\*\* first \(🚅, 🛒 for a Cart, 🚑💉 for an Ambulance/);
});

test("#937's scenario: the close-out's open steps raise the mark, from the table", async () => {
  const NOW = '2026-10-15T18:00:00.000Z';
  const L = '🚅 · 2026-10-13 · Types & Shape · v0.5.15 ·';
  const marked = `${L.slice(0, -2)} · 🫵⛏️ ·`;
  const box = (k) => `  - [ ] **Step ${k}** of the owner's: the exact command.`;
  let closeOutBody = ['- [x] **6. The train report**', "- [x] **7. The owner's steps between trains, listed:**", ...[1, 2, 3, 4, 5].map(box), '- [x] **8. The retrospective**'].join('\n');
  const issue = { title: 'Autopilot train: Types & Shape', body: '**State:** arrived\n**Manual:** none left', createdAt: '2026-10-13T10:00:00Z', cars: [], subIssues: [] };
  const trainsRow = { train: 700, state: 'arrived', stateAt: null, kind: null, shortName: 'Types & Shape', version: '0.5.15' };
  let journalSteps = [];
  const written = [];
  const board = standIn({ options: [{ id: 'o700', name: L, description: 'train #700', color: 'GRAY' }] });
  let meanwhile = null;
  const edits = [];
  const gh = (args, input) => {
    if (args[0] === 'issue' && args[1] === 'view') return JSON.stringify({ body: meanwhile ?? closeOutBody });
    if (args[0] === 'issue' && args[1] === 'edit') return (edits.push(args[2]), (closeOutBody = input), '');
    return board.gh(args);
  };
  const run = (post, over = {}) =>
    trainMarks({
      post,
      gh,
      tokenImpl: () => 't',
      manualImpl: (t, o) => readManual(t, { ...o, queryImpl: async () => [] }),
      readTrainImpl: () => issue,
      journalImpl: async () => ({ trains: new Map([[700, trainsRow]]), steps: new Map([[700, journalSteps]]) }),
      closeOutsImpl: () => new Map([[700, { number: 931, title: 'Close-out: train #700 (v0.5.15.0)', body: closeOutBody }]]),
      recordImpl: async (tables) => (written.push(tables), { ok: true }),
      now: NOW,
      ...over,
    });
  const fold = () => {
    const latest = new Map(written.flatMap((t) => t.manual_steps ?? []).map((r) => [r.step_id, r]));
    journalSteps = [...latest.values()].map((r) => ({ stepId: r.step_id, train: 700, status: r.status, issue: r.issue, ordinal: r.ordinal, title: r.title, why: r.why, blocks: null, owner: r.owner, ts: r.ts, recordedAt: r.recorded_at, source: r.source }));
  };
  const dry = await run(false);
  assert.equal(dry.rows[0].manual, true);
  assert.equal(dry.rows[0].name, marked);
  assert.match(markTable(dry.rows), /\| #700 \| manual step \| close-out #931: 5 of 5 steps open \(7\.1 "Step 1 of the owner's: the exact command", .*\); close-out #931: 5 step\(s\) from step 7, 0 tick\(s\) to ingest \(--post writes them\) \|/);
  assert.deepEqual([written.length, board.calls.filter((a) => String(a.at(-1)).includes('updateProjectV2Field')).length], [0, 0]);
  const filed = await run(true);
  assert.deepEqual(written[0].manual_steps.map((r) => [r.step_id, r.status]), [1, 2, 3, 4, 5].map((k) => [`931:7.${k}`, 'open']));
  assert.match(closeOutBody, /^ {2}- \[ \] \*\*Step 3\*\* of the owner's: the exact command\. <!-- step 931:7\.3 -->$/m);
  assert.equal(filed.rows[0].name, marked);
  assert.equal(board.options()[0].name, marked);
  fold();
  closeOutBody = closeOutBody.replace('- [ ] **Step 1**', '- [x] **Step 1**').replace('- [ ] **Step 4**', '- [x] **Step 4**');
  const two = await run(true);
  assert.deepEqual(written[1].manual_steps.map((r) => [r.step_id, r.status]), [['931:7.1', 'done'], ['931:7.4', 'done']]);
  assert.deepEqual(written[1].train_events.map((r) => r.event_id), ['700:box_ticked:931:7.1', '700:box_ticked:931:7.4']);
  assert.match(markTable(two.rows), /close-out #931: 3 of 5 steps open \(7\.2 /);
  fold();
  await run(true);
  assert.equal(written.length, 2);
  closeOutBody = closeOutBody.replace(/- \[ \] \*\*Step/g, '- [x] **Step');
  const all = await run(true);
  assert.equal(all.rows[0].manual, false);
  assert.equal(board.options()[0].name, L);
  fold();
  closeOutBody = closeOutBody.replace('- [x] **Step 3**', '- [ ] **Step 3**'); // read so: the row says done, so the render re-ticks it
  const before = closeOutBody;
  meanwhile = `${closeOutBody}\n  edited from the phone meanwhile`;
  const editsBefore = edits.length;
  const raced = await run(true);
  assert.equal(edits.length, editsBefore, 'no edit over a body that changed meanwhile');
  assert.equal(closeOutBody, before);
  assert.ok(raced.warnings.some((w) => /^#700: close-out #931 changed while it was rendered .*the next run renders it$/.test(w)), raced.warnings.join('\n'));
  meanwhile = null;
  journalSteps = [];
  const left = standIn({ options: [{ id: 'o700', name: marked, description: 'train #700', color: 'GRAY' }] });
  const cleared = await run(true, { gh: left.gh, closeOutsImpl: () => new Map() });
  assert.deepEqual([cleared.rows[0].manual, left.options()[0].name], [false, L]);
});

test('the Manual line: "none expected" and "none left" close it (#1419)', () => {
  const t988 = '**Manual:** none expected. Neither car touches a migration, a Supabase function or a machine-wide setting.';
  const t700 = '**Manual: none left.** Everything #891 needs from a person was done by hand on 2026-10-13, …';
  assert.equal(manualLineOf(t988), 'none expected');
  assert.equal(manualLineOf(t700), 'none left');
  for (const body of [t988, t700]) {
    assert.equal(manualLineDone(manualLineOf(body)), true, body);
    assert.equal(manualOf({ body, cars: [], migrations: [], functions: [] }).manual, false, body);
  }
  for (const line of ['none expected; the owner applies the migration after the release', 'none left but the cron', 'none yet', 'none until the release; then the owner applies x']) {
    assert.equal(manualLineDone(line), false, line);
  }
});

test('the Manual line: a step named in brackets or after a dash keeps it open (#1450, C7)', () => {
  const bodies = [
    '**Manual:** none left (except installing the nightly backup cron).',
    '**Manual:** none expected — but the owner installs the nightly backup cron after the release.',
    '**Manual:** none (the owner applies 20261022_x.sql on production).',
  ];
  for (const body of bodies) {
    assert.equal(manualLineDone(manualLineOf(body)), false, body);
    const read = manualOf({ body, cars: [], migrations: [], functions: [] });
    assert.equal(read.manual, true, body);
    assert.equal(read.open[0]?.rule, 'line', body);
    assert.match(unrecordedLineNote({ train: 1450, issue: { body }, facts: { recorded: true }, steps: [] }) ?? '', /^#1450: its Manual line names steps/, body);
  }
  assert.equal(manualLineOf('**Manual: none left.** Everything #891 needs from a person was done by hand.'), 'none left');
  assert.equal(manualLineOf('**Manual:** done (2026-10-09): the cron installed'), 'done (2026-10-09): the cron installed');
  for (const body of ['**Manual:** none.', '**Manual: none left.** (the cron went in on 10-13)', '**Manual:** done (2026-10-09): the cron installed']) {
    assert.equal(manualOf({ body, cars: [], migrations: [], functions: [] }).manual, false, body);
  }
});
