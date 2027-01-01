#!/usr/bin/env node
// Usage: node rational-trains/quality/backfill-reviews.mjs [--prs 478,480] [--dry-run]  (default: every PR with a car report)
// A car whose rebuilt totals differ from its posted report is NOT written, nor one whose findings do not add up (#1731).
import path from 'node:path';
import { parseArgs } from 'node:util';

import { buildCar, findingsOf, postedData, recordCar } from '../cloud-reviewer/car-report.mjs';
import { myReport } from '../cloud-reviewer/lib/report-comment.mjs';
import { loadRounds } from '../cloud-reviewer/lib/round-loader.mjs';
import { keyRounds } from '../cloud-reviewer/lib/finding-key.mjs';
import { REVIEWER_KEYS, findingRows, idParts, reviewRunRows } from './reviews.mjs';
import { isMain } from '../lib/main.mjs';
import { NAMES } from '../lib/reviewers.mjs';
import { readJson } from '../lib/files.mjs';
import { carIssueOf } from '../lib/car-issue.mjs';
import { viewOf } from '../cloud-reviewer/lib/pr-checkout.mjs';
import { productPorts, valueOf } from '../lib/code-host/hosts.mjs';

/** The most pull requests the default run looks at. */
const REPORTS_MOST = 500;

const FIELDS = [
  ['kept', 'kept'],
  ['real', 'verified_real'],
  ['false', 'verified_false'],
  ['seconds', 'seconds'],
];

export function totalsMismatch(rows, posted) {
  const out = [];
  for (const reviewer of REVIEWER_KEYS) {
    const mine = rows.filter((r) => r.reviewer === reviewer);
    // A report from before rounds were kept has the one round's numbers only.
    const one = posted?.[reviewer]?.ran ? { ...posted[reviewer], rounds: 1 } : null;
    const t = posted?.totals?.[reviewer] ?? one ?? { rounds: 0, kept: 0, real: 0, false: 0, seconds: 0, costUsd: 0 };
    const check = (name, got, want) => {
      if (got !== want) out.push(`${reviewer} ${name}: rows ${got}, posted ${want}`);
    };
    check('rounds', mine.length, t.rounds ?? (t.ran ? 1 : 0));
    for (const [from, to] of FIELDS) check(from, mine.reduce((s, r) => s + (r[to] ?? 0), 0), t[from] ?? 0);
    // In cents, as the report posts it: each row's cost is rounded to 0.001 on its own.
    const cents = (n) => (n == null ? null : Math.round(n * 100));
    check('cost', mine.every((r) => r.cost_usd != null) ? cents(mine.reduce((s, r) => s + Number(r.cost_usd), 0)) : null, cents(t.costUsd));
  }
  return out;
}


// A late Gemini review's findings (R1G1..) are written as late rows, so they are never added here.
export function recoverRound(round, { geminiAtHead = null, store = {} } = {}) {
  const found = [...(round.findings ?? [])];
  const have = new Set(found.map((f) => f.id));
  const verdictOf = (r) => {
    const v = store[r.id];
    return v && v.head === round.head && v.title === r.title && v.where === r.where ? { verdict: v.verdict, note: v.note ?? '' } : { verdict: 'pending', note: '' };
  };
  if (geminiAtHead?.head === round.head && round.gemini?.ran && !round.gemini?.late && !found.some((f) => f.model === 'Gemini')) {
    const own = findingsOf({ gemini: geminiAtHead });
    for (const r of own) {
      if (have.has(r.id)) continue;
      found.push({ ...r, ...verdictOf(r), also: r.also.filter((id) => own.some((x) => x.id === id)) });
      have.add(r.id);
    }
  }
  for (const [id, v] of Object.entries(store)) {
    const parts = idParts(id);
    if (!parts || id.startsWith('R') || have.has(id) || v?.head !== round.head) continue;
    if (!round[parts.reviewer]?.ran || round[parts.reviewer]?.late) continue;
    found.push({ id, model: NAMES[parts.reviewer], kind: parts.kind, severity: null, title: v.title, where: v.where, verdict: v.verdict, note: v.note ?? '', also: [] });
    have.add(id);
  }
  return found;
}

export function findingsMismatch(rows, posted) {
  const out = [];
  for (const reviewer of REVIEWER_KEYS) {
    const one = posted?.[reviewer]?.ran ? posted[reviewer] : null;
    const t = posted?.totals?.[reviewer] ?? one ?? { kept: 0, real: 0, false: 0 };
    const mine = rows.filter((r) => r.reviewer === reviewer);
    const check = (name, got, want) => {
      if (got !== want) out.push(`${reviewer} ${name} findings: rows ${got}, posted ${want}`);
    };
    check('kept', mine.filter((r) => r.kind === 'kept').length, t.kept ?? 0);
    check('real', mine.filter((r) => r.verdict === 'real').length, t.real ?? 0);
    check('false', mine.filter((r) => r.verdict === 'false').length, t.false ?? 0);
  }
  return out;
}

