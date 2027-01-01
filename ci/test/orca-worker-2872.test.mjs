import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { OWN_PRODUCT_CONF } from '../../move/rehearse.mjs';
import { hubOf, itemOf, readHub, tokenKey } from '../../orca/src/hub.mjs';
import activate from '../../orca/src/worker.mjs';
import { viewerOf } from '../../train/ops/viewer.mjs';
import { isManifest, loadReleaseFiles, manifestVersions, orcaVersion, withOrca, writtenFiles } from '../../train/release-files.mjs';
import { trainRelease } from '../../train/train-release.mjs';
import { lintRuns } from '../static/eslint.mjs';
import { foldersOf } from '../static/depcruise.mjs';

const PLUGIN = path.join(systemRoot(), 'orca');
const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'orca-plugin.json'), 'utf8'));
const page = fs.readFileSync(path.join(systemRoot(), 'docs/designs/operations-center.md'), 'utf8');
const EXAMPLE = JSON.parse(/### One small answer for a viewer[^]*?```json\n([^]*?)```/.exec(page)?.[1] ?? 'null');
const [SHOP] = EXAMPLE.deployments;
const MINUTE = 60_000;
const TOKEN = 'made-up-word';

const MADE = /** @type {(() => void)[]} */ ([]);
after(() => MADE.forEach((undo) => undo()));

/** @typedef {(req: http.IncomingMessage, res: http.ServerResponse) => void} Handler */

/** A hub on this machine; `on.answer` is what the next request gets. @param {Handler} answer */
async function fixtureHub(answer) {
  const on = { answer, seen: /** @type {http.IncomingMessage[]} */ ([]), at: '' };
  const server = http.createServer((req, res) => {
    on.seen.push(req);
    on.answer(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(null)));
  on.at = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  MADE.push(() => {
    server.close();
    server.closeAllConnections();
  });
  return on;
}
const json = (/** @type {unknown} */ body) => /** @type {Handler} */ ((_req, res) => res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(body)));
const status = (/** @type {number} */ code, /** @type {http.OutgoingHttpHeaders} */ headers = {}, body = '') => /** @type {Handler} */ ((_req, res) => res.writeHead(code, headers).end(body));

/** The worker on a stand-in for Orca and a clock the test moves. @param {{ hub: string, secrets?: Record<string, string>, fetch?: typeof globalThis.fetch }} o */
function started({ hub, secrets = {}, fetch }) {
  const settings = /** @type {Record<string, unknown>} */ ({ hub });
  const handlers = /** @type {Map<string, (input?: any) => Promise<any>>} */ (new Map());
  const [items, logs, asked, waits] = [/** @type {any[]} */ ([]), /** @type {string[]} */ ([]), /** @type {string[]} */ ([]), /** @type {number[]} */ ([])];
  let changed = (/** @type {{ key: string }} */ _change) => {};
  let timers = /** @type {{ run: () => void, at: number }[]} */ ([]);
  let now = 0;
  let settled = /** @type {(() => void) | null} */ (null);
  const orca = {
    host: {
      call: async (/** @type {string} */ method, /** @type {any} */ params) => {
        assert.equal(method, 'statusBar.update');
        assert.equal(params.id, manifest.contributes.statusBarItems[0].id);
        assert.ok(params.text.length <= 64 && params.tooltip.length <= 256, `Orca refuses it: ${JSON.stringify(params)}`);
        items.push(params);
      },
    },
    settings: { get: async (/** @type {string} */ key) => settings[key], onDidChange: (/** @type {typeof changed} */ listener) => (changed = listener) },
    secrets: { get: async (/** @type {string} */ key) => (asked.push(key), secrets[key] ?? null) },
    panels: { handle: (/** @type {string} */ name, /** @type {any} */ run) => handlers.set(name, run), post: () => {} },
    log: (/** @type {string} */ line) => logs.push(line),
  };
  const clock = {
    setTimeout: (/** @type {() => void} */ run, /** @type {number} */ ms) => {
      const timer = { run, at: now + ms };
      timers.push(timer);
      if (ms >= MINUTE) {
        waits.push(ms);
        settled?.();
      }
      return timer;
    },
    clearTimeout: (/** @type {any} */ timer) => (timers = timers.filter((t) => t !== timer)),
  };
  /** Ends when the read that `begin` starts has set the wait for the next. @param {() => void} begin */
  const readBy = (begin) => new Promise((resolve) => {
    settled = () => resolve(null);
    begin();
  });
  const pass = (/** @type {number} */ ms) => {
    now += ms;
    const due = timers.filter((t) => t.at <= now);
    timers = timers.filter((t) => t.at > now);
    due.forEach((t) => t.run());
  };
  return {
    settings, items, logs, asked, waits, pass, readBy,
    secrets: orca.secrets,
    state: () => handlers.get('state')?.(),
    start: () => readBy(() => activate(orca, { clock, fetch })),
    next: () => readBy(() => pass(/** @type {number} */ (waits.at(-1)))),
    set: (/** @type {string} */ key, /** @type {unknown} */ value) => {
      settings[key] = value;
      changed({ key });
    },
    item: () => items.at(-1),
  };
}

const row = (/** @type {any} */ more) => ({ ...SHOP, ...more });
const calm = { train: null, waits: { count: 0, first: null }, release: { runs: '0.8.14', newer: false }, line: '🚅 idle' };
const answer = (/** @type {any[]} */ deployments, /** @type {any} */ more = {}) => ({ ...EXAMPLE, deployments, ...more });

// protects: a wait hidden behind a running train, or a release called ready when the hub names none (integration)
test('[2872-85ac73] the item says a wait, else the running train, else the release ready, else the mark alone', async () => {
  const hub = await fixtureHub(json(EXAMPLE));
  const w = started({ hub: hub.at });
  await w.start();
  assert.deepEqual([w.item().text, w.item().tone, hub.seen[0].url], ['🫵 1', 'warning', '/viewer.json']);
  assert.equal(w.item().tooltip, `Shop: 🫵 1 #118 waits for your go, ${SHOP.line}, 0.8.15 ready`);
  for (const [told, text] of /** @type {[any, string][]} */ ([
    [answer([row({ waits: calm.waits })]), SHOP.line],
    [answer([row({ ...calm, release: SHOP.release })]), '0.8.15 ready'],
    [answer([row({ ...calm, release: SHOP.release })], { ready: null }), '🚅'],
    [answer([row(calm)]), '🚅'],
    [answer([]), '🚅'],
  ])) {
    hub.answer = json(told);
    await w.next();
    assert.deepEqual([w.item().text, w.item().tone], [text, 'neutral']);
  }
});

// protects: the panel told of a hub, a token or an answer that is not there, or of the read before the one that just ended (integration)
test('#2895 the state a panel asks for: before the first read, unread, with no address, and as it is once Orca has answered', async () => {
  const hub = await fixtureHub(status(500));
  const w = started({ hub: hub.at, secrets: { [`token ${hub.at}`]: TOKEN } });
  const read = w.start();
  const here = { address: `${hub.at}/`, hub: { origin: hub.at, safe: true }, kept: true };
  assert.deepEqual(await w.state(), { ...here, base: null, answer: null, why: null });
  await read;
  assert.deepEqual(await w.state(), { ...here, base: `${hub.at}/`, answer: null, why: w.logs[0] });
  hub.answer = json(EXAMPLE);
  const { get } = w.secrets;
  w.secrets.get = async (key) => {
    w.secrets.get = get;
    await w.next();
    return get(key);
  };
  assert.deepEqual(await w.state(), { ...here, base: `${hub.at}/`, answer: EXAMPLE, why: null }, 'the read that ended while Orca answered is the one told');
  for (const [given, address] of [['factory.example.test', 'factory.example.test'], [undefined, '']]) {
    await w.readBy(() => w.set('hub', given));
    const told = await w.state();
    assert.deepEqual([told.address, told.hub, told.kept, told.base, told.answer], [address, null, false, null, null]);
    assert.match(told.why, /address in the settings is not one/);
  }
});

// protects: a deployment that waits turning away with the rest, or one missing from the tooltip (integration)
test('[2872-85ac73] with several deployments the lines turn, one that waits stays, and the tooltip has them all', async () => {
  const rows = [row({ waits: calm.waits }), row({ ...calm, name: 'Bakery', release: SHOP.release }), row({ ...calm, name: 'Calm' }), row({ ...calm, name: 'Dark', waits: null, waits_why: 'its snapshot is broken or half written' })];
  const hub = await fixtureHub(json(answer(rows)));
  const w = started({ hub: hub.at });
  await w.start();
  for (let i = 0; i < 2; i += 1) w.pass(5_000);
  assert.deepEqual(w.items.map((i) => i.text), [`${SHOP.line} · Shop`, '0.8.15 ready · Bakery', `${SHOP.line} · Shop`]);
  assert.equal(w.item().tooltip, `Shop: ${SHOP.line}, 0.8.15 ready · Bakery: 0.8.15 ready · Calm: nothing runs · Dark: its snapshot is broken or half written`);
  hub.answer = json(answer([...rows, row({ name: 'Wharf' })]));
  await w.next();
  const before = w.items.length;
  for (let i = 0; i < 4; i += 1) w.pass(5_000);
  assert.deepEqual([w.item().text, w.items.length], ['🫵 1 · Wharf', before], 'nothing else turns, and the same item is not sent again');
  const many = itemOf({ answer: answer(Array.from({ length: 12 }, (_, i) => row({ name: `Deployment ${i}`, line: `${SHOP.line} ${'🚅'.repeat(40)}` }))), why: null }, 3);
  assert.ok(many.tooltip.length <= 256 && many.text.length <= 64);
  assert.equal(many.tooltip.split(' · ').length, 12);
  assert.ok(many.tooltip.isWellFormed() && many.text.isWellFormed(), 'no character is cut in half');
});

const shownIn = (/** @type {any} */ told, turn = 0) => (({ text, tone, tooltip }) => [text, tone, tooltip])(itemOf({ answer: told, why: null }, turn));

// protects: a wait, a train or a release of an old reading holding the bar over a running train, at any turn (unit)
test("[2899-259d30] a stale or an obsolete deployment gives the bar nothing, and the tooltip keeps its wait as old", () => {
  const live = row({ name: 'Bakery', waits: calm.waits, release: calm.release });
  for (const old of [{ stale: true }, { state: 'obsolete' }]) {
    for (const holds of [{}, { waits: calm.waits, release: calm.release }, { waits: calm.waits, train: null }]) {
      const told = answer([row({ ...holds, ...old }), live]);
      for (let turn = 0; turn < 4; turn += 1) assert.deepEqual(shownIn(told, turn).slice(0, 2), [`${SHOP.line} · Bakery`, 'neutral'], JSON.stringify([old, holds, turn]));
    }
    assert.equal(shownIn(answer([row(old), live]))[2], `Shop: an old reading, 🫵 1 #118 waits for your go, ${SHOP.line}, 0.8.15 ready · Bakery: ${SHOP.line}`);
  }
});

// protects: a bar with nothing live that looks as calm as one where nothing waits (unit)
test('[2899-52dd25] an unread or a stopped deployment is a muted mark with its reason, and a calm one the mark alone', () => {
  const BROKEN = 'its snapshot is broken or half written';
  const dark = row({ ...calm, train_why: BROKEN, waits: null, waits_why: BROKEN, release: null, release_why: BROKEN, line: null, snapshot_why: BROKEN, stale: null });
  assert.deepEqual(shownIn(answer([dark])), ['🚅 –', 'neutral', `Shop: ${BROKEN}`]);
  const older = 'its copy is older than the hub';
  assert.deepEqual(shownIn(answer([{ ...dark, state: 'older', why: older }]))[2], `Shop: ${older}, ${BROKEN}`);
  for (const holds of [{}, { waits: calm.waits, release: calm.release }, { waits: calm.waits, train: null }, calm]) {
    const [text, tone, tooltip] = shownIn(answer([row({ ...holds, stale: true })]));
    assert.deepEqual([text, tone], ['🚅 –', 'neutral'], JSON.stringify(holds));
    assert.match(tooltip, /^Shop: an old reading/);
  }
  const part = { ...calm, release: null, release_why: 'its snapshot does not say which release it runs' };
  assert.deepEqual(shownIn(answer([row(part)])), ['🚅 –', 'neutral', `Shop: ${part.release_why}`]);
  assert.equal(shownIn(answer([row(calm), dark]))[0], '🚅 –', 'a calm neighbour does not hide it');
  assert.equal(shownIn(answer([row({ name: 'Bakery', waits: calm.waits, release: calm.release }), dark]))[0], `${SHOP.line} · Bakery`);
  assert.deepEqual(shownIn(answer([row(calm)])), ['🚅', 'neutral', 'Shop: nothing runs']);
  assert.equal(shownIn(answer([row(calm), row({ ...calm, state: 'obsolete', stale: true })]))[0], '🚅', 'a deployment moved away is no trouble');
  assert.equal(shownIn(answer([row({ ...calm, state: 'obsolete' })]))[0], '🚅 –', 'and alone it is no live reading');
});

// protects: an obsolete deployment's old waits lost from the tooltip, said twice, or shown as live (integration)
test("[2899-259d30] the hub's own answer for an obsolete deployment reads as its reason once, its old waits in it", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2899-'));
  MADE.push(() => fs.rmSync(folder, { recursive: true, force: true }));
  const waiting = [{ kind: 'go', train: 118, car: null, what: 'a private word' }, { kind: 'merge', train: 119, car: null, what: 'x' }];
  const trains = [{ train: 120, state: 'running', version: '0.5.7', short_name: 'Checkout', cars: [] }];
  fs.writeFileSync(path.join(folder, 'snapshot.json'), JSON.stringify({ schema: 3, at: '2026-12-29T00:00:00Z', status: { deployment: { system_name: 'Shop', versions: { rt: '0.8.1' } }, trains, waiting, sources: {} } }));
  const told = viewerOf({ home: folder, version: '0.8.14', rows: [{ id: 'shop', deployment: 'shop', state: 'obsolete', why: null, folder }], now: new Date('2026-12-29T00:01:00Z') });
  const said = 'it is marked obsolete, so nothing is started for it; its old reading had 2 waits: #118 waits for your go';
  assert.deepEqual(shownIn(told), ['🚅 –', 'neutral', `Shop: ${said}`]);
  const beside = { ...told, deployments: [...told.deployments, row({ name: 'Bakery', waits: calm.waits })] };
  for (let turn = 0; turn < 2; turn += 1) assert.deepEqual(shownIn(beside, turn).slice(0, 2), [`${SHOP.line} · Bakery`, 'neutral']);
});

