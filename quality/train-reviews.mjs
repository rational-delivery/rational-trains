#!/usr/bin/env node
// Usage: node rational-trains/quality/train-reviews.mjs --train 702 [--verdict C1=real:note ...]
// Every write sends every run of the train again: the views keep the newest row of each run.
// A train-level review's rows have NO round: that is how every reader tells them from a car's; they count in its cost only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { sleepSync } from '../train/gh-bounded.mjs';
import { byProducer, record, recordEach } from './record.mjs';
import { ownProvenance } from '../lib/provenance.mjs';
import { BILLING, REVIEWER_KEYS, harnessOf, idParts, inputTokens, iso, keyColumn, methodColumn, planColumns, planMarks, sha, syncRows, text } from './reviews.mjs';
import { fetchCar } from './sync.mjs';
import { inlineCode } from '../cloud-reviewer/lib/comment.mjs';
import { scrub, scrubPosted } from '../cloud-reviewer/lib/scrub.mjs';
import { isMain } from '../lib/main.mjs';
import { failureOf, FAILURES } from '../cloud-reviewer/lib/ladder.mjs';
import { keyOfText, matchOf } from '../cloud-reviewer/lib/finding-key.mjs';
import { minSec, utcMinute } from '../lib/time.mjs';
import { billingNote, byBilling, LETTER, LETTERS, NAMES, READS, reviewsDir, TOOLLESS_READS } from '../lib/reviewers.mjs';
import { PUBLIC_SOURCE } from '../lib/system-root.mjs';
import { sourceRepo, webOf } from '../lib/code-host/remotes.mjs';

/** The system's Quality metrics page, which a product's history links and does not hold (#760). @param {string} anchor */
export const metricsPage = (anchor) => `${webOf(sourceRepo(PUBLIC_SOURCE)).file('docs/designs/quality-metrics.md', 'main')}#${anchor}`;
export const TRAIN_LEVEL_DOC = metricsPage('train-level-reviews-recorded-against-the-train-live-since-986');

export { LETTER };
/** As a car's (car-report.mjs); `unrecovered` is the backfill's alone, never given here. */
const VERDICTS = ['real', 'false', 'design', 'test', 'unchecked'];
const WINDOW = 15;
const critical = (s) => s === 'P0' || s === 'P1';
const sev = (s) => (/^P[0-3]$/.test(String(s ?? '')) ? s : '?');
const placed = (where) => /:\d+$/.test(where ?? '');
const fileOf = (where) => where.slice(0, where.lastIndexOf(':'));
const lineOf = (where) => Number(where.slice(where.lastIndexOf(':') + 1));
const int = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
const money = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v).toFixed(3));

export { isTrainReview } from './board-values.mjs';

// None, or two trains, is refused before anything is paid for.
export function trainOfPrs(prs, { fetch = fetchCar } = {}) {
  const named = new Map();
  for (const pr of prs) {
    const train = syncRows(fetch(pr).node, []).car.train_issue;
    if (train) named.set(pr, train);
  }
  const trains = [...new Set(named.values())];
  if (trains.length === 1) return trains[0];
  if (!trains.length) throw new Error(`none of PRs ${prs.map((p) => `#${p}`).join(', ')} has a car issue that is a train's sub-issue: name the train with --train and its issue number`);
  throw new Error(`the PRs name more than one train (${[...named].map(([pr, t]) => `#${pr}: #${t}`).join(', ')}): name the train with --train and its issue number`);
}

export const storeFile = (train, dir = reviewsDir()) => path.join(dir, `train-${Number(train)}.json`);

const trainOf = (train) => {
  const n = Number(train);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`a train-level review is recorded against its train: name it with --train and its issue number, not "${train ?? ''}"`);
  return n;
};

// A file that cannot be read throws, never taken for an empty train.
export function readTrainReviews(train, { file = storeFile(train) } = {}) {
  const n = trainOf(train);
  if (!fs.existsSync(file)) return { train: n, runs: [] };
  const store = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (Number(store?.train) !== n || !Array.isArray(store?.runs)) throw new Error(`${file} is not train #${n}'s record`);
  return store;
}

// Two close-out runs may end at once and each drop the other's run. A lock older than staleMs is a dead
// writer's, taken over; after waitMs the write goes ahead without it, said.
export function withLock(file, fn, { waitMs = 15_000, staleMs = 60_000, warn = () => {} } = {}) {
  const lock = `${file}.lock`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const until = Date.now() + waitMs;
  let held = false;
  for (;;) {
    try {
      fs.closeSync(fs.openSync(lock, 'wx'));
      held = true;
      break;
    } catch (error) {
      if (error?.code !== 'EEXIST') break;
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > staleMs) fs.rmSync(lock, { force: true });
      } catch {
        // Gone between the two calls: the next try takes it.
      }
      if (Date.now() >= until) {
        warn(`${lock} is held: written without it`);
        break;
      }
      sleepSync(100);
    }
  }
  try {
    return fn();
  } finally {
    if (held) fs.rmSync(lock, { force: true });
  }
}

