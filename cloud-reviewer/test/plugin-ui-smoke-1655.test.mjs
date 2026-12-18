import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { PANE, TICK_MS } from '../../hooks/train-pane.mjs';
import { addressFile, removeAddress, writeAddress } from '../../train/ops/hub-address.mjs';
import { HUB_PORT, host, nodesOf, RUNNING, textOf } from './plugin-ui-smoke-host.mjs';
import { MARK } from '../../train/watch/trains-line.mjs';
import { PUBLIC_SOURCE } from '../../lib/system-root.mjs';

const m = (/** @type {string} */ line) => line.replace('⏥', MARK);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const car = (n, state) => ({ car: n, state });
const LANES = [{ lane: '1', car: 1 }, { lane: '2', car: null }];
const train = (o = {}) => ({ train: 16, kind: 'standard', version: '0.1.3', short_name: 'Analysers On', state: 'running', go: 'xxx', cars: [car(1, 'working'), car(2, 'planned'), car(3, 'planned')], lanes: LANES, gate: { verdict: 'GO' }, manual: { open: [] }, ...o });
const merged = (n) => [1, 2, 3].map((c) => car(c, c <= n ? 'merged' : c === n + 1 ? 'working' : 'planned'));
const NEXT = { train: 22, kind: 'standard', state: 'ready', go: 'xxx', cars: [car(4, 'planned')] };
const puts = (s) => s.seen.gh.filter((a) => a.startsWith('gh api -X PUT'));
const button = (tree, label) => nodesOf(tree).find((n) => n.type === 'Button' && String(n.props.label).includes(label));

function walk(t, o) {
  const s = host(o);
  if (!o?.world) {
    const was = globalThis.fetch;
    globalThis.fetch = s.world.fetch;
    t.after(() => {
      globalThis.fetch = was;
      s.world.done();
    });
  }
  const minute = async () => {
    s.tick(MINUTE);
    await s.world.settle();
  };
  return { s, minute, line: () => s.seen.status.at(-1), band: async () => textOf(await s.band()) };
}

