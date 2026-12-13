// @ts-check
// #2311: the trains come from the journal without a body; a body is read by number, only for the trains each reader needs.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { config } from '../../lib/config.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { heavyViewsOf, READ_BUDGET } from '../../quality/bounded-read.mjs';
import { append, trainStateRow } from '../../quality/journal.mjs';
import { querySync } from '../../quality/journal-sync.mjs';
import { ambulanceWant } from '../../train/ambulance.mjs';
import { ingestWant } from '../../train/ingest.mjs';
import { DISCOVERY_SQL, discoverTrains, journalLines } from '../../train/signal-journal.mjs';
import { FIELDS, formedWant, readAll, run, signal, stateFile } from '../../train/signal.mjs';
import { restTrains } from './fixtures/rest-trains.mjs';

const BOARD = 'PVT_kwDOexampleboard2';
const GO = "## Before the start: the owner's go\n\n- [x] **Authority** as below.\n- [x] **Lanes: 2.**";
const PAD = `\n\n## Notes\n\n${'x'.repeat(60 * 1024)}`;
const FINISHED = ['arrived', 'closed'];

/** @typedef {{ state: string, version: string, kind?: string }} Head */
/** @typedef {{ n: number, h: Head, jh?: { state: string, version: string | null, kind?: string }, at?: string, unkeyed?: boolean, title?: string, open?: boolean, cars?: number[], trainState?: boolean, boardVersion?: boolean }} Train */

/** @param {Head} h */
const body = (h) => [...(h.kind ? [`**Kind:** ${h.kind}`] : []), `**Short name:** T${h.version}`, `**Version:** ${h.version}`, `**State:** ${h.state}`, '', GO, PAD].join('\n');

/** A train's issue on the board, 60 KB of body; `trainState` false leaves its board Train state unset. @param {Train} t */
function issueOf(t) {
  const open = t.open ?? !FINISHED.includes(t.h.state);
  const values = [...(t.trainState === false ? [] : [{ name: t.h.state, field: { id: FIELDS['Train state'], name: 'Train state' } }]), { name: open ? 'Todo' : 'Done', field: { id: FIELDS.Status, name: 'Status' } }, ...(t.boardVersion === false ? [] : [{ text: t.h.version, field: { id: FIELDS.Version, name: 'Version' } }])];
  return { id: `I_${t.n}`, number: t.n, title: t.title ?? `Autopilot train: T${t.h.version}`, state: open ? 'OPEN' : 'CLOSED', body: body(t.h), repository: { nameWithOwner: config().repo }, projectItems: { nodes: [{ id: `item-${t.n}`, project: { id: BOARD }, fieldValues: { nodes: values } }] }, subIssues: { nodes: (t.cars ?? []).map((n) => ({ number: n, state: 'OPEN' })) } };
}

/** The journal's trains_latest rows. @param {Train[]} trains */
const rowsOf = (trains) => trains.filter((t) => !t.unkeyed).map((t) => ({ train_issue: String(t.n), state: (t.jh ?? t.h).state, state_at: t.at ?? '2026-12-09T10:00:00Z', kind: (t.jh ?? t.h).kind ?? 'standard', short_name: `T${t.h.version}`, version: (t.jh ?? t.h).version }));

/** 146 closed trains, 0.1.0 to 0.15.5, an arrived 0.16.0 whose issue is closed, a ready 0.16.1 and two drafts; `extra` beside them. @param {Train[]} [extra] @returns {Train[]} */
const fleet = (extra = []) => [
  ...Array.from({ length: 146 }, (_, i) => ({ n: 1000 + i, h: { state: 'closed', version: `0.${1 + Math.floor(i / 10)}.${i % 10}` } })),
  { n: 1146, h: { state: 'arrived', version: '0.16.0' } },
  { n: 1147, h: { state: 'draft', version: '0.16.2' } },
  { n: 1148, h: { state: 'ready', version: '0.16.1' }, cars: [2001] },
  { n: 1149, h: { state: 'draft', version: '0.16.3' } },
  ...extra,
];

/**
 * GitHub and the journal of these trains: the closed title search newest first, the read mirror `mirror` where given.
 * @param {Train[]} trains @param {{ mirror?: Train[], fail?: RegExp, closedExtra?: any[] }} [o]
 */
