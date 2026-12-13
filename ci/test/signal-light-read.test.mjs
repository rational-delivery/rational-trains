// @ts-check
// #2216: the signal's reads of the trains, page by page; #2311: discovery carries no body, and a body is read by number.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { config } from '../../lib/config.mjs';
import { FIELDS, readAll, signal, UNREADABLE } from '../../train/signal.mjs';
import { restTrains } from './fixtures/rest-trains.mjs';

const BOARD = 'PVT_kwDOexampleboard2';
const GO = "## Before the start: the owner's go\n\n- [x] **Authority** as below.\n- [x] **The cars:** linked.";
/** @param {{ kind?: string, version: string, state?: string, name?: string }} o */
const head = ({ kind, version, state, name = 'Train' }) => [kind ? `**Kind:** ${kind}` : '', `**Short name:** ${name}`, `**Version:** ${version}`, state ? `**State:** ${state}` : '', '', GO].join('\n');

/**
 * An issue in the shape the fixtures write: its item on the board with these values, unless `item` is false.
 * @param {number} number @param {string} body
 * @param {{ state?: string, fields?: Record<string, string>, cars?: number[], title?: string, item?: boolean, repo?: string }} [o]
 */
const issue = (number, body, { state = 'OPEN', fields = {}, cars = [], title = `Autopilot train: #${number}`, item = true, repo = config().repo } = {}) => ({
  id: `I_${number}`,
  number,
  title,
  state,
  body,
  repository: { nameWithOwner: repo },
  projectItems: { nodes: item ? [{ id: `item-${number}`, project: { id: BOARD }, fieldValues: { nodes: Object.entries(fields).map(([name, v]) => ({ name: v, ...(name === 'Status' ? { updatedAt: '2026-12-08T10:00:00Z' } : {}), field: { id: FIELDS[name], name } })) } }] : [] },
  subIssues: { nodes: cars.map((n) => ({ number: n, state: n % 2 ? 'CLOSED' : 'OPEN' })) },
});

/**
 * The fixture's GitHub; `fail` makes the matching read fail (a REST URL, or `graphql <query>`), and `queries` keeps each GraphQL query.
 * @param {Parameters<typeof restTrains>[0]} w @param {{ fail?: RegExp }} [o]
 */
function world(w, { fail } = {}) {
  /** @type {string[]} */
  const urls = [];
  /** @type {string[]} */
  const queries = [];
  const rest = restTrains({ boardNode: BOARD, asked: urls, ...w });
  /** @param {string[]} args */
  const gh = (args) => {
    const q = String(args.find((a) => String(a).startsWith('query=')) ?? '').slice(6);
    if (q) queries.push(q);
    const url = q ? `graphql ${q}` : String(args.find((a, i) => i > 0 && !String(a).startsWith('-')));
    if (fail?.test(url)) throw Object.assign(new Error(`Command failed: gh api ${url.slice(0, 40)}\nHTTP 502: Bad Gateway`), { status: 1 });
    const answer = rest(args);
    if (answer == null) assert.fail(`unexpected gh ${args.join(' ').slice(0, 160)}`);
    return answer;
  };
  return { gh, urls, queries, paths: () => urls.map((u) => u.split('?')[0]) };
}

const READY = issue(708, head({ kind: 'cart', version: '0.5.3', state: 'ready', name: 'Cart' }), { fields: { 'Train state': 'ready', Status: 'Todo', Version: '0.5.3' }, cars: [458, 459] });
const CLOSED = issue(504, head({ version: '0.5.1', name: 'Watchlist' }), { state: 'CLOSED', fields: { 'Train state': 'closed', Status: 'Done', Version: '0.5.1' }, cars: [500] });

test('[2216-d83ff0] no read lists the trains with their bodies: the board and the searches carry none, each body is read by number (#2311)', () => {
  const pr = { number: 951, pull_request: { url: 'https://api.github.com/repos/x/pulls/951' } };
  const w = world({ board: [READY, CLOSED], open: [READY], closed: [CLOSED], blockers: [{ number: 950 }, pr] });
  const r = readAll({ gh: w.gh, board: BOARD });
  const repo = `repos/${config().repo}`;
  assert.deepEqual(w.paths(), ['graphql:node', 'graphql:search', 'graphql:search', `${repo}/issues/708`, `${repo}/issues/504`, 'graphql:repository', `${repo}/issues/708/sub_issues`, `${repo}/issues`]);
  assert.ok(w.queries.every((q) => !/\bbody\b/.test(q)), 'no GraphQL query asks for a body');
  assert.deepEqual(r.blockers, [{ number: 950 }], 'a pull request labelled blocks-trains is no blocker');
  assert.deepEqual(r.trains.map((t) => [t.number, t.state, t.cars]), [[708, 'ready', [{ number: 458, open: true }, { number: 459, open: false }]], [504, 'closed', []]], "the sub-issues of the vehicles the signal counts; a closed train's are never read");
});

