// @ts-check
// The states `orca plugin check` draws the panel in; ci/test/orca-panel-2873.test.mjs reads the same ones.

const HUB = 'http://127.0.0.1:8787';
const AT = '2026-12-29T08:58:00.000Z';
const FAR = 'http://factory.example.test';

const SHOP = {
  id: 'shop', name: 'Shop', state: 'ready', why: null, url: '/d/shop/',
  train: { issue: 120, name: 'Checkout', version: '0.5.7', state: 'running', cars: { done: 2, of: 5 } }, train_why: null,
  waits: { count: 0, first: null }, waits_why: null,
  release: { runs: '0.8.14', newer: false }, release_why: null,
  line: '🚅 #120 v0.5.7 ▰▱▱▱▱▱ 2/5', line_why: null, snapshot_at: AT, snapshot_why: null, stale: false,
};
const CALM = { ...SHOP, id: 'bakery', name: 'Bakery', url: '/d/bakery/', train: null, line: '🚅 idle' };
const BROKEN = 'its snapshot is broken or half written';
const DARK = { ...CALM, id: 'dark', name: 'Dark', url: '/d/dark/', train_why: BROKEN, waits: null, waits_why: BROKEN, release: null, release_why: BROKEN, line: null, line_why: BROKEN, snapshot_at: null, snapshot_why: BROKEN, stale: null };

/** @param {object[]} deployments @param {string | null} [ready] */
const answered = (deployments, ready = null) => ({ answer: { schema: 1, version: '0.8.14', read_at: AT, ready, ready_why: null, deployments }, why: null });
/** A made-up hub in the settings, so the worker beside the panel reads no real one. @param {object} told */
const scene = (told) => ({
  settings: { hub: 'http://127.0.0.1:1' },
  requests: { state: { address: `${HUB}/`, hub: { origin: HUB, safe: true }, kept: false, base: `${HUB}/`, answer: null, why: null, ...told } },
});

export default {
  reading: scene({}),
  running: scene(answered([SHOP])),
  waits: scene(answered([{ ...SHOP, waits: { count: 2, first: '#118 waits for your go' } }])),
  release: scene(answered([{ ...CALM, release: { runs: '0.8.14', newer: true } }], '0.8.15')),
  unread: scene(answered([DARK])),
  older: scene(answered([{ ...SHOP, state: 'older', why: 'its copy is older than the hub, so its page opens on its own server only', url: null }])),
  several: scene(answered([{ ...SHOP, waits: { count: 1, first: '#118 waits for your go' }, release: { runs: '0.8.14', newer: true } }, CALM, DARK, { ...CALM, id: 'old', name: 'Old', stale: true }], '0.8.15')),
  none: scene(answered([])),
  down: scene({ why: `no hub answers at ${HUB}` }),
  kept: scene({ ...answered([SHOP]), kept: true }),
  plain: scene({ address: `${FAR}/`, hub: { origin: FAR, safe: false }, base: null, why: `the hub at ${FAR} asks for a sign-in: no token is kept for it` }),
};
