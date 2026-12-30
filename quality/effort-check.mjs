#!/usr/bin/env node
// Each car's developer effort: cars_latest's `served`, the older `before`, and the subagent transcripts' `log`. It reads
// through readOnlyQuery(), so a SQLite journal that is not there stays not there (#2110).
//   node rational-trains/quality/effort-check.mjs [--json]
// Verdicts: agrees, differs, no log, mixed log, not served (no row written while the PR was open carries one). Only levels are printed.
import { parseArgs } from 'node:util';

import { JournalMissing, ofRepo, readOnlyQuery, readToken } from './journal.mjs';
import { developerRuns, onlyValue, TRANSCRIPT_REPAIR } from './sessions.mjs';
import { isMain } from '../lib/main.mjs';
import { bqMs } from '../lib/time.mjs';

/** NaN for none, so an unreadable row sorts nowhere in particular. */
const msOf = (v) => bqMs(v) ?? NaN;

/** cars_latest's own condition: an open PR's row, or a repair from the transcript after the merge (#2863). */
const isServed = (r) => r.merged_at == null || r.merged_at === '' || r.source === TRANSCRIPT_REPAIR;

/** @param {Array<{pr, car_issue, recorded_at, merged_at, developer_effort, developer_effort_turns, source?}>} rows */
export function readings(rows) {
  const byPr = new Map();
// By time, never as text: the REST answer gives a TIMESTAMP as E-notation epoch seconds (`1.76000000123E9`).
  const sorted = [...rows].sort((a, b) => msOf(a.recorded_at) - msOf(b.recorded_at));
  for (const r of sorted) {
    const pr = Number(r.pr);
    if (!byPr.has(pr)) byPr.set(pr, { pr, car: null, served: null, before: null, read: null, kept: null });
    const p = byPr.get(pr);
    const open = isServed(r);
    if (r.car_issue != null) p.car = Number(r.car_issue);
    if (r.developer_effort != null) p.before = r.developer_effort;
// Must match cars_latest: the newest open (or repaired) row that read a transcript, its null included; else the newest open value.
    if (open && r.developer_effort_turns != null) p.read = { effort: r.developer_effort ?? null };
    if (open && r.developer_effort != null) p.kept = r.developer_effort;
  }
  for (const p of byPr.values()) {
    p.served = p.read ? p.read.effort : p.kept;
    delete p.read;
    delete p.kept;
  }
  return [...byPr.values()].filter((p) => p.before != null || p.served != null).sort((a, b) => a.pr - b.pr);
}

export function compare(list, runs) {
  return list.map((p) => {
    const run = p.car == null ? null : runs.get(p.car);
    const log = run ? onlyValue(run.efforts) : null;
    const verdict = p.served == null ? 'not served' : !run || !Object.keys(run.efforts).length ? 'no log' : log == null ? 'mixed log' : log === p.served ? 'agrees' : 'differs';
    return { ...p, log, logTurns: run?.efforts ?? null, verdict };
  });
}

if (isMain(import.meta.url)) {
  const { values: a } = parseArgs({ options: { json: { type: 'boolean', default: false } } });
  (a.json ? console.error : console.log)("effort-check: reads only (the journal's cars rows and this machine's session logs); writes nothing");
  let rows;
  try {
    rows = await readOnlyQuery(
// This deployment's cars alone: the raw table, the first deployment's rows without a repo.
      `SELECT pr, car_issue, recorded_at, merged_at, developer_effort, developer_effort_turns, source FROM \`{{project}}.{{dataset}}.cars\` WHERE (developer_effort IS NOT NULL OR developer_effort_turns IS NOT NULL) AND ${ofRepo(null, { raw: true })}`,
      { token: readToken() },
    );
  } catch (error) {
    if (!(error instanceof JournalMissing)) throw error;
    console.log(`effort-check: ${error.message}`);
    process.exit(0);
  }
  const out = compare(readings(rows), developerRuns());
  if (a.json) console.log(JSON.stringify(out, null, 1));
  else {
    console.log('PR\tcar\tserved\tbefore\tlog\tverdict');
    for (const r of out) console.log([r.pr, r.car ?? '-', r.served ?? 'no effort data', r.before ?? '-', r.log ?? (r.logTurns ? JSON.stringify(r.logTurns) : '-'), r.verdict].join('\t'));
    const count = (v) => out.filter((r) => r.verdict === v).length;
    console.log(`\n${out.length} PRs: ${count('agrees')} agree with their logs, ${count('differs')} differ, ${count('mixed log')} mixed log, ${count('no log')} no log, ${count('not served')} not served; ${out.filter((r) => r.before !== r.served).length} served differently than before #1046`);
  }
}
