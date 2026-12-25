// @ts-check
/** The page's POSTs: the owner's message from the Dispatcher's composer and its receipts (#1940), a health finding's Close and Reopen (#2207), and which POSTs a proxy in front of the page passes (#2091). No DOM. */

const DAY_MS = 86_400_000;

/**
 * @typedef {{ id: string, train?: number, text: string, sent_at: string | null, rung_at: string | null, read_at: string | null,
 *   reply_text?: string | null, replied_at?: string | null, reply_url?: string | null, kept?: boolean }} Said  kept: keptSaid's
 */
/** @typedef {'answered' | 'read' | 'rung' | 'sent'} Receipt */
/** @typedef {{ id: string, train: number | null, text: string, state: Receipt, at: string | null, reply: { text: string, at: string | null, url: string | null } | null }} Line */
/** @typedef {{ ok: true, id: string } | { ok: false, refused: string, proxy?: { status: number, why: string } }} Sent */
/** @typedef {(url: string, init: RequestInit) => Promise<Response>} Fetch */
/** @typedef {{ ok: true, body: any } | { ok: false, answered: boolean, off: boolean, status: number, why: string, body: any }} Posted */
/** @typedef {{ action: string, ok: true } | { action: string, ok: false, answered: boolean, off: boolean, status: number, why: string }} Probed */

/** #2091: the page's POSTs, by the word of their path, as the header line names them. */
export const ACTIONS = Object.freeze({ refresh: 'Refresh', say: 'Say', restart: 'Restart', 'train-quality': "a train's figures", finding: 'Close', upgrade: "an upgrade step's Run" });

/** Send is on for a running train and a text that is not blank. @param {{ state?: string } | null | undefined} train @param {unknown} text */
export const canSend = (train, text) => train?.state === 'running' && String(text ?? '').trim() !== '';

/** @param {Said} m @returns {Receipt} */
const receiptOf = (m) => (m.reply_text != null ? 'answered' : m.read_at ? 'read' : m.rung_at ? 'rung' : 'sent');

const timeOf = (/** @type {string | null | undefined} */ at) => (at ? Date.parse(at) : NaN);

/** #2273: a conversation's last word, the owner's message or the conductor's answer, whichever is later. @param {Said} m */
const lastWordOf = (m) => Math.max(...[timeOf(m.sent_at), timeOf(m.replied_at)].filter(Number.isFinite));

/** #2273: the last day's conversations, by their last word, so an answer to an older message keeps it. @param {Said[] | null | undefined} list @param {number} [now] */
export const recentOf = (list, now = Date.now()) => (list ?? []).filter((m) => now - lastWordOf(m) <= DAY_MS);

/**
 * #2332: a read's list with each message of the last day the card showed that the read lacks (the station took its file and the
 * journal's copy has no row yet), kept with its last receipt until a read holds it again.
 * @param {Said[]} before @param {Said[]} got @param {number} [now] @returns {Said[]}
 */
export function keptSaid(before, got, now = Date.now()) {
  const held = new Set(got.map((m) => m.id));
  const kept = recentOf(before, now).filter((m) => !held.has(m.id)).map((m) => ({ ...m, kept: true }));
  return [...got, ...kept].sort((a, b) => String(b.sent_at).localeCompare(String(a.sent_at)));
}

/**
 * The card's lines: the last day's conversations, newest first, each with its receipt, that receipt's time and the conductor's answer.
 * @param {Said[] | null | undefined} list @param {number} [now] @returns {Line[]}
 */
export function receipts(list, now = Date.now()) {
  return recentOf(list, now).map((m) => {
    const state = receiptOf(m);
    const reply = state === 'answered' ? { text: String(m.reply_text), at: m.replied_at ?? null, url: m.reply_url ?? null } : null;
    return { id: m.id, train: m.train ?? null, text: m.text, state, at: state === 'answered' ? (m.replied_at ?? null) : m[`${state}_at`], reply };
  });
}

/** A receipt still to come, or a kept message's row, so the card asks again soon. @param {Said[] | null | undefined} list @param {number} [now] */
export const awaited = (list, now = Date.now()) => recentOf(list, now).some((m) => m.kept || ['sent', 'rung'].includes(receiptOf(m)));

/**
 * #2273: the answers to tell once, a later answer to the same message again, and what the browser keeps of those told: each message's
 * id and its answer's time, for two days.
 * @param {Said[] | null | undefined} list @param {Record<string, string> | null | undefined} told @param {number} [now]
 * @returns {{ tell: Line[], told: Record<string, string> }}
 */
export function toTell(list, told, now = Date.now()) {
  const kept = Object.fromEntries(Object.entries(told ?? {}).filter(([, at]) => now - timeOf(at) <= 2 * DAY_MS));
  const tell = receipts(list, now).filter((m) => m.reply && (!Object.hasOwn(kept, m.id) || (m.reply.at != null && kept[m.id] !== m.reply.at)));
  for (const m of tell) kept[m.id] = m.reply?.at ?? new Date(now).toISOString();
  return { tell, told: kept };
}

