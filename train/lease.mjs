#!/usr/bin/env node
// @ts-check
// node rational-trains/train/lease.mjs take|renew --lane <k> --train <T> --car <N> [--ttl-min M] [--cap N|none] | release --train <T>
//   --car <N> [--lane <k>] | show | break --lane <k> [--generation G]
// One object per lane in Cloud Storage (leases.db with RT_GCP_PROJECT=none), every write conditional on its generation:
// a 412 is a lost race, never a win.
// The generation is a string, never parsed (it passes 2^53). The journal records, it never decides.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { config } from '../lib/config.mjs';
import { readSwitch } from '../lib/env-names.mjs';
import { stateRoot } from '../lib/files.mjs';
import { openDatabase } from '../lib/sqlite.mjs';
import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { gcloudToken as journalToken, query, trainEventRow, trainInputsSql } from '../quality/journal.mjs';
import { record } from '../quality/record.mjs';
import { utcMinute } from '../lib/time.mjs';
import { gcloudToken, storageCalls, withToken } from '../lib/gcloud.mjs';
import { googleCloudOff, isDeployment, loadSettings } from '../lib/settings.mjs';
import { clearHeld, heldMark, markHeld } from './queue-held.mjs';

const PREFIX = 'lanes/';
const ADMISSION = 'admission/';
/** Above gate.sh's 90 s bound on lease.mjs, so a killed admission's lock runs out after its holder. */
const LOCK_MS = 120_000;
const LOCK_TRIES = 12;
const LOCK_WAIT_MS = 250;
export const TTL_MIN = Number(loadSettings({ env: {}, root: null, localDir: null }).get('leaseTtlMinutes'));
/** One reading for the gate and the heartbeat; a refused value is a ConfigError, never the default in its place. @param {NodeJS.ProcessEnv} [env] */
export const ttlMsOf = (env = process.env) => Number(loadSettings({ env }).get('leaseTtlMinutes') ?? TTL_MIN) * 60_000;
/** A refused value is a ConfigError: a wrong name would take another deployment's lanes. @param {NodeJS.ProcessEnv} [env] @returns {string | null} */
export const deploymentOf = (env = process.env) => loadSettings({ env }).get('deployment');
const LANE = /^[A-Za-z0-9_-]{1,20}$/;
const GENERATION = /^[0-9]{1,30}$/;
const CAP = /^(none|[1-9][0-9]{0,2})$/;
const ATTEMPTS = 4;
const REAL = 'https://storage.googleapis.com';

/** @typedef {{ lease_id: string, lane: string, train: number, car: number, holder: string, taken_at: string, renewed_at: string, expires_at: string, ttl_s: number, deployment?: string }} Lease */
/** @typedef {{ body: string, generation: string }} Stored */
/** @typedef {{ ok: true, generation: string } | { ok: false, status: number }} Written */
/**
 * @typedef {object} Store
 * @property {(name: string) => Promise<Stored | null>} read
 * @property {(name: string, body: string) => Promise<Written>} create
 * @property {(name: string, body: string, generation: string) => Promise<Written>} replace
 * @property {(name: string, generation: string) => Promise<{ ok: boolean, status: number }>} remove
 * @property {(prefix: string) => Promise<{ name: string, generation: string }[]>} list
 */

/** @param {string | null | undefined} deployment @returns {string | null} */
const checkDeployment = (deployment) => {
  if (deployment == null) return null;
  if (!isDeployment(deployment)) throw new Error(`a deployment is a short name (rational-delivery), not "${String(deployment).slice(0, 80)}"`);
  return deployment;
};

/** The one place a lease's name is built. @param {string} lane @param {string | null} [deployment] */
export const objectName = (lane, deployment = null) => {
  const d = checkDeployment(deployment);
  return d == null ? `${PREFIX}${lane}.json` : `${PREFIX}${d}/${lane}.json`;
};

/** #1581: the one object every admission to a train's lanes takes first. @param {number} train @param {string | null} [deployment] */
export const admissionName = (train, deployment = null) => {
  const d = checkDeployment(deployment);
  return `${ADMISSION}${d == null ? '' : `${d}/`}${Number(train)}.json`;
};

/** Null for a name objectName never builds. @param {string} name @returns {{ lane: string, deployment: string | null } | null} */
export const laneOf = (name) => {
  const rest = name.slice(PREFIX.length);
  const parts = rest.split('/');
  if (parts.length === 1) return { lane: rest.replace(/\.json$/, ''), deployment: null };
  if (parts.length === 2 && isDeployment(parts[0])) return { lane: parts[1].replace(/\.json$/, ''), deployment: parts[0] };
  return null;
};

/** @param {unknown} g */
const generationOf = (g) => {
  if (typeof g !== 'string' || !GENERATION.test(g)) throw new Error(`the store gave no generation as a string of digits (${JSON.stringify(g)})`);
  return g;
};

export const storeBase = (env = process.env) => {
  const u = env.GATE_LEASE_URL ?? '';
  return /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(u) ? u.replace(/\/$/, '') : REAL;
};

export { gcloudToken };

/**
 * A failed precondition is `{ ok: false, status: 412 }`, an answer, never an error.
 * @param {{ bucket?: string, base?: string, token?: () => string, fetchImpl?: typeof fetch, timeoutMs?: number }} [o]
 * @returns {Store}
 */
