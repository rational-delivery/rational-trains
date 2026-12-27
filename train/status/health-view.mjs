// @ts-check
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { config } from '../../lib/config.mjs';
import { activationFile, deploymentOf, readJson, stateDir as ownStateDir, tailOf } from '../../lib/files.mjs';
import { googleCloudOff, loadSettings, primaryCheckout } from '../../lib/settings.mjs';
import { productRoot, SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { bqIso } from '../../lib/time.mjs';
import { ofRepo, staleMs, syncedAt } from '../../quality/journal.mjs';
import { limitRecords, limitWords, standing } from '../../quality/gh/limit.mjs';
import { journalFile } from '../../quality/sqlite-schema.mjs';
import { onMac, taggedLines } from '../dispatch-cron.mjs';
import { readSchedule } from '../../lib/schedule.mjs';
import { activationStop } from '../ops/core/components.mjs';
import { CLOSED_FILE, closeLapse, closuresIn, findingKey, MEMORY_FILE, memoryKeyed } from '../finding-closes.mjs';
import { logOf, readRecord } from '../journal-pull-schedule.mjs';
import { MARK, REVISION as RIDE_REVISION, WAIT } from '../ride-rungs.mjs';
import { silence } from '../watchdog.mjs';
import { BUSY, catchUp, readVersions, waitsOf } from '../watch/rt-version.mjs';
import { INSTALL_LAUNCHER, missingOf, readScheduleLine } from '../watch/schedule-line.mjs';

/** @typedef {Record<string, any>} Row */
/** @typedef {{ id: string, signal: string, severity: 'red' | 'amber' | 'info', what: string, since: string | null, link: string | null, source: string, vulnerability?: Vulnerability }} Finding */
/** #2608: what the newest night of the streak found over what is allowed, the worst first; `first`: the streak's first run. @typedef {{ run: string, first: string, day: string, counts: { tool: string, severity: string, count: number, allowed: number, metric?: Metric }[] }} Vulnerability */
/** #2658: a measured figure the gate holds, where no count of vulnerabilities says it. @typedef {{ name: string, unit: string, direction: string }} Metric */
/** @typedef {Finding & { closed_at: string, reason: string | null, by: string, occurrence: string | null, closed_severity: string | null }} Closed */
/** @typedef {{ signal: string, ok: boolean | null, why: string, applies?: false, revision?: number, entities?: Record<string, boolean | null>, closed?: Closed[] }} Checked */
/** @typedef {{ from: string, value?: any, why?: string | null, outside?: number[], cut?: boolean }} Read */
/** @typedef {{ checked: Checked, findings: Finding[] }} Signal */
/** @typedef {{ at: string, line: string }} Tick */

const STALE_MIN = 30;
/** DISPATCH_BUSY_PUSH_AFTER's default, where the settings cannot be read. */
const BUSY_STREAK = 3;
const TAIL_BYTES = 128 * 1024;
/** #1829: DISPATCH_BUSY_PUSH_AFTER's 999 ticks of about 8 KiB each. */
const MOST_TAIL_BYTES = 8 * 1024 * 1024;
const STAMP = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ) \| /;
const HOUR = 3600e3;
const DAY = 24 * HOUR;
const LAST_CARS = 5;
const JUMP = 2;
const BEFORE = 7;
const NIGHTLY_H = 26;
const VULNERABILITY_DAYS = 365;
/** #2608: the severities an advisory carries, the worst first; a tool's own error, warning or info is a diagnostic. */
const ADVISORY = Object.freeze(['critical', 'high', 'unrated', 'moderate', 'medium', 'low']);
/** A tool's state in a run that says nothing of its vulnerabilities, though none was due: it read none, and failed nothing. */
const NOT_DUE = Object.freeze(['off', 'not applicable']);
const STOPPED_H = 3;
const RIDES = 3;
const PROBE_DAYS = 365;
const NUMBER = /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i;
const RANK = Object.freeze({ red: 0, amber: 1, info: 2 });
/** @type {Readonly<Record<string, number>>} each signal's evaluator revision (#1545), 1 where it names none */
const REVISIONS = Object.freeze({ ride_check: RIDE_REVISION, activation_lock: 2, nightly_vulnerability: 2, test_cost: 2, usage: 3 });
/** Three failed pulls in a row. */
const PULL_STREAK = 3;
const RUN_OK = /^OK {4}\d{4}-\d\d-\d\dT/m;
const RUN_FAIL = /^FAIL {2}(?:(\d{4}-\d\d-\d\dT[\d:.]+Z) |this copy's deployment pulls |the journal's pull schedule: )/;
const PULL_DETAIL = /^FAIL {2}(?:journal|table) /;

/** @param {string} signal @param {string} why @returns {Signal} */
const unread = (signal, why) => ({ checked: { signal, ok: null, why }, findings: [] });
/** #1641: a cloud check a local journal (RT_GCP_PROJECT=none) never feeds is not this deployment's, not a failed read. @param {string} signal @param {string} why @param {{ pull?: Read }} o @returns {Signal} */
const absent = (signal, why, o) => (o.pull?.value?.local === true ? { checked: { signal, ok: null, why: `${why} (a local deployment)`, applies: false }, findings: [] } : unread(signal, why));
/** @param {string} signal @param {string} why @returns {Signal} */
const quiet = (signal, why) => ({ checked: { signal, ok: true, why }, findings: [] });
/** @param {string} signal @param {Omit<Finding, 'signal'>[]} found @returns {Signal} */
const broken = (signal, found) => ({ checked: { signal, ok: false, why: found.map((f) => f.what).join('; ') }, findings: found.map((f) => ({ ...f, signal })) });

/** @param {Row} h */
const releaseOf = (h) => `v${h.version ?? '?'}${h.sha ? ` (${String(h.sha).slice(0, 8)})` : ''}`;

/** @param {{ health: Read }} o @returns {Signal} */
function deploymentHealth({ health }) {
  const S = 'deployment_health';
  if (health.why) return unread(S, health.why);
  const h = health.value;
  if (h == null) return unread(S, `no health check has run here: ${health.from} is not there`);
  if (h.verdict === 'health_passed') return quiet(S, `the health check passed after ${releaseOf(h)}`);
  const red = h.verdict === 'health_failed';
  if (!red && h.verdict !== 'health_unknown') return unread(S, `${health.from} holds no verdict known here: ${JSON.stringify(h.verdict ?? null)}`);
  const check = h.check ?? 'a check';
  const what = red ? `the health check failed after ${releaseOf(h)}: ${check}` : `the health check could not tell after ${releaseOf(h)}: ${check} unknown`;
  return broken(S, [{ id: `${S}:${h.sha ?? releaseOf(h)}:${h.verdict}`, severity: red ? 'red' : 'amber', what, since: h.at ?? null, link: health.from, source: health.from }]);
}

/** @param {Row} v */
const mainOf = (v) => `main's ${v.main?.version ?? '?'} @${v.main?.sha ?? '?'}`;

/** @param {Read} log */
const logText = (log) => (log.why ? '' : String(log.value ?? ''));

/** #1163: why main's other release waits, as the newest tick said it; '' for one release, or no why. @param {Row} v @param {Read} log @param {Row | null} lastTick */
function waitingFor(v, log, lastTick) {
  if (!v.main?.version || v.main.version === v.dispatcher.version) return '';
  const why = waitsOf(ticksOf(logText(log), lastTick).at(-1)?.line ?? '');
  return why ? ` (${v.main.version} waits: ${why})` : '';
}

/** #2210: the failed activation's reason word for word, each ❌ item and each command it names on a line of its own. @param {Row | null | undefined} a */
const failedOf = (a) => (a ? `\nits activation of ${a.version ?? 'the new release'} failed at its step ${a.step ?? 'unknown'}:\n${a.lines.join('\n')}${a.commands.length ? `\nrun:\n${a.commands.join('\n')}` : ''}` : '');

/** Red whatever the lag: main's own commit is no proof that its machine step ended. @param {Row} v @param {Row} activation @param {string} source @returns {Signal} */
function unfinishedAt(v, activation, source) {
  const d = v.dispatcher;
  const lag = d.behind ? `, ${d.behind} behind ${mainOf(v)}` : '';
  return broken('version', [{ id: `version:${d.sha ?? v.main?.sha}:unfinished`, severity: 'red', what: `the dispatcher runs ${d.version ?? '?'}${lag}, and its activation is unfinished${failedOf(activation)}`, since: activation.at ?? null, link: null, source }]);
}

/** @param {{ versions: Read, log: Read, lastTick: Row | null, now: Date, activation?: Row | null }} o @returns {Signal} */
function versionBehind({ versions, log, lastTick, now, activation }) {
  const S = 'version';
  if (versions.why) return unread(S, versions.why);
  const v = versions.value;
  if (!v) return unread(S, 'the snapshot carries no versions: they could not be read where it was written');
  const d = v.dispatcher;
  if (!d?.installed) return unread(S, 'no dispatcher is installed here: no cron line names its checkout');
  if (activation?.unfinished) return unfinishedAt(v, activation, versions.from);
  if (d.behind === 0) return quiet(S, `the dispatcher runs ${mainOf(v)}`);
  if (d.behind == null) return unread(S, `the dispatcher's lag behind ${mainOf(v)} could not be counted`);
  const wait = catchUp(v, lastTick?.at ?? null, now.getTime());
  const what = `the dispatcher runs ${d.version ?? '?'}, ${d.behind} behind ${mainOf(v)}: ${wait ?? `a tick that could have caught it up did not${waitingFor(v, log, lastTick)}`}${failedOf(activation)}`;
  return broken(S, [{ id: `${S}:${d.sha ?? v.main?.sha}`, severity: wait ? 'amber' : 'red', what, since: d.movedAt ?? null, link: null, source: versions.from }]);
}

