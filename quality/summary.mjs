// Pure: car-summary.mjs, history.mjs and train-status.mjs fetch the rows and post what this returns.
import { carRide, local, noPreview, noProduction, rideBars, span } from './ride.mjs';
import { isProductLive } from '../lib/product.mjs';
import { GATING, leftOut, NOT_RUN_BY_RULE, reviewHappened, ROUND_ONE_ONLY } from '../cloud-reviewer/lib/ladder.mjs';
import { beatAge, beatCars, beatFresh, beatLoad } from '../train/beat-file.mjs';
import { isTrainReview, metricsPage, TRAIN_LEVEL_DOC } from './train-reviews.mjs';
import { config, zoneName } from '../lib/config.mjs';
import { journalName } from './journal.mjs';
import { BILLING, billingNote, byBilling, costNote, NAMES } from '../lib/reviewers.mjs';
import { systemPrefix } from '../lib/system-root.mjs';

export const SUMMARY_MARK = '<!-- car-summary -->';
const NOT_RECOVERED = 'not recovered';
export const HISTORY_MARK = '<!-- quality-history -->';

const num = (v) => (v == null || v === '' ? null : Number(v));
const money = (n) => (n == null || !Number.isFinite(Number(n)) ? '–' : `$${Number(n).toFixed(2)}`);
const pct = (n) => (n == null || !Number.isFinite(Number(n)) ? '–' : `${Math.round(Number(n) * 100)}%`);
const fixed = (n, d = 1) => (n == null || !Number.isFinite(Number(n)) ? '–' : Number(n).toFixed(d));
const short = (sha) => String(sha ?? '').slice(0, 7);
const ms = (iso) => Date.parse(iso);
const cell = (s) => String(s ?? '').replace(/[|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim() || '–';
/** A part read as null (#2112) says so in its section, never as an empty table. @param {string} what @param {string | undefined} why */
const notShown = (what, why) => `_${what} were ${why ?? 'not read at this refresh'}._`;
const code = (s) => (s ? `\`${cell(s).replace(/`/g, "'")}\`` : '–');
/** A file and the parts of its test identity it has (#1197): one with none reads as the path alone. @param {Record<string, any>} f */
const testFile = (f) => {
  const identity = ['suite', 'component', 'target'].filter((k) => f[k]).map((k) => `${k} ${cell(f[k])}`);
  return `\`${cell(f.path)}\`${identity.length ? ` (${identity.join(', ')})` : ''}`;
};
// Plain full blocks: in a code span, or with "░" cells, GitHub's dark theme drew a grey box and a hatched pattern.
export const bar = (value, max, width = 10) => {
  // Unknown is no bar, never an empty one that reads as 0.
  if (value == null || value === '') return '';
  const v = Number(value);
  if (!Number.isFinite(v) || !(Number(max) > 0)) return '';
  const n = Math.max(0, Math.min(width, Math.round((v / Number(max)) * width)));
  return '█'.repeat(n);
};
export const duration = (seconds) => {
  if (!Number.isFinite(seconds) || seconds < 0) return '–';
  // Whole hours first, then split: 1 d 23 h 45 min is "2 d 0 h", never "1 d 24 h".
  const hours = Math.round(seconds / 3600);
  return hours >= 24 ? `${Math.floor(hours / 24)} d ${hours % 24} h` : span(seconds);
};
const between = (a, b) => (a && b ? duration((ms(b) - ms(a)) / 1000) : '–');

/** @param {import('./journal.mjs').Row[]} events @param {{ now?: string }} [opts] */
export function stageTimes(events, { now } = {}) {
  const out = new Map();
  for (const b of rideBars(events, { now })) {
    if (b.milestone || b.tag === 'active') continue;
    const key = b.name.startsWith('tests') ? 'tests' : b.name.split(' ')[0];
    const t = out.get(key) ?? { seconds: 0, spans: 0 };
    t.seconds += (ms(b.end) - ms(b.start)) / 1000;
    t.spans += 1;
    out.set(key, t);
  }
  return out;
}

// No review_runs row exists for these rounds, and none should: nothing ran. A reviewer's line is due only on a car it
// reviewed in a round of its own, Gemini's too (#2096): Codex's close-out row is no round (#1567).
export function roundsByRule(reviews) {
  const numbers = [...new Set(reviews.map((r) => num(r.round)).filter((n) => n != null))].sort((a, b) => a - b);
  const onCar = new Set(reviews.filter((r) => num(r.round) != null).map((r) => r.reviewer));
  const due = ROUND_ONE_ONLY.filter((key) => onCar.has(key));
  const out = [];
  let place = 0;
  for (const n of numbers) {
    const rows = reviews.filter((r) => num(r.round) === n);
    // Only a gating reviewer's review gives a round its place, as the car report counts it.
    if (!rows.some((r) => GATING.includes(r.reviewer) && reviewHappened(r.gate, { changedRead: r.changed_read ?? null, changedFiles: r.changed_files ?? null }))) continue;
    place += 1;
    for (const key of due) if (leftOut(key, place) && !rows.some((r) => r.reviewer === key)) out.push({ round: n, head: rows[0].head, reviewer: key });
  }
  return out;
}