/** #2273: a reply's link, only a web address. @param {string | null | undefined} url */
export const replyLink = (url) => (typeof url === 'string' && /^https:\/\//.test(url) ? url : null);

/** A browser's redirect, kept unfollowed, is opaque: status 0. @param {Response} r */
const whyOf = (r) => (r.type === 'opaqueredirect' || (r.status >= 300 && r.status < 400) ? 'a redirect' : `HTTP ${r.status}`);
const notReached = (/** @type {unknown} */ error) => `not reached (${error instanceof Error ? error.message : error})`;
const bodyOf = (/** @type {Response} */ r) => (/^application\/json\b/.test(r.headers.get('content-type') ?? '') ? r.json().catch(() => null) : Promise.resolve(null));

/**
 * #2091: the proxy's refusal, which switches an action off: a redirect, a 401, 405 or 407, or any other answer under 500 without the
 * server's own reason (`refused` or `error`). A 5xx (the hub's server restarting) is the moment's, and leaves it on.
 * @param {Response} r @param {any} body
 */
const proxyRefused = (r, body) => r.type === 'opaqueredirect' || (r.status >= 300 && r.status < 400) || [401, 405, 407].includes(r.status) || (r.status < 500 && typeof body?.refused !== 'string' && typeof body?.error !== 'string');

/**
 * #2091: one POST with its answer read. Only 2xx with a JSON body is the server's taking it; anything else is refused, `off` when
 * the proxy refused it, with the JSON a refusal carried, if any. `answered: false` is no answer at all.
 * @param {Fetch} fetchImpl @param {string} url @param {RequestInit} [init] @returns {Promise<Posted>}
 */
export async function posted(fetchImpl, url, init = {}) {
  let r;
  try {
    r = await fetchImpl(url, { method: 'POST', redirect: 'manual', ...init });
  } catch (error) {
    return { ok: false, answered: false, off: false, status: 0, why: notReached(error), body: null };
  }
  const body = await bodyOf(r);
  return r.ok && body !== null ? { ok: true, body } : { ok: false, answered: true, off: proxyRefused(r, body), status: r.status, why: whyOf(r), body };
}

/**
 * #2091: an action's probe, `POST can-post?action=<word>`, beside the action's own path: only its 204 says the proxy passes it, and
 * any answer but a 5xx (the hub's server restarting) switches it off.
 * @param {Fetch} fetchImpl @param {string[]} actions @returns {Promise<Probed[]>}
 */
export const probes = (fetchImpl, actions) => Promise.all(actions.map(async (action) => {
  try {
    const r = await fetchImpl(`can-post?action=${action}`, { method: 'POST', redirect: 'manual' });
    return r.status === 204 ? { action, ok: true } : { action, ok: false, answered: true, off: r.status < 500, status: r.status, why: whyOf(r) };
  } catch (error) {
    return { action, ok: false, answered: false, off: true, status: 0, why: notReached(error) };
  }
}));

/** @param {string[]} names */
const listOf = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/**
 * #2091: the header's one line for the actions switched off, null while none is. `at` is an action's POST path, `<action>` in it.
 * @param {Map<string, { why: string }>} off @param {string[]} shown @param {string} at @returns {string | null}
 */
export function offLine(off, shown, at) {
  const gone = shown.filter((a) => off.has(a));
  if (!gone.length) return null;
  const whys = [...new Set(gone.map((a) => off.get(a)?.why))].join(', ');
  const names = (/** @type {string[]} */ list) => listOf(list.map((a) => ACTIONS[/** @type {keyof typeof ACTIONS} */ (a)] ?? a));
  const fix = `work on the machine, or once the proxy passes POST ${at}.`;
  const on = shown.filter((a) => !off.has(a));
  if (!on.length) return `Read-only here (${whys}): ${names(gone)} are off. The view updates by itself; they ${fix}`;
  return `Behind this proxy: ${names(gone)} ${gone.length === 1 ? 'is' : 'are'} off (${whys}); ${names(on)} ${on.length === 1 ? 'works' : 'work'}. The view updates by itself; the rest ${fix}`;
}

/** #2091: the page's word to its server, which a refused POST never reaches. @param {Map<string, { status: number }>} off */
export const refusedReport = (off) => `refused-posts?actions=${[...off.keys()].join(',')}&status=${[...off.values()][0]?.status ?? 0}`;

/**
 * #2207: a finding's Close (with its reason, optional) or Reopen, through the page's own server; its answer, or why not, as
 * the server said it, `proxy` an answer that was not the server's. @param {Fetch} fetchImpl @param {'close' | 'reopen'} action
 * @param {string} id @param {string} [reason] @returns {Promise<Sent>}
 */
export const actOnFinding = async (fetchImpl, action, id, reason = '') => sentOf(await posted(fetchImpl, 'finding', { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, id, reason }) }));

/** A POST's answer as the page says it: the id the server gave, or why not. @param {Posted} p @returns {Sent} */
function sentOf(p) {
  if (p.ok) return typeof p.body?.id === 'string' ? { ok: true, id: p.body.id } : { ok: false, refused: 'the server answered without an id' };
  const { answered, off, status, why, body } = /** @type {Extract<Posted, { ok: false }>} */ (p);
  if (!answered) return { ok: false, refused: `the server was ${why}` };
  const refused = String(body?.refused ?? `the server answered ${why}`);
  return off ? { ok: false, refused, proxy: { status, why } } : { ok: false, refused };
}

/**
 * The composer's click: the page's own server sends it through say.mjs; its answer, or why not, as the server said it.
 * `proxy` is an answer that was not the server's (#2091).
 * @param {Fetch} fetchImpl @param {number} train @param {string} text @returns {Promise<Sent>}
 */
export const sendMessage = async (fetchImpl, train, text) => sentOf(await posted(fetchImpl, 'say', { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ train, text }) }));
