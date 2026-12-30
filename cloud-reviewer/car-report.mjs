#!/usr/bin/env node
//   node rational-trains/cloud-reviewer/car-report.mjs --pr 473 [--verdict C1=real:fixed in abc1234 ...] [--at-head <sha>] [--post]
//   node rational-trains/cloud-reviewer/car-report.mjs --train --prs 470,471,472 [--issue <train issue>]
//   node rational-trains/cloud-reviewer/car-report.mjs --import-rounds | --activate-rounds | --machine-rounds
// One comment per PR: the cloud tests and the reviewers side by side, with hidden JSON that --train adds up.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { inlineCode } from './lib/comment.mjs';
import { scrubPosted } from './codex-train.mjs';
import { ghText } from '../quality/gh.mjs';
import { byProducer, record, recordEach } from '../quality/record.mjs';
import { eventRow, findingRows, reviewRunRows, versionOf } from '../quality/reviews.mjs';
import { display } from '../train/versions.mjs';
import { carSizeOf, lastRoundOf } from '../train/settings.mjs';
import { lockedReport } from '../train/locked-reports.mjs';
import { syncPr } from '../quality/sync.mjs';
import { carIssueOf, issueOfBranch, issueOfTitle } from '../lib/car-issue.mjs';
import { carRide, local } from '../quality/ride.mjs';
import { carRideEvents, updateTrainStatus } from '../quality/train-status.mjs';
import { countsOnLadder, failureOf, ladderStep, leftOut, MAX_ROUNDS, NOT_RUN_BY_RULE, NOT_STARTED, reviewHappened, reviewsLetMerge, round4Refusal, LAST_ROUND_NOTE, roundLabel, ruledOut, STARTED_NO_RESULT } from './lib/ladder.mjs';
import { moveStatus } from '../quality/statuses.mjs';
import { writeStore } from '../quality/journal.mjs';
import { readTrainReviews, trainSection } from '../quality/train-reviews.mjs';
import { readRailgun, trainReportSection } from '../quality/railgun-report.mjs';
import { testTimeOf, testTimeSection } from '../quality/suite-time.mjs';
import { recordNotRead } from '../quality/read-refusals.mjs';
import { checkJournal, journalSection } from '../quality/journal-check.mjs';
import { readSleeps, sleepsDuring, sleptText } from '../train/host-clock.mjs';
import { isMain } from '../lib/main.mjs';
import { commentsLine, estimateData, postSizeStatus, readPrSize, sizeLine } from '../quality/pr-size.mjs';
import { minSec } from '../lib/time.mjs';
import { zoneName } from '../lib/config.mjs';
import { sourceSetting } from '../ci/car-evidence.mjs';
import { BILLING, billingNote, byBilling, DUE_IN_ROUND_ONE, GATING, NAMES, NEVER_AGAIN, NON_GATING, REVIEWER_KEYS, reviewsDir, ROUND_ONE_RULES } from '../lib/reviewers.mjs';
import { carList, DEPLOYMENT_LIST, requestOf, requestedBy, roundOneLine, withRequested } from './lib/report-reviewers.mjs';
import { cacheDir, readJson } from '../lib/files.mjs';
import { applyVerdicts, authorOverwrite, byFinding, byFindingLines, fileOf, findingsOf, keyOf, knownOf, lineOf, modelStats, parseVerdict, placed, REVIEWERS, totalsOf, unposted, WINDOW, withContext } from './lib/report-findings.mjs';
import { earlierHeads, fillRounds, fixedText, focusOfModel, inCommitOrder, judgedAs, keepAuthors, keepLate, pendingEarlier, placesOf, recountRound, refreshRounds, refuseForeignPost, relinkRound, roundPlaces, roundsBesideHead, sameText, savedFinding, savedItem, headRefusal, storeOfRounds, takeFixes, verdictText, verifierOf, kindOf, verifiersLine, withAbsent, withFocus } from './lib/report-rounds.mjs';
import { authorsOf, executionOf } from '../lib/execution-identity.mjs';
import { importCommand, recordRounds, roundsInJournal, roundsWritten } from './lib/rounds-import.mjs';
import { identityLine, keyRounds, notLink, ofModel, recordStatus, writersOf } from './lib/finding-key.mjs';
import { activateCommand, cachedRounds, roundsFile, roundsOrRefuse, saveCache } from './lib/round-loader.mjs';
import { machineRoundsCommand } from './lib/rounds-machine.mjs';
import { applyE2eVerdicts, e2eLines, ofHead } from './lib/report-e2e.mjs';
import { carEvidence, withEvidence } from './lib/report-evidence.mjs';
import { decide, decideSaved, readGate, readShare, thinLines, thinText } from './lib/read-gate.mjs';
import { money, staticNotMeasured, testsLine } from './lib/report-tests.mjs';
export { staticTimes } from './lib/report-tests.mjs';
import { freshThroughMerges } from './lib/fresh-merges.mjs';
export { freshThroughMerges };
export { applyVerdicts, authorOverwrite, changedReadOf, findingsOf, knownOf, modelStats, paidOf, parseVerdict, REVIEWERS, totalsOf } from './lib/report-findings.mjs';
export { earlierHeads, fillRounds, inCommitOrder, pendingEarlier, refreshRounds, relinkRound, roundPlaces } from './lib/report-rounds.mjs';

const MARK = '<!-- car-report -->';
const DATA_OPEN = '<!-- car-report-data {';
// The data comment is always the last: read from the last opener, so a model's line quoting one cannot stand in for it.
const lastData = (body) => {
  const s = String(body ?? '');
  const at = s.lastIndexOf(DATA_OPEN);
  return at < 0 ? null : (s.slice(at).match(/^<!-- car-report-data (\{[\s\S]*?\}) -->/)?.[1] ?? null);
};

export const minutes = minSec;
export const reviewTime = (s) => `${minutes(s?.seconds)}${s?.hostSleptSeconds > 0 ? ` (the host slept ${sleptText(s.hostSleptSeconds * 1000)} of it)` : ''}`;
// Shown as paid, the list price beside it; the data and the journal keep the list price, what makes reviewers compare.
const paid = (s) => s?.costEffectiveUsd ?? s?.costUsd ?? null;
const atList = (s) => (s?.costUsd != null && paid(s) != null && paid(s).toFixed(2) !== s.costUsd.toFixed(2) ? `; ${money(s.costUsd)} at list` : '');
// `|` escaped: GFM splits a cell at a bare one, even inside a code span.
export const cellCode = (text) => inlineCode(text).replace(/\|/g, '\\|');
const cellText = (text) => String(text ?? '').replace(/[\r\n]+/g, ' ').replace(/\|/g, '\\|');
export const lateFor = (place, head) => (place == null ? `for \`${String(head).slice(0, 7)}\`, a commit that took no round (no gating review happened on it)` : `for round ${roundLabel(place)} at \`${String(head).slice(0, 7)}\``);
// deploy.sh's --task-timeout. A start marker older than this and five minutes is no review still out: a cancelled
// execution never gets its `ended`.
const GEMINI_JOB_SECONDS = 1800;
// A late review is shown for triage as R<n>G… and never completes or rebuilds a saved round.
export const LATE_KEYS = NON_GATING;
export { NEVER_AGAIN };
export { DUE_IN_ROUND_ONE };
const modelOfKey = (key) => NAMES[key];
/** @param {{ key: string }[]} shown */
const shellNote = (shown) => (shown.some((r) => r.key === 'gemini') ? 'Sonnet and Gemini have no shell, and their prompts say so' : 'Sonnet has no shell, and its prompt says so');
/** @param {{ key: string }[]} shown */
const codexNote = (shown) => (shown.some((r) => r.key === 'codex') ? " Codex reads with a shell, read-only, on the ChatGPT plan alone (never the Platform key), in round 1 only; a run that failed or did not start holds nothing, and its verified findings count as Sonnet's (#1567)." : '');
export { roundOneLine };

export function headingOf(r, efforts = []) {
  const known = [...new Set(efforts.filter((e) => /^[a-z]{1,20}$/.test(String(e ?? ''))))];
  return r.withEffort && known.length ? `${r.label} (${known.join(', ')})` : r.label;
}

export const countsAsRound = countsOnLadder;

export function ladderNumbers(rounds) {
  let n = 0;
  return rounds.map((round) => (countsAsRound(round) ? ++n : null));
}
const ladderCell = (n, last) => (n == null ? '– (no review)' : roundLabel(n, last));

