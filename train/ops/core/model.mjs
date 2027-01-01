import { LEGACY, sourceRepo, templatesOf } from '../../../lib/code-host/remotes.mjs';
import { isFinished } from '../../train-states.mjs';
import { byVersion, heldBy, iconOf, indexOf, isAuthority, livenessOf, nowOf, num, progressView, rosterOf, round, sumKnown, trainSummary, vnum, whole } from './base.mjs';
import { carTable, closeoutReviews, reviewTable } from './cars.mjs';
import { byArrival, currentRun, qualityDetail, qualityGaps, qualityTrends, qualityView, reviewerTrends, rhythmView, writesHere } from './quality.mjs';
import { starView } from './star.mjs';
import { telemetryView } from './telemetry.mjs';
import { todoTasks, todoView } from './todo.mjs';
import { tailsView, triageItems } from './triage.mjs';

const MODEL_VERSION = 1;

const PARTS = Object.freeze([['review_usd', 'reviews'], ['test_usd', 'tests'], ['session_usd', 'developer session']]);

/** The snapshot's cost row names no test author: with every other part known, only it can be missing (project-fields.mjs costRow). */
function missingOf(row) {
  if (!row || row.usd != null) return [];
  const unknown = PARTS.filter(([k]) => row[k] == null).map(([, part]) => part);
  if (unknown.length === PARTS.length) return [];
  return unknown.length ? unknown : ['test author'];
}

/** #2595: three figures, each over the cars it is known for; a car is priced only by its API-equivalent. */
function costOf(ix, n) {
  const cars = ix.boardOf.get(n)?.cars ?? [];
  const valueOf = (c, field) => num(c.values?.[field]);
  const figure = (field) => {
    const known = cars.map((c) => valueOf(c, field)).filter((v) => v != null);
    return { usd: sumKnown(known), known: known.length, unknown: cars.length - known.length };
  };
  const [toPay, reviewsTests, api] = ['To Pay (USD)', 'Cost (USD)', 'API price (USD)'].map(figure);
  if (!toPay.usd && !reviewsTests.known && !api.known) return null;
  const rows = new Map((ix.S?.costs?.cars ?? []).filter((c) => c.train === n).map((c) => [c.car, c]));
  const parts = cars.filter((c) => valueOf(c, 'API price (USD)') == null).flatMap((c) => missingOf(rows.get(c.car)));
  const missing = [...new Set(parts)].map((part) => ({ part, cars: parts.filter((p) => p === part).length }));
  return { to_pay: toPay, reviews_tests: reviewsTests, api, missing, priced: api.known, of: cars.length };
}

function rideOf(rc) {
  if (!rc?.ok) return null;
  const rungs = rc.data.rungs;
  const not = rungs.filter((r) => r.mark !== '✅');
  const waiting = not.filter((r) => r.rung === 'cars' && r.mark === '⏳');
  const other = not.filter((r) => !waiting.includes(r)).map((r) => ({ mark: r.mark, rung: r.rung, md: r.text, neutral: r.mark === '⚪' }));
  return { verdict: rc.data.verdict, ticks: rungs.length - not.length, cars_waiting: waiting.length, other, kept_from: rc.kept_from ?? null };
}

const stepOf = (s) => ({ id: s.step_id ?? null, md: s.what, kind: s.kind ?? null });

function manualOf(manual) {
  if (!manual || !(manual.open?.length || manual.done?.length || manual.unread?.length)) return null;
  return { open: (manual.open ?? []).map(stepOf), unread: (manual.unread ?? []).map(stepOf), done: (manual.done ?? []).map(stepOf) };
}

function closeoutOf(c) {
  if (!c?.issue) return null;
  return { issue: c.issue, state: c.state, boxes: c.boxes?.count ?? null, boxes_open: c.boxes?.open?.length ?? 0, holds: c.holds ?? [], held: c.holds?.length ? heldBy(c.holds) : null };
}

