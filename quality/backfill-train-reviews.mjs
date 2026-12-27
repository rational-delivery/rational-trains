#!/usr/bin/env node
// Usage: node rational-trains/quality/backfill-train-reviews.mjs [--trains 702,972] [--dry-run]
// The data file is the record, never an issue's text: a verdict nobody wrote down is null there, written NOT RECOVERED.
// A run the store holds keeps its train_run_at (its recorded_at), so review_runs_latest folds the rewrite into it.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { record, recordLate } from './record.mjs';
import { LETTER, mergeTrainReviews, storeFile, trainRows } from './train-reviews.mjs';
import { isMain } from '../lib/main.mjs';

const here = path.dirname(new URL(import.meta.url).pathname);
const DATA = path.join(here, 'backfill', 'close-out-verdicts-986.json');
const VERDICTS = new Set(['real', 'false', 'design', 'test', 'unchecked']);

export function readData(file = DATA) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const problems = [];
  for (const t of data.trains ?? []) {
    if (!t.codexRan && t.runs?.length) problems.push(`#${t.train}: runs listed for a close-out with no Codex run`);
    for (const r of t.runs ?? []) {
      const at = r.run ?? r.runAt;
      if (!Number.isFinite(Date.parse(at ?? ''))) problems.push(`#${t.train}: a run with no time`);
      for (const p of r.prs ?? []) {
        const n = (r.findings ?? []).filter((f) => f.pr === p.pr).length;
        if (n !== p.kept) problems.push(`#${t.train} ${at}: PR #${p.pr} kept ${p.kept}, ${n} findings listed`);
        if (!/^[0-9a-f]{40}$/.test(p.head ?? '')) problems.push(`#${t.train}: PR #${p.pr} has no merge commit`);
      }
      for (const f of r.findings ?? []) {
        if (!(r.prs ?? []).some((p) => p.pr === f.pr)) problems.push(`#${t.train}: a finding on PR #${f.pr}, which the run did not read`);
        if (f.verdict == null ? !f.why : !VERDICTS.has(f.verdict)) problems.push(`#${t.train}: PR #${f.pr} "${String(f.title).slice(0, 40)}": verdict ${f.verdict ?? 'null with no why'}`);
        if (!/^P[0-3]$/.test(f.severity ?? '')) problems.push(`#${t.train}: PR #${f.pr}: severity ${f.severity}`);
      }
    }
  }
  if (problems.length) throw new Error(`the data file does not hold together:\n  ${problems.join('\n  ')}`);
  return data;
}

// Ids C1.. run on across the train's runs, in PR order, as the close-out issue posted them.
export function trainStore(t) {
  let n = 0;
  const runs = (t.runs ?? []).map((r) => {
    const heads = new Map((r.prs ?? []).map((p) => [p.pr, p.head]));
    const findings = [...(r.findings ?? [])]
      .map((f, i) => ({ f, i }))
      .sort((a, b) => a.f.pr - b.f.pr || a.i - b.i)
      .map(({ f }) => ({
        id: `${LETTER.codex}${(n += 1)}`,
        pr: f.pr,
        head: heads.get(f.pr),
        kind: 'kept',
        severity: f.severity,
        title: f.title,
        where: f.where,
        verdict: f.verdict ?? 'unrecovered',
        note: [f.note, f.triageSeverity && f.triageSeverity !== f.severity ? `triage: ${f.triageSeverity}` : null].filter(Boolean).join('; '),
        also: [],
      }));
    return {
      reviewer: 'codex',
      runAt: new Date(r.run ?? r.runAt).toISOString(),
      source: 'train-backfill',
      model: r.model,
      effort: r.effort,
      to: null,
      prs: (r.prs ?? []).map((p) => ({ pr: p.pr, head: p.head, title: '', gate: p.gate, dropped: p.dropped, changedRead: p.changedRead, changedFiles: p.changedFiles, seconds: p.seconds, costUsd: p.costUsd, tokens: p.tokens })),
      findings,
    };
  });
  return { train: t.train, runs };
}

export function trainLine(store) {
  const findings = store.runs.flatMap((r) => r.findings);
  const count = (v) => findings.filter((f) => f.verdict === v).length;
  const rows = trainRows(store).review_runs;
  return `#${store.train}: ${store.runs.length} run${store.runs.length === 1 ? '' : 's'}, ${rows.length} PR rows, ${findings.length} findings: ${count('real')} real, ${count('false')} false, ${count('design') + count('test')} design or test, ${count('unchecked')} unchecked, ${count('unrecovered')} not recovered`;
}

// Merged into the local record first, so BigQuery and the record agree; a failed merge writes the data file's runs alone.
export async function backfillTrain(store, { file = storeFile(store.train), recordImpl = record, warn = (line) => console.log(line) } = {}) {
  let merged = null;
  try {
    merged = mergeTrainReviews(store, { file });
  } catch (error) {
    warn(`WARN  #${store.train}: its record was not merged (${String(error?.message ?? error).slice(0, 160)}): the data file's runs are written alone`);
  }
  // #1598: the findings carry finding_key, which a journal before setup.sh --tables lacks.
  const written = await recordLate(merged?.rows ?? trainRows(store), { what: `train #${store.train}'s rows`, recordImpl });
  return { written, merged: Boolean(merged), runs: merged?.store.runs.length ?? store.runs.length };
}

async function main() {
  const { values: a } = parseArgs({ options: { trains: { type: 'string' }, 'dry-run': { type: 'boolean', default: false } } });
  const only = a.trains ? new Set(a.trains.split(',').map((x) => Number(x.trim()))) : null;
  const data = readData();
  for (const t of data.trains) {
    if (only && !only.has(t.train)) continue;
    if (!t.runs.length) {
      console.log(`#${t.train}: no Codex run at its close-out (${String(t.notes ?? '').slice(0, 120)}…): nothing to write`);
      continue;
    }
    const store = trainStore(t);
    if (a['dry-run']) {
      console.log(`DRY   ${trainLine(store)}`);
      continue;
    }
    const { written, merged, runs } = await backfillTrain(store);
    const others = runs - store.runs.length;
    console.log(`${written.ok ? 'OK  ' : 'FAIL'}  ${trainLine(store)}${written.ok ? '' : ` (${written.error})`}${merged ? `; merged into ${storeFile(t.train)}${others ? `, with its ${others} later run${others === 1 ? '' : 's'}` : ''}` : ''}`);
    if (!written.ok) process.exitCode = 1;
  }
}

if (isMain(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`backfill-train-reviews: ${error.message}\n`);
    process.exit(1);
  });
}
