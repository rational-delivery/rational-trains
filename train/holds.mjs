// @ts-check
// What holds a close-out open and what holds the next train (#1113): one pure reading for the closer, the snapshot and the depot.
import { outsideKinds } from './step-kind.mjs';
import { isFinished } from './train-states.mjs';
import { compare, parse } from './version-words.mjs';

/** @typedef {{ stepId: string, train: number, status: string, issue?: number | null, ordinal?: number | null, title?: string | null, kind?: string | null }} HeldStep */
/** @typedef {{ count: number, open: string[] }} Boxes */
/** @typedef {{ train?: number, number?: number, state: string, version?: string | null }} Ordered */
/** @typedef {{ state: 'read' | 'off' | 'unread', read_at: string | null, dev: { missing: string[] | null, error: string | null } | null, prod: { missing: string[] | null, error: string | null } | null, why: string | null }} Ledger */

const FORMING = Object.freeze(['draft', 'ready']);
const LEDGER_ENVS = Object.freeze(/** @type {const} */ (['prod', 'dev']));

/** @param {HeldStep} s */
export const stepName = (s) => `${s.issue != null && s.issue !== s.train && s.ordinal != null ? `7.${s.ordinal}` : s.stepId} "${s.title ?? s.stepId}"`;

/** @param {{ id: string, done: boolean }[]} steps render.mjs closeOutSteps @returns {Boxes} */
export const boxesFrom = (steps) => ({ count: steps.length, open: steps.filter((s) => !s.done).map((s) => s.id) });

/** train_inputs closeout_boxes. @param {Boxes} b */
export const boxesValue = (b) => `${b.count} boxes${b.open.length ? `, open ${b.open.join(' ')}` : ''}`;

/** @param {string | null | undefined} value @returns {Boxes | null} null: not read */
export function boxesOf(value) {
  const m = /^(\d+) boxes(?:, open (\S.*))?$/.exec(String(value ?? ''));
  return m ? { count: Number(m[1]), open: m[2] ? m[2].split(' ') : [] } : null;
}

/** @typedef {{ hold: 'train' | 'boxes_unread' | 'no_boxes' | 'box' | 'steps_unread' | 'step_open' | 'step_kind', box: string | null, step_id: string | null, title: string | null, kind: string | null, text: string }} HoldItem */

/** What keeps a close-out open, each as data with the closer's own words; none: it may close. A fact not read holds it too. @param {{ state: string | null, boxes: Boxes | null, steps: HeldStep[] | null }} o @returns {HoldItem[]} */
export function closeOutHoldItems({ state, boxes, steps }) {
  /** @type {HoldItem[]} */
  const holds = [];
  const plain = (/** @type {HoldItem['hold']} */ hold, /** @type {string} */ text, /** @type {string | null} */ box = null) => holds.push({ hold, box, step_id: null, title: null, kind: null, text });
  const ofStep = (/** @type {HoldItem['hold']} */ hold, /** @type {HeldStep} */ s, /** @type {string} */ text) => holds.push({ hold, box: null, step_id: s.stepId, title: s.title ?? null, kind: s.kind ?? null, text });
  const arrived = isFinished(state);
  if (!arrived) plain('train', `its train is ${state ?? 'not in the journal'}`);
  if (!boxes) plain('boxes_unread', "its close-out's numbered boxes were not read");
  else if (!boxes.count) plain('no_boxes', 'no numbered step found');
  // #602: arrival means the train's one release is served, so step 2b is done
  for (const id of boxes?.open ?? []) if (!(arrived && id === '2b')) plain('box', `step ${id} open`, id);
  if (!steps) plain('steps_unread', 'its journal steps were not read');
  for (const s of steps ?? []) if (s.status === 'open') ofStep('step_open', s, `${stepName(s)} open`);
  // #959, #1135: an open step only, its parent box ticked or not.
  for (const s of (steps ?? []).filter(outsideKinds)) ofStep('step_kind', s, `${stepName(s)} is of kind ${s.kind}, outside the allowed kinds`);
  return holds;
}

/** The closer's texts of closeOutHoldItems. @param {Parameters<typeof closeOutHoldItems>[0]} o */
export const closeOutHolds = (o) => closeOutHoldItems(o).map((h) => h.text);

/** signal-post.mjs byVersion, for trains numbered either way; a version that does not read sorts as none. @param {Ordered} a @param {Ordered} b */
export const byVersion = (a, b) => {
  const [x, y] = [parse(a.version), parse(b.version)];
  return (x && y ? compare(x, y) : x ? -1 : y ? 1 : 0) || Number(a.number ?? a.train) - Number(b.number ?? b.train);
};

/**
 * The signal's previous train: the highest version below `version` among the trains past forming; `version` null, above them all.
 * @template {Ordered} T @param {T[]} trains @param {string | null} version @param {{ self?: T | null, state?: (t: T) => string }} [o] @returns {T | null}
 */
function below(trains, version, { self = null, state = (t) => t.state } = {}) {
  return trains.filter((t) => t !== self && t.version && !FORMING.includes(state(t)) && (version == null || compare(String(t.version), version) < 0)).sort(byVersion).at(-1) ?? null;
}

