// @ts-check
// The inbox of result files, over RT_INBOX's folder or GCS prefix. On GCS nothing is moved, replaced or deleted (the
// station's ledger is the claim, a create never overwrites), so there the first file of an event wins.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { config } from './config.mjs';
import { installId, keyed, named } from './files.mjs';
import { gcloudToken, storageCalls } from './gcloud.mjs';
import { fileName, KINDS, validate } from './result-file.mjs';
import { ConfigError, inboxSpec, loadSettings } from './settings.mjs';

export const PROCESSED = 'processed';
export const REJECTED = 'rejected';
export const FIRST = 'first';
const STORAGE = 'https://storage.googleapis.com';
const NAME = new RegExp(`^(?:${Object.keys(KINDS).join('|')})\\.[0-9a-f]{32}\\.json$`);

/** A name fileName() builds, so never a path outside the inbox. @param {unknown} name */
export const isInboxName = (name) => typeof name === 'string' && NAME.test(name);

/**
 * @typedef {object} Transport
 * @property {string} where
 * @property {boolean} [moves]  a name listed again is then a file put again
 * @property {(name: string, body: string) => Promise<{ existed: boolean }>} write
 * @property {() => Promise<string[]>} names
 * @property {(name: string) => Promise<string | null>} read  null when gone
 * @property {(name: string) => Promise<boolean>} claim  whether it moved
 * @property {(name: string, reason: string) => Promise<boolean>} reject  whether it moved
 */
/** @typedef {{ ok: true, name: string, existed: boolean, where: string } | { ok: false, error: string }} Put */
/**
 * @typedef {object} Inbox
 * @property {string} where
 * @property {boolean} moves
 * @property {(file: unknown) => Promise<Put>} put  never throws
 * @property {(skip?: Iterable<string>) => Promise<string[]>} list  sorted, less `skip`
 * @property {(name: string) => Promise<unknown>} read  null when gone; NotJson when not JSON
 * @property {(name: string) => Promise<boolean>} claim  whether it moved (never, on GCS)
 * @property {(name: string, reason: string) => Promise<boolean>} reject  whether it moved (never, on GCS)
 */

/** The station rejects a NotJson file; any other read error is the store's. */
export class NotJson extends Error {}

const say = (/** @type {string} */ line) => process.stderr.write(`== inbox: ${line}\n`);
/** @param {unknown} error */
const messageOf = (error) => String(/** @type {any} */ (error)?.message ?? error).slice(0, 300);
/** @param {unknown} error */
const missing = (error) => /** @type {any} */ (error)?.code === 'ENOENT';

/** @param {unknown} name */
function checkName(name) {
  if (!isInboxName(name)) throw new Error(`${JSON.stringify(String(name).slice(0, 80))} is not a result file's name`);
  return /** @type {string} */ (name);
}

/**
 * @param {Transport} transport
 * @param {{ warn?: (line: string) => void }} [o]
 * @returns {Inbox}
 */
export function inbox(transport, { warn = say } = {}) {
  return {
    where: transport.where,
    moves: transport.moves === true,
    async put(file) {
      try {
        const problems = validate(file);
        if (problems.length) throw new Error(`not a result file: ${problems.slice(0, 3).join('; ')}`);
        const name = fileName(/** @type {{ kind: string, event_id: string }} */ (file));
        const { existed } = await transport.write(name, `${JSON.stringify(file)}\n`);
        return { ok: true, name, existed, where: transport.where };
      } catch (error) {
        warn(`not put in ${transport.where} (${messageOf(error)}); nothing else is affected`);
        return { ok: false, error: messageOf(error) };
      }
    },
    async list(skip = []) {
      const known = new Set(skip);
      return (await transport.names()).filter((n) => isInboxName(n) && !known.has(n)).sort();
    },
    async read(name) {
      const body = await transport.read(checkName(name));
      if (body == null) return null;
      try {
        return JSON.parse(body);
      } catch (error) {
        throw new NotJson(`${name} in ${transport.where} is not JSON (${messageOf(error)})`);
      }
    },
    claim: async (name) => transport.claim(checkName(name)),
    reject: async (name, reason) => transport.reject(checkName(name), String(reason)),
  };
}

