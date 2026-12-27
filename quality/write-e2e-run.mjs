#!/usr/bin/env node
// Usage: node rational-trains/quality/write-e2e-run.mjs --run <folder> --branch B --commit C --label L --target local
//   --verdict V --status <exit> --build-seconds N --provision-seconds N --wall-seconds N --report <url> < findings.json
// Never changes the run's verdict: a failed write is one warning, exit 0.

import { recordRun, rowVerdict, runArgs, startedOf, timeColumns } from './write-sweep-run.mjs';
import { isMain } from '../lib/main.mjs';

const int = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));

export function e2eRunRow({ findings = null, verdict = null, run, branch = null, commit = null, label = null, target = null, status = null, buildSeconds = null, provisionSeconds = null, wallSeconds = null, report = null, recordedAt = new Date().toISOString() }) {
  const billed = int(buildSeconds);
  const flows = findings?.flows ?? null;
  const failed = flows ? flows.filter((f) => f.status !== 'passed').map((f) => f.id) : null;
  return {
    run_id: run,
    recorded_at: recordedAt,
    started_at: startedOf(run),
    branch,
    commit,
    label,
    target,
    verdict: rowVerdict(verdict, findings),
    flows: flows ? flows.length : null,
    flows_passed: flows ? flows.length - failed.length : null,
    flows_failed: flows ? failed.length : null,
    failed: failed?.length ? failed.join(',') : null,
    p1: findings ? int(findings.P1) : null,
    p2: findings ? int(findings.P2) : null,
    p3: findings ? int(findings.P3) : null,
    leftovers: findings ? int(findings.leftovers) : null,
    stale_removed: findings ? int(findings.staleRemoved) : null,
    profile: findings?.profile ?? null,
    exit_code: int(status),
    ...timeColumns(billed, provisionSeconds, wallSeconds),
    report_url: findings ? report : null,
  };
}

export const tableMissing = (message) => /e2e_runs: 404|Not found: Table [^ ]*e2e_runs/i.test(String(message ?? ''));

export const warning = (message) =>
  tableMissing(message)
    ? "== quality data: the journal's e2e_runs is not there yet (bash rational-trains/quality/setup.sh creates it): this run was not recorded; nothing else is affected"
    : `== quality data: not written (${message}); nothing else is affected`;

if (isMain(import.meta.url)) {
  const args = runArgs();
  const row = e2eRunRow(args);
  // recordRun is quiet here: the warning below names setup.sh when the table is missing.
  const r = await recordRun('e2e_runs', row);
  if (!r.ok) process.stderr.write(`${warning(r.error)}\n`);
  if (r.schemaBehind) console.log(`== quality data: ${r.schemaBehind}`);
  if (r.ok) console.log(`== quality data: e2e ${args.run}: ${r.skipped ? 'not written (off)' : `${r.written.e2e_runs ?? 0} row written`}${row.cost_usd ? ` ($${row.cost_usd})` : ''}`);
}
