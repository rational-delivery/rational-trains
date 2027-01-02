// @ts-check
// One exchange with a browser (#2966): a server on 127.0.0.1 shows one button, takes GitHub's one answer, and is gone. Where the
// browser is on another machine the person pastes the address GitHub sent them to, and the same checks read it.
import crypto from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';

import { ConfigError } from '../../../lib/settings.mjs';

/** @typedef {{ status: number, text: string, location?: string, settle?: () => void }} Answer settle: what ends the exchange, once the browser has this answer */

export const LIMIT_MS = 10 * 60_000;
const CODE = /^[\w-]{1,200}$/;
const LATE = 'no answer of GitHub came in time, so this page is closed: run the step again';
const STOPPED = 'stopped, so nothing was made or changed';

const word = () => crypto.randomBytes(24).toString('base64url');
/** @param {string} a @param {string} b */
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
/** @type {Record<string, string>} */
const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** @param {string} text */
const escaped = (text) => text.replace(/[&<>"']/g, (c) => ENTITIES[c]);

const PAGE = [
  '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Rational Trains</title>',
  '<style>body{font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:4rem auto;padding:0 1rem}button{font:inherit;padding:.6rem 1.2rem}</style>',
  '<h1>{title}</h1><p>{text}</p>{form}</html>',
].join('\n');
const FORM = '<form method="post" action="{action}"><input type="hidden" name="manifest" value="{manifest}"><button>{button}</button></form>';
/** @param {string} template @param {Record<string, string>} values */
const filled = (template, values) => template.replace(/\{(\w+)\}/g, (_, name) => values[name] ?? '');
/** @param {string} title @param {string} text @param {{ action: string, manifest: object, button: string }} [form] */
const pageOf = (title, text, form) => filled(PAGE, { title: escaped(title), text: escaped(text), form: form ? filled(FORM, { action: escaped(form.action), manifest: escaped(JSON.stringify(form.manifest)), button: escaped(form.button) }) : '' });

/** What a pasted address asks, null where it is none. @param {string} typed */
const queryOf = (typed) => (URL.canParse(typed.trim()) ? new URL(typed.trim()).searchParams : null);

/**
 * @template {{ location: string }} T @param {object} o
 * @param {(at: { redirect: string, state: string }) => { title: string, text: string, action: string, manifest: object, button: string }} o.form
 * @param {(code: string) => Promise<T>} o.take given the code of the one answer that is taken
 * @param {(url: string) => void} o.ready the page's address, which nobody else is told
 * @param {(signal: AbortSignal) => Promise<string | null>} o.paste null: the person stopped
 * @param {(line: string) => void} o.note why a pasted address was refused
 * @param {number} [o.limitMs] @param {() => number} [o.now]
 * @returns {Promise<T>}
 */
export async function oneExchange({ form, take, ready, paste, note, limitMs = LIMIT_MS, now = Date.now }) {
  const [door, state] = [word(), word()];
  const until = now() + limitMs;
  const ended = new AbortController();
  /** @type {(got: T) => void} */
  let resolve = () => {};
  /** @type {(why: unknown) => void} */
  let reject = () => {};
  /** @type {Promise<T>} */
  const made = new Promise((yes, no) => ([resolve, reject] = [yes, no]));
  let taken = false;

  /** @param {URLSearchParams} query @returns {Promise<Answer>} */
  const receive = async (query) => {
    if (now() >= until) return { status: 410, text: LATE, settle: () => reject(new ConfigError(LATE)) };
    if (!same(query.get('state') ?? '', state)) return { status: 403, text: 'this is not the answer to the page this setup opened, so it is not taken' };
    const code = query.get('code') ?? '';
    if (!CODE.test(code)) return { status: 400, text: 'this address holds no code of GitHub' };
    if (taken) return { status: 409, text: 'GitHub answered already, and only its first answer is taken' };
    taken = true;
    try {
      const got = await take(code);
      return { status: 303, text: 'done', location: got.location, settle: () => resolve(got) };
    } catch (error) {
      return { status: 502, text: /** @type {Error} */ (error).message, settle: () => reject(error) };
    }
  };

  const server = http.createServer(async (req, res) => {
    const at = `http://${hostOf(server)}`;
    const url = new URL(req.url ?? '/', at);
    const reply = (/** @type {number} */ status, /** @type {string} */ body, /** @type {Record<string, string>} */ headers = {}) =>
      res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'", connection: 'close', ...headers }).end(body);
    if (req.headers.host !== hostOf(server) || req.method !== 'GET') return reply(403, pageOf('Not taken', 'This address is for one page of this machine.'));
    if (url.pathname === `/${door}`) {
      const { title, text, ...button } = form({ redirect: `${at}/made`, state });
      return reply(200, pageOf(title, text, button));
    }
    if (url.pathname !== '/made') return reply(404, pageOf('Not found', 'Open the address the setup printed.'));
    const { status, text, location, settle } = await receive(url.searchParams);
    // A browser that is gone already closes no second time.
    if (settle && res.closed) settle();
    else if (settle) res.once('close', settle);
    return reply(status, pageOf(location ? 'The App is made' : 'Not taken', text), location ? { location } : {});
  });

  const pasting = async () => {
    while (!ended.signal.aborted) {
      const typed = await paste(ended.signal);
      if (ended.signal.aborted) return;
      if (typed === null) return taken ? undefined : reject(new ConfigError(STOPPED));
      const query = queryOf(typed);
      const { text, settle } = query ? await receive(query) : { text: 'that is no address: paste the whole line of the browser', settle: undefined };
      if (settle) return settle();
      note(text);
    }
  };

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const timer = setTimeout(() => taken || reject(new ConfigError(LATE)), limitMs);
  try {
    ready(`http://${hostOf(server)}/${door}`);
    pasting().catch(reject);
    return await made;
  } finally {
    clearTimeout(timer);
    ended.abort();
    server.close();
    server.closeAllConnections();
  }
}

/** @param {http.Server} server */
const hostOf = (server) => `127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
