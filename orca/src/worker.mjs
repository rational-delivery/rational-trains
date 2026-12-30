// @ts-check
// The Orca plugin's worker (#2872): it calls Orca, and hub.mjs decides what is read and what is said. The panel (#2873) asks it.
import { hubOf, itemOf, readHub, tokenKey, unread, waitAfter } from './hub.mjs';

const ITEM = 'trains';
const TURN_MS = 5_000;

/** @typedef {import('orca/worker').OrcaWorkerApi} Orca */
/** `base` is the address it was read at. @typedef {import('./hub.mjs').Read & { base: string | null }} Last */

/** @param {Orca} orca @param {typeof globalThis.fetch} fetch @returns {Promise<Last>} */
async function readOnce(orca, fetch) {
  try {
    const hub = hubOf(await orca.settings.get('hub'));
    return { ...(await readHub({ hub, token: hub && (await orca.secrets.get(tokenKey(hub))), fetch })), base: hub?.base ?? null };
  } catch {
    return { ...unread("Orca did not open the plugin's settings or its token"), base: null };
  }
}

/** @param {Orca} orca @param {() => Last | null} lastRead asked once Orca has answered, so a read that ended meanwhile is told @returns {Promise<import('./view.mjs').Told>} */
async function stateOf(orca, lastRead) {
  const address = String((await orca.settings.get('hub')) ?? '');
  const hub = hubOf(address);
  const kept = hub !== null && (await orca.secrets.get(tokenKey(hub))) !== null;
  const last = lastRead();
  return { address: hub?.base ?? address, hub: hub && { origin: hub.origin, safe: hub.safe }, kept, base: last?.base ?? null, answer: last?.answer ?? null, why: last?.why ?? null };
}

/** @param {Orca} orca @param {unknown} given */
async function moveTo(orca, given) {
  const hub = hubOf(given);
  if (!hub) return 'That is not an address: write it whole, as http://127.0.0.1:8787';
  await orca.settings.set('hub', hub.base);
  return null;
}

/** Null removes it. Orca's secrets tell nobody of a change, so the read starts here. @param {Orca} orca @param {{ origin: string, token: string | null }} given @param {() => void} readNow */
async function keep(orca, { origin, token }, readNow) {
  const hub = hubOf(await orca.settings.get('hub'));
  if (hub?.origin !== origin) return 'The address changed meanwhile: give the token again';
  if (token && !hub.safe) return `A token is not sent over plain http to another machine: give ${origin} an https address`;
  await (token ? orca.secrets.set(tokenKey(hub), token) : orca.secrets.delete(tokenKey(hub)));
  readNow();
  return null;
}

/** A sentence for the person where it was not done. An error's own words may hold the token, so none is repeated. @param {(input: any) => Promise<string | null>} run @param {string} why */
const answered = (run, why) => async (/** @type {any} */ input) => {
  try {
    return await run(input);
  } catch {
    return why;
  }
};

/**
 * Orca calls it once, with `orca` alone, and waits for it, so the first read is not waited for here.
 * @param {Orca} orca
 * @param {{ clock?: { setTimeout: (run: () => void, ms: number) => any, clearTimeout: (timer: any) => void }, fetch?: typeof globalThis.fetch }} [given]
 */
export default function activate(orca, { clock = globalThis, fetch = globalThis.fetch } = {}) {
  /** @type {Last | null} */
  let last = null;
  /** @type {any} */
  let timer;
  let [reading, again] = [false, false];
  let [failures, turn] = [0, 0];
  let shown = '';

  async function show() {
    if (!last) return;
    const item = itemOf(last, turn);
    const now = JSON.stringify(item);
    if (now === shown) return;
    shown = now;
    try {
      await orca.host.call('statusBar.update', { id: ITEM, ...item });
    } catch {
      // Not shown, so the next turn sends it again.
      shown = '';
    }
  }

  async function poll() {
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    clock.clearTimeout(timer);
    let got;
    do {
      again = false;
      got = await readOnce(orca, fetch);
      // The address moved while it was read: that answer is another hub's.
    } while (again);
    reading = false;
    failures = got.why ? failures + 1 : 0;
    if (got.why && got.why !== last?.why) orca.log(got.why);
    last = got;
    timer = clock.setTimeout(poll, waitAfter(failures));
    orca.panels.post('changed');
    await show();
  }

  function next() {
    turn += 1;
    clock.setTimeout(next, TURN_MS);
    show();
  }

  function readNow() {
    failures = 0;
    orca.panels.post('changed');
    poll();
  }

  orca.panels.handle('state', () => stateOf(orca, () => last));
  orca.panels.handle('address', answered((given) => moveTo(orca, given), 'Orca did not keep the address'));
  orca.panels.handle('token', answered((given) => keep(orca, given, readNow), 'Orca did not change the token: this machine may have no key store for it'));
  orca.settings.onDidChange(({ key }) => {
    if (key === 'hub') readNow();
  });
  clock.setTimeout(next, TURN_MS);
  poll();
}