/** @param {Row} beat @param {number} train @param {string} file @param {{ now: Date, clock: Row | null }} o @returns {Omit<Finding, 'signal'>[]} */
function silent(beat, train, file, { now, clock }) {
  const s = silence({ ...beat, train: beat.train ?? train, notifiedAt: null }, { now, staleMin: STALE_MIN, clock });
  if (!s) return [];
  const mayLive = s.sleptMinutes > 0 && s.minutes - s.sleptMinutes < STALE_MIN;
  const repo = /^[\w.-]+\/[\w.-]+$/.test(String(beat.repo)) ? beat.repo : null;
  return [{ id: `conductor:${train}:${beat.at}`, severity: mayLive ? 'amber' : 'red', what: s.message.replace(/^Watchdog: /, ''), since: String(beat.at), link: repo && `https://github.com/${repo}/issues/${train}`, source: file }];
}

/**
 * #2256: only an applicable access confirmed missing; unknown stays unread and unsupported is never broken. The words are the adapter's.
 * @param {Read | undefined} remote @param {number | null | undefined} train machineReads' train, the health tool's narrowing @returns {Omit<Finding, 'signal'>[]}
 */
function remoteMissing(remote, train) {
  const list = remote && !remote.why && Array.isArray(remote.value) ? remote.value : [];
  return list
    .filter((c) => c?.remote?.applicable === true && c.remote.state === 'missing' && (train == null || c.train === train))
    .map((c) => ({ id: `conductor:remote:${c.train}:${c.remote.since ?? 'start'}`, severity: /** @type {const} */ ('amber'), what: `train #${c.train}'s conductor was started without ${c.remote.label ?? 'remote access'}${c.remote.account ? ` (account ${c.remote.account})` : ''}, so the owner may not reach it from the apps; the fix: ${c.remote.remedy ?? 'its host names none'} (the start's record: it stays until the next start, after the fix too)`, since: c.remote.since ?? null, link: null, source: /** @type {Read} */ (remote).from }));
}

/** @param {{ beats: Read, clock: Row | null, now: Date, remote?: Read, train?: number | null }} o @returns {Signal} */
function conductor(o) {
  const S = 'conductor';
  const remote = remoteMissing(o.remote, o.train);
  if (o.beats.why) return remote.length ? broken(S, remote) : unread(S, o.beats.why);
  /** @type {{ file: string, train: number, beat: Row | null }[]} */
  const list = o.beats.value;
  const timed = (/** @type {Row | null} */ beat) => beat != null && Number.isFinite(Date.parse(beat.at));
  const found = [...list.flatMap(({ file, train, beat }) => (beat && timed(beat) ? silent(beat, train, file, o) : [])), ...remote];
  if (found.length) return broken(S, found);
  const bad = list.filter((b) => !timed(b.beat)).map((b) => path.basename(b.file));
  if (bad.length) return unread(S, `${bad.join(', ')} cannot be read as a heartbeat with its time`);
  return quiet(S, list.length ? `each conductor with cars in progress beat within ${STALE_MIN} min` : `no heartbeat in ${o.beats.from}: no conductor runs`);
}

/** The log's ticks, then the snapshot's last tick when it is newer. @param {string} text @param {Row | null} lastTick @returns {Tick[]} */
function ticksOf(text, lastTick) {
  const ticks = text.split('\n').flatMap((line) => {
    const m = STAMP.exec(line);
    return m ? [{ at: m[1], line }] : [];
  });
  const newest = ticks.length ? Date.parse(ticks[ticks.length - 1].at) : -Infinity;
  // The log's stamp is cut to the second, the snapshot's keeps its milliseconds: one tick, not two.
  const at = Math.floor(Date.parse(lastTick?.at) / 1000) * 1000;
  return lastTick && at > newest ? [...ticks, { at: String(lastTick.at), line: String(lastTick.line ?? '') }] : ticks;
}

/** @param {Tick[]} ticks */
function streakOf(ticks) {
  let n = 0;
  while (n < ticks.length && BUSY.test(ticks[ticks.length - 1 - n].line)) n += 1;
  return n;
}

/**
 * The log's tail, read further back until the newest streak of lost locks starts in it, so the streak's count and first tick
 * are whole; `cut`: older ticks went unread. @param {string} file @returns {{ text: string, cut: boolean }}
 */
function busyTail(file) {
  const size = fs.statSync(file).size;
  for (let bytes = TAIL_BYTES; ; bytes *= 2) {
    const text = tailOf(file, bytes);
    const ticks = ticksOf(text, null);
    if (bytes >= size || streakOf(ticks) < ticks.length || bytes >= MOST_TAIL_BYTES) return { text, cut: bytes < size };
  }
}

/** The id is the streak's first tick, so a holder named otherwise tick by tick is one incident. @param {{ log: Read, lastTick: Row | null, busyTicks?: number | null }} o @returns {Signal} */
function activationLock({ log, lastTick, busyTicks }) {
  const S = 'activation_lock';
  const most = busyTicks ?? BUSY_STREAK;
  const ticks = ticksOf(logText(log), lastTick);
  const n = streakOf(ticks);
  if (log.why) return unread(S, `${log.why}; the snapshot's last tick ${ticks.length ? `${n ? 'lost' : 'did not lose'} the lock` : 'is not there either'}`);
  if (!ticks.length) return unread(S, `${log.from} holds no tick yet`);
  const cut = n === ticks.length && !!log.cut;
  if (n < most && cut) return unread(S, `the ${n} tick(s) read from ${log.from} all lost the activation lock, and the older ones were not read: too few to judge against ${most}`);
  if (n < most) return quiet(S, `${n} tick(s) in a row lost the activation lock, under ${most}`);
  const since = ticks[ticks.length - n].at;
  const held = /^activation\.lock, (held by .+)$/.exec(waitsOf(ticks[ticks.length - 1].line) ?? '')?.[1];
  // #1829: a streak older than the read keeps one id while it lasts; its first read tick moves with every tick.
  const id = cut ? `${S}:before-the-read` : `${S}:${since}`;
  return broken(S, [{ id, severity: 'red', what: `${cut ? `${n} or more` : n} ticks in a row lost the machine's activation lock (activation.lock) since ${cut ? `before ${since}` : since}${held ? `, the last ${held}` : ''}: a new release waits unseen (#1163)`, since, link: log.from, source: log.from }]);
}

/** @param {{ paused: Read }} o @returns {Signal} */
function pause({ paused }) {
  const S = 'paused';
  if (paused.why) return unread(S, paused.why);
  if (paused.value == null) return quiet(S, 'the dispatcher is not paused');
  const p = paused.value.json ?? { reason: 'its file is not JSON, and its being there is the pause' };
  const hold = p.owner === 'health';
  const why = p.reason ? `: ${p.reason}` : '';
  const what = hold ? `the health check holds the dispatcher${why}; no train starts until a check passes` : `the dispatcher is paused by its owner${why}; no train starts until dispatch.sh --resume`;
  const since = p.at ?? paused.value.at;
  return broken(S, [{ id: `${S}:${p.token ?? since}`, severity: hold ? 'red' : 'amber', what, since, link: paused.from, source: paused.from }]);
}

/** @param {{ journal: Read, lastGood: string | null }} o @returns {Signal} */
function journalSignal({ journal, lastGood }) {
  const S = 'journal';
  if (!journal.why) return quiet(S, `${journal.from} answered`);
  return broken(S, [{ id: `${S}:${lastGood ?? '?'}`, severity: 'red', what: `the journal cannot be read: ${journal.why}`, since: lastGood, link: null, source: journal.from }]);
}

