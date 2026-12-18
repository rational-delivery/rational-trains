// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { arrivalsOf, bandOf, linesOf } from '../../train/watch/trains-line.mjs';
import { cheerRows, cheersOf, readCheers, seeCheer } from '../../hooks/train-pane.mjs';
import { carryOver } from '../../train/ambulance.mjs';
import { statusTrains } from '../../train/snapshot.mjs';

const NOW = new Date('2026-12-09T12:00:00Z');
const at = (minutesAgo) => new Date(NOW.getTime() - minutesAgo * 60_000).toISOString();
const done = (n, ago, o = {}) => ({ train: n, state: 'arrived', kind: 'standard', short_name: `T${n}`, version: `0.${n}.0`, arrived_at: at(ago), cars: [{ car: 1, state: 'merged' }], ...o });
const snap = (trains, name = 'Shop') => ({ at: at(1), status: { deployment: { repo: `acme/${name}`, system_name: name }, trains, waiting: [], dispatch: [], signal: null } });

function product(name = 'Shop') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cheer-2310-'));
  fs.mkdirSync(path.join(dir, '.git'));
  fs.writeFileSync(path.join(dir, 'rational-trains.env'), `RT_SYSTEM_NAME=${name}\n`);
  return dir;
}

/** A mod host with one store across reloads; each reload is a new hub, as a new process is. */
const hostOf = (store, answer) => ({
  plugin: { root: '/plugin' },
  store: { get: async (k) => store.get(k), set: async (k, v) => void store.set(k, v), delete: async (k) => void store.delete(k) },
  ui: { invalidate: () => undefined },
  process: { run: async () => ({ exitCode: 0, stdout: JSON.stringify(answer()) }) },
});
const E = { Box: (p) => ({ box: p }), Text: (p) => ({ text: p.children }), Button: (p) => ({ button: p }) };
const shown = ($, hub) => cheerRows($, E, hub).map((r) => r.box.children[0].text);

// protects: [2310-d6eeaa] each arrival is selected whatever train the band shows: no tail, a drafted or a running successor
test('[2310-d6eeaa] arrivals are selected apart from the current train, which keeps its status', () => {
  const dir = product();
  try {
    const trains = [done(7, 30), done(8, 20 * 60, { state: 'closed' }), done(5, 8 * 24 * 60), { train: 9, state: 'running', kind: 'standard', short_name: 'Next', version: '0.9.0', cars: [{ car: 1, state: 'working' }] }];
    const keyed = [{ key: 'shop', snap: snap(trains) }];
    const got = arrivalsOf(path.join(dir, 'src'), keyed, NOW);
    assert.deepEqual(got.arrivals.map((a) => [a.train, a.version]), [[8, '0.8.0'], [7, '0.7.0']], 'a week back, the oldest first');
    assert.equal(bandOf(dir, keyed, NOW).badge.text, 'RUNNING', 'the band keeps the running train');
    const drafted = arrivalsOf(dir, [{ key: 'shop', snap: snap([done(7, 30), { train: 9, state: 'draft', go: '---' }]) }], NOW);
    assert.deepEqual(drafted.arrivals.map((a) => a.train), [7]);
    assert.equal(arrivalsOf(os.tmpdir(), keyed, NOW), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: [2310-d6eeaa] reads never acknowledge; Seen on either surface holds across reloads, per deployment
test('[2310-d6eeaa] the congratulation stands until seen, once per deployment and train', async () => {
  const store = new Map();
  const arrivals = { shop: [{ train: 7, title: '🚅 #7 T7', version: '0.7.0', arrived_at: at(30) }] };
  let key = 'shop';
  const $ = hostOf(store, () => ({ deployment: key, arrivals: arrivals.shop }));
  const band = {};
  await readCheers($, band, '/repo');
  await readCheers($, band, '/repo');
  assert.deepEqual(shown($, band), ['🎉 Congratulations: 🚅 #7 T7 v0.7.0 arrived'], 'repeated reads keep it');
  const reloaded = {};
  await readCheers($, reloaded, '/repo');
  assert.equal(shown($, reloaded).length, 1, 'a reload before Seen still shows it');
  cheerRows($, E, reloaded)[0].box.children[1].button.onPress();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(shown($, reloaded), [], 'Seen hides it at once');
  await readCheers($, band, '/repo');
  assert.deepEqual(shown($, band), [], 'the other surface reads the same record');
  const after = {};
  await readCheers($, after, '/repo');
  assert.deepEqual(shown($, after), [], 'a reload after Seen');
  key = 'farm';
  const other = {};
  await readCheers($, other, '/repo');
  assert.equal(shown($, other).length, 1, 'another deployment with the same train number is its own');
  await seeCheer($, other, 7);
  assert.equal(cheersOf(other).arrivals.length, 0);
  assert.deepEqual([...store.keys()].sort(), ['cheer:farm:7', 'cheer:shop:7']);
});

// protects: [2310-d6eeaa] the status line's 🎉 from arrived_at for its window, then the line it read before
test('[2310-d6eeaa] the status line congratulates for its window from arrived_at', () => {
  const line = (ago, more = []) => linesOf([snap([done(7, ago), ...more])], NOW)[0]?.line ?? null;
  assert.equal(line(0), '🎉 #7 v0.7.0 arrived');
  assert.equal(line(59), '🎉 #7 v0.7.0 arrived');
  assert.doesNotMatch(String(line(61)), /🎉/);
  assert.doesNotMatch(String(line(-5)), /🎉/, 'not before its arrival');
  assert.match(String(line(5, [{ train: 9, state: 'running', kind: 'standard', version: '0.9.0', cars: [{ car: 1, state: 'working' }] }])), /#9/, 'a running successor keeps the line');
});

// protects: the closing congratulation ends Carry over and changes none of its items
test('#2310 the congratulations heading ends Carry over', () => {
  const retro = (carry) => ['## Retrospective: train #7 (T7, 0.7.0)', '', 'What it was.', '', '### Went well', '- x', '', '### Went badly', 'None.', '', '### Surprises', 'None.', '', '### Carry over', carry, '', '## 🎉 Congratulations: #7 T7 v0.7.0 arrived', 'It shipped the band.'].join('\n');
  assert.deepEqual(carryOver(retro('- None.')), { items: [], missing: false });
  assert.deepEqual(carryOver(retro('- **Code debt → #702:** #683.')).items, [{ first: '**Code debt → #702:** #683.', text: '**Code debt → #702:** #683.' }]);
});

// protects: [2310-d6eeaa] the snapshot carries a closed train for its week of congratulation, after a later arrival too
test('[2310-d6eeaa] a closed train stays in the status for the week its arrival is congratulated', () => {
  const row = (n, ago) => ({ train_issue: String(n), state: 'closed', state_at: at(ago - 10), arrived_at: at(ago), kind: null, short_name: `T${n}`, version: `0.${n}.0` });
  const rows = [row(6, 9 * 24 * 60), row(7, 24 * 60), row(8, 60)];
  assert.deepEqual(statusTrains(rows, new Map(), NOW.getTime()).map((t) => t.train).sort(), [7, 8]);
});

// protects: [2310-d6eeaa] a GitHub limit on another train wins over the congratulation
test('[2310-d6eeaa] a limit on another train holds the line through the congratulation', () => {
  const s = snap([done(7, 3 * 60), done(8, 20)]);
  s.status.waiting = [{ train: 7, kind: 'limit', what: 'GitHub limit' }];
  const [row] = linesOf([s], NOW);
  assert.match(row.line, /#7.*your call/);
  assert.equal(row.holds, true);
});