// protects: a failure that reads as nothing, as another failure, or that ends the worker (integration)
test('[2872-18ce3e] each way of not reading has its own sentence on a muted mark, and the next good answer is shown', async () => {
  const hub = await fixtureHub(json(EXAMPLE));
  const w = started({ hub: hub.at, secrets: { [`token ${hub.at}`]: TOKEN } });
  await w.start();
  const ways = /** @type {[Handler, RegExp][]} */ ([
    [(req) => req.socket.destroy(), /no hub answers at http:\/\/127\.0\.0\.1:\d+$/],
    [status(401), /refused the token$/],
    [status(302, { location: 'https://sign-in.example.test/' }), /asks for a sign-in: it did not take the token$/],
    [status(404, { 'content-type': 'text/plain' }, 'no such page'), /answered 404, not its trains: it may be older than 0\.8\.14$/],
    [json({ ...EXAMPLE, padding: 'x'.repeat(256 * 1024) }), /is over 256 KB, so it was not read$/],
    [json({ schema: 2, deployments: [] }), /answers in schema 2, and this plugin reads schema 1: update the older of the two$/],
    [status(200, { 'content-type': 'application/json' }, '{"schema":'), /is not a hub$/],
    [json({ schema: 1 }), /has no deployments$/],
  ]);
  for (const [handler, sentence] of ways) {
    hub.answer = handler;
    await w.next();
    assert.deepEqual([w.item().text, w.item().tone], ['🚅 –', 'neutral']);
    assert.match(w.item().tooltip, sentence);
    assert.equal(w.logs.at(-1), w.item().tooltip.replace('Rational Trains: ', ''));
    hub.answer = json(EXAMPLE);
    await w.next();
    assert.equal(w.item().text, '🫵 1', `after ${sentence}`);
  }
  hub.answer = status(200, { 'content-type': 'text/html; charset=utf-8' }, '<form>');
  await w.next();
  assert.match(w.item().tooltip, /asks for a sign-in/);
  w.set('hub', 'factory.example.test');
  assert.equal(new Set(w.logs).size, ways.length, 'the page of HTML says what the redirect says, and the others are all apart');
});

