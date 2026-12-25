// Pure but for the injected `callTool`: the server's stdio client, or `$.mcp.call` in a mod. A heavy patch merges into
// whatever record is current when it ends, so nobody waits for the journal.
import { changeOf, vnum } from './base.mjs';
import { trendTrains } from './quality.mjs';

const QUICK = Object.freeze(['status', 'waiting', 'manual_tail', 'depot', 'telemetry']);
export const HEAVY = Object.freeze(['board', 'railgun', 'review_yield']);
/** The Telemetry tab's journal tools (#1268, #1269), read side by side with every heavy read; compute_costs per train. */
/** @type {readonly { name: string, args?: object }[]} */
const QUALITY_TOOLS = Object.freeze([{ name: 'scorecard' }, { name: 'compute_costs', args: { grain: 'train' } }, { name: 'tests_trend' }, { name: 'coverage' }, { name: 'flaky_files' }, { name: 'slowest_files' }, { name: 'static_analysers' }]);
/** The Dispatcher's strip and inbox (#1275): read with every heavy read, and on their own once a minute. */
const WATCH = Object.freeze(['health', 'notifications']);
const KEPT = Object.freeze([...HEAVY, ...QUALITY_TOOLS.map((t) => t.name), ...WATCH]);
export const HEAVY_EVERY_MS = 10 * 60 * 1000;
export const HEALTH_EVERY_MS = 60 * 1000;
const COSTS_TRAINS = 12;
/** The per-train maps the heavy phase writes: a quick phase keeps them, a heavy patch merges into them. */
const PER_TRAIN = Object.freeze(['ride_check', 'costs_by_train', 'train_quality', 'rail_by_train', 'yield_by_train']);

/**
 * #2422: a reader that draws less selects its reads; left out, every read is made, as the Factory Center's. `tools` names the
 * tools read, the per-train ones aside; `shown(raw)` names the one train whose figures are read, and no other train's figures,
 * costs or trend reads are made.
 * @typedef {{ tools?: readonly string[], shown?: (raw: any) => number | null }} Reads
 * @typedef {{ tools: readonly string[] | null, trains: number[] | null }} Selected the selection as the record keeps it
 */
/** @param {readonly string[] | null | undefined} tools @returns {(name: string) => boolean} */
const picks = (tools) => (name) => !tools || tools.includes(name);
/** @param {any} raw @param {Reads | undefined} reads @returns {Selected | null} */
function selectedOf(raw, reads) {
  if (!reads) return null;
  const shown = reads.shown && raw.calls.status?.ok ? reads.shown(raw) : null;
  return { tools: reads.tools ?? null, trains: reads.shown ? (shown == null ? [] : [shown]) : null };
}

/** #2264: a head-only train's change identity is its roster's, so a train read with and then without its cars has not moved. */
const stateKeys = (status) => new Map((status?.trains ?? []).map((t) => [t.train, `${t.state}|${changeOf(t)}`]));

export function changedTrains(beforeStatus, nowStatus) {
  if (!beforeStatus || !nowStatus) return [];
  const a = stateKeys(beforeStatus);
  const b = stateKeys(nowStatus);
  // #1856: a train the status dropped (closed) moved too, so its board row is read again before the next full read.
  return [...[...b].filter(([n, k]) => a.get(n) !== k).map(([n]) => n), ...[...a.keys()].filter((n) => !b.has(n))];
}

/** #2331: a record's own good status, else the last good one it carries through failed reads. */
const seenStatus = (raw) => raw?.calls?.status?.data?.status ?? raw?.status_seen;

export function heavyPlan({ prev, mode, changed, now }) {
  const at = prev?.heavy_at ? Date.parse(prev.heavy_at) : NaN;
  if (mode === 'full') return { all: true, trains: changed, why: 'asked' };
  if (!prev?.calls?.board?.ok) return { all: true, trains: changed, why: 'none yet' };
  if (!Number.isFinite(at) || now - at >= HEAVY_EVERY_MS) return { all: true, trains: changed, why: 'every 10 minutes' };
  if (changed.length) return { all: false, trains: changed, why: `moved: ${changed.map((n) => '#' + n).join(' ')}` };
  const healthAt = prev.health_at ? Date.parse(prev.health_at) : NaN;
  if (!(now - healthAt < HEALTH_EVERY_MS)) return { all: false, trains: [], why: 'health older than a minute', health: true };
  return { all: false, trains: [], why: 'nothing moved' };
}

