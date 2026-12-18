// Pure: no DOM, no Node, no HTML; text is Markdown, so a page and a Claude Mod pane draw the same models (#1253).

const KIND_ICON = Object.freeze({ ambulance: '🚑💉', cart: '🛒', standard: '🚅' });
export const iconOf = (kind) => KIND_ICON[kind] ?? KIND_ICON.standard;

/** A range `0.7.25–0.7.26` sorts by its newest endpoint (#1517); four parts always, so `0.5.18.1` sorts under `0.5.19` (#1765). */
export const vnum = (v) => [...String(v ?? '').split('–').at(-1).split('.').map(Number), 0, 0, 0].slice(0, 4).reduce((s, x) => s * 1000 + (x || 0), 0);
export const byVersion = (a, b) => vnum(a.version) - vnum(b.version);
export const hash = (s) => {
  let h = 5381;
  for (const c of String(s)) h = ((h << 5) + h + c.charCodeAt(0)) | 0;
  return (h >>> 0).toString(36);
};
export const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
export const round = (v, d = 2) => (v == null ? null : Math.round(v * 10 ** d) / 10 ** d);
export const median = (xs) => {
  const a = xs.filter((x) => x != null).sort((p, q) => p - q);
  if (!a.length) return null;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};
/** A sum of the known values; null when none is known, never 0. */
export const sumKnown = (xs, d = 2) => {
  const known = xs.filter((v) => v != null);
  return known.length ? round(known.reduce((a, v) => a + v, 0), d) : null;
};
/** A whole number, or null when it is unknown: Math.round(null) is 0, never unknown. */
export const whole = (v) => (num(v) == null ? null : Math.round(v));
export const pctOf = (v) => (num(v) == null ? null : Math.round(100 * v));
export const centsOf = (v) => (num(v) == null ? null : round(v, 2));
const dataOf = (raw, k) => (raw?.calls?.[k]?.ok ? raw.calls[k].data : null);
/** #1981: an unticked Authority holds the merges, never the start; the core imports nothing, so authority.mjs's test is inlined. */
export const isAuthority = (/** @type {{ name?: unknown }} */ b) => /^Authority\b/i.test(String(b?.name ?? '').trim());
/** @param {unknown} go @param {{ name?: unknown, ticked?: unknown }[] | null} [boxes] */
export const allBoxes = (go, boxes = null) => (Array.isArray(boxes) && boxes.length ? boxes.some((b) => !isAuthority(b)) && boxes.every((b) => b?.ticked || isAuthority(b)) : typeof go === 'string' && go.length > 0 && /^x+$/i.test(go));
export const agentless = (r) => String(r ?? '').replace(/_agentic$/, '');
export const whoOf = (reviewer) => agentless(String(reviewer).replace(/\s*(close-out|grill)\s*/i, '')).trim();
export const stageOf = (reviewer) => {
  if (/close-out/i.test(reviewer)) return 'close-out';
  return /grill/i.test(reviewer) ? 'grill' : 'cars';
};
export const STAGE_ORDER = Object.freeze({ 'close-out': 0, cars: 1, grill: 2 });
export const readOf = (own, rows) => {
  if (own) return 'this train';
  return rows.length ? 'the newest rows' : null;
};
/** A plan's grill reviews the plan before a train rides, not the train's work. */
export const isGrill = (reviewer) => /grill/i.test(String(reviewer ?? ''));

/** A budget's "not measured" (#1599): its reason, or null. Here, not in telemetry.mjs, which imports this file. */
export const unmeasuredOf = (c) => (c?.ok && c.data?.journal?.measured === false ? c.data.journal.why : null);

/** The review_yield rows of one train: its own read when it measured, else the newest rows, with why its own was not measured (#1615). */
export function trainYield(raw, n) {
  const q = raw?.calls?.train_quality?.[n]?.review_yield;
  const unmeasured = unmeasuredOf(q);
  const own = !!q?.ok && unmeasured == null;
  const rows = own ? q.data.reviewers : (raw?.calls?.review_yield?.data?.reviewers ?? []).filter((r) => r.train_issue === n);
  return { q, own, rows, unmeasured };
}

