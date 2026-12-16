import { agentless } from './base.mjs';

const at = (e) => String(e?.at ?? '');
const newest = (events, stage, who) => events.filter((e) => e.stage === stage && (who === undefined || agentless(e.reviewer) === who)).map(at).sort().at(-1) ?? '';
/** A start and its end share their event id but for the stage (`<run>:tests_start`, `<run>:tests_end`), as quality/ride.mjs pairs them. */
const pairOf = (e) => String(e.id ?? '').replace(`:${e.stage}`, ':');
/** The running start: one with no end of its own, newer than every start that ended; an older one that never ended died. */
const openStart = (events, [start, ...ends], who) => {
  const ended = new Set(events.filter((e) => ends.includes(e.stage)).map(pairOf));
  const starts = events.filter((e) => e.stage === start && (who === undefined || agentless(e.reviewer) === who)).sort((a, b) => at(a).localeCompare(at(b)));
  const open = starts.filter((e) => !ended.has(pairOf(e))).at(-1);
  return open && at(open) > (starts.filter((e) => ended.has(pairOf(e))).map(at).at(-1) ?? '') ? open : null;
};
const running = (events, stages, who) => openStart(events, stages, who) != null;

/** #2230: a run's wait for room, in whole minutes to its resumption, its expiry or now; null where it never waited. */
function waitOf(events, start, now) {
  const ofRun = (stage) => events.find((e) => e.stage === stage && pairOf(e) === pairOf(start));
  const since = ofRun('tests_waiting');
  if (!since) return null;
  const end = ofRun('tests_resumed') ?? ofRun('tests_wait_expired');
  return { open: !end, minutes: Math.round(((end ? Date.parse(at(end)) : now) - Date.parse(at(since))) / 60_000) };
}

function buildOf(c) {
  if (c.state === 'working') return 'doing';
  return c.pr != null ? 'done' : 'todo';
}

/** The newest run, waiting or resumed, or ended by its wait's expiry: not run, never failed (#2230); null for any other. */
function waitedOf(c, events, now) {
  const open = openStart(events, ['tests_start', 'tests_end', 'tests_wait_expired']);
  const wait = open && waitOf(events, open, now);
  if (open) return { name: 'tests', mark: 'doing', count: !wait ? null : wait.open ? `waiting (quota) ${wait.minutes} min` : `waited ${wait.minutes} min` };
  const last = events.filter((e) => e.stage === 'tests_start').sort((a, b) => at(a).localeCompare(at(b))).at(-1);
  const expired = last && events.some((e) => e.stage === 'tests_wait_expired' && pairOf(e) === pairOf(last));
  if (expired || c.tests?.verdict === 'NOT RUN') return { name: 'tests', mark: 'todo', count: `not run (waited too long${expired ? `, ${waitOf(events, last, now)?.minutes ?? '?'} min` : ''})` };
  return null;
}

function testsOf(c, events, now) {
  const run = c.tests;
  const count = run?.total != null && run?.passed != null ? `${run.passed}/${run.total}${run.skipped ? `, ${run.skipped} skipped` : ''}` : null;
  const waited = waitedOf(c, events, now);
  if (waited) return waited;
  if (!run?.verdict) return { name: 'tests', mark: 'todo', count: null };
  return { name: 'tests', mark: run.verdict === 'PASSED' ? 'done' : 'failed', count };
}

/** A reviewer that failed every round is ✗; one that never ran is ○. */
function reviewerOf(c, events, who) {
  const name = who.charAt(0).toUpperCase() + who.slice(1);
  if (running(events, ['review_start', 'review_landed'], who)) return { name, mark: 'doing' };
  const mine = (c.review?.verdicts ?? []).filter((v) => agentless(v.reviewer) === who);
  if (!mine.length) return { name, mark: 'todo' };
  return { name, mark: mine.some((v) => !v.failed) ? 'done' : 'failed' };
}

/** The car's gate is its Ready for Deployment; the merge is the car's state, never this step (#1648). */
function gateOf(c) {
  if (c.state === 'blocked' || c.hand_back?.status === 'blocked') return 'failed';
  return c.state === 'ready' || c.state === 'merged' || c.hand_back?.status === 'ready' ? 'done' : 'todo';
}

/** The queue stopped the car after its last hand-back: it stays where it is, never MERGED. */
function queueOf(c, events) {
  if (c.state === 'merged') return null;
  const stop = events.filter((e) => e.stage === 'queue_stopped').sort((a, b) => at(a).localeCompare(at(b))).at(-1);
  const handed = [newest(events, 'handed_back'), String(c.hand_back?.at ?? '')].sort().at(-1);
  return stop && at(stop) > handed ? { step: stop.detail ?? null, at: stop.at ?? null } : null;
}

/**
 * #1648: a car's road from what the snapshot read of car_events, test_runs and review_runs; a stage it cannot read is todo.
 * @param {any} c the snapshot's car @param {string[]} reviewers the train's, in their order @param {number} [now] a wait's open end
 */
export function roadOf(c, reviewers, now = Date.now()) {
  const events = (c.events ?? []).filter((e) => e.pr == null || e.pr === c.pr);
  const started = events.filter((e) => e.stage === 'review_start').map((e) => agentless(e.reviewer)).filter(Boolean);
  const who = [...new Set(['sonnet', ...reviewers, ...started])];
  return {
    steps: [{ name: 'build', mark: buildOf(c) }, testsOf(c, events, now), ...who.map((w) => reviewerOf(c, events, w)), { name: 'gate', mark: gateOf(c) }],
    queue: queueOf(c, events),
  };
}