const trainsOf = (raw) => (raw?.calls?.status?.ok ? (raw.calls.status.data.status.trains ?? []) : []);
const inState = (trains, state) => trains.filter((t) => t.state === state);
const newestFirst = (trains) => [...trains].sort((a, b) => vnum(b.version) - vnum(a.version));
const okWord = (r) => (r.ok ? 'ok' : 'ERR');

const asking = (callTool, log) => async (name, args) => {
  const r = await callTool(name, args);
  const which = args?.trains ? ` #${args.trains.join(',#')}` : '';
  const call = `${name}${args?.train ? ` #${args.train}` : which}`;
  log(`${call} ${okWord(r)} ${r.ms} ms`, { call, ok: r.ok, ms: r.ms });
  return r;
};

/** #1408: BigQuery answers the status MCP's calls side by side, this many at once; the SQLite journal reads synchronously
 * there, so a second call only waits behind the first while its timeout runs: one at a time until an answer reads BigQuery. */
export const CALLS_AT_ONCE = 4;
/** Jobs started in the order asked, at most `limit` at once; `widen` raises the limit. @param {number} limit */
export function bounded(limit) {
  const s = { limit, running: 0, queue: [] };
  const next = () => {
    if (s.running >= s.limit || !s.queue.length) return;
    s.running += 1;
    const { job, resolve, reject } = s.queue.shift();
    Promise.resolve().then(job).then(resolve, reject).finally(() => {
      s.running -= 1;
      next();
    });
  };
  /** @type {(<T>(job: () => Promise<T>) => Promise<T>) & { widen: (n: number) => void }} */
  return Object.assign((job) => new Promise((resolve, reject) => {
    s.queue.push({ job, resolve, reject });
    next();
  }), {
    widen: (n) => {
      s.limit = Math.max(s.limit, n);
      while (s.running < s.limit && s.queue.length) next();
    },
  });
}

const sideBySide = (r) => r?.data?.journal?.store === 'bigquery';

/** #1407: asked, no answer yet: no error and no moment. */
const PENDING =Object.freeze({ ok: false, pending: true, error: null, ms: 0 });

const keptHeavy = (prev, picked) => Object.fromEntries(KEPT.filter(picked).map((name) => {
  const p = prev?.calls?.[name];
  return [name, p && !p.pending ? { ...p, kept_from: p.kept_from ?? prev.heavy_at ?? prev.fetched_at } : PENDING];
}));
const keptPerTrain = (prev) => Object.fromEntries(PER_TRAIN.map((k) => [k, { ...(prev?.calls?.[k] ?? {}) }]));
const newestArrived = (trains) => newestFirst(inState(trains, 'arrived')).slice(0, 1).map((t) => t.train);
const rideTrains = (trains) => [...inState(trains, 'running').map((t) => t.train), ...newestArrived(trains)];
/** #1497: a saved ride check is kept only for a train `rideChecks` reads again, so an older arrived train's card cannot stay stale. */
const keptRides = (rides, trains) => {
  const keep = new Set(rideTrains(trains).map(String));
  return Object.fromEntries(Object.entries(rides).filter(([n]) => keep.has(n)));
};

/**
 * #2422: a moved train a selection still draws: the shown one, one the status dropped (its board row turns closed, #1856), the
 * newest arrived (its ride check). @param {any} raw @param {number[]} shown @returns {(n: number) => boolean}
 */
function drawnMoved(raw, shown) {
  const trains = trainsOf(raw);
  const arrived = newestArrived(trains);
  return (n) => shown.includes(n) || arrived.includes(n) || !trains.some((t) => t.train === n);
}

/** @param {any} raw @param {any} plan @param {Selected | null} sel */
function dueOf(raw, plan, sel) {
  const trains = sel?.trains ? plan.trains.filter(drawnMoved(raw, sel.trains)) : plan.trains;
  const unread = (sel?.trains ?? inState(trainsOf(raw), 'running').map((t) => t.train)).filter((n) => !raw.calls.train_quality[n]);
  const due = plan.all || trains.length || plan.health || unread.length ? { ...plan, trains: [...new Set([...trains, ...unread])] } : null;
  return due && sel ? { ...due, reads: sel } : due;
}

function dueWords(due) {
  if (!due) return 'nothing due';
  return due.all ? 'all' : `trains ${due.trains.join(',')}`;
}

const recordOf = (prev, mode, now, todo) => ({ fetched_at: new Date(now).toISOString(), mode, calls: {}, todo: todo ?? prev?.todo ?? null, heavy_at: prev?.heavy_at ?? null, health_at: prev?.health_at ?? null });

