// @ts-check
// GET /viewer.json on the hub (#2871): every deployment in a few lines, for a viewer that is not the page. Files alone: no server, no child, no journal.
// Its keys and their rule are docs/designs/operations-center.md's, "One small answer for a viewer".
import fs from 'node:fs';
import path from 'node:path';

import { isRelease } from '../../lib/release.mjs';
import { isBehind, readyRelease } from '../fetched-release.mjs';
import { carsOf, linesOf, staleOf } from '../watch/trains-line.mjs';
import { byVersion } from './core/base.mjs';

/** Within one number keys are only added; a key removed or changed in meaning is the next number. */
const SCHEMA = 1;
/** The snapshots it reads: 3 since `writer` (#1414), 2 before it. */
export const SNAPSHOTS = Object.freeze([2, 3]);

/** /deployments.json's words name the machine's folders, so each state has its own here. @type {Record<import('./hub.mjs').Listed['state'], string | null>} */
const STATE_WHY = {
  ready: null,
  'no-checkout': 'the hub does not know its checkout',
  'no-worktree': 'what its schedule runs is gone, so every tick fails',
  'no-factory-center': 'its copy has no Factory Center to open',
  older: 'its copy is older than the hub, so its page opens on its own server only',
  obsolete: 'it is marked obsolete, so nothing is started for it',
};

/** A wait's own words may hold a refused command, a question or a login, so each kind is said in these. @type {Map<unknown, string>} */
const WAIT_SAID = new Map(Object.entries({
  go: 'waits for your go',
  release_go: 'its release waits for your go',
  merge: 'waits for your merge',
  manual: 'has a manual step open',
  question: 'its conductor is at a question',
  refused: 'was stopped by a refused command',
  blocked: 'is blocked',
  limit: "is held by GitHub's rate limit",
}));

/** @typedef {{ id: string, deployment: string | null, state: import('./hub.mjs').Listed['state'], why: string | null, folder: string | null }} Row  folder: its state folder */
/** @template T @typedef {{ value: T | null, why: string | null }} Part */

