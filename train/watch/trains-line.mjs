#!/usr/bin/env node
// @ts-check
// node trains-line.mjs [--json] [--folder <folder>]   a line per deployment from its snapshot.json, as ui-settings.mjs's status line says; read only, no network
//   🚅 #16 v0.1.3 ▰▰▰▱▱▱ 7/16        --json: [{ line, blink, holds, variant }], what the plugin turns between reads
//   --folder in a product's checkout: that product's line alone, the other deployments' waits one mark, `🚅 #16 ▰▱▱▱▱▱ 7/16 +1 👉` (#2012), and `⬆ 0.8.9 ready` once a release newer than its own is installed (#2674)
// node trains-line.mjs --name <folder>   the display name of the product whose checkout holds the folder, nothing with none
// node trains-line.mjs --band <folder>   that product's train as the band above the prompt draws it (#1646), JSON, null with none
// node trains-line.mjs --arrivals <folder>   that product's arrivals of the last week, each congratulated until seen (#2310), JSON, null with none
// node trains-line.mjs --events <folder>   that product's trains' milestones for the toasts and the start card (#1652), JSON, null with none
// It runs each minute in every Claude Code session, so it imports no lib/settings.mjs, whose import asks git: #766
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isMain } from '../../cloud-reviewer/lib/main.mjs';
import { kernelOf } from '../../lib/platform.mjs';
import { byVersion, iconOf } from '../ops/core/base.mjs';
import { isBehind, readyRelease } from '../fetched-release.mjs';
import { HOMES, LETS_THROUGH, machineRoot, readUi } from './ui-settings.mjs';

export { machineRoot };

