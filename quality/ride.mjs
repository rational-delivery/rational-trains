// Pure: the callers fetch the journal's rows and post what this returns. Times are RT_TIME_ZONE's.
import { failureOf, FAILURES, NOT_STARTED } from '../cloud-reviewer/lib/ladder.mjs';
import { timeZone, zoneName } from '../lib/config.mjs';
import { isProductLive, NO_PREVIEW, NO_PRODUCTION } from '../lib/product.mjs';
import { BILLING, billingNote, costNote, GATING, NAMES, NON_GATING, RIDE_ORDER } from '../lib/reviewers.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { NOT_RUN } from '../lib/test-executor/port.mjs';
import { journalName } from './journal.mjs';

export const STATUS_MARK = '<!-- train-status -->';
const ORDER = RIDE_ORDER;
const FORMATS = new Map();
const formatIn = (zone) => {
  if (!FORMATS.has(zone)) FORMATS.set(zone, new Intl.DateTimeFormat('sv-SE', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }));
  return FORMATS.get(zone);
};

/** "2026-10-07 10:51:17" in RT_TIME_ZONE: must match the gantt's dateFormat. @param {string} iso @param {string} [zone] */
export const local = (iso, zone = timeZone()) => formatIn(zone).format(new Date(iso));
const ms = (iso) => Date.parse(iso);
/** A gantt label: no ":" (it ends the name), "#" or ";" (Mermaid entities), one line, short. */
export const label = (s) => String(s ?? '').replace(/[:#;\r\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || '-';
export const span = (seconds) => {
  if (!Number.isFinite(seconds) || seconds < 0) return '–';
  const m = Math.round(seconds / 60);
  return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min` : `${m} min`;
};
const gateWord = (detail) => String(detail ?? '').split(/[\s(]/)[0] || 'landed';

export const noPreview = (e) => e?.stage === 'preview_verified' && String(e.detail ?? '').endsWith(`: ${NO_PREVIEW}`);
export const noProduction = (e) => e?.stage === 'production_verified' && String(e.detail ?? '').endsWith(`: ${NO_PRODUCTION}`);

/** #2230: a run's wait for room, from its waiting to its resumption, its expiry or its end, the time it waited in its name. @returns {any[]} */
function waitBars(start, { sorted, pairOf, now }) {
  const w = start.stage === 'tests_waiting' ? start : sorted.find((e) => e.stage === 'tests_waiting' && pairOf(e) === pairOf(start));
  if (!w) return [];
  const end = sorted.find((e) => ['tests_resumed', 'tests_wait_expired', 'tests_end'].includes(e.stage) && pairOf(e) === pairOf(w));
  const bar = { head: w.head, name: `waiting (quota) ${span((ms(end?.ts ?? now) - ms(w.ts)) / 1000)}`, start: w.ts, end: end ? end.ts : now, tag: end ? 'done' : 'active', waiting: true };
  return end?.stage === 'tests_resumed' ? [bar, { head: w.head, name: 'tests resumed', start: end.ts, milestone: true }] : [bar];
}

/** A run's bar: running, waiting for room, which never reads as running (#2230), or its end's word, not run where its wait expired. */
function testsBar(e, end, ride) {
  const held = !end && waitBars(e, ride)[0]?.tag === 'active';
  const word = end?.stage === 'tests_wait_expired' ? NOT_RUN.words : end ? String(end.detail ?? '') : held ? 'waiting (quota)' : 'running';
  return { head: e.head, name: `tests ${word}`, start: e.ts, end: end ? end.ts : ride.now, tag: !end ? 'active' : /FAIL/.test(word) ? 'crit' : 'done', ...(held ? { held } : {}) };
}

// Spans are paired by event id without its stage; the car issue's filing is left out: days before the ride, it would flatten it.
export function rideBars(events, { now = new Date().toISOString() } = {}) {
  const sorted = [...events].sort((a, b) => ms(a.ts) - ms(b.ts));
  const pairOf = (e) => String(e.event_id).replace(`:${e.stage}`, ':');
  // A wait that expired ends its run as not run, its tests_end, written after it, kept where there is one.
  const ends = new Map(sorted.filter((e) => ['tests_wait_expired', 'tests_end', 'review_landed'].includes(e.stage)).map((e) => [pairOf(e), e]));
// The product's own going live is the one that matters; another site's only when it has none.
  const appLive = sorted.some((e) => isProductLive(e));
  const bars = [];
  for (const e of sorted) {
    if (e.stage === 'tests_start') bars.push(testsBar(e, ends.get(pairOf(e)), { sorted, pairOf, now }));
    else if (e.stage === 'review_start') {
      const end = ends.get(pairOf(e));
      const word = end ? gateWord(end.detail) : 'running';
      bars.push({ head: e.head, name: `${NAMES[e.reviewer] ?? 'review'} ${word}`, start: e.ts, end: end ? end.ts : now, tag: !end ? 'active' : /FAIL/.test(word) ? 'crit' : 'done' });
    } else if (e.stage === 'tests_waiting') bars.push(...waitBars(e, { sorted, pairOf, now }));
    else if (e.stage === 'fix_pushed') bars.push({ head: e.head, name: 'fix pushed', start: e.ts, milestone: true });
    else if (e.stage === 'tests_skipped') bars.push({ head: e.head, name: 'tests skipped, already passed', start: e.ts, milestone: true });
    else if (e.stage === 'round_recorded') bars.push({ head: e.head, name: e.detail ?? 'round', start: e.ts, milestone: true });
    else if (e.stage === 'pr_opened') bars.push({ head: null, name: 'PR opened', start: e.ts, milestone: true, first: true });
    else if (e.stage === 'merged') bars.push({ head: e.head, name: 'merged', start: e.ts, milestone: true, release: true });
    else if (e.stage === 'live' && (!appLive || isProductLive(e))) bars.push({ head: e.head, name: isProductLive(e) ? 'live' : `live (${e.detail ?? 'site'})`, start: e.ts, milestone: true, release: true });
    else if (e.stage === 'production_verified') bars.push({ head: null, name: `verified ${e.detail ?? ''}`, start: e.ts, milestone: true, release: true });
    else if (e.stage === 'preview_verified') bars.push({ head: null, name: noPreview(e) ? 'merged, no preview' : 'on the preview', start: e.ts, milestone: true, release: true });
  }
  return bars;
}

const line = (b) => {
  const start = local(b.start);
  if (b.milestone) return `    ${label(b.name)} :milestone, ${start}, 1m`;
  const end = ms(b.end) > ms(b.start) ? local(b.end) : start;
  return `    ${label(b.name)} :${b.tag}, ${start}, ${end}`;
};

export function gantt(sections, { title = null } = {}) {
  const all = sections.flatMap((s) => s.bars);
  if (!all.length) return '';
  const days = new Set(all.map((b) => local(b.start).slice(0, 10)));
  return [
    '```mermaid',
    'gantt',
    ...(title ? [`    title ${label(title)}`] : []),
    '    dateFormat YYYY-MM-DD HH:mm:ss',
    `    axisFormat ${days.size > 1 ? '%d.%m %H:%M' : '%H:%M'}`,
    '    todayMarker off',
    ...sections.filter((s) => s.bars.length).flatMap((s) => [`    section ${label(s.name)}`, ...s.bars.map(line)]),
    '```',
  ].join('\n');
}

/** @typedef {{ rounds?: import('./journal.mjs').Row[], now?: string, sleeps?: { sleptMs: number, from: string, to: string }[] }} RideOptions */
/** @param {import('./journal.mjs').Row[]} events @param {RideOptions} [opts] */
export function carSections(events, { rounds = [], now, sleeps = [] } = {}) {
  const bars = rideBars(events, { now });
  // By the commit's first 7 digits: a test run names it by 8, a review by 40.
  const key = (head) => String(head ?? '').slice(0, 7);
  const roundOf = (k) => rounds.findIndex((r) => key(r.head) === k);
  const heads = [];
  for (const b of bars) if (b.head && !b.release && !heads.includes(key(b.head))) heads.push(key(b.head));
  const sections = heads.map((k) => {
    const i = roundOf(k);
    return { name: i >= 0 ? `round ${i + 1} · ${k}` : `${k} (not reviewed)`, bars: bars.filter((b) => b.head && key(b.head) === k && !b.release) };
  });
  const opened = bars.filter((b) => b.first);
  if (opened.length) {
    if (sections.length) sections[0].bars.unshift(...opened);
    else sections.push({ name: 'opened', bars: opened });
  }
  sections.push({ name: 'release', bars: bars.filter((b) => b.release) });
// The host's sleeps as bars of their own, so a run drawn across one does not read as slow; alone they draw nothing.
  if (bars.length && sleeps.length) sections.push({ name: 'host', bars: sleeps.map((s) => ({ head: null, name: `host asleep about ${span(s.sleptMs / 1000)}`, start: s.from, end: s.to, tag: 'crit' })) });
  return sections;
}

/** @param {import('./journal.mjs').Row[]} events @param {RideOptions} [opts] */
export function carRide(events, { rounds = [], now, sleeps = [] } = {}) {
  const chart = gantt(carSections(events, { rounds, now, sleeps }));
  return chart ? [`**The ride** (times in ${zoneName()}, from ${journalName('car_events')}):`, '', chart].join('\n') : '';
}

// No round on this car (seen only at the close-out) is a dash, not a review that found nothing.
const krf = (r) => (Number(r?.rounds) > 0 ? `${r.kept ?? 0} / ${r.real ?? 0} / ${r.false ?? 0}` : '–');
const nameOf = (key) => NAMES[key] ?? key;
const landedFailure = (car, key) => (car.events ?? []).filter((e) => e.reviewer === key && e.stage === 'review_landed').map((e) => failureOf(e.detail)).at(-1) ?? null;
// A failed run says why in a word (#736), a gating reviewer's too; else a non-gating one says why from the ride.
export function reviewerCell(car, key) {
  const r = car.reviews?.[key];
  if (Number(r?.rounds) > 0) return krf(r);
  const why = r?.failed ?? landedFailure(car, key);
  if (why) return `✗ ${why}`;
  const reviewed = Object.values(car.reviews ?? {}).some((x) => Number(x?.rounds) > 0);
  if (!NON_GATING.includes(key) || !reviewed) return '–';
  const mine = (car.events ?? []).filter((e) => e.reviewer === key);
  if (!mine.some((e) => e.stage === 'review_start')) return r ? 'close-out' : NOT_STARTED;
  return mine.some((e) => e.stage === 'review_landed') ? 'landed, not reported' : 'running';
}

export const FAILING_MARK = '**Reviewers failing:**';
const failedOn = (car, key) => (Number(car.reviews?.[key]?.rounds) > 0 ? null : (car.reviews?.[key]?.failed ?? landedFailure(car, key)));

/** #736: each reviewer whose latest cars failed, two at least or every car it was tried on, from the first of them. */
export function failingReviewers(cars, keys = ORDER) {
  const extra = [...new Set(cars.flatMap((c) => Object.keys(c.reviews ?? {})))].filter((k) => !keys.includes(k));
  return [...keys, ...extra].flatMap((key) => {
    const tried = cars.map((car, i) => ({ car, n: i + 1, why: failedOn(car, key) })).filter((t) => t.why || Number(t.car.reviews?.[key]?.rounds) > 0);
    const streak = [];
    for (const t of [...tried].reverse()) {
      if (!t.why) break;
      streak.unshift(t);
    }
    if (!streak.length || (streak.length < 2 && streak.length < tried.length)) return [];
    const first = streak[0];
    const at = (first.car.events ?? []).find((e) => e.reviewer === key && e.stage === 'review_landed' && failureOf(e.detail))?.ts ?? first.car.opened ?? null;
    return [{ key, why: streak.at(-1).why, from: first.n, at, cars: streak.length, gating: GATING.includes(key) }];
  });
}

export const failingLine = (failing) =>
  failing.length ? `${FAILING_MARK} ${failing.map((f) => `${nameOf(f.key)}: ${FAILURES[f.why]} since car ${f.from}${f.at ? ` (${local(f.at).slice(11, 16)})` : ''}${f.gating ? ', and its cars wait for it' : ''}`).join(' · ')}` : null;
const money = (n) => (n == null ? '–' : `$${Number(n).toFixed(2)}`);
// Never a partial sum shown as the whole.
const known = (total, unknown) => (unknown ? `${money(total)} + ${unknown} unknown` : money(total));
const short = (sha) => String(sha ?? '').slice(0, 7);

// `cars`: the train's sub-issues in ride order, each with events, reviews (kept/real/false/rounds/cost) and tests (newest first).
export function renderStatus({ train, repoUrl, cars, updated = new Date().toISOString(), now = updated, nowText = null, earlier = null, configured = [], onMachine = false }) {
  const merged = cars.filter((c) => c.state === 'MERGED');
  const versions = merged.map((c) => c.version).filter(Boolean).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const runs = cars.flatMap((c) => c.tests ?? []);
  const passed = runs.filter((r) => r.verdict === 'PASSED').length;
  const total = (key, field) => cars.reduce((s, c) => s + (Number(c.reviews?.[key]?.[field]) || 0), 0);
// A reviewer seen only at the close-out shows in the cost alone, no column; one configured or tried on a car has one.
  const keys = [...ORDER, ...new Set(cars.flatMap((c) => Object.keys(c.reviews ?? {})).filter((k) => !ORDER.includes(k)))];
  const reviewers = keys.filter((k) => configured.includes(k) || cars.some((c) => Number(c.reviews?.[k]?.rounds) > 0 || failedOn(c, k)));
  const paidBy = keys.filter((k) => cars.some((c) => c.reviews?.[k]));
  const failing = failingLine(failingReviewers(cars, keys));
  const costed = runs.filter((r) => r.cost_usd != null && r.cost_usd !== '');
  const testsPaid = onMachine ? 'tests' : 'Cloud Build';
  const testCost = known(costed.reduce((s, r) => s + Number(r.cost_usd), 0), runs.length - costed.length);
  const reviewCost = (k) => known(total(k, 'cost'), total(k, 'costUnknown'));
  const costLabel = (k) => {
    const bills = cars.filter((c) => c.reviews?.[k]).flatMap((c) => c.reviews[k].bills ?? [{ billing: BILLING[k], cost: c.reviews[k].cost, costUnknown: c.reviews[k].costUnknown }]);
    const groups = [...new Set(bills.map((b) => b.billing))].map((billing) => {
      const mine = bills.filter((b) => b.billing === billing);
      return { billing, usd: mine.reduce((s, b) => s + Number(b.cost || 0), 0), unknown: mine.reduce((s, b) => s + Number(b.costUnknown || 0), 0) };
    });
    return groups.length === 1 ? costNote(groups[0].billing) : billingNote(groups, money);
  };
  const link = (kind, n) => `[#${n}](${repoUrl}/${kind}/${n})`;
  const state = (c) => (c.state === 'MERGED' ? (c.live ? '✅ live' : 'merged') : c.beat ? `🔧 ${c.beat}` : c.pr ? '🚃 open' : '⏳');
  const lastTests = (c) => {
    const r = (c.tests ?? [])[0];
    if (!r) return '–';
    const links = [r.report_url && `[report](${r.report_url})`, r.log_url && `[log](${r.log_url})`].filter(Boolean).join(' · ');
    return `${r.verdict ?? '?'}${links ? ` (${links})` : ''}`;
  };
  const toLive = (c) => (c.opened && c.live ? span((ms(c.live) - ms(c.opened)) / 1000) : '–');
  const rounds = (c) => Math.max(0, ...ORDER.map((k) => Number(c.reviews?.[k]?.rounds) || 0));
  const header = [
    STATUS_MARK,
    `### Train status: #${train} · ${merged.length} of ${cars.length} cars merged${versions.length ? ` · v${versions[0]}${versions.length > 1 ? `–v${versions.at(-1)}` : ''}` : ''}`,
    '',
    `_Updated ${local(updated)} ${zoneName()}, from ${journalName()} (\`${systemPrefix()}quality/train-status.mjs\`). Edited in place as the train moves: every test run, review, report and release refreshes it.${earlier ? ` Earlier trains: [${earlier.name}](${earlier.url}).` : ''}_`,
    '',
    ...(nowText ? [nowText, ''] : []),
    `${onMachine ? '**Tests on this machine:**' : '**Tests in the cloud:**'} ${runs.length} run${runs.length === 1 ? '' : 's'}, ${passed} passed${runs.length ? ` (${Math.round((100 * passed) / runs.length)}%)` : ''} · ${testsPaid} ${testCost}${onMachine ? '' : " (each run's billed minutes at the catalogue rate; the billing export has no per-build line)"}`,
    '',
    `**Reviews (kept / real / false, all rounds):** ${reviewers.map((k) => `${nameOf(k)} ${total(k, 'kept')} / ${total(k, 'real')} / ${total(k, 'false')}`).join(' · ') || 'none yet'}`,
    '',
    `**Cost so far:** ${[...paidBy.map((k) => `${nameOf(k)} ${reviewCost(k)} (${costLabel(k)})`), `${testsPaid} ${testCost}`].join(' · ')}`,
  ];
// An empty reviewer column breaks the whole table: cells as lists, joined once.
  const row = (cells) => `| ${cells.join(' | ')} |`;
  const columns = ['#', 'car', 'PR', 'version', 'state', 'last tests', ...reviewers.map((k) => `${nameOf(k)} k/r/f`), 'rounds', 'PR → live'];
  const table = [
    row(columns),
    `|${columns.map(() => '---').join('|')}|`,
    ...cars.map((c, i) =>
      row([
        i + 1,
        `${link('issues', c.issue)} ${label(c.title).slice(0, 48)}`,
        c.pr ? `${link('pull', c.pr)}${c.merge ? ` ([${short(c.merge)}](${repoUrl}/commit/${c.merge}))` : ''}` : '–',
        c.version ? `v${c.version}` : '–',
        state(c),
        lastTests(c),
        ...reviewers.map((k) => reviewerCell(c, k)),
        rounds(c) || '–',
        toLive(c),
      ]),
    ),
  ];
  const chart = gantt(
    cars.filter((c) => c.events?.length).map((c) => ({ name: `${cars.indexOf(c) + 1} · ${c.issue} ${c.title}`, bars: rideBars(c.events, { now }) })),
  );
  return [...header, '', ...(failing ? [failing, ''] : []), ...table, '', ...(chart ? [`**The ride** (one section per car, times in ${zoneName()}):`, '', chart] : ['_No ride yet: no car has events._'])].join('\n');
}

// Never an empty table: the last good body, with one line saying so at the top.
export function staleStatus(lastBody, reason, at = new Date().toISOString()) {
  const note = `> ⚠️ Not refreshed at ${local(at)} ${zoneName()}: ${label(reason).slice(0, 120)}. This is the last good status.`;
  const rest = String(lastBody ?? '').split('\n').filter((l, i) => !(i <= 2 && l.startsWith('> ⚠️ Not refreshed')));
  const [mark, ...body] = rest[0] === STATUS_MARK ? rest : [STATUS_MARK, ...rest];
  return [mark, note, ...body].join('\n');
}