// Sonnet too unless a gating reviewer is already asked again: a gating review gives the round its place. A reviewer
// the ladder leaves out of the round, or one whose plan or login ruled the run out (#1567), is never named.
export function noReviewNote(round, place) {
  const did = (key) => round?.[key]?.ran && reviewHappened(round[key].gate, round[key]);
  const thin = GATING.find((key) => did(key) && round[key].thinRead);
  if (thin) return thinText(modelOfKey(thin), round[thin].thinRead);
  const again = REVIEWERS.filter(({ key }) => round?.[key]?.ran && !did(key) && !leftOut(key, place) && !NEVER_AGAIN.includes(key) && !ruledOut(round[key].gate)).map((r) => r.model);
  if (!GATING.some((key) => again.includes(modelOfKey(key)))) again.unshift('Sonnet');
  const reviewed = REVIEWERS.filter(({ key }) => did(key)).map((r) => r.model);
  return `${reviewed.length ? `no gating review happened on this commit (only ${reviewed.join(' and ')} reviewed it)` : 'no review happened on this commit'}: run ${again.join(' and ')} again, once (the same round)`;
}

/** @param {{ rounds?: any[], testsPassed?: boolean, head?: string, lastRound?: number }} o @returns {boolean} */
export const readyToDeploy = ({ rounds = [], testsPassed = false, head, lastRound = MAX_ROUNDS }) => Boolean(testsPassed) && reviewsLetMerge({ rounds, head, lastRound });

export function backstopStart(view, now = new Date()) {
  const times = (view?.commits ?? []).map((c) => Date.parse(c?.authoredDate ?? c?.committedDate ?? '')).filter((t) => Number.isFinite(t) && t <= now.getTime());
  return times.length ? new Date(Math.min(...times)) : now;
}

export function staleness(source, head) {
  if (!source) return null;
  if (source.kind === 'tests') {
    const commit = String(source.commit ?? '');
    if (commit.endsWith('-dirty') || /-dirty_/.test(String(source.run ?? ''))) return 'run on uncommitted changes';
    const short = commit.split('-')[0];
    return short && head.startsWith(short) ? null : `run on ${short || 'an unknown commit'}`;
  }
  const reviewed = source.head ?? source.merge ?? '';
  return reviewed === head ? null : `reviewed ${String(reviewed).slice(0, 7) || 'an unknown commit'}`;
}

// Within its own timeout and five minutes more, so a killed run's marker never reads "running" for ever.
export function isRunning(marker, head, result, now = Date.now()) {
  if (!marker || marker.head !== head || marker.ended) return false;
  if (result && staleness(result, head) === null) return false;
  const started = Date.parse(marker.startedAt ?? '');
  const budget = (Number(marker.timeoutSeconds) || 1500) + 300;
  return Number.isFinite(started) && now - started >= 0 && now - started < budget * 1000;
}

const findingData = ({ id, model, kind, severity, verdict, by, also }) => ({ id, model, focus: focusOfModel(model), kind, severity, verdict, ...(by ? { by: by.id } : {}), also });