const heartbeatOf = (h) => (h ? { at: h.at, line: h.line ?? '', load: h.load ?? null } : null);
const rolesOf = (r) => (r ? { conductor: r.conductor ?? null, developers: r.developers ?? null, executor: r.executor ?? null, helpers: r.helpers ?? null } : null);
/** #1647: the newest gate run, a STOP whose car is past it said nothing now, as the status line reads it (#1644 S2); #2264: with no roster, never shown as past. */
function gateOf(t) {
  const g = t.gate;
  if (!g) return null;
  const cars = rosterOf(t);
  const past = cars?.some((c) => c.car === g.car && (c.state === 'merged' || c.state === 'closed'));
  return { verdict: g.verdict, car: g.car ?? null, reason: g.reason ?? null, at: g.at ?? null, open: !past };
}
const speedOf = (rg) => (rg ? { lines_per_h: whole(rg.speed), lines: rg.lines, hours: round(rg.hours, 1), peak_cars: rg.peak_cars } : null);

/** #1407: the boxes in the issue's order, as the dispatcher's signal counts them: Authority left out, it holds the merges, never the start (#1981). */
function goOf(t) {
  const boxes = Array.isArray(t.go_boxes) && t.go_boxes.length ? t.go_boxes.filter((b) => !isAuthority(b)) : null;
  if (boxes) {
    const unticked = boxes.filter((b) => !b.ticked).map((b) => b.name);
    return { go_ticked: boxes.length - unticked.length, go_of: boxes.length, go_open: unticked, held: t.state === 'ready' && unticked.length > 0 };
  }
  const marks = /^[x-]+$/i.test(t.go ?? '') ? [...t.go] : [];
  const open = marks.flatMap((m, i) => (m === '-' ? [i + 1] : []));
  return { go_ticked: marks.length - open.length, go_of: marks.length, go_open: open.map((i) => `box ${i}`), held: t.state === 'ready' && open.length > 0 };
}

/** #1767: the train a queued one waits for, none once it has arrived or closed, as the signal's condition 2 reads it. */
const aheadOf = (d) => (d == null || isFinished(d.previous_state) ? null : d.previous ?? null);

const summaryOf = (ix, t) => ({ ...trainSummary(ix, t), ...goOf(t), waits_for: aheadOf((ix.S?.dispatch ?? []).find((d) => d.train === t.train)) });

export function trainDetail(raw, n, ix = indexOf(raw)) {
  const t = ix.trainOf.get(Number(n));
  if (!t) return null;
  const manual = t.manual ?? ix.depotOf.get(t.train)?.manual ?? null;
  return {
    ...summaryOf(ix, t),
    progress: progressView(t.progress),
    liveness: livenessOf(t, nowOf(ix), ix.S?.waiting ?? []),
    heartbeat: heartbeatOf(t.heartbeat),
    roles: rolesOf(t.roles),
    gate: gateOf(t),
    critical_path: t.critical_path ?? [],
    closeout: closeoutOf(t.closeout),
    speed: speedOf((ix.rail?.trains ?? []).find((r) => r.train_issue === t.train)),
    cost: costOf(ix, t.train),
    closeout_reviews: closeoutReviews(raw, t),
    review_table: reviewTable(raw, t),
    manual: manualOf(manual),
    ride: rideOf(raw?.calls?.ride_check?.[t.train]),
    ...carTable(raw, t, new Set(t.critical_path ?? []), ix),
  };
}

/** The system's display name by the factory's rule (lib/settings.mjs displayName): RT_SYSTEM_NAME, else the deployment's, else the repository's. */
const systemNameOf = (ix) => ix.S?.deployment?.system_name ?? ix.S?.deployment?.deployment ?? ix.snap?.deployment ?? (ix.snap?.repo ?? '').split('/').pop() ?? null;

function readAt(raw, ix, kept) {
  return { snapshot: ix.snap?.at ?? null, mcp: raw?.fetched_at ?? null, journal: raw?.heavy_at ?? kept ?? null, todo: raw?.todo?.read_at ?? null, todo_edited: raw?.todo?.data?.updatedAt ?? null, usage: ix.S?.machine?.windows?.read_at ?? null, health: raw?.health_at ?? null };
}