function world(trains, { mirror, fail, closedExtra = [] } = {}) {
  const issues = trains.map(issueOf);
  const titled = (/** @type {any} */ i) => /Autopilot/.test(i.title);
  /** @type {string[]} */
  const asked = [];
  /** @type {string[]} */
  const queries = [];
  const rest = restTrains({ board: issues, open: issues.filter((i) => i.state === 'OPEN' && titled(i)), closed: [...closedExtra, ...issues.filter((i) => i.state === 'CLOSED' && titled(i)).reverse()], issues: [...issues, ...closedExtra], boardNode: BOARD, asked });
  /** @param {string[]} args */
  const gh = (args) => {
    const q = String(args.find((a) => String(a).startsWith('query=')) ?? '').slice(6);
    if (q) queries.push(q);
    if (fail?.test(q || String(args.find((a, i) => i > 0 && !String(a).startsWith('-'))))) throw new Error('Command failed: gh api\nHTTP 502: Bad Gateway');
    return rest(args) ?? assert.fail(`unexpected gh ${args.join(' ').slice(0, 160)}`);
  };
  /** @type {[string, any][]} */
  const reads = [];
  /** @param {string} sql @param {any} [o] */
  const read = (sql, o) => (reads.push([sql, o]), sql.includes('.trains_latest`') ? rowsOf(o?.from === 'write' || !mirror ? trains : mirror) : []);
  const bodies = () => asked.filter((u) => /^repos\/[^/]+\/[^/]+\/issues\/\d+$/.test(u)).map((u) => Number(u.split('/').at(-1))).sort((a, b) => a - b);
  const batch = () => queries.filter((q) => q.includes('projectItems')).flatMap((q) => [...q.matchAll(/\bi(\d+): issue/g)].map((m) => Number(m[1]))).sort((a, b) => a - b);
  return { gh, read, reads, queries, bodies, batch };
}

/** @param {ReturnType<typeof world>} w @param {Partial<Parameters<typeof readAll>[0]>} [o] */
const read = (w, o = {}) => readAll({ gh: w.gh, board: BOARD, read: w.read, journal: true, ...o });
const readers = { comments: () => [], tails: () => [], issues: () => ({}), gate: () => ({ go: true, text: 'GO' }) };
const failing = (/** @type {any} */ r) => r.conditions.filter((/** @type {any} */ c) => !c.ok).map((/** @type {any} */ c) => c.id);

test('[2311-e32a9a] with 150 trains of 60 KB bodies the signal reads the open trains and a bounded set of closed ones, and decides as before', () => {
  const w = world(fleet());
  const narrow = read(w);
  assert.deepEqual(w.bodies(), [1146, 1147, 1148, 1149], 'the open trains and the previous one: no other closed body');
  assert.ok(w.queries.every((q) => !/\bbody\b/.test(q)), 'no GraphQL read asks for a body');
  const all = world(fleet());
  const whole = read(all, { want: (rows) => rows.map((r) => r.number) });
  assert.equal(all.bodies().length, 150);
  const [a, b] = [signal({ trains: narrow.trains, ...readers }), signal({ trains: whole.trains, ...readers })];
  assert.deepEqual([a.outcome, a.line, a.saw, a.conditions], [b.outcome, b.line, b.saw, b.conditions]);
  assert.equal(a.outcome, 'green', a.line);
});

test('[2311-98e8b5] after a --set-state the read mirror has not caught up with, discovery reads the move from the write store', () => {
  const mirror = fleet().map((t) => (t.n === 1148 ? { ...t, h: { ...t.h, state: 'draft' } } : t));
  const w = world(fleet(), { mirror });
  const r = read(w);
  assert.deepEqual(w.reads.filter(([sql]) => sql.includes('.trains_latest`')).map(([, o]) => o), [{ from: 'write' }], 'one read, of the write store');
  assert.equal(r.trains.find((t) => t.number === 1148)?.row?.state, 'ready');
  assert.equal(signal({ trains: r.trains, ...readers }).outcome, 'green');
  // The mirror's row, read instead, would hold it.
  const stale = world(fleet(), { mirror });
  const held = signal({ trains: read(stale, { read: (/** @type {string} */ sql) => stale.read(sql) }).trains, ...readers });
  assert.deepEqual(failing(held), ['J']);
});