/** Where a train's review rows came from; a per-train read that measured nothing says why. */
export const yieldReadOf = ({ own, rows, unmeasured }) => (unmeasured == null ? readOf(own, rows) : [`not measured: ${unmeasured}`, readOf(false, rows)].filter(Boolean).join('; '));

export function indexOf(raw) {
  const st = dataOf(raw, 'status');
  const S = st?.status ?? null;
  const trains = [...(S?.trains ?? [])];
  const depot = dataOf(raw, 'depot');
  const board = dataOf(raw, 'board');
  const ix = {
    raw, S, snap: st?.snapshot ?? null, trains,
    trainOf: new Map(trains.map((t) => [t.train, t])),
    depotOf: new Map((depot?.trains ?? []).map((t) => [t.train, t])),
    boardOf: new Map((board?.trains ?? []).map((t) => [t.train, t])),
    board, depot, rail: dataOf(raw, 'railgun'), tele: dataOf(raw, 'telemetry')?.telemetry ?? null, yieldRows: dataOf(raw, 'review_yield')?.reviewers ?? null,
  };
  ix.identityOf = (n) => ix.trainOf.get(n) ?? ix.boardOf.get(n) ?? null;
  ix.tailOpen = (t) => ix.depotOf.get(t.train)?.depot === 'open';
  ix.running = trains.filter((t) => t.state === 'running');
  ix.queue = trains.filter((t) => ['ready', 'draft'].includes(t.state)).sort(byVersion);
  ix.arrived = trains.filter((t) => t.state === 'arrived').sort(byVersion);
  return ix;
}

/**
 * #2264: a head-only train (the pane's light status, #2255) carries `head_only: { done, total, last_at, change }` in place of
 * its roster; its `cars` are never read. Null for a head-only train or one with no roster: an omitted roster, never an empty one.
 * @param {any} t @returns {any[] | null}
 */
export const rosterOf = (t) => (t?.head_only || !Array.isArray(t?.cars) ? null : t.cars);
/** The change identity of a roster, the one a head-only train carries, so a train read either way compares. @param {any[]} cars */
export const carsChange = (cars) => hash(cars.map((c) => `${c.car}:${c.state}`).join(','));
/** @param {any} t @returns {string | null} */
export const changeOf = (t) => {
  const cars = rosterOf(t);
  return cars ? carsChange(cars) : t?.head_only?.change ?? null;
};
const carsDone = (t) => rosterOf(t)?.filter((c) => c.state === 'merged').length ?? num(t.head_only?.done);
const carsTotal = (t) => rosterOf(t)?.length ?? num(t.head_only?.total);
const newestOf = (cars) => cars.flatMap((c) => [c.workflow?.at, ...(c.moments ?? []).map((m) => m.at)]).filter(Boolean).sort().at(-1);
const unreadOf = (t) => (rosterOf(t) ? {} : { cars_unread: true, change: changeOf(t) });
const lastAt = (t) => {
  const cars = rosterOf(t);
  return t.heartbeat?.at ?? (cars ? newestOf(cars) : t.head_only?.last_at) ?? null;
};
export const nowOf = (ix) => Date.parse(ix.raw?.fetched_at ?? '') || Date.now();

/** #1990: where the State line and the journal disagree, which state is shown and why; null in a snapshot written before it. */
const checkOf = (t) => t.state_check ?? null;

/**
 * #2256: the running train's remote-access line, drawn from the host adapter's fact alone; null where none was read or the host has none.
 * @returns {{ state: string, md: string } | null}
 */