/** #2924: the snapshot's address templates, null where it says its host could not be read; one written before it had them is of the host it was then. With no snapshot, undefined: it says nothing of them. */
function urlsOf(ix) {
  const urls = ix.S?.deployment?.urls;
  if (urls !== undefined) return urls;
  return ix.snap?.repo ? LEGACY.templates(ix.snap.repo) : undefined;
}

/** A release's issue, wherever the product is: its `{owner}/{name}` is the source the release came from. */
const SYSTEM_ISSUE = templatesOf(sourceRepo('{owner}/{name}')).issue;

const identityOf = (raw, ix) => ({ model: MODEL_VERSION, repo: ix.snap?.repo ?? null, urls: urlsOf(ix), system_urls: { issue: SYSTEM_ISSUE, glossary: raw?.glossary ?? null }, version: raw?.server?.version ?? null, versions: ix.S?.deployment?.versions ?? null, activation: ix.S?.deployment?.activation ?? null, system_name: systemNameOf(ix) });
const copyOf = (v) => ({ store: v?.store ?? null, synced_at: v?.synced_at ?? null, stale: v?.stale === true });
const sourceOf = ([name, v]) => ({ name, label: name === 'local' ? 'session' : name, ok: !!v?.ok, age_s: v?.age_s ?? null, read_at: v?.read_at ?? null, error: v?.error ?? null, ...(name === 'journal' ? copyOf(v) : {}) });

/** #1537: a pill per source; the station's inputs are a part of what the session reads, so their failure is the session's. */
function sourcesOf(all) {
  const inputs = all.inputs;
  const local = inputs && !inputs.ok && all.local ? { ...all.local, ok: false, error: `the station's inputs: ${inputs.error ?? 'not read'}` } : all.local;
  return Object.entries({ ...all, local }).filter(([name, v]) => name !== 'inputs' && v).map(sourceOf);
}
const todoMeta = (todo) => (todo ? { ok: !!todo.ok, updated_at: todo.data?.updatedAt ?? null, error: todo.error ?? null, destination: todo.destination ?? null } : null);

/** #1414: null from a status MCP before the field; its `older` already covers a snapshot that names no writer. */
const writerView = (snap) => (snap?.writer ? { by: snap.writer.by ?? snap.by ?? null, version: snap.writer.version ?? null, older: snap.writer.older === true } : null);

const stateOf = (v) => {
  if (v.pending) return 'pending';
  return v.ok ? 'ok' : 'failed';
};

/** The per-train maps carry no `ok`: they are not answers. */
function toolsOf(calls) {
  const tools = Object.entries(calls).filter(([k, v]) => k !== 'ride_check' && v && 'ok' in v).map(([tool, v]) => ({ tool, state: stateOf(v), error: v.error ?? null }));
  return { tools, failed: tools.filter((t) => t.state === 'failed').map(({ tool, error }) => ({ tool, error })), pending: tools.filter((t) => t.state === 'pending').map((t) => t.tool) };
}

/** Where the data came from, and how fresh it is; `versions` are the factory's as the snapshot reads them, `version` the status MCP's own. */
function metaOf(raw, ix = indexOf(raw)) {
  const calls = raw?.calls ?? {};
  const kept = ['board', 'railgun', 'review_yield'].map((k) => calls[k]?.kept_from).filter(Boolean).sort()[0] ?? null;
  return {
    ...identityOf(raw, ix), fetched_at: raw?.fetched_at ?? null, mode: raw?.mode ?? null,
    snapshot_at: ix.snap?.at ?? null, writer: writerView(ix.snap), heavy_from: kept ?? raw?.heavy_at ?? null,
    read: readAt(raw, ix, kept),
    sources: sourcesOf(ix.S?.sources ?? {}),
    ...toolsOf(calls),
    todo: todoMeta(raw?.todo),
    status_error: ix.S ? null : calls.status?.error ?? 'no status',
  };
}