export function renderCar({ pr, head, tests, sonnet = null, codex = null, gemini = null, gemini_toolless = null, deepseek = null, deepseek_agentic = null, kimi_agentic = null, rows, known = [], version, earlier = [], geminiRunning = false, codexRunning, toollessRunning = false, deepseekRunning = false, agenticRunning = false, kimiRunning = false, started = null, due = [], dueFrom = null, late = [], size = undefined, estimate = undefined, last = MAX_ROUNDS, e2e = [], testSource, gate, authors, locked = null }) {
  const results = { sonnet, codex, gemini, gemini_toolless, deepseek, deepseek_agentic, kimi_agentic };
  const testsStale = staleness(tests && { ...tests, kind: 'tests' }, head);
  const stale = Object.fromEntries(REVIEWERS.map((r) => [r.key, staleness(results[r.key], head)]));
  // A stale review's findings belong to another commit: not shown, not counted, no overlap.
  const live = rows.filter((r) => !stale[keyOf(r.model)]).map((r) => ({ ...r }));
  for (const r of live) r.also = r.also.filter((id) => live.some((x) => x.id === id));
  const liveKnown = known.filter((r) => !stale[keyOf(r.model)]);
  const here = Object.fromEntries(REVIEWERS.map((r) => [r.key, withFocus(decide(modelStats(results[r.key], live, r.model, stale[r.key]), r.key, gate, results[r.key]), results[r.key], r.key)]));
  const g = here.gemini;
  const t = tests && !testsStale ? testsData(tests) : null;
  const prior = earlier.filter((r) => r.head !== head);
  const reviewedNow = REVIEWERS.some((r) => here[r.key].ran) || geminiRunning;
  // #1719 (R1C1), #1828: the head's reviewers whose results are on another host are shown and counted from their saved round; the data stays this host's.
  const saved = earlier.find((r) => r.head === head);
  const stats = { ...here, ...Object.fromEntries(REVIEWERS.filter((r) => saved?.[r.key]?.ran && !here[r.key].ran).map((r) => [r.key, saved[r.key]])) };
  const round = { head, ...stats };
  const totals = totalsOf(reviewedNow ? [...prior, round] : prior);
  const places = ladderNumbers(prior);
  // R<n> is the place in the saved rounds, as buildCar and known-issue.mjs address it, never among the others.
  const slotOf = (p) => earlier.indexOf(p) + 1;
  const roundNow = places.filter((n) => n != null).length + 1;
  const countsNow = geminiRunning || countsAsRound(round);
  // A reviewer `due` has its round-1 column whether or not anybody started it: a missing one read as "found nothing".
  const had = (key) => Boolean(results[key]) || stats[key].ran || prior.some((p) => p[key]?.ran) || late.some((l) => (l.key ?? 'gemini') === key);
  const stillOut = { codex: codexRunning, gemini: geminiRunning, gemini_toolless: toollessRunning, deepseek: deepseekRunning, deepseek_agentic: agenticRunning, kimi_agentic: kimiRunning };
  const dueNow = (key) => due.includes(key) && !leftOut(key, roundNow);
  const shown = REVIEWERS.filter((r) => r.key === 'sonnet' || dueNow(r.key) || had(r.key) || stillOut[r.key]);
  /** @type {Record<string, unknown>} */
  const data = { pr, head, version, tests: t, ...Object.fromEntries(Object.entries(here).map(([key, s]) => [key, unposted(s)])), reviewers: shown.map((r) => r.key), ...requestOf(dueFrom), notStarted: [], rounds: prior.length + (reviewedNow ? 1 : 0), totals, findings: live.map(findingData), known: liveKnown.map(({ id, model, verdict }) => ({ id, model, verdict })) };
  const testLine = testsLine({ tests, stale: testsStale, head, source: testSource });
  // "did not run" reads as a run that failed: said only where the start markers were not read.
  const absentText = (key) => (!LATE_KEYS.includes(key) || !started ? 'did not run' : started[key] ? STARTED_NO_RESULT : NOT_STARTED);
  const cell = (s, f, running = false, byRule = false, key = null) => (s.ran ? f(s) : running ? 'running (not blocking)' : byRule ? NOT_RUN_BY_RULE : s.stale ? `stale: ${s.stale}` : absentText(key));
  const costCell = (s, unit) => (s.costUsd != null ? `${money(paid(s))} (${unit}${atList(s)})` : s.tokens ? `${(s.tokens.input ?? 0).toLocaleString('en')} in / ${(s.tokens.output ?? 0).toLocaleString('en')} out tokens` : '–');
  const running = (r) => Boolean(stillOut[r.key]);
  const byRule = (r) => leftOut(r.key, roundNow);
  // Its counts are dashes: a 0 would read as a review that found nothing.
  const off = (r) => byRule(r) && !stats[r.key].ran && !running(r);
  const offNow = shown.filter(off).map((r) => r.key);
  const absent = (r) => Boolean(started) && LATE_KEYS.includes(r.key) && !stats[r.key].ran && !running(r) && !byRule(r);
  const notStarted = shown.filter((r) => absent(r) && !stats[r.key].stale && !started[r.key]).map((r) => r.key);
  data.notStarted = notStarted;
  if (size !== undefined) data.size = size && estimate !== undefined ? { ...size, ...estimateData(size, estimate) } : size;
  const sizeText = size === undefined ? null : sizeLine(size, shown.filter((r) => stats[r.key].ran).map((r) => ({ name: r.model, read: stats[r.key].changedRead, of: stats[r.key].changedFiles })), estimate);
  const offBy = ROUND_ONE_RULES.filter(([key]) => offNow.includes(key));
  const offNames = offBy.map(([, name]) => name);
  const ruleNote = !offBy.length
    ? null
    : `_${offNames.length > 1 ? `${offNames.slice(0, -1).join(', ')} and ${offNames.at(-1)} review` : `${offNames[0]} reviews`} round 1 only (${offBy.map(([, , issue]) => issue).join(', ')}): rounds 2 and 3 are Sonnet's alone, so nothing is missing here._`;
  // A failed run's counts are dashes, never a review that found nothing; its time and cost are its own (#736).
  const line = (name, f, own = false) => `| ${name} | ${shown.map((r) => (!own && (off(r) || absent(r) || stats[r.key].failed) ? '–' : f(stats[r.key], r))).join(' | ')} |`;
  const paidLine = (name, f) => `| ${name} | ${shown.map((r) => (off(r) || absent(r) ? '–' : f(stats[r.key], r))).join(' | ')} |`;
  const table = [
    `| | ${shown.map((r) => headingOf(r, [...prior.map((p) => p[r.key]?.effort), stats[r.key].effort])).join(' | ')} |`,
    `|---|${shown.map(() => '---').join('|')}|`,
    line('gate', (s, r) => cell(s, (x) => `${x.failed ? `✗ ${x.failed}: ` : ''}${cellCode(scrubPosted(x.gate))}`, running(r), byRule(r), r.key), true),
    line('model', (s) => (s.ran && s.model ? `${cellCode(scrubPosted(String(s.model)))}${s.alias ? ` (sent as ${cellCode(scrubPosted(String(s.alias)))})` : ''}` : '–')),
    line('focus', (s) => (s.focus ? cellCode(s.focus) : '–')),
    line('findings kept', (s) => s.kept),
    line('verified real', (s) => `**${s.real}**`),
    line('real P0/P1', (s) => s.realCritical),
    line('false', (s) => s.false),
    line('design or a test to add', (s) => s.design),
    line('critical claims the gate could not check', (s) => s.uncheckable),
    line('not verified yet', (s) => s.pending),
    line('found the same place as another', (s) => s.both),
    line('dropped by the quote gate', (s) => s.dropped),
    line('changed files read', (s, r) => cell(s, (x) => `${x.changedRead ?? '?'}/${x.changedFiles ?? '?'}${readShare(x)}`, running(r), byRule(r), r.key), true),
    paidLine('time', (s) => reviewTime(s)),
    paidLine('cost', (s, r) => costCell(s, s.billing ?? r.billing)),
    ...(g.refusedTools.length ? [line('refused tool attempts (nothing ran)', (s, r) => (r.key === 'gemini' ? s.refusedTools.map((x) => cellCode(x)).join(', ') : '–'))] : []),
  ];
  const label = (r) => (r.kind === 'dropped' ? ` (the gate could not check it: ${cellCode(scrubPosted(r.reason ?? ''))})` : r.kind === 'stray' ? ' (a critical tag outside a finding)' : '');
  const list = live.length
    ? ['| # | model | sev | finding | where | verdict |', '|---|---|---|---|---|---|', ...live.map((r) => `| ${r.id}${r.also.length ? ` = ${r.also.join(', ')}` : ''} | ${r.model} | ${r.severity} | ${cellCode(scrubPosted(r.title))}${label(r)}${locked?.mark(fileOf(r.where ?? ''), keyOf(r.model)) ?? ''} | ${cellCode(scrubPosted(r.where))} | ${verdictText(r)}${r.note ? `: ${cellText(scrubPosted(r.note))}` : ''} |`)]
    : ['No findings kept by either model.'];
  const names = shown.map((r) => r.model).join(' / ');
  // A round's stats name their failure; the totals only where no round of it happened.
  const failedAs = (s) => (typeof s?.failed === 'string' ? s.failed : !s?.ran && s?.failed ? s.why : null);
  const krf = (s, bold = false) => (failedAs(s) ? `✗ ${failedAs(s)}` : s?.ran ? `${s.kept} / ${bold ? `**${s.real}**` : s.real} / ${s.false}` : '–');
  const krfIn = (p, place, r) => (!p[r.key]?.ran && leftOut(r.key, place) ? NOT_RUN_BY_RULE : krf(p[r.key]));
  const knownRows = [...prior.flatMap((p, i) => (p.known ?? []).map((k) => ({ ...k, id: `R${slotOf(p)}${k.id}`, round: places[i] }))), ...(reviewedNow ? liveKnown.map((k) => ({ ...k, round: countsNow ? roundNow : null })) : [])];
  const knownTable = knownRows.length
    ? [
        '',
        '**Known issues the reviewers listed** (below P2: never fixed in this car; each is verified against the code before `known-issue.mjs` files it, and a false one is named here and not filed):',
        '',
        '| # | round | model | line | where | verdict |',
        '|---|---|---|---|---|---|',
        ...knownRows.map((k) => `| ${k.id} | ${ladderCell(k.round, last)} | ${k.model} | ${cellCode(scrubPosted(k.title))} | ${cellCode(scrubPosted(k.where))} | ${k.verdict}${k.note ? `: ${cellText(scrubPosted(k.note))}` : ''} |`),
      ]
    : [];
  // A finding fixed in the next round is reported after its head moved on: judged here by its R<n> id.
  const earlierRows = prior.flatMap((p, i) => (p.findings ?? []).map((f) => ({ ...f, id: `R${slotOf(p)}${f.id}`, round: places[i] })));
  const earlierTable = earlierRows.length
    ? [
        '',
        `**Earlier rounds' findings** (judged by their R<n> id, \`--verdict R1S1=real:...\`: a verdict given after the fix moved the head counts in its own round; ${earlierRows.filter((f) => (f.verdict ?? 'pending') === 'pending').length} not verified yet):`,
        '',
        '| # | round | model | sev | finding | where | verdict |',
        '|---|---|---|---|---|---|---|',
        ...earlierRows.map((f) => `| ${f.id} | ${ladderCell(f.round, last)} | ${f.model} | ${f.severity} | ${cellCode(scrubPosted(f.title))}${f.kind === 'dropped' ? ' (the gate could not check it)' : f.kind === 'stray' ? ' (a critical tag outside a finding)' : ''}${locked?.mark(fileOf(f.where ?? ''), keyOf(f.model)) ?? ''} | ${cellCode(scrubPosted(f.where))} | ${verdictText(f)}${f.note ? `: ${cellText(scrubPosted(f.note))}` : ''}${fixedText(f)} |`),
      ]
    : [];
  const history = prior.length
    ? [
        '',
        reviewedNow ? `**Earlier rounds** (their real findings were fixed; the totals count every round):` : `**Review rounds** (this commit carries the last round's fixes; the totals count every round):`,
        '',
        `| round | ${shown.map((r) => `${r.model} kept / real / false`).join(' | ')} | time (${names}) | cost (${names}) |`,
        `|---|${shown.map(() => '---').join('|')}|---|---|`,
        ...prior.map((p, i) => `| ${ladderCell(places[i], last)} at \`${p.head.slice(0, 7)}\` | ${shown.map((r) => krfIn(p, places[i], r)).join(' | ')} | ${shown.map((r) => reviewTime(p[r.key])).join(' / ')} | ${shown.map((r) => money(p[r.key] ? paid(p[r.key]) : null)).join(' / ')} |`),
        `| **all ${prior.length + (reviewedNow ? 1 : 0)} round${prior.length + (reviewedNow ? 1 : 0) === 1 ? '' : 's'}** | ${shown.map((r) => krf(totals[r.key], true)).join(' | ')} | ${shown.map((r) => reviewTime(totals[r.key])).join(' / ')} | ${shown.map((r) => money(paid(totals[r.key]))).join(' / ')} |`,
      ]
    : [];
  return [
    MARK,
    `### Car report: PR #${pr}${version ? ` · v${version}` : ''}${reviewedNow && countsNow ? ` · round ${roundLabel(roundNow, last)}` : ''} · \`${head.slice(0, 7)}\``,
    '',
    ...(reviewedNow && countsNow && roundNow === Math.min(last, MAX_ROUNDS) ? [`**Round ${roundLabel(roundNow, last)}**, ${LAST_ROUND_NOTE}.`, ''] : []),
    testLine,
    '',
    ...(e2e.length ? [...e2e, ''] : []),
    ...(sizeText ? [sizeText, ''] : []),
    ...(size?.added ? [commentsLine(size.added), ''] : []),
    ...(locked ? [locked.line, ''] : []),
    ...(dueFrom && (dueFrom.error || [...due, ...(dueFrom.off ?? [])].some((key) => !leftOut(key, roundNow))) ? [roundOneLine(dueFrom), ''] : []),
    ...(reviewedNow || !prior.length
      ? [
          `**Reviews**: the same PR, the same review task and quote gate. ${shellNote(shown)}.${codexNote(shown)}${shown.some((r) => r.key === 'deepseek') ? ` DeepSeek${shown.some((r) => r.key === 'deepseek_agentic') ? ', toolless,' : ''} has no tools at all: it is handed the changed files whole, tracked files only and scrubbed, and never blocks the merge (on trial, #847).` : ''}${shown.some((r) => r.key === 'deepseek_agentic') ? " DeepSeek agentic is the same model with Sonnet's harness, Read, Grep and Glob and no shell, through DeepSeek's Anthropic-format endpoint, and never blocks the merge either (on trial, #1020)." : ''}${shown.some((r) => r.key === 'gemini_toolless') ? " Gemini toolless is the same model in ONE Vertex request, with no tools and no CLI, handed the changed files whole as DeepSeek is; it runs in the CLI review's shadow and never blocks the merge (on trial, #1023)." : ''}${shown.some((r) => r.key === 'kimi_agentic') ? " Kimi has Sonnet's harness too, through Moonshot's Anthropic-format endpoint, in Gemini's shadow, and never blocks the merge (on trial, #1707)." : ''} Every kept finding is verified against the code before it counts as real.`,
          '',
          ...table,
          ...(ruleNote ? ['', ruleNote] : []),
          '',
          ...list,
          ...[verifiersLine([...live, ...earlierRows, ...late.flatMap((l) => l.rows)], authors)].filter(Boolean).flatMap((v) => ['', v]),
        ]
      : [`**Reviews:** none of this commit itself; it carries the fixes from the last round (at \`${prior.at(-1).head.slice(0, 7)}\`).`]),
    ...thinLines([...prior, round], modelOfKey),
    ...late.flatMap((l) => {
      const judged = [...l.rows, ...(l.known ?? [])];
      return [
        '',
        `**${modelOfKey(l.key ?? 'gemini')}, landed late, ${lateFor(ladderNumbers(earlier)[l.index], l.round.head)}:** ${inlineCode(scrubPosted((l.result ?? l.gemini)?.gate ?? ''))} · ${judged.length} to judge`,
        ...(judged.length ? ['', '| # | sev | finding | where | verdict |', '|---|---|---|---|---|', ...judged.map((r) => `| ${r.id} | ${r.severity} | ${cellCode(scrubPosted(r.title))}${r.kind === 'known' ? ' (a "Known issues" line)' : label(r)} | ${cellCode(scrubPosted(r.where))} | ${verdictText(r)}${r.note ? `: ${cellText(scrubPosted(r.note))}` : ''} |`)] : []),
      ];
    }),
    ...earlierTable,
    ...knownTable,
    ...history,
    '',
    `<!-- car-report-data ${JSON.stringify(data)} -->`,
  ].join('\n');
}

// A run whose summary never uploaded still has its exit code: the train must not count it as failed.
function testsData(t) {
  return { verdict: t.verdict ?? (t.exit === 0 ? 'PASSED' : t.exit != null ? 'FAILED' : null), passed: t.tests?.passed ?? null, total: t.tests?.total ?? null, seconds: t.seconds ?? null, wallSeconds: t.wallSeconds ?? null, costUsd: t.costUsd ?? null, report: t.report ?? null, ...(staticNotMeasured(t) ? { staticNotMeasured: staticNotMeasured(t) } : {}) };
}

function sumKnown(values) {
  const known = values.filter((v) => v != null);
  return { total: known.reduce((s, v) => s + v, 0), unknown: values.length - known.length };
}
const moneySum = ({ total, unknown }) => (unknown ? `${money(total)} + ${unknown} unknown` : money(total));

export function renderTrain(cars, onMachine = false) {
  const sum = (f) => cars.reduce((s, c) => s + (f(c) ?? 0), 0);
  const tot = (c, m) => c.totals?.[m] ?? c[m];
  // A report posted before #736 counted a failed run as a round: its one round is read from its head's gate.
  const whyOf = (c, m) => {
    const t = tot(c, m);
    if (t?.failed !== undefined) return t.ran ? null : t.why ?? null;
    return t?.ran && Number(t.rounds ?? 1) <= 1 ? failureOf(c[m]?.gate, c[m]) : null;
  };
  const per = (m) => {
    const failed = cars.filter((c) => whyOf(c, m));
    const ran = cars.filter((c) => tot(c, m)?.ran && !whyOf(c, m));
    const paidFor = [...ran, ...failed];
    return {
      ran: ran.length,
      failed: failed.length,
      why: [...new Set(failed.map((c) => whyOf(c, m)))],
      kept: sum((c) => tot(c, m)?.kept),
      real: sum((c) => tot(c, m)?.real),
      realCritical: sum((c) => tot(c, m)?.realCritical),
      false: sum((c) => tot(c, m)?.false),
      design: sum((c) => tot(c, m)?.design),
      pending: sum((c) => tot(c, m)?.pending),
      both: sum((c) => tot(c, m)?.both),
      seconds: sum((c) => tot(c, m)?.seconds),
      hostSleptSeconds: sum((c) => tot(c, m)?.hostSleptSeconds),
      cost: sumKnown(paidFor.map((c) => paid(tot(c, m)))),
      listCost: sumKnown(paidFor.map((c) => tot(c, m)?.costUsd ?? null)),
      bills: byBilling(paidFor.flatMap((c) => tot(c, m)?.bills ?? [{ billing: BILLING[m], usd: paid(tot(c, m)) }])),
      // Cars nobody started it on: no sample, never a 0.
      notStarted: cars.filter((c) => !tot(c, m)?.ran && (c.notStarted ?? []).includes(m) && requestedBy(c).includes(m)).length,
    };
  };
  const stats = Object.fromEntries(REVIEWERS.map((r) => [r.key, per(r.key)]));
  const ran = REVIEWERS.filter((r) => stats[r.key].ran || stats[r.key].notStarted || stats[r.key].failed);
  const shown = ran.length ? ran : REVIEWERS.filter((r) => cars.some((c) => requestedBy(c).includes(r.key)));
  const line = (name, f, own = false) => `| ${name} | ${shown.map((r) => (own || stats[r.key].ran ? f(stats[r.key], r) : '–')).join(' | ')} |`;
  const precision = (s) => (s.real + s.false ? `${Math.round((100 * s.real) / (s.real + s.false))}%` : '–');
  const tests = cars.map((car) => car.tests).filter(Boolean);
  const unmeasured = cars.filter((car) => car.tests?.staticNotMeasured);
  const none = shown.filter((r) => !stats[r.key].ran && stats[r.key].failed).map((r) => `${r.model}: ✗ ${stats[r.key].why.join(', ')} on ${stats[r.key].failed} of ${cars.length} cars`);
  return [
    `### Train report: ${cars.length} cars (${cars.map((car) => `#${car.pr}`).join(', ')})`,
    '',
    `${onMachine ? '**Tests on this machine:**' : '**Tests in the cloud:**'} ${tests.filter((t) => t.verdict === 'PASSED').length} of ${cars.length} cars' last runs passed${tests.length < cars.length ? ` (${cars.length - tests.length} with no current run)` : ''}${unmeasured.length ? ` · static analysis not measured on ${unmeasured.length} (${unmeasured.map((car) => `#${car.pr}`).join(', ')})` : ''} · ${minutes(sum((car) => car.tests?.seconds))} of tests in all · ${moneySum(sumKnown(tests.map((t) => t.costUsd ?? null)))}`,
    '',
    ...(none.length ? [`**Reviewed no car:** ${none.join(' · ')}. A failed run is no round: its counts are dashes, its cost is in the cost line.`, ''] : []),
    `| | ${shown.map((r) => headingOf(r, cars.map((c) => c[r.key]?.effort))).join(' | ')} |`,
    `|---|${shown.map(() => '---').join('|')}|`,
    line('cars reviewed', (s) => `${s.ran}${s.failed ? ` (✗ ${s.why.join(', ')} on ${s.failed})` : ''}${s.notStarted ? ` (${NOT_STARTED} on ${s.notStarted})` : ''}`, true),
    line('findings kept', (s) => s.kept),
    line('verified real', (s) => `**${s.real}**`),
    line('real P0/P1', (s) => s.realCritical),
    line('false', (s) => s.false),
    line('precision (real ÷ real + false)', (s) => precision(s)),
    line('design or a test to add', (s) => s.design),
    line('never verified', (s) => s.pending),
    line('findings at a place another also found', (s) => s.both),
    line('review time, summed', (s) => reviewTime(s)),
    line('cost', (s) => (s.ran || s.failed ? `${moneySum(s.cost)} (${billingNote(s.bills, money)}${moneySum(s.listCost) !== moneySum(s.cost) ? `; ${moneySum(s.listCost)} at list` : ''})` : '–'), true),
    '',
    "_From each car's report on its PR: the cars' own rounds only. A finding counts as real or false only once the triage verified it against the code. A review of the whole train at its close-out is not in these columns: it has its own section (#986)._",
  ].join('\n');
}

// The train-level reviews of its record beside the per-car table, never added into it.
export function renderTrainReport(cars, store, { journal = null, speed = undefined, testTime = undefined, onMachine = false } = {}) {
  const section =
    store instanceof Error
      ? `### Train-level reviews\n\n**Not shown: the train's record could not be read** (${String(store.message).slice(0, 200)}). Nothing is added into the per-car figures above either way.`
      : store
        ? trainSection(store)
        : '### Train-level reviews\n\n_Not shown: name the train (`--issue <train issue>`) and its train-level reviews are read from its record. Nothing is added into the per-car figures above either way._';
  const triple = speed === undefined ? '' : `\n\n${trainReportSection(speed)}`;
  const tests = testTime === undefined ? '' : `\n\n${testTimeSection(testTime)}`;
  return `${renderTrain(cars, onMachine)}\n\n${section}${triple}${tests}${journal ? `\n\n${journalSection(journal)}` : ''}`;
}

// Rate limits retried: the data is written first, and a limit must not stop the comment after it.
const gh = (...args) => ghText(args);

// A car carries no version: its train's, from `train/0.5.41`; main's VERSION is the release before its train.
/** @param {string | null | undefined} base @returns {string | null} */
export function trainVersionOf(base) {
  const m = /^train\/(\d+\.\d+\.\d+(?:\.\d+)?)$/.exec(String(base ?? ''));
  return m ? display(m[1]) : null;
}

/**
 * The issue the branch names, else the title; never throws.
 * @param {{ headRefName?: string, title?: string }} view
 * @param {{ sizeOf?: (issue: number) => import('../train/settings.mjs').CarSize | null }} [o]
 * @returns {import('../quality/pr-size.mjs').Estimate}
 */
export function carEstimate(view, { sizeOf = carSizeOf } = {}) {
  const issue = issueOfBranch(view.headRefName) ?? issueOfTitle(view.title);
  if (!issue) return { issue: null };
  try {
    return { issue, size: sizeOf(issue) };
  } catch (error) {
    return { issue, error: String(error instanceof Error ? error.message : error).split('\n')[0] };
  }
}

export function myReport(pr) {
  const me = gh('api', 'user', '--jq', '.login');
  const lines = gh('api', '--paginate', `repos/{owner}/{repo}/issues/${pr}/comments?per_page=100`, '--jq', '.[] | {id, body, login: .user.login}');
  return lines.split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((cm) => cm.login === me && cm.body?.startsWith(MARK)) ?? null;
}

// #1574: the executions that wrote the car, kept on its rounds for the queue; null where the PR names no car.
const authorsOfView = (view) => ((car) => (car ? authorsOf(car) : null))(issueOfBranch(view.headRefName) ?? issueOfTitle(view.title));

export const postedData = (body) => {
  const m = lastData(body);
  return m ? JSON.parse(m) : null;
};

export function buildCar({ pr, view, a = /** @type {{ tests?: string, gemini?: string, codex?: string, sonnet?: string, deepseek?: string, deepseek_agentic?: string, gemini_toolless?: string, kimi_agentic?: string, verdict?: string[], by?: object | null }} */ ({}), version = null, at = new Date().toISOString(), size = undefined, estimate = undefined, last = MAX_ROUNDS, car = DEPLOYMENT_LIST, locked = null }) {
  const gate = readGate();
  const authors = authorsOfView(view);
  const branchTag = view.headRefName.replace(/[^A-Za-z0-9_.-]/g, '-').slice(0, 100);
  const reviews = reviewsDir();
  const tests = readJson(a.tests ?? path.join(cacheDir('cloud-test'), `${branchTag}.json`));
  const gemini = readJson(a.gemini ?? path.join(reviews, `gemini-${pr}.json`));
  const codex = readJson(a.codex ?? path.join(reviews, `codex-${pr}`, `pr-${pr}`, 'result.json'));
  const sonnet = readJson(a.sonnet ?? path.join(reviews, `sonnet-${pr}`, `pr-${pr}`, 'result.json'));
  const deepseek = readJson(a.deepseek ?? path.join(reviews, `deepseek-${pr}`, `pr-${pr}`, 'result.json'));
  const deepseek_agentic = readJson(a.deepseek_agentic ?? path.join(reviews, `deepseek_agentic-${pr}`, `pr-${pr}`, 'result.json'));
  const gemini_toolless = readJson(a.gemini_toolless ?? path.join(reviews, `gemini_toolless-${pr}`, `pr-${pr}`, 'result.json'));
  const kimi_agentic = readJson(a.kimi_agentic ?? path.join(reviews, `kimi_agentic-${pr}`, `pr-${pr}`, 'result.json'));
  const e2eRun = readJson(path.join(cacheDir('cloud-e2e'), `${branchTag}.json`));
  const e2eFile = path.join(reviews, `e2e-verdicts-${pr}.json`);
  const e2eStore = applyE2eVerdicts(ofHead(e2eRun, view.headRefOid) ? e2eRun : null, readJson(e2eFile) ?? {}, a['e2e-verdict'] ?? []);
  const e2e = e2eLines({ selection: readJson(path.join(cacheDir('cloud-e2e'), `${branchTag}.selection.json`)), run: e2eRun, head: view.headRefOid, store: e2eStore });
  const rows = findingsOf({ sonnet, codex, gemini, gemini_toolless, deepseek, deepseek_agentic, kimi_agentic });
  const known = knownOf({ sonnet, codex, gemini, gemini_toolless, deepseek, deepseek_agentic, kimi_agentic });
  const earlier = cachedRounds(pr, reviews);
  const verdictFile = path.join(reviews, `verdicts-${pr}.json`);
  const stored = storeOfRounds(earlier, readJson(verdictFile) ?? {});
  // Before applyVerdicts can drop a verdict whose id a new finding reuses.
  let changed = decideSaved(earlier, gate, refreshRounds(earlier, stored));
  const late = [];
  const carried = {};
  earlier.forEach((round, index) => {
    if (round.head === view.headRefOid) return;
    for (const key of LATE_KEYS) {
      const onTime = round[key]?.ran && !round[key]?.late;
      if (onTime && reviewHappened(round[key].gate, round[key])) continue;
      const g = readJson(path.join(reviews, `${key}-${pr}-${round.head}.json`));
      if (!g || g.head !== round.head) continue;
      if (onTime && !reviewHappened(g.gate, g)) continue;
      // The rerun replaces the failed on-time run's findings and places: both read R1G1, and a verdict went astray.
      const model = modelOfKey(key);
      const its = (list) => (list ?? []).some((f) => f.model === model);
      const rows = findingsOf({ [key]: g }, `R${index + 1}`);
      const gone = ofModel(round, model);
      if (its(round.findings) || its(round.known) || its(round.places)) {
        const judged = [...(round.findings ?? []), ...(round.known ?? [])].filter((f) => f.model === model && (f.verdict ?? 'pending') !== 'pending');
        for (const r of rows) {
          const was = judged.find((f) => sameText(f.title, r.title) && sameText(f.where, r.where));
          const s = stored[r.id];
          const own = s && s.title === r.title && s.where === r.where && s.head === r.head;
          if (was && !own) stored[r.id] = carried[r.id] = { verdict: was.verdict, note: was.note ?? '', ...verifierOf(was), ...kindOf(was), title: r.title, where: r.where, head: r.head, severity: r.severity };
        }
        const others = (list) => list && list.filter((f) => f.model !== model);
        Object.assign(round, { findings: others(round.findings), known: others(round.known), ...(round.places ? { places: others(round.places) } : {}) });
        relinkRound(round);
        changed = true;
      }
      late.push({ index, round, key, result: g, ...(key === 'gemini' ? { gemini: g } : {}), rows, gone, known: knownOf({ [key]: g }, `R${index + 1}`) });
    }
  });
  const near = (a, b) => placed(a) && placed(b) && fileOf(a) === fileOf(b) && Math.abs(lineOf(a) - lineOf(b)) <= WINDOW;
  for (const l of late) {
    const model = modelOfKey(l.key);
    const places = placesOf(l.round).filter((p) => p.model !== model);
    const others = late.filter((o) => o.index === l.index && o.key !== l.key).flatMap((o) => o.rows).filter((o) => o.kind === 'kept' && o.model !== model);
    for (const r of l.rows) {
      r.also = r.kind !== 'kept' || !placed(r.where) ? [] : [...places.filter((p) => near(p.where, r.where)).map((p) => `R${l.index + 1}${p.id}`), ...others.filter((o) => near(o.where, r.where)).map((o) => o.id)];
    }
  }
  // A verdict for an earlier round's own item (R1S2) goes to its saved copy; a bare id naming a stale, hidden row goes
  // to the row the report shows for that finding, and one with no shown row is refused.
  const results = { sonnet, codex, gemini, gemini_toolless, deepseek, deepseek_agentic, kimi_agentic };
  const shownAs = (id) => {
    const r = [...rows, ...known].find((x) => x.id === id);
    if (!r || staleness(results[keyOf(r.model)], view.headRefOid) === null) return id;
    const same = (x) => x.head === r.head && x.title === r.title && x.where === r.where;
    const lateRow = late.flatMap((l) => [...l.rows, ...l.known].filter((x) => x.id === `R${l.index + 1}${id}`)).find(same);
    if (lateRow) return lateRow.id;
    const at = earlier.findIndex((round) => round.head === r.head && [...(round.findings ?? []), ...(round.known ?? [])].some((f) => f.id === id && sameText(f.title, r.title) && sameText(f.where, r.where)));
    if (at >= 0) return `R${at + 1}${id}`;
    throw new Error(`${id} is ${r.model}'s, of its review of ${String(r.head).slice(0, 7)}, which is not this PR's head and is not shown in this report: judge the row the report shows (by its round, as R1G1), or post the report first`);
  };
  const given = (a.verdict ?? []).filter(notLink).map(parseVerdict).map((/** @type {[string, { verdict: string, note: string, by?: object }]} */ [id, v]) => {
    if (a.by) v.by = a.by;
    const m = id.match(/^R(\d+)(.+)$/);
    if (!m) return [shownAs(id), v];
    return earlier[Number(m[1]) - 1]?.head === view.headRefOid ? [m[2], v] : [id, v];
  });
  const toRounds = given.map(([id, v]) => [id, v, savedItem(earlier, id, view.headRefOid)]).filter(([, , hit]) => hit);
  authorOverwrite({ given, toRounds, rows: [...rows, ...known, ...late.flatMap((l) => [...l.rows, ...l.known])], stored, authors: writersOf(authors, earlier), own: earlier.find((r) => r.head === view.headRefOid) });
  const fixes = takeFixes({ given, toRounds, lateRows: late.flatMap((l) => l.rows), stored, head: view.headRefOid, at });
  const store = applyVerdicts([...rows, ...known, ...late.flatMap((l) => [...l.rows, ...l.known])], stored, fixes.given.filter(([id]) => !toRounds.some(([t]) => t === id)));
  const own = earlier.find((r) => r.head === view.headRefOid);
  for (const r of [...rows, ...known]) {
    if (r.verdict !== 'pending' || !own) continue;
    const was = [...(own.findings ?? []), ...(own.known ?? [])].find((f) => f.id === r.id && sameText(f.title, r.title) && sameText(f.where, r.where));
    if (was && was.verdict && was.verdict !== 'pending') judgedAs(r, was);
  }
  changed = refreshRounds(earlier, store) || changed;
  for (const [id, v, { round, item, bare }] of fixes.judged) {
    judgedAs(item, v, true);
    store[id] = { ...v, title: item.title, where: item.where, head: round.head, severity: item.severity };
    const s = store[bare];
    if (s && s.head === round.head && sameText(s.title, item.title) && sameText(s.where, item.where)) store[bare] = judgedAs({ ...s }, v, true);
    recountRound(round);
    changed = true;
  }
  changed = fillRounds(earlier.filter((r) => r.head !== view.headRefOid), rows) || changed;
  // A round can have two late reviews: an on-time reviewer's count keeps the matches of both.
  const lateMatched = new Map();
  for (const l of late) {
    const set = lateMatched.get(l.index) ?? new Set();
    for (const id of l.rows.flatMap((r) => r.also)) set.add(id);
    lateMatched.set(l.index, set);
  }
  for (const l of late) {
    l.round[l.key] = { ...withFocus(modelStats(l.result, l.rows, modelOfKey(l.key)), l.result, l.key), late: true };
    keepLate(l);
    const matched = lateMatched.get(l.index);
    for (const rv of REVIEWERS) {
      if (rv.key === l.key || !l.round[rv.key] || l.round[rv.key].late) continue;
      l.round[rv.key] = { ...l.round[rv.key], both: placesOf(l.round).filter((p) => p.model === rv.model && (p.matched || matched.has(`R${l.index + 1}${p.id}`))).length };
    }
  }
  const start = readJson(path.join(reviews, `gemini-${pr}.start.json`));
  const geminiRunning = isRunning(start && { ...start, startedAt: start.startedAt ?? start.started, timeoutSeconds: start.timeoutSeconds ?? GEMINI_JOB_SECONDS }, view.headRefOid, gemini, Date.parse(at));
  const deepseekRunning = isRunning(readJson(path.join(reviews, `deepseek-${pr}.start.json`)), view.headRefOid, deepseek, Date.parse(at));
  const agenticRunning = isRunning(readJson(path.join(reviews, `deepseek_agentic-${pr}.start.json`)), view.headRefOid, deepseek_agentic, Date.parse(at));
  const codexRunning = isRunning(readJson(path.join(reviews, `codex-${pr}.start.json`)), view.headRefOid, codex, Date.parse(at));
  const toollessRunning = isRunning(readJson(path.join(reviews, `gemini_toolless-${pr}.start.json`)), view.headRefOid, gemini_toolless, Date.parse(at));
  const kimiRunning = isRunning(readJson(path.join(reviews, `kimi_agentic-${pr}.start.json`)), view.headRefOid, kimi_agentic, Date.parse(at));
  const markedFor = (key) => (key === 'gemini' ? start : readJson(path.join(reviews, `${key}-${pr}.start.json`)))?.head === view.headRefOid;
  const started = Object.fromEntries(LATE_KEYS.map((key) => [key, markedFor(key)]));
  const body = renderCar({ pr, head: view.headRefOid, tests, sonnet, codex, gemini, gemini_toolless, deepseek, deepseek_agentic, kimi_agentic, rows, known, version, earlier, geminiRunning, codexRunning, toollessRunning, deepseekRunning, agenticRunning, kimiRunning, started, due: car.due, dueFrom: car, late, size, estimate, last, e2e, testSource: sourceSetting(), gate, authors, locked });
  const now = postedData(body);
  const ranNow = REVIEWERS.some((r) => now[r.key].ran);
  const kept = roundsBesideHead(earlier, view.headRefOid, ranNow);
  if (ranNow) {
    const live = rows.filter((r) => now[keyOf(r.model)]?.ran);
    kept.push(
      withAbsent(pr, own, {
        head: view.headRefOid,
        recordedAt: own?.recordedAt ?? at,
        ...Object.fromEntries(REVIEWERS.map((r) => [r.key, withContext(now[r.key], { sonnet, codex, gemini, gemini_toolless, deepseek, deepseek_agentic, kimi_agentic }[r.key])])),
        places: roundPlaces(rows, now),
        findings: live.map((r) => savedFinding({ ...r, also: r.also.filter((id) => live.some((x) => x.id === id)) })),
        known: known.filter((r) => now[keyOf(r.model)]?.ran).map(savedFinding),
      }),
    );
  }
  const identity = keyRounds({ pr, rounds: kept, own, args: a.verdict, head: view.headRefOid, by: a.by, authors, at });
  return {
    body: withRide(body, [identityLine(identity), ...byFindingLines(byFinding(kept, { statuses: identity.statuses, head: view.headRefOid }), { code: (t) => cellCode(scrubPosted(t)), round: (slot) => ladderCell(ladderNumbers(kept)[slot], last) })].join('\n')),
    now,
    rounds: kept,
    ranNow,
    changed: [keepAuthors(kept, authors), ranNow, late.length > 0, changed, fixes.fixed, identity.changed].some(Boolean),
    late,
    lateRows: late.flatMap((l) => l.rows),
    carried,
    rows,
    known,
    geminiRunning,
    store,
    files: { verdicts: verdictFile, rounds: roundsFile(pr, reviews), dir: reviews, e2e: e2eFile },
    e2eStore,
  };
}

const headOf = (file) => {
  const r = file && readJson(file);
  return r?.head ?? r?.merge ?? null;
};

export function reviewFiles(pr) {
  const reviews = reviewsDir();
  const sonnetDir = path.join(reviews, `sonnet-${pr}`, `pr-${pr}`);
  return {
    reviews,
    sonnetDir,
    latest: {
      sonnet: path.join(sonnetDir, 'result.json'),
      gemini: path.join(reviews, `gemini-${pr}.json`),
      codex: path.join(reviews, `codex-${pr}`, `pr-${pr}`, 'result.json'),
      deepseek: path.join(reviews, `deepseek-${pr}`, `pr-${pr}`, 'result.json'),
      deepseek_agentic: path.join(reviews, `deepseek_agentic-${pr}`, `pr-${pr}`, 'result.json'),
      gemini_toolless: path.join(reviews, `gemini_toolless-${pr}`, `pr-${pr}`, 'result.json'),
      kimi_agentic: path.join(reviews, `kimi_agentic-${pr}`, `pr-${pr}`, 'result.json'),
    },
    byHead: (key, head) => {
      const kept = path.join(reviews, `${key}-${pr}-${head}.json`);
      const old = key === 'sonnet' ? path.join(sonnetDir, `result-${head}.json`) : null;
      return old && !fs.existsSync(kept) && fs.existsSync(old) ? old : kept;
    },
  };
}

export function filesOfHead(pr, head) {
  const { latest, byHead } = reviewFiles(pr);
  const all = [...Object.values(latest), ...Object.keys(latest).map((key) => byHead(key, head))].filter(Boolean);
  return all.filter((f) => fs.existsSync(f) && headOf(f) === head);
}

// A head whose fix was pushed before any report gets its round now, from its own cached results, at the time they
// landed. Only Sonnet's result completes a round (#1567); a later non-gating one is a late review.
export function saveEarlierRounds({ pr, view, version = null, last = MAX_ROUNDS }) {
  const { reviews, sonnetDir, latest, byHead } = reviewFiles(pr);
  const listed = (dir, re) => {
    try {
      return fs.readdirSync(dir).map((f) => f.match(re)?.[1]).filter(Boolean);
    } catch {
      return [];
    }
  };
  const heads = [
    ...Object.values(latest).map(headOf),
    ...listed(sonnetDir, /^result-([0-9a-f]{40})\.json$/),
    ...listed(reviews, new RegExp(`^(?:${REVIEWER_KEYS.join('|')})-${pr}-([0-9a-f]{40})\\.json$`)),
  ];
  const kept = [];
  const has = (key, head) => headOf(byHead(key, head)) === head;
  const reviewed = (key, head) => {
    const r = readJson(byHead(key, head));
    return r?.head === head && reviewHappened(r.gate, r);
  };
  const missingIn = (round) => GATING.filter((key) => !(round[key]?.ran && reviewHappened(round[key].gate, round[key])) && reviewed(key, round.head));
  const saved = cachedRounds(pr, reviews);
  for (const head of earlierHeads(view, heads, saved, (round) => missingIn(round).length > 0)) {
    const was = saved.find((r) => r.head === head);
    const only = was ? missingIn(was) : Object.keys(latest);
    const files = Object.fromEntries(
      Object.keys(latest).map((key) => {
        if (!only.includes(key)) return [key, null];
        const own = byHead(key, head);
        if (fs.existsSync(own)) return [key, own];
        return [key, headOf(latest[key]) === head ? latest[key] : null];
      }),
    );
    const landed = Object.values(files).filter(Boolean).map((f) => fs.statSync(f).mtime.getTime());
    if (!landed.length) continue;
    const at = new Date(Math.max(...landed)).toISOString();
    const missing = path.join(reviews, `none-${pr}.json`);
    const a = Object.fromEntries(Object.entries(files).map(([key, f]) => [key, f ?? missing]));
    const past = buildCar({ pr, view: { ...view, headRefOid: head }, a, version, at });
    if (!past.ranNow) continue;
    if (was) {
      const built = past.rounds.find((r) => r.head === head);
      const added = (list) => (list ?? []).filter((f) => only.includes(keyOf(f.model)));
      const kept = (list) => (list ?? []).filter((f) => !only.includes(keyOf(f.model)));
      const merged = { ...was, ...Object.fromEntries(only.map((key) => [key, built[key]])), places: [...kept(placesOf(was)), ...added(built.places)], findings: [...kept(was.findings), ...added(built.findings)], known: [...kept(was.known), ...added(built.known)] };
      relinkRound(merged);
      past.rounds = past.rounds.map((r) => (r.head === head ? merged : r));
    }
    if (countsAsRound(past.rounds.find((r) => r.head === head)) && ladderStep(past.rounds.filter(countsAsRound).length, last).refused) throw new Error(round4Refusal(pr, filesOfHead(pr, head), last));
    fs.mkdirSync(past.files.dir, { recursive: true });
    saveCache(past.files.rounds, inCommitOrder(past.rounds, view));
    // The store is written only with verdicts carried to a rerun's late rows, where it holds none for that row.
    const store = readJson(past.files.verdicts) ?? {};
    const add = Object.entries(past.carried ?? {}).filter(([id, v]) => !(store[id] && store[id].title === v.title && store[id].where === v.where && store[id].head === v.head));
    if (add.length) fs.writeFileSync(past.files.verdicts, JSON.stringify({ ...store, ...Object.fromEntries(add) }, null, 2));
    kept.push(head);
  }
  return kept;
}

// Each round's event carries its first-saved time, so a re-post writes the same event. Never throws.
/** @param {number} pr @param {object} car @param {{ source?: string, recordImpl?: typeof record, syncImpl?: typeof syncPr, roundsImpl?: typeof recordRounds, now?: Date, carIssue?: number | null }} [options] */
export async function recordCar(pr, car, { source = 'car-report', recordImpl = record, syncImpl = syncPr, roundsImpl = recordRounds, now = new Date(), carIssue = null } = {}) {
  const recordedAt = now.toISOString();
  const events = car.rounds
    .map((round, i) => round.recordedAt && eventRow({ id: `${pr}:round_recorded:${round.head}`, stage: 'round_recorded', ts: round.recordedAt, pr, car: carIssue, head: round.head, detail: `round ${i + 1}`, source, recordedAt }))
    .filter(Boolean);
  const reviews = {
    review_runs: reviewRunRows({ pr, car: carIssue, rounds: car.rounds, recordedAt, source }),
    findings: findingRows({ pr, car: carIssue, rounds: car.rounds, late: car.lateRows, recordedAt, source }),
  };
  // A review's rows are its run's process's; the round events are this report's own.
  const ranBy = (/** @type {Record<string, any>} */ row) => car.rounds[row.round - 1]?.[row.reviewer]?.producer;
  const written = await recordEach([...byProducer(reviews, ranBy, { recordedAt }), ...(events.length ? [{ tables: { car_events: events } }] : [])], { what: `PR #${pr}'s rows`, recordImpl });
  const rounds = await roundsImpl(pr, car.rounds, { recordedAt, source, car: carIssue });
  const statuses = await recordStatus(pr, car.rounds, { recordedAt, source, recordImpl, car: carIssue });
  const synced = await syncImpl(pr, { source: source === 'backfill' ? 'backfill' : 'sync' });
  return { written, rounds, statuses, synced, train: /** @type {{ car?: { train_issue?: number | null } } | null} */ (synced)?.car?.train_issue ?? null };
}

/** The rows written first, then `## Review` and `## Proof` read back from them (#1507). @param {number} pr @param {object} car @param {string} head @param {Parameters<typeof recordCar>[2] & { evidenceImpl?: typeof carEvidence, env?: NodeJS.ProcessEnv }} [o] */
export async function recordedBody(pr, car, head, { evidenceImpl = carEvidence, env = process.env, ...o } = {}) {
  const recorded = await recordCar(pr, car, o);
  return { recorded, body: withEvidence(car.body, await evidenceImpl({ pr, head, post: true, env })) };
}

// A merged car's ride ends at its last event, so a later re-post takes up no sleep from after it.
export function rideSleeps(events, view, { sleeps = null, now = Date.now() } = {}) {
  try {
    const times = events.map((e) => Date.parse(e.ts)).filter(Number.isFinite);
    const starts = [...times, ...(view?.commits ?? []).map((c) => Date.parse(c.committedDate ?? c.authoredDate)).filter(Number.isFinite)];
    if (!starts.length) return [];
    const end = events.some((e) => e.stage === 'merged') ? Math.max(...times) : now;
    return sleepsDuring(sleeps ?? readSleeps(), Math.min(...starts), end);
  } catch (error) {
    process.stderr.write(`== the host's sleeps: not read (${String(error?.message ?? error).split('\n')[0].slice(0, 200)}); the report goes out without them\n`);
    return [];
  }
}

export function hostSleepNote(sleeps) {
  if (!sleeps?.length) return '';
  const when = (s) => `${sleptText(s.sleptMs)} between ${local(s.from).slice(5, 16)} and ${local(s.to).slice(5, 16)}`;
  const total = sleeps.reduce((n, s) => n + s.sleptMs, 0);
  return `**The host slept during this ride:** ${sleeps.length > 1 ? `${sleptText(total)} in all: ` : ''}${sleeps.map(when).join('; ')} (${zoneName()}; each is known to lie between two heartbeats). The laptop slept and the WSL2 VM froze with it, so that time is the host's: no model was slow and no developer was stuck in it. No time shown here has it taken out: they are all by the wall clock.`;
}

// Its rows are written before it: a ride that cannot be drawn is said in the report, never a stop of the post.
export async function guardedRide(pr, view, rounds, { eventsImpl = carRideEvents, rideImpl = carRide } = {}) {
  try {
    const events = await eventsImpl(pr, { branch: view.headRefName });
    const sleeps = rideSleeps(events, view);
    return [hostSleepNote(sleeps), rideImpl(events, { rounds, sleeps })].filter(Boolean).join('\n\n');
  } catch (error) {
    return `**The ride:** not drawn (${scrubPosted(String(error?.message ?? error).split('\n')[0]).slice(0, 200)}); the report goes out without it.`;
  }
}

export function withRide(body, ride) {
  if (!ride) return body;
  const at = body.lastIndexOf('\n<!-- car-report-data ');
  return at < 0 ? `${body}\n\n${ride}` : `${body.slice(0, at)}\n${ride}\n${body.slice(at)}`;
}

async function main() {
  const { values: a } = parseArgs({
    options: {
      pr: { type: 'string' },
      train: { type: 'boolean', default: false },
      prs: { type: 'string' },
      verdict: { type: 'string', multiple: true, default: [] },
      'e2e-verdict': { type: 'string', multiple: true, default: [] },
      tests: { type: 'string' },
      sonnet: { type: 'string' },
      gemini: { type: 'string' },
      codex: { type: 'string' },
      deepseek: { type: 'string' },
      'deepseek-agentic': { type: 'string' },
      'gemini-toolless': { type: 'string' },
      'kimi-agentic': { type: 'string' },
      post: { type: 'boolean', default: false },
      issue: { type: 'string' },
      'at-head': { type: 'string' },
    },
  });
  if (a.train) {
    const prs = (a.prs ?? '').split(',').map((n) => Number(n.trim())).filter(Boolean);
    if (!prs.length) throw new Error('--train needs --prs');
    const found = prs.map((pr) => ({ pr, data: lastData(myReport(pr)?.body) }));
    const missing = found.filter((f) => !f.data).map((f) => `#${f.pr}`);
    if (missing.length) throw new Error(`no car report on ${missing.join(', ')}: post those first (a train report must count every car)`);
    const cars = found.map((f) => JSON.parse(f.data));
    const views = new Map(cars.map((car) => [car.pr, JSON.parse(gh('pr', 'view', String(car.pr), '--json', 'headRefOid,baseRefName,headRefName,title'))]));
    const stale = cars
      .filter((car) => {
        const view = views.get(car.pr);
        if (car.head === view.headRefOid) return false;
        const fresh = freshThroughMerges({ reportHead: car.head, prHead: view.headRefOid, base: view.baseRefName, pr: car.pr });
        if (fresh) process.stderr.write(`== #${car.pr}: its report is of ${String(car.head).slice(0, 7)}; the PR's head ${view.headRefOid.slice(0, 7)} only brought ${view.baseRefName} in, so it still counts (#704)\n`);
        return !fresh;
      })
      .map((car) => `#${car.pr}`);
    if (stale.length) throw new Error(`the car report on ${stale.join(', ')} is older than the PR's last commit: update it first (car-report.mjs --pr N --post)`);
    let store = null;
    if (a.issue) {
      try {
        store = readTrainReviews(a.issue);
      } catch (error) {
        store = error instanceof Error ? error : new Error(String(error));
      }
    }
    let journal = null;
    if (a.issue) {
      try {
        journal = await checkJournal({ trains: [Number(a.issue)] });
      } catch (error) {
        journal = error instanceof Error ? error : new Error(String(error));
      }
    }
    let speed = null;
    if (a.issue) {
      try {
        speed = await readRailgun({ train: Number(a.issue) });
      } catch (error) {
        speed = error instanceof Error ? error : new Error(String(error));
        await recordNotRead({ source: 'car-report.mjs', part: 'the speed figures', error: speed, train: Number(a.issue) });
      }
    }
    const body = renderTrainReport(withRequested(cars, (car) => issueOfBranch(views.get(car.pr).headRefName) ?? issueOfTitle(views.get(car.pr).title)), store, { journal, speed, testTime: a.issue ? await testTimeOf(a.issue) : null, onMachine: writeStore() === 'sqlite' });
    if (a.issue) ghText(['issue', 'comment', a.issue, '--body-file', '-'], body);
    process.stdout.write(body + '\n');
    return;
  }
  if (!a.pr) throw new Error('--pr is required (or --train --prs ...)');
  a.deepseek_agentic = a['deepseek-agentic'];
  a.gemini_toolless = a['gemini-toolless'];
  a.kimi_agentic = a['kimi-agentic'];
  const pr = Number(a.pr);
  const view = JSON.parse(gh('pr', 'view', String(pr), '--json', 'headRefName,headRefOid,baseRefName,title,commits'));
  const carIssue = carIssueOf({ branch: view.headRefName });
  headRefusal(a['at-head'], view.headRefOid);
  // The PR's own version, from its title: a report re-posted from a later worktree would carry that tree's.
  let version = versionOf(view.title) ?? trainVersionOf(view.baseRefName);
  try {
    version ??= display(fs.readFileSync('VERSION', 'utf8').trim());
  } catch {
  }
  const last = lastRoundOf(pr);
  // #1597: once the journal is the rounds' authority, its rounds are this host's cache before anything reads it.
  const loaded = await roundsOrRefuse(pr);
  const recovered = saveEarlierRounds({ pr, view, version, last });
  for (const head of recovered) process.stderr.write(`== round of ${head.slice(0, 7)} kept (reviewed before its fix was pushed)\n`);
  let size = null;
  try {
    size = readPrSize(pr);
  } catch (error) {
    process.stderr.write(`== the PR's size was not read: ${error instanceof Error ? error.message : String(error)}\n`);
  }
  const estimate = carEstimate(view);
  const locked = await lockedReport({ car: issueOfBranch(view.headRefName) ?? issueOfTitle(view.title), head: view.headRefOid, sh: (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 }) });
  const car = buildCar({ pr, view, a: { ...a, by: executionOf() }, version, size, estimate, last, locked, car: carList(estimate.issue) });
  refuseForeignPost(pr, car, view.headRefOid, a.post);
  if (car.ranNow || car.geminiRunning) {
    const at = car.rounds.findIndex((r) => r.head === view.headRefOid);
    const before = (at >= 0 ? car.rounds.slice(0, at) : car.rounds).filter(countsAsRound).length;
    const counts = car.geminiRunning || (at >= 0 && countsAsRound(car.rounds[at]));
    const step = counts ? ladderStep(before + 1, last) : { round: null, refused: false, note: noReviewNote(car.rounds[at], before + 1) };
    if (step.refused) throw new Error(round4Refusal(pr, filesOfHead(pr, view.headRefOid), last) + (car.geminiRunning ? `\nA Gemini review is out for this commit, by its start marker ${path.join(car.files.dir, `gemini-${pr}.start.json`)}: cancel it (gcloud run jobs executions cancel), then move that marker aside too. A marker older than the job's ${GEMINI_JOB_SECONDS / 60} minutes and five more stops counting by itself.` : ''));
    process.stderr.write(`== ${step.round ? `round ${roundLabel(step.round, last)}` : 'no round'} at ${view.headRefOid.slice(0, 7)}${step.note ? `: ${step.note}` : ''}\n`);
  }
  const unjudged = pendingEarlier(car.rounds, view.headRefOid);
  if (unjudged.length) process.stderr.write(`== ${unjudged.length} finding${unjudged.length > 1 ? 's' : ''} of earlier rounds not verified yet: ${unjudged.join(', ')}. Give each a --verdict <id>=real|false|...: unjudged, a fixed finding counts as nothing (#971)\n`);
  fs.mkdirSync(car.files.dir, { recursive: true });
  fs.writeFileSync(car.files.verdicts, JSON.stringify(car.store, null, 2));
  if (Object.keys(car.e2eStore).length) fs.writeFileSync(car.files.e2e, JSON.stringify(car.e2eStore, null, 2));
  if (car.changed) saveCache(car.files.rounds, car.rounds);
  await roundsInJournal(pr, car, { post: a.post, from: loaded.from, recovered: recovered.length > 0, carIssue });
  let body = withEvidence(car.body, await carEvidence({ pr, head: view.headRefOid, post: false }));
  if (a.post) {
    const { recorded, body: read } = await recordedBody(pr, car, view.headRefOid, { carIssue });
    roundsWritten(pr, recorded.rounds, { from: loaded.from, rounds: car.rounds });
    body = withRide(read, await guardedRide(pr, view, car.rounds));
    const mine = myReport(pr);
    if (mine) gh('api', '-X', 'PATCH', `repos/{owner}/{repo}/issues/comments/${mine.id}`, '-f', `body=${body}`);
    else ghText(['pr', 'comment', String(pr), '--body-file', '-'], body);
    if (size) postSizeStatus(view.headRefOid, size, estimate);
    const issue = /** @type {{ car?: { car_issue?: number | null } } | null} */ (recorded.synced)?.car?.car_issue ?? null;
    if (issue) {
      await moveStatus(issue, 'In Progress', { from: ['Todo'], source: 'car-report', now: backstopStart(view), car: true });
      if (readyToDeploy({ rounds: car.rounds, testsPassed: car.now.tests?.verdict === 'PASSED', head: view.headRefOid, lastRound: last })) await moveStatus(issue, 'Ready for Deployment', { source: 'car-report', car: true });
    }
    if (recorded.train) await updateTrainStatus(recorded.train, { post: true });
  }
  process.stdout.write(body + '\n');
}

if (isMain(import.meta.url)) {
  const command = process.argv.includes('--import-rounds') ? importCommand : process.argv.includes('--activate-rounds') ? activateCommand : process.argv.includes('--machine-rounds') ? machineRoundsCommand : null;
  (command ? command().then((code) => (process.exitCode = code)) : main()).catch((error) => {
    process.stderr.write(`car-report: ${error.message}\n`);
    process.exit(1);
  });
}