/**
 * One built car written whole or not at all: null once written (or, in a dry run, writable), else why not. Its review
 * rows written alone would stand newer than the journal's findings, which the views then read as gone (#1731).
 * @param {number} pr @param {any} car @param {any} posted
 * @param {{ head: string, dryRun?: boolean, gemini?: (head: string) => any, record?: typeof recordCar, log?: (line: string) => void, carIssue?: number | null }} o
 * @returns {Promise<string | null>}
 */
export async function backfillCar(pr, car, posted, { head, dryRun = false, gemini = (h) => readJson(path.join(car.files.dir, `gemini-${pr}-${h}.json`)), record = recordCar, log = console.log, carIssue = null }) {
  const rows = reviewRunRows({ pr, rounds: car.rounds, source: 'backfill' });
  const wrong = totalsMismatch(rows, posted);
  if (wrong.length) return wrong.join('; ');
  for (const round of car.rounds) round.findings = recoverRound(round, { geminiAtHead: gemini(round.head), store: car.store });
  // #1598: a recovered finding is keyed as the car report keys one; a saved key stays.
  keyRounds({ pr, rounds: car.rounds, head, at: new Date().toISOString() });
  const findings = findingRows({ pr, rounds: car.rounds, late: car.lateRows, source: 'backfill' });
  const lost = findingsMismatch(findings, posted);
  if (lost.length) return `its findings do not add up (an earlier round's are gone), so none of its rows is written: ${lost.join('; ')}`;
  log(`#${pr}: ${car.rounds.length} round(s), ${rows.length} review row(s), ${findings.length} finding row(s); the totals match the report`);
  if (dryRun) return null;
  const { written, synced } = await record(pr, car, { source: 'backfill', carIssue });
  return written.ok && synced.ok ? null : (written.error ?? synced.error);
}

/** One pull request's rebuilt rows, written; else why not. @param {number} pr @param {Required<Pick<Backfill, 'dryRun' | 'host' | 'buildImpl' | 'record' | 'log'>> & { loadRounds: NonNullable<Backfill['loadImpl']> }} o @returns {Promise<string | null>} */
async function backfillPr(pr, { dryRun, host, loadRounds, buildImpl, record, log }) {
  const posted = postedData(myReport(pr, host)?.body);
  if (!posted) return 'no car report';
  const view = viewOf(pr, ['headRefName', 'headRefOid'], host);
  const { refusal } = await loadRounds(pr);
  if (refusal) return refusal;
  // No recorded time: an old round has none, and the backfill does not invent one.
  const car = buildImpl({ pr, view, version: posted.version, at: null });
  return backfillCar(pr, car, posted, { head: view.headRefOid, dryRun, record, log, carIssue: carIssueOf({ branch: view.headRefName }) });
}

/** @typedef {{ prs?: number[], dryRun?: boolean, host?: import('../lib/code-host/port.mjs').CodeHost, loadImpl?: (pr: number) => Promise<{ refusal?: string | null }>, buildImpl?: (o: any) => any, record?: typeof recordCar, log?: (line: string) => void }} Backfill */

/** @param {Backfill} [o] prs: unset, every pull request with a car report @returns {Promise<{ wrote: number, skipped: string[] }>} */
export async function backfillReviews({ prs, dryRun = false, host = productPorts({ timeout: 120_000 }).codeHost, loadImpl = loadRounds, buildImpl = buildCar, record = recordCar, log = console.log } = {}) {
  const skipped = [];
  let wrote = 0;
  for (const pr of prs ?? valueOf(host.prsSaying('Car report', REPORTS_MOST))) {
    const why = await backfillPr(pr, { dryRun, host, loadRounds: loadImpl, buildImpl, record, log });
    if (why) skipped.push(`#${pr}: ${why}`);
    else wrote += 1;
  }
  log(`\n${dryRun ? 'dry run: ' : ''}${wrote} car(s) ${dryRun ? 'would be written' : 'written'}${skipped.length ? `; not written:\n  ${skipped.join('\n  ')}` : ''}`);
  return { wrote, skipped };
}

if (isMain(import.meta.url)) {
  const { values: a } = parseArgs({ options: { prs: { type: 'string' }, 'dry-run': { type: 'boolean', default: false } } });
  await backfillReviews({ prs: a.prs ? a.prs.split(',').map((n) => Number(n.trim())).filter(Boolean) : undefined, dryRun: a['dry-run'] });
}
