#!/usr/bin/env node
// @ts-check
// node train-follow.mjs --pick [--snapshot <file>] [--window N] [--lock N]   "<train>\t<note>": the train, a note
// node train-follow.mjs --view [--snapshot <file>] [--train N]               SNAPSHOT, VERSIONS, BEAT and UNTIL lines
// snapshot.json is the view's one source for the road: a heartbeat of a train it calls finished never wins.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { isMain } from '../../cloud-reviewer/lib/main.mjs';
import { readJson, stateDir } from '../../lib/files.mjs';
import { bqIso, utcMinute } from '../../lib/time.mjs';
import { BEAT_STALE_MIN, beatAge } from '../beat-file.mjs';
import { ownerWaitOf } from '../ops/core/base.mjs';
import { tickAfter } from './rt-version.mjs';
import { askedOf, rolesLine } from './train-cost.mjs';
import { ownVersion } from '../../lib/settings.mjs';
import { writerOf, writerWords } from '../status/writer.mjs';
import { PAUSED } from '../dispatch-pause.mjs';

/** @typedef {{ train: number, state: string, stateAt: string | null, arrivedAt: string | null, shortName: string | null, version: string | null, kind?: string }} JournalTrain */
/** @typedef {{ ok: true, at: string, trains: JournalTrain[], listed?: number[], ready?: JournalTrain[] } | { ok: false, at: string, error: string }} Reading */
/** @typedef {{ train: number, at: string | null, done: number | null, total: number | null }} Beat */
/** @typedef {{ train: number | null, light: string | null, reason: string | null, at?: string | null }} Signal */

const FINISHED = new Set(['arrived', 'closed']);
export const SNAPSHOT_STALE_MIN = 45;

// A TIMESTAMP comes as epoch seconds in a string, a fixture's as ISO: bqIso reads both.
const iso = bqIso;
/** @param {unknown} v */
const text = (v) => (v == null || String(v).trim() === '' ? null : String(v).trim());
/** @param {unknown} v */
const num = (v) => (v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);

/** @param {Record<string, any>[]} rows @returns {JournalTrain[]} */
export function journalTrains(rows) {
  /** @type {JournalTrain[]} */
  const out = [];
  for (const r of rows ?? []) {
    const train = Number(r?.train_issue);
    const state = String(r?.state ?? '');
    if (!Number.isInteger(train) || train <= 0 || !(state === 'running' || FINISHED.has(state))) continue;
    out.push({ train, state, stateAt: iso(r.state_at), arrivedAt: iso(r.arrived_at), shortName: text(r.short_name), version: text(r.version), ...(text(r.kind) ? { kind: String(text(r.kind)) } : {}) });
    // `kind` only when the row has one, so a reading from before it reads as it did.
  }
  return out;
}

/**
 * A snapshot whose last journal read failed still carries the trains read before it.
 * @param {any} snap
 * @param {string} file
 * @returns {{ reading: Reading, beats: Beat[], minutes?: number[] | null, signal?: Signal | null, tick?: string | null }}
 */
export function followInputs(snap, file) {
  if (!snap || typeof snap !== 'object') return { reading: { ok: false, at: '', error: `no snapshot at ${file}` }, beats: [] };
  const { minutes, signal, tick } = dispatcherOf(snap);
  const at = String(snap.at ?? '');
  const beats = beatsOf(snap);
  const trains = Array.isArray(snap.trains) ? snap.trains : [];
  if (snap.journal?.ok === false && !trains.length) return { reading: { ok: false, at, error: `the journal could not be read (${snap.journal.error ?? 'no reason given'})` }, beats, minutes, signal, tick };
  // The snapshot lists only the last finished train: `listed` reads one it does not list as off the road.
  const listed = trains.map((/** @type {any} */ t) => Number(t?.train)).filter((n) => Number.isInteger(n) && n > 0);
  const ready = readyOf(trains, [signal?.train, ...(Array.isArray(snap.queue) ? snap.queue : [])]);
  return { reading: { ok: true, at, trains: journalTrains(rowsOf(trains)), listed, ready }, beats, minutes, signal, tick };
}

/** @param {any} snap @returns {Beat[]} */
function beatsOf(snap) {
  return (Array.isArray(snap.beats) ? snap.beats : [])
    .map((/** @type {any} */ b) => ({ train: Number(b?.train), at: iso(b?.at), done: num(b?.done), total: num(b?.total) }))
    .filter((b) => Number.isInteger(b.train) && b.train > 0);
}

