import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';
import check from '../../orca/src/panel.check.mjs';
import { viewOf } from '../../orca/src/view.mjs';
import activate from '../../orca/src/worker.mjs';

const PLUGIN = path.join(systemRoot(), 'orca');
const HUB = 'http://127.0.0.1:8787';
const TOKEN = 'made-up-word';

/** @typedef {{ type: string, props: any, children: any[] }} Drawn */

/** Orca's module as the panel imports it, with what the panel is wired to. */
const on = {
  request: async (/** @type {string} */ _name, /** @type {any} */ _input) => /** @type {any} */ (null),
  open: async (/** @type {string} */ _url) => ({ opened: true }),
  changed: () => {},
};
const DRAWN = ['Button', 'Callout', 'Card', 'Code', 'EmptyState', 'Heading', 'Input', 'RelativeTime', 'Row', 'Separator', 'Spinner', 'Stack', 'Text'];
const standIn = {
  ...Object.fromEntries(DRAWN.map((name) => [name, name])),
  h: (/** @type {string} */ type, /** @type {any} */ props, /** @type {any[]} */ ...children) => ({ type, props: props ?? {}, children: children.flat(9).filter((c) => c !== null && c !== undefined && c !== false) }),
  atom: (/** @type {any} */ value) => ({ value }),
  read: (/** @type {any} */ atom) => atom.value,
  set: (/** @type {any} */ atom, /** @type {any} */ value) => void (atom.value = value),
  plugin: {
    request: (/** @type {string} */ name, /** @type {any} */ input) => on.request(name, input),
    on: (/** @type {string} */ event, /** @type {() => void} */ heard) => {
      assert.equal(event, 'changed');
      on.changed = heard;
      return { dispose: () => {} };
    },
  },
  shell: { openExternal: (/** @type {string} */ url) => on.open(url) },
};
Object.assign(globalThis, { orcaStandIn: standIn });
registerHooks({
  resolve: (specifier, context, next) => (specifier === 'orca' ? { url: 'stand-in:orca', shortCircuit: true } : next(specifier, context)),
  load: (url, context, next) => (url === 'stand-in:orca' ? { format: 'module', shortCircuit: true, source: `export const { ${Object.keys(standIn).join(', ')} } = globalThis.orcaStandIn;` } : next(url, context)),
});
const panel = await import('../../orca/src/panel.mjs');

const all = (/** @type {any} */ node) => /** @type {Drawn[]} */ (typeof node === 'string' ? [] : [node, ...node.children.flatMap(all)]);
const draw = () => all(panel.default());
const textOf = (/** @type {any} */ node) => /** @type {string} */ (typeof node === 'string' ? node : [node.props.title, node.props.label, node.props.description, ...node.children.map(textOf)].filter(Boolean).join(' '));
const said = () => textOf(panel.default());
const button = (/** @type {string} */ text) => /** @type {Drawn} */ (draw().find((n) => n.type === 'Button' && textOf(n) === text));
const field = (/** @type {RegExp} */ label) => /** @type {Drawn} */ (draw().find((n) => n.type === 'Input' && label.test(n.props.label)));
const settled = () => new Promise((resolve) => setImmediate(resolve));

/** @param {keyof typeof check} name */
const toldIn = (name) => /** @type {any} */ (check[name].requests.state);
/** The panel opened on one answer of the worker. @param {any} told */
async function opened(told) {
  on.request = async (name) => (assert.equal(name, 'state'), told);
  panel.setup({ subscriptions: [] });
  await settled();
}