// Never alone: it stands under the reviews, tests and cost of the same car. A missing figure says why, never 0.
export function speedLine(row) {
  const head = '**Speed** (Railgun: lines an hour of verified work, to compare our own runs; not comparable to a human figure):';
  if (!row) return `${head} not measured: no row in \`v_railgun\` for this car yet`;
  if (row.go_at == null) return `${head} not measured: no gate GO recorded for this car`;
  if (row.code_add == null) return `${head} not measured: lines recorded for ${num(row.prs_with_lines) ?? 0} of its ${num(row.prs_merged) ?? 0} merged PRs`;
  const mins = (m) => (num(m) == null ? '–' : span(Number(m) * 60));
  const fig = (v, why) => (num(v) == null ? `not measured (${why})` : `${Math.round(Number(v))}`);
  const net = `net ${fig(row.rg_net, row.ready_at == null ? 'no ready recorded' : 'under 5 minutes')} (${num(row.code_add)} lines of code, GO → ready ${mins(row.go_to_ready_min)})`;
  const gross = `gross ${fig(row.rg_gross, 'under 5 minutes, or not merged')} (${num(row.code_add) + (num(row.tests_add) ?? 0)} of code and tests, GO → merged ${mins(row.go_to_merged_min)})`;
  const flag = row.refactor_heavy === true || row.refactor_heavy === 'true' ? ' · refactor-heavy (flagged, never corrected)' : '';
  const fmt = (num(row.format_add) ?? 0) + (num(row.format_del) ?? 0) > 0 ? ` · ${row.format_only === true || row.format_only === 'true' ? 'format-only, ' : ''}${num(row.format_add)} + / ${num(row.format_del)} − lines of reformat commits apart` : '';
  return `${head} ${net} · ${gross}${flag}${fmt}`;
}

const billsText = (rows, key) => {
  const groups = byBilling(rows.map((r) => ({ billing: r.billing ?? BILLING[key], usd: num(r.cost_usd) })));
  return groups.length === 1 ? costNote(groups[0].billing) : billingNote(groups, money);
};