// protects: [1655-walk] #1644 #1645 #1646 #1652 #1651 #1657 #1641 a formed train → start card → merges → gate FAIL → release → arrived with a blocking tail → idle past a day, the line, the band and the toasts at each step
test('[1655-walk] the plugin UI from a formed train to idle, on a fake mod host', async (t) => {
  const { s, minute, line, band } = walk(t);
  s.world.snap({ trains: [train({ state: 'draft', go: '---', cars: [] })] });
  await s.start();
  await s.world.settle();
  assert.deepEqual(s.seen.commands, [PANE]);
  assert.equal(line(), m('🚅 #16 ⏥▱▱▱▱▱ 👉 your go'));
  assert.match(await band(), /WAITS FOR YOU[\s\S]*waits for your go[\s\S]*👉/);

  s.world.snap({ trains: [train()] });
  await minute();
  assert.deepEqual(s.seen.placed, ['start-16'], 'the start card, once');
  await s.card(16);
  await s.world.settle();
  const card = textOf(await s.card(16));
  for (const want of ['🚅 #16 Analysers On v0.1.3 started · 3 cars · 2 lanes', 'lane 1: car #1', 'lane 2: free', 'Train #16 ↗', 'tmux -L rt attach -t train-16']) assert.ok(card.includes(want), want);
  assert.equal(line(), '🚅 #16 v0.1.3 ▱▱▱▱▱▱ 0/3');

  for (const n of [1, 2]) {
    s.world.snap({ trains: [train({ cars: merged(n) })] });
    await minute();
    assert.equal(line(), `🚅 #16 v0.1.3 ${'▰'.repeat(n)}${'▱'.repeat(6 - n)} ${n}/3`);
    assert.match(await band(), new RegExp(`RUNNING[\\s\\S]*· ${n}/3`));
  }

  s.world.snap({ trains: [train({ cars: merged(2), gate: { verdict: 'STOP', car: 3, at: '2026-11-27T10:00:00Z' } })] });
  await minute();
  assert.equal(line(), m('🚅 #16 ▰▰⏥▱▱▱ ❌ FAIL #3'));
  assert.match(await band(), /GATE FAIL[\s\S]*👉/);

  const tail = { open: [{ what: 'run the migration' }, { what: 'deploy the function' }, { what: 'send the note' }] };
  s.world.snap({ trains: [train({ state: 'arrived', cars: merged(3), manual: tail, ride: { release: { main: '0.1.3.0' } } }), NEXT], dispatch: [{ train: 22, holds: [{ train: 16 }] }] });
  await minute();
  assert.equal(line(), m('🚅 #16 ▰▰▰▰▰⏥ 🔨 3 · ⛔ #22'));
  const arrived = await s.band('desktop');
  assert.match(textOf(arrived), /ARRIVED[\s\S]*3 manual/);
  assert.deepEqual(nodesOf(arrived).filter((n) => n.type === 'Svg' && n.props.width === 22).map((n) => n.props.alt), ['Manual steps: 3 manual: run the migration; deploy the function; send the note', 'Holds a train: blocks #22'], 'the line\'s long words, `🔨 3 manual · ⛔ blocks #22`, in the marks');

  assert.deepEqual(s.seen.toasts.map((x) => x.replace(' · notifications: the train panel', '')), [
    `Rational Trains 99.0.0 is available · you run ${RUNNING}: trains keep running, update between trains`,
    '🚅 #16 Analysers On: the gate failed at car #3',
    '🚅 #16 Analysers On arrived: 3 manual steps are yours',
  ], '`important` lets only `action` through: no merge, no release to main');

  s.world.snap({ trains: [train({ state: 'arrived', cars: merged(3), arrived_at: new Date(Date.now() - 25 * HOUR).toISOString() })] });
  await minute();
  assert.equal(line(), undefined, 'idle past a day under auto: no line');
  const cheer = await s.band();
  assert.match(textOf(cheer), /🎉 Congratulations: 🚅 #16 Analysers On v0\.1\.3 arrived/, '#2310: no train band, the arrival congratulated until seen');
  nodesOf(cheer).find((n) => n.type === 'Button' && n.props.label === 'Seen').props.onPress();
  await new Promise((r) => setImmediate(r));
  assert.equal(await s.band(), null, 'and no band once seen');
  assert.deepEqual(s.seen.runs.filter((r) => !/^train\/(watch|ops)\//.test(r)), []);
});

// protects: [1655-hub] #1643 #1646 the Factory Center link follows the hub's address file: Start with no file, the link while it is there, Start again once it is removed
test('[1655-hub] the band\'s Factory Center link follows the hub\'s address file', async (t) => {
  const { s, minute } = walk(t);
  s.world.snap({ trains: [train()] });
  await s.start();
  await s.world.settle();
  button(await s.band(), 'Start Factory Center').props.onPress();
  await s.world.settle();
  assert.deepEqual(s.seen.hubStarts, [s.world.product], 'the hub started for the checkout, never run here');
  const file = addressFile(s.world.home);
  writeAddress(file, { port: HUB_PORT, pid: process.pid });
  await minute();
  const link = nodesOf(await s.band()).find((n) => n.type === 'Link');
  assert.deepEqual([link?.props.label, link?.props.href], ['Factory Center ↗', `http://localhost:${HUB_PORT}/p/first/`]);
  removeAddress(file, process.pid);
  await minute();
  assert.ok(button(await s.band(), 'Start Factory Center'), 'a gone hub is never a dead link');
});

// protects: [1655-pane] #1647 #1648 #1650 #1653 #2422 the one view, the cars' flow, a read at once after a 10-minute unplaced gap, the pane reopened in the next process, the release in the pane
test('[1655-pane] the one pane: the train alone, the cars flow, the gap, the reopening, the release', async (t) => {
  const { s } = walk(t);
  s.world.snap({ trains: [train()] });
  await s.start();
  await s.world.settle();
  assert.deepEqual(await s.command(PANE), { text: 'The Train pane is open.' });
  await s.world.settle();
  assert.deepEqual(s.seen.opened, [PANE]);
  await s.pane();
  await s.world.settle();
  const before = textOf(await s.pane());
  assert.match(before, /Cars 1\/3 merged/);
  assert.ok(before.includes(`⬆ Rational Trains 99.0.0 is available · you run ${RUNNING}`));
  const parts = ['Watch the conductor in a terminal', 'or run: tw', 'Train #9103 ↗', 'API price unknown: #9126 unpriced', 'Then #9104: waits for its go boxes, then for #9103', "➖ not this deployment's: none", 'The smoke walks the plugin UI'];
  assert.deepEqual(parts.filter((p) => !before.includes(p)), [], '#1647 the terminal and links, #1657 the merged price, #1641 the queue and health, #1653 the release');
  const bell = await s.pane();
  assert.deepEqual(nodesOf(bell).filter((n) => /^bell-/.test(n.props?.key) && n.props.variant === 'primary').map((n) => n.props.label), ['important'], '#1651 the default level, the switch in the pane');
  s.mcp.calls.status.data.status.trains.find((x) => x.train === 9103).cars.find((c) => c.car === 9127).state = 'merged';

  const statusReads = () => s.seen.mcp.filter((n) => n === 'status').length;
  const reads = statusReads();
  s.panes[0].isPlaced = false;
  for (let i = 0; i < 20; i++) {
    s.tick(TICK_MS);
    await s.world.settle();
  }
  assert.equal(statusReads(), reads, 'nothing read for ten minutes unplaced');
  s.panes[0].isPlaced = true;
  await s.pane();
  await s.world.settle();
  assert.equal(statusReads(), reads + 1, 'read in the first draw back');
  assert.match(textOf(await s.pane()), /Cars 2\/3 merged/, 'the merge in the pane\'s flow');
  assert.equal(s.releases.tags, 1, 'the release read once a day, whatever the draws');

  const next = walk(t, { store: s.store, world: s.world }).s;
  await next.start();
  await next.world.settle();
  assert.deepEqual(next.seen.opened, [PANE], 'the next process reopens the pane');
  assert.equal(nodesOf(await next.pane()).filter((n) => /^tab-/.test(String(n.props?.key ?? ''))).length, 0, 'no tab row');
});

// protects: [1655-star] #1654 zero star PUTs through registration, drawing, ticks and cache reads; exactly one on the captured press
test('[1655-star] the star: no PUT until the press, then exactly one', async (t) => {
  const { s, minute } = walk(t);
  s.world.snap({ trains: [train()] });
  await s.start();
  await s.command(PANE);
  await s.world.settle();
  for (let i = 0; i < 3; i++) {
    await s.pane();
    await minute();
    s.tick(TICK_MS);
    await s.world.settle();
  }
  const press = button(await s.pane(), 'Star Rational Trains on GitHub');
  assert.ok(press, 'the star asks');
  assert.ok(s.seen.runs.filter((r) => r.endsWith('star-source.mjs')).length >= 3, 'its cache read at each minute');
  assert.deepEqual([puts(s), s.world.gh.asked().filter((a) => a.includes('PUT'))], [[], []], 'no PUT before the press');
  press.props.onPress();
  await s.world.settle();
  assert.deepEqual(puts(s), [`gh api -X PUT user/starred/${PUBLIC_SOURCE}`]);
  await s.pane();
  await minute();
  assert.equal(puts(s).length, 1, 'exactly one');
});