// protects: a hub that never ends its answer holding the reading for good, or a sentence for the wrong address (integration)
test('[2872-18ce3e] a hub that is silent, one with no token kept, and an address that is not one', async () => {
  const hub = await fixtureHub(() => {});
  const read = (/** @type {unknown} */ at, limits = { ms: 50, bytes: 1024 }) => readHub({ hub: hubOf(at), token: null, fetch, limits });
  assert.equal((await read(hub.at)).why, `the hub at ${hub.at} did not answer within 0.05 s`);
  for (const code of [302, 401, 403]) {
    hub.answer = status(code);
    assert.equal((await read(hub.at, { ms: MINUTE, bytes: 1024 })).why, `the hub at ${hub.at} asks for a sign-in: no token is kept for it`);
  }
  for (const at of ['', undefined, 'factory.example.test', 'localhost:8787', 'file:///etc/hosts']) assert.match(String((await read(at)).why), /address in the settings is not one/);
  assert.deepEqual(hubOf(' https://a-name:a-word@factory.example.test/hub?x=1#y '), { origin: 'https://factory.example.test', base: 'https://factory.example.test/hub/', safe: true });
});

// protects: a project page's address, the one a browser shows, taken for the hub's, which starts that project's server (integration)
test("[2899-c9e104] an address copied from a project's page reads the hub's own answer, below its own path too", async () => {
  const hub = await fixtureHub(json(EXAMPLE));
  for (const [given, base] of [['/d/shop/', '/'], ['/d/shop', '/'], ['/d/shop/#upgrade', '/'], ['/factory/d/shop-2/', '/factory/'], ['/factory/d/shop/#train/120', '/factory/'], ['/factory/', '/factory/'], ['/d/', '/d/'], ['/d/shop/other/', '/d/shop/other/']]) {
    const at = hubOf(`${hub.at}${given}`);
    assert.equal(at?.base, `${hub.at}${base}`, given);
    hub.seen.length = 0;
    assert.equal((await readHub({ hub: at, token: null, fetch })).why, null);
    assert.deepEqual(hub.seen.map((r) => r.url), [`${base}viewer.json`], given);
  }
});