/** A put writes beside and renames over, so a reader never sees half a file. @param {string} dir @returns {Transport} */
export function folderTransport(dir) {
  /** @param {string} name @param {string} folder */
  const move = (name, folder) => {
    fs.mkdirSync(path.join(dir, folder), { recursive: true });
    try {
      fs.renameSync(path.join(dir, name), path.join(dir, folder, name));
      return true;
    } catch (error) {
      if (missing(error)) return false;
      throw error;
    }
  };
  return {
    where: dir,
    moves: true,
    async write(name, body) {
      fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, name);
      const existed = fs.existsSync(target);
      const partial = path.join(dir, `.${name}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.part`);
      fs.writeFileSync(partial, body, { mode: 0o600 });
      try {
        fs.renameSync(partial, target);
      } catch (error) {
        fs.rmSync(partial, { force: true });
        throw error;
      }
      return { existed };
    },
    async names() {
      try {
        return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name);
      } catch (error) {
        if (missing(error)) return [];
        throw error;
      }
    },
    async read(name) {
      try {
        return fs.readFileSync(path.join(dir, name), 'utf8');
      } catch (error) {
        if (missing(error)) return null;
        throw error;
      }
    },
    claim: async (name) => move(name, PROCESSED),
    async reject(name, reason) {
      const moved = move(name, REJECTED);
      if (moved) fs.writeFileSync(path.join(dir, REJECTED, `${name}.reason.txt`), `${reason}\n`, { mode: 0o600 });
      return moved;
    },
  };
}

/**
 * Only create (`ifGenerationMatch=0`), get and list: the station may read and list, a producer may create, no more.
 * @param {{ bucket: string, prefix: string, token?: () => string, fetchImpl?: typeof fetch, timeoutMs?: number }} o
 * @returns {Transport}
 */