// The data file's runs replace the record's of the same reviewer and time; later runs are kept. A verdict given
// here to a finding the data file did not recover is kept: not recovered is no correction.
export function mergeTrainReviews(store, { file = storeFile(store.train) } = {}) {
  return withLock(file, () => {
    const kept = readTrainReviews(store.train, { file });
    const same = (a, b) => a.reviewer === b.reviewer && iso(a.runAt) === iso(b.runAt);
    const given = (v) => v != null && v !== 'unrecovered' && v !== 'pending';
    const runs = store.runs.map((run) => {
      const was = kept.runs.find((r) => same(r, run));
      return {
        ...run,
        findings: run.findings.map((f) => {
          const before = (was?.findings ?? []).find((o) => o.id === f.id && o.pr === f.pr && o.where === f.where);
          const judged = f.verdict === 'unrecovered' && given(before?.verdict) ? before : null;
          return { ...f, ...(judged ? { verdict: judged.verdict, note: judged.note ?? '' } : {}), ...(!f.key && before?.key ? { key: before.key } : {}) };
        }),
      };
    });
    const later = kept.runs.filter((r) => !runs.some((b) => same(r, b)));
    const merged = { ...kept, train: Number(store.train), runs: [...runs, ...later].sort((a, b) => Date.parse(a.runAt) - Date.parse(b.runAt)) };
    for (const run of runs) keyFindings(run.findings, merged.runs.filter((r) => r !== run), run);
    writeStore(relinkTrain(merged), file);
    return { store: merged, rows: trainRows(merged) };
  });
}

/** #1598: each report keyed once, at its ingestion: another run's at its PR and commit that matchOf calls the same, else its own. */
function keyFindings(findings, runs, { reviewer, runAt }) {
  const earlier = (runs ?? []).flatMap((r) => r.findings ?? []);
  // One run's two reports are never one finding, as one car review's are not (matchGroup).
  const taken = new Set(findings.map((x) => x.key).filter(Boolean));
  for (const f of findings.filter((x) => !x.key)) {
    const same = [...new Set(earlier.filter((o) => o.key && !taken.has(o.key) && (o.pr ?? null) === (f.pr ?? null) && o.head === f.head && matchOf(f, o) === 'same').map((o) => o.key))];
    f.key = same.length === 1 ? same[0] : keyOfText(`${reviewer}:${iso(runAt)}:${f.id}:${f.pr}:${f.head}:${f.title}:${f.where}`);
    taken.add(f.key);
  }
}

function writeStore(store, file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2));
  fs.renameSync(tmp, file);
}