/** A snapshot from before arrived_at: an arrived train's state_at is its arrival, a closed one's is its close. @param {any[]} trains */
function rowsOf(trains) {
  return trains.map((t) => ({ train_issue: t?.train, state: t?.state, state_at: t?.state_at, arrived_at: t?.arrived_at ?? (t?.state === 'arrived' ? t?.state_at : null), short_name: t?.short_name, version: t?.version, kind: t?.kind }));
}

/** The tick's minutes, the last signal and the last tick's line, as the dispatcher left them in the snapshot. @param {any} snap @returns {{ minutes: number[] | null, signal: Signal | null, tick: string | null }} */
function dispatcherOf(snap) {
  const minutes = snap.versions?.dispatcher?.minutes;
  const s = snap.signal;
  return {
    minutes: Array.isArray(minutes) ? minutes : null,
    signal: s && typeof s === 'object' ? { train: num(s.train), light: text(s.light), reason: text(s.reason), at: text(s.at) } : null,
    tick: text(snap.last_tick?.line),
  };
}

/**
 * The train the last signal named first, then the dispatcher's order (snapshot.mjs queueOf), then the snapshot's.
 * @param {any[]} trains @param {unknown[]} order @returns {JournalTrain[]}
 */
function readyOf(trains, order) {
  const queue = order.map(Number);
  const place = (/** @type {number} */ n) => (queue.includes(n) ? queue.indexOf(n) : Infinity);
  return trains
    .filter((t) => t?.state === 'ready' && Number.isInteger(Number(t?.train)) && Number(t.train) > 0)
    .map((t) => ({ train: Number(t.train), state: 'ready', stateAt: iso(t.state_at), arrivedAt: null, shortName: text(t.short_name), version: text(t.version) }))
    .sort((a, b) => Math.sign(place(a.train) - place(b.train)) || 0);
}

/** @param {number} min */
const minutes = (min) => (min >= 120 ? `${Math.floor(min / 60)}h ${min % 60}m` : `${min}m`);

/** @param {any} snap @param {string} file @param {Date} [now] @param {string | null} [own] */
function snapshotNote(snap, file, now = new Date(), own = ownVersion()) {
  if (!snap || typeof snap !== 'object') return `no snapshot at ${file}: the dispatcher's tick and the conductor's heartbeat write it`;
  const notes = [];
  const t = Date.parse(snap.at ?? '');
  const age = Number.isFinite(t) ? Math.floor((now.getTime() - t) / 60_000) : null;
  if (age == null) notes.push('the snapshot has no readable time');
  else if (age > SNAPSHOT_STALE_MIN) notes.push(`the snapshot is ${minutes(age)} old: nothing has written it since ${utcMinute(snap.at)}`);
  if (snap.journal?.ok === false) notes.push(`its trains are from ${utcMinute(snap.journal.read_at) ?? 'no reading at all'}: the journal could not be read (${snap.journal.error ?? 'no reason given'})`);
  const w = writerOf(snap, own);
  if (w.older) notes.push(`written by an older version (${writerWords(w)}; this view ${w.reader ?? 'names none'})`);
  return notes.join('; ');
}

/**
 * A field the snapshot lacks prints no line: bash's read folds an empty field into the next.
 * @param {any} snap
 * @param {string} file
 * @param {number | null} train
 * @param {{ now?: Date, own?: string | null }} [o] own: this copy's release
 */
export function viewLines(snap, file, train, { now = new Date(), own = ownVersion() } = {}) {
  const clean = (/** @type {unknown} */ v) => String(v ?? '').replace(/[\t\n]/g, ' ').trim();
  const out = [];
  const note = clean(snapshotNote(snap, file, now, own));
  if (note) out.push(`SNAPSHOT\t${note}`);
  if (snap && typeof snap === 'object') out.push(`WRITER\t${clean(writerWords(writerOf(snap, own)))}`);
  const versions = clean(snap?.versions?.line);
  if (versions) out.push(`VERSIONS\t${versions}`);
  const beat = train && Array.isArray(snap?.beats) ? snap.beats.find((/** @type {any} */ b) => Number(b?.train) === train) : null;
  if (beat && clean(beat.at)) out.push(`BEAT\t${clean(beat.at)}\t${clean(beat.line)}`);
  return [...out, ...ownerLines(snap?.status, train).map((fields) => fields.map(clean).join('\t')), ...machineLines(snap, train).map((fields) => fields.map(clean).join('\t'))];
}

/**
 * #2259: when the view's lines may next change with the snapshot unchanged, in epoch seconds: its age crossing the stale
 * mark, then each minute of the age it says; null for a snapshot with no time.
 * @param {any} snap @param {Date} [now]
 */