const isObject = (/** @type {unknown} */ v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (/** @type {unknown} */ v) => (typeof v === 'string' && v ? v : null);
/** @param {string} why @returns {Part<any>} */
const unread = (why) => ({ value: null, why });

/** @param {string | null} folder @returns {Part<Record<string, any>>} */
function snapshotIn(folder) {
  if (!folder) return unread('the hub does not know its state folder');
  let raw;
  try {
    raw = fs.readFileSync(path.join(folder, 'snapshot.json'), 'utf8');
  } catch (error) {
    return unread(/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT' ? 'it has written no snapshot yet' : 'its snapshot cannot be opened');
  }
  let snap;
  try {
    snap = JSON.parse(raw);
  } catch {
    return unread('its snapshot is broken or half written');
  }
  if (!isObject(snap)) return unread('its snapshot is broken or half written');
  if (!SNAPSHOTS.includes(snap.schema)) return unread(`its snapshot is of schema ${Number.isInteger(snap.schema) ? snap.schema : 'unknown'}, and this hub reads ${SNAPSHOTS.join(' and ')}`);
  return isObject(snap.status) ? { value: snap, why: null } : unread('its snapshot carries no status');
}

/** With no read of the journal ever, the lists are empty because nothing was read. @param {any} status */
const neverRead = ({ sources }) => sources?.journal?.ok === false && !sources.journal.read_at;

const NO_TRAINS = 'its snapshot has no reading of the trains';
/** @param {any} status */
const hasTrains = (status) => Array.isArray(status.trains) && !neverRead(status);

/** @param {Record<string, any>} snap */
function trainIn({ status }) {
  if (!hasTrains(status)) return unread(NO_TRAINS);
  const t = status.trains.filter((/** @type {any} */ x) => x?.state === 'running').sort(byVersion)[0];
  if (!t) return { value: null, why: null };
  if (!Number.isInteger(t.train)) return unread('its running train has no number');
  const [done, of] = carsOf(t);
  const cars = of || Array.isArray(t.cars) ? { done, of } : null;
  return { value: { issue: t.train, name: text(t.short_name), version: text(t.version), state: t.state, cars }, why: cars ? null : "its snapshot has no reading of the train's cars" };
}

/** A gate's WAIT lifts by itself, so it waits for nobody. @param {Record<string, any>} snap */
function waitsIn({ status }) {
  if (!Array.isArray(status.waiting) || neverRead(status)) return unread('its snapshot has no reading of the waits');
  const waits = status.waiting.filter((/** @type {any} */ w) => isObject(w) && w.kind !== 'gate');
  const [w] = waits;
  const whose = w && [Number.isInteger(w.train) && `#${w.train}`, Number.isInteger(w.car) && `car #${w.car}`].filter(Boolean).join(', ');
  return { value: { count: waits.length, first: w ? [whose, WAIT_SAID.get(w.kind) ?? 'waits for a person'].filter(Boolean).join(' ') : null }, why: null };
}

/** An update merged but not activated is on main and runs nowhere, so the dispatcher's own release is read, main's only with no dispatcher here. @param {Record<string, any>} snap @param {string | null} ready */
function releaseIn({ status }, ready) {
  const { rt, components } = status.deployment?.versions ?? {};
  const own = Array.isArray(components) ? components.find((c) => c?.name === 'dispatcher') : null;
  const runs = own?.applies === false ? rt : own?.version;
  return isRelease(runs) ? { value: { runs, newer: isBehind(runs, ready) }, why: null } : unread('its snapshot does not say which release it runs');
}

/** The status line's words, `always`: the person's setting of their own terminal says nothing here. @param {Record<string, any>} snap @param {Date} now */
function lineIn(snap, now) {
  if (!hasTrains(snap.status)) return unread(NO_TRAINS);
  const line = linesOf([snap], now, 'always')[0]?.line;
  return line ? { value: line, why: null } : unread('the status line says nothing of it');
}

/** One part's failure is its own, never the answer's. @template T @param {Part<Record<string, any>>} got @param {(snap: Record<string, any>) => Part<T>} read @returns {Part<T>} */
function partOf(got, read) {
  if (!got.value) return unread(got.why ?? 'its snapshot was not read');
  try {
    return read(got.value);
  } catch {
    return unread('this part of its snapshot does not read');
  }
}

/** An obsolete deployment's last snapshot says nothing of now, so its old waits are told in their why alone. @param {Part<Record<string, any>>} got @returns {Part<any>[]} */
function obsoleteParts(got) {
  const why = String(STATE_WHY.obsolete);
  const waits = partOf(got, waitsIn).value;
  const old = waits?.count ? `; its old reading had ${waits.count} wait${waits.count === 1 ? '' : 's'}: ${waits.first}` : '';
  return [unread(why), unread(`${why}${old}`), unread(why), unread(why)];
}

/** @param {unknown} at */
const timeOf = (at) => (Number.isFinite(Date.parse(String(at))) ? new Date(String(at)).toISOString() : null);

/** @param {Row} p @param {{ ready: string | null, now: Date }} o */
function rowOf(p, { ready, now }) {
  const got = snapshotIn(p.folder);
  const [train, waits, release, line] = p.state === 'obsolete' ? obsoleteParts(got) : [partOf(got, trainIn), partOf(got, waitsIn), partOf(got, (s) => releaseIn(s, ready)), partOf(got, (s) => lineIn(s, now))];
  const d = got.value?.status.deployment;
  const at = timeOf(got.value?.at);
  return {
    id: p.id,
    name: text(d?.system_name) ?? p.deployment ?? text(d?.repo)?.split('/').pop() ?? p.id,
    state: p.state,
    why: STATE_WHY[p.state] ?? (p.why ? STATE_WHY['no-worktree'] : null),
    url: p.state === 'ready' ? `/d/${p.id}/` : null,
    train: train.value,
    train_why: train.why,
    waits: waits.value,
    waits_why: waits.why,
    release: release.value,
    release_why: release.why,
    line: line.value,
    line_why: line.why,
    snapshot_at: at,
    snapshot_why: got.why ?? (at ? null : 'its snapshot names no time'),
    stale: got.value ? staleOf(got.value, now) : null,
  };
}

/** @param {{ home: string, version: string | null, rows: Row[], now?: Date }} o */
export function viewerOf({ home, version, rows, now = new Date() }) {
  const ready = readyRelease(home);
  return {
    schema: SCHEMA,
    version,
    read_at: now.toISOString(),
    ready,
    ready_why: ready ? null : 'no release fetched and checked on this machine is on record',
    deployments: rows.map((p) => rowOf(p, { ready, now })),
  };
}