// Ids are unique in the train: the reviewer's letter and a number that goes on from earlier runs (C7 after C1..C6).
export function trainRun({ store = { runs: [] }, reviewer, results = [], model = null, effort = null, to = null, source, runAt = new Date().toISOString(), producer = ownProvenance({ withContext: true }) }) {
  if (!REVIEWER_KEYS.includes(reviewer)) throw new Error(`no such reviewer: ${reviewer}`);
  const letter = LETTER[reviewer];
  const taken = (kind) =>
    Math.max(
      0,
      ...(store.runs ?? [])
        .filter((r) => r.reviewer === reviewer)
        .flatMap((r) => r.findings ?? [])
        .filter((f) => f.kind === kind)
        .map((f) => Number(String(f.id).match(/(\d+)$/)?.[1]) || 0),
    );
  const next = { kept: taken('kept'), dropped: taken('dropped'), stray: taken('stray') };
  const prs = [];
  const findings = [];
  // A brief over the WHOLE train says `whole: true`, so a result that merely lost its PR is still dropped.
  const wholeOf = (x) => x?.whole === true;
  for (const r of [...results].filter((x) => (int(x?.pr) || wholeOf(x)) && sha(x?.merge ?? x?.head)).sort((a, b) => (wholeOf(a) ? 0 : a.pr) - (wholeOf(b) ? 0 : b.pr))) {
    const head = sha(r.merge ?? r.head);
    const whole = wholeOf(r);
    const prOf = whole ? null : r.pr;
    const dropped = r.dropped ?? [];
    const stray = r.stray ?? [];
    const w = whole ? { whole: true } : {};
    for (const k of r.kept ?? []) findings.push({ id: `${letter}${(next.kept += 1)}`, pr: prOf, head, kind: 'kept', severity: sev(k.severity), title: scrub(k.title), where: scrub(k.where), verdict: 'pending', note: '', also: [], ...w });
    for (const d of dropped.filter((x) => critical(x.severity))) findings.push({ id: `${letter}D${(next.dropped += 1)}`, pr: prOf, head, kind: 'dropped', severity: sev(d.severity), title: scrub(d.title), where: scrub(d.cited ?? '(no file named)'), verdict: 'pending', note: '', also: [], ...w });
    for (const s of stray) findings.push({ id: `${letter}S${(next.stray += 1)}`, pr: prOf, head, kind: 'stray', severity: 'P1', title: scrub(String(s).split('\n')[0].slice(0, 160)), where: '(outside a finding)', verdict: 'pending', note: '', also: [], ...w });
    prs.push({
      pr: prOf,
      ...w,
      head,
      title: scrub(r.title),
      gate: scrub(r.gate),
      dropped: dropped.length,
      changedRead: r.changedRead ?? null,
      changedFiles: r.readable ?? r.diffFiles ?? null,
      seconds: r.seconds ?? null,
      // A run that never reported its usage spent tokens all the same: unknown, never 0.
      costUsd: r.costUsd ?? null,
      billing: r.billing ?? null,
      // DeepSeek's price window, peak or off-peak by the brief's start.
      pricedAt: r.pricedAt ?? null,
      tokens: r.usage ?? r.tokens ?? null,
      // Each brief's own, captured when it ran; null for one that carried none (#797).
      methodologyVersion: r.methodologyVersion ?? null,
      ...planMarks(r),
    });
  }
  keyFindings(findings, store.runs, { reviewer, runAt });
  const harness = harnessOf(reviewer, results.find((r) => r?.harness)?.harness);
  // The process that ran it, which a verdict's rewrite from another one still writes (#940).
  return { reviewer, runAt: iso(runAt), source: source ?? `${reviewer}-train`, model: model ?? results.find((r) => r?.model)?.model ?? null, effort: effort ?? results.find((r) => r?.effort)?.effort ?? null, harness, to: sha(to), prs, findings, producer };
}

// The car report's rule (same PR, commit, file, within 15 lines), over every run so a later one matches both ways.
export function relinkTrain(store) {
  const all = (store.runs ?? []).flatMap((run) => (run.findings ?? []).map((f) => ({ f, reviewer: run.reviewer })));
  for (const { f, reviewer } of all) {
    f.also =
      f.kind !== 'kept' || !placed(f.where)
        ? []
        : all.filter(({ f: o, reviewer: r }) => r !== reviewer && o.kind === 'kept' && o.pr === f.pr && o.head === f.head && placed(o.where) && fileOf(o.where) === fileOf(f.where) && Math.abs(lineOf(o.where) - lineOf(f.where)) <= WINDOW).map(({ f: o }) => o.id);
  }
  return store;
}

export function parseTrainVerdict(arg) {
  const m = String(arg).match(new RegExp(`^([${LETTERS}][DS]?\\d+)=(\\w+)(?::(.*))?$`));
  if (!m || !VERDICTS.includes(m[2])) throw new Error(`a verdict is a finding's id, then = and one of ${VERDICTS.join(', ')}, then :and a note if any (C1=real:fixed in #12), not "${arg}"`);
  return [m[1], { verdict: m[2], note: (m[3] ?? '').trim() }];
}

export function giveTrainVerdicts(store, given = []) {
  const findings = (store.runs ?? []).flatMap((r) => r.findings ?? []);
  for (const [id, v] of given) {
    const f = findings.find((x) => x.id === id);
    if (!f) throw new Error(`train #${store.train} has no finding ${id}: its ids are ${findings.map((x) => x.id).join(', ') || 'none'}`);
    f.verdict = v.verdict;
    f.note = v.note ?? '';
  }
  return store;
}