export function viewUntil(snap, now = new Date()) {
  const t = Date.parse(snap?.at ?? '');
  if (!Number.isFinite(t)) return null;
  const age = Math.floor((now.getTime() - t) / 60_000);
  return Math.ceil((t + (Math.max(age, SNAPSHOT_STALE_MIN) + 1) * 60_000) / 1000);
}

/** #1875: WAIT, what the running train waits for and what to do, then the stop's link; HAND, a train no dispatcher started. @param {any} s @param {number | null} train */
function ownerLines(s, train) {
  const t = train && Array.isArray(s?.trains) ? s.trains.find((/** @type {any} */ x) => x?.train === train && x.state === 'running') : null;
  if (!t) return [];
  const w = ownerWaitOf(t, Array.isArray(s.waiting) ? s.waiting : []);
  return [...(w ? [['WAIT', [w.md, w.action].filter(Boolean).join(' · '), w.link ?? '']] : []), ...(t.roles === null ? [['HAND', 'run by hand']] : [])];
}

const human = (/** @type {number} */ n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}G` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
/** @param {any} w @param {string} tag @returns {unknown[][]} */
const windowLine = (w, tag) => (w?.none === true ? [[tag, 'none']] : typeof w?.left === 'number' ? [[tag, w.left, w.resets_at]] : []);

/** @param {any} s the snapshot's spend (local-facts.mjs) @param {any} snap @param {number | null} train */
function spendLine(s, snap, train) {
  const t = s.tokens ?? {};
  const cost = s.usd == null ? `no price: ${s.unpriced} requests unpriced` : `≈ $${s.usd.toFixed(2)} at API list prices`;
  const roles = rolesLine({ conductor: { models: '', effort: null }, car: { models: '', effort: null } }, askedOf(snap, train));
  return [`${s.requests} requests`, `in ${human(t.input)}`, `cache write ${human(t.cache_write)}`, `cache read ${human(t.cache_read)}`, `out ${human(t.output)}`, cost, roles].filter(Boolean).join(' · ');
}

/**
 * #1279: the windows, the reserves and the train's conductor as `status.machine` carries them; a snapshot without it, no line.
 * @param {any} snap @param {number | null} train @returns {unknown[][]}
 */
function machineLines(snap, train) {
  const m = snap?.status?.machine;
  if (!m || typeof m !== 'object') return [];
  const out = [];
  if (m.windows) out.push(...windowLine(m.windows.five_hour, 'W5'), ...windowLine(m.windows.seven_day, 'WEEK'), ...(m.windows.read_at ? [['WREAD', m.windows.read_at]] : []));
  else out.push(['WINDOWS', m.windows_why ?? 'no usage windows read']);
  // A weekly reserve of 0 is the weekly check off (gate.sh): no weekly reserve then.
  if (m.reserves) out.push(['RESERVES', m.reserves.five_hour, m.reserves.weekly > 0 ? m.reserves.weekly : '']);
  const c = train && Array.isArray(m.conductors) ? m.conductors.find((/** @type {any} */ x) => Number(x?.train) === train) : null;
  if (!c) return train ? [...out, ['SPEND', `no spend: the snapshot has no conductor of train #${train} on this machine`]] : out;
  if (c.active_at) out.push(['ACTIVE', c.active_at]);
  out.push(['SPEND', c.spend ? spendLine(c.spend, snap, train) : `no spend: ${c.spend_why ?? 'not read'}`]);
  return out;
}

/** @param {string | null} at */
const ms = (at) => (at ? Date.parse(at) : -Infinity);
/**
 * Compared, never subtracted: two missing moments are -Infinity each, and their difference, NaN, breaks the sort.
 * @template T
 * @param {(x: T) => string | null} of
 * @returns {(a: T, b: T) => number}
 */
const newestFirst = (of) => (a, b) => {
  const x = ms(of(a));
  const y = ms(of(b));
  return x === y ? 0 : x < y ? 1 : -1;
};

/** @param {string | null} when */
const stamp = (when) => utcMinute(when) ?? 'at a time the journal does not give';

/** @typedef {ReturnType<typeof roadOf>} Road */