export function renderCarSummary({ car, events = [], reviews = [], findings = [], tests = [], rounds = [], costs = null, railgun = undefined, updated = new Date().toISOString() }) {
  const at = (stage, pick = (e) => true) => events.filter((e) => e.stage === stage && pick(e)).sort((a, b) => ms(a.ts) - ms(b.ts))[0]?.ts ?? null;
  const issueOpened = at('issue_opened', (e) => e.detail === `#${car.car_issue}`);
  const prOpened = at('pr_opened') ?? car.opened_at;
  const merged = at('merged') ?? car.merged_at;
  const live = at('live', (e) => isProductLive(e)) ?? at('live');
  const verified = at('production_verified');
  const previewed = at('preview_verified');
  const unserved = verified && events.some((e) => noProduction(e) && e.ts === verified);
  const unpreviewed = previewed && events.some((e) => noPreview(e) && e.ts === previewed);
  const state = verified ? (unserved ? '✅ released (no production)' : '✅ verified in production') : live ? '✅ live' : previewed ? (unpreviewed ? '✅ on the train branch (no preview)' : '✅ on the train branch, checked on its preview') : merged ? 'merged' : car.state === 'CLOSED' ? 'closed without merging' : '🚃 open';
  const times = stageTimes(events);
  const reviewCost = reviews.reduce((s, r) => s + (num(r.cost_usd) ?? 0), 0);
  const reviewUnknown = reviews.filter((r) => num(r.cost_usd) == null).length;
  const testCost = tests.reduce((s, t) => s + (num(t.cost_usd) ?? 0), 0);
  const testUnknown = tests.filter((t) => num(t.cost_usd) == null).length;
  const unknown = reviewUnknown + testUnknown;
  // Real money: the platform keys' reviews; the rest is the subscription at API prices, or the GFS credits.
  const paid = reviews.filter((r) => r.billing === 'platform key');
  const toPay = paid.reduce((s, r) => s + (num(r.cost_usd) ?? 0), 0);
  const toPayUnknown = paid.filter((r) => num(r.cost_usd) == null).length;
  const byReviewer = Object.keys(NAMES).map((k) => /** @type {[string, import('./journal.mjs').Row[]]} */ ([k, reviews.filter((r) => r.reviewer === k)])).filter(([, rs]) => rs.length);
  // A close-out review (no round) counts in the money, not in the car's findings: those are the train's.
  const own = (rs) => rs.filter((r) => !isTrainReview(r));
  const atCloseOut = [...new Set(reviews.filter(isTrainReview).map((r) => NAMES[r.reviewer] ?? r.reviewer))];
  const roundsCount = Math.max(0, ...own(reviews).map((r) => num(r.round) ?? 0));
  const issueLink = car.car_issue ? `[#${car.car_issue}](${config().repoUrl}/issues/${car.car_issue})` : 'no car issue';
  const lines = [
    SUMMARY_MARK,
    `### Car summary: ${issueLink} → [PR #${car.pr}](${config().repoUrl}/pull/${car.pr})${car.version ? ` · v${car.version}` : ''} · ${state}`,
    '',
    `_How this car went, end to end, from ${journalName()} (\`${systemPrefix()}quality/car-summary.mjs\`). Posted when production served the release; times in ${zoneName()}. Updated ${local(updated)}._`,
    '',
    `**Outcome:** ${merged ? `merged${car.merge_commit ? ` [${short(car.merge_commit)}](${config().repoUrl}/commit/${car.merge_commit})` : ''} ${local(merged)}` : 'not merged'}${live ? ` · live ${local(live).slice(11)}` : ''}${verified ? ` · verified ${local(verified).slice(11)}` : ''}${car.train_issue ? ` · train [#${car.train_issue}](${config().repoUrl}/issues/${car.train_issue})` : ''}`,
    '',
    `**Lead times:** issue → PR ${between(issueOpened, prOpened)} · PR → merged ${between(prOpened, merged)} · merged → live ${between(merged, live)} · **PR → live ${between(prOpened, live)}**`,
    '',
    `**Time spent** (spans overlap: tests and reviews run in parallel): ${[...times].map(([k, t]) => `${k} ${span(t.seconds)} in ${t.spans}`).join(' · ') || 'none recorded'}`,
    '',
    `**Reviews:** ${roundsCount} round${roundsCount === 1 ? '' : 's'} · ${byReviewer.filter(([, rs]) => own(rs).length).map(([k, rs]) => `${NAMES[k]} ${own(rs).reduce((s, r) => s + (num(r.kept) ?? 0), 0)} kept / ${own(rs).reduce((s, r) => s + (num(r.verified_real) ?? 0), 0)} real / ${own(rs).reduce((s, r) => s + (num(r.verified_false) ?? 0), 0)} false`).join(' · ') || 'none recorded'}${atCloseOut.length ? ` · plus the train close-out by ${atCloseOut.join(' and ')}` : ''}`,
    '',
    `**Tests in the cloud:** ${tests.length} run${tests.length === 1 ? '' : 's'}, ${tests.filter((t) => t.verdict === 'PASSED').length} passed`,
    '',
    `**Cost:** reviews ${money(reviewCost)} (${byReviewer.map(([k, rs]) => `${NAMES[k]} ${money(rs.reduce((s, r) => s + (num(r.cost_usd) ?? 0), 0))}, ${billsText(rs, k)}`).join('; ') || 'none'}) · tests ${money(testCost)} · **total ${money(reviewCost + testCost)}${unknown ? ` + ${unknown} unknown` : ''}** · **to pay ${money(toPay)}${toPayUnknown ? ` + ${toPayUnknown} unknown` : ''}** (real money: the platform keys, Codex on the OpenAI key and DeepSeek on its own; the rest is a subscription, Codex on a ChatGPT plan among them, or the GFS credits)`,
  ];
  if (costs && (costs.api_price_usd != null || costs.human_hours != null)) {
    lines.push('', `**For reference:** at commercial prices ${num(costs.api_unknown) ? 'unknown (a part has no price)' : money(costs.api_price_usd)}, of which the Claude session that drove the car ${num(costs.session_unknown) ? 'unknown' : money(costs.session_cost_usd)} · human equivalent ${costs.human_hours == null ? '–' : `${Number(costs.human_hours)} h`}`);
  }
  if (railgun !== undefined) lines.push('', speedLine(railgun));
  if (reviews.length) {
    lines.push('', '<details><summary>Review rounds</summary>', '', '| round | commit | reviewer | gate | kept / real / false | time | cost |', '|---|---|---|---|---|---|---|');
    // A round without a round-1-only reviewer reads as the rule, in its place, never as a gap.
    const byRule = roundsByRule(own(reviews)).map((r) => ({ ...r, byRule: true }));
    for (const r of [...reviews, ...byRule].sort((a, b) => (num(a.round) ?? 0) - (num(b.round) ?? 0) || String(a.reviewer).localeCompare(b.reviewer))) {
      if (r.byRule) {
        lines.push(`| ${r.round} | \`${short(r.head)}\` | ${NAMES[r.reviewer] ?? r.reviewer} | ${NOT_RUN_BY_RULE} | – | – | – |`);
        continue;
      }
      lines.push(`| ${isTrainReview(r) ? 'close-out' : r.round ?? '–'} | \`${short(r.head)}\` | ${NAMES[r.reviewer] ?? r.reviewer}${r.effort ? ` (${r.effort})` : ''}${r.late ? ', late' : ''} | ${code(r.gate)} | ${r.kept ?? 0} / ${r.verified_real ?? '–'} / ${r.verified_false ?? '–'} | ${span(num(r.seconds))} | ${money(r.cost_usd)} |`);
    }
    lines.push('', '</details>');
  }
  const carFindings = findings.filter((f) => !isTrainReview(f));
  if (carFindings.length) {
    lines.push('', `<details><summary>Findings (${carFindings.length}, as the car report posted them)</summary>`, '', '| round | # | reviewer | sev | finding | where | verdict |', '|---|---|---|---|---|---|---|');
    for (const f of carFindings) lines.push(`| ${f.round ?? '–'} | ${f.finding_id} | ${NAMES[f.reviewer] ?? f.reviewer ?? '–'} | ${f.severity ?? '–'} | ${code(f.title)} | ${code(f.place)} | ${cell(f.verdict)}${f.note ? `: ${cell(f.note)}` : ''} |`);
    lines.push('', '</details>');
  }
  if (tests.length) {
    lines.push('', '<details><summary>Test runs</summary>', '', '| submitted | commit | verdict | end to end | report |', '|---|---|---|---|---|');
    for (const t of tests) lines.push(`| ${t.started_at ? local(t.started_at) : '–'} | \`${short(t.commit)}\` | ${t.verdict ?? '–'} | ${span(num(t.wall_seconds ?? t.run_seconds))} | ${t.report_url ? `[report](${t.report_url})` : '–'}${t.log_url ? ` · [log](${t.log_url})` : ''} |`);
    lines.push('', '</details>');
  }
  const ride = carRide(events, { rounds });
  if (ride) lines.push('', ride);
  return lines.join('\n');
}

// A span open for more than 45 minutes most likely never wrote its end.
export function nowLine(cars, { now = new Date().toISOString(), beat = null } = {}) {
  return nowState(cars, { now, beat }).text;
}

// On a line of its own, so an older train-watch reading the Now: line alone never shows it.
const SINCE_MARK = 'now-since';
export const sinceMarker = (since) => (since ? `\n<!-- ${SINCE_MARK} ${since} -->` : '');

// The comment is read later, so a frozen "for 9 min" would lie: train-watch counts from `since` itself.
export function nowState(cars, { now = new Date().toISOString(), beat = null } = {}) {
  const { text, since } = stateOf(cars, now, beat);
  const at = since == null ? NaN : ms(since instanceof Date ? since.toISOString() : String(since));
  return { text, since: Number.isFinite(at) ? new Date(at).toISOString() : null };
}

// Until its first car report a car has nothing in BigQuery; a stale beat's age is said, never dropped (the conductor
// may be what stopped).
function beatSaid(list, cars, beat, now) {
  const held = beatCars(beat);
  // Lanes are named whenever the beat holds more than one car, not only when more than one is unrecorded.
  const lanes = held.size > 1;
  const who = list.map((c) => `car ${cars.indexOf(c) + 1}, #${c.issue}${c.pr ? `, PR #${c.pr}` : ''}${lanes && held.get(c.issue)?.lane ? ` (lane ${held.get(c.issue).lane})` : ''}`).join('; ');
  const age = beatAge(beat, new Date(now));
  const when = `the conductor's heartbeat, ${local(beat.at).slice(11, 16)}${beatFresh(beat, new Date(now)) ? '' : `, ${age} min old: not current`}`;
  const load = beatLoad(beat);
  const firsts = list.map((c) => held.get(c.issue)?.since).filter((t) => Number.isFinite(Date.parse(t ?? ''))).sort((a, b) => ms(a) - ms(b));
  return { text: `${who}: in development (${when}; no events recorded yet)${load ? ` · ${load}` : ''}.`, since: firsts[0] ?? null };
}

function stateOf(cars, now, beat = null) {
  const held = beatCars(beat);
  const heldOpen = beat?.at ? cars.filter((c) => held.has(c.issue) && c.state !== 'MERGED' && c.state !== 'CLOSED' && !c.closed) : [];
  const unrecorded = heldOpen.filter((c) => !(c.events ?? []).some((e) => e.stage !== 'issue_opened'));
  // A closed issue with no PR is a manual car, done; a manual tail is the owner's, never a next car (#1829).
  const next = cars.find((c) => !c.pr && !heldOpen.includes(c) && !c.closed && !c.tail);
  const nextSaid = next ? ` Next: car ${cars.indexOf(next) + 1}, #${next.issue}, not started.` : '';
  const said = (base) => {
    const others = unrecorded.filter((c) => !base.text.includes(`#${c.issue},`) && !base.text.includes(`#${c.issue}:`));
    if (!others.length) return base;
    return { text: `${base.text} Also ${beatSaid(others, cars, beat, now).text}`, since: base.since };
  };
  // null, never undefined, when there is no next car: a default would bring back the unfiltered one.
  const base = stateFromRows(cars, now, next ?? null);
  if (unrecorded.length && (base.between || (base.car && unrecorded.includes(base.car) && base.empty))) {
    const b = beatSaid(unrecorded, cars, beat, now);
    return { text: `**Now:** ${b.text}${nextSaid}`, since: b.since };
  }
  return said(base);
}

function tailSaid(cars) {
  const tails = cars.filter((c) => c.tail && !c.pr && !c.closed).map((c) => `#${c.issue}`);
  return tails.length ? ` Open: the manual tail ${tails.join(', ')}, the owner's steps, not a car.` : '';
}

function stateFromRows(cars, now, next) {
  // In the order their PRs opened, not the table's: a car started out of the run order is not the table's last.
  const opening = (c) => (Number.isFinite(ms(c.opened ?? '')) ? ms(c.opened) : Infinity);
  const started = cars
    .filter((c) => c.pr)
    .map((c, i) => ({ c, i }))
    .sort((a, b) => (opening(a.c) === opening(b.c) ? a.i - b.i : opening(a.c) < opening(b.c) ? -1 : 1))
    .map(({ c }) => c);
  // The latest opened open car is running: with two lanes the later one can be released while the earlier is open.
  const latest = started.at(-1);
  const isOpen = (c) => c.state !== 'MERGED' && c.state !== 'CLOSED';
  const releases = (c) => (c?.events ?? []).filter((e) => e.stage === 'production_verified' || e.stage === 'live' || e.stage === 'preview_verified').map((e) => e.ts);
  const released = (c) => releases(c).length > 0;
  const latestTs = (list) => list.filter(Boolean).sort((a, b) => ms(a) - ms(b)).at(-1) ?? null;
  const open = started.filter(isOpen).at(-1) ?? null;
  const unverified = started.filter((c) => c.state === 'MERGED' && !released(c)).at(-1) ?? null;
  const car = open ?? unverified;
  const settled = latestTs([...releases(latest), ...(latest?.events ?? []).filter((e) => e.stage === 'merged').map((e) => e.ts)]);
  if (!car) return { text: next ? `**Now:** between cars. Next: car ${cars.indexOf(next) + 1}, #${next.issue}, not started.` : `**Now:** done. All ${started.length} cars have merged.${tailSaid(cars)}`, since: settled, between: true };
  const n = cars.indexOf(car) + 1;
  const running = rideBars(car.events ?? [], { now }).filter((b) => b.tag === 'active');
  const age = (b) => (ms(now) - ms(b.start)) / 1000;
  if (running.length) {
    const what = running.filter((b) => !b.held).map((b) => (b.waiting ? `tests ${b.name}` : `${b.name.replace(/ running$/, '')} running for ${span(age(b))}${age(b) > 45 * 60 ? ' (no end recorded)' : ''}`)).join(', ');
    return { text: `**Now:** car ${n}, #${car.issue}, PR #${car.pr}: ${what}.`, since: latestTs(running.map((b) => b.start)) };
  }
  if (car === unverified) return { text: `**Now:** car ${n}, #${car.issue}, PR #${car.pr}: merged, waiting for production.`, since: latestTs((car.events ?? []).filter((e) => e.stage === 'merged').map((e) => e.ts)) };
  const last = [...(car.events ?? [])].filter((e) => e.stage !== 'issue_opened').sort((a, b) => ms(a.ts) - ms(b.ts)).at(-1);
  const what = last ? `${{ pr_opened: 'PR opened', tests_end: `tests ${last.detail ?? 'ended'}`, review_landed: `${NAMES[last.reviewer] ?? 'a'} review landed`, round_recorded: `${last.detail ?? 'round'} recorded`, fix_pushed: 'a fix pushed', tests_start: 'tests started', review_start: 'a review started', tests_resumed: 'tests resumed', tests_wait_expired: 'tests not run (waited too long)' }[last.stage] ?? last.stage} ${span((ms(now) - ms(last.ts)) / 1000)} ago` : 'nothing recorded yet';
  return { text: `**Now:** car ${n}, #${car.issue}, PR #${car.pr}: last, ${what}.`, since: last?.ts ?? null, car, empty: !last };
}

// A train released once (0.5.1 on) has no car versions: its release, then any hotfix; its cars' Dev Time summed
// (lanes overlap: more than the wall clock).
export function trainColumns(t) {
  const once = t.released_once === true || t.released_once === 'true';
  if (!once) return { once, versions: t.first_version ? `v${t.first_version}–v${t.last_version}` : '–', leadHours: num(t.lead_time_hours), leadNote: '', medianMin: num(t.median_pr_to_live_min) };
  const fixes = t.first_version ? (t.first_version === t.last_version ? `hotfix v${t.first_version}` : `hotfixes v${t.first_version}–v${t.last_version}`) : null;
  const dev = num(t.dev_time_min);
  const timed = num(t.dev_time_cars) ?? 0;
  return {
    once,
    versions: [t.release_version ? `v${t.release_version}` : null, fixes].filter(Boolean).join(', ') || '–',
    leadHours: dev == null ? null : dev / 60,
    leadNote: dev != null && timed < (num(t.cars) ?? 0) ? `, ${timed} of ${t.cars} cars` : '',
    medianMin: num(t.median_release_time_min),
  };
}

// Each argument is a view's rows as BigQuery returns them (strings).
/** `trains` or `reviewers` null: not read, its section saying why from `unread`. */
export function renderHistory({ trains = [], titles = {}, reviewers = [], testsByDay = [], coverage = [], flaky = [], slowest = [], costs = [], gemini = [], geminiSynced = true, updated = new Date().toISOString(), unread = /** @type {Record<string, string>} */ ({}) }) {
  const ordered = [...(trains ?? [])].sort((a, b) => ms(b.started_at) - ms(a.started_at)).map((t) => ({ ...t, shown: trainColumns(t) }));
  const maxLead = Math.max(0, ...ordered.map((t) => t.shown.leadHours ?? 0));
  const maxMedian = Math.max(0, ...ordered.map((t) => t.shown.medianMin ?? 0));
  const out = [
    HISTORY_MARK,
    '# Quality history',
    '',
    `_Every train side by side, and the trends, from ${journalName()} (\`${systemPrefix()}quality/history.mjs\`). Refreshed after every car goes live and at each train's close-out. Updated ${local(updated)} ${zoneName()}. A running train's live state is the status comment on its own issue; each car's own story is the car summary on its issue._`,
    '',
    '## Trains',
    '',
    "_**Lead time / Σ dev time** and **median PR → live / release time**, by the train's kind. A train of per-car releases (until 0.5.0): PR opened → its last car live, and the median of its cars' PR opened → live. A train released once (0.5.1 on): its release under versions, then any hotfix among its cars; its cars' Dev Time summed (In Progress → Ready for Deployment; with lanes the cars overlap, so the sum is more than the wall clock); and the median of their Release Time (Ready for Deployment → Done: merged into the train branch and checked on its preview). Its release PR is the train's own, not a car._",
    '',
    ...(trains == null
      ? [notShown('The trains', unread.trains)]
      : ['| train | cars | versions | lead time / Σ dev time | median PR → live / release time | rounds | tests passed | findings real / false | cost | to pay | API price | human h |', '|---|---|---|---|---|---|---|---|---|---|---|---|']),
    ...ordered.map((t) => {
      const cost = (num(t.review_cost_usd) ?? 0) + (num(t.test_cost_usd) ?? 0);
      const unknown = (num(t.review_cost_unknown) ?? 0) + (num(t.test_cost_unknown) ?? 0);
      const s = t.shown;
      return `| [#${t.train_issue}](${config().repoUrl}/issues/${t.train_issue}) ${cell(titles[t.train_issue] ?? '').slice(0, 50)} | ${t.merged}/${t.cars} | ${s.versions} | ${bar(s.leadHours, maxLead)} ${fixed(s.leadHours)} h${s.leadNote} | ${bar(s.medianMin, maxMedian)} ${fixed(s.medianMin, 0)} min | ${t.rounds ?? '–'} | ${bar(t.pass_rate, 1)} ${pct(t.pass_rate)} of ${t.test_runs ?? 0} | ${t.findings_real ?? 0} / ${t.findings_false ?? 0} | ${money(cost)}${unknown ? ` + ${unknown} unknown` : ''} | ${money(num(t.to_pay_usd) ?? 0)}${num(t.to_pay_unknown) ? ` + ${t.to_pay_unknown} unknown` : ''} | ${t.api_price_usd == null ? '–' : money(t.api_price_usd)}${num(t.api_price_unknown) ? ` + ${t.api_price_unknown} unknown` : ''} | ${t.human_hours == null ? '–' : Math.round(Number(t.human_hours))} |`;
    }),
    '',
    '## Reviewers, by train',
    '',
    // One row per reviewer AND model, the view's grain: a model changed under a name is two rows.
    `_One row per reviewer and model. **Unique** is a real finding no other reviewer brought on the same commit of the same car, at P1 (or worse) and at P2. **Cost** is the list price for every reviewer, whoever pays, so the rows compare; each **$ per** divides a reviewer's whole cost by one kind of finding, and is a dash when there is none. A **close-out** row is a review of the whole train at its close-out, recorded against the train, one review per PR it read: its unique findings are the ones no other close-out reviewer brought on the same merge commit. **Not recovered** is a close-out run from before [train-level reviews were recorded](${TRAIN_LEVEL_DOC}) whose verdicts could not be read back from its close-out issue, never a 0; beside a figure ("+ 1 review not recovered", a review being one PR the run read), the figure is the known part only. **Failed, no usage returned** is a review that failed before its model reported any usage: its cost is not known, but why is ([what each means](${metricsPage('reviewers-cost-per-real-finding-unique-findings-and-both-by-day-896')}))._`,
    '',
    ...(reviewers == null
      ? [notShown('The reviewers', unread.reviewers)]
      : ['| train | reviewer | model | cars | kept | real | false | precision | unique P1 / P2 | changed files read | minutes | cost | $ per real | $ per unique P1 | $ per unique P2 |', '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|']),
    ...[...(reviewers ?? [])]
      .sort((a, b) => (num(b.train_issue) ?? -1) - (num(a.train_issue) ?? -1) || String(a.reviewer).localeCompare(b.reviewer) || String(a.model ?? '').localeCompare(String(b.model ?? '')))
      .map((r) => {
        // A review that failed and returned no usage is not an unknown cost: its cause is known, and said.
        const reviewCost = (row) => {
          const failed = num(row.cost_failed) ?? 0;
          const unknown = Math.max((num(row.cost_unknown) ?? 0) - failed, 0);
          return `${money(row.cost_usd)}${unknown ? ` + ${unknown} unknown` : ''}${failed ? ` + ${failed} failed, no usage returned` : ''}`;
        };
        const lost = num(r.verdicts_unknown) ?? 0;
        // `lost` counts reviews (a close-out run's PRs), not findings: said so beside a count of findings.
        const recovered = (shown, value) => (!lost ? shown : value == null ? NOT_RECOVERED : `${shown} + ${lost} ${lost === 1 ? 'review' : 'reviews'} ${NOT_RECOVERED}`);
        return `| ${r.train_issue ? `#${r.train_issue}` : 'no train'} | ${NAMES[r.reviewer] ?? r.reviewer} | ${cell(r.model ?? '–')} | ${r.cars} | ${r.kept} | ${recovered(r.verified_real ?? '–', r.verified_real)} | ${recovered(r.verified_false ?? '–', r.verified_false)} | ${recovered(r.precision == null ? '–' : `${bar(r.precision, 1)} ${pct(r.precision)}`, r.precision)} | ${recovered(r.unique_real_p1 == null ? '–' : `${r.unique_real_p1} / ${r.unique_real_p2}`, r.unique_real_p1)}${num(r.unique_unknown) ? ` + ${r.unique_unknown} unknown` : ''} | ${pct(r.changed_files_read_share)} | ${fixed(r.review_minutes, 0)} | ${reviewCost(r)} | ${money(r.cost_per_real)} | ${money(r.cost_per_unique_p1)} | ${money(r.cost_per_unique_p2)} |`;
      }),
    '',
    '## Tests in the cloud, by day',
    '',
    '_Full runs only: coverage builds, affected runs and runs of uncommitted changes left out._',
    '',
    '| day | runs | passed | median Vitest | median end to end | lint warnings (max) | cost |',
    '|---|---|---|---|---|---|---|',
    ...[...testsByDay].sort((a, b) => String(b.day).localeCompare(a.day)).slice(0, 14).map((d) => `| ${d.day} | ${d.runs} | ${bar(d.pass_rate, 1)} ${pct(d.pass_rate)} | ${d.median_vitest_seconds == null ? '–' : `${d.median_vitest_seconds} s`} | ${d.median_wall_seconds == null ? '–' : `${d.median_wall_seconds} s`} | ${d.max_lint_warnings ?? '–'} | ${money(d.cost_usd)} |`),
    '',
    '## Coverage of the app (main, daily build)',
    '',
    '| day | lines | branches | functions |',
    '|---|---|---|---|',
    ...[...coverage].sort((a, b) => String(b.day).localeCompare(a.day)).slice(0, 14).map((c) => `| ${c.day} | ${bar(c.lines_pct, 100)} ${fixed(c.lines_pct, 2)}% | ${fixed(c.branches_pct, 2)}% | ${fixed(c.functions_pct, 2)}% |`),
    '',
    '## Flaky test files',
    '',
    '_A file counts once per commit on which it both failed and passed._',
    '',
    ...(flaky.length ? ['| file | flaky commits | failed / passed runs | last seen |', '|---|---|---|---|', ...flaky.map((f) => `| ${testFile(f)} | ${f.flaky_commits} | ${f.failed_runs} / ${f.passed_runs} | ${f.last_seen ? local(f.last_seen).slice(0, 10) : '–'} |`)] : ['None.']),
    '',
    '## Slowest test files (last 14 days)',
    '',
    '| file | runs | median | p90 | worst |',
    '|---|---|---|---|---|',
    ...slowest.map((f) => `| \`${cell(f.path)}\` | ${f.runs} | ${fixed(f.median_seconds)} s | ${fixed(f.p90_seconds)} s | ${fixed(f.max_seconds)} s |`),
    '',
    ...(costs == null || gemini == null ? [NO_BILL] : billSections(costs, gemini, geminiSynced)),
  ];
  return out.join('\n');
}

export const NO_BILL = "## Google Cloud's bill\n\n_The cost per day and Gemini against the bill are read from Google Cloud's billing export, and this journal has none._";

const NOT_READ = 'not read: ';

/** #1986: why v_costs read no bill, from its own row of the day; null where it read one. @param {Record<string, any>[]} costs @returns {string | null} */
export function billNotRead(costs) {
  const row = costs.find((r) => r.source === 'billing_export' && String(r.item ?? '').startsWith(NOT_READ));
  return row ? String(row.item).slice(NOT_READ.length) : null;
}

/** @param {Record<string, any>[]} costs @param {string | null} why */
const costSection = (costs, why) => {
  if (why) return [`_The bill is not read (${why}): the cost is unknown, not 0._`];
  const days = costDays(costs).slice(0, 14);
  if (!days.length) return ['_The billing export is read and holds no charge of this project in the last 14 days._'];
  return [
    '| day | Vertex AI | Cloud Build | other | paid by credits | left to pay |',
    '|---|---|---|---|---|---|',
    ...days.map((d) => `| ${d.day} | ${money(d.vertex)} | ${money(d.build)} | ${money(d.other)} | ${money(-d.credits)} | ${money(d.net)} |`),
  ];
};

const billSections = (costs, gemini, geminiSynced, why = billNotRead(costs)) => [
  '## Google Cloud cost per day (USD, from the billing export)',
  '',
  ...costSection(costs, why),
  '',
  '## Gemini: our estimate against the bill (USD)',
  '',
  "_Our estimate is every cloud review that day at Vertex's list prices; the bill is every Gemini line Google charged, before credits. The bill arrives hours to a day late and is revised for a couple of days, so a day younger than two days is **not final**: its bill is partial. Gemini CLI runs on a laptop are on the bill and not in our runs._",
  '',
  ...(geminiSynced ? [] : ['**The runs could not be synced from Cloud Logging at this refresh:** the last days\' estimates may be short.', '']),
  '| day | cloud runs | our estimate | billed | difference |',
  '|---|---|---|---|---|',
  ...geminiDays(gemini).map((d) => geminiRow(d, why)),
];

/** How a day's estimate compares with its bill. @param {ReturnType<typeof geminiDays>[number]} d */
const difference = (d) => {
  if (!d.final) return 'not final';
  if (d.unknown) return 'incomplete';
  return d.difference == null ? '–' : `${d.difference > 0 ? '+' : ''}${d.difference}%`;
};

/** One day's row; a bill not read is said, never a 0. @param {ReturnType<typeof geminiDays>[number]} d @param {string | null} why */
const geminiRow = (d, why) => {
  const unread = Boolean(why || d.notRead);
  const estimate = `${d.estimate == null ? '–' : money(d.estimate)}${d.unknown ? ` + ${d.unknown} unknown` : ''}`;
  const billed = d.billed == null ? '–' : money(d.billed);
  return `| ${d.day} | ${d.runs} | ${estimate} | ${unread ? 'not read' : billed} | ${unread ? 'not read' : difference(d)} |`;
};

export function geminiDays(rows) {
  return [...rows]
    .map((r) => {
      const estimate = num(r.estimate_usd);
      const billed = num(r.billed_usd);
      const final = r.final === true || r.final === 'true';
      const unknown = num(r.unknown_runs) ?? 0;
      // A sum with an unknown part is no verdict on the estimate.
      const notRead = r.bill_not_read == null ? null : String(r.bill_not_read);
      return { day: String(r.day), runs: num(r.runs) ?? 0, estimate, billed, unknown, final, notRead, difference: final && !unknown && !notRead && estimate != null && billed ? Math.round(((estimate - billed) / billed) * 100) : null };
    })
    .sort((a, b) => b.day.localeCompare(a.day))
    .slice(0, 14);
}

export function costDays(rows) {
  const days = new Map();
  for (const r of rows.filter((x) => x.source === 'billing_export' && !String(x.item ?? '').startsWith(NOT_READ))) {
    const d = days.get(r.day) ?? { day: r.day, vertex: 0, build: 0, other: 0, credits: 0, net: 0 };
    const c = num(r.cost_usd) ?? 0;
    if (r.item === 'Vertex AI') d.vertex += c;
    else if (r.item === 'Cloud Build') d.build += c;
    else d.other += c;
    d.credits += num(r.credits_usd) ?? 0;
    d.net += num(r.net_usd) ?? 0;
    days.set(r.day, d);
  }
  return [...days.values()].sort((a, b) => String(b.day).localeCompare(a.day));
}