/** @param {unknown} at */
const msOf = (at) => (at == null ? NaN : Date.parse(String(at)));
/** @param {string | null} repo @param {'pull' | 'issues'} kind @param {unknown} n */
const linkOf = (repo, kind, n) => (repo && n != null ? `https://github.com/${repo}/${kind}/${n}` : null);
/** Rows newest first: the oldest of the unbroken run of `bad` rows that starts at `from`. @param {Row[]} rows @param {number} from @param {(r: Row) => boolean} bad */
function streakStart(rows, from, bad) {
  let i = from;
  while (i + 1 < rows.length && bad(rows[i + 1])) i += 1;
  return rows[i];
}
/** In first-seen order. @param {Row[]} rows @param {(r: Row) => string} key @returns {Map<string, Row[]>} */
function groupBy(rows, key) {
  const m = new Map();
  for (const r of rows) m.set(key(r), [...(m.get(key(r)) ?? []), r]);
  return m;
}
/** @param {number[]} xs */
function medianOf(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
const usd = (/** @type {number} */ n) => `$${n.toFixed(2)}`;

/** A car is its PR's newest run. @param {{ reviewers: Read, repo: string | null }} o @returns {Signal} */
function reviewerFailures({ reviewers, repo }) {
  const S = 'reviewers';
  if (reviewers.why) return unread(S, reviewers.why);
  const found = [...groupBy(reviewers.value, (r) => String(r.reviewer_key))].flatMap(([who, runs]) => {
    const all = [...groupBy(runs, (r) => String(r.pr)).values()].map((prs) => prs[0]);
    const cars = all.slice(0, LAST_CARS);
    const failed = cars.filter((c) => c.failed);
    if (failed.length < 2 || failed.length * 2 <= cars.length) return [];
    const first = streakStart(all, all.indexOf(failed[0]), (c) => Boolean(c.failed));
    const kinds = [...groupBy(failed, (c) => String(c.failed))].map(([kind, l]) => `${l.length} ${kind}`).join(', ');
    return [{ id: `${S}:${who}:${first.pr}`, severity: /** @type {const} */ ('amber'), what: `${who} failed on ${failed.length} of its last ${cars.length} cars (${kinds}), since PR #${first.pr}`, since: first.landed_at, link: linkOf(repo, 'pull', failed[0].pr), source: reviewers.from }];
  });
  return found.length ? broken(S, found) : quiet(S, reviewers.value.length ? `no reviewer failed on most of its last ${LAST_CARS} cars` : 'no car was reviewed in the last 30 days');
}

/** @param {{ costs: Read, now: Date, pull?: Read }} o @returns {Signal} */
function testCost({ costs, now, pull }) {
  const S = 'test_cost';
  if (costs.why) return unread(S, costs.why);
  // #1330: a day with a run left unpriced that the price repair would price sums less than it cost: neither judged nor in a median.
  const days = costs.value.filter((/** @type {Row} */ d) => Number.isFinite(d.cost_usd) && !(Number(d.unpriced) > 0));
  const recent = new Date(now.getTime() - BEFORE * DAY).toISOString().slice(0, 10);
  const judged = days.map((/** @type {Row} */ d, /** @type {number} */ i) => ({ ...d, median: medianOf(days.slice(i - BEFORE, i).map((/** @type {Row} */ x) => x.cost_usd)) })).filter((d, i) => i >= BEFORE && String(d.day) >= recent);
  if (!judged.length) return absent(S, `no day of the last ${BEFORE} in ${costs.from} has ${BEFORE} days with priced runs before it`, { pull });
  const jumps = judged.filter((d) => d.median > 0 && d.cost_usd >= JUMP * d.median);
  const left = costs.value.length - days.length;
  if (!jumps.length) return quiet(S, `no day of the last ${BEFORE} cost ${JUMP}× the median of the ${BEFORE} days with runs before it${left ? `; ${left} day(s) with an unpriced run left out` : ''}`);
  const [d] = jumps;
  const more = jumps.length > 1 ? `; ${jumps.length - 1} more day(s) since` : '';
  return broken(S, [{ id: `${S}:${d.day}`, severity: 'amber', what: `the cloud test cost jumped on ${d.day}: ${usd(d.cost_usd)} against a median of ${usd(d.median)} over the ${BEFORE} days with runs before it (${(d.cost_usd / d.median).toFixed(1)}×)${more}`, since: String(d.day), link: null, source: costs.from }]);
}

/**
 * Hours with no nightly build before it is missing: 26 on a daily cron, a day more for each day the cron skips; 26 for a cron not read by its weekdays.
 * @param {unknown} cron RT_NIGHTLY_CRON
 */
export function nightlyLimit(cron) {
  const f = String(cron ?? '').trim().split(/\s+/);
  if (f.length !== 5 || f[2] !== '*' || f[3] !== '*') return NIGHTLY_H;
  const days = new Set();
  for (const part of f[4].split(',')) {
    const m = /^(?:\*|(\d)(?:-(\d))?)(?:\/(\d))?$/.exec(part);
    if (!m) return NIGHTLY_H;
    const lo = m[1] == null ? 0 : Number(m[1]);
    const hi = m[2] != null ? Number(m[2]) : m[1] == null || m[3] != null ? 6 : lo;
    for (let d = lo; d <= hi; d += Number(m[3] ?? 1) || 1) days.add(d % 7);
  }
  const list = [...days].sort((a, b) => a - b);
  if (!list.length) return NIGHTLY_H;
  return NIGHTLY_H + 24 * (Math.max(...list.map((d, i) => ((list[(i + 1) % list.length] - d + 6) % 7) + 1)) - 1);
}

/** @param {{ nightly: Read, nightlyH?: number, now: Date, pull?: Read }} o @returns {Signal} */
function nightlyCoverage({ nightly, nightlyH = NIGHTLY_H, now, pull }) {
  const S = 'nightly_coverage';
  if (nightly.why) return unread(S, nightly.why);
  const [last] = nightly.value;
  if (!last) return absent(S, `no coverage-daily build is in ${nightly.from}: no nightly coverage build runs here`, { pull });
  const red = (/** @type {Row} */ r) => r.verdict === 'FAILED';
  const hours = Math.floor((now.getTime() - msOf(last.started_at)) / HOUR);
  /** @type {Omit<Finding, 'signal'>[]} */
  const found = [];
  if (red(last)) {
    const first = streakStart(nightly.value, 0, red);
    found.push({ id: `${S}:red:${first.run_id}`, severity: 'red', what: `the nightly coverage build is red: ${last.run_id} FAILED${first === last ? '' : `, red since ${first.run_id}`}`, since: first.started_at, link: last.report_url ?? null, source: nightly.from });
  }
  if (hours >= nightlyH) found.push({ id: `${S}:missing:${last.run_id}`, severity: 'red', what: `no nightly coverage build for ${hours} h, over ${nightlyH}: the newest is ${last.run_id} (a build that dies before its tests writes no row)`, since: last.started_at, link: null, source: nightly.from });
  return found.length ? broken(S, found) : quiet(S, `the newest nightly coverage build, ${last.run_id}, passed ${hours} h ago`);
}

/** @typedef {{ tool: string, metrics: string[], limits?: Record<string, number | null>, figures?: Record<string, { unit: string, direction: string }> }} Serving a tool that serves the class, by the rules or metrics it names, or `*` for every rule; `limits`: each one's where the owner's policy gates the class (#2603), its unit and direction in `figures` */
/** @typedef {{ counts: Vulnerability['counts'], missing: string[], clean: boolean }} Reading one tool's night: `clean`, it ran and gave every figure held, none past its limit */
/** @typedef {{ run: string, at: string, link: string | null, read: Reading[], measured: boolean, blind: string[], diagnostics: string[] }} Night `read`: by tool, in the tools' order */

/** A failing rule's severity where it is a vulnerability: the tool's declaration names the rule, or under `*` its severity is an advisory's; else null. @param {Row} r @param {Serving[]} tools */
function advisoryOf(r, tools) {
  const metrics = tools.find((t) => t.tool === r.tool)?.metrics ?? [];
  const severity = String(r.severity ?? r.rule).toLowerCase();
  const rated = ADVISORY.includes(severity);
  return metrics.includes(String(r.rule)) || (metrics.includes('*') && rated) ? (rated ? severity : 'unrated') : null;
}

/** A rule the ratchet holds, over its baseline: a drift the build let pass (#1781) too. @param {Row} r */
const overHeld = (r) => [true, 1, 'true'].includes(r.held) && r.count > (r.baseline ?? 0);

/** Each figure a gate holds by name, with its row as the gate reads it: the metric's, else the rule's. @param {Row[]} mine the tool's rows @param {Serving} t */
const gatedOf = (mine, { metrics, limits = {}, figures = {} }) =>
  metrics.filter((name) => name !== '*' && (limits[name] ?? null) !== null).map((name) => {
    const own = mine.filter((r) => String(r.rule) === name);
    return { name, limit: Number(limits[name]), row: own.find((r) => r.kind === 'metric') ?? own.find((r) => r.kind === 'rule' && r.count != null), ...(figures[name] ?? { unit: 'findings', direction: 'lower' }) };
  });

/** A tool's vulnerabilities over what they are allowed: each held rule by its baseline or, under a gate, whose rules read as not held, the class's figures by their limits. @param {Row[]} mine the tool's rows @param {Serving} t @returns {Vulnerability['counts']} */
function overOf(mine, t) {
  const rated = mine.filter((r) => r.kind === 'rule').flatMap((r) => ((severity) => (severity ? [{ r, severity }] : []))(advisoryOf(r, [t])));
  const countOf = (/** @type {{ r: Row, severity: string }} */ { r, severity }, /** @type {number} */ allowed) => ({ tool: t.tool, severity, count: Number(r.count), allowed });
  if (!t.limits) return rated.filter(({ r }) => overHeld(r)).map((x) => countOf(x, Number(x.r.baseline ?? 0)));
  const rest = rated.filter(({ r }) => !t.metrics.includes(String(r.rule)));
  const limit = t.limits['*'] ?? null;
  const together = limit !== null && rest.reduce((n, { r }) => n + Number(r.count), 0) > limit ? rest.map((x) => countOf(x, limit)) : [];
  return [...together, ...gatedOf(mine, t).flatMap(({ name, limit: allowed, row, unit, direction }) => {
    const count = Number(row?.kind === 'metric' ? row.value : row?.count);
    if (!row || !(direction === 'higher' ? count < allowed : count > allowed)) return [];
    if (row.kind === 'rule' && direction !== 'higher') return [countOf({ r: row, severity: String(advisoryOf(row, [t])) }, allowed)];
    return [{ tool: t.tool, severity: 'unrated', count, allowed, metric: { name, unit, direction } }];
  })];
}

/** @param {Row[]} rows a night's of one tool @param {Serving} t @returns {Reading} */
function readingOf(rows, t) {
  const counts = overOf(rows, t);
  const ran = rows.some((r) => r.kind === 'tool' && r.status === 'ok');
  const missing = ran ? gatedOf(rows, t).filter((g) => !g.row).map((g) => g.name) : [];
  return { counts, missing, clean: ran && !counts.length && !missing.length };
}

/** @param {Row[]} rows @param {Serving[]} tools @returns {Night} */
function nightOf(rows, tools) {
  const [own, rules] = [rows.filter((r) => r.kind === 'tool'), rows.filter((r) => r.kind === 'rule')];
  const read = tools.map((t) => readingOf(rows.filter((r) => r.tool === t.tool), t));
  const unread = own.filter((r) => r.status !== 'ok' && !NOT_DUE.includes(r.status)).map((r) => `${r.tool} ${r.status}${r.reason ? `: ${r.reason}` : ''}`);
  const ungiven = read.flatMap(({ missing }, i) => (missing.length ? [`${tools[i].tool} gave no ${missing.join(', ')}, which its gate holds`] : []));
  return {
    run: String(rows[0].run_id), at: String(rows[0].started_at), link: rows[0].report_url ?? null, read,
    measured: own.some((r) => r.status === 'ok'),
    blind: own.length ? [...unread, ...ungiven] : [`it left no row of ${tools.map((t) => t.tool).join(', ')}`],
    diagnostics: rules.filter((r) => overHeld(r) && !advisoryOf(r, tools)).map((r) => `${r.tool}'s ${r.rule}`),
  };
}

/** #2658: a tool's own streak, by its first night: its clean night alone ends it, one it did not read never does; null with none. @param {Night[]} nights newest first @param {number} i the tool's place */
function toolStreak(nights, i) {
  /** @type {Night | null} */
  let first = null;
  for (const n of nights) {
    if (n.read[i].counts.length) first = n;
    else if (n.read[i].clean) break;
  }
  return first;
}

/** @param {Vulnerability['counts'][number]} c */
const overSaid = ({ tool, severity, count, allowed, metric: m }) =>
  m ? `${m.name} at ${count} ${m.unit} (${tool}, ${m.direction === 'higher' ? `at least ${allowed} asked for` : `at most ${allowed} allowed`})` : `${count} ${severity} ${count === 1 ? 'vulnerability' : 'vulnerabilities'} (${tool}, ${allowed} allowed)`;

/**
 * #2608: the vulnerabilities over what is allowed in the newest nightly, by the tools that declare the class; what else failed in
 * those tools is `nightly_coverage`'s. #2658: one finding per first night of a tool's own streak, so streaks begun the same night share
 * it; `entities` names each open one by that night, null where its tools did not read it now, so a tool not read holds no other's. @param {{ vulnerabilities?: Read, pull?: Read }} o @returns {Signal}
 */
function nightlyVulnerability({ vulnerabilities, pull }) {
  const S = 'nightly_vulnerability';
  if (!vulnerabilities) return unread(S, "the nightly's vulnerabilities were not read");
  if (vulnerabilities.why) return unread(S, vulnerabilities.why);
  /** @type {{ rows: Row[], tools: Serving[] }} */
  const { rows, tools } = vulnerabilities.value;
  if (!tools.length) return { checked: { signal: S, ok: null, why: 'no tool here is asked to read vulnerabilities', applies: false }, findings: [] };
  const nights = [...groupBy(rows, (r) => String(r.run_id)).values()].map((night) => nightOf(night, tools));
  const [last] = nights;
  if (!last) return absent(S, `no coverage-daily build in ${vulnerabilities.from} is there to read`, { pull });
  const streaks = groupBy(last.read.flatMap(({ counts }, i) => ((first) => (first ? [{ first, counts }] : []))(toolStreak(nights, i))), ({ first }) => first.run);
  const open = [...streaks.values()].map((of) => ({ first: of[0].first, counts: of.flatMap((x) => x.counts).sort((a, b) => ADVISORY.indexOf(a.severity) - ADVISORY.indexOf(b.severity)) }));
  const entities = Object.fromEntries(open.map(({ first, counts }) => [first.run, counts.length ? false : null]));
  const found = open.filter(({ counts }) => counts.length).map(({ first, counts }) => ({
    id: `${S}:${first.run}`, severity: /** @type {const} */ ('red'), what: `the nightly build ${last.run} found ${counts.map(overSaid).join(', ')}${first === last ? '' : `, since ${first.run}`}`, since: first.at, link: last.link, source: vulnerabilities.from,
    vulnerability: { run: last.run, first: first.run, day: last.at.slice(0, 10), counts },
  }));
  const { checked, findings } = found.length ? broken(S, found) : unfound(S, last);
  return { checked: { ...checked, entities }, findings };
}

/** The newest night with no vulnerability over what is allowed. @param {string} S @param {Night} last @returns {Signal} */
function unfound(S, last) {
  if (last.blind.length) return unread(S, `${last.run} did not read its vulnerabilities: ${last.blind.join('; ')}`);
  if (!last.measured) return { checked: { signal: S, ok: null, why: `no tool of ${last.run} was due to read vulnerabilities`, applies: false }, findings: [] };
  return quiet(S, `${last.run} found no vulnerability over what is allowed${last.diagnostics.length ? `; ${last.diagnostics.join(', ')} failed, which is no vulnerability` : ''}`);
}

/**
 * The 5-hour window resets within hours (amber), the weekly one in days (red); the 5-hour reserve is the gate's, `gateReserve` with the
 * running lanes' shares on it (#2597), the settings' own where the snapshot has none.
 * @param {{ usage: Read, reserves: { fiveHour: number, weekly: number } | null, gateReserve?: number | null, lanes?: number | null, now: Date }} o @returns {Signal}
 */
function usageWindows({ usage, reserves: base, gateReserve, lanes, now }) {
  const S = 'usage';
  if (usage.why) return unread(S, usage.why);
  if (!base) return unread(S, "the gate's reserves could not be read from the settings");
  if (!usage.value.length) return unread(S, `no usage read in ${usage.from} over the last 8 days`);
  const reserves = { ...base, fiveHour: gateReserve ?? base.fiveHour };
  const windows = /** @type {const} */ ([['five_hour', '5-hour', reserves.fiveHour, 'amber'], ['weekly', 'weekly', reserves.weekly, 'red']]);
  const accounts = groupBy(usage.value, (r) => String(r.account ?? 'main'));
  const blind = [...accounts].filter(([, reads]) => reads[0].usage_from === 'unreadable').map(([account]) => account);
  const found = [...accounts].flatMap(([account, reads]) =>
    windows.flatMap(([w, label, reserve, severity]) => {
      const [left, resets] = [`${w}_left_pct`, `${w}_resets_at`];
      const under = (/** @type {Row} */ r) => r[left] < reserve;
      const read = reads.filter((r) => Number.isFinite(r[left]));
      if (!reserve || !read.length || !under(read[0]) || msOf(read[0][resets]) <= now.getTime()) return [];
      const first = streakStart(read, 0, under);
      const id = findingKey(`${S}:${account}:${w}:${read[0][resets] ?? first.reading_at}`);
      const opened = read.slice(0, read.indexOf(first) + 1).findLast((r) => findingKey(`${S}:${account}:${w}:${r[resets]}`) === id) ?? read[0];
      return [{ id, severity, what: `${account}'s ${label} window has ${Number(read[0][left]).toFixed(1)}% left, under its ${reserve}% reserve, until it resets at ${opened[resets] ?? 'a time the endpoint did not give'}: the gate holds every car`, since: first.reading_at ?? first.recorded_at, link: null, source: usage.from }];
    }),
  );
  if (found.length) return broken(S, found);
  if (blind.length) return unread(S, `the newest usage reading of ${blind.join(', ')} in ${usage.from} is unreadable: its windows are not known`);
  return quiet(S, `each account's newest reading is above its reserves (5-hour ${reserves.fiveHour}%${lanes ? ` with ${lanes} lane(s) running` : ''}, weekly ${reserves.weekly}%)`);
}

/** A release named by its version, with its commit where both sides share one. @param {string | null | undefined} version @param {string | null | undefined} sha @param {string | null | undefined} other */
const releaseName = (version, sha, other) => (version && version !== other ? version : `${version ?? 'the release'} @${sha ?? '?'}`);

/**
 * #2213: what a release waiting on main means for the trains, or null when the dispatcher is not behind it. A running train
 * holds activation and keeps the release it runs on until it ends; a pending train's release is fixed only when it starts,
 * after the tick's activation attempt. `ready` is the next dispatch, `queued` a train behind it the advice is for, and
 * `starting` a train this tick starts, after its activation attempt.
 * @param {Row | null | undefined} v status.deployment.versions
 * @param {{ running?: number | null, ready?: number | null, queued?: number | null, starting?: boolean, activation?: Row | null, paused?: 'owner' | 'health' | null }} [o] `running` defaults to the versions' train
 * @returns {{ kind: 'held' | 'failed' | 'next_tick' | 'starting', from: string, to: string, running: number | null, ready: number | null, text: string } | null}
 */
export function upgradeWindowOf(v, o = {}) {
  const d = v?.dispatcher;
  if (!d?.installed || !(Number(d.behind) > 0)) return null;
  const at = { from: releaseName(d.version, d.sha, v?.main?.version), to: releaseName(v?.main?.version, v?.main?.sha, d.version), running: o.running === undefined ? (v?.train?.number ?? null) : o.running, ready: o.ready ?? null };
  const stop = liveStop(o.activation, d.sha);
  const kind = windowKind(at.running, o.starting === true, stop);
  return { kind, ...at, text: wordsOf(kind, { ...at, stop }, o) };
}

/** @param {'held' | 'failed' | 'next_tick' | 'starting'} kind @param {Omit<WindowFacts, 'next'> & { ready: number | null }} at @param {{ queued?: number | null, paused?: 'owner' | 'health' | null }} o */
function wordsOf(kind, at, { queued = null, paused = null }) {
  const next = at.ready ? `#${at.ready}` : 'the next train';
  const behind = queued && queued !== at.ready ? `; #${queued} starts only after ${next}, its release fixed only when it starts` : '';
  return `${PAUSED_WORDS.get(paused)?.(at.to) ?? ''}${WINDOW_WORDS.get(kind)?.({ ...at, next }) ?? ''}${behind}`;
}

/** #2213 (round 2, S2): dispatch.sh skips activation under an owner's pause; the health check's hold still activates and starts no train. @type {ReadonlyMap<unknown, (to: string) => string>} */
const PAUSED_WORDS = new Map([
  ['owner', (to) => `the dispatcher is paused by its owner: no tick tries ${to} or starts a train until dispatch.sh --resume; after that, `],
  ['health', (to) => `the health check holds the dispatcher: its ticks still try ${to}, but no train starts until a check passes; after that, `],
]);

/** The pause file's kind: the health check's hold or an owner's pause; null with no file. @param {boolean} there @param {Row | null | undefined} json */
export const pauseKind = (there, json) => (!there ? null : json?.owner === 'health' ? 'health' : 'owner');

/** @param {number | null} running @param {boolean} starting @param {Row | null} stop @returns {'held' | 'failed' | 'next_tick' | 'starting'} */
const windowKind = (running, starting, stop) => (running ? 'held' : starting ? 'starting' : stop ? 'failed' : 'next_tick');

/** A stop of the commit the dispatcher already runs is stale, an unfinished one never. @param {Row | null | undefined} stop @param {string | null | undefined} sha */
const liveStop = (stop, sha) => (stop && (stop.unfinished || !(sha && String(stop.sha ?? '').startsWith(sha))) ? stop : null);

/** @typedef {{ from: string, to: string, running: number | null, next: string, stop: Row | null }} WindowFacts */
/** @type {ReadonlyMap<unknown, (w: WindowFacts) => string>} */
const WINDOW_WORDS = new Map([
  ['starting', (w) => `${w.next} starts on the release the dispatcher runs when it starts: ${w.from} now, where this tick's activation left it; ${w.to} then waits for the gap after ${w.next} ends`],
  ['held', (w) => `train #${w.running} runs on ${w.from} and keeps it until it ends; ${w.to} waits for the gap after it: the first tick after #${w.running} ends tries ${w.to} before it dispatches ${w.next}, so plan the upgrade for that gap; ${w.next}'s release is fixed only when it starts`],
  ['failed', (w) => `the activation of ${w.stop?.version ?? w.to} failed at its step ${w.stop?.step ?? 'unknown'}: each tick tries again before it dispatches ${w.next}, and while it fails the dispatcher stays on ${w.from}; ${w.next}'s release is fixed only when it starts`],
  ['next_tick', (w) => `no train runs: the next tick tries to activate ${w.to} before it dispatches ${w.next}, which rides ${w.to} only if that activation succeeds, else ${w.from}`],
]);

/**
 * #2213: the signal's reader of the window's words, from this machine's versions and its last failed activation, read
 * once at the first ask; a read that fails says so in the words. @param {{ home?: string, read?: typeof readVersions }} [o]
 * @returns {(o: { running: number | null, ready: number, starting?: boolean }) => string | null}
 */
export function upgradeReader({ home = os.homedir(), read = readVersions } = {}) {
  /** @type {ReturnType<typeof readVersions> | undefined} */
  let v;
  return ({ running, ready, starting = false }) => {
    try {
      const deployment = deploymentOf() || null;
      v ??= read({ root: productRoot(), crontabText: readSchedule({ home, crontab: 'crontab' }), deployment, reading: null });
      return upgradeWindowOf(v, { running, ready, starting, activation: activationStop(readJson(activationFile(home, deployment), null)) })?.text ?? null;
    } catch (error) {
      return `the upgrade window could not be read (${whyOf(error)})`;
    }
  };
}

/**
 * #2213: info while a train runs or waits ready behind a release on main, in the snapshot's own words (an older snapshot's
 * worked out here); a failed activation stays the version signal's. @param {{ versions: Read, activation?: Row | null, ready?: number | null, upgrade?: Row | null, paused?: Read }} o @returns {Signal}
 */
function upgradeWindow({ versions, activation, ready, upgrade, paused }) {
  const S = 'upgrade_window';
  if (versions.why) return unread(S, versions.why);
  const v = versions.value;
  if (!v) return unread(S, 'the snapshot carries no versions: they could not be read where it was written');
  if (v.dispatcher?.installed && v.dispatcher.behind == null) return unread(S, `the dispatcher's lag behind ${mainOf(v)} could not be counted`);
  const w = windowNow(v, upgrade ?? upgradeWindowOf(v, { ready: ready ?? null, activation: activation ?? null }), { activation, paused });
  if (!w) return quiet(S, 'no release waits on main for the dispatcher');
  if (!w.running && !w.ready) return quiet(S, `${w.to} waits on main, and no train runs or waits ready`);
  const finding = { id: `${S}:${v.dispatcher?.sha ?? w.to}:${w.kind}:${w.running ?? w.ready}`, severity: /** @type {const} */ ('info'), what: `the upgrade to ${w.to}: ${w.text}`, since: v.dispatcher?.movedAt ?? null, link: null, source: versions.from };
  return { ...quiet(S, `${w.to} waits on main; its window is told as info`), findings: [{ ...finding, signal: S }] };
}

/** The snapshot's window in words read with the pause now, which health reads itself. @param {Row} v @param {Row | null} w @param {{ activation?: Row | null, paused?: Read }} o */
function windowNow(v, w, { activation, paused }) {
  const now = paused && !paused.why ? pauseKind(paused.value != null, paused.value?.json) : null;
  return w && now ? upgradeWindowOf(v, { running: w.running, ready: w.ready, activation: activation ?? null, paused: now }) : w;
}

/** @param {{ trains: Read, newest: Read, now: Date }} o @returns {Signal} */
function journalRows({ trains, newest, now }) {
  const S = 'journal_rows';
  if (trains.why) return unread(S, trains.why);
  const running = trains.value.filter((/** @type {Row} */ t) => t.state === 'running');
  if (!running.length) return quiet(S, 'no train runs: no row is owed');
  if (newest.why) return unread(S, newest.why);
  const names = running.map((/** @type {Row} */ t) => `#${t.train_issue}`).join(', ');
  const last = Math.max(...newest.value.map((/** @type {Row} */ r) => msOf(r.newest)).filter(Number.isFinite));
  const from = Math.max(last, Math.min(...running.map((/** @type {Row} */ t) => msOf(t.state_at)).filter(Number.isFinite)));
  const hours = Math.floor((now.getTime() - from) / HOUR);
  if (!(hours >= STOPPED_H)) return quiet(S, `a car_events, gate_runs or train_events row within ${STOPPED_H} h while ${names} runs`);
  const since = new Date(from).toISOString();
  return broken(S, [{ id: `${S}:${since}`, severity: 'red', what: `no car_events, gate_runs or train_events row for ${hours} h while ${names} runs: the journal's writers may have stopped`, since, link: null, source: newest.from }]);
}

/** #1377: an outage pushed down before the day's runs keeps its start. @param {{ probes: Read, now: Date }} o @returns {Signal} */
function probeDown({ probes, now }) {
  const S = 'probe';
  if (probes.why) return unread(S, probes.why);
  const targets = new Map([...groupBy(probes.value, (r) => String(r.target))].filter(([, runs]) => msOf(runs[0].recorded_at) >= now.getTime() - DAY));
  if (!targets.size) return unread(S, `no probe run in ${probes.from} over the last day: no target is probed here`);
  const down = (/** @type {Row} */ r) => !(r.ok === true || r.ok === 'true' || r.ok === 1);
  const found = [...targets].flatMap(([target, runs]) => {
    if (!down(runs[0])) return [];
    const first = streakStart(runs, 0, down);
    const since = runs.slice(0, runs.indexOf(first) + 1).find((r) => r.since)?.since ?? first.recorded_at;
    return [{ id: `${S}:${target}:${since}`, severity: /** @type {const} */ ('red'), what: `${target} is down: ${runs[0].reason ?? 'not ok'}`, since, link: null, source: probes.from }];
  });
  return found.length ? broken(S, found) : quiet(S, `each of ${targets.size} target(s) answered its newest probe`);
}

/**
 * #1545: `entities` names each running or arrived train, true with no ❌, null not read (outside the newest RIDES too);
 * a train it does not name is neither any more.
 * @param {{ rides: Read }} o @returns {Signal}
 */
function rideChecks({ rides }) {
  const s = rideVerdict({ rides });
  if (rides.why) return s;
  const of = (/** @type {Row} */ r) => (r.why ? null : !(r.rungs ?? []).some((/** @type {Row} */ l) => l.mark === MARK.bad));
  const entities = Object.fromEntries([...(rides.outside ?? []).map((n) => [String(n), null]), ...rides.value.map((/** @type {Row} */ r) => [String(r.train), of(r)])]);
  return { ...s, checked: { ...s.checked, entities } };
}

/** @param {{ rides: Read }} o @returns {Signal} */
function rideVerdict({ rides }) {
  const S = 'ride_check';
  if (rides.why) return unread(S, rides.why);
  /** @type {Row[]} */
  const list = rides.value;
  if (!list.length) return quiet(S, 'no arrived train waits for its close');
  const found = list.flatMap((r) => rideFinding(S, r));
  if (found.some((f) => f.severity === 'red')) return broken(S, found);
  const blind = list.filter((r) => r.why);
  const info = found.map((f) => ({ ...f, signal: S }));
  if (blind.length) return { ...unread(S, blind.map((r) => `#${r.train}: ${r.why}`).join('; ')), findings: info };
  // An info is no failure: the check passes, so a told red of another train clears beside it (#1478).
  return { ...quiet(S, `no ${MARK.bad} in the ride check of ${list.map((r) => `#${r.train}`).join(', ')}, arrived and not closed${info.length ? `; ${info.length} waiting for its close` : ''}`), findings: info };
}

/** A ❌ is red; else the ⏳ rungs, never ⚪, are one info (#1478). @param {string} S @param {Row} r @returns {Omit<Finding, 'signal'>[]} */
function rideFinding(S, r) {
  const of = (/** @type {string} */ mark) => (r.rungs ?? []).filter((/** @type {Row} */ l) => l.mark === mark);
  const lines = (/** @type {Row[]} */ ls) => ls.map((l) => `${l.mark} ${l.rung}: ${l.text}`).join('; ');
  const [bad, waiting] = [of(MARK.bad), of(WAIT)];
  const at = { since: r.state_at ?? null, link: r.link, source: r.from };
  if (bad.length) return [{ id: `${S}:${r.train}:${[...new Set(bad.map((l) => l.rung))].join('+')}`, severity: 'red', what: `train #${r.train}'s ride check: ${lines(bad)}`, ...at }];
  return waiting.length ? [{ id: `${S}:${r.train}:arrived`, severity: 'info', what: `train #${r.train} arrived, not closed: ${lines(waiting)}`, ...at }] : [];
}

/** @typedef {{ at: string | null, line: string }} Run */

/** The run-closing lines since the last OK one: HEAL, SKIP and a run's own FAIL lines are no run (#1487). @param {string} text */
function pullRuns(text) {
  /** @type {Run[]} */
  let fails = [];
  /** @type {string | null} */
  let lastOk = null;
  /** @type {string | null} */
  let detail = null;
  for (const line of text.split('\n')) {
    if (RUN_OK.test(line)) [fails, lastOk, detail] = [[], line.split(/\s+/)[1], null];
    else if (PULL_DETAIL.test(line)) detail = line;
    else {
      const m = RUN_FAIL.exec(line);
      if (m) fails.push({ at: m[1] ?? null, line });
    }
  }
  return { fails, lastOk, detail: detail ?? fails.at(-1)?.line ?? null };
}

/** Named by what began it, a failure or the copy going stale, until a pull advances the copy. @param {ReturnType<typeof pullRuns>} runs @param {{ synced: string | null, staleAt: number }} copy */
function pullIncident(runs, { synced, staleAt }) {
  const [first] = runs.fails;
  if (first && (first.at == null || msOf(first.at) < staleAt)) return { id: `journal_pull:${first.at ?? `legacy:${runs.lastOk ?? 'start'}`}`, since: first.at };
  return { id: `journal_pull:stale:${synced ?? 'never'}`, since: synced };
}

/** @param {{ pull: Read, now: Date }} o @returns {Signal} */
function journalPull({ pull, now }) {
  const S = 'journal_pull';
  if (pull.why) return unread(S, pull.why);
  const p = pull.value;
  if (p.local) return quiet(S, 'the journal is local here (RT_GCP_PROJECT=none): nothing is pulled');
  if (!p.record) return quiet(S, 'no journal pull is installed here');
  const runs = pullRuns(p.text);
  const n = runs.fails.length;
  const staleAt = msOf(p.synced ?? p.installedAt) + p.limit;
  const stale = !(now.getTime() < staleAt);
  const copy = p.synced ? `the copy last advanced at ${p.synced}` : `the copy has not been synced since the pull's install at ${p.installedAt}`;
  if (n < PULL_STREAK && !stale) return quiet(S, `${n} failed pull(s) in a row, under ${PULL_STREAK}; ${copy}`);
  const { id, since } = pullIncident(runs, { synced: p.synced, staleAt });
  const failing = `the journal's pull failed ${n} times in a row since ${runs.fails[0]?.at ?? 'a time its log does not say'}: ${runs.detail}`;
  const unmoved = `no pull has advanced the journal's copy in over ${p.limit / 60_000} min: ${copy}${n ? `; the last ${n} pull(s) failed: ${runs.detail}` : ''}`;
  return broken(S, [{ id, severity: 'amber', what: n >= PULL_STREAK ? `${failing}${stale ? `; ${copy}` : ''}` : unmoved, since, link: pull.from, source: pull.from }]);
}

/** @typedef {{ file: string, there: boolean, kind?: 'launcher' | 'worktree' }} Scheduled  what a line runs, or what it needs and does not find; kind: a launcher's line's */

/** #2094: a schedule line whose dispatch.sh, launcher or worktree is gone fails every tick, and says so nowhere else. @param {{ schedule?: Read }} o @returns {Signal} */
function dispatcherSchedule({ schedule }) {
  const S = 'dispatcher_schedule';
  if (!schedule) return unread(S, 'the schedule was not read');
  if (schedule.why) return unread(S, schedule.why);
  const { scripts, primary } = schedule.value;
  if (!scripts.length) return quiet(S, `no dispatcher line of this deployment in ${schedule.from}: the deployment check says so`);
  const gone = scripts.filter((/** @type {Scheduled} */ s) => !s.there);
  if (!gone.length) return quiet(S, `the schedule runs ${scripts.map((/** @type {{ file: string }} */ s) => s.file).join(', ')}, which is there`);
  const inFolder = (/** @type {Scheduled} */ s) => s.kind === 'worktree' || path.basename(path.resolve(s.file, '..', '..')) === SYSTEM_FOLDER;
  const cure = (/** @type {Scheduled} */ s) => (s.kind === 'launcher' ? `Install the launcher again, in manual mode: ${INSTALL_LAUNCHER}` : `Run ${path.join(primary, inFolder(s) ? SYSTEM_FOLDER : '', 'train', 'dispatch.sh')} --install, in manual mode`);
  return broken(S, gone.map((/** @type {Scheduled} */ s) => ({ id: `${S}:${s.file}`, severity: 'red', what: `the dispatcher's schedule runs ${s.kind === 'worktree' ? 'in ' : ''}${s.file}, which is not there: every tick fails. ${cure(s)}`, since: null, link: null, source: schedule.from })));
}

/** #2288: each limit standing on a host's resource; run.mjs clears one once that resource answers, a spent budget ends at its reset. @param {{ limits?: Read, now: Date }} o @returns {Signal} */
function githubLimit({ limits, now }) {
  const S = 'github_limit';
  if (!limits) return unread(S, "GitHub's limits were not read");
  if (limits.why) return unread(S, limits.why);
  /** @type {import('../../quality/gh/limit.mjs').LimitRecord[]} */
  const stand = (limits.value ?? []).filter((/** @type {import('../../quality/gh/limit.mjs').LimitRecord} */ r) => standing(r, now.getTime()));
  if (!stand.length) return quiet(S, 'no GitHub limit stands');
  return broken(S, stand.map((l) => ({ id: `${S}:${l.host}:${l.resource}:${l.since}`, severity: 'amber', what: `${l.host} limits ${l.resource}: ${limitWords({ ...l, left: null })}, met by ${l.tool}`, since: l.since, link: null, source: limits.from })));
}

/** @param {Finding} f */
const timeOf = (f) => (f.since && Number.isFinite(Date.parse(f.since)) ? Date.parse(f.since) : Infinity);

/** @typedef {{ reviewers: Read, costs: Read, nightly: Read, usage: Read, trains: Read, newest: Read, probes: Read, rides: Read, reserves: { fiveHour: number, weekly: number } | null, nightlyH?: number, vulnerabilities?: Read, repo: string | null, freshness?: Row | null }} JournalReads */

/**
 * Pure: a source not read is `ok: null` with its reason, never a pass.
 * @param {{ now: Date, clock: Row | null, health: Read, versions: Read, lastTick: Row | null, activation?: Row | null, beats: Read, log: Read, paused: Read, journal: Read, pull: Read, lastGood: string | null, busyTicks?: number | null, gateReserve?: number | null, lanes?: number | null, ready?: number | null, upgrade?: Row | null, schedule?: Read, limits?: Read, closures?: Read, memory?: Read, remote?: Read, train?: number | null } & JournalReads} o
 */
export function healthOf(o) {
  const signals = [deploymentHealth(o), versionBehind(o), conductor(o), activationLock(o), pause(o), journalSignal(o), journalPull(o), reviewerFailures(o), testCost(o), nightlyCoverage(o), nightlyVulnerability(o), usageWindows(o), journalRows(o), probeDown(o), rideChecks(o), dispatcherSchedule(o), upgradeWindow(o), githubLimit(o)];
  const { open, closed } = closedOut(signals.flatMap((s) => s.findings), o);
  const findings = open.sort((a, b) => RANK[a.severity] - RANK[b.severity] || timeOf(a) - timeOf(b));
  return { findings, checked: signals.map((s) => withClosed({ ...s.checked, revision: REVISIONS[s.checked.signal] ?? 1 }, closed.get(s.checked.signal))) };
}

/**
 * #2207: a red or amber finding the owner closed, its close still holding, leaves `findings` for its signal's `checked`,
 * which stays failed; a projection not read closes nothing. @param {Finding[]} all @param {{ now: Date, closures?: Read, memory?: Read }} o
 */
function closedOut(all, { now, closures, memory }) {
  const closes = closures?.why ? null : closuresIn(closures?.value)?.closed;
  const seen = memory?.why || !memory?.value ? null : memoryKeyed(memory.value);
  /** @type {Map<string, Closed[]>} */
  const closed = new Map();
  const open = all.filter((f) => {
    const c = closes?.[f.id];
    if (!c || f.severity === 'info' || closeLapse(f, c, seen, now.getTime())) return true;
    closed.set(f.signal, [...(closed.get(f.signal) ?? []), { ...f, closed_at: c.at, reason: c.reason ?? null, by: c.by, occurrence: c.occurrence ?? null, closed_severity: c.severity ?? null }]);
    return false;
  });
  return { open, closed };
}

/** A failed check with closed findings says each close, and never reads as a pass. @param {Checked} c @param {Closed[] | undefined} closed @returns {Checked} */
const withClosed = (c, closed) => (closed ? { ...c, why: `${c.why}; closed: ${closed.map((f) => `${f.closed_at}, ${f.reason ?? 'no reason given'}`).join('; ')}`, closed } : c);

/** #2213: the first ready train in the snapshot's queue, the one the next dispatch takes; null with none. @param {Row | null} raw */
function readyOf(raw) {
  const ready = new Set((Array.isArray(raw?.trains) ? raw.trains : []).filter((t) => t?.state === 'ready').map((t) => t.train));
  return (Array.isArray(raw?.queue) ? raw.queue : []).find((n) => ready.has(n)) ?? null;
}

/** #2213: the next dispatch and the snapshot's own upgrade words. @param {Row | null} raw */
const upgradeReads = (raw) => ({ ready: readyOf(raw), upgrade: raw?.status?.deployment?.upgrade ?? null });

/** #2256: each running conductor's remote-access fact. @param {Row | undefined} status @param {string} file @returns {Read} */
const remoteRead = (status, file) => (Array.isArray(status?.machine?.conductors) ? { from: `${file} (status.machine.conductors)`, value: status.machine.conductors, why: null } : { from: file, why: 'the snapshot carries no conductors of this machine' });

/** @param {Row | null} raw @param {string} file @param {string | null} why */
export function snapshotReads(raw, file, why) {
  const status = raw?.status;
  const { five_hour: gateReserve, lanes } = status?.machine?.reserves ?? {};
  return {
    versions: status ? { from: `${file} (status.deployment.versions)`, value: status.deployment?.versions ?? null } : { from: file, why: why ?? `${file} cannot be read` },
    lastTick: raw?.last_tick ?? null,
    activation: status?.deployment?.activation ?? null,
    lastGood: status?.sources?.journal?.read_at ?? null,
    gateReserve: Number.isFinite(gateReserve) ? gateReserve : null,
    lanes: Number.isInteger(lanes) ? lanes : null,
    remote: remoteRead(status, file),
    ...upgradeReads(raw),
  };
}

/** @param {unknown} error */
const whyOf = (error) => String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0];

/** ENOENT is a value of null, not a failure. @param {() => string} where @param {(file: string) => any} read @returns {Read} */
function readOr(where, read) {
  let from = '?';
  try {
    from = where();
    return { from, value: read(from), why: null };
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return { from, value: null, why: null };
    return { from, why: `${from} cannot be read: ${whyOf(error)}` };
  }
}

/** @param {string} file */
const jsonOrNull = (file) => {
  const text = fs.readFileSync(file, 'utf8');
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** @param {string} file */
const jsonOf = (file) => {
  const value = jsonOrNull(file);
  if (value == null) throw new Error('not JSON');
  return value;
};

/** @param {string} dir @param {number | null} train */
const beatsIn = (dir, train) =>
  fs.readdirSync(dir).flatMap((name) => {
    const m = /^heartbeat-(\d+)\.json$/.exec(name);
    if (!m || (train != null && Number(m[1]) !== train)) return [];
    const file = path.join(dir, name);
    return [{ file, train: Number(m[1]), beat: readOr(() => file, jsonOrNull).value ?? null }];
  });

/**
 * This deployment's journal pull from its files alone (#1487): its record, its log back to the last OK run, the copy's
 * `_synced`; so it reads when the journal is what broke.
 * @param {{ stateDir: () => string, home: string, local: boolean, limit: number }} o @returns {Read}
 */
function pullRead({ stateDir, home, local, limit }) {
  if (local) return { from: 'RT_GCP_PROJECT', value: { local: true }, why: null };
  const recorded = readOr(stateDir, readRecord);
  if (recorded.why) return recorded;
  if (!recorded.value) return { ...recorded, value: { record: null } };
  const { record, at } = recorded.value;
  const log = readOr(() => logOf(home, record.dataset), (file) => tailOf(file, TAIL_BYTES, RUN_OK));
  if (log.why) return log;
  const synced = syncedAt({ file: journalFile(stateDir()), source: () => record.source });
  return { from: log.from, value: { record, installedAt: at, text: String(log.value ?? ''), synced, limit }, why: null };
}

/** @param {import('../watch/schedule-line.mjs').Read} r @returns {Scheduled} */
function scheduled(r) {
  const missing = missingOf(r, fs.existsSync);
  const file = missing ?? r.launcher ?? r.script;
  return { file, there: missing === null, ...(r.launcher === null ? {} : { kind: file === r.checkout ? 'worktree' : 'launcher' }) };
}

/** #2094: what each of this deployment's schedule lines runs, and whether all it needs is there. @param {string} home @param {() => string | null} deployment @returns {Read} */
function scheduleRead(home, deployment) {
  const from = onMac() ? 'the LaunchAgents' : 'the crontab';
  try {
    const own = taggedLines(readSchedule({ home, crontab: process.env.DISPATCH_CRONTAB || 'crontab' }), deployment()).map(readScheduleLine);
    const scripts = own.flatMap((r) => (r && 'script' in r ? [scheduled(r)] : []));
    const root = productRoot();
    return { from, value: { scripts: [...new Map(scripts.map((s) => [s.file, s])).values()], primary: primaryCheckout(root) ?? root }, why: null };
  } catch (error) {
    return { from, why: `${from} cannot be read: ${whyOf(error)}` };
  }
}

/**
 * `ownDir`: the deployment's own state folder, where the station keeps the closes and the health memory (#2207).
 * @param {{ stateDir: () => string, beatDir: () => string, log: () => string, home?: string, train?: number | null, settings?: () => { get: (key: string) => unknown }, ownDir?: () => string }} o
 */
export function machineReads({ stateDir, beatDir, log, home = process.env.HOME || os.homedir(), train = null, settings = loadSettings, ownDir = () => ownStateDir() }) {
  const beats = readOr(beatDir, (dir) => beatsIn(dir, train));
  const busyTicks = orNull(() => Number(settings().get('busyPushAfter')));
  const most = Number.isInteger(busyTicks) && Number(busyTicks) > 0 ? Number(busyTicks) : null;
  const read = readOr(log, busyTail);
  const tail = read.value ? { from: read.from, value: read.value.text, cut: read.value.cut, why: null } : read;
  return {
    train,
    health: readOr(() => path.join(stateDir(), 'health.json'), jsonOf),
    paused: readOr(() => path.join(stateDir(), 'dispatch-paused.json'), (f) => ({ json: jsonOrNull(f), at: fs.statSync(f).mtime.toISOString() })),
    beats: beats.value === null && !beats.why ? { ...beats, value: [] } : beats,
    log: tail.value === null && !tail.why ? { from: tail.from, why: `${tail.from} is not there: no tick has been logged` } : tail,
    busyTicks: most,
    pull: pullRead({ stateDir, home, local: orNull(() => googleCloudOff(/** @type {any} */ (settings()))) === true, limit: orNull(() => staleMs(settings())) ?? staleMs({ get: () => null }) }),
    schedule: scheduleRead(home, () => /** @type {string | null} */ (settings().get('deployment') ?? null)),
    limits: readOr(ownDir, limitRecords),
    closures: readOr(() => path.join(ownDir(), CLOSED_FILE), jsonOf),
    memory: readOr(() => path.join(ownDir(), MEMORY_FILE), jsonOf),
  };
}

/** @typedef {string | { bigquery: string, sqlite: string }} Sql */
/** @typedef {(view: string, sql: Sql) => Promise<{ journal: Row, rows: Row[] }>} Ask */

const T = (/** @type {string} */ table) => `\`{{project}}.{{dataset}}.${table}\``;
/** @param {(store: 'bigquery' | 'sqlite') => string} text @returns {Sql} */
const pair = (text) => ({ bigquery: text('bigquery'), sqlite: text('sqlite') });
/** @param {number} days @param {'bigquery' | 'sqlite'} store */
const ago = (days, store) => (store === 'bigquery' ? `TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL ${days} DAY)` : `unixepoch('now', '-${days} days', 'subsec')`);
const TIMES = ['landed_at', 'started_at', 'state_at', 'recorded_at', 'reading_at', 'five_hour_resets_at', 'weekly_resets_at', 'newest', 'since'];

/** BigQuery's REST strings and the SQLite twin's values alike: a moment as ISO, a number's text a number. @param {Row} row */
const plainRow = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, TIMES.includes(k) ? bqIso(v) : typeof v === 'string' && NUMBER.test(v) ? Number(v) : v]));