/** What the snapshot says of each train: finished, off the road, and when it arrived. @param {Reading | null} reading @param {Beat[]} beats */
function roadOf(reading, beats) {
  const readable = reading?.ok === true;
  const trains = readable ? /** @type {{ trains: JournalTrain[] }} */ (reading).trains : [];
  const byTrain = new Map(trains.map((t) => [t.train, t]));
  const beatOf = new Map(beats.map((b) => [b.train, b]));
  const listed = readable ? /** @type {{ listed?: number[] }} */ (reading).listed : undefined;
  const journalFinished = (/** @type {number} */ n) => FINISHED.has(byTrain.get(n)?.state ?? '');
  // A window or lock of a train a snapshot with trains does not list is not on the road.
  const offRoad = (/** @type {number} */ n) => Array.isArray(listed) && listed.length > 0 && !listed.includes(n);
  const beatFinished = (/** @type {number} */ n) => {
    const b = beatOf.get(n);
    return b != null && b.total != null && b.total > 0 && b.done != null && b.done >= b.total;
  };
  const finished = (/** @type {number} */ n) => journalFinished(n) || beatFinished(n) || offRoad(n);
  // By arrival, never close: a train closed after another arrived did not arrive after it; unlisted ranks lowest.
  const momentOf = (/** @type {number} */ n) => {
    if (offRoad(n)) return -Infinity;
    const t = byTrain.get(n);
    return t ? ms(t.arrivedAt ?? t.stateAt) : ms(beatOf.get(n)?.at ?? null);
  };
  const unreadable = readable ? '' : reading?.ok === false ? reading.error : 'no snapshot read yet';
  return { readable, trains, journalFinished, offRoad, beatFinished, finished, momentOf, unreadable };
}

/**
 * Pure.
 * @param {{ reading: Reading | null, beats: Beat[], window?: number | null, lock?: number | null, minutes?: number[] | null, signal?: Signal | null, tick?: string | null, paused?: boolean, now?: Date }} o
 * @returns {{ train: number | null, note: string }}
 */
export function followFrom({ reading, beats, window = null, lock = null, minutes, signal, tick = null, paused = false, now = new Date() }) {
  const road = roadOf(reading, beats);
  // 5. Between the trains at work and the finished ones: the next train in the dispatcher's queue (#1182).
  return activeTrain(road, beats, { window, lock, now }) ?? readyPick(reading, { minutes, signal, tick, now, paused }) ?? finishedTrain(road, beats, window);
}

/** @param {Road} road @param {Beat[]} beats @param {{ window: number | null, lock: number | null, now: Date }} at */
function activeTrain(road, beats, { window, lock, now }) {
  const { trains, journalFinished, beatFinished, finished, offRoad, unreadable } = road;
  const running = trains.filter((t) => t.state === 'running').sort(newestFirst((t) => t.stateAt))[0]?.train ?? null;
  const fresh = beats
    .filter((b) => !journalFinished(b.train) && !beatFinished(b.train))
    .filter((b) => {
      const age = beatAge({ at: b.at }, now);
      return age != null && age <= BEAT_STALE_MIN;
    })
    .sort(newestFirst((b) => b.at))[0]?.train ?? null;
  // 1. A window whose train has not finished.
  if (window && !finished(window)) return { train: window, note: '' };
  // 2. and 3. A running train, else a train beating now.
  for (const n of [running, fresh]) if (n && n !== window) return { train: n, note: '' };
  // 4. The lock's train, its window gone, unless it has finished; a finished window keeps the lock out (#1215).
  if (lock && !window && !journalFinished(lock) && !offRoad(lock)) return { train: lock, note: unreadable };
  return null;
}

/** @param {Road} road @param {Beat[]} beats @param {number | null} window @returns {{ train: number | null, note: string }} */
function finishedTrain(road, beats, window) {
  const { readable, trains, journalFinished, momentOf, unreadable } = road;
  const lastArrived = trains.filter((t) => FINISHED.has(t.state)).sort(newestFirst((t) => t.arrivedAt ?? t.stateAt))[0] ?? null;
  if (window) {
    // A finished window is kept unless a train arrived after it.
    if (lastArrived && lastArrived.train !== window && momentOf(lastArrived.train) > momentOf(window)) return { train: lastArrived.train, note: lastNote(lastArrived) };
    return { train: window, note: unreadable };
  }
  // 6. The train that arrived last.
  if (lastArrived) return { train: lastArrived.train, note: lastNote(lastArrived) };
  // 7. The newest heartbeat: only where the snapshot names no train at all.
  const newest = beats
    .filter((b) => !journalFinished(b.train))
    .sort(newestFirst((b) => b.at))[0]?.train ?? null;
  if (newest) return { train: newest, note: readable ? 'the snapshot names no train: following the newest heartbeat' : `${unreadable}: following the newest heartbeat` };
  return { train: null, note: unreadable };
}