// protects: the token read by a page the hub redirects to, by another machine in the clear, or by whoever reads the logs (integration)
test('[2872-6bf8e8] the token comes from the secrets, goes to its hub alone, and is in no log, item, setting or error', async () => {
  const other = await fixtureHub(json(EXAMPLE));
  const hub = await fixtureHub(json(EXAMPLE));
  const w = started({ hub: hub.at, secrets: { [`token ${hub.at}`]: TOKEN } });
  await w.start();
  assert.deepEqual([hub.seen[0].headers.authorization, w.asked], [`Bearer ${TOKEN}`, [`token ${hub.at}`]]);
  hub.answer = status(307, { location: `${other.at}/viewer.json` });
  await w.next();
  assert.equal(other.seen.length, 0, 'a redirect is not followed');
  await w.readBy(() => w.set('hub', other.at));
  assert.deepEqual([other.seen.length, other.seen[0].headers.authorization, w.item().text], [1, undefined, '🫵 1'], "another hub is not given this one's token");

  const far = 'http://factory.example.test';
  const never = /** @type {typeof fetch} */ (() => assert.fail('nothing may be sent'));
  const open = started({ hub: far, secrets: { [`token ${far}`]: TOKEN }, fetch: never });
  await open.start();
  assert.match(open.item().tooltip, /the token is not sent over plain http to another machine: give http:\/\/factory\.example\.test an https address$/);
  for (const at of [far, 'http://127.0.0.1.example.test', 'http://localhost.example.test', 'http://10.0.0.7:8787', 'http://0.0.0.0:8787']) assert.equal(hubOf(at)?.safe, false, at);
  for (const at of ['https://factory.example.test', 'http://localhost:8787', 'http://127.0.0.1:8787', 'http://[::1]:8787']) assert.equal(hubOf(at)?.safe, true, at);

  const sent = /** @type {any[]} */ ([]);
  const throwing = /** @type {typeof fetch} */ (/** @type {unknown} */ (async (/** @type {string} */ url, /** @type {any} */ init) => {
    sent.push([url, init.headers.authorization, init.redirect]);
    throw new TypeError(`${init.headers.authorization} is an invalid header value`);
  }));
  const tls = started({ hub: 'https://factory.example.test/', secrets: { 'token https://factory.example.test': TOKEN }, fetch: throwing });
  await tls.start();
  assert.deepEqual(sent, [['https://factory.example.test/viewer.json', `Bearer ${TOKEN}`, 'manual']]);
  const broken = started({ hub: hub.at, secrets: { [`token ${hub.at}`]: `${TOKEN}\nx: y` }, fetch: never });
  await broken.start();
  assert.match(broken.item().tooltip, /is not one: give it again$/);
  assert.equal(tokenKey(/** @type {any} */ (hubOf(`${hub.at}/a/path`))), `token ${hub.at}`);
  for (const x of [w, open, tls, broken]) assert.ok(!JSON.stringify([x.items, x.logs, x.settings]).includes(TOKEN));
});