/** #1641: each queued train's sentence, so no renderer builds one from a null. */
function waitSaid(d, t) {
  if (d.train == null) return 'Nothing waits';
  const ahead = aheadOf(d) == null ? null : `#${d.previous}`;
  if (t?.state === 'draft' || (t && goOf(t).held)) return ahead ? `waits for its go boxes, then for ${ahead}` : 'waits for its go boxes';
  if (ahead) return `waits for ${ahead}`;
  return d.previous == null && d.version == null ? 'its previous train is not known' : 'next';
}

/** #2012: the snapshot's signal as the last tick read it (snapshot.mjs signalOf); null before any tick. */
const readingOf = (s) => (s ? { train: s.train ?? null, outcome: s.outcome ?? 'unread', first: s.first ?? null, at: s.at ?? null, last_tick: s.last_tick ?? null, next_tick: s.next_tick ?? null, silent_after: s.silent_after ?? null, ...(s.observed === true && { observed: true }) } : null);

function signalOf(ix) {
  const ledger = ix.S?.ledger;
  const said = (d) => waitSaid(d, ix.queue.find((t) => t.train === d.train));
  return {
    running: ix.running[0]?.train ?? null,
    reading: readingOf(ix.S?.signal),
    // #1829: with no train forming nothing waits, so nothing is held; the depot still reads the row's holds as the next train's.
    dispatch: (ix.S?.dispatch ?? []).map((d) => ({ train: d.train ?? null, waits_for: aheadOf(d), says: said(d), holds: d.train == null ? 0 : d.holds?.length ?? 0, unread: d.unread?.length ?? 0 })),
    tails: ix.arrived.filter(ix.tailOpen).map((t) => t.train),
    ledger: ledger ? { state: ledger.state, missing: !!(ledger.dev?.missing?.length || ledger.prod?.missing?.length) } : null,
    telemetry: ix.tele?.consent ?? null,
  };
}

/** A closed train is on the journal's board alone: its card from the board row (#1517). */
const closedOf = (b) => ({ n: b.train, kind: b.kind ?? 'standard', icon: iconOf(b.kind), state: 'closed', tail: false, version: b.version ?? null, name: b.short_name ?? '', cars_done: b.cars.filter((c) => c.values?.Status === 'Done').length, cars_total: b.cars.length, last_at: null });

/** A step id is `<issue>:<place>`, its issue where it is written; its words without the id and the quotes. */
const stepIssue = (id, train) => Number(/^(\d+):/.exec(id ?? '')?.[1]) || train;
const stepWords = (what) => /^\S+\s+"([\s\S]*)"$/.exec(what)?.[1] ?? what;
const openStep = (t, s) => ({ train: t.train, id: s.step_id ?? null, issue: stepIssue(s.step_id, t.train), md: stepWords(s.what ?? '') });

/** #2012: every train's open manual steps, the oldest train first, for the pane's head when nothing rides. */
const openSteps = (ix) => ix.trains.toSorted(byVersion).flatMap((t) => ((t.manual ?? ix.depotOf.get(t.train)?.manual)?.open ?? []).map((s) => openStep(t, s)));

const arrivedAt = (ix, n) => ix.trainOf.get(n)?.arrived_at ?? ix.boardOf.get(n)?.arrived_at ?? null;
/** #2379: the order of `arrived` and `closed` together, newest arrival first; the cards stay in those two lists. */
const finishedOf = (ix, trains) => trains.map(({ n, state, version }) => ({ n, state, version, arrived_at: arrivedAt(ix, n) })).sort(byArrival);