/** A draft's version is provisional until it is formed. @template {Ordered} T @param {T[]} trains @param {T} c @param {{ state?: (t: T) => string }} [o] */
export const previousTrain = (trains, c, { state } = {}) => (c.version ? below(trains, c.version, { self: c, ...(state ? { state } : {}) }) : null);

/** The newest finished Ambulance but `self`. @template {Ordered & { kind?: string | null, state?: string | null }} T @param {T[]} trains @param {number | string} self @returns {T | null} */
export const lastAmbulance = (trains, self) => trains.filter((t) => Number(t.number) !== Number(self) && t.kind === 'ambulance' && isFinished(t.state ?? null) && parse(t.version)).sort(byVersion).at(-1) ?? null;

/**
 * The train just before the last Ambulance is read too: its retrospective may have come later (`seen`).
 * @template {Ordered & { state?: string | null }} T @param {T[]} trains @param {number | string} self @param {T | null} last @returns {T[]}
 */
export function retroTrains(trains, self, last) {
  const ran = trains.filter((t) => Number(t.number) !== Number(self) && ['running', 'arrived', 'closed'].includes(t.state ?? ''));
  if (!last) return ran;
  const before = ran.filter((t) => parse(t.version) && compare(String(t.version), String(last.version)) < 0).sort(byVersion).at(-1);
  return ran.filter((t) => t === before || (parse(t.version) && compare(String(t.version), String(last.version)) >= 0));
}

/** #2311: the Ambulance collection's bodies, from the journal's trains: the last finished Ambulance, the trains retroTrains reads beside it, and one only a title found. @param {number | string} self */
export const ambulanceWant = (self) => (/** @type {(Ordered & { kind?: string | null, state?: string | null })[]} */ rows) => {
  const last = lastAmbulance(rows, self);
  return [...new Set([last, ...retroTrains(rows, self, last), ...rows.filter((r) => r.state == null)].filter((r) => r != null).map((r) => Number(r.number)))];
};

/** The station's ledger reading as the snapshot keeps it. @param {{ at?: string, answer?: any, error?: string } | null | undefined} kept @returns {Ledger} */
export function ledgerOf(kept) {
  const none = { dev: null, prod: null };
  if (!kept?.at) return { state: 'unread', read_at: null, ...none, why: 'the station has not read the migration ledger here yet' };
  if (kept.error || !kept.answer) return { state: 'unread', read_at: kept.at, ...none, why: String(kept.error ?? 'no answer') };
  if (kept.answer.off) return { state: 'off', read_at: kept.at, ...none, why: 'RT_LEDGER_OFF=1: the ledger is not read here' };
  const env = (/** @type {any} */ e) => (Array.isArray(e?.missing) ? { missing: e.missing.map(String), error: null } : { missing: null, error: String(e?.error ?? 'no answer') });
  return { state: 'read', read_at: kept.at, dev: env(kept.answer.envs?.dev), prod: env(kept.answer.envs?.prod), why: null };
}

/**
 * The signal's condition 5 for each forming train (ready first), or for the next one to be formed: the previous train's open sub-issues
 * marked **Blocks:** next train, and every migration file with no ledger row. A journal step's own `blocks` is a declaration the
 * signal never reads, so it holds nothing here.
 * @param {{ trains: Ordered[], blocksOf: (train: number) => { read: boolean, open: { issue: number, since: string | null }[] }, ledger: Ledger }} o
 */
export function dispatchHolds({ trains, blocksOf, ledger }) {
  const files = LEDGER_ENVS.flatMap((env) => (ledger[env]?.missing?.length ? [{ from: 'migration-ledger', train: null, issue: null, env, files: /** @type {string[]} */ (ledger[env]?.missing), since: ledger.read_at }] : []));
  const notRead = ledger.state === 'unread' ? [`the migration ledger: ${ledger.why}`] : LEDGER_ENVS.flatMap((env) => (ledger[env]?.error ? [`the migration ledger on ${env}: ${ledger[env]?.error}`] : []));
  const forming = trains.filter((t) => FORMING.includes(t.state)).sort((a, b) => FORMING.indexOf(b.state) - FORMING.indexOf(a.state) || byVersion(a, b));
  return (forming.length ? forming : [null]).map((c) => holdsRow(c, { trains, blocksOf, files, notRead }));
}

/**
 * @param {Ordered | null} c
 * @param {{ trains: Ordered[], blocksOf: (train: number) => { read: boolean, open: { issue: number, since: string | null }[] }, files: any[], notRead: string[] }} o
 */
function holdsRow(c, { trains, blocksOf, files, notRead }) {
  const prev = c ? previousTrain(trains, c) : below(trains, null);
  const tail = prev ? blocksOf(Number(prev.train)) : null;
  return {
    train: c?.train ?? null,
    version: c?.version ?? null,
    previous: prev?.train ?? null,
    previous_state: prev?.state ?? null,
    holds: [...(tail?.open ?? []).map((b) => ({ from: `blocks:${b.issue}`, train: prev?.train ?? null, issue: b.issue, env: null, files: null, since: b.since })), ...files],
    unread: [...(c && !c.version ? [`#${c.train} has no version, so its previous train is not known`] : []), ...(prev && !tail?.read ? [`#${prev.train}'s sub-issues: the station has not read their Blocks lines`] : []), ...notRead],
  };
}
