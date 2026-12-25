import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

import { lineView } from '../../train/ops/core/model.mjs';

const PAGE = fs.readFileSync(new URL('../../train/ops/index.html', import.meta.url), 'utf8');
const cut = (/** @type {string} */ from, /** @type {string} */ to) => {
  const start = PAGE.indexOf(from);
  const end = PAGE.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `the page holds ${from}`);
  return PAGE.slice(start, end);
};
const day = (/** @type {number} */ d) => `2026-12-${String(d).padStart(2, '0')}T10:00:00.000Z`;

/** @typedef {{ n: number, state: string, version: string, at?: string | null }} Row */

/** The server's record: a closed train on the board alone, any other in the status and on the board. @param {Row[]} rows @returns {any} */
const rawOf = (rows) => ({
  fetched_at: day(25),
  calls: {
    status: { ok: true, data: { snapshot: { at: day(25) }, status: { trains: rows.filter((r) => r.state !== 'closed').map((r) => ({ train: r.n, state: r.state, version: r.version, cars: [] })) } } },
    board: { ok: true, data: { trains: rows.map((r) => ({ train: r.n, state: r.state, version: r.version, arrived_at: r.at ?? null, cars: [] })) } },
  },
});

/** The page's own renderLine over the model's line: its cards and fold, and the click that shows more. @param {Row[]} rows @param {number[]} [talked] */
function drawn(rows, talked = []) {
  const boxes = /** @type {Record<string, string>} */ ({ '#timeline': '', '#signal': '' });
  const blank = () => '';
  const ctx = vm.createContext({
    V: { line: lineView(rawOf(rows)), details: {} }, SAID: { list: talked.map((train) => ({ train })) }, receipts: (/** @type {any[]} */ list) => list, store: { open: {} },
    $: (/** @type {string} */ id) => id, morph: (/** @type {string} */ id, /** @type {string} */ html) => { boxes[id] = html; },
    link: (/** @type {number} */ n) => `#${n}`, lagTag: blank, heldTag: blank, hm: blank, ago: blank, aliveHtml: blank, progressLine: blank, saidHtml: blank, detailHtml: blank, goSaid: blank, md: blank,
    askSaid() {}, composer() {},
  });
  vm.runInContext([cut('const esc = ', '\n'), cut('const stateTag = ', '\n'), cut('const trainName = ', '\n'), cut('function trainCard(', '\nconst until = '), cut('const LINE_SHOWN = ', "\n// ---------- the owner's message"), 'this.line = { renderLine, more };'].join('\n'), ctx);
  const read = () => {
    ctx.line.renderLine();
    const html = boxes['#timeline'];
    return {
      cards: [...html.matchAll(/data-tr="(\d+)"[\s\S]*?<span class="state st-(\w+)"/g)].map((m) => `${m[1]} ${m[2]}`),
      button: /data-more="arrived"[^>]*>([^<]*)</.exec(html)?.[1] ?? null,
    };
  };
  return { read, click: () => { ctx.line.more.arrived += 3; return read(); } };
}

// protects: a train's state or version moving it on the line, away from the order the trains arrived in (unit)
test('[2379-c07083] an arrived train older than a closed one is drawn before it, both shown with their state, whatever their versions', () => {
  const { read } = drawn([
    { n: 7102, state: 'closed', version: '0.4.0', at: day(12) },
    { n: 7101, state: 'arrived', version: '0.9.0', at: day(10) },
    { n: 7103, state: 'arrived', version: '0.5.0', at: day(14) },
    { n: 7104, state: 'running', version: '0.9.1' },
  ]);
  assert.deepEqual(read(), { cards: ['7101 arrived', '7102 closed', '7103 arrived', '7104 running'], button: null });
});

// protects: a version ordering trains with different arrivals, or an unread arrival drawn as a new one (unit)
test('[2379-c07083] equal arrivals fall back to the version; a train with no arrival read is older than every timed one and stays unknown', () => {
  const line = lineView(rawOf([
    { n: 7201, state: 'arrived', version: '0.9.9' },
    { n: 7202, state: 'closed', version: '0.9.8', at: 'not a time' },
    { n: 7203, state: 'closed', version: '0.5.1', at: day(10) },
    { n: 7204, state: 'arrived', version: '0.5.2', at: day(10) },
    { n: 7205, state: 'closed', version: '0.5.0', at: day(11) },
  ]));
  assert.deepEqual(line.finished.map((t) => t.n), [7205, 7204, 7203, 7201, 7202]);
  assert.equal(line.finished[3].arrived_at, null);
  assert.deepEqual([line.arrived.map((t) => t.n), line.closed.map((t) => t.n)], [[7204, 7201], [7202, 7203, 7205]], "the plugin's pane still reads its two lists");
});

// protects: an arrival only the status carries, read as unknown (unit)
test("[2379-c07083] the status's own arrival orders a train the board has not read", () => {
  const raw = rawOf([{ n: 7211, state: 'arrived', version: '0.9.0' }, { n: 7212, state: 'closed', version: '0.5.0', at: day(12) }]);
  raw.calls.status.data.status.trains[0].arrived_at = day(10);
  assert.deepEqual(lineView(raw).finished.map((t) => [t.n, t.arrived_at]), [[7212, day(12)], [7211, day(10)]]);
});

const MIXED = /** @type {Row[]} */ (Array.from({ length: 8 }, (_, i) => ({ n: 7301 + i, state: i % 2 ? 'closed' : 'arrived', version: `0.${9 - i}.0`, at: day(i + 1) })));

// protects: old trains left arrived pushing the newest closed ones behind the button, or a fold that hides its size (unit)
test('[2379-97b28b] the three newest finished trains show, the fold holds the oldest of both states, and its button says how many', () => {
  const page = drawn(MIXED);
  assert.deepEqual(page.read(), { cards: ['7306 closed', '7307 arrived', '7308 closed'], button: 'Show 3 of 5 earlier' });
  assert.deepEqual(page.click(), { cards: ['7303 arrived', '7304 closed', '7305 arrived', '7306 closed', '7307 arrived', '7308 closed'], button: 'Show 2 of 2 earlier' });
  assert.deepEqual([page.click().cards.length, page.read().button], [8, null]);
});

// protects: a conversation of the last day folded away with its train, or counted by the button (#2273) (unit)
test('[2379-97b28b] a finished train with a conversation of the last day never folds, in either state, and the button counts the others', () => {
  const page = drawn(MIXED, [7301, 7304, 7308]);
  assert.deepEqual(page.read(), { cards: ['7301 arrived', '7304 closed', '7306 closed', '7307 arrived', '7308 closed'], button: 'Show 3 of 3 earlier' });
  assert.deepEqual([page.click().cards.length, page.read().button], [8, null]);
});

// protects: a train the status still calls arrived and the board closed, drawn as both (#1555) (unit)
test("[2379-f01f5e] no train is drawn twice across the line's parts, the status and the board disagreeing on one", () => {
  const raw = [...MIXED.slice(0, 2), { n: 7401, state: 'running', version: '1.0.0' }, { n: 7402, state: 'ready', version: '1.0.1' }];
  const both = rawOf(raw);
  both.calls.board.data.trains.find((/** @type {any} */ b) => b.train === 7301).state = 'closed';
  const line = lineView(both);
  assert.deepEqual([...line.finished, ...line.running, ...line.next].map((t) => `${t.n} ${t.state}`), ['7302 closed', '7301 arrived', '7401 running', '7402 ready']);
  assert.deepEqual(drawn(raw).read().cards, ['7301 arrived', '7302 closed', '7401 running', '7402 ready']);
});