/** Each journal read as [view, SQL], scoped to this repository. @param {string} zone an IANA name @param {string[]} [tools] the tools that serve the vulnerabilities class @param {string[]} [gated] those a gate holds by a figure's name, whose zeros and metrics are read too */
export function journalSql(zone, tools = [], gated = []) {
  const listed = (/** @type {string[]} */ names) => ['', ...names].map((t) => `'${t}'`).join(', ');
  const mine = ofRepo('v', { raw: true });
  const day = { bigquery: `DATE(v.started_at, '${zone}')`, sqlite: `date_tz(v.started_at, '${zone}')` };
  const newest = (/** @type {string} */ table) => `SELECT '${table}' AS name, MAX(v.recorded_at) AS newest FROM ${T(table)} AS v WHERE ${mine}`;
  return /** @type {Record<string, [string, Sql]>} */ ({
    reviewers: ['review_runs_facts', pair((s) => `SELECT v.reviewer_key, v.pr, v.landed_at, v.failed FROM ${T('review_runs_facts')} AS v WHERE ${mine} AND v.scope = 'car' AND v.landed_at >= ${ago(30, s)} ORDER BY v.landed_at DESC, v.pr DESC`)],
    costs: ['test_runs_latest', pair((s) => `SELECT ${day[s]} AS day, SUM(v.cost_usd) AS cost_usd, SUM(CASE WHEN v.cost_usd IS NULL AND v.build_id IS NOT NULL AND NOT IFNULL(v.coverage_build, FALSE) AND NOT IFNULL(v.dirty, FALSE) THEN 1 ELSE 0 END) AS unpriced FROM ${T('test_runs_latest')} AS v WHERE ${mine} AND v.started_at >= ${ago(30, s)} GROUP BY day ORDER BY day`)],
    nightly: ['test_runs_latest', `SELECT v.run_id, v.started_at, v.verdict, v.report_url FROM ${T('test_runs_latest')} AS v WHERE ${mine} AND v.label = 'coverage-daily' ORDER BY v.started_at DESC LIMIT 30`],
    vulnerabilities: ['static_findings_latest', pair((s) => `SELECT n.run_id, n.started_at, n.report_url, v.tool, v.kind, v.rule, v.status, v.reason, v.severity, v.count, v.value, v.baseline, v.held FROM ${T('test_runs_latest')} AS n LEFT JOIN ${T('static_findings_latest')} AS v ON v.repo = n.repo AND v.run_id = n.run_id AND v.tool IN (${listed(tools)}) AND (v.kind = 'tool' OR (v.kind = 'rule' AND v.count > 0) OR (v.kind IN ('rule', 'metric') AND v.tool IN (${listed(gated)}))) WHERE ${ofRepo('n', { raw: true })} AND n.label = 'coverage-daily' AND n.started_at >= ${ago(VULNERABILITY_DAYS, s)} ORDER BY n.started_at DESC, n.run_id, v.tool, v.kind, v.rule`)],
    usage: ['usage_reads_latest', pair((s) => `SELECT v.account, v.usage_from, v.reading_at, v.recorded_at, v.five_hour_left_pct, v.five_hour_resets_at, v.weekly_left_pct, v.weekly_resets_at FROM ${T('usage_reads_latest')} AS v WHERE ${mine} AND v.recorded_at >= ${ago(8, s)} ORDER BY v.recorded_at DESC LIMIT 500`)],
    trains: ['trains_latest', `SELECT v.train_issue, v.state, v.state_at FROM ${T('trains_latest')} AS v WHERE ${mine} AND v.state IN ('running', 'arrived') ORDER BY v.state_at DESC`],
    newest: ['car_events', ['car_events', 'gate_runs', 'train_events'].map(newest).join(' UNION ALL ')],
    probes: ['probe_runs_latest', pair((s) => `SELECT v.target, v.recorded_at, v.ok, v.reason, v.since FROM ${T('probe_runs_latest')} AS v WHERE ${mine} AND (v.recorded_at >= ${ago(1, s)} OR (v.pushed IS NOT NULL AND v.recorded_at >= ${ago(PROBE_DAYS, s)})) ORDER BY v.recorded_at DESC LIMIT 2000`)],
  });
}