// protects: two reads at once, or a hub that is down asked every minute (integration)
test('[2872-2d5dab] one read at a time, and each failure waits longer, up to ten minutes', async () => {
  const held = /** @type {http.ServerResponse[]} */ ([]);
  let arrived = () => {};
  const hold = /** @type {Handler} */ ((_req, res) => {
    held.push(res);
    arrived();
  });
  const hub = await fixtureHub(hold);
  const w = started({ hub: hub.at });
  const first = new Promise((resolve) => (arrived = () => resolve(null)));
  const read = w.start();
  await first;
  w.pass(10 * MINUTE);
  w.set('hub', `${hub.at}/moved`);
  w.set('hub', `${hub.at}/again`);
  w.set('another', 1);
  hub.answer = json(answer([row(calm)]));
  json(EXAMPLE)(/** @type {any} */ (null), held[0]);
  await read;
  assert.deepEqual(hub.seen.map((r) => r.url), ['/viewer.json', '/again/viewer.json'], 'the change waited for the read that ran, and made one more');
  assert.deepEqual([w.items.map((i) => i.text), w.waits], [['🚅'], [MINUTE]], "the first address's answer is not shown");

  hub.answer = status(500);
  for (let i = 0; i < 5; i += 1) await w.next();
  assert.deepEqual(w.waits.slice(1).map((ms) => ms / MINUTE), [2, 4, 8, 10, 10]);
  assert.equal(w.logs.length, 1, 'the same failure is logged once');
  hub.answer = json(EXAMPLE);
  await w.next();
  assert.equal(w.waits.at(-1), MINUTE);
});