export function gcsStore({ bucket = config().locksBucket, base = storeBase(), token, fetchImpl = fetch, timeoutMs = 15_000 } = {}) {
  const local = base !== REAL;
  const { call, fail } = storageCalls({ token: local ? () => 'stand-in' : token, fetchImpl, timeoutMs });
  const b = encodeURIComponent(bucket);
  /** @param {string} name @param {string} body @param {string} generation */
  const put = async (name, body, generation) => {
    const res = await call(`${base}/upload/storage/v1/b/${b}/o?uploadType=media&name=${encodeURIComponent(name)}&ifGenerationMatch=${generation}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    if (res.status === 412) return /** @type {Written} */ ({ ok: false, status: 412 });
    if (!res.ok) return fail(res, `writing ${name}`);
    return /** @type {Written} */ ({ ok: true, generation: generationOf((await res.json())?.generation) });
  };
  return {
    async read(name) {
      const res = await call(`${base}/storage/v1/b/${b}/o/${encodeURIComponent(name)}?alt=media`);
      if (res.status === 404) return null;
      if (!res.ok) return fail(res, `reading ${name}`);
      // The generation of THIS body, from the same answer: never a second request that could see another one.
      return { body: await res.text(), generation: generationOf(res.headers.get('x-goog-generation')) };
    },
    create: (name, body) => put(name, body, '0'),
    replace: (name, body, generation) => put(name, body, generationOf(generation)),
    async remove(name, generation) {
      const res = await call(`${base}/storage/v1/b/${b}/o/${encodeURIComponent(name)}?ifGenerationMatch=${generationOf(generation)}`, { method: 'DELETE' });
      if (res.status === 412 || res.status === 404) return { ok: false, status: res.status };
      if (!res.ok) return fail(res, `deleting ${name}`);
      return { ok: true, status: res.status };
    },
    async list(prefix) {
      const res = await call(`${base}/storage/v1/b/${b}/o?prefix=${encodeURIComponent(prefix)}&fields=items(name,generation)`);
      if (!res.ok) return fail(res, `listing ${prefix}`);
      const items = (await res.json())?.items ?? [];
      return items.map((/** @type {any} */ i) => ({ name: String(i.name), generation: generationOf(i.generation) }));
    },
  };
}

/**
 * Machine-wide, as the bucket is; a generation comes from a counter that only grows, so none is ever reused: rt#213
 * @param {{ file: string }} o
 * @returns {Store}
 */
export function localStore({ file }) {
  const db = openDatabase(file);
  db.exec('CREATE TABLE IF NOT EXISTS objects (name TEXT PRIMARY KEY, body TEXT NOT NULL, generation TEXT NOT NULL); CREATE TABLE IF NOT EXISTS counter (n INTEGER NOT NULL); INSERT INTO counter (n) SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM counter);');
  const get = db.prepare('SELECT body, generation FROM objects WHERE name = ?');
  const next = db.prepare('UPDATE counter SET n = n + 1 RETURNING n');
  const set = db.prepare('INSERT INTO objects (name, body, generation) VALUES (?, ?, ?) ON CONFLICT (name) DO UPDATE SET body = excluded.body, generation = excluded.generation');
  const drop = db.prepare('DELETE FROM objects WHERE name = ?');
  const all = db.prepare('SELECT name, generation FROM objects ORDER BY name');
  /** @param {string} name @returns {Stored | null} */
  const current = (name) => {
    const row = /** @type {Stored | undefined} */ (get.get(name));
    return row ? { body: row.body, generation: row.generation } : null;
  };
  /** @template T @param {() => T} fn @returns {T} */
  const write = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };
  /** @param {string} name @param {string} body @param {string | null} generation  null: only while absent @returns {Written} */
  const put = (name, body, generation) =>
    write(() => {
      const cur = current(name);
      if (generation == null ? cur : cur?.generation !== generation) return { ok: false, status: 412 };
      const g = String(/** @type {{ n: number }} */ (next.get()).n);
      set.run(name, body, g);
      return { ok: true, generation: g };
    });
  return {
    read: async (name) => current(name),
    create: async (name, body) => put(name, body, null),
    replace: async (name, body, generation) => put(name, body, generationOf(generation)),
    remove: async (name, generation) =>
      write(() => {
        const cur = current(name);
        if (!cur) return { ok: false, status: 404 };
        if (cur.generation !== generationOf(generation)) return { ok: false, status: 412 };
        drop.run(name);
        return { ok: true, status: 204 };
      }),
    list: async (prefix) => /** @type {{ name: string, generation: string }[]} */ (all.all()).filter((row) => row.name.startsWith(prefix)).map(({ name, generation }) => ({ name, generation })),
  };
}

/** @param {NodeJS.ProcessEnv} [env] */
export const leasesFile = (env = process.env) => path.join(stateRoot(env.HOME?.trim() || os.homedir()), 'leases.db');

/**
 * RT_LEASES_OFF=1 with no stand-in: none; a local GATE_LEASE_URL: the stand-in; Google Cloud off: the SQLite file.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Store | null}
 */
export function storeOf(env = process.env) {
  if (readSwitch('LEASES_OFF', env) === '1' && !env.GATE_LEASE_URL) return null;
  const base = storeBase(env);
  if (base === REAL && googleCloudOff(loadSettings({ env }))) return localStore({ file: leasesFile(env) });
  return gcsStore({ base });
}

/** @param {number} ms */
const iso = (ms) => new Date(ms).toISOString();

/** @param {string} body @returns {Lease | null} */
export function parseLease(body) {
  try {
    const l = JSON.parse(body);
    if (!l || typeof l !== 'object' || !Number.isFinite(Date.parse(l.expires_at)) || !Number.isInteger(Number(l.car)) || !Number.isInteger(Number(l.train))) return null;
    return { ...l, train: Number(l.train), car: Number(l.car), lane: String(l.lane ?? '') };
  } catch {
    return null;
  }
}

/** A lease that cannot be read has. @param {Lease | null} lease @param {number} nowMs */
export const expired = (lease, nowMs) => !lease || !(Date.parse(lease.expires_at) > nowMs);

/** @param {Lease | null} lease @param {{ train: number, car: number }} who */
const ours = (lease, { train, car }) => Boolean(lease) && lease?.train === Number(train) && lease?.car === Number(car);

const holderName = (by = 'gate.sh') => `${os.hostname()} (${by})`;

/** @param {string} at */
export const utc = (at) => utcMinute(at) ?? String(at);

/** @param {Lease | null} lease @param {number} nowMs */
export function describe(lease, nowMs) {
  if (!lease) return 'an object that is no lease (no expiry): taken as expired';
  // Live or not by expired() itself, never by the rounded minutes: 20 s left is live, "in 1 min".
  const ms = Date.parse(lease.expires_at) - nowMs;
  const when = !expired(lease, nowMs) ? `until ${utc(lease.expires_at)} (in ${Math.max(1, Math.round(ms / 60_000))} min)` : `expired at ${utc(lease.expires_at)} (${Math.round(-ms / 60_000)} min ago): it may be taken over`;
  return `car #${lease.car} of train #${lease.train} ${when}, taken ${utc(lease.taken_at)} by ${lease.holder ?? 'someone unnamed'}`;
}

/**
 * A named deployment leads the lease's id, so its journal rows never share a key with another's.
 * @param {{ lane: string, train: number, car: number, holder: string, nowMs: number, ttlMs: number, kept?: Lease | null, deployment?: string | null }} o
 * @returns {Lease}
 */
export function leaseBody({ lane, train, car, holder, nowMs, ttlMs, kept = null, deployment = null }) {
  const d = checkDeployment(deployment);
  /** @type {Lease} */
  const lease = {
    lease_id: kept?.lease_id ?? `${d == null ? '' : `${d}-`}${Number(train)}-${Number(car)}-${lane}-${nowMs}`,
    lane,
    train: Number(train),
    car: Number(car),
    holder,
    taken_at: kept?.taken_at ?? iso(nowMs),
    renewed_at: iso(nowMs),
    expires_at: iso(nowMs + ttlMs),
    ttl_s: Math.round(ttlMs / 1000),
  };
  if (d != null) lease.deployment = d;
  return lease;
}

/** @param {string} lane */
const checkLane = (lane) => {
  if (!LANE.test(String(lane))) throw new Error(`a lane is a short name (1, 2, 3), not "${lane}"`);
  return String(lane);
};

/**
 * @typedef {{ outcome: 'taken' | 'renewed' | 'taken_over', lease: Lease, generation: string, previous?: Lease | null }} Won
 * @typedef {{ outcome: 'held', lease: Lease | null, generation: string | null }} Held
 */

/**
 * The lifecycle under every lease (#951: a lane's, the shared Gemini job's): `body(kept, nowMs)` makes the object, a
 * renewal keeping `kept`; `ours` and `live` judge the one read.
 * @template L
 * @typedef {{ store: Store, name: string, parse: (body: string) => L | null, ours: (held: L) => boolean, body: (kept: L | null, nowMs: number) => L, now?: () => number }} Lifecycle
 */

/**
 * Exactly one of any number of claimants wins; the holder's own is renewed; throws when the store fails.
 * @template L
 * @param {Lifecycle<L> & { live: (held: L | null, nowMs: number) => boolean }} o
 * @returns {Promise<{ outcome: 'taken' | 'renewed' | 'taken_over', lease: L, generation: string, previous?: L | null } | { outcome: 'held', lease: L | null, generation: string | null }>}
 */
export async function claimObject({ store, name, parse, ours: own, live, body, now = Date.now }) {
  /** @type {{ outcome: 'held', lease: L | null, generation: string | null }} */
  let last = { outcome: 'held', lease: null, generation: null };
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const cur = await store.read(name);
    const nowMs = now();
    if (!cur) {
      // Nothing there now: an older reading must not be named as the holder if this create loses too.
      last = { outcome: 'held', lease: null, generation: null };
      const lease = body(null, nowMs);
      const w = await store.create(name, JSON.stringify(lease));
      if (w.ok) return { outcome: 'taken', lease, generation: w.generation };
      continue;
    }
    const held = parse(cur.body);
    last = { outcome: 'held', lease: held, generation: cur.generation };
    if (held && own(held)) {
      const lease = body(held, nowMs);
      const w = await store.replace(name, JSON.stringify(lease), cur.generation);
      if (w.ok) return { outcome: 'renewed', lease, generation: w.generation };
      continue;
    }
    if (live(held, nowMs)) return last;
    const lease = body(null, nowMs);
    const w = await store.replace(name, JSON.stringify(lease), cur.generation);
    if (w.ok) return { outcome: 'taken_over', lease, generation: w.generation, previous: held };
  }
  return last;
}

/**
 * The object and its holder, `miss` set where the asker holds none of it.
 * @template L @param {Omit<Lifecycle<L>, 'body' | 'now'>} o
 * @returns {Promise<{ cur: Stored, held: L, miss: null } | { cur: Stored | null, held: L | null, miss: 'gone' | 'not_ours' }>}
 */
async function ownRead({ store, name, parse, ours: own }) {
  const cur = await store.read(name);
  if (!cur) return { cur, held: null, miss: 'gone' };
  const held = parse(cur.body);
  return held && own(held) ? { cur, held, miss: null } : { cur, held, miss: 'not_ours' };
}

/** The renewal written from `nowMs`, at the generation of the reading `r`. @template L @param {Lifecycle<L>} o @param {{ cur: Stored, held: L }} r @param {number} nowMs */
async function renewFrom(o, r, nowMs) {
  const lease = o.body(r.held, nowMs);
  const w = await o.store.replace(o.name, JSON.stringify(lease), r.cur.generation);
  return w.ok ? { outcome: /** @type {const} */ ('renewed'), lease, generation: w.generation } : { outcome: /** @type {const} */ ('lost'), lease: r.held };
}

/** @template L @param {Lifecycle<L>} o */
export async function renewObject(o) {
  const r = await ownRead(o);
  if (r.miss) return { outcome: r.miss, lease: r.held };
  return renewFrom(o, r, (o.now ?? Date.now)());
}

/** Only the generation read: a lease another holder took over meanwhile is never deleted. @template L @param {Omit<Lifecycle<L>, 'body' | 'now'>} o */
export async function releaseObject(o) {
  const r = await ownRead(o);
  if (r.miss) return { outcome: r.miss, lease: r.held };
  const gone = await o.store.remove(o.name, r.cur.generation);
  return { outcome: gone.ok ? /** @type {const} */ ('released') : gone.status === 404 ? /** @type {const} */ ('gone') : /** @type {const} */ ('lost'), lease: r.held };
}

/** @param {{ store: Store, lane: string, train: number, car: number, deployment?: string | null }} o */
const laneObject = ({ store, lane, train, car, deployment }) => ({ store, name: objectName(checkLane(lane), deployment), parse: parseLease, ours: (/** @type {Lease} */ held) => ours(held, { train, car }) });

/**
 * Exactly one of any number of claimants wins; a car's own lease is renewed; throws when the store fails (the gate's WAIT).
 * @param {{ store: Store, lane: string, train: number, car: number, ttlMs?: number, now?: () => number, holder?: string, deployment?: string | null }} o
 * @returns {Promise<Won | Held>}
 */
export async function take({ store, lane, train, car, ttlMs = ttlMsOf(), now = Date.now, holder = holderName(), deployment = deploymentOf() }) {
  const body = (/** @type {Lease | null} */ kept, /** @type {number} */ nowMs) => leaseBody({ lane, train, car, holder, nowMs, ttlMs, kept, deployment });
  return claimObject({ ...laneObject({ store, lane, train, car, deployment }), live: (held, nowMs) => !expired(held, nowMs), body, now });
}

/**
 * An expired lease comes back only through admission, against the train's cap; without `cap` it is not renewed (#1581).
 * Expiry is judged on the reading and the moment the renewal is written from, so none crosses it unadmitted.
 * @param {{ store: Store, lane: string, train: number, car: number, ttlMs?: number, now?: () => number, holder?: string, deployment?: string | null, cap?: () => Promise<number | null>, keep?: Set<string> }} o
 */
export async function renew({ store, lane, train, car, ttlMs = ttlMsOf(), now = Date.now, holder = holderName('heartbeat'), deployment = deploymentOf(), cap = undefined, keep = undefined }) {
  const o = laneObject({ store, lane, train, car, deployment });
  const r = await ownRead(o);
  if (r.miss) return { outcome: r.miss, lease: r.held };
  const nowMs = now();
  if (expired(r.held, nowMs)) {
    if (!cap) return { outcome: /** @type {const} */ ('expired'), lease: r.held };
    return admit({ store, lane, train, car, cap: await cap(), ttlMs, now, holder, deployment, keep });
  }
  return renewFrom({ ...o, body: (kept, ms) => leaseBody({ lane, train, car, holder, nowMs: ms, ttlMs, kept, deployment }) }, r, nowMs);
}

/** The `lanes` input, else a go box recorded before it (`go:Lanes: 2`); null is no cap (#1581). @param {Map<string, string>} inputs */
export function capOf(inputs) {
  const said = inputs.get('lanes');
  if (said != null) return /^[1-9][0-9]*$/.test(said) ? Number(said) : null;
  for (const [input, value] of inputs) {
    const m = /^go:Lanes\s*:\s*([1-9][0-9]*)\b/i.exec(input);
    if (m && value === 'ticked') return Number(m[1]);
  }
  return null;
}

/** @typedef {(sql: import('../quality/journal.mjs').Sql) => Promise<Record<string, any>[]>} Ask */

/** A train's newest input values; throws when the journal cannot be read. @param {number} train @param {{ ask?: Ask }} [o] */
export async function trainInputs(train, { ask = (sql) => withToken(journalToken, (t) => query(sql, { token: t, from: 'write' })) } = {}) {
  const rows = await ask(trainInputsSql([train]));
  return new Map(rows.filter((r) => Number(r.train_issue) === train).map((r) => [String(r.input), String(r.value)]));
}

/** @param {number} train @param {{ ask?: Ask }} [o] */
const laneCap = async (train, o) => capOf(await trainInputs(train, o));

/** @param {{ train: number, cap: number, held: { lane: string, lease: Lease }[] }} o */
export const fullReason = ({ train, cap, held }) =>
  `lanes: train #${train}'s cap of ${cap} lane${cap === 1 ? '' : 's'} is full (${held.map((h) => `lane ${h.lane}: car #${h.lease.car}`).join(', ')}); run the gate again once one is free`;

/**
 * The train's live leases on every lane but `lane`. An expired one is deleted at the generation read, so a renewal racing
 * it loses its write; one renewed first is counted. An expired one in `keep` (the heartbeat's cars still running, as
 * `lane#car`) is counted and never deleted: that heartbeat renews it next, through its own admission.
 * @param {{ store: Store, train: number, lane: string, deployment: string | null, nowMs: number, keep?: Set<string> }} o
 */
async function occupancy({ store, train, lane, deployment, nowMs, keep = new Set() }) {
  /** @type {{ lane: string, lease: Lease }[]} */
  const held = [];
  /** @type {Lease[]} */
  const gone = [];
  for (const l of await leases({ store })) {
    if (l.deployment !== deployment || !l.lease || l.lease.train !== Number(train) || l.lane === lane) continue;
    if (!expired(l.lease, nowMs) || keep.has(`${l.lane}#${l.lease.car}`)) {
      held.push({ lane: l.lane, lease: l.lease });
      continue;
    }
    const name = objectName(l.lane, deployment);
    if ((await store.remove(name, l.generation)).ok) {
      gone.push(l.lease);
      continue;
    }
    const again = await store.read(name);
    const lease = again ? parseLease(again.body) : null;
    if (lease && lease.train === Number(train) && !expired(lease, nowMs)) held.push({ lane: l.lane, lease });
  }
  return { held, gone };
}

/**
 * @typedef {{ outcome: 'full', held: { lane: string, lease: Lease }[], cap: number, lease?: undefined }} Full
 * @typedef {{ outcome: 'busy', lease: Lease | null }} Busy
 * @typedef {(Won | Held | Full | Busy) & { gone?: Lease[] }} Admitted
 */

/**
 * #1581: the cap checked and the lane taken as one serialized step per deployment and train, in either store: the
 * train's admission object first (create-if-absent, as a lane), then the count, then take. A car's own live lease is
 * reused without counting a slot; `cap` null counts nothing.
 * @param {{ store: Store, lane: string, train: number, car: number, cap: number | null, ttlMs?: number, now?: () => number, holder?: string, deployment?: string | null, pause?: (ms: number) => Promise<unknown>, keep?: Set<string> }} o
 * @returns {Promise<Admitted>}
 */
export async function admit({ store, lane, train, car, cap, ttlMs = ttlMsOf(), now = Date.now, holder = holderName(), deployment = deploymentOf(), pause = (ms) => new Promise((r) => setTimeout(r, ms)), keep = undefined }) {
  const name = admissionName(train, deployment);
  const body = (/** @type {Lease | null} */ _kept, /** @type {number} */ nowMs) => leaseBody({ lane: checkLane(lane), train, car, holder, nowMs, ttlMs: LOCK_MS, deployment });
  for (let attempt = 1; ; attempt += 1) {
    const lock = await claimObject({ store, name, parse: parseLease, ours: () => false, live: (held, nowMs) => !expired(held, nowMs), body, now });
    if (lock.outcome !== 'held') {
      try {
        return await admitted({ store, lane, train, car, cap, ttlMs, now, holder, deployment, keep, lock: { name, generation: lock.generation } });
      } finally {
        await store.remove(name, lock.generation).catch(() => null);
      }
    }
    if (attempt >= LOCK_TRIES) return { outcome: 'busy', lease: lock.lease };
    await pause(LOCK_WAIT_MS);
  }
}

/**
 * The lane written once, at the generation the admission read and judged: one that moved meanwhile (a successor's
 * renewal, another claimant) is never written over, and nothing is retried under the lock.
 * @param {{ store: Store, name: string, cur: Stored | null, mine: Lease | null, own: boolean, lane: string, train: number, car: number, ttlMs: number, now: () => number, holder: string, deployment: string | null }} o
 * @returns {Promise<Won | Held | Busy>}
 */
async function claimAt({ store, name, cur, mine, own, lane, train, car, ttlMs, now, holder, deployment }) {
  const nowMs = now();
  if (cur && !own && !expired(mine, nowMs)) return { outcome: 'held', lease: mine, generation: cur.generation };
  const lease = leaseBody({ lane, train, car, holder, nowMs, ttlMs, kept: own ? mine : null, deployment });
  const text = JSON.stringify(lease);
  const w = cur ? await store.replace(name, text, cur.generation) : await store.create(name, text);
  if (w.ok && !cur) return { outcome: 'taken', lease, generation: w.generation };
  if (w.ok) return own ? { outcome: 'renewed', lease, generation: w.generation } : { outcome: 'taken_over', lease, generation: w.generation, previous: mine };
  const again = await store.read(name);
  const there = again ? parseLease(again.body) : null;
  if (again && !ours(there, { train, car }) && !expired(there, now())) return { outcome: 'held', lease: there, generation: again.generation };
  return { outcome: 'busy', lease: null };
}

/**
 * A lane taken after the lock was lost (outlived, taken over), or with the lock unreadable, is given back at the
 * generation this admission wrote, never at whatever the lane holds by then: another admission may have counted without it.
 * @param {{ store: Store, lane: string, train: number, car: number, cap: number | null, ttlMs: number, now: () => number, holder: string, deployment: string | null, lock: { name: string, generation: string }, keep?: Set<string> }} o
 * @returns {Promise<Admitted>}
 */
async function admitted({ store, lane, train, car, cap, ttlMs, now, holder, deployment, lock, keep }) {
  const nowMs = now();
  const name = objectName(checkLane(lane), deployment);
  const cur = await store.read(name);
  const mine = cur ? parseLease(cur.body) : null;
  const own = ours(mine, { train, car });
  const reused = own && !expired(mine, nowMs);
  const { held, gone } = reused ? { held: [], gone: [] } : await occupancy({ store, train, lane, deployment, nowMs, keep });
  if (cap != null && !reused && held.length >= cap) return { outcome: 'full', held, cap, gone };
  const r = await claimAt({ store, name, cur, mine, own, lane, train, car, ttlMs, now, holder, deployment });
  if (reused || r.outcome === 'held' || r.outcome === 'busy') return { ...r, gone };
  const giveBack = () => store.remove(name, r.generation).catch(() => null);
  let kept;
  try {
    kept = (await store.read(lock.name))?.generation === lock.generation;
  } catch (error) {
    await giveBack();
    throw error;
  }
  if (kept) return { ...r, gone };
  await giveBack();
  return { outcome: 'busy', lease: null, gone };
}

/** @param {{ store: Store, lane: string, train: number, car: number, deployment?: string | null }} o */
export async function release({ store, lane, train, car, deployment = deploymentOf() }) {
  return releaseObject(laneObject({ store, lane, train, car, deployment }));
}

/** #1873: at the generation the beat read, so a renewal since (its fix, its next queue run) is never deleted. @param {Store} store @param {string} name @param {string} generation @param {Lease} lease */
async function releaseRead(store, name, generation, lease) {
  const gone = await store.remove(name, generation);
  return { outcome: gone.ok ? /** @type {const} */ ('released') : gone.status === 404 ? /** @type {const} */ ('gone') : /** @type {const} */ ('lost'), lease };
}

/**
 * A Done car's lease given back, and the beat's line for it. A parked car's (#1981) only as the beat read it: the lane
 * taken again since, for a fix, is kept.
 * @param {{ store: Store, lane: string, lease: Lease, generation: string, deployment: string | null, waiting: string | null }} o
 */
async function giveBack({ store, lane, lease, generation, deployment, waiting }) {
  const o = laneObject({ store, lane, train: lease.train, car: lease.car, deployment });
  const r = await (waiting ? releaseRead(store, o.name, generation, lease) : releaseObject(o));
  const said = waiting ?? 'is Done';
  return { r, line: `lane ${lane}: ${r.outcome === 'released' ? `released (car #${lease.car} ${said})` : `car #${lease.car} ${said}, and its lease was ${r.outcome.replace('_', ' ')}`}` };
}

/** A person's step, whoever holds it. @param {{ store: Store, lane: string, generation?: string | null, deployment?: string | null }} o */
export async function breakLease({ store, lane, generation = null, deployment = deploymentOf() }) {
  const name = objectName(checkLane(lane), deployment);
  const cur = await store.read(name);
  if (!cur) return { outcome: /** @type {const} */ ('gone'), lease: null, generation: null };
  const held = parseLease(cur.body);
  if (generation != null && generationOf(generation) !== cur.generation) return { outcome: /** @type {const} */ ('changed'), lease: held, generation: cur.generation };
  const r = await store.remove(name, cur.generation);
  return { outcome: r.ok ? /** @type {const} */ ('broken') : /** @type {const} */ ('changed'), lease: held, generation: cur.generation };
}

/** @param {{ store: Store }} o @returns {Promise<{ lane: string, deployment: string | null, lease: Lease | null, generation: string }[]>} */
export async function leases({ store }) {
  const out = [];
  for (const item of await store.list(PREFIX)) {
    const where = laneOf(item.name);
    if (!where) continue;
    const cur = await store.read(item.name);
    if (!cur) continue;
    out.push({ lane: where.lane, deployment: where.deployment, lease: parseLease(cur.body), generation: cur.generation });
  }
  return out;
}

/**
 * The Done cars holding a lease read again by `fresh` (#2107): a stale copy's Done never gives back a reopened car's lane,
 * and an unread one keeps it.
 * @param {{ lease: Lease | null }[]} mine @param {Record<string, string> | null} statuses @param {((cars: number[]) => Promise<Record<string, string>>) | null} fresh
 */
async function confirmDone(mine, statuses, fresh) {
  const cars = statuses && fresh ? mine.flatMap((l) => (l.lease && statuses[String(l.lease.car)] === 'Done' ? [l.lease.car] : [])) : [];
  if (!cars.length) return statuses;
  const read = await fresh?.(cars).catch(() => Object.fromEntries(cars.map((c) => [String(c), 'unread'])));
  return { ...statuses, ...read };
}

/** @param {Awaited<ReturnType<typeof renew>>} r @param {Lease} lease */
function renewedLine(r, lease) {
  if (r.outcome === 'renewed' && r.lease) return `renewed for car #${lease.car} until ${utc(r.lease.expires_at)}`;
  if (r.outcome === 'full') return `car #${lease.car}'s lease expired, and train #${lease.train}'s cap of ${r.cap} is full: not taken again`;
  if (r.outcome === 'busy') return `car #${lease.car}'s lease expired, and another admission was under way: tried again at the next beat`;
  return `car #${lease.car}'s lease was ${r.outcome.replace('_', ' ')}`;
}

/** The expired leases an admission deleted. @param {Awaited<ReturnType<typeof renew>>} r @returns {Lease[]} */
const goneOf = (r) => ('gone' in r && r.gone) || [];

/**
 * With no statuses nothing is released; other trains' and deployments' leases are never touched. A parked car's lease
 * (#1981, `parkedOf`: each car and when it parked, read only with a lease to judge; unread, none) is released as a Done
 * car's, never renewed.
 * @param {{ store: Store, train: number, statuses: Record<string, string> | null, ttlMs?: number, now?: () => number, deployment?: string | null, cap?: () => Promise<number | null>,
 *   parkedOf?: () => Promise<Map<number, string | null>>, heldOf?: () => Promise<Map<number, string>>, fresh?: ((cars: number[]) => Promise<Record<string, string>>) | null }} o
 */
export async function syncLeases({ store, train, statuses: read, ttlMs = undefined, now = Date.now, deployment = deploymentOf(), cap = undefined, parkedOf = async () => new Map(), heldOf = async () => new Map(), fresh = null }) {
  // The TTL is read lane by lane, inside its own try: a refused configuration never costs a Done car's release.
  const lines = [];
  /** @type {Lease[]} */
  const released = [];
  /** @type {{ lease: Lease, car: number }[]} */
  const expiredBy = [];
  const mine = (await leases({ store })).filter((l) => l.deployment === deployment && l.lease && l.lease.train === Number(train));
  const statuses = await confirmDone(mine, read, fresh);
  const parked = mine.length ? await parkedOf().catch(() => new Map()) : new Map();
  const queued = await heldOf().catch(() => new Map());
  // #2362: each hold on its own; a lease taken after one hold (#1981, #1873) is a fix's against it alone.
  const holds = (/** @type {Map<number, string | null>} */ map, /** @type {Lease} */ lease) => map.has(lease.car) && !(Date.parse(lease.taken_at) > Date.parse(String(map.get(lease.car))));
  const waits = (/** @type {Lease} */ lease) => statuses?.[String(lease.car)] !== 'Done' && (holds(parked, lease) || holds(queued, lease));
  const waiting = (/** @type {Lease} */ lease) => (!waits(lease) ? null : holds(parked, lease) ? "waits for the owner's merge" : 'is held at the release queue');
  const isDone = (/** @type {Lease} */ lease) => (statuses != null && statuses[String(lease.car)] === 'Done') || waits(lease);
  // The cars this beat renews: one's admission never deletes another's expired lease before its own turn (#1581).
  const keep = new Set(mine.filter((l) => l.lease && !isDone(l.lease)).map((l) => `${l.lane}#${l.lease?.car}`));
  for (const { lane, lease, generation } of mine) {
    if (!lease) continue;
    // A failure on one lane is its own line, and never loses what was done to another.
    try {
      if (isDone(lease)) {
        const { r, line } = await giveBack({ store, lane, lease, generation, deployment, waiting: waiting(lease) });
        if (r.outcome === 'released') released.push(lease);
        lines.push(line);
      } else {
        const r = await renew({ store, lane, train: lease.train, car: lease.car, ttlMs: ttlMs ?? ttlMsOf(), now, deployment, cap, keep });
        expiredBy.push(...goneOf(r).map((l) => ({ lease: l, car: lease.car })));
        lines.push(`lane ${lane}: ${renewedLine(r, lease)}`);
      }
    } catch (error) {
      lines.push(`lane ${lane}: car #${lease.car}'s lease not reached (${String(/** @type {any} */ (error)?.message ?? error).split('\n')[0].slice(0, 160)})`);
    }
  }
  return { lines, released, expired: expiredBy };
}

/** @param {{ store: Store, train: number, car: number, deployment?: string | null }} o */
export async function releaseCar({ store, train, car, deployment = deploymentOf() }) {
  /** @type {{ lane: string, outcome: string, lease: Lease | null }[]} */
  const out = [];
  for (const { lane, deployment: of, lease } of await leases({ store })) {
    if (of !== deployment || !lease || !ours(lease, { train, car })) continue;
    // A failure on one lane is that lane's outcome: the lanes released before it keep their rows.
    try {
      const r = await release({ store, lane, train, car, deployment });
      out.push({ lane, outcome: r.outcome, lease: r.lease });
    } catch (error) {
      out.push({ lane, outcome: `not reached (${String(/** @type {any} */ (error)?.message ?? error).split('\n')[0].slice(0, 160)})`, lease });
    }
  }
  return out;
}

/**
 * The key is the lease's id, so a retried write is one event.
 * @param {{ stage: 'lease_taken' | 'lease_released' | 'lease_expired', lease: Lease, ts?: string, detail?: string | null, source: string }} o
 */
export const leaseEventRow = ({ stage, lease, ts = new Date().toISOString(), detail = null, source }) =>
  trainEventRow({ train: lease.train, stage, key: lease.lease_id, ts, carIssue: lease.car, lane: lease.lane, detail, source });

/** @param {number} train @param {number} car */
const expiredDetail = (train, car) => `left out of train #${train}'s count by car #${car}`;

/** Never throws, and decides nothing. @param {Record<string, any>[]} rows @param {{ write?: typeof record }} [o] */
async function recordLease(rows, { write = record } = {}) {
  try {
    return await write({ train_events: rows });
  } catch (error) {
    process.stderr.write(`== lease: the journal row was not written (${String(/** @type {any} */ (error)?.message ?? error).slice(0, 200)}); the lease stands\n`);
    return { ok: false };
  }
}

const defaultStore = storeOf;

/**
 * `parked`: the cars whose merge waits for the owner (#1981); `held`: the cars held at the queue past a beat (#1873); one
 * not read frees no lane, and fails nothing.
 * @param {{ train: number, statuses: Record<string, string> | null, store?: Store | null, write?: typeof recordLease, now?: () => number, cap?: () => Promise<number | null>, parked?: () => Promise<Map<number, string | null>>,
 *   held?: () => Promise<Map<number, string>>, fresh?: ((cars: number[]) => Promise<Record<string, string>>) | null }} o
 */
export async function heartbeatLeases({ train, statuses, store = defaultStore(), write = recordLease, now = Date.now, cap = () => laneCap(Number(train)), parked = async () => new Map(), held = async () => new Map(), fresh = null }) {
  if (!store) return [];
  const { lines, released, expired: left } = await syncLeases({ store, train, statuses, now, cap, parkedOf: parked, heldOf: held, fresh });
  if (released.length) await write(released.map((lease) => leaseEventRow({ stage: 'lease_released', lease, source: 'heartbeat' })));
  if (left.length) await write(left.map(({ lease, car }) => leaseEventRow({ stage: 'lease_expired', lease, detail: expiredDetail(train, car), source: 'heartbeat' })));
  return lines;
}

/**
 * Never throws; `reason` names a release before the car's end, as a parked car's (#1981).
 * @param {{ train: number | null, car: number | null, store?: Store | null, write?: typeof recordLease, reason?: string | null }} o @returns {Promise<string[]>}
 */
export async function carEndLeases({ train, car, store, write = recordLease, reason = null }) {
  if (store === null || !(Number(train) > 0) || !(Number(car) > 0)) return [];
  try {
    const s = store ?? defaultStore();
    if (!s) return [];
    const done = await releaseCar({ store: s, train: Number(train), car: Number(car) });
    const rows = done.filter((d) => d.outcome === 'released' && d.lease).map((d) => leaseEventRow({ stage: 'lease_released', lease: /** @type {Lease} */ (d.lease), detail: reason, source: reason ? 'release queue' : 'car end' }));
    if (rows.length) await write(rows);
    return done.map((d) => `lane ${d.lane}: ${d.outcome === 'released' ? `released ${reason ?? `at car #${car}'s end`}` : `car #${car}'s lease was ${d.outcome.replace('_', ' ')}`}`);
  } catch (error) {
    return [`not released (${String(/** @type {any} */ (error)?.message ?? error).split('\n')[0].slice(0, 200)}): it runs out by itself, or the heartbeat releases it`];
  }
}

const firstOf = (/** @type {unknown} */ error) => String(/** @type {any} */ (error)?.message ?? error).split('\n')[0].slice(0, 160);

const NO_LANES = Object.freeze({ start: async (/** @type {any} */ _o) => {}, stop: async (/** @type {any} */ _o) => {} });
/** @param {ReturnType<typeof queueLanes> | null | undefined} lanes */
export const lanesOf = (lanes) => lanes ?? NO_LANES;

const startStop = (/** @type {string} */ text) => Object.assign(new Error(text), { step: 'start' });

/**
 * A refusal throws, step "start".
 * @param {{ store: Store, lane: string, train: number, car: number, cap: (train: number) => Promise<number | null>, now: () => number, deployment: string | null, write: typeof recordLease }} o
 * @returns {Promise<{ r: Won, lane: string }>}
 */
async function readmit({ store, lane: marked, train, car, cap, now, deployment, write }) {
  let r;
  let lane = marked;
  try {
    const limit = await cap(train);
    const once = (/** @type {string} */ k) => admit({ store, lane: k, train, car, cap: limit, now, holder: holderName('release queue'), deployment });
    r = await once(lane);
    // Its lane given to another car meanwhile: a lane of its own, counted against the same cap.
    if (r.outcome === 'held') r = await once((lane = `q${car}`));
  } catch (error) {
    throw startStop(`lanes: car #${car} was held at the queue, and its lane ${lane} could not be taken again (${firstOf(error)}): run the queue again`);
  }
  if (r.gone?.length) await write(r.gone.map((lease) => leaseEventRow({ stage: 'lease_expired', lease, detail: expiredDetail(train, car), source: 'release queue' })));
  if (r.outcome === 'full') throw startStop(`lanes: car #${car} was held at the queue and its lane freed; ${fullReason({ train, cap: r.cap, held: r.held }).replace(/^lanes: /, '').replace('run the gate again', 'run the queue again')}`);
  if (r.outcome === 'busy' || r.outcome === 'held') throw startStop(`lanes: car #${car} was held at the queue, and lane ${lane} is ${r.outcome === 'busy' ? 'being admitted by another gate' : `held by car #${r.lease?.car ?? '?'}`}: run the queue again in a minute`);
  return { r, lane };
}

/**
 * #2167: a car the tripwire holds waits for the owner, never for a fix: its lane is freed now, not after a beat; the mark
 * stays, so its next queue run takes a lane again through the cap. A lease not freed is the beat's, as any held car's.
 * @param {{ store: Store, train: number, car: number, deployment: string | null, write: typeof recordLease, log: (line: string) => void }} o
 */
async function freedAtOnce({ store, train, car, deployment, write, log }) {
  const done = await releaseCar({ store, train, car, deployment }).catch((error) => (log(`== lease: car #${car} is held by the tripwire, and its lane was not freed now (${firstOf(error)}): the heartbeat frees it after one beat (#1873)`), null));
  if (!done) return;
  const freed = done.filter((d) => d.outcome === 'released' && d.lease);
  if (freed.length) await write(freed.map((d) => leaseEventRow({ stage: 'lease_released', lease: /** @type {Lease} */ (d.lease), detail: `as car #${car} is held by the tripwire for the owner`, source: 'release queue' })));
  const lanes = freed.map((d) => `lane ${d.lane}`).join(', ');
  log(`== lease: car #${car} is held by the tripwire for the owner: ${lanes ? `${lanes} freed now` : 'it held no lane'}, its touches still hold an overlapping car, and its next queue run takes a lane again through the lane cap (#2167)`);
}

/**
 * #1873: `stop` never throws; a refused `start` keeps the mark.
 * @param {{ store?: Store | null, cap?: (train: number) => Promise<number | null>, dir?: string, now?: () => number, write?: typeof recordLease, deployment?: () => string | null }} [o]
 */
export function queueLanes({ store: given = undefined, cap = (train) => laneCap(train), dir = undefined, now = Date.now, write = recordLease, deployment = () => deploymentOf() } = {}) {
  /** @type {Store | null | undefined} */
  let made = given;
  const storeNow = () => (made === undefined ? (made = defaultStore()) : made);
  /** @type {Map<number, string>} */
  const kept = new Map();
  return {
    /** @param {{ train: number, car: number, log: (line: string) => void, dryRun?: boolean }} o */
    async start({ train, car, log, dryRun = false }) {
      const store = dryRun ? null : storeNow();
      const mark = store ? heldMark({ train, car, dir }) : null;
      if (!store || !mark) return;
      if (!mark.lane) return void clearHeld({ train, car, dir });
      const { r, lane } = await readmit({ store, lane: mark.lane, train, car, cap, now, deployment: deployment(), write });
      clearHeld({ train, car, dir });
      if (r.outcome === 'renewed') kept.set(car, mark.since);
      else await write([leaseEventRow({ stage: 'lease_taken', lease: r.lease, ts: r.lease.taken_at, detail: 'taken again for its queue run (#1873)', source: 'release queue' })]);
      log(`== lease: lane ${lane} ${r.outcome === 'renewed' ? 'still' : 'taken again'} for car #${car}, through the lane cap, before its queue run (#1873)`);
    },
    /** @param {{ train: number, car: number | null, pr: number, log: (line: string) => void, dryRun?: boolean, error?: any }} o */
    async stop({ train, car, pr, log, dryRun = false, error: stopped = null }) {
      if (dryRun || stopped?.merged || !car) return;
      try {
        const store = storeNow();
        if (!store) return;
        const own = (await leases({ store })).find((l) => l.deployment === deployment() && ours(l.lease, { train, car }));
        const was = heldMark({ train, car, dir });
        // A lease this run only renewed keeps the hold's first time, so a retry never postpones the lane's release.
        const since = kept.get(car) ?? was?.since ?? new Date(now()).toISOString();
        const lane = own?.lane ?? was?.lane ?? null;
        markHeld({ train, car, lane, pr, dir, since });
        if (stopped?.tripwire) return void (await freedAtOnce({ store, train, car, deployment: deployment(), write, log }));
        log(`== lease: car #${car} is held at the queue: the heartbeat frees ${lane ? `lane ${lane}` : 'its lane'} after one beat, and the gate's lease or its next queue run takes it again through the lane cap (#1873)`);
      } catch (error) {
        log(`== lease: car #${car}'s hold was not marked (${firstOf(error)}): its lane stays held until it is Done`);
      }
    },
  };
}

/** @param {string} line */
const say = (line) => process.stdout.write(`lease: ${line}\n`);

/** @param {string | undefined} command @param {{ generation?: string, cap?: string }} a */
const valuesOk = (command, a) => (a.generation === undefined || GENERATION.test(a.generation)) && (a.cap === undefined || (command === 'take' && CAP.test(a.cap)));

/**
 * With `cap` (`--cap N|none`), the admission (#1581): null for its refusal, said as a `WAIT: ` line; the expired leases it
 * left out are journal rows.
 * @param {{ store: Store, lane: string, train: number, car: number, cap: string | undefined, ttlMs: number, now: () => number, deployment: string | null, keep: (v: object) => void }} o
 * @returns {Promise<Won | Held | null>}
 */
async function gateTake({ store, lane, train, car, cap, ttlMs, now, deployment, keep }) {
  const r = cap === undefined ? await take({ store, lane, train, car, ttlMs, now, deployment }) : await admit({ store, lane, train, car, cap: cap === 'none' ? null : Number(cap), ttlMs, now, deployment });
  keep(r);
  if ('gone' in r && r.gone?.length) await recordLease(r.gone.map((lease) => leaseEventRow({ stage: 'lease_expired', lease, detail: expiredDetail(train, car), source: 'lease' })));
  if (r.outcome === 'full') say(`WAIT: ${fullReason({ train, cap: r.cap, held: r.held })}`);
  else if (r.outcome === 'busy') say(`WAIT: lanes: another gate is admitting a car of train #${train}; run the gate again in a minute`);
  else return r;
  return null;
}

/** #1873: a fix's lane taken, the car's queue hold is over. Never throws. @param {{ store: Store, lane: string, train: number, car: number, deployment: string | null }} o */
async function heldCleared({ store, lane, train, car, deployment }) {
  try {
    const mark = clearHeld({ train, car });
    if (!mark) return;
    say(`car #${car} was held at the release queue: its fix starts on this lane, and the old hold frees it no more (#1873)`);
    if (!mark.lane || mark.lane === lane) return;
    const old = await release({ store, lane: mark.lane, train, car, deployment });
    if (old.outcome !== 'released' || !old.lease) return;
    say(`lane ${mark.lane}: released, car #${car} goes on in lane ${lane}`);
    await recordLease([leaseEventRow({ stage: 'lease_released', lease: old.lease, detail: `its fix took lane ${lane}`, source: 'lease' })]);
  } catch (error) {
    say(`car #${car}'s queue hold was not cleared (${firstOf(error)}): a beat may free a lease it renewed, and the gate takes the lane again`);
  }
}

/** @param {string[]} argv @param {{ store?: Store, now?: () => number }} [o] */
export async function main(argv, { store, now = Date.now } = {}) {
  const usage = () => {
    process.stderr.write('usage: lease.mjs take|renew --lane <k> --train <T> --car <N> [--ttl-min M] [--state <file>] [--cap N|none, take only]\n       lease.mjs release --train <T> --car <N> [--lane <k>]\n       lease.mjs show\n       lease.mjs break --lane <k> [--generation G]\n');
    return 64;
  };
  const [command, ...rest] = argv;
  let a;
  try {
    ({ values: a } = parseArgs({ args: rest, options: { lane: { type: 'string' }, train: { type: 'string' }, car: { type: 'string' }, 'ttl-min': { type: 'string' }, state: { type: 'string' }, generation: { type: 'string' }, cap: { type: 'string' } } }));
  } catch {
    return usage();
  }
  const train = Number(a.train);
  const car = Number(a.car);
  // The TTL is read only for take and renew: a refused configuration must not stop `release`, `show` or `break`.
  const ttlMin = a['ttl-min'] === undefined ? null : Number(a['ttl-min']);
  const needsCar = ['take', 'renew', 'release'].includes(String(command));
  if (needsCar && !(Number.isInteger(train) && train > 0 && Number.isInteger(car) && car > 0)) return usage();
  if (['take', 'renew', 'break'].includes(String(command)) && !(a.lane && LANE.test(a.lane))) return usage();
  if (a.lane !== undefined && !LANE.test(a.lane)) return usage();
  if (ttlMin !== null && !(ttlMin > 0 && ttlMin <= 24 * 60)) return usage();
  if (!valuesOk(command, a)) return usage();
  if (!['take', 'renew', 'release', 'show', 'break'].includes(String(command))) return usage();
  const ttlMsNow = () => (ttlMin === null ? ttlMsOf() : ttlMin * 60_000);
  /** @param {object} v */
  const keep = (v) => {
    if (a.state) fs.writeFileSync(a.state, JSON.stringify(v));
  };
  try {
    const s = store ?? storeOf() ?? gcsStore({ base: storeBase() });
    const deployment = command === 'show' ? null : deploymentOf();
    if (command === 'take') {
      const r = await gateTake({ store: s, lane: /** @type {string} */ (a.lane), train, car, cap: a.cap, ttlMs: ttlMsNow(), now, deployment, keep });
      if (!r) return 2;
      if (r.outcome === 'held') {
        say(`lane ${a.lane} is held by ${r.generation ? describe(r.lease, now()) : `another claimant: the race was lost ${ATTEMPTS} times in a row`}`);
        return 2;
      }
      await heldCleared({ store: s, lane: /** @type {string} */ (a.lane), train, car, deployment });
      const words = { taken: 'taken', renewed: 'renewed (this car already held it)', taken_over: 'taken over from an expired lease' }[r.outcome];
      if (r.outcome === 'taken_over') say(`lane ${a.lane}: the lease of ${describe(r.previous ?? null, now())}`);
      say(`lane ${a.lane} ${words} for car #${car} of train #${train} until ${utc(r.lease.expires_at)} (generation ${r.generation})`);
      const rows = [];
      if (r.outcome !== 'renewed') rows.push(leaseEventRow({ stage: 'lease_taken', lease: r.lease, ts: r.lease.taken_at, detail: r.outcome === 'taken_over' ? `taken over from car #${r.previous?.car ?? '?'}` : null, source: 'lease' }));
      if (r.outcome === 'taken_over' && r.previous?.lease_id) rows.push(leaseEventRow({ stage: 'lease_expired', lease: r.previous, ts: r.lease.taken_at, detail: `taken over by car #${car}`, source: 'lease' }));
      if (rows.length) await recordLease(rows);
      return 0;
    }
    if (command === 'renew') {
      const r = await renew({ store: s, lane: /** @type {string} */ (a.lane), train, car, ttlMs: ttlMsNow(), now, holder: holderName('lease.mjs renew'), deployment });
      say(r.outcome === 'renewed' && r.lease ? `lane ${a.lane} renewed for car #${car} until ${utc(r.lease.expires_at)}` : `lane ${a.lane}: not renewed (${r.outcome.replace('_', ' ')}${r.lease ? `: ${describe(r.lease, now())}` : ''})`);
      return r.outcome === 'renewed' ? 0 : 2;
    }
    if (command === 'release') {
      const done = a.lane ? [{ lane: a.lane, ...(await release({ store: s, lane: a.lane, train, car, deployment })) }] : await releaseCar({ store: s, train, car, deployment });
      if (!done.length) say(`car #${car} of train #${train} holds no lane`);
      for (const d of done) say(`lane ${d.lane}: ${d.outcome === 'released' ? `released (car #${car})` : `not released (${d.outcome.replace('_', ' ')})`}`);
      const rows = done.filter((d) => d.outcome === 'released' && d.lease).map((d) => leaseEventRow({ stage: 'lease_released', lease: /** @type {Lease} */ (d.lease), source: 'lease' }));
      if (rows.length) await recordLease(rows);
      return 0;
    }
    if (command === 'show') {
      const all = await leases({ store: s });
      if (!all.length) say('no lane is held');
      for (const l of all) say(`lane ${l.lane}${l.deployment == null ? '' : ` (deployment ${l.deployment})`}: ${describe(l.lease, now())} (generation ${l.generation})`);
      return 0;
    }
    const r = await breakLease({ store: s, lane: /** @type {string} */ (a.lane), generation: a.generation ?? null, deployment });
    if (r.outcome === 'gone') say(`lane ${a.lane} is not held: nothing to break`);
    else if (r.outcome === 'changed') say(`lane ${a.lane} changed since it was read (generation now ${r.generation}): nothing broken; read it again with show`);
    else {
      say(`lane ${a.lane} broken by hand: it was ${describe(r.lease, now())} (generation ${r.generation})`);
      if (r.lease?.lease_id) await recordLease([leaseEventRow({ stage: 'lease_released', lease: r.lease, detail: 'broken by hand', source: 'lease break' })]);
    }
    return r.outcome === 'broken' ? 0 : 2;
  } catch (error) {
    keep({ outcome: 'unreadable', error: String(/** @type {any} */ (error)?.message ?? error).slice(0, 200) });
    say(`unreadable (${String(/** @type {any} */ (error)?.message ?? error).split('\n')[0].slice(0, 200)})`);
    return 1;
  }
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