// protects: a state the panel leaves out, says as another, or draws from keys the hub does not send (integration)
test('[2873-e0edb8] a running train, a wait, a release ready, an unread deployment and no deployment each read as they are', async () => {
  const page = fs.readFileSync(path.join(systemRoot(), 'docs/designs/operations-center.md'), 'utf8');
  const example = JSON.parse(/### One small answer for a viewer[^]*?```json\n([^]*?)```/.exec(page)?.[1] ?? 'null');
  const { answer } = toldIn('running');
  assert.deepEqual([Object.keys(answer), Object.keys(answer.deployments[0])], [Object.keys(example), Object.keys(example.deployments[0])], "the fixtures have the hub's own keys");

  const block = (/** @type {keyof typeof check} */ name) => viewOf(toldIn(name)).blocks[0];
  const train = { text: '🚅 #120 Checkout v0.5.7: 2 of 5 cars done', tone: 'neutral' };
  assert.deepEqual(block('running'), { id: 'shop', name: 'Shop', lines: [train], at: Date.parse('2026-12-29T08:58:00.000Z'), release: null, page: `${HUB}/d/shop/`, update: null });
  assert.deepEqual(block('waits').lines, [{ text: '🫵 2 · #118 waits for your go', tone: 'warning' }, train]);
  assert.deepEqual([block('release').lines, block('release').release], [[{ text: 'No train runs', tone: 'neutral' }], '0.8.14 → 0.8.15']);
  assert.deepEqual([block('unread').lines, block('unread').at], [[{ text: 'Not read: its snapshot is broken or half written', tone: 'warning' }], null], 'one cause is said once, and no train is not claimed');
  assert.deepEqual([block('older').lines, block('older').page], [[train, { text: 'Its copy is older than the hub, so its page opens on its own server only', tone: 'warning' }], null], 'its trains were read');
  const row = toldIn('release').answer.deployments[0];
  assert.equal(viewOf({ ...toldIn('release'), answer: { ready: null, deployments: [row] } }).blocks[0].release, null, 'no release is ready with none named');
  assert.equal(viewOf({ ...toldIn('running'), answer: { ready: null, deployments: [{ ...row, train: { issue: 7, name: null, version: null, cars: null }, train_why: 'no reading of the cars' }] } }).blocks[0].lines.map((l) => l.text).join('; '), '🚅 #7; Not read: no reading of the cars');

  const gone = 'it is marked obsolete, so nothing is started for it';
  const parts = { train: null, train_why: gone, waits: null, waits_why: `${gone}; its old reading had 1 wait: #118 waits for your go`, release: null, release_why: gone, line: null, line_why: gone };
  const obsolete = { ...row, state: 'obsolete', why: gone, url: null, ...parts };
  assert.deepEqual(viewOf({ ...toldIn('running'), answer: { ready: '0.8.15', deployments: [obsolete] } }).blocks[0].lines, [{ text: `I${parts.waits_why.slice(1)}`, tone: 'warning' }], 'its reason once, the old wait in it');

  for (const [name, words] of /** @type {[keyof typeof check, RegExp][]} */ ([
    ['reading', /^Reading the hub The hub/],
    ['several', /^Shop 🫵 1 · #118 waits for your go 🚅 #120 .* 0\.8\.14 → 0\.8\.15 Read +Open Update Bakery No train runs .*Dark Not read: .* Old No train runs This is an old reading/],
    ['none', /^No deployment yet On the hub's machine, in your product's repository, run: rt setup/],
    ['down', /^The trains were not read no hub answers at http:\/\/127\.0\.0\.1:8787/],
    ['kept', /A token is kept for http:\/\/127\.0\.0\.1:8787 Remove$/],
    ['plain', /A token is sent to another machine over https alone\.$/],
  ])) {
    await opened(toldIn(name));
    assert.match(said(), words, name);
  }
});

// protects: a press that opens an address a deployment's row chose, not the hub's (integration)
test("[2873-7904f6] every button opens the hub's own address, #upgrade for the update, whatever a row's url says", async () => {
  const [row] = toldIn('several').answer.deployments;
  const base = 'https://factory.example.test/hub/';
  const urls = ['https://other.example.test/', '//other.example.test', 'javascript:alert(1)', '/d/other/'];
  await opened({ ...toldIn('several'), base, answer: { ...toldIn('several').answer, deployments: urls.map((url) => ({ ...row, url })) } });
  const open = /** @type {string[]} */ ([]);
  on.open = async (url) => (open.push(url), { opened: true });
  for (const b of draw().filter((n) => n.type === 'Button' && ['Open', 'Update'].includes(textOf(n)))) await b.props.onPress();
  assert.deepEqual(open, urls.flatMap(() => [`${base}d/shop/`, `${base}d/shop/#upgrade`]));

  for (const more of [{ url: null }, { id: '..' }, { id: '../../x' }, { id: 'a@other.example.test' }, { id: 'shop?x' }]) {
    const { page, update } = viewOf({ ...toldIn('several'), answer: { ready: '0.8.15', deployments: [{ ...row, ...more }] } }).blocks[0];
    assert.deepEqual([page, update], [null, null], JSON.stringify(more));
  }

  await opened(toldIn('several'));
  on.open = async () => { throw new Error('no window'); };
  await button('Open').props.onPress();
  assert.match(said(), /Orca did not open http:\/\/127\.0\.0\.1:8787\/d\/shop\//);
  for (const [answer, told] of /** @type {[any, boolean][]} */ ([[{ opened: false, reason: 'cancelled' }, false], [{ opened: false, reason: 'consent-unavailable' }, true], [{ opened: true }, false]])) {
    on.open = async () => answer;
    await button('Update').props.onPress();
    assert.equal(said().includes('Orca did not open'), told, JSON.stringify(answer));
  }
});

/** The panel over the real worker, on a stand-in for what Orca keeps. @param {{ hub: string }} settings */
async function wired(settings) {
  const secrets = new Map();
  const handlers = new Map();
  const sent = /** @type {any[]} */ ([]);
  const [asked, logs] = [/** @type {any[]} */ ([]), /** @type {string[]} */ ([])];
  let moved = (/** @type {{ key: string }} */ _change) => {};
  const orca = {
    host: { call: async () => null },
    settings: {
      get: async () => settings.hub,
      set: async (/** @type {string} */ key, /** @type {string} */ value) => {
        assert.equal(key, 'hub');
        settings.hub = value;
        moved({ key });
      },
      onDidChange: (/** @type {typeof moved} */ heard) => (moved = heard),
    },
    secrets: { get: async (/** @type {string} */ k) => secrets.get(k) ?? null, set: async (/** @type {string} */ k, /** @type {string} */ v) => void secrets.set(k, v), delete: async (/** @type {string} */ k) => void secrets.delete(k) },
    panels: { handle: (/** @type {string} */ name, /** @type {any} */ run) => handlers.set(name, run), post: () => on.changed() },
    log: (/** @type {string} */ line) => logs.push(line),
  };
  const fetch = /** @type {any} */ (async (/** @type {string} */ url, /** @type {any} */ init) => {
    asked.push([url, init.headers.authorization]);
    return Response.json(toldIn('running').answer);
  });
  on.request = async (name, input) => {
    if (name !== 'state') sent.push([name, input]);
    const got = await handlers.get(name)(input);
    assert.ok(!JSON.stringify(got).includes(TOKEN), `${name} answers with no token`);
    return got;
  };
  panel.setup({ subscriptions: [] });
  activate(orca, { clock: { setTimeout: () => 0, clearTimeout: () => {} }, fetch });
  await settled();
  return { secrets, sent, asked, logs, orca };
}

// protects: the token left in the field, drawn again, kept for another hub, or sent before it is one (integration)
test('[2873-4d9a3b] the token leaves the form for the secrets alone, and no view after it holds it', async () => {
  const w = await wired({ hub: HUB });
  assert.match(said(), /^Shop /);
  const label = /^Token for http:\/\/127\.0\.0\.1:8787$/;
  assert.equal(field(label).props.type, 'password');
  field(label).props.onChange(` ${TOKEN}\n`);
  const pressed = button('Keep the token').props.onPress();
  assert.equal(field(label).props.value, '', 'cleared before the worker answers');
  await pressed;
  await settled();
  assert.deepEqual([[...w.secrets], w.sent], [[[`token ${HUB}`, TOKEN]], [['token', { origin: HUB, token: TOKEN }]]]);
  assert.deepEqual(w.asked, [[`${HUB}/viewer.json`, undefined], [`${HUB}/viewer.json`, `Bearer ${TOKEN}`]], 'the hub is read again at once');
  assert.ok(!JSON.stringify([draw(), w.logs]).includes(TOKEN));
  assert.match(said(), /A token is kept for http:\/\/127\.0\.0\.1:8787 Remove$/);
  assert.equal(field(/Token/), undefined);

  await button('Remove').props.onPress();
  await settled();
  assert.deepEqual([w.secrets.size, w.asked.at(-1)[1]], [0, undefined]);

  w.orca.secrets.set = async (_k, v) => { throw new Error(`cannot keep ${v}`); };
  field(label).props.onChange(TOKEN);
  await field(label).props.onSubmit();
  assert.match(said(), /Orca did not change the token: this machine may have no key store for it/);
  assert.ok(!JSON.stringify(draw()).includes(TOKEN));
  const before = w.sent.length;
  await button('Keep the token').props.onPress();
  assert.equal(w.sent.length, before, 'an empty field asks for nothing');
});

// protects: a token given for one hub kept for the next, or an address that is none written into the settings (integration)
test('[2873-4d9a3b] the address goes to the settings, and a token only to the hub it was given for', async () => {
  const settings = { hub: HUB };
  const w = await wired(settings);
  const address = () => field(/^Address$/).props;
  address().onChange('factory.example.test');
  await button('Save the address').props.onPress();
  assert.deepEqual([settings.hub, address().value], [HUB, 'factory.example.test']);
  assert.match(said(), /That is not an address: write it whole/);

  address().onChange(`${HUB}/d/shop/#upgrade`);
  await address().onSubmit();
  await settled();
  assert.deepEqual([settings.hub, w.asked.at(-1)[0]], [`${HUB}/`, `${HUB}/viewer.json`], "[2899-c9e104] a project page's address");

  address().onChange('http://a-name:a-word@factory.example.test/hub?x=1');
  await address().onSubmit();
  await settled();
  assert.deepEqual([settings.hub, address().value, w.asked.at(-1)[0]], ['http://factory.example.test/hub/', 'http://factory.example.test/hub/', 'http://factory.example.test/hub/viewer.json']);
  assert.ok(!said().includes('That is not an address'));
  assert.match(said(), /over https alone\.$/);

  const give = (/** @type {string} */ origin) => on.request('token', { origin, token: 'another-word' });
  assert.match(await give(HUB), /The address changed meanwhile/);
  assert.match(await give('http://factory.example.test'), /not sent over plain http/);

  address().onChange(HUB);
  await address().onSubmit();
  await settled();
  field(/^Token for /).props.onChange(TOKEN);
  address().onChange('https://other.example.test');
  await address().onSubmit();
  await settled();
  assert.deepEqual([field(/^Token for /).props.label, field(/^Token for /).props.value], ['Token for https://other.example.test', ''], "typed for one hub, it is not in the next one's field");
  await button('Keep the token').props.onPress();
  assert.equal(w.secrets.size, 0);

  on.request = async () => { throw new Error('unavailable'); };
  on.changed();
  await settled();
  assert.match(said(), /^The trains were not read the plugin's worker did not answer/);
});

// protects: an older answer that lands late drawn over the newer one (integration)
test('the panel shows the answer to its last question', async () => {
  const late = /** @type {((told: any) => void)[]} */ ([]);
  on.request = () => new Promise((resolve) => late.push(resolve));
  panel.setup({ subscriptions: [] });
  on.changed();
  late[1](toldIn('running'));
  late[0](toldIn('none'));
  await settled();
  assert.match(said(), /^Shop /);
});

// protects: a manifest that names a panel Orca cannot start (unit)
test('the manifest gives the panel, drawn by Orca itself', () => {
  const { panels } = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'orca-plugin.json'), 'utf8')).contributes;
  assert.deepEqual(panels.map((/** @type {any} */ p) => [p.id, p.ui, p.entry]), [['trains', 'components', 'src/panel.mjs']]);
  assert.ok(fs.existsSync(path.join(PLUGIN, panels[0].entry)));
});
