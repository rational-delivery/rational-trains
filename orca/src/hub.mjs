// @ts-check
// What the Orca plugin reads of the hub, and what it says (#2872). It calls nothing of Orca's: worker.mjs does.
import { stateSaid } from './view.mjs';

/** @typedef {import('orca/worker').StatusBarItem} StatusBarItem */
/** @typedef {{ origin: string, base: string, safe: boolean }} Hub  safe: a token may be sent there */
/** @typedef {{ answer: Record<string, any> | null, why: string | null }} Read */

/** The `schema` of /viewer.json it reads: docs/designs/operations-center.md, "One small answer for a viewer". */
const SCHEMA = 1;
const LIMITS = Object.freeze({ ms: 10_000, bytes: 256 * 1024 });
const EVERY_MS = 60_000;
const LONGEST_MS = 600_000;
/** Orca's own limits: a longer text is refused, not cut. */
const TEXT_MAX = 64;
const TOOLTIP_MAX = 256;
const MARK = '🚅';
const THIS_MACHINE = /^(?:localhost|127\.\d+\.\d+\.\d+|\[::1\])$/;

/** @param {unknown} setting @returns {Hub | null} */
export function hubOf(setting) {
  const given = String(setting ?? '').trim();
  const url = URL.canParse(given) ? new URL(given) : null;
  if (!url || !['http:', 'https:'].includes(url.protocol)) return null;
  // The hub's own `/` sends a browser to its one project's page, so that is the address a person copies.
  const path = url.pathname.replace(/\/d\/[a-z0-9-]+\/*$/, '').replace(/\/*$/, '/');
  // The origin leaves out a name and a password in the address, so no sentence repeats them.
  return { origin: url.origin, base: `${url.origin}${path}`, safe: url.protocol === 'https:' || THIS_MACHINE.test(url.hostname) };
}

/** Each hub's token has a name of its own, so another address never gets it. @param {Hub} hub */
export const tokenKey = (hub) => `token ${hub.origin}`;

/** @param {number} failures those in a row */
export const waitAfter = (failures) => Math.min(EVERY_MS * 2 ** failures, LONGEST_MS);

/** @param {string} why @returns {Read} */
export const unread = (why) => ({ answer: null, why });

/** @param {Response} response @param {string} at @param {string | null} token */
function refusal(response, at, token) {
  const { status } = response;
  const signIn = `the hub at ${at} asks for a sign-in: ${token ? 'it did not take the token' : 'no token is kept for it'}`;
  if (status === 401 || status === 403) return token ? `the hub at ${at} refused the token` : signIn;
  if (status >= 300 && status < 400) return signIn;
  if (!response.ok) return `the hub at ${at} answered ${status}, not its trains: it may be older than 0.8.14`;
  return /html/i.test(response.headers.get('content-type') ?? '') ? signIn : null;
}

/** Null past the limit. @param {Response} response @param {number} most */
async function bodyOf(response, most) {
  const parts = [];
  let size = 0;
  for await (const part of response.body ?? []) {
    size += part.length;
    if (size > most) return null;
    parts.push(part);
  }
  return Buffer.concat(parts).toString('utf8');
}

/** @param {string} body @param {string} at @returns {Read} */
function answerOf(body, at) {
  let answer;
  try {
    answer = JSON.parse(body);
  } catch {
    answer = null;
  }
  if (!Number.isInteger(answer?.schema)) return unread(`what answers at ${at} is not a hub`);
  if (answer.schema !== SCHEMA) return unread(`the hub at ${at} answers in schema ${answer.schema}, and this plugin reads schema ${SCHEMA}: update the older of the two`);
  return Array.isArray(answer.deployments) ? { answer, why: null } : unread(`the answer of the hub at ${at} has no deployments`);
}

/**
 * One read. An error's own words may hold the token (a header fetch refuses does), so none is ever repeated.
 * @param {{ hub: Hub | null, token: string | null, fetch: typeof globalThis.fetch, limits?: { ms: number, bytes: number } }} o @returns {Promise<Read>}
 */
export async function readHub({ hub, token, fetch, limits = LIMITS }) {
  if (!hub) return unread("the hub's address in the settings is not one: write it whole, as http://127.0.0.1:8787");
  const at = hub.origin;
  if (token && !hub.safe) return unread(`the token is not sent over plain http to another machine: give ${at} an https address`);
  if (token && !/^[\x21-\x7e]+$/.test(token)) return unread(`the token kept for ${at} is not one: give it again`);
  const late = AbortSignal.timeout(limits.ms);
  const done = new AbortController();
  try {
    const response = await fetch(`${hub.base}viewer.json`, {
      redirect: 'manual',
      signal: AbortSignal.any([late, done.signal]),
      headers: { accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    });
    const why = refusal(response, at, token);
    if (why) return unread(why);
    const body = await bodyOf(response, limits.bytes);
    return body === null ? unread(`the answer of the hub at ${at} is over ${limits.bytes / 1024} KB, so it was not read`) : answerOf(body, at);
  } catch {
    return unread(late.aborted ? `the hub at ${at} did not answer within ${limits.ms / 1000} s` : `no hub answers at ${at}`);
  } finally {
    done.abort();
  }
}

/** One line of at most `most`, no character cut in half. @param {string} text @param {number} most */
function cut(text, most) {
  const line = text.replace(/\s+/g, ' ').trim();
  if (line.length <= most) return line;
  let out = '';
  for (const c of line) {
    if (out.length + c.length >= most) break;
    out += c;
  }
  return `${out.trimEnd()}…`;
}

/** Every line, the longest cut first, so each deployment keeps its place. @param {string[]} lines */
function together(lines) {
  let width = TOOLTIP_MAX;
  const at = () => lines.map((line) => cut(line, width)).join(' · ');
  while (width > 1 && at().length > TOOLTIP_MAX) width -= 1;
  return cut(at(), TOOLTIP_MAX);
}

/** What its reading holds, the most important first. @param {any} d @param {string | null} ready */
function partsOf(d, ready) {
  const waits = d.waits?.count > 0 ? `🫵 ${d.waits.count}` : null;
  const train = d.train ? (d.line ?? `${MARK} #${d.train.issue}`) : null;
  // With none ready every row's `newer` is false, so the answer's own `ready` is read first.
  const release = ready && d.release?.newer ? `${ready} ready` : null;
  return { waits, train, release };
}

/** Only a live reading fills the bar: a dispatcher that stopped, and a deployment that moved, keep their last one. @param {any} d @param {string | null} ready */
function rowOf(d, ready) {
  const { waits, train, release } = partsOf(d, ready);
  const obsolete = d.state === 'obsolete';
  const live = !d.stale && !obsolete;
  const line = waits ?? train ?? release;
  const why = obsolete ? null : (d.snapshot_why ?? d.waits_why ?? d.train_why ?? d.release_why);
  const all = [(d.stale || (obsolete && line)) && 'an old reading', waits && [waits, d.waits.first].filter(Boolean).join(' '), train, release, stateSaid(d), why].filter(Boolean);
  const name = d.name ?? d.id;
  return { name, live, dark: !obsolete && Boolean(d.stale || why), waits: live && Boolean(waits), line: live ? line : null, all: `${name}: ${all.join(', ') || 'nothing runs'}` };
}

/** The bar with no line to show: calm only where a live reading says so and none is missing. @param {{ live: boolean, dark: boolean }[]} rows */
const quiet = (rows) => (rows.length && (rows.some((r) => r.dark) || !rows.some((r) => r.live)) ? `${MARK} –` : MARK);

/** The item for the last read: the lines turn, and while one waits for a person only such lines do. @param {Read} read @param {number} turn @returns {StatusBarItem} */
export function itemOf({ answer, why }, turn) {
  if (!answer) return { text: `${MARK} –`, tone: 'neutral', tooltip: cut(`Rational Trains: ${why}`, TOOLTIP_MAX) };
  const rows = answer.deployments.filter(Boolean).map((/** @type {any} */ d) => rowOf(d, answer.ready));
  const waiting = rows.filter((/** @type {any} */ r) => r.waits);
  const lines = waiting.length ? waiting : rows.filter((/** @type {any} */ r) => r.line);
  const shown = lines.length ? lines[turn % lines.length] : null;
  return {
    text: shown ? cut(rows.length > 1 ? `${shown.line} · ${shown.name}` : shown.line, TEXT_MAX) : quiet(rows),
    tone: waiting.length ? 'warning' : 'neutral',
    tooltip: rows.length ? together(rows.map((/** @type {any} */ r) => r.all)) : 'Rational Trains: the hub knows no deployment',
  };
}