test("[2216-1a366c] with the journal off the board's items with a Train state are the key, every page, a renamed field found by its node id", () => {
  /** @param {number} n @param {string} state */
  const renamed = (n, state) => {
    const i = issue(n, head({ version: `0.5.${n - 700}` }));
    i.projectItems.nodes[0].fieldValues.nodes = [
      { name: state, field: { id: FIELDS['Train state'], name: 'Zug Zustand' } },
      { name: 'In Progress', updatedAt: '2026-12-08T11:00:00Z', field: { id: 'PVTSSF_another_status', name: 'Status' } },
      { text: `0.5.${n - 700}`, field: { id: 'PVTF_another_version', name: 'Version' } },
    ];
    return i;
  };
  const pages = [renamed(707, 'running'), renamed(709, 'draft')];
  /** @type {string[]} */
  const listed = [];
  const rest = restTrains({ items: pages });
  /** @param {string[]} args */
  const gh = (args) => {
    const q = String(args.find((a) => String(a).startsWith('query=')) ?? '');
    if (!q.includes('... on ProjectV2 { items(')) return rest(args) ?? assert.fail(`unexpected gh ${args.join(' ')}`);
    listed.push(q);
    const page = q.includes('after:') ? 1 : 0;
    const i = pages[page].projectItems.nodes[0];
    return JSON.stringify({ data: { node: { items: { pageInfo: { hasNextPage: page === 0, endCursor: 'c1' }, nodes: [{ id: i.id, content: { number: pages[page].number, state: 'OPEN' }, fieldValues: i.fieldValues }] } } } });
  };
  const r = readAll({ gh, board: BOARD });
  assert.equal(listed.length, 2, 'every page');
  assert.match(listed[1], /items\(first: 100, after: "c1"\)/);
  assert.deepEqual(r.trains.map((t) => [t.number, t.state, t.stateFrom, t.status, t.version, t.itemId, t.foundBy]), [[707, 'running', 'board', 'In Progress', '0.5.7', 'item-707', 'board'], [709, 'draft', 'board', 'In Progress', '0.5.9', 'item-709', 'board']]);
});

