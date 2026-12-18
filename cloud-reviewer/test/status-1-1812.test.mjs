import { test } from 'node:test';
import assert from 'node:assert/strict';
import { badgeOf, healthLines } from '../../hooks/train-pane.mjs';
import { carsBlock } from '../../hooks/train-cars.mjs';
import { bandView, readBand } from '../../hooks/train-band.mjs';
import { hubView, readHub } from '../../hooks/ui-kit.mjs';
import { followFrom, followInputs } from '../../train/watch/train-follow.mjs';

const E = new Proxy({}, { get: (_, type) => (props) => ({ type, props }) });
const car = (n, state, o = {}) => ({ n, state, title: `Car ${n}`, place: n, lane: null, merged_at: null, rounds: null, dev_review_usd: null, findings: null, road: { steps: [], queue: null }, depends: [], ...o });

// protects: [1812-65115f] a start promised on screen while the dispatcher is paused or has not read its signal for two ticks
test('[1812-65115f] the ready header promises no tick when the signal is old or the dispatcher paused', () => {
  const now = new Date(2026, 10, 15, 16, 10);
  const at = (min) => new Date(now.getTime() - min * 60_000).toISOString();
  const trains = [{ train: 5, state: 'ready', state_at: at(600), short_name: 'First', version: '0.7.30' }];
  const snap = (signalAt) => ({ at: now.toISOString(), journal: { ok: true }, trains, queue: [5], beats: [], versions: { dispatcher: { minutes: [4, 24, 44] } }, signal: { train: 5, light: '🟢', reason: 'green', at: signalAt } });
  assert.match(followFrom({ ...followInputs(snap(at(5)), 'f'), now }).note, /ready: the dispatcher starts it at its next tick, 16:24$/, 'read at 16:04: fresh');
  const old = followFrom({ ...followInputs(snap(at(70)), 'f'), now }).note;
  assert.match(old, /ready: the last signal was read .*, and no tick has read it since$/);
  assert.ok(!old.includes('starts it'), old);
  const paused = followFrom({ ...followInputs(snap(at(5)), 'f'), now, paused: true }).note;
  assert.equal(paused, 'no train running · next: #5 First 0.7.30, ready: the dispatcher is paused: nothing starts it until it is resumed');
  const red = { ...snap(at(70)), signal: { train: 5, light: '🔴', reason: 'red', at: at(70) } };
  assert.ok(!followFrom({ ...followInputs(red, 'f'), now }).note.includes('reads it again'), 'an old red signal promises no reading either');
});

// protects: [1812-3ac7b9] "all quiet" over amber or info findings the strip never names
test('[1812-3ac7b9] health names amber and info counts, and says all quiet only with no finding at all', () => {
  const H = (findings, amber, info) => ({ ok: true, findings, elsewhere: { amber, info }, checked: [{ signal: 'a', ok: true }], read_at: null });
  const texts = (h) => healthLines(h).map((l) => l.text ?? l.md);
  assert.deepEqual(texts(H([], 0, 0)), ['✓ all quiet · checked a', "➖ not this deployment's: none"]);
  const amber = texts(H([], 2, 1));
  assert.ok(!amber.some((t) => t.includes('all quiet')), amber.join('\n'));
  assert.deepEqual(amber, ['no red · checked a', "🟠 2 amber, 1 info: the Factory Center's Inbox lists them", "➖ not this deployment's: none"]);
  assert.deepEqual(texts(H([], 0, 3))[1], "ℹ 3 info: the Factory Center's Inbox lists them");
  const red = texts(H([{ what: 'the tick is stuck', since: null, link: null }], 1, 0));
  assert.deepEqual(red, ['🔴 the tick is stuck · since unknown', "🟠 1 amber: the Factory Center's Inbox lists them", "➖ not this deployment's: none"]);
});

// protects: [1812-9f0cb6] the last deployment's Factory Center link or Start button drawn under another deployment's band
test('[1812-9f0cb6] a band back for another deployment clears the old link before its own is read', async () => {
  const hub = { ...hubView(), key: 'old', checkout: '/work/old', link: { state: 'ready', url: 'http://localhost:7000/old', why: null } };
  const view = { ...bandView(hub), cwd: '/work/new' };
  const band = { deployment: 'new', checkout: '/work/new', title: 'New', train: 1, version: null, where: '', badge: { text: 'READY', color: 'success' }, marks: [], tip: '', stale: false };
  let seen = null;
  const $ = {
    plugin: { root: '/p' },
    ui: { invalidate: () => undefined },
    process: {
      run: async (argv) => {
        if (argv.includes('--band')) return { exitCode: 0, stdout: JSON.stringify(band) };
        seen = { ...hub.link };
        return { exitCode: 0, stdout: JSON.stringify({ state: 'ready', url: 'http://localhost:7000/new', why: null }) };
      },
    },
  };
  await readBand($, view);
  assert.equal(seen.url, null, 'while the new link is read, the old one is gone');
  assert.equal(hub.link.url, 'http://localhost:7000/new');
});