export function gcsTransport({ bucket, prefix, token = gcloudToken, fetchImpl = fetch, timeoutMs = 15_000 }) {
  const { call, fail } = storageCalls({ token, fetchImpl, timeoutMs });
  const b = encodeURIComponent(bucket);
  return {
    where: `gs://${bucket}/${prefix}`,
    moves: false,
    async write(name, body) {
      const res = await call(`${STORAGE}/upload/storage/v1/b/${b}/o?uploadType=media&ifGenerationMatch=0&name=${encodeURIComponent(prefix + name)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
      if (res.status === 412) return { existed: true };
      if (!res.ok) return fail(res, `writing ${name}`);
      return { existed: false };
    },
    async names() {
      const names = [];
      let page = '';
      do {
        const res = await call(`${STORAGE}/storage/v1/b/${b}/o?prefix=${encodeURIComponent(prefix)}&delimiter=%2F&fields=items(name),nextPageToken${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`);
        if (!res.ok) return fail(res, `listing ${prefix}`);
        const json = await res.json();
        for (const item of json?.items ?? []) names.push(String(item.name).slice(prefix.length));
        page = typeof json?.nextPageToken === 'string' ? json.nextPageToken : '';
      } while (page);
      return names;
    },
    async read(name) {
      const res = await call(`${STORAGE}/storage/v1/b/${b}/o/${encodeURIComponent(prefix + name)}?alt=media`);
      if (res.status === 404) return null;
      if (!res.ok) return fail(res, `reading ${name}`);
      return res.text();
    },
    claim: async () => false,
    reject: async () => false,
  };
}

const SAID = Object.freeze({ 200: 'done', 201: 'registered', 202: 'taken', 400: 'refused', 401: 'unknown or revoked token', 409: 'taken before', 413: 'too large', 429: 'too many for now' });
const FIELD = /^[\w.[\]"-]{1,100}$/;

/** @typedef {{ existed: boolean, status: number | null, words: string, json: any }} Answer */
/**
 * Write-only: a write is one POST of its body, answered in fixed words (a 400 with its field names); nothing is printed.
 * @param {{ url: string, token?: string | null, fetchImpl?: typeof fetch, timeoutMs?: number }} o
 */
export function httpsTransport({ url, token = null, fetchImpl = fetch, timeoutMs = 15_000 }) {
  if (!String(url).startsWith('https://') || !URL.canParse(url)) throw new Error(`${JSON.stringify(String(url).slice(0, 80))} is not an https:// address`);
  const headers = { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) };
  return {
    where: url,
    moves: false,
    /** @param {string} _name @param {string} body @returns {Promise<Answer>} */
    async write(_name, body) {
      let res;
      try {
        res = await fetchImpl(url, { method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
      } catch {
        return { existed: false, status: null, words: 'did not answer', json: null };
      }
      const json = await res.json().catch(() => null);
      const fields = res.status === 400 && Array.isArray(json?.fields) ? json.fields.filter((/** @type {unknown} */ f) => typeof f === 'string' && FIELD.test(f)).slice(0, 20) : [];
      const words = /** @type {Record<number, string>} */ (SAID)[res.status] ?? (res.status >= 500 ? `did not answer (${res.status})` : `answered ${res.status}`);
      return { existed: res.status === 409, status: res.status, words: fields.length ? `${words}: ${fields.join(', ')}` : words, json };
    },
    names: async () => /** @type {string[]} */ ([]),
    read: async () => null,
    claim: async () => false,
    reject: async () => false,
  };
}

/**
 * RT_INBOX's inbox; only the system default is suffixed per deployment and install (#674), a value set at another level is used as written.
 * @param {{ env?: NodeJS.ProcessEnv, home?: string, token?: () => string, fetchImpl?: typeof fetch, warn?: (line: string) => void, reportsBucket?: () => string }} [o]
 * @returns {Inbox}
 */
export function openInbox({ env = process.env, home = os.homedir(), token, fetchImpl, warn, reportsBucket = () => config().reportsBucket } = {}) {
  const settings = loadSettings({ env });
  const spec = inboxSpec(settings.get('inbox'));
  if (!spec) throw new ConfigError('RT_INBOX is not set: rational-trains/settings.defaults.conf names the default', 'RT_INBOX');
  const deployment = settings.get('deployment');
  const install = installId({ env, home, deployment });
  if (spec.transport === 'folder') {
    const dir = spec.path.startsWith('~/') ? path.join(home, spec.path.slice(2)) : spec.path;
    return inbox(folderTransport(settings.sourceOf('inbox')?.level === 'system' ? keyed(named(dir, deployment), install) : dir), { warn });
  }
  const prefix = spec.prefix ?? `inbox/${keyed(deployment ?? FIRST, install)}/`;
  return inbox(gcsTransport({ bucket: spec.bucket ?? reportsBucket(), prefix, token, fetchImpl }), { warn });
}

/**
 * A producer's one call; never throws, so the producer's own work goes on.
 * @param {unknown} file
 * @param {Parameters<typeof openInbox>[0]} [o]
 * @returns {Promise<Put>}
 */
export async function putResult(file, o = {}) {
  try {
    return await openInbox(o).put(file);
  } catch (error) {
    (o.warn ?? say)(`not put (${messageOf(error)}); nothing else is affected`);
    return { ok: false, error: messageOf(error) };
  }
}

/** The inbox with only these kinds' files listed (#2207: a paused tick takes the finding actions alone). @param {Inbox} box @param {string[]} kinds @returns {Inbox} */
export const ofKinds = (box, kinds) => ({ ...box, list: async (skip) => (await box.list(skip)).filter((n) => kinds.some((k) => n.startsWith(`${k}.`))) });

/** @param {string} dir @param {string} name */
const readClaimed = (dir, name) => JSON.parse(fs.readFileSync(path.join(dir, PROCESSED, name), 'utf8'));

/** @param {string} dir @param {string} kind */
function claimedOf(dir, kind) {
  try {
    return fs
      .readdirSync(path.join(dir, PROCESSED))
      .filter((n) => isInboxName(n) && n.startsWith(`${kind}.`))
      .map((n) => () => readClaimed(dir, n));
  } catch (error) {
    if (missing(error)) return [];
    throw error;
  }
}

/** A listed file, from where the station claimed it to since the list (#2742); one found in neither place throws. @param {Inbox} box @param {string} name */
async function readListed(box, name) {
  const file = await box.read(name);
  if (file !== null) return file;
  if (!box.moves) throw new Error(`${name} was listed in ${box.where} and is gone`);
  return readClaimed(box.where, name);
}

/**
 * The newest valid file of `kind` that `match` keeps, in the inbox or claimed from it; null when there is none. A file that
 * is not JSON is passed over, one that cannot be read throws.
 * @param {{ box: Inbox, kind: string, match: (file: any) => boolean }} o @returns {Promise<any>}
 */
export async function newestResult({ box, kind, match }) {
  const names = (await box.list()).filter((n) => n.startsWith(`${kind}.`));
  const readers = [...names.map((n) => () => readListed(box, n)), ...(box.moves ? claimedOf(box.where, kind) : [])];
  let newest = null;
  for (const read of readers) {
    let file;
    try {
      file = /** @type {any} */ (await read());
    } catch (error) {
      if (error instanceof NotJson || error instanceof SyntaxError) continue;
      throw error;
    }
    if (file?.kind !== kind || !match(file) || validate(file).length) continue;
    if (!newest || file.produced_at > newest.produced_at) newest = file;
  }
  return newest;
}