// `pr` left out: the whole run; `pr` null: the run's brief over the whole train.
export function runStats(run, pr = undefined) {
  const all = pr === undefined;
  const prs = (run.prs ?? []).filter((p) => all || (p.pr ?? null) === pr);
  const mine = (run.findings ?? []).filter((f) => all || (f.pr ?? null) === pr);
  const kept = mine.filter((f) => f.kind === 'kept');
  const count = (v) => mine.filter((f) => f.verdict === v).length;
  // Verdicts not read back: `lost` counts them, and a PR's row then gives no verdict counts, never a 0.
  const lost = mine.filter((f) => f.verdict === 'unrecovered').length;
  // #736: a brief that failed was attempted, not read; its cost still counts.
  const why = prs.map((p) => failureOf(p.gate, p)).filter(Boolean);
  const others = (f) => (run.othersFindings ?? []).filter((o) => f.also.includes(o.id));
  const unique = (f) => f.kind === 'kept' && f.verdict === 'real' && !others(f).some((o) => o.verdict !== 'false');
  const sum = (k) => {
    const v = prs.map((p) => p[k]);
    return v.length && v.every((x) => x != null) ? v.reduce((s, x) => s + Number(x), 0) : null;
  };
  return {
    prs: prs.length,
    read: prs.length - why.length,
    failed: why.length,
    why: [...new Set(why)],
    kept: kept.length,
    lost,
    judged: mine.length,
    real: count('real'),
    false: count('false'),
    design: count('design') + count('test'),
    unchecked: count('unchecked'),
    pending: count('pending'),
    realCritical: mine.filter((f) => f.verdict === 'real' && critical(f.severity)).length,
    uniqueP1: mine.filter((f) => unique(f) && critical(f.severity)).length,
    uniqueP2: mine.filter((f) => unique(f) && f.severity === 'P2').length,
    dropped: prs.reduce((s, p) => s + (p.dropped ?? 0), 0),
    uncheckable: mine.filter((f) => f.kind !== 'kept').length,
    both: kept.filter((f) => f.also.length).length,
    changedRead: sum('changedRead'),
    changedFiles: sum('changedFiles'),
    seconds: sum('seconds'),
    costUsd: sum('costUsd'),
    // The known part, beside how many PRs have no cost: a sum with a part unknown is never shown whole.
    costKnown: prs.reduce((s, p) => s + (p.costUsd == null ? 0 : Number(p.costUsd)), 0),
    costUnknown: prs.filter((p) => p.costUsd == null).length,
    pricedAt: prs.reduce((m, p) => (p.pricedAt ? { ...m, [p.pricedAt]: (m[p.pricedAt] ?? 0) + 1 } : m), {}),
  };
}