/** @template T @param {() => T} read @returns {T | null} */
const orNull = (read) => {
  try {
    return read();
  } catch {
    return null;
  }
};

/** Every journal read not read, for a journal that gave no answer in time (#1487). @param {string} why @returns {JournalReads} */
export function journalUnread(why) {
  const not = { from: 'the journal', why };
  return { reviewers: not, costs: not, nightly: not, vulnerabilities: not, usage: not, trains: not, newest: not, probes: not, rides: not, reserves: null, repo: null, freshness: null };
}

/** The tools whose declarations serve the vulnerabilities class (#2589), with the owner's gate on it (#2603), from this checkout's files; none where the class is off or inapplicable. @returns {Promise<Serving[]>} */
async function vulnerabilityTools() {
  const [{ classTools }, { classRecord }, { limitFor }, { productFact }] = await Promise.all([import('../../ci/static/run.mjs'), import('../../ci/static/classes.mjs'), import('../../ci/static/policy.mjs'), import('../../lib/product.mjs')]);
  const own = classRecord(productRoot(), productFact('analysisClasses')).classes.vulnerabilities;
  if (own?.inapplicable || own?.policy === 'off') return [];
  return (await classTools({ has: null })).flatMap(({ tool, classes }) => {
    const served = classes.filter((c) => c.class === 'vulnerabilities');
    const metrics = [...new Set(served.map((c) => c.metric))];
    const limits = own?.policy === 'gate' ? { limits: Object.fromEntries(metrics.map((m) => [m, limitFor(own.limit, m)])), figures: Object.fromEntries(served.map(({ metric, unit, direction }) => [metric, { unit, direction }])) } : {};
    return metrics.length && /^[a-z][a-z0-9-]*$/.test(tool) ? [{ tool, metrics, ...limits }] : [];
  });
}