/**
 * The quick phase: the snapshot's tools; every heavy part kept from `prev`; what the heavy phase should do next in `heavy_due`.
 * @param {(name: string, args?: object) => Promise<any>} callTool @param {any} prev
 * @param {{ mode?: string, now?: number, todo?: any, log?: (line: string) => void, reads?: Reads }} [o]
 */
export async function refreshQuick(callTool, prev, { mode = 'auto', now = Date.now(), todo, log = () => {}, reads } = {}) {
  const raw = recordOf(prev, mode, now, todo);
  const ask = asking(callTool, log);
  const picked = picks(reads?.tools);
  for (const name of QUICK.filter(picked)) raw.calls[name] = await ask(name);
  Object.assign(raw.calls, keptHeavy(prev, picked), keptPerTrain(prev));
  if (raw.calls.status?.ok) raw.calls.ride_check = keptRides(raw.calls.ride_check, trainsOf(raw));
  const seen = seenStatus(prev);
  if (seen && !raw.calls.status?.ok) raw.status_seen = seen;
  raw.changed = changedTrains(seen, raw.calls.status?.data?.status);
  const plan = heavyPlan({ prev, mode, changed: raw.changed, now });
  raw.heavy_due = dueOf(raw, plan, selectedOf(raw, reads));
  log(`heavy: ${dueWords(raw.heavy_due)} (${plan.why})`);
  return raw;
}

function boardFor(board, figs) {
  const rows = [...board.data.trains];
  for (const [n, f] of Object.entries(figs)) {
    const fresh = f.board.ok ? f.board.data.trains?.find((t) => t.train === Number(n)) : null;
    if (!fresh) continue;
    const i = rows.findIndex((t) => t.train === fresh.train);
    if (i >= 0) rows[i] = fresh;
    else rows.push(fresh);
  }
  return { ...board, kept_from: undefined, data: { ...board.data, trains: rows } };
}

const due = (plan, have, n) => plan.all || plan.trains.includes(n) || !have?.[n];

/** The running train and the newest arrived one, afresh with every heavy read; a train whose figures were read is skipped. */
async function rideChecks(ask, raw, { plan, trains, figured, sel }) {
  // #2422: a selection reads no running train's ride check, which only the page draws (triage.mjs rideItems).
  const ns = (sel?.trains ? newestArrived(trains) : rideTrains(trains)).filter((n) => !figured.has(n) && due(plan, raw.calls.ride_check, n));
  return Object.fromEntries(await Promise.all(ns.map(async (n) => [n, await ask('ride_check', { train: n })])));
}

const costTrains = (plan, trains, figured) => (plan.all ? newestFirst(trains.filter((t) => t.state !== 'draft')).slice(0, COSTS_TRAINS).map((t) => t.train).filter((n) => !figured.has(n)) : []);

async function costsFor(ask, ns) {
  const got = await Promise.all(ns.map(async (n) => [n, await ask('cost_per_car', { train: n })]));
  return Object.fromEntries(got.filter(([, c]) => c.ok));
}

/** One railgun read of several trains, split into each train's answer as `railgun { train }` gives it. */
function railByTrain(r, ns) {
  if (!r.ok) return {};
  return Object.fromEntries(ns.map((n) => [n, { ...r, data: { ...r.data, trains: (r.data.trains ?? []).filter((x) => x.train_issue === n), cars: (r.data.cars ?? []).filter((c) => c.train_issue === n), weeks: null } }]));
}

const yieldsFor = async (ask, ns) => Object.fromEntries((await Promise.all(ns.map(async (n) => [n, await ask('review_yield', { train: n })]))).filter(([, y]) => y.ok));

const figuredTrains = (raw, plan, trains, sel) => new Set(sel?.trains ? [...plan.trains, ...sel.trains.filter((n) => due(plan, raw.calls.train_quality, n))] : [...plan.trains, ...inState(trains, 'running').filter((x) => due(plan, raw.calls.train_quality, x.train)).map((t) => t.train)]);

async function figuresFor(ask, figured, { now, log }) {
  return Object.fromEntries(await Promise.all([...figured].map(async (n) => {
    const f = await trainFigures(ask, n, now);
    log(`train figures #${n} read`);
    return [n, f];
  })));
}