// One `recordedAt` for the whole write: review_runs_facts reads a finding older than its review's newest row as stale.
export function trainRows(store, { recordedAt = new Date().toISOString() } = {}) {
  const train = trainOf(store.train);
  const review_runs = [];
  const findings = [];
  for (const run of withOthers(store).runs) {
    for (const p of run.prs ?? []) {
      const s = runStats(run, p.pr);
      // A PR with a verdict not read back has no verdict counts: NULL, which the views call not recovered.
      const v = (n) => (s.lost ? null : n);
      review_runs.push({
        // NULL for a brief over the whole train; a PR's brief that lost its number is dropped below.
        pr: p.whole ? null : int(p.pr) ?? undefined,
        head: sha(p.head),
        reviewer: run.reviewer,
        recorded_at: recordedAt,
        source: text(run.source, 40),
        round: null,
        model: text(run.model, 100),
        effort: text(run.effort, 40),
        gate: text(p.gate),
        kept: s.kept,
        verified_real: v(s.real),
        verified_false: v(s.false),
        design: v(s.design),
        unchecked: v(s.unchecked),
        pending: v(s.pending),
        real_critical: v(s.realCritical),
        dropped: int(p.dropped),
        uncheckable: s.uncheckable,
        same_place: s.both,
        changed_read: int(p.changedRead),
        changed_files: int(p.changedFiles),
        seconds: int(p.seconds),
        cost_usd: money(p.costUsd),
        billing: p.billing ?? BILLING[run.reviewer],
        harness: harnessOf(run.reviewer, run.harness),
        tokens_input: inputTokens(run.reviewer, p.tokens),
        tokens_cached: int(p.tokens?.cached),
        tokens_output: int(p.tokens?.output),
        late: false,
        train_issue: train,
        train_run_at: iso(run.runAt),
        ...planColumns(p),
        ...methodColumn(p),
      });
    }
    for (const f of run.findings ?? []) {
      if (!idParts(f.id) || !sha(f.head)) continue;
      const brief = (run.prs ?? []).find((p) => (p.pr ?? null) === (f.pr ?? null) && p.head === f.head);
      findings.push({
        pr: f.whole ? null : int(f.pr) ?? undefined,
        head: sha(f.head),
        finding_id: f.id,
        recorded_at: recordedAt,
        source: text(run.source, 40),
        round: null,
        reviewer: run.reviewer,
        kind: ['kept', 'dropped', 'stray'].includes(f.kind) ? f.kind : 'kept',
        severity: /^P[0-3]$/.test(f.severity ?? '') ? f.severity : null,
        title: text(f.title),
        place: text(f.where, 200),
        // Not read back by the backfill: no verdict, rather than one nobody gave.
        verdict: f.verdict === 'unrecovered' ? null : text(f.verdict || 'pending', 20),
        note: text(f.note),
        overlap_ids: (f.also ?? []).filter((x) => idParts(x)),
        train_issue: train,
        train_run_at: iso(run.runAt),
        ...methodColumn(brief),
        ...keyColumn(f.key),
      });
    }
  }
  // A row with no PR is kept only as a brief over the whole train: pr NULL, train_issue set.
  return { review_runs: review_runs.filter((r) => (r.pr || r.pr === null) && r.head && r.train_run_at), findings: findings.filter((r) => (r.pr || r.pr === null) && r.train_run_at) };
}

function withOthers(store) {
  const runs = store.runs ?? [];
  return { ...store, runs: runs.map((run) => ({ ...run, othersFindings: runs.filter((o) => o.reviewer !== run.reviewer).flatMap((o) => o.findings ?? []) })) };
}

// Never stops the review it rides on: a record or a write that fails warns, and the run is returned all the same.
export async function recordTrainReview({ train, reviewer, results, model, effort, to, source, runAt = new Date().toISOString(), file, recordImpl = record, warn = (line) => process.stderr.write(`== train-level review: ${line}\n`) }) {
  const n = trainOf(train);
  const where = file ?? storeFile(n);
  let store;
  let run;
  let rows;
  const add = () => {
    try {
      store = readTrainReviews(n, { file: where });
    } catch (error) {
      // Kept aside, never written over: what it held may still be read by hand.
      const aside = `${where}.unreadable-${Date.now()}`;
      try {
        fs.renameSync(where, aside);
      } catch {
        // Nothing to keep (it is not a file, or not there).
      }
      warn(`the record of train #${n} could not be read (${String(error?.message ?? error).slice(0, 200)}); kept as ${aside}, and this run starts a new one`);
      store = { train: n, runs: [] };
    }
    run = trainRun({ store, reviewer, results, model, effort, to, source, runAt });
    store.runs.push(run);
    relinkTrain(store);
    writeStore(store, where);
    // Stamped while the record is held: two writers' rows then carry their writes' order,
    // and the views' newest row is the newest record, never an earlier writer's stamped a moment later.
    rows = trainRows(store);
  };
  try {
    withLock(where, add, { warn });
  } catch (error) {
    warn(`${where} not written (${String(error?.message ?? error).slice(0, 200)}): the rows still go to the journal, and a verdict cannot be given until the record is there`);
  }
  // The record could not even be made (its folder is a file): the run stands alone.
  if (!run) {
    store = relinkTrain({ train: n, runs: [trainRun({ store: { runs: [] }, reviewer, results, model, effort, to, source, runAt })] });
    run = store.runs[0];
  }
  const written = await recordEach(byRun(store, rows ?? trainRows(store)), { what: `train #${n}'s rows`, recordImpl });
  return { run, store, written, file: where };
}

