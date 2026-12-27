#!/usr/bin/env node
// Usage: node rational-trains/quality/write-sweep-run.mjs --run <folder> --branch B --commit C --label L --target local
//   --verdict V --status <exit> --build-seconds N --provision-seconds N --wall-seconds N --report <url> < findings.json
// Never changes the sweep's verdict: a failed write is one warning, exit 0.
import fs from 'node:fs';
import { parseArgs } from 'node:util';

import { record } from './record.mjs';
import { billedCost, perMinute } from '../ci/build-times.mjs';
import { region } from '../lib/config.mjs';
import { isMain } from '../lib/main.mjs';

/** The machine cloudbuild-sweep.yaml and cloudbuild-e2e.yaml ask for. */
const MACHINE = 'E2_HIGHCPU_8';

export const startedOf = (run) => {
  const m = String(run ?? '').match(/^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})Z_/);
  return m ? `${m[1]}T${m[2]}:${m[3]}:${m[4]}Z` : null;
};

// The wrapper's verdict wins: verdict.mjs may call a findings.json that says PASSED NO-REPORT.
export const rowVerdict = (verdict, findings) => (typeof verdict === 'string' && verdict.trim() ? verdict.trim() : findings?.verdict ?? 'NO-REPORT');

const int = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));

/** The price as a NUMERIC string: run time plus the billed wait for a machine. */
const costOf = (buildSeconds, provisionSeconds, perMinute) => {
  const usd = billedCost(buildSeconds, provisionSeconds, perMinute);
  return usd == null ? null : usd.toFixed(3);
};

// A table without provision_seconds refuses the row: it goes once more without that column. Never throws.
export async function recordRun(table, row, { recordImpl = record, warn = () => {} } = {}) {
  const quiet = { warn: () => {} };
  let r = await recordImpl({ [table]: [row] }, quiet);
  if (!r.ok && /no such field/i.test(String(r.error ?? '')) && 'provision_seconds' in row) {
    const { provision_seconds: _late, ...older } = row;
    r = await recordImpl({ [table]: [older] }, quiet);
    if (r.ok) return { ...r, schemaBehind: `${table} has no provision_seconds yet (bash rational-trains/quality/setup.sh --tables adds it): the row went without it` };
  }
  if (!r.ok) warn(`not written (${r.error}); nothing else is affected`);
  return r;
}

/** In the order the tables have these columns. */
export const timeColumns = (buildSeconds, provisionSeconds, wallSeconds) => ({
  build_seconds: int(buildSeconds),
  provision_seconds: int(provisionSeconds),
  wall_seconds: int(wallSeconds),
  cost_usd: costOf(buildSeconds, provisionSeconds, perMinute(MACHINE, region())),
});

export function runArgs(argv = process.argv.slice(2)) {
  const { values: a } = parseArgs({ args: argv, options: Object.fromEntries(['run', 'verdict', 'branch', 'commit', 'label', 'target', 'status', 'build-seconds', 'provision-seconds', 'wall-seconds', 'report'].map((k) => [k, { type: 'string' }])) });
  let findings = null;
  try {
    findings = JSON.parse(fs.readFileSync(0, 'utf8'));
  } catch {
    // No findings arrived: the row says NO-REPORT.
  }
  return { findings, verdict: a.verdict, run: a.run, branch: a.branch, commit: a.commit, label: a.label, target: a.target, status: a.status, buildSeconds: a['build-seconds'], provisionSeconds: a['provision-seconds'], wallSeconds: a['wall-seconds'], report: a.report };
}

export function sweepRunRow({ findings = null, verdict = null, run, branch = null, commit = null, label = null, target = null, status = null, buildSeconds = null, provisionSeconds = null, wallSeconds = null, report = null, recordedAt = new Date().toISOString() }) {
  const billed = int(buildSeconds);
  return {
    run_id: run,
    recorded_at: recordedAt,
    started_at: startedOf(run),
    branch,
    commit,
    label,
    target,
    verdict: rowVerdict(verdict, findings),
    p1: findings ? int(findings.P1) : null,
    p2: findings ? int(findings.P2) : null,
    p3: findings ? int(findings.P3) : null,
    profiles: findings?.profiles?.join(',') ?? null,
    pages: findings?.pages?.join(',') ?? null,
    exit_code: int(status),
    ...timeColumns(billed, provisionSeconds, wallSeconds),
    report_url: findings ? report : null,
  };
}

if (isMain(import.meta.url)) {
  const args = runArgs();
  const row = sweepRunRow(args);
  const r = await recordRun('sweep_runs', row, { warn: (line) => process.stderr.write(`== quality data: ${line}\n`) });
  if (r.schemaBehind) console.log(`== quality data: ${r.schemaBehind}`);
  console.log(`== quality data: sweep ${args.run}: ${r.ok ? `${r.written.sweep_runs ?? 0} row written` : 'not written'}${row.cost_usd ? ` ($${row.cost_usd})` : ''}`);
}