test('[2216-f2a9d2] readAll returns the same trains, states, items and warnings as before', () => {
  const B707 = head({ version: '0.5.2', state: 'running', name: 'Train Ops' });
  const running = issue(707, B707, { state: 'CLOSED', fields: { Status: 'Done', Version: '0.5.2' } });
  // Ready by its line, on the board with no Train state and a Status In Progress: started, held, said loudly.
  const held = issue(710, head({ kind: 'cart', version: '0.5.4', state: 'ready', name: 'Held' }), { fields: { Status: 'In Progress', Version: '0.5.4' }, cars: [720] });
  const template = issue(492, 'An issue template, with no State line.', { state: 'CLOSED', item: false });
  const theirs = issue(708, head({ version: '9.9.9', state: 'running' }), { fields: { 'Train state': 'running' }, repo: 'other-owner/other-repo' });
  const w = world({ board: [CLOSED, READY, theirs], items: [CLOSED, READY, theirs, running, held], open: [READY, held], closed: [CLOSED, running, template] });
  const r = readAll({ gh: w.gh, board: BOARD });
  const said = r.trains.map((t) => [t.number, t.state, t.stateFrom, t.boardState, t.foundBy, t.open, t.kind, t.version, t.status, t.itemId, t.cars.length]);
  assert.deepEqual(said, [
    [504, 'closed', 'board', 'closed', 'board', false, 'standard', '0.5.1', 'Done', 'item-504', 0],
    [708, 'ready', 'line', 'ready', 'board', true, 'cart', '0.5.3', 'Todo', 'item-708', 2],
    [710, 'ready', 'line', null, 'title', true, 'cart', '0.5.4', 'In Progress', 'item-710', 1],
    [707, 'running', 'line', null, 'title', false, 'standard', '0.5.2', 'Done', 'item-707', 0],
  ]);
  assert.deepEqual([r.cut, r.whole], [null, true]);
  assert.match(w.queries.find((q) => q.includes('projectItems')) ?? '', /^query \{ repository\([^)]*\) \{ i504: issue\(number: 504\) \{ projectItems.* i708: .* i710: .* i707: .* i492: /, "the title's vehicles' items, Train state or not, by number");

  const s = signal({ trains: r.trains, comments: () => [], tails: () => [], issues: () => ({}), gate: () => ({ go: true, text: 'GO' }) });
  assert.equal(s.outcome, 'red');
  assert.match(s.line, /#710 \(Held 0\.5\.4\) says ready, but its board Status is In Progress: it has started/);
  assert.match(s.line, /#707 \(Train Ops 0\.5\.2\) is running \(released, but no comment opens with `## Retrospective` yet/);
  assert.ok(s.notes.some((n) => n.startsWith('!! #710 (Held 0.5.4) is ready') && n.includes('its board "Train state" is unset')), s.notes.join('\n'));
});

test('[2216-f2a9d2] the closed title search reads its newest 50 alone, in one request never paginated, and a full page is not whole', () => {
  // Newest first, as GitHub sorts by update: 50 closed reports, then an old train whose line still says running.
  const recent = Array.from({ length: 50 }, (_, i) => issue(6000 + i, 'A closed report, no State line.', { state: 'CLOSED', item: false }));
  const old = issue(300, head({ version: '0.1.0', state: 'running', name: 'Old' }), { state: 'CLOSED', item: false });
  const w = world({ board: [READY], open: [READY], closed: [...recent, old] });
  const full = readAll({ gh: w.gh, board: BOARD });
  assert.deepEqual(full.trains.map((t) => t.number), [708], 'the old train past the newest 50 is never read');
  assert.equal(full.whole, false, 'a full closed page: a train may be past it');
  const closedReads = w.queries.filter((q) => q.includes('is:closed'));
  assert.equal(closedReads.length, 1, 'one request');
  assert.match(closedReads[0], /, type: ISSUE, first: 50\) \{/);
  assert.doesNotMatch(closedReads[0], /after:/);
  assert.ok(!w.paths().includes(`repos/${config().repo}/issues/300`));

  const room = readAll({ gh: world({ board: [READY], open: [READY], closed: recent.slice(1) }).gh, board: BOARD });
  assert.equal(room.whole, true, 'a closed page with room is whole');
  // With no board, the same bounded closed search.
  const none = readAll({ gh: world({ open: [], closed: [...recent, old] }).gh, board: null, read: journal([]) });
  assert.deepEqual([none.trains.length, none.whole], [0, false]);
});

test('[2216-9d86fe] a failed read makes the signal unreadable, never drops a train, and names its call', () => {
  const w = { board: [READY, CLOSED], open: [READY], closed: [CLOSED] };
  for (const fail of [/^graphql query \{ node/, /^graphql query \{ search\(query: "[^"]*is:open/, /^graphql query \{ search\(query: "[^"]*is:closed/, /issues\/504$/, /^graphql query \{ repository/, /labels=blocks-trains/, /\/sub_issues\?/]) {
    assert.throws(() => readAll({ gh: world(w, { fail }).gh, board: BOARD }), /^Error: gh api \S+.* failed after \d+\.\d s: Command failed: .*HTTP 502/, String(fail));
  }
  // A search GitHub answered short of its count (the search's 1,000-result cap among them), or with none.
  assert.throws(() => readAll({ gh: world({ ...w, count: { open: 1200 } }).gh, board: BOARD }), /is:open in:title "Autopilot" was read only in part \(1 of 1200\)/);
  const noCount = (/** @type {string[]} */ args) => (args.some((a) => String(a).includes('search(query:')) ? JSON.stringify({ data: { search: { nodes: [], pageInfo: {} } } }) : world(w).gh(args));
  assert.throws(() => readAll({ gh: noCount, board: BOARD }), /read only in part \(0 of no count\)/);
  const noItems = (/** @type {string[]} */ args) => (args.some((a) => String(a).includes('on ProjectV2 { items(')) ? '{"message":"Bad credentials"}' : world(w).gh(args));
  assert.throws(() => readAll({ gh: noItems, board: BOARD }), /the board's items were not answered/);
  const cut = (/** @type {string[]} */ args) => (args.some((a) => String(a).includes('on ProjectV2 { items(')) ? '{"data": {"node"' : world(w).gh(args));
  assert.throws(() => readAll({ gh: cut, board: BOARD }), /GitHub answered the board's items with 0 KB that is not JSON/);
});

/** The journal's index, a stand-in. @param {Record<string, any>[]} trains */
const journal = (trains) => (/** @type {string} */ sql) => (sql.includes('.trains_latest`') ? trains : []);
/** @param {number} train @param {string} state @param {string} version */
const row = (train, state, version) => ({ train_issue: String(train), state, state_at: '2026-12-01T10:00:00Z', kind: 'standard', short_name: `#${train}`, version });

test('[2216-e9f574] with no board the journal is the index the same way, its trains read by number', () => {
  const next = issue(9800, head({ version: '0.7.20', state: 'ready', name: 'Next' }), { item: false, cars: [9802] });
  // An index train no title search finds is read by its number.
  const before = issue(9707, head({ version: '0.7.19', state: 'arrived', name: 'Before' }), { state: 'CLOSED', item: false, title: 'Release 0.7.19' });
  const titled = issue(9900, head({ version: '0.7.21', state: 'draft', name: 'Titled' }), { item: false });
  const pr = { number: 951, pull_request: { url: 'https://api.github.com/repos/x/pulls/951' } };
  const w = world({ open: [next, titled], issues: [next, before, titled], blockers: [{ number: 950 }, pr] });
  const r = readAll({ gh: w.gh, board: null, read: journal([row(9800, 'ready', '0.7.20'), row(9707, 'arrived', '0.7.19')]) });
  assert.deepEqual(r.trains.map((t) => [t.number, t.state, t.foundBy, t.cars.length]), [[9800, 'ready', 'journal', 1], [9707, 'arrived', 'journal', 0], [9900, 'draft', 'title', 0]]);
  assert.deepEqual(r.blockers, [{ number: 950 }], 'a pull request labelled blocks-trains is no blocker here either');
  assert.ok(!w.paths().some((u) => /projectsV2|^users\/|^graphql:(node|repository)$/.test(u)), 'no board read');
  assert.deepEqual(w.paths().filter((p) => p === 'graphql:search').length, 2, 'the open and the closed searches apart');
  assert.ok(w.paths().includes(`repos/${config().repo}/issues/9707`));
  assert.throws(() => readAll({ gh: world({ open: [next] }, { fail: /labels=blocks-trains/ }).gh, board: null, read: journal([row(9800, 'ready', '0.7.20')]) }), /HTTP 502/);
});

test('[2216-37e959] a CLOSED issue indexed as closed whose State says running, or an invalid word, reads as its body says', () => {
  const running = issue(707, head({ version: '0.5.2', state: 'running' }), { state: 'CLOSED', fields: { 'Train state': 'closed', Version: '0.5.2' } });
  const paused = issue(706, head({ version: '0.5.1', state: 'paused (Owner, 2026-12-08)' }), { state: 'CLOSED', fields: { 'Train state': 'closed', Version: '0.5.1' } });
  // Each the highest finished train of its board, the one a closed train is read as.
  const board = [running, paused].flatMap((t) => readAll({ gh: world({ board: [t], closed: [t] }).gh, board: BOARD }).trains);
  assert.deepEqual(board.map((t) => [t.number, t.open, t.boardState, t.state]), [[707, false, 'closed', 'running'], [706, false, 'closed', UNREADABLE]]);

  const plain = (/** @type {any} */ i) => ({ ...i, projectItems: { nodes: [] } });
  const indexed = [[running, '0.5.2'], [paused, '0.5.1']].flatMap(([t, v]) => readAll({ gh: world({ closed: [plain(t)] }).gh, board: null, read: journal([row(Number(/** @type {any} */ (t).number), 'closed', String(v))]) }).trains);
  assert.deepEqual(indexed.map((t) => [t.number, t.open, t.boardState, t.state]), [[707, false, 'closed', 'running'], [706, false, 'closed', UNREADABLE]]);
});

test('[2216-dc5178] a closed Ambulance before another Ambulance still holds it without the override', () => {
  // Its kind is on its body alone: a closed vehicle's body is read too.
  const last = issue(960, head({ kind: 'ambulance', version: '0.5.10', name: 'Ambulance #9' }), { state: 'CLOSED', fields: { 'Train state': 'closed', Status: 'Done', Version: '0.5.10' } });
  const next = issue(970, head({ kind: 'ambulance', version: '0.5.11', state: 'ready', name: 'Ambulance #10' }), { fields: { 'Train state': 'ready', Status: 'Todo', Version: '0.5.11' }, cars: [972] });
  const { trains } = readAll({ gh: world({ board: [last, next], closed: [last], open: [next] }).gh, board: BOARD });
  assert.deepEqual(trains.map((t) => [t.number, t.state, t.kind]), [[960, 'closed', 'ambulance'], [970, 'ready', 'ambulance']]);
  const s = signal({ trains, comments: () => [], tails: () => [], issues: () => ({}), gate: () => ({ go: true, text: 'GO' }) });
  assert.equal(s.outcome, 'red');
  assert.match(s.line, /the last train to run, #960 \(Ambulance #9 0\.5\.10\), was an Ambulance: tick "Ambulance after Ambulance: yes" on #970/);
});