/** `closed` newest first, none of them drawn in another list, so a train is listed once and the status's closed one too (#1555). */
export function lineView(raw, ix = indexOf(raw)) {
  const summary = (t) => summaryOf(ix, t);
  const drawn = new Set([...ix.arrived, ...ix.running, ...ix.queue].map((t) => t.train));
  const closed = (ix.board?.trains ?? []).filter((b) => b.state === 'closed' && !drawn.has(b.train)).map(closedOf).sort((a, b) => vnum(b.version) - vnum(a.version));
  const arrived = ix.arrived.map(summary);
  return { meta: metaOf(raw, ix), arrived, closed, finished: finishedOf(ix, [...arrived, ...closed]), running: ix.running.map(summary), next: ix.queue.map(summary), signal: signalOf(ix), manual: openSteps(ix) };
}

const barOf = (pct) => Math.min(100, Math.max(0, pct));

/** A reading from before its window's reset says nothing of the window now: unknown, never low. The bar fills with what is used (#1848). */
function windowOf(w, reserve, now) {
  if (w?.left == null) return null;
  if (Date.parse(w.resets_at ?? '') <= now) return { left_pct: null, left_why: 'reset since', resets_at: w.resets_at, reserve_pct: reserve, below_reserve: false };
  const left = Math.round(w.left);
  return { left_pct: left, said: `${left}% left`, used_pct: barOf(100 - left), reserve_at: reserve == null ? null : barOf(100 - reserve), resets_at: w.resets_at, reserve_pct: reserve, below_reserve: reserve != null && w.left <= reserve };
}

/** The usage windows as the snapshot's writer read them from the gate's cache (`status.machine`, #1265). */
function usageView(ix, now = nowOf(ix)) {
  if (!ix.S) return null;
  const m = ix.S.machine;
  if (!m) return { ok: false, error: 'the snapshot carries no machine facts yet: `train/snapshot.mjs --now` writes them', read_at: null };
  if (!m.windows) return { ok: false, error: m.windows_why, read_at: null };
  const r = m.reserves;
  return { ok: true, account: m.windows.account, five: windowOf(m.windows.five_hour, r?.five_hour ?? null, now), week: windowOf(m.windows.seven_day, r?.weekly ?? null, now), lanes: r?.lanes ?? null, reserves_why: m.reserves_why, read_at: m.windows.read_at };
}

const HEALTH_FRESH_MS = 30 * 60_000;

/**
 * #2093: the one rule for red, the hub's list and the health strip alike: red findings counted from a successful, complete
 * answer under 30 minutes old; otherwise null with why, a failure aged as a success is. `at` is the read's moment.
 * @param {any} raw the server's record (ops-center.json) @param {number} [now]
 * @returns {{ red: number | null, why: string | null, at: string | null, old: boolean }}
 */
export function redOf(raw, now = Date.now()) {
  const h = raw?.calls?.health;
  const at = raw?.health_at ?? null;
  const old = !(now - Date.parse(String(at)) <= HEALTH_FRESH_MS);
  const unknown = (why) => ({ red: null, why, at, old });
  if (!h || h.pending) return unknown("health not read yet: it is read while the project's page is open");
  if (!h.ok) return unknown(`health could not be read at ${at ?? 'no time'} (${h.error ?? 'no reason given'})${old ? ': open the project to read it again' : ''}`);
  if (!Array.isArray(h.data?.findings)) return unknown('health answered without its findings');
  if (old) return unknown(`health read over 30 minutes ago (${at ?? 'no time'}): open the project to read it again`);
  return { red: h.data.findings.filter((f) => f?.severity === 'red').length, why: null, at, old };
}

const findingOf = (f) => ({ id: f.id, signal: f.signal, severity: f.severity, what: f.what, since: f.since ?? null, link: f.link ?? null });
const closeOf = (f) => ({ ...findingOf(f), closed_at: f.closed_at, reason: f.reason ?? null, by: f.by ?? null, occurrence: f.occurrence ?? null });

/**
 * The strip keeps the red findings in the tool's order (#1275); amber and info are counted, the Inbox's (#1478). #2207: the
 * amber ones and the closed ones listed too, each closable or reopenable; a check with closed findings keeps them.
 */
