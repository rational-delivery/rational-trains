const START_WAIT_MS = 3_000;
const UNREAD = Object.freeze({ state: 'unread', url: null, why: 'the Factory Center link is not read yet' });

/** @typedef {{ state: string, url: string | null, why: string | null }} HubLink */
/** @typedef {{ key: string | null, checkout: string | null, link: HubLink, starting: boolean, reads: number, failed: string | null }} Hub */

/** @returns {Hub} */
export const hubView = () => ({ key: null, checkout: null, link: UNREAD, starting: false, reads: 0, failed: null });

/** @param {any} $ @param {string[]} argv @param {number} timeoutMs */
export async function nodeJson($, argv, timeoutMs) {
  try {
    const run = await $.process.run(['node', ...argv], { timeoutMs });
    return run.exitCode === 0 ? JSON.parse(run.stdout) : null;
  } catch {
    return null;
  }
}

/** This project's Factory Center link on the hub (#1643), once its deployment's key is known. @param {any} $ @param {Hub} hub */
export async function readHub($, hub) {
  if (hub.key == null) return;
  const read = (hub.reads += 1);
  const link = (await nodeJson($, [`${$.plugin.root}/train/ops/hub-address.mjs`, '--deployment', hub.key], 30_000)) ?? { state: 'unavailable', url: null, why: 'the Factory Center link could not be read' };
  // #1829: a read begun before another that has started since is stale: the newer one's answer stands.
  if (read !== hub.reads) return;
  hub.link = link;
  $.ui.invalidate('ui.render');
}

/** @param {any} $ @param {Hub} hub */
async function startHub($, hub) {
  if (hub.starting || !hub.checkout) return;
  hub.starting = true;
  $.ui.invalidate('ui.render');
  try {
    const run = await nodeJson($, [`${$.plugin.root}/train/ops/hub-address.mjs`, '--start', hub.checkout], 30_000);
    hub.failed = run && !run.started && run.code !== 0 ? `the hub did not start: ${run.why ?? `it exited (${run.code})`}` : null;
    if (hub.failed) return;
    await $.clock.sleep(START_WAIT_MS);
    await readHub($, hub);
  } finally {
    hub.starting = false;
    $.ui.invalidate('ui.render');
  }
}

/** #1646: Desktop sends a link only for https: or http://localhost, and draws the hub's 127.0.0.1 as plain text. Null with no hub to open. @param {Hub} hub */
export const hubHref = ({ link }) => (link.state === 'ready' && link.url ? link.url.replace(/^http:\/\/127\.0\.0\.1(?=[:/])/, 'http://localhost') : null);

/** Never a dead link: the hub's address, a Start button with no hub, or why there is none. @param {any} $ @param {any} E @param {Hub} hub */
export function factoryOf($, E, hub) {
  const href = hubHref(hub);
  if (href) return E.Link({ href, label: 'Factory Center ↗' });
  if (hub.link.state === 'no-hub') {
    const start = E.Button({ key: 'start', label: hub.starting ? 'Starting Factory Center…' : 'Start Factory Center', onPress: () => void startHub($, hub).catch(() => undefined) });
    if (!hub.failed || hub.starting) return start;
    return E.Box({ key: 'start-failed', flexDirection: 'row', gap: 1, children: [E.Text({ key: 'why', color: 'error', wrap: 'truncate-end', children: `Factory Center: ${hub.failed}` }), start] });
  }
  return E.Text({ dimColor: true, wrap: 'truncate-end', children: `Factory Center: ${hub.link.why ?? hub.link.state}` });
}

/** Every attribute and text is escaped: a tip carries a car's or a step's words. @param {string} s */
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** @param {string} name @param {Record<string, string | number>} attrs @param {string} [inner] already escaped */
export const tag = (name, attrs, inner = '') => ['<', name, ...Object.entries(attrs).map(([k, v]) => [' ', k, '="', esc(String(v)), '"'].join('')), '>', inner, '</', name, '>'].join('');