// protects: a call Orca refuses ending the worker, or an item it did not take never sent again (integration)
test('[2872-18ce3e] a call that Orca refuses is one more failure, and the item is sent again', async () => {
  const hub = await fixtureHub(json(EXAMPLE));
  const w = started({ hub: hub.at });
  const refused = started({ hub: hub.at });
  Object.defineProperty(refused.settings, 'hub', { get: () => { throw new Error(TOKEN); } });
  await refused.start();
  assert.equal(refused.item().tooltip, "Rational Trains: Orca did not open the plugin's settings or its token");
  const push = w.items.push.bind(w.items);
  w.items.push = () => {
    w.items.push = push;
    throw new Error('unavailable');
  };
  await w.start();
  assert.equal(w.items.length, 0);
  await new Promise((resolve) => setImmediate(resolve));
  w.pass(5_000);
  assert.equal(w.item().text, '🫵 1');
});

// protects: the plugin asking a person for more than it uses (unit)
test('[2872-4522c6] the manifest asks for its own settings and secrets and nothing else', () => {
  assert.deepEqual(manifest.capabilities, [{ kind: 'settings:own' }, { kind: 'secrets:own' }]);
  assert.deepEqual(Object.keys(manifest.contributes).sort(), ['panels', 'settings', 'statusBarItems']);
  assert.deepEqual([manifest.id, manifest.execution, manifest.engines], ['rational-trains', 'trusted-worker', { orca: '>=1.4.248' }]);
  assert.deepEqual(manifest.contributes.settings.map((/** @type {any} */ s) => [s.key, s.default]), [['hub', 'http://127.0.0.1:8787']]);
  assert.ok(fs.existsSync(path.join(PLUGIN, manifest.main)));
});