function healthView(raw) {
  const h = raw?.calls?.health;
  if (!h) return null;
  if (h.pending) return { ok: false, pending: true, error: null, read_at: null };
  if (!h.ok) return { ok: false, error: h.error ?? null, read_at: raw.health_at ?? null };
  const all = h.data?.findings ?? [];
  const of = (severity) => all.filter((f) => f.severity === severity);
  const checked = (h.data?.checked ?? []).map((c) => ({ signal: c.signal, ok: c.ok ?? null, why: c.why ?? '', applies: c.applies !== false, ...(c.closed?.length ? { closed: c.closed.map(closeOf) } : {}) }));
  return { ok: true, findings: of('red').map(findingOf), amber: of('amber').map(findingOf), closed: checked.flatMap((c) => c.closed ?? []), elsewhere: { amber: of('amber').length, info: of('info').length }, checked, read_at: raw.health_at ?? null };
}

const noticeOf = (n) => ({ id: n.notification_id, at: n.recorded_at, severity: n.severity, kind: n.kind, source: n.source, train: n.train_issue ?? null, car: n.car_issue ?? null, md: n.text, link: n.link ?? null, pushed: n.pushed ?? null });

function inboxView(raw) {
  const r = raw?.calls?.notifications;
  if (!r) return null;
  if (r.pending) return { ok: false, pending: true, error: null, items: [], read_at: null };
  if (!r.ok) return { ok: false, error: r.error ?? null, items: [], read_at: raw.health_at ?? null };
  return { ok: true, items: (r.data?.notifications ?? []).map(noticeOf), read_at: raw.health_at ?? null };
}

function gapsView() {
  return [
    "**Talking to the running session.** The conductor's doorbell wakes it without tmux, but carries only a refused command today; an owner's message is planned.",
    '**The plan.** The page reads the to-do list on its own (RT_TODO_LIST); the list is to move into the journal.',
    '**Writing.** The page only reads: a drag or a ✓ here lives in this browser only; writing through the inbox, confirmed by the gesture, is planned.',
    "**One car state.** The snapshot and the journal's board can disagree for a minute or two (a car In Progress on the board, planned in the snapshot).",
  ];
}

/** The per-car charts of a train, named by the GO chain as the car table is: the board's Dev and Release Time are its moments (#1276). */
const CAR_CHARTS =Object.freeze([
  { key: 'dev_min', label: 'GO → ready', unit: 'min', title: "minutes from the car's GO to Ready: the board's Dev Time" },
  { key: 'release_min', label: 'ready → merged', unit: 'min', title: "minutes from Ready to the merge: the board's Release Time" },
  { key: 'rounds', label: 'Review rounds', unit: '', title: 'review rounds' },
  { key: 'real', label: 'Findings verified real', unit: '', title: 'findings verified real, every reviewer and round' },
  { key: 'api', label: 'API-equivalent', unit: 'USD', title: 'the API-equivalent of the car' },
]);

export function allViews(raw) {
  const ix = indexOf(raw);
  const todo = todoView(raw);
  const details = Object.fromEntries(ix.trains.map((t) => [t.train, trainDetail(raw, t.train, ix)]));
  const quality = qualityView(raw, ix);
  const onMachine = writesHere(raw);
  const trends = qualityTrends(raw, ix, quality, onMachine);
  const qualityOf = Object.fromEntries((ix.board?.trains ?? []).map((b) => [b.train, qualityDetail(raw, b.train, ix)]));
  return {
    tails: tailsView(raw, ix, todo), todo_tasks: todoTasks(raw, todo, ix), usage: usageView(ix), health: healthView(raw), red: redOf(raw), inbox: inboxView(raw), line: lineView(raw, ix), details, triage: triageItems(raw, ix, todo), todo,
    quality, quality_trends: trends, current_run: currentRun(raw, trends), reviewer_trends: reviewerTrends(raw, ix), quality_detail: qualityOf, car_charts: CAR_CHARTS, quality_gaps: qualityGaps(onMachine), on_machine: onMachine, quality_tools: telemetryView(raw), rhythm: rhythmView(raw, ix), gaps: gapsView(), star: starView(raw),
  };
}