/** Copies of lib/settings.mjs's, lib/files.mjs's, snapshot.mjs's and train-follow.mjs's, held equal by trains-line-766.test.mjs. */
export const SAME = Object.freeze({ ...HOMES, DEPLOYMENTS_DIR: 'deployments', DEPLOYMENT_NAME: /^[a-z](?:[a-z0-9-]{0,38}[a-z0-9])?$/, FILE: 'snapshot.json', SNAPSHOT_STALE_MIN: 45, ENV_FILE: 'rational-trains.env', PRODUCT_FILE: 'rational-trains.product.conf', SYSTEM_NAME: /^[^\r\n`]{1,100}$/ });
const BEFORE_GO = new Set(['draft', 'ready']);

/** @param {string} file */
const snapshotAt = (file) => {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    return s && typeof s === 'object' && !Array.isArray(s) ? s : null;
  } catch {
    return null;
  }
};

/** The first deployment's at the state root (the hub's key '', #1643), then each named one's. @param {string} [home] @returns {{ key: string, snap: Record<string, any> }[]} */
function keyedOn(home = os.homedir()) {
  const root = machineRoot(home);
  let named = [];
  try {
    named = fs.readdirSync(path.join(root, SAME.DEPLOYMENTS_DIR)).filter((d) => SAME.DEPLOYMENT_NAME.test(d)).sort();
  } catch {}
  return ['', ...named].map((key) => ({ key, snap: snapshotAt(path.join(key ? path.join(root, SAME.DEPLOYMENTS_DIR, key) : root, SAME.FILE)) })).filter((k) => k.snap !== null);
}

/** @param {string} [home] */
export const snapshotsOn = (home = os.homedir()) => keyedOn(home).map((k) => k.snap);

/** An unticked go box; a draft whose boxes were never read waits too (train-status-brief's goOf). @param {any} t */
const waitsForGo = (t) => {
  const go = String(t?.go ?? '');
  return BEFORE_GO.has(t?.state) && /^[x-]*$/.test(go) && (go.includes('-') || (t.state === 'draft' && go === ''));
};

/** #2309: a draft whose every go box is ticked: the go is given, the State line still draft. @param {any} t */
const goGiven = (t) => t?.state === 'draft' && /^x+$/.test(String(t?.go ?? ''));

/** #2309: a reading of `train` by the last tick, or by a move to ready after it. @param {any} signal @param {number} train */
const freshFor = (signal, train) => signal?.at != null && (signal.at === signal.last_tick || signal.observed === true) && signal.train === train;

/** #1644: about 34 characters after rt-ui-spike's 11 (screenshot 09), rational-trains 4 longer; an emoji counts 2. */
export const BUDGET = 30;
const CELLS = 6;
const [FULL, EMPTY] = ['▰', '▱'];
/** The cell a standing train stopped at; Linux's fonts draw ⏥ as ▱, so there it is the design's fallback, no mark (#1854). */
export const MARK = kernelOf() === 'linux' ? EMPTY : '⏥';
const CLOSE_OUT = [['checks', 'review', 'triage'], ['release', 'stats', 'retro', 'arrived']];

/** @param {string} s */
export const widthOf = (s) => [...s].reduce((w, c) => w + (/[\uFE0F\u200D]|\p{Mn}/u.test(c) ? 0 : /\p{Extended_Pictographic}/u.test(c) ? 2 : 1), 0);

/** @param {any} t @param {string[]} names */
const stagesDone = (t, names) => {
  const own = (t.progress?.stages ?? []).filter((/** @type {any} */ g) => names.includes(g.name));
  return t.progress ? own.length > 0 && own.every((/** @type {any} */ g) => /^[●—]+$/.test(String(g.dots))) : t.state === 'arrived' || t.state === 'closed';
};

/** A closed car is done, as tw counts it. @param {any} t @returns {[number, number]} */
function carsOf(t) {
  const count = /^(\d+)\/(\d+)$/.exec(t.progress?.stages?.find((/** @type {any} */ g) => g.name === 'cars')?.count ?? '');
  if (count) return [Number(count[1]), Number(count[2])];
  const cars = Array.isArray(t.cars) ? t.cars : [];
  return [cars.filter((/** @type {any} */ c) => c?.state === 'merged' || c?.state === 'closed').length, cars.length];
}

/** Full only once arrived. @param {any} t */
export function cellsOf(t) {
  const [done, all] = carsOf(t);
  let cells = done && all ? (done >= all ? 4 : Math.max(1, Math.floor((done / all) * 4))) : 0;
  if (cells === 4 && stagesDone(t, CLOSE_OUT[0])) cells = 5;
  if (cells === 5 && stagesDone(t, CLOSE_OUT[1])) cells = 6;
  return t.state === 'arrived' || t.state === 'closed' ? cells : Math.min(cells, CELLS - 1);
}

/** @param {number} cells @param {'mark' | 'blink' | ''} [how] */
export const barOf = (cells, how = '') => {
  const lit = how === 'mark' ? Math.min(cells, CELLS - 1) : cells;
  const at = lit < CELLS && how ? (how === 'mark' ? MARK : FULL) : '';
  return FULL.repeat(lit) + at + EMPTY.repeat(CELLS - lit - (at ? 1 : 0));
};

/** @param {string} name */
export const shortName = (name) => {
  const words = name.split(/[\s_-]+/).filter(Boolean);
  if (words.length > 1) return words.slice(0, 3).map((w) => [...w][0].toUpperCase()).join('');
  return name.length > 6 ? `${name.slice(0, 5)}…` : name;
};

/** @typedef {{ bar: string, blink?: string, long: string, short: string, holds?: boolean, blocked?: boolean, why?: string }} Said */

/** @param {Record<string, any>} s @param {any} t @param {number} cells @returns {Said} */
function riding(s, t, cells) {
  const waits = Array.isArray(s.status?.waiting) ? s.status.waiting : [];
  // #1857: a conductor at a question holds every car, so it is said first.
  if (waits.some((/** @type {any} */ w) => w?.train === t.train && w.kind === 'question')) return { bar: barOf(cells, 'mark'), long: '👉 conductor at a question', short: '👉 question', holds: true };
  if (waits.some((/** @type {any} */ w) => w?.train === t.train && w.kind === 'release_go')) return { bar: barOf(cells, 'mark'), long: '👉 waits for your go', short: '👉 your go', holds: true };
  const car = t.gate?.car ? ` #${t.gate.car}` : '';
  // #1644 S2: a gate run speaks for its car only while that car is open; one merged or closed by hand says nothing now.
  const gated = !(Array.isArray(t.cars) ? t.cars : []).some((/** @type {any} */ c) => c?.car === t.gate?.car && (c.state === 'merged' || c.state === 'closed'));
  if (gated && t.gate?.verdict === 'STOP') return { bar: barOf(cells, 'mark'), long: `❌ gate FAIL${car && `, car${car}`}`, short: `❌ FAIL${car}`, holds: true };
  const stopped = waits.find((/** @type {any} */ w) => w?.train === t.train && w.car != null && (w.kind === 'refused' || w.kind === 'blocked'));
  if (stopped) return { bar: barOf(cells, 'mark'), long: `❌ car #${stopped.car} ${stopped.kind}`, short: `❌ #${stopped.car}`, holds: true };
  if (gated && t.gate?.verdict === 'WAIT') return { bar: barOf(cells, 'mark'), long: `⏳ gate WAIT${car && `, car${car}`}`, short: `⏳ WAIT${car}` };
  const said = whereOf(t);
  return { bar: barOf(cells), blink: barOf(cells, 'blink'), long: said, short: said };
}

/** Cars merged of all while they ride, then the close-out's stage. @param {any} t */
function whereOf(t) {
  const [done, all] = carsOf(t);
  return done < all ? `${done}/${all}` : (t.progress?.current ?? `${done}/${all}`);
}

/** @param {Record<string, any>} s @param {any} t @param {number} cells @returns {Said} */
function arrived(s, t, cells) {
  const n = t.manual.open.length;
  const held = (Array.isArray(s.status?.dispatch) ? s.status.dispatch : []).find((/** @type {any} */ d) => d?.holds?.some((/** @type {any} */ h) => h?.train === t.train));
  if (!held) return { bar: barOf(CELLS), long: `🔨 ${n} manual`, short: `🔨 ${n}` };
  const next = held.train ? `#${held.train}` : 'next';
  return { bar: barOf(cells, 'mark'), long: `🔨 ${n} manual · ⛔ blocks ${next}`, short: `🔨 ${n} · ⛔ ${next}` };
}

const DAY_MS = 24 * 60 * 60_000;
const STARTS = new Set(['green', 'ambulance']);

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');

/** The machine's own clock, as the person reads it, its weekday on another day and its date past six days (#1821); null for no moment. @param {unknown} iso @param {Date} now */
const clockOf = (iso, now) => {
  const d = new Date(String(iso ?? ''));
  if (!Number.isFinite(d.getTime())) return null;
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return hm;
  return Math.abs(d.getTime() - now.getTime()) < 6 * DAY_MS ? `${WEEKDAYS[d.getDay()]} ${hm}` : `${d.getDate()} ${MONTHS[d.getMonth()]}`;
};

/** @typedef {[string, string, boolean?]} Phrase */
/** A kind that needs its issue says nothing without one. @type {Map<string, (n: string | null, at: string | null) => Phrase | null>} */
const RED = new Map(Object.entries({
  go: () => ['👉 waits for your go', '👉 your go', true],
  tail: (n) => (n ? [`🔨 ${n} blocks`, `🔨 ${n}`] : ['🔨 a tail blocks', '🔨 tail']),
  migrations: () => ['🔨 migrations block', '🔨 migrations'],
  window: (_, at) => (at ? [`⏳ window at ${at}`, `⏳ window ${at}`] : ['⏳ window', '⏳ window']),
  gate: () => ['⛔ the gate says no', '⛔ gate'],
  after: (n) => (n ? [`⏳ after ${n}`, `⏳ ${n}`] : null),
  blocks_trains: (n) => (n ? [`⛔ ${n} blocks trains`, `⛔ ${n} blocks`] : null),
  depends: (n) => (n ? [`⛔ waits for ${n}`, `⛔ ${n}`] : null),
}));

/** #1645: status.signal.first in the line's words, long and short; a condition not read is unread. @param {any} first @param {Date} now @returns {Phrase} */
function redOf(first, now) {
  const said = RED.get(String(first?.kind))?.(Number.isInteger(first?.issue) ? `#${first.issue}` : null, clockOf(first?.until, now)) ?? null;
  if (said) return said;
  return first?.id && first.kind !== 'unread' ? [`🔴 red: ${first.id}`, `🔴 ${first.id}`] : ['❔ signal unread', '❔ unread'];
}

/** A signal missing, not read by the last tick, or about another train is unread, never green. @param {any[]} ready @param {any} signal @param {Date} now @returns {State} */
function readyOf(ready, signal, now) {
  const t = ready.find((x) => x.train === signal?.train) ?? ready[0];
  const fresh = freshFor(signal, t.train);
  if (fresh && STARTS.has(signal.outcome)) {
    const at = clockOf(signal.next_tick, now);
    const said = at ? `starts ~${at}` : 'starts next tick';
    return { t, bar: barOf(cellsOf(t)), long: said, short: said };
  }
  const [long, short, holds] = redOf(fresh && signal.outcome === 'red' ? signal.first : null, now);
  return { t, bar: barOf(cellsOf(t), 'mark'), long, short, holds, blocked: true };
}

/** #2309: a draft with its go given, never idle; its signal's red when one names it. @param {any} t @param {any} signal @param {Date} now @returns {State} */
function givenOf(t, signal, now) {
  const [long, short, holds] = freshFor(signal, t.train) && signal.outcome === 'red' ? redOf(signal.first, now) : ['not ready yet', ''];
  return { t, bar: barOf(cellsOf(t), 'mark'), long: `GO GIVEN · ${long}`, short: ['GO GIVEN', short].filter(Boolean).join(' · '), holds, blocked: true };
}

/** #1645 C3: the newest arrival, whatever a closed train with no arrival says. @param {any[]} finished @param {Date} now */
const recentOf = (finished, now) => finished.some((t) => now.getTime() - Date.parse(String(t.arrived_at)) < DAY_MS);

/** `auto` says nothing once every arrival is a day old, or has no moment. @param {any[]} finished @param {boolean} recent @param {string} mode @returns {State | null} */
function idleOf(finished, recent, mode) {
  if (mode !== 'always' && !recent) return null;
  const last = finished.toSorted((a, b) => String(a.arrived_at ?? '').localeCompare(String(b.arrived_at ?? ''))).at(-1);
  const was = last ? ` · last #${last.train}` : '';
  return { t: null, head: iconOf('standard'), bar: '', long: `idle${was}${last?.version ? ` v${last.version}` : ''}`, short: `idle${was}` };
}

/** @typedef {Said & { t: any, head?: string, warns?: boolean, stop?: any, cheer?: boolean }} State */

/** @param {Record<string, any>} s @returns {any[]} */
const trainsIn = (s) => (Array.isArray(s.status?.trains) ? s.status.trains : []).filter((/** @type {any} */ t) => t && typeof t === 'object');

/**
 * #2210: the deployment's failed activation in the place of all but a riding train or a silent dispatcher, said with the
 * train it holds back, or with none. @param {Record<string, any>} s @param {Date} now @param {string} mode @param {boolean} [band] @returns {State | null}
 */
function stateOf(s, now, mode, band = false) {
  const st = callIn(s, trainStateOf(s, now, mode, band));
  const a = s.status?.deployment?.activation;
  if (!a || typeof a !== 'object' || st?.t?.state === 'running' || st?.warns) return st;
  const t = trainsIn(s).find((x) => x.train === a.train) ?? null;
  return { t, head: iconOf('standard'), bar: t ? barOf(cellsOf(t), 'mark') : '', long: '❌ activation failed', short: '❌ activation', holds: true, stop: a };
}

/** #2307: a stop that waits for the owner and holds nothing yet: a GitHub limit on any train; on a running one, a stop with no car, a manual step, a parked merge. */
const CALLS = Object.freeze({ any: ['limit'], running: ['limit', 'refused', 'blocked', 'manual', 'merge'] });

/** #2307: what reads RUNNING, ready, arrived or idle reads 👉 while such a stop stands, the band's mark its words. @param {Record<string, any>} s @param {State | null} st @returns {State | null} */
function callIn(s, st) {
  if (st?.holds || st?.warns) return st;
  const waits = Array.isArray(s.status?.waiting) ? s.status.waiting : [];
  const t = (st?.cheer ? null : st?.t) ?? trainsIn(s).find((x) => waits.some((/** @type {any} */ w) => w?.train === x.train && w.kind === 'limit'));
  const kinds = t?.state === 'running' ? CALLS.running : CALLS.any;
  const w = t ? waits.find((/** @type {any} */ x) => x?.train === t.train && kinds.includes(x.kind)) : null;
  if (!w) return st;
  return { ...st, cheer: false, t, bar: barOf(cellsOf(t), 'mark'), blink: undefined, long: '👉 your call', short: '👉 your call', holds: true, why: [w.what, w.action].filter(Boolean).join(' · ') };
}

/** The riding train, else a silent dispatcher (never the band's), the go, a manual tail, a ready train by the signal, the idle line. @param {Record<string, any>} s @param {Date} now @param {string} mode @param {boolean} band @returns {State | null} */
function trainStateOf(s, now, mode, band) {
  const trains = trainsIn(s);
  const of = (/** @type {(t: any) => boolean} */ keep) => trains.filter(keep).sort(byVersion);
  const running = of((x) => x.state === 'running')[0];
  if (running) return { t: running, ...riding(s, running, cellsOf(running)) };
  const signal = s.status?.signal;
  const t = of(waitsForGo)[0] ?? of((x) => x.state === 'arrived' && x.manual?.open?.length > 0).at(-1);
  const ready = of((x) => x.state === 'ready');
  const given = of(goGiven)[0];
  const finished = of((x) => x.state === 'arrived' || x.state === 'closed');
  const recent = recentOf(finished, now);
  // #1645 S2: in auto a dispatcher silent for days says so only while it has work, never to someone who stopped.
  if (!band && now.getTime() > Date.parse(String(signal?.silent_after)) && (mode === 'always' || t || ready.length || given || recent)) return silentOf(signal, now);
  const done = arrivalOf(s, finished, { t, band, next: ready[0] ?? given }, now);
  if (done) return done;
  if (t) return { t, bar: barOf(cellsOf(t), 'mark'), long: '👉 waits for your go', short: '👉 your go', holds: true };
  if (ready.length) return readyOf(ready, signal, now);
  return given ? givenOf(given, signal, now) : idleOf(finished, recent, mode);
}

/** #2310: the newest arrival in its window, unless a go or a manual tail waits, or a successor is ready or given. @param {any[]} finished @param {{ t: any, next: any }} o @param {Date} now @returns {State | null} */
function cheerOf(finished, { t, next }, now) {
  if (t || next) return null;
  const last = finished.filter((x) => inWindow(x, now)).at(-1);
  return last ? { t: last, bar: barOf(CELLS), long: 'arrived', short: 'arrived', cheer: true } : null;
}

/** The arrival's congratulation (never the band's), else the manual tail of `t`. @param {Record<string, any>} s @param {any[]} finished @param {{ t: any, band: boolean, next: any }} o @param {Date} now @returns {State | null} */
function arrivalOf(s, finished, { t, band, next }, now) {
  const tail = t?.state === 'arrived' ? { t, ...arrived(s, t, cellsOf(t)) } : null;
  return (band ? null : cheerOf(finished, { t, next }, now)) ?? tail;
}

/** #2310: the status line's first hour after an arrival, from the journal's arrived_at. */
const CHEER_MS = 60 * 60_000;
/** #2310: an arrival not seen in a week is no longer congratulated. */
const CHEER_KEEP_MS = 7 * DAY_MS;
/** @param {any} t @param {Date} now @param {number} [ms] */
const inWindow = (t, now, ms = CHEER_MS) => {
  const ago = now.getTime() - Date.parse(String(t?.arrived_at));
  return ago >= 0 && ago < ms;
};

/** @param {any} signal @param {Date} now @returns {State} */
function silentOf(signal, now) {
  const since = clockOf(signal.last_tick, now);
  return { t: null, bar: '', long: `⚠ dispatcher silent since ${since}`, short: `⚠ dispatcher silent ${since}`, warns: true };
}

/** The attention icon and its phrase go last. */
const VARIANTS = /** @type {const} */ ([
  ['full', { name: 'long', version: true, phrase: 'long', number: true }],
  ['no version', { name: 'long', version: false, phrase: 'long', number: true }],
  ['short name', { name: 'short', version: false, phrase: 'long', number: true }],
  ['short phrase', { name: 'short', version: false, phrase: 'short', number: true }],
  ['no number', { name: 'short', version: false, phrase: 'short', number: false }],
]);

/** @param {string} text @param {number} budget */
const cut = (text, budget) => {
  let out = '';
  for (const c of text) {
    if (widthOf(`${out}${c}…`) > budget) break;
    out += c;
  }
  return `${out.trimEnd()}…`;
};

/** #824: a failed journal read is as old as its read; a snapshot nobody wrote for two ticks, or a read of an old copy (#1336), is never taken for live. @param {Record<string, any>} snap @param {Date} now */
function staleOf(snap, now) {
  const journal = snap.status?.sources?.journal ?? snap.journal;
  const failed = journal?.ok === false;
  const age = (now.getTime() - Date.parse(String(failed ? journal.read_at : snap.at))) / 60_000;
  return failed || journal?.stale === true || !(age <= SAME.SNAPSHOT_STALE_MIN);
}

/** @param {Record<string, any>} snap @param {State} st @param {Date} now @param {{ named: boolean, budget?: number }} o */
function rowOf(snap, st, now, { named, budget = BUDGET }) {
  const d = snap.status?.deployment ?? {};
  const name = named ? String(d.system_name ?? d.deployment ?? d.repo ?? '') : '';
  const stale = staleOf(snap, now);
  const say = (/** @type {typeof VARIANTS[number][1]} */ v, /** @type {string} */ bar) =>
    [stale && !st.warns && '⚠', v.name === 'long' ? name : name && shortName(name), st.cheer ? `🎉 #${st.t.train}` : st.t ? `${iconOf(st.t.kind)}${v.number ? ` #${st.t.train}` : ''}` : st.head, (v.version || st.cheer) && st.t?.version && `v${st.t.version}`, st.cheer ? '' : bar, st[v.phrase]].filter(Boolean).join(' ');
  const fit = VARIANTS.find(([, v]) => widthOf(say(v, st.bar)) <= budget);
  const [variant, v] = fit ?? ['cut', VARIANTS.at(-1)[1]];
  const draw = (/** @type {string} */ bar) => (fit ? say(v, bar) : cut(say(v, bar), budget));
  return { line: draw(st.bar), blink: st.blink && !stale ? draw(st.blink) : null, holds: Boolean(st.holds) && !stale, variant };
}

/** #1645: `mode` is the status line's setting (ui-settings.mjs); #1765 L3: a name whenever more than one deployment is read. @param {Record<string, any>[]} snapshots @param {Date} [now] @param {string} [mode] */
export function linesOf(snapshots, now = new Date(), mode = 'auto') {
  if (mode === 'off') return [];
  const shown = snapshots.map((s) => /** @type {const} */ ([s, stateOf(s, now, mode)])).filter(([, st]) => st);
  return shown.map(([s, st]) => rowOf(s, /** @type {State} */ (st), now, { named: snapshots.length > 1 }));
}

/** The snapshot of the product whose checkout holds the folder. @param {string | null} folder @param {Record<string, any>[]} snapshots */
const ownOf = (folder, snapshots) => {
  const name = folder ? productName(folder) : null;
  return name ? (snapshots.find((s) => namesOf(s).includes(name)) ?? null) : null;
};

/** How many other deployments wait for the person. @param {Record<string, any>} own @param {Record<string, any>[]} snapshots @param {Date} now @param {string} mode */
const waitsBeside = (own, snapshots, now, mode) => linesOf(snapshots.filter((s) => s !== own), now, mode).filter((r) => r.holds).length;

/**
 * #2674: in a product's folder, the installed release newer than its copy: a row after linesAt's, which turns with the train's and
 * yields to any deployment's wait for the person. @param {string | null} folder @param {Record<string, any>[]} snapshots @param {{ now?: Date, mode?: string, ready: string | null }} o
 */
export function readyAt(folder, snapshots, { now = new Date(), mode = 'auto', ready }) {
  const own = mode === 'off' ? null : ownOf(folder, snapshots);
  if (!own || waitsBeside(own, snapshots, now, mode)) return [];
  return isBehind(own.status?.deployment?.versions?.rt, ready) ? [{ line: `⬆ ${ready} ready`, blink: null, holds: false, variant: 'release' }] : [];
}

/**
 * #2012: in a product's folder its own line alone, unnamed, the other deployments' lines that hold for the person one mark
 * with their count; outside any product's folder, linesOf's. @param {string | null} folder @param {Record<string, any>[]} snapshots @param {Date} [now] @param {string} [mode]
 */
export function linesAt(folder, snapshots, now = new Date(), mode = 'auto') {
  const own = ownOf(folder, snapshots);
  if (!own || mode === 'off') return linesOf(snapshots, now, mode);
  const waits = waitsBeside(own, snapshots, now, mode);
  const mark = waits ? `+${waits} 👉` : '';
  const st = stateOf(own, now, mode);
  if (!st) return mark ? [{ line: `${iconOf('standard')} ${mark}`, blink: null, holds: false, variant: 'others' }] : [];
  const row = rowOf(own, st, now, { named: false, budget: BUDGET - (mark ? widthOf(mark) + 1 : 0) });
  const join = (/** @type {string} */ line) => [line, mark].filter(Boolean).join(' ');
  return [{ ...row, line: join(row.line), blink: row.blink && join(row.blink) }];
}

/** lib/settings.mjs's checkoutRoot and primaryCheckout, from files alone. @param {string} start @returns {string[]} */
function checkoutsOf(start) {
  for (let dir = path.resolve(start); ; dir = path.dirname(dir)) {
    const dotGit = path.join(dir, '.git');
    const kind = fs.statSync(dotGit, { throwIfNoEntry: false });
    if (kind?.isDirectory()) return [dir];
    if (kind) {
      try {
        const own = path.resolve(dir, /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, 'utf8'))?.[1]?.trim() ?? '.');
        const common = path.resolve(own, fs.readFileSync(path.join(own, 'commondir'), 'utf8').trim());
        return path.basename(common) === '.git' ? [dir, path.dirname(common)] : [dir];
      } catch {
        return [dir];
      }
    }
    if (path.dirname(dir) === dir) return [];
  }
}

/** lib/settings.mjs's parseEnvLines value rules; a quote left open is no value. @param {string} raw */
const envValue = (raw) => {
  if (/^\s+#/.test(raw)) return '';
  const value = raw.trimStart();
  const quoted = /^(["'])((?:(?!\1).)*)(?<!\\)\1(?:\s+#.*)?$/.exec(value);
  if (quoted) return quoted[2];
  return /^["']/.test(value) ? '' : value.replace(/\s+#.*$/, '').trim();
};

/** @param {string} file @returns {Record<string, string> | null} null: no such file */
function namesIn(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  /** @type {Record<string, string>} */
  const set = {};
  for (const [, k, v] of text.matchAll(/^[ \t]*(?:export\s+)?(RT_SYSTEM_NAME|RT_DEPLOYMENT|RT_REPO_NAME)[ \t]*=(.*?)[ \t\r]*$/gm)) set[k] = envValue(v);
  return set;
}

/**
 * displayName (lib/settings.mjs): RT_SYSTEM_NAME from the checkout's rational-trains.env (else its primary's), then from its
 * product file (#1415), then the env file's RT_DEPLOYMENT and RT_REPO_NAME. @param {string} folder @returns {string | null}
 */
export function productName(folder) {
  const roots = checkoutsOf(folder);
  const local = roots.map((root) => namesIn(path.join(root, SAME.ENV_FILE))).find((set) => set != null);
  const project = roots.length ? namesIn(path.join(roots[0], SAME.PRODUCT_FILE)) : null;
  if (!local && !project) return null;
  return [local?.RT_SYSTEM_NAME, project?.RT_SYSTEM_NAME, local?.RT_DEPLOYMENT, local?.RT_REPO_NAME].find((n) => n && SAME.SYSTEM_NAME.test(n)) ?? null;
}

/** @param {Record<string, any>} snap */
const namesOf = (snap) => {
  const d = snap.status?.deployment ?? {};
  return [d.system_name, d.deployment, d.repo, String(d.repo ?? '').split('/').pop()].filter(Boolean);
};

/** @param {any} t @param {State} st @returns {[string, string]} */
function badgeOf(t, st) {
  if (t.state === 'arrived') return ['ARRIVED', 'merged'];
  if (st.long.startsWith('❌ gate')) return ['GATE FAIL', 'error'];
  if (st.long.startsWith('❌')) return ['CAR STOPPED', 'error'];
  if (st.holds) return ['WAITS FOR YOU', 'warning'];
  if (t.state === 'running') return ['RUNNING', 'success'];
  if (t.state === 'draft') return ['DRAFT', 'inactive'];
  if (st.long.startsWith('❔')) return ['READY', 'inactive'];
  return st.blocked ? ['READY · BLOCKED', 'warning'] : ['READY', 'success'];
}

/** The band's marks are the line's attention icons, ❌ read as 👉. */
const MARKS = new Map([['👉', 'Waits for you'], ['❌', 'Waits for you'], ['🔨', 'Manual steps'], ['⛔', 'Holds a train'], ['⏳', 'Waits']]);

/** @param {any} t @param {State} st @returns {{ glyph: string, tip: string }[]} */
function marksOf(t, st) {
  return st.long.split(' · ').flatMap((part) => {
    const [icon, ...rest] = [...part];
    const label = MARKS.get(icon);
    const said = rest.join('').trim();
    if (!label) return [];
    const steps = icon === '🔨' && t.state === 'arrived' ? `: ${t.manual.open.map((/** @type {any} */ m) => m?.what).filter(Boolean).join('; ')}` : '';
    const tip = said === 'waits for your go' ? `Waits for you: tick the go boxes on #${t.train}` : `${label}: ${icon === '👉' && st.why ? st.why : said}${steps}`;
    return [{ glyph: icon === '❌' ? '👉' : icon, tip }];
  });
}

/** The tooltip over the train's name. @param {Record<string, any>} s @param {any} t */
function numbersOf(s, t) {
  const cars = (Array.isArray(t.cars) ? t.cars : []).filter((/** @type {any} */ c) => c && typeof c === 'object');
  const [done, all] = cars.length ? [cars.filter((c) => c.state === 'merged').length, cars.length] : carsOf(t);
  const counts = (/** @type {string} */ k) => cars.flatMap((c) => (Array.isArray(c.review?.verdicts) ? c.review.verdicts : []).map((/** @type {any} */ v) => v?.[k]));
  const found = (/** @type {string} */ k) => (counts(k).every((n) => typeof n === 'number' && Number.isFinite(n)) ? counts(k).reduce((m, n) => m + n, 0) : '?');
  const tested = cars.filter((c) => c.tests?.verdict);
  const usd = t.cost?.usd;
  const unpriced = Array.isArray(t.cost?.unpriced) ? t.cost.unpriced.length : 0;
  // #1646 S1: the schema's rule, a partial sum is never shown as the whole.
  const cost = typeof usd === 'number' && `cost $${usd.toFixed(2)}${unpriced ? ` + ${unpriced} ${unpriced === 1 ? 'car' : 'cars'} unpriced` : ''}`;
  return [s.status?.deployment?.repo, `cars ${done}/${all} merged`, `reviews ${found('real')} real / ${found('false')} false`, tested.length && `tests ${tested.filter((c) => c.tests.verdict === 'PASSED').length}/${tested.length} passed`, cost].filter(Boolean).join(' · ');
}

/** #2210: the band of a failed activation, its reason and each command in its mark, with the train it holds back or none. @param {{ key: string, snap: Record<string, any> }} own @param {string} folder @param {State} st @param {boolean} stale */
function stopBand(own, folder, st, stale) {
  const a = st.stop;
  const t = st.t;
  const v = a.version ?? 'the new release';
  const said = [...(a.lines ?? []), ...(a.commands ?? []).map((/** @type {string} */ c) => `run: ${c}`)].join(' · ');
  const title = t ? `${iconOf(t.kind)} #${t.train}${t.short_name ? ` ${t.short_name}` : ''}` : `${iconOf('standard')} ${namesOf(own.snap)[0] ?? 'Rational Trains'}`;
  const tip = [own.snap.status?.deployment?.repo, `the activation of ${v} failed`, t ? `it holds #${t.train} on the release before` : 'no train waits on it'].filter(Boolean).join(' · ');
  return { deployment: own.key, checkout: checkoutsOf(folder).at(-1), train: t?.train ?? null, title, version: t?.version ?? null, where: `${stale ? '⚠ old reading · ' : ''}activation of ${v} failed`, badge: { text: 'ACTIVATION FAILED', color: 'error' }, marks: [{ glyph: '👉', tip: `Waits for you: the activation of ${v} failed at its step ${a.step ?? 'unknown'}: ${said}` }], tip, stale };
}

/**
 * The band's view (#1646): the folder's product's train from the line's own reading, or its failed activation with no train
 * (#2210); null outside a product, or with neither. @param {string} folder @param {{ key: string, snap: Record<string, any> }[]} keyed @param {Date} [now]
 */
export function bandOf(folder, keyed, now = new Date()) {
  const name = productName(folder);
  const own = name ? keyed.find(({ snap }) => namesOf(snap).includes(name)) : null;
  const st = own ? stateOf(own.snap, now, 'auto', true) : null;
  if (!own || !st) return null;
  if (st.stop) return stopBand(own, folder, st, staleOf(own.snap, now));
  if (!st.t) return null;
  const t = st.t;
  const stale = staleOf(own.snap, now);
  const [text, color] = badgeOf(t, st);
  const where = t.state === 'running' ? whereOf(t) : t.state === 'arrived' ? `${t.manual.open.length} manual` : st.long.replace(/^[^\p{L}\p{N}~#\s]+\s/u, '');
  // #1646 S2: the hub outlives the session, so it serves the primary checkout, never a worktree removed after its car.
  const head = { deployment: own.key, checkout: checkoutsOf(folder).at(-1), train: t.train, title: `${iconOf(t.kind)} #${t.train}${t.short_name ? ` ${t.short_name}` : ''}`, version: t.version ?? null };
  // #1644: a stale reading never reads green.
  return { ...head, where: stale ? `⚠ old reading · ${where}` : where, badge: { text, color: stale && color === 'success' ? 'inactive' : color }, marks: marksOf(t, st), tip: numbersOf(own.snap, t), stale };
}

/** @param {any} t */
const releasedOf = (t) => {
  const main = String(t.ride?.release?.main ?? '');
  return Boolean(t.version) && (main === t.version || main.startsWith(`${t.version}.`));
};

/** @param {any} t */
function trainFacts(t) {
  const cars = (Array.isArray(t.cars) ? t.cars : []).filter((/** @type {any} */ c) => c && typeof c === 'object');
  const lanes = (Array.isArray(t.lanes) ? t.lanes : []).filter((/** @type {any} */ l) => l && typeof l === 'object').map((/** @type {any} */ l) => ({ lane: String(l.lane ?? ''), car: l.car ?? null }));
  const gate = t.gate?.verdict === 'STOP' ? { car: t.gate.car ?? null, at: t.gate.at ?? null } : null;
  return { train: t.train, title: `${iconOf(t.kind)} #${t.train}${t.short_name ? ` ${t.short_name}` : ''}`, version: t.version ?? null, state: t.state, cars: carsOf(t)[1], merged: cars.filter((c) => c.state === 'merged').map((c) => c.car), released: releasedOf(t), manual: Array.isArray(t.manual?.open) ? t.manual.open.length : 0, gate, lanes };
}

/**
 * #1652: the facts the toasts and the start card read, from the folder's product's snapshot, with the severities the
 * notifications level lets through (ui-settings.mjs's LETS_THROUGH, the one rule). null outside a product.
 * @param {string} folder @param {{ key: string, snap: Record<string, any> }[]} keyed @param {readonly string[]} lets
 */
export function eventsOf(folder, keyed, lets) {
  const name = productName(folder);
  const own = name ? keyed.find(({ snap }) => namesOf(snap).includes(name)) : null;
  // #1652: an unread status is no reading; read as no trains, the next good one would say every milestone again.
  if (!own || !Array.isArray(own.snap.status?.trains)) return null;
  const trains = own.snap.status.trains.filter((/** @type {any} */ t) => t && typeof t === 'object' && Number.isInteger(t.train) && t.state !== 'closed');
  const ours = new Set(trains.map((/** @type {any} */ t) => t.train));
  const waits = (Array.isArray(own.snap.status?.waiting) ? own.snap.status.waiting : []).filter((/** @type {any} */ w) => w && ours.has(w.train) && w.kind !== 'gate').map((/** @type {any} */ w) => ({ train: w.train, kind: String(w.kind ?? ''), what: String(w.what ?? '') }));
  return { deployment: own.key, checkout: checkoutsOf(folder).at(-1), at: own.snap.at ?? null, lets: [...lets], trains: trains.map(trainFacts), waits };
}

/**
 * #2310: the folder's product's arrivals of the last week, newest last, whatever train the band shows; the band and the pane
 * congratulate each until it is seen. null outside a product. @param {string} folder @param {{ key: string, snap: Record<string, any> }[]} keyed @param {Date} [now]
 */
export function arrivalsOf(folder, keyed, now = new Date()) {
  const name = productName(folder);
  const own = name ? keyed.find(({ snap }) => namesOf(snap).includes(name)) : null;
  if (!own) return null;
  const done = trainsIn(own.snap).filter((t) => Number.isInteger(t.train) && (t.state === 'arrived' || t.state === 'closed') && inWindow(t, now, CHEER_KEEP_MS));
  const arrivals = done.toSorted((a, b) => Date.parse(a.arrived_at) - Date.parse(b.arrived_at)).map((t) => ({ train: t.train, title: `${iconOf(t.kind)} #${t.train}${t.short_name ? ` ${t.short_name}` : ''}`, version: t.version ?? null, arrived_at: t.arrived_at }));
  return { deployment: own.key, arrivals };
}

if (isMain(import.meta.url) && process.argv[2] === '--arrivals') process.stdout.write(`${JSON.stringify(arrivalsOf(process.argv[3] ?? '.', keyedOn()))}\n`);
else if (isMain(import.meta.url) && process.argv[2] === '--band') process.stdout.write(`${JSON.stringify(bandOf(process.argv[3] ?? '.', keyedOn()))}\n`);
else if (isMain(import.meta.url) && process.argv[2] === '--events') process.stdout.write(`${JSON.stringify(eventsOf(process.argv[3] ?? '.', keyedOn(), LETS_THROUGH[readUi().notifications]))}\n`);
else if (isMain(import.meta.url)) {
  const folder = process.argv.includes('--folder') ? (process.argv[process.argv.indexOf('--folder') + 1] ?? null) : null;
  const [snaps, mode] = [snapshotsOn(), readUi().status_line];
  const rows = process.argv[2] === '--name' ? null : [...linesAt(folder, snaps, new Date(), mode), ...readyAt(folder, snaps, { mode, ready: readyRelease() })];
  const said = rows ? rows.map((r) => r.line).join('\n') : productName(process.argv[3] ?? '.');
  if (process.argv[2] === '--json') process.stdout.write(`${JSON.stringify(rows)}\n`);
  else if (said) process.stdout.write(`${said}\n`);
}