export async function recordTrainVerdicts({ train, given, file, recordImpl = record }) {
  const where = file ?? storeFile(train);
  const { store, rows } = withLock(where, () => {
    const kept = readTrainReviews(train, { file: where });
    if (!kept.runs.length) throw new Error(`no train-level review of train #${kept.train} is recorded on this machine (${where}): codex-train.mjs --train ${kept.train} records one`);
    giveTrainVerdicts(kept, given);
    writeStore(kept, where);
    // Stamped while the record is held, as recordTrainReview's.
    return { store: kept, rows: trainRows(kept) };
  });
  const written = await recordEach(byRun(store, rows), { what: `train #${store.train}'s rows`, recordImpl });
  return { store, written };
}

/** Each run's rows under the process that ran it, NULL for a run recorded before #940. @param {{ runs?: any[] }} store @param {Record<string, any[]>} rows */
function byRun(store, rows) {
  const runOf = (/** @type {Record<string, any>} */ row) => (store.runs ?? []).find((run) => run.reviewer === row.reviewer && iso(run.runAt) === row.train_run_at);
  return byProducer(rows, (row) => runOf(row)?.producer, { recordedAt: rows.review_runs?.[0]?.recorded_at ?? rows.findings?.[0]?.recorded_at });
}

const money2 = (n) => (n == null ? '–' : `$${Number(n).toFixed(2)}`);
const pct = (real, wrong) => (real == null || wrong == null || real + wrong === 0 ? '–' : `${Math.round((100 * real) / (real + wrong))}%`);
/** A note with `|` or a newline would split the table row. */
const cell = (text) => String(text ?? '').replace(/[|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
const readsWith = (run) => {
  const harness = harnessOf(run.reviewer, run.harness);
  const how = harness === 'toolless' ? TOOLLESS_READS : READS[run.reviewer];
  return [harness, how && `(${how})`].filter(Boolean).join(' ') || '–';
};
const windows = (counts = {}) => {
  const seen = Object.entries(counts);
  if (!seen.length) return '–';
  return seen.length === 1 ? `${seen[0][0]} (${seen[0][1]} PR${seen[0][1] > 1 ? 's' : ''})` : seen.map(([w, n]) => `${w} ${n}`).join(', ');
};
/** #736: each reviewer's latest run whose briefs failed, with the failing streak at its end, for the report and the heartbeat. */
export function closeoutFailing(store) {
  const latest = new Map((store?.runs ?? []).map((r) => [r.reviewer, r]));
  return [...latest.values()].flatMap((run) => {
    const whys = (run.prs ?? []).map((p) => failureOf(p.gate, p));
    const s = runStats(run);
    let cars = 0;
    while (cars < whys.length && whys[whys.length - 1 - cars]) cars += 1;
    return s.failed ? [{ key: run.reviewer, closeOut: true, why: whys.filter(Boolean).at(-1), whys: s.why, failed: s.failed, briefs: s.prs, cars }] : [];
  });
}

export const closeoutFailingLine = (failing) =>
  failing.length ? `**Close-out briefs that failed:** ${failing.map((f) => `${NAMES[f.key] ?? f.key}: ✗ ${f.whys.join(', ')} on ${f.failed} of ${f.briefs}${f.failed === f.briefs ? ` (${FAILURES[f.why]}: it read no PR)` : ''}`).join(' · ')}. A failed brief is attempted, never read; its cost is in the cost line.` : null;

const known = (s, v, f = (x) => x) => (s.lost && s.lost === s.judged ? 'not recovered' : `${f(v)}${s.lost ? ` + ${s.lost} not recovered` : ''}`);

// Never added into the per-car figures: a train-level review reads commits no car's review read.
export function trainSection(store) {
  const train = store?.train;
  const head = `### Train-level reviews${train ? `: #${train}` : ''}`;
  const runs = withOthers(store ?? { runs: [] }).runs;
  if (!runs.length) {
    return [head, '', `**None recorded${train ? ` for #${train}` : ''} on this machine.** A train-level review is recorded by the script that runs it (\`codex-train.mjs --train ${train ?? '<N>'}\`, \`deepseek-train.mjs --train ${train ?? '<N>'}\`, \`claude-train.mjs --train ${train ?? '<N>'}\`), in \`${storeFile(train ?? 0).replace(os.homedir(), '~')}\`. Nothing is added into the per-car figures above either way.`].join('\n');
  }
  const twice = (r) => runs.filter((x) => x.reviewer === r.reviewer).length > 1;
  const label = (r) => `${NAMES[r.reviewer] ?? r.reviewer} (${[r.model, r.effort].filter(Boolean).join(', ') || 'model not recorded'})${twice(r) ? `, ${utcMinute(r.runAt) ?? String(r.runAt)}` : ''}`;
  const stats = runs.map((r) => runStats(r));
  const failedLine = closeoutFailingLine(closeoutFailing(store));
  const line = (name, f) => `| ${name} | ${stats.map((s, i) => f(s, runs[i])).join(' | ')} |`;
  const rows = runs.flatMap((r) => (r.findings ?? []).map((f) => ({ ...f, reviewer: r.reviewer })));
  const verdictOf = (f) => (f.verdict === 'unrecovered' ? 'not recovered' : f.verdict ?? 'pending');
  return [
    head,
    '',
    `_A train-level review reads every PR of the train at its merge commit, at the train's end state, after every car's own review. **Its figures are not added into the per-car table above**: no car's review read those commits, and the two answer different questions ([why](${TRAIN_LEVEL_DOC})). Verdicts: \`node rational-trains/quality/train-reviews.mjs --train ${train} --verdict C1=real:what was done\`._`,
    '',
    ...(failedLine ? [failedLine, ''] : []),
    `| | ${runs.map(label).join(' | ')} |`,
    `|---|${runs.map(() => '---').join('|')}|`,
    line('PRs read', (s, r) => `${s.read}${s.failed ? ` of ${s.prs} (✗ ${s.why.join(', ')} on ${s.failed})` : ''}${r.to ? ` at \`${r.to.slice(0, 7)}\`` : ''}`),
    line('how it read', (s, r) => readsWith(r)),
    line('findings kept', (s) => s.kept),
    line('verified real', (s) => known(s, s.real, (v) => `**${v}**`)),
    line('real P0/P1', (s) => known(s, s.realCritical)),
    line('false', (s) => known(s, s.false)),
    line('precision (real ÷ real + false)', (s) => known(s, pct(s.real, s.false))),
    line('unique real P1 / P2 (no other train-level reviewer at the place)', (s) => known(s, `${s.uniqueP1} / ${s.uniqueP2}`)),
    line('design or a test to add', (s) => known(s, s.design)),
    line('not verified yet', (s) => known(s, s.pending)),
    line('critical claims the gate could not check', (s) => s.uncheckable),
    line('found the same place as another', (s) => s.both),
    line('changed files read', (s) => `${s.changedRead ?? '?'}/${s.changedFiles ?? '?'}`),
    line('review time, summed (PRs run side by side)', (s) => minSec(s.seconds)),
    line('cost', (s, r) => `${!s.costUnknown ? money2(s.costUsd) : s.costUnknown === s.prs ? `unknown for all ${s.prs} PRs` : `${money2(s.costKnown)} + ${s.costUnknown} unknown`} (${billingNote(byBilling((r.prs ?? []).map((p) => ({ billing: p.billing ?? BILLING[r.reviewer], usd: p.costUsd }))), money2) || BILLING[r.reviewer]})`),
    line('priced at', (s) => windows(s.pricedAt)),
    '',
    ...(rows.length
      ? ['| # | PR | model | sev | finding | where | verdict |', '|---|---|---|---|---|---|---|', ...rows.map((f) => `| ${f.id}${f.also.length ? ` = ${f.also.join(', ')}` : ''} | ${f.pr == null ? 'the whole train' : `#${f.pr}`} | ${NAMES[f.reviewer] ?? f.reviewer} | ${f.severity} | ${inlineCode(scrubPosted(f.title))}${f.kind === 'dropped' ? ' (the gate could not check it)' : f.kind === 'stray' ? ' (a critical tag outside a finding)' : ''} | ${inlineCode(scrubPosted(f.where))} | ${verdictOf(f)}${f.note ? `: ${cell(scrubPosted(f.note))}` : ''} |`)]
      : ['No findings kept by any train-level reviewer.']),
  ].join('\n');
}

async function main() {
  const { values: a } = parseArgs({ options: { train: { type: 'string' }, verdict: { type: 'string', multiple: true, default: [] } } });
  const train = trainOf(a.train);
  const given = a.verdict.map(parseTrainVerdict);
  const store = given.length ? (await recordTrainVerdicts({ train, given })).store : readTrainReviews(train);
  process.stdout.write(`${trainSection(store)}\n`);
}

if (isMain(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`train-reviews: ${error.message}\n`);
    process.exit(1);
  });
}