test("[2311-adb5e2] discovery is one read of trains_latest with no view of views, inside READ_BUDGET on a SQLite journal of this deployment's size", async (t) => {
  assert.match(DISCOVERY_SQL(), /^SELECT train_issue, state, state_at, kind, short_name, version FROM `\{\{project\}\}\.\{\{dataset\}\}\.trains_latest` WHERE /);
  assert.deepEqual(heavyViewsOf(DISCOVERY_SQL()), []);
  for (const file of ['quality/views/trains_latest.sql', 'quality/views-sqlite/trains_latest.sql']) {
    const text = fs.readFileSync(path.join(systemRoot(), file), 'utf8');
    const ctes = [...text.matchAll(/^(?:WITH\s+)?(\w+) AS \(/gm)].map((m) => m[1]);
    const sources = [...text.matchAll(/\b(?:FROM|JOIN)\s+`?(?:\{\{project\}\}\.\{\{dataset\}\}\.)?(\w+)`?/g)].map((m) => m[1]).filter((n) => !ctes.includes(n));
    assert.deepEqual([...new Set(sources)], ['trains'], `${file} reads the trains table alone`);
  }
  const w = world(fleet());
  read(w);
  assert.equal(w.reads.filter(([sql]) => sql.includes('.trains_latest`')).length, 1, 'one read');

  // 1,000 trains of five moves each: this deployment has recorded under 200.
  const project = process.env.RT_GCP_PROJECT;
  process.env.RT_GCP_PROJECT = 'none';
  try {
    const states = ['draft', 'ready', 'running', 'arrived', 'closed'];
    const rows = Array.from({ length: 1000 }, (_, i) => states.map((state, k) => trainStateRow({ train: 5000 + i, state, source: 'signal', kind: 'standard', shortName: `T${i}`, version: `0.${i}.0`, recordedAt: new Date(Date.UTC(2026, 0, 1) + (i * 5 + k) * 60_000).toISOString() }))).flat();
    await append('trains', rows, { token: 'sqlite' });
    const r = discoverTrains({ read: querySync });
    t.diagnostic(`discovery of ${r.rows.length} trains on SQLite: ${r.ms} ms (READ_BUDGET ${READ_BUDGET.ms} ms)`);
    assert.equal(r.rows.length, 1000);
    assert.ok(r.rows.every((x) => x.state === 'closed'));
    assert.ok(r.ms < READ_BUDGET.ms, `${r.ms} ms`);
  } finally {
    process.env.RT_GCP_PROJECT = project;
  }
});

test('[2311-5428d4] a body that disagrees with its journal row holds the start and names the field; a train with no row is found by its title and said so', () => {
  /** @type {[(t: Train) => Train, RegExp][]} */
  const cases = [
    [(t) => (t.n === 1146 ? { ...t, jh: { ...t.h, state: 'running' } } : t), /J\. #1146 \(T0\.16\.0 0\.16\.0\): its State line says arrived, the journal running/],
    [(t) => (t.n === 1148 ? { ...t, jh: { ...t.h, kind: 'cart' } } : t), /J\. #1148 \(T0\.16\.1 0\.16\.1\): its Kind is standard, the journal's cart/],
    [(t) => (t.n === 1148 ? { ...t, jh: { ...t.h, version: '0.16.9' } } : t), /J\. #1148 \(T0\.16\.1 0\.16\.1\): its Version is 0\.16\.1, the journal's 0\.16\.9/],
  ];
  for (const [change, said] of cases) {
    const r = signal({ trains: read(world(fleet().map(change))).trains, ...readers });
    assert.deepEqual([r.outcome, failing(r)], ['red', ['J']]);
    assert.match(r.line, said);
  }
  // A line ahead of its row is recorded by the tick, a board's too, so the hold lasts a tick.
  const ahead = journalLines(read(world(fleet().map(cases[0][0]))).trains, [], { post: false, write: async () => ({ ok: true }) });
  assert.deepEqual(ahead.warnings, ["#1146 (T0.16.0 0.16.0): its State line says arrived, but the journal's trains say running (--post records its line)"]);

  const w = world(fleet([{ n: 1301, h: { state: 'running', version: '0.16.5' }, unkeyed: true }, { n: 1300, h: { state: 'ready', version: '0.17.0' }, unkeyed: true, cars: [2003] }]));
  const r = read(w);
  assert.deepEqual(r.trains.filter((t) => t.foundBy === 'title').map((t) => t.number), [1301, 1300]);
  assert.ok(r.warnings.includes("!! #1301 (T0.16.5 0.16.5) is running, and the journal's trains did not find it: only its title did. `signal.mjs --set-state 1301 running` records it"), r.warnings.join('\n'));
  const s = signal({ trains: r.trains, ...readers });
  assert.ok(s.notes.some((n) => n.startsWith("!! #1300 (T0.17.0 0.17.0) is ready, and the journal's trains, the index the dispatcher finds a vehicle by, did not find it: it is not in the journal's trains.")), s.notes.join('\n'));
});

test('[2311-34d5e4] a ready, running or unreadable train is kept whatever its closure, outside every window and with no Autopilot title; uncertainty prevents a start', () => {
  const old = '2025-01-01T00:00:00Z';
  const hidden = [
    { n: 900, h: { state: 'running', version: '0.0.1' }, open: false, title: 'Release 0.0.1', at: old },
    { n: 901, h: { state: 'ready', version: '0.0.2' }, open: false, title: 'Release 0.0.2', at: old, cars: [2002] },
    { n: 902, h: { state: 'paused (by hand)', version: '0.0.3' }, jh: { state: 'running', version: '0.0.3' }, open: false, title: 'Release 0.0.3', at: old },
  ];
  const w = world(fleet(hidden));
  const r = read(w);
  assert.deepEqual(w.bodies().filter((n) => n < 1000), [900, 901, 902]);
  assert.deepEqual(r.trains.filter((t) => t.number < 1000).map((t) => [t.number, t.open, t.state]), [[900, false, 'running'], [901, false, 'ready'], [902, false, 'unreadable']]);
  const s = signal({ trains: r.trains, ...readers });
  assert.equal(s.outcome, 'red');
  assert.match(s.line, /1\. #900 .* is running.*#902 .*'s \*\*State:\*\* line says "paused"/);

  const down = () => {
    throw new Error('the journal could not be read: Access Denied');
  };
  assert.throws(() => read(world(fleet()), { read: down }), /the journal's trains \(trains_latest, its write store\) could not be read after \d+\.\d s: the journal could not be read: Access Denied/);
  assert.throws(() => read(world(fleet(), { fail: /issues\/1148$/ })), /issues\/1148 failed after/);
  const cut = (/** @type {string[]} */ args) => (args.some((a) => String(a).includes('is:open')) ? JSON.stringify({ data: { search: { issueCount: 101, pageInfo: { hasNextPage: false }, nodes: [] } } }) : world(fleet()).gh(args));
  assert.throws(() => readAll({ gh: cut, board: BOARD, read: world(fleet()).read, journal: true }), /is:open in:title "Autopilot" was read only in part \(0 of 101\)/);
});

test('[2311-9cd08f] the previous train and the last Ambulance are found older than any window, past intervening draft and ready trains', () => {
  const old = '2025-03-01T00:00:00Z';
  const trains = fleet([
    { n: 1500, h: { state: 'arrived', version: '0.20.0' }, at: old },
    { n: 1501, h: { state: 'draft', version: '0.20.1' } },
    { n: 1502, h: { state: 'draft', version: '0.20.2' } },
    { n: 1503, h: { state: 'ready', version: '0.20.3' }, cars: [2004] },
    { n: 1504, h: { state: 'arrived', version: '0.20.3.1', kind: 'ambulance' }, at: old },
    { n: 1505, h: { state: 'ready', version: '0.20.4', kind: 'ambulance' }, cars: [2005] },
  ]).filter((t) => t.n < 1146 || t.n >= 1500);
  const w = world(trains);
  const r = read(w);
  assert.deepEqual(w.bodies(), [1500, 1501, 1502, 1503, 1504, 1505], 'the waiting train passed by an Ambulance takes its previous train past it');
  const green = signal({ trains: r.trains, ...readers });
  assert.equal(green.train, 1503);
  assert.match(green.conditions.find((c) => c.id === '2')?.text ?? '', /^the previous train, #1500 \(T0\.20\.0 0\.20\.0\), has arrived$/);

  /** @type {number[]} */
  const asked = [];
  const tails = (/** @type {number} */ n) => (asked.push(n), n === 1500 ? [{ number: 77, open: true, body: '**Blocks:** next train' }] : []);
  const blocked = signal({ trains: r.trains, ...readers, tails });
  assert.deepEqual(asked, [1500]);
  assert.match(blocked.line, /^#1503 🔴 red: 5\. #77, a manual tail of #1500 .*; the Ambulance #1505 .* is red too: A2\. the last train to run, #1504 \(T0\.20\.3\.1 0\.20\.3\.1\), was an Ambulance/);

  // Discovery that cannot establish a previous train never starts one.
  const reports = Array.from({ length: 50 }, (_, i) => ({ number: 7000 + i, title: 'Autopilot train: an old report', state: 'CLOSED', body: 'no State line', repository: { nameWithOwner: config().repo }, projectItems: { nodes: [] }, subIssues: { nodes: [] } }));
  const lone = read(world([{ n: 1148, h: { state: 'ready', version: '0.16.1' }, cars: [2001] }], { closedExtra: reports }));
  assert.equal(lone.whole, false);
  const none = signal({ trains: lone.trains, whole: lone.whole, ...readers });
  assert.deepEqual([none.outcome, failing(none)], ['red', ['2']]);
  assert.match(none.line, /2\. no earlier train was found, so its arrival cannot be checked; the closed trains or the board were read only in part/);
});

test('[2311-9cd08f] a finished train whose version discovery lacks is read, so its blocking tail still holds the next train', () => {
  const tails = (/** @type {number} */ n) => (n === 1 ? [{ number: 77, open: true, body: '**Blocks:** next train' }] : []);
  const lacking = [
    { trains: [{ n: 1, h: { state: 'closed', version: '0.1.0' }, jh: { state: 'closed', version: null } }, { n: 2, h: { state: 'ready', version: '0.2.0' }, cars: [9] }], journal: true },
    { trains: [{ n: 1, h: { state: 'closed', version: '0.1.0' }, boardVersion: false }, { n: 2, h: { state: 'ready', version: '0.2.0' }, cars: [9] }], journal: false },
  ];
  for (const { trains, journal } of lacking) {
    const w = world(trains);
    const r = read(w, { journal });
    assert.deepEqual(w.bodies(), [1, 2], `journal ${journal}`);
    const s = signal({ trains: r.trains, whole: r.whole, ...readers, tails });
    assert.deepEqual([s.outcome, failing(s)], ['red', ['5']], s.line);
  }
});

test('[2311-5428d4] a train with no journal row is recorded from its line, though the board says the same', () => {
  const r = read(world(fleet([{ n: 1301, h: { state: 'running', version: '0.16.5' }, unkeyed: true }, { n: 1302, h: { state: 'arrived', version: '0.15.9' }, unkeyed: true }])));
  const lines = journalLines(r.trains, [], { post: false, write: async () => ({ ok: true }) });
  assert.deepEqual(lines.warnings, [
    "#1301 (T0.16.5 0.16.5): its State line says running, but the journal's trains say nothing (--post records its line)",
    "#1302 (T0.15.9 0.15.9): its State line says arrived, but the journal's trains say nothing (--post records its line)",
  ]);
});

test('[2311-325e7d] the title fallback reads the board fields of the trains read alone', () => {
  const w = world(fleet([{ n: 1310, h: { state: 'ready', version: '0.17.0' }, unkeyed: true, trainState: false, cars: [2006] }]));
  const r = read(w);
  assert.deepEqual(w.bodies(), [1146, 1147, 1148, 1149, 1310]);
  assert.deepEqual(w.batch(), w.bodies(), 'board fields by number, for those trains and no other');
  const t = r.trains.find((x) => x.number === 1310);
  assert.deepEqual([t?.foundBy, t?.itemId, t?.boardState, t?.status], ['title', 'item-1310', null, 'Todo']);
});

test("[2311-174dde] the Ambulance collection, ingestion, the grill's brief and the plan lint each read their own trains, and no other body", () => {
  const trains = fleet([{ n: 1400, h: { state: 'closed', version: '0.15.5.1', kind: 'ambulance' } }, { n: 1401, h: { state: 'draft', version: '0.16.1.1', kind: 'ambulance' } }]);
  /** @param {(rows: any[]) => number[]} [want] */
  const bodies = (want) => {
    const w = world(trains);
    read(w, want ? { want } : {});
    return w.bodies();
  };
  assert.deepEqual(bodies(ambulanceWant(1401)), [1145, 1146, 1400], 'the last Ambulance, the train before it and every train since');
  assert.deepEqual(bodies(ingestWant({ '1100|manual': 'open', '1101|manual': 'done' })), [1100, 1146, 1147, 1148, 1149, 1401], 'the road, every arrived train and a closed one whose tail is owed');
  assert.deepEqual(bodies(formedWant), [1147, 1148, 1149, 1401], "the grill's brief: every draft, ready and running train");
  const lint = bodies();
  assert.ok([1147, 1148, 1149, 1401].every((n) => lint.includes(n)) && lint.length === 5, `the make-up's vehicles: ${lint}`);
});

test('[2311-a261c3] an arrived train whose issue is closed counts as the previous train', () => {
  const r = read(world(fleet()));
  const t = r.trains.find((x) => x.number === 1146);
  assert.deepEqual([t?.state, t?.open], ['arrived', false]);
  const s = signal({ trains: r.trains, ...readers });
  assert.deepEqual(s.conditions.find((c) => c.id === '2'), { id: '2', name: 'the previous train arrived', ok: true, text: 'the previous train, #1146 (T0.16.0 0.16.0), has arrived' });
});

test('[2311-75036f] a failed board read says the call and its time, an answer that is no JSON its size', () => {
  for (const [fail, said] of /** @type {[RegExp, RegExp][]} */ ([
    [/^query \{ repository/, /^Error: gh api graphql -f \(repository\) failed after \d+\.\d s: Command failed: gh api HTTP 502: Bad Gateway$/],
    [/^query \{ search/, /^Error: gh api graphql -f \(search\) failed after \d+\.\d s: .*HTTP 502/],
    [/\/sub_issues\?/, /^Error: gh api --paginate --slurp repos\/\S+\/issues\/\d+\/sub_issues\?per_page=100 failed after \d+\.\d s: .*HTTP 502/],
  ])) {
    assert.throws(() => read(world(fleet(), { fail })), said, String(fail));
  }
  const w = world(fleet());
  const cut = (/** @type {string[]} */ args) => (/issues\/1148$/.test(String(args.at(-1))) ? `{"body": "${'x'.repeat(4096)}` : w.gh(args));
  assert.throws(() => readAll({ gh: cut, board: BOARD, read: w.read, journal: true }), /GitHub answered #1148 with 4 KB that is not JSON/);
});

// protects: #2311 a waiting train arrived by hand and closed after an Ambulance passed it, neither previous nor last, keeps its arrival and close-out
test('#2311 a train on its way at the tick before is read whatever its place, so its arrival and its close-out go out', async () => {
  const board = process.env.RT_BOARD_NUMBER;
  process.env.RT_BOARD_NUMBER = 'none';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'signal-2311-'));
  try {
    const trains = fleet([
      { n: 1500, h: { state: 'arrived', version: '0.20.0' } },
      { n: 1503, h: { state: 'arrived', version: '0.20.3' }, cars: [2004] },
      { n: 1504, h: { state: 'arrived', version: '0.20.3.1', kind: 'ambulance' } },
    ]).filter((t) => t.n < 1146 || t.n >= 1500);
    /** @param {number[]} onTheWay */
    const tick = async (onTheWay) => {
      fs.writeFileSync(stateFile(dir), JSON.stringify({ idle: null, onTheWay }));
      const w = world(trains);
      /** @type {string[]} */
      const sent = [];
      /** @type {number[]} */
      const closed = [];
      /** @param {string[]} args */
      const gh = (args) => (args.some((a) => /^repos\/[^/]+\/[^/]+\/issues\/\d+\/comments/.test(String(a))) || args[0] === 'issue' ? '' : w.gh(args));
      await run({ post: true, gh, read: w.read, dir, now: new Date('2026-12-10T12:00:00Z'), gate: () => ({ go: true, text: 'GO' }), notify: (/** @type {string} */ m) => (sent.push(m), true), manualImpl: async () => false, conductor: () => ({ alive: true, said: 'alive' }), postImpl: async () => [], closeOut: async ({ train }) => (closed.push(train), { lines: ['closed'] }), write: async () => ({ ok: true }) });
      return { bodies: w.bodies(), arrivals: sent.filter((m) => m.startsWith('🏁')), closed };
    };
    const kept = await tick([1503]);
    assert.ok(kept.bodies.includes(1503));
    assert.deepEqual(kept.arrivals.map((m) => m.split(' ')[1]), ['#1503']);
    assert.deepEqual(kept.closed, [1503]);
    const unsaved = await tick([]);
    assert.ok(!unsaved.bodies.includes(1503), 'neither its previous nor the last finished train: read only because it was on its way');
  } finally {
    process.env.RT_BOARD_NUMBER = board;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