/** Their rows with the tools that serve the class, or why the declarations were not read. @param {Read} got @param {{ tools: Serving[], why?: string }} serving @returns {Read} */
const servedRead = (got, { tools, why }) => (why ? { from: got.from, why: `the tools of the vulnerabilities class cannot be read: ${why}` } : got.why ? got : { ...got, value: { rows: got.value, tools } });

/**
 * The journal's signals' reads, each with its own `why`; `ride` is the ride_check tool's answer for one train.
 * @param {{ ask: Ask, ride: (train: number) => Promise<Row> | Row, serving?: () => Promise<Serving[]> }} o @returns {Promise<JournalReads>}
 */
export async function journalReads({ ask, ride, serving = vulnerabilityTools }) {
  const cfg = orNull(() => ({ zone: config().timeZone, repo: orNull(() => config().repo) }));
  /** @type {{ tools: Serving[], why?: string }} */
  const served = await serving().then((tools) => ({ tools }), (error) => ({ tools: [], why: whyOf(error) }));
  const sql = journalSql(cfg?.zone ?? 'UTC', served.tools.map((t) => t.tool), served.tools.filter((t) => gatedOf([], t).length).map((t) => t.tool));
  /** @type {Row[]} */
  const seen = [];
  /** @type {Record<string, Read>} */
  const got = Object.fromEntries(
    await Promise.all(
      Object.entries(sql).map(async ([key, [view, text]]) => {
        try {
          const { journal, rows } = await ask(view, text);
          seen.push(journal);
          // Rows of a stale copy prove nothing now, either way: the signal is not read (#1444 C6).
          if (journal.stale === true) return [key, { from: String(journal.read), why: `${journal.read} was read from a stale local copy: ${journal.why ?? `synced ${journal.synced_at ?? 'never'}`}` }];
          return [key, { from: String(journal.read), value: rows.map(plainRow), why: null }];
        } catch (error) {
          return [key, { from: view, why: `${view} cannot be read: ${whyOf(error)}` }];
        }
      }),
    ),
  );
  const repo = cfg?.repo ?? null;
  /** @type {Row[]} */
  const listed = got.trains.why ? [] : got.trains.value;
  const arrived = listed.filter((t) => t.state === 'arrived').slice(0, RIDES);
  const rides = await Promise.all(
    arrived.map(async (/** @type {Row} */ t) => {
      const at = { train: t.train_issue, state_at: t.state_at, link: linkOf(repo, 'issues', t.train_issue) };
      try {
        const r = await ride(t.train_issue);
        return { ...at, rungs: r.rungs, from: `ride_check (${[r.journal?.read ?? []].flat().join(', ')})` };
      } catch (error) {
        return { ...at, why: whyOf(error) };
      }
    }),
  );
  const reserves = orNull(() => {
    const s = loadSettings();
    const r = { fiveHour: Number(s.get('gateReserve')), weekly: Number(s.get('gateWeeklyReserve')) };
    return Number.isFinite(r.fiveHour) && Number.isFinite(r.weekly) ? r : null;
  });
  const nightlyH = nightlyLimit(orNull(() => loadSettings().get('nightlyCron')));
  const freshness = seen.find((j) => j.stale === true) ?? seen[0] ?? null;
  return { reviewers: got.reviewers, costs: got.costs, nightly: got.nightly, vulnerabilities: servedRead(got.vulnerabilities, served), usage: got.usage, trains: got.trains, newest: got.newest, probes: got.probes, rides: got.trains.why ? got.trains : { from: 'ride_check', value: rides, outside: listed.filter((t) => !arrived.includes(t)).map((t) => Number(t.train_issue)) }, reserves, nightlyH, repo, freshness };
}