function remoteLineOf(ix, t) {
  const r = t.state === 'running' ? (ix.S?.machine?.conductors ?? []).find((c) => c?.train === t.train)?.remote : null;
  if (!r?.applicable || !r.label) return null;
  if (r.state === 'missing') return { state: 'missing', md: `started without ${r.label}${r.remedy ? `; the fix: ${r.remedy}` : ''}` };
  return r.state === 'on' ? { state: 'on', md: `${r.label} on account ${r.account ? `\`${r.account}\`` : 'not read'}` } : null;
}

export function trainSummary(ix, t) {
  const disp = (ix.S?.dispatch ?? []).find((d) => d.train === t.train);
  return {
    n: t.train, kind: t.kind ?? 'standard', icon: iconOf(t.kind), state: t.state, state_check: checkOf(t), tail: t.state === 'arrived' && ix.tailOpen(t),
    version: t.version ?? null, name: t.short_name ?? '', cars_done: carsDone(t), cars_total: carsTotal(t), last_at: lastAt(t),
    ...unreadOf(t),
    go_all: allBoxes(t.go, t.go_boxes), go: t.go ?? null, waits_for: disp?.previous ?? null, held_by: disp?.holds?.length ?? 0,
    manual_open: t.manual?.open?.length ?? 0,
    pct: t.progress?.pct ?? null,
    liveness: livenessOf(t, nowOf(ix), ix.S?.waiting ?? []),
    remote: remoteLineOf(ix, t),
  };
}

const DOT_CLASS = Object.freeze({ '●': 'done', '◐': 'doing', '○': 'todo', '?': 'unknown', '—': 'skipped' });

/** #1323: the snapshot's progress, as tw counts it (train/status/progress.mjs), its dots as the page's classes; null when it carries none. */
export function progressView(p) {
  if (!p) return null;
  return { stages: p.stages.map((g) => ({ ...g, dots: [...g.dots].map((d) => DOT_CLASS[d] ?? 'unknown') })), done: p.done, of: p.of, pct: p.pct, current: p.current };
}

function livenessLevel(state, quiet) {
  if (state !== 'running') return 'idle';
  if (quiet == null) return 'unknown';
  if (quiet < 15) return 'live';
  return quiet < 45 ? 'quiet' : 'stalled';
}

/** #1875: "held by" names its first hold, then counts the rest. */
export const heldBy = (holds) => `held by ${holds[0]}${holds.length > 1 ? ` +${holds.length - 1} more` : ''}`;

const OWNER_KINDS = ['release_go', 'question', 'refused', 'blocked', 'merge', 'closeout', 'manual'];
const waitMd = (w) => (w.kind === 'release_go' ? w.what : `waits: ${w.car && (w.kind === 'refused' || w.kind === 'blocked') ? `car #${w.car} ${w.kind}: ` : ''}${w.what}`);

/** #1949: a numbered box is the conductor's to tick, so only a journal step the owner clears holds for them. */
const OWNER_HOLDS = ['step_open', 'step_kind'];
/** The close-out's holds a person clears; its train still running, or a fact not read, is none (#1875 S1). */
const ownerHolds = (c) => (Array.isArray(c?.hold_items) ? c.hold_items.filter((h) => OWNER_HOLDS.includes(h.hold)).map((h) => h.text) : (c?.holds ?? []).filter((h) => !/^its train is |not read$|^no numbered step found$|^step \S+ open$/.test(h)));

/** #1875: the hold that explains a running train's quiet, the owner's go first; a gate's WAIT lifts by itself and is none. */
export function ownerWaitOf(t, waiting = []) {
  const holds = ownerHolds(t.closeout);
  const said = [...waiting.filter((w) => w?.train === t.train && OWNER_KINDS.includes(w.kind)), ...(holds.length ? [{ kind: 'closeout', what: `close-out ${heldBy(holds)}` }] : [])];
  const w = said.sort((a, b) => OWNER_KINDS.indexOf(a.kind) - OWNER_KINDS.indexOf(b.kind))[0];
  return w ? { kind: w.kind, md: waitMd(w), link: w.link ?? null, action: w.action ?? null } : null;
}

export function livenessOf(t, now = Date.now(), waiting = []) {
  const at = lastAt(t);
  const quiet = at ? Math.max(0, Math.round((now - Date.parse(at)) / 60000)) : null;
  const wait = t.state === 'running' ? ownerWaitOf(t, waiting) : null;
  // #1875: a train no dispatcher started (roles null; absent before #1106) is run by hand, its heartbeat the only beat.
  return { at, quiet_min: quiet, level: wait ? 'waits' : livenessLevel(t.state, quiet), line: t.heartbeat?.line ?? null, wait, hand: t.state === 'running' && t.roles === null };
}