/** Once the fresh board answers: the trend trains' cost splits, review yields and one railgun read of their cars. */
async function trendReads(ask, raw, { plan, trains, board, skip, asked, sel }) {
  const history = plan.all && !sel?.trains;
  const fresh = history ? await board : null;
  // #1517: the board's finished trains, closed ones too, which the status leaves out; the status's when no board was read.
  const ns = history ? trendTrains([fresh, raw.calls.board].find((b) => b?.ok)?.data.trains ?? trains, trains) : [];
  const reads = Promise.all([costsFor(ask, ns.filter((n) => !skip.has(n))), yieldsFor(ask, ns), ns.length ? ask('railgun', { trains: ns }) : null]);
  asked();
  const [costs, yields, rail] = await reads;
  return { ns, costs, yields, rail };
}

/** #1555: a full read keeps the trend trains' yields alone, the kept one where its read failed, so the map never grows. */
const trendYields = (kept, yields, ns) => Object.fromEntries(ns.map((n) => [n, yields[n] ?? kept?.[n]]).filter(([, y]) => y));
const replaces = (k, patch) => !PER_TRAIN.includes(k) || (k === 'yield_by_train' && patch.heavy_at);

/** The quick per-train reads asked first; each figured train's figures and the trends' reads after. */
async function trainReads(ask, raw, { plan, trains, now, log, board, asked, sel }) {
  const figured = figuredTrains(raw, plan, trains, sel);
  const costNs = sel?.trains ? [] : costTrains(plan, trains, figured);
  const quick = Promise.all([rideChecks(ask, raw, { plan, trains, figured, sel }), costsFor(ask, costNs)]);
  const trend = trendReads(ask, raw, { plan, trains, board, asked, sel, skip: new Set([...costNs, ...figured]) });
  const [[rides, costs], figs, { ns, costs: trendCosts, yields, rail }] = await Promise.all([quick, figuresFor(ask, figured, { now, log }), trend]);
  /** @type {Record<string, any>} */
  // #2422: a selection figures a train it shows, a draft one too, whose ride check no ride card may draw (keptRides).
  const figRides = sel?.trains ? keptRides(perTrain(figs, 'ride_check'), trains) : perTrain(figs, 'ride_check');
  const calls = { ride_check: { ...rides, ...figRides }, costs_by_train: { ...costs, ...trendCosts, ...perTrain(figs, 'cost_per_car') }, rail_by_train: rail ? railByTrain(rail, ns) : {}, yield_by_train: plan.all ? trendYields(raw.calls.yield_by_train, yields, ns) : yields, train_quality: Object.fromEntries(Object.entries(figs).map(([n, f]) => [n, keptQuality(raw.calls.train_quality?.[n], f.quality)])) };
  if (!plan.all && plan.trains.length && raw.calls.board?.ok) calls.board = boardFor(raw.calls.board, figs);
  return calls;
}

/** #1408, measured on the SQLite journal, each alone: the Dispatcher's strip and inbox and the board the Telemetry tab's first
 * chart draws first (1.7, 0.1 and 9 s); the slowest after every per-train read (scorecard 180 s, railgun and review_yield with
 * no train past 240 s), and after a train's figures and the trends' railgun read, slow too (254 and 222 s). */
const FIRST = Object.freeze(['health', 'notifications', 'board']);
const LAST = Object.freeze(['railgun', 'review_yield', 'scorecard']);
const rank = (name) => (FIRST.includes(name) ? FIRST.indexOf(name) : FIRST.length);
const keptTools = (plan) => [...WATCH.map((name) => ({ name })), ...(plan.all ? [...HEAVY.map((name) => ({ name })), ...QUALITY_TOOLS] : [])].sort((a, b) => rank(a.name) - rank(b.name));
/** #1856: findings already read stay read when their next read fails, marked with the read they are kept from. */
const keptQuality = (prev, q) => (q.findings?.ok === false && prev?.findings?.ok ? { ...q, findings: { ...prev.findings, kept_from: prev.findings.kept_from ?? prev.read_at } } : q);
const perTrain = (figs, part) => Object.fromEntries(Object.entries(figs).filter(([, f]) => f[part].ok).map(([n, f]) => [n, f[part]]));

function counting(ask, total, progress) {
  const count = { done: 0, total };
  progress({ ...count });
  return async (name, args) => {
    const r = await ask(name, args);
    count.done += 1;
    progress({ ...count });
    return r;
  };
}

/**
 * The heavy phase: the journal's reads `raw.heavy_due` asks for, as a patch of the heavy parts.
 * @param {(name: string, args?: object) => Promise<any>} callTool @param {any} raw
 * @param {{ now?: number, log?: (line: string, call?: { call: string, ok: boolean, ms: number }) => void, progress?: (count: { done: number, total: number }) => void, onPart?: (part: { calls: Record<string, any> }) => void, limit?: number }} [o]
 */