// protects: [1812-4f76f2] a green READY badge on a ready train another train or a tail still holds
test('[1812-4f76f2] a held ready train reads blocked, never green READY', () => {
  assert.deepEqual(badgeOf({ n: 22, state: 'ready', go_all: true, held_by: 1, waits_for: null }, null, []), ['READY · BLOCKED', 'warning']);
  assert.deepEqual(badgeOf({ n: 22, state: 'ready', go_all: true, held_by: 0, waits_for: 21 }, null, []), ['READY · BLOCKED', 'warning']);
  assert.deepEqual(badgeOf({ n: 22, state: 'ready', go_all: true, held_by: 0, waits_for: null }, null, []), ['READY', 'success']);
  assert.deepEqual(badgeOf({ n: 23, kind: 'ambulance', state: 'ready', go_all: true, held_by: 1, waits_for: 21 }, null, []), ['READY', 'success'], 'an Ambulance passes both');
});

// protects: [1812-ff4e80] Next saying "waits for #X" forever for a dependency outside the train
test('[1812-ff4e80] Next waits only for a car of the train still open', () => {
  const d = { findings_read: true, merged_price: { cars: 0, usd: null, unpriced: [] }, cars: [car(2, 'working'), car(3, 'planned', { depends: [2, 900] })] };
  const said = JSON.stringify(carsBlock({ plugin: { root: '/p' } }, E, d, { cols: 72, issueUrl: null, hub: hubView() }));
  assert.ok(said.includes('"waits for #2"'), said);
  assert.ok(!said.includes('#900'), 'a dependency outside the train is not drawn');
});

// protects: [1812-7d79d0] two different measures of a car's size under the one lines header
test('[1812-7d79d0] the lines column shows the measured bare code lines only', () => {
  const merged = (n, o) => car(n, 'merged', { merged_at: `2026-11-27T1${n}:00:00Z`, findings: { P1: 0, P2: 0, backlog: [] }, ...o });
  const d = { findings_read: true, merged_price: { cars: 2, usd: 1, unpriced: [] }, cars: [merged(1, { measured: { lines: 42 }, code_add: 99 }), merged(2, { measured: { lines: null }, code_add: 77 })] };
  const said = JSON.stringify(carsBlock({ plugin: { root: '/p' } }, E, d, { cols: 100, issueUrl: null, hub: hubView() }));
  assert.ok(said.includes('"children":"42"'), said);
  assert.ok(!said.includes('"children":"99"') && !said.includes('"children":"77"'), 'railgun code_add is never shown under lines');
});

// protects: [1829-6125e1] the minute timer's older no-hub answer drawn over the started hub's ready link until the next minute
test('[1829-6125e1] of two overlapping hub reads, the one begun first and answering last is dropped', async () => {
  const hub = { ...hubView(), key: 'rd', checkout: '/work/rd' };
  const view = { ...bandView(hub), cwd: '/work/rd' };
  const band = { deployment: 'rd', checkout: '/work/rd', title: 'RD', train: 1, version: null, where: '', badge: { text: 'READY', color: 'success' }, marks: [], tip: '', stale: false };
  const answers = [];
  const $ = {
    plugin: { root: '/p' },
    ui: { invalidate: () => undefined },
    process: {
      run: async (argv) => {
        if (argv.includes('--band')) return { exitCode: 0, stdout: JSON.stringify(band) };
        if (argv.includes('--arrivals')) return { exitCode: 0, stdout: 'null' };
        return new Promise((resolve) => answers.push((link) => resolve({ exitCode: 0, stdout: JSON.stringify(link) })));
      },
    },
  };
  const timer = readBand($, view);
  await new Promise((r) => setImmediate(r));
  const started = readHub($, hub);
  assert.equal(answers.length, 2, 'both reads are out');
  answers[1]({ state: 'ready', url: 'http://localhost:7000/rd', why: null });
  await started;
  answers[0]({ state: 'no-hub', url: null, why: 'no hub answers' });
  await timer;
  assert.deepEqual(hub.link, { state: 'ready', url: 'http://localhost:7000/rd', why: null });
});