/** Its word and its time agree: `closed` at its close, `arrived` at its arrival. @param {JournalTrain} t */
function lastNote(t) {
  const name = [t.shortName, t.version].filter(Boolean).join(' ');
  const when = t.state === 'closed' ? `closed ${stamp(t.stateAt)}` : `arrived ${stamp(t.arrivedAt ?? t.stateAt)}`;
  return `no train running · last: #${t.train}${name ? ` ${name}` : ''}, ${when}`;
}

/** @typedef {{ minutes: number[] | null | undefined, signal: Signal | null | undefined, tick: string | null, now: Date, paused: boolean }} Tick */

/** @param {Reading | null} reading @param {Tick} tick @returns {{ train: number, note: string } | null} */
function readyPick(reading, tick) {
  const t = reading?.ok === true ? reading.ready?.[0] : null;
  return t ? { train: t.train, note: readyNote(t, tick) } : null;
}

/** A signal the dispatcher has not read again by the tick after its next one; none, or one with no time, is not old. @param {Signal | null | undefined} signal @param {number[] | null | undefined} minutes @param {Date} now */
function signalOld(signal, minutes, now) {
  const at = Date.parse(signal?.at ?? '');
  if (!Number.isFinite(at)) return false;
  const due = tickAfter(minutes, tickAfter(minutes, at) ?? NaN);
  return due == null ? now.getTime() - at > SNAPSHOT_STALE_MIN * 60_000 : now.getTime() >= due;
}

/** A start is promised only on a fresh green or ambulance signal for this train, never while the dispatcher is paused (#1225), nor after a tick that did not start it. @param {JournalTrain} t @param {Tick} tick */
function readyNote(t, { minutes, signal, tick, now, paused }) {
  const name = [t.shortName, t.version].filter(Boolean).join(' ');
  const head = `no train running · next: #${t.train}${name ? ` ${name}` : ''}, ready: `;
  if (paused) return `${head}the dispatcher is paused: nothing starts it until it is resumed`;
  if (signalOld(signal, minutes, now)) return `${head}the last signal was read ${stamp(signal?.at ?? null)}, and no tick has read it since`;
  const at = tickAfter(minutes, now.getTime());
  const when = at == null ? 'at its next tick' : `at its next tick, ${new Date(at).toTimeString().slice(0, 5)}`;
  const own = signal?.train === t.train ? signal : null;
  const stopped = own && own.light !== '🔴' && /\bnot started: [^;]*|\bpaused\b[^;]*/.exec(tick ?? '')?.[0];
  if (stopped) return `${head}the last tick did not start it (${stopped}); the dispatcher reads its signal ${when}`;
  return `${head}${tickWords(own, when)}`;
}

/** @param {Signal | null} own @param {string} when */
function tickWords(own, when) {
  if (own?.light === '🔴') return `held by the signal (${own.reason ?? 'no reason given'}); the dispatcher reads it again ${when}`;
  if (own?.light === '🟢' || own?.light === '🚑') return `the dispatcher starts it ${when}`;
  return `the dispatcher reads its signal ${when}`;
}

/** @param {string[]} argv */
function main(argv) {
  const { values } = parseArgs({ args: argv, options: { pick: { type: 'boolean' }, view: { type: 'boolean' }, snapshot: { type: 'string' }, window: { type: 'string' }, lock: { type: 'string' }, train: { type: 'string' } } });
  const int = (/** @type {string | undefined} */ v) => (v && /^\d+$/.test(v) ? Number(v) : null);
  const file = values.snapshot || path.join(stateDir(), 'snapshot.json');
  const snap = readJson(file, null);
  if (values.view) {
    for (const line of viewLines(snap, file, int(values.train))) process.stdout.write(`${line}\n`);
    const until = viewUntil(snap);
    if (until != null) process.stdout.write(`UNTIL\t${until}\n`);
    return;
  }
  if (!values.pick) {
    process.stderr.write('usage: train-follow.mjs --pick [--snapshot <file>] [--window N] [--lock N] | --view [--snapshot <file>] [--train N]\n');
    process.exitCode = 64;
    return;
  }
  const paused = fs.existsSync(path.join(path.dirname(file), PAUSED));
  const { train, note } = followFrom({ ...followInputs(snap, file), window: int(values.window), lock: int(values.lock), paused });
  process.stdout.write(`${train ?? ''}\t${note.replace(/[\t\n]/g, ' ')}\n`);
}

if (isMain(import.meta.url)) main(process.argv.slice(2));