export async function refreshHeavy(callTool, raw, { now = Date.now(), log = () => {}, progress = () => {}, onPart = () => {}, limit = CALLS_AT_ONCE } = {}) {
  const plan = raw.heavy_due;
  const patch = { calls: {}, heavy_at: null, health_at: null };
  if (!plan) return patch;
  const slot = bounded(1);
  const ask = asking((name, args) => slot(async () => {
    const r = await callTool(name, args);
    if (sideBySide(r)) slot.widen(limit);
    return r;
  }), log);
  const sel = plan.reads ?? null;
  const picked = picks(sel?.tools);
  const tools = keptTools(plan).filter((t) => picked(t.name));
  const kept = counting(ask, tools.length, progress);
  const asked = {};
  const read = (tools) => Promise.all(tools.map(({ name, args }) => {
    asked[name] = kept(name, args).then((r) => {
      patch.calls[name] = r;
      onPart({ calls: { [name]: r } });
      return r;
    });
    return asked[name];
  }));
  const early = read(tools.filter((t) => !LAST.includes(t.name)));
  /** #1408: the slowest reads are asked after the trends' reads, which wait for the board (#1517). */
  let trendsAsked;
  const queued = new Promise((resolve) => { trendsAsked = resolve; });
  const perTrainCalls = trainReads(ask, raw, { plan, trains: trainsOf(raw), now, log, board: asked.board, asked: trendsAsked, sel });
  const late = queued.then(() => read(tools.filter((t) => LAST.includes(t.name))));
  const [, calls] = await Promise.all([early, perTrainCalls, late]);
  Object.assign(patch.calls, calls);
  patch.health_at = new Date(now).toISOString();
  if (plan.all) patch.heavy_at = patch.health_at;
  return patch;
}

/** Merge a heavy patch into the current record: whole views replace, per-train maps merge. */
export function mergeHeavy(raw, patch) {
  for (const [k, v] of Object.entries(patch.calls ?? {})) raw.calls[k] = replaces(k, patch) ? v : { ...(raw.calls[k] ?? {}), ...v };
  if (patch.heavy_at) raw.heavy_at = patch.heavy_at;
  if (patch.health_at) raw.health_at = patch.health_at;
  raw.heavy_due = null;
  return raw;
}

export function failPending(raw, error) {
  for (const [k, v] of Object.entries(raw?.calls ?? {})) if (v?.pending) raw.calls[k] = { ok: false, error, ms: 0 };
  return raw;
}

export async function refresh(callTool, prev, o = {}) {
  const raw = await refreshQuick(callTool, prev, o);
  return mergeHeavy(raw, await refreshHeavy(callTool, raw, o));
}

const PARTS = Object.freeze(['board', 'ride_check', 'cost_per_car', 'review_yield', 'railgun', 'car_facts']);

/** A part of train_figures as its own tool answers, `{ ok, data }`; its `{ why }` is that part's error. */
function partOf(fig, part) {
  if (!fig.ok) return { ok: false, error: fig.error, ms: fig.ms };
  const p = fig.data?.[part];
  return p && !p.why ? { ok: true, data: p, ms: fig.ms } : { ok: false, error: p?.why ?? `train_figures gave no ${part}`, ms: fig.ms };
}

/** @returns {Promise<Record<string, any>>} */
async function trainFigures(callTool, n, now) {
  const [findings, fig] = await Promise.all([callTool('findings', { train: n }), callTool('train_figures', { train: n })]);
  /** @type {Record<string, any>} */
  const f = Object.fromEntries(PARTS.map((p) => [p, partOf(fig, p)]));
  f.quality = { review_yield: f.review_yield, railgun: f.railgun, cost_per_car: f.cost_per_car, car_facts: f.car_facts, findings, read_at: new Date(now).toISOString() };
  return f;
}

export async function readTrainQuality(callTool, raw, n, { now = Date.now() } = {}) {
  const f = await trainFigures(callTool, n, now);
  raw.calls.train_quality = { ...(raw.calls.train_quality ?? {}), [n]: keptQuality(raw.calls.train_quality?.[n], f.quality) };
  if (f.cost_per_car.ok) raw.calls.costs_by_train = { ...(raw.calls.costs_by_train ?? {}), [n]: f.cost_per_car };
  if (f.ride_check.ok) raw.calls.ride_check = { ...(raw.calls.ride_check ?? {}), [n]: f.ride_check };
  return raw;
}