// protects: a release that leaves the plugin at the last version, or a hotfix's number Orca refuses to load (integration)
test("[2872-b85511] a release's commit moves the Orca manifest's version with the other two", () => {
  assert.deepEqual(['0.8.14', '0.8.14.1'].map(orcaVersion), ['0.8.14', '0.8.14+1']);
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2872-')));
  MADE.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const work = path.join(dir, 'work');
  const git = (/** @type {string[]} */ ...args) => execFileSync('git', args, { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const put = (/** @type {string} */ file, /** @type {string} */ text) => {
    fs.mkdirSync(path.dirname(path.join(work, file)), { recursive: true });
    fs.writeFileSync(path.join(work, file), text);
  };
  const at = (/** @type {string} */ version) => `{\n  "name": "x",\n  "version": "${version}"\n}\n`;
  execFileSync('git', ['init', '-q', '--bare', path.join(dir, 'origin.git')]);
  put('VERSION', '0.8.13\n');
  put('.claude-plugin/plugin.json', at('0.8.13'));
  put('orca/orca-plugin.json', at('0.8.13'));
  put('CHANGELOG.md', '# Changelog\n\n<!-- new entries go directly below this line -->\n\n## 0.8.13 — 2026-12-29\n\n- before\n');
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  git('add', '-A');
  git('commit', '-qm', 'base');
  git('remote', 'add', 'origin', path.join(dir, 'origin.git'));
  git('push', '-q', 'origin', 'main');
  git('checkout', '-qb', 'train/0.8.14');
  put('changelog.d/7.md', '**Change:** fix\n\n- **A fix** (#7).\n');
  git('add', '-A');
  git('commit', '-qm', 'cars');
  git('push', '-q', 'origin', 'train/0.8.14');
  const conf = Object.fromEntries(OWN_PRODUCT_CONF.split('\n').filter(Boolean).map((l) => l.split(/=(.*)/s).slice(0, 2)));
  const facts = /** @type {Record<string, string>} */ ({ versionFile: conf.RT_VERSION_FILE, versionManifest: conf.RT_VERSION_MANIFEST, notesChangelog: conf.RT_NOTES_CHANGELOG, notesClient: conf.RT_NOTES_CLIENT, notesGenerate: conf.RT_NOTES_GENERATE });
  const release = () => trainRelease({
    train: 5, prefix: '', copy: false, release: loadReleaseFiles({ fact: (key) => facts[key] ?? null }), log: () => {}, today: () => '2026-12-29',
    sh: (/** @type {string} */ cmd, /** @type {string[]} */ args) => (cmd === 'gh' ? (args[1] === 'list' ? '[]' : 'https://example.test/pull/9\n') : git(...args)),
    lowerImpl: () => ({ run: 'stand-in', lowered: [], files: [], didNotRun: [], above: [], invalid: [] }),
    readTrainImpl: () => ({ title: 'Autopilot train: T', body: '**Short name:** T\n**Version:** 0.8.14\n\n| # | car |\n|---|---|\n| 1 | #7: x |\n| 2 | #8: y |\n', cars: [7, 8] }),
    readFile: (/** @type {string} */ f) => fs.readFileSync(path.join(work, f), 'utf8'), writeFile: (/** @type {string} */ f, /** @type {string} */ t) => put(f, t), listDir: (/** @type {string} */ d) => fs.readdirSync(path.join(work, d)),
  });
  const versions = () => ['VERSION', '.claude-plugin/plugin.json', 'orca/orca-plugin.json'].map((f) => git('show', `origin/train/0.8.14:${f}`));
  release();
  assert.deepEqual(versions(), ['0.8.14\n', at('0.8.14'), at('0.8.14')]);
  put('changelog.d/8.md', '**Change:** fix\n\n- **A late car** (#8).\n');
  put('orca/orca-plugin.json', at('0.8.13'));
  git('add', '-A');
  git('commit', '-qm', 'a late car that brings the manifest as it was');
  git('push', '-q', 'origin', 'train/0.8.14');
  release();
  assert.deepEqual(versions(), ['0.8.14\n', at('0.8.14'), at('0.8.14')], 'the late commit is the release too');
});

// protects: a product's release asked for a file only the system's repository has (unit)
test("[2872-b85511] the manifest is a release file of the system's own repository alone, and a car may change it", () => {
  const product = loadReleaseFiles({ fact: (key) => (key === 'versionManifest' ? 'package.json' : null) });
  assert.deepEqual([writtenFiles(product), manifestVersions(product, '1.2.3.4'), isManifest('package.json', product)], [product.list, [['package.json', '1.2.3.4']], true]);
  assert.equal(withOrca(product, () => true), product, 'a product with an Orca plugin of its own keeps its version');
  const system = loadReleaseFiles({ fact: (key) => (key === 'versionManifest' ? '.claude-plugin/plugin.json' : null) });
  assert.equal(withOrca(system, () => false), system, 'a tree from before the plugin');
  const { orca, ...mine } = withOrca(system, () => true);
  if (systemPrefix() !== '') return assert.equal(orca, undefined);
  assert.ok(orca && isManifest(orca, { ...mine, orca }) && writtenFiles({ ...mine, orca }).includes(orca) && !mine.list.includes(orca));
});

// protects: the adapter's code out of every static check's sight, where a gate stays green whatever it holds (unit)
test("[2872-5de246] ESLint, knip and dependency-cruiser read the adapter's folder, and knip starts from its manifest", { skip: systemPrefix() === '' ? false : 'only where the system is the repository' }, async () => {
  const [run] = await lintRuns(productRoot());
  assert.ok(run.args.includes('orca'), run.args.join(' '));
  assert.ok(foldersOf().includes('orca'));
  const { entry, project } = (await import(pathToFileURL(path.join(productRoot(), 'knip.config.mjs')).href)).default;
  assert.ok(project.some((/** @type {string} */ glob) => glob.startsWith('orca/**/*.')), project.join(' '));
  assert.ok(entry.includes('orca/src/worker.mjs'), 'the manifest names what Orca starts');
  assert.ok(!entry.includes('orca/src/hub.mjs'), 'a module it imports is held as code');
});
