#!/usr/bin/env node
// Usage: node rational-trains/quality/gemini-runs.mjs [--days 3]  (every cloud Gemini review from Cloud Logging into gemini_runs)
// Idempotent: rows are keyed by execution. Laptop Gemini CLI runs never reach Cloud Logging: they show as a reconcile gap.
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';

import { record } from './record.mjs';
import { config } from '../lib/config.mjs';
import { journalRepo } from '../lib/files.mjs';
import { gcloudEnv } from '../lib/gcloud.mjs';
import { contextKey, provenanceOf } from '../lib/provenance.mjs';
import { SNAPSHOT_TABLE, snapshotRows } from '../lib/settings-digest.mjs';
import { settingsProblems } from '../lib/result-file.mjs';
import { isRelease } from '../lib/release.mjs';
import { carColumn } from '../lib/car-issue.mjs';
import { isMain } from '../cloud-reviewer/lib/main.mjs';

const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);

/** The version of the image that ran the review, from its verdict; null where it names none, never the collector's. @param {{ rt_version?: unknown } | null | undefined} payload @returns {string | null} */
export const runVersion = (payload) => (isRelease(payload?.rt_version) ? payload.rt_version : null);

/** The image's settings as its verdict logged them, under its own digest; none without both, or with an entry of another shape. @param {Record<string, any> | null | undefined} payload @param {string} recordedAt */
export function runSnapshot(payload, recordedAt) {
  const digest = provenanceOf(payload).settings_digest;
  if (!digest || !Array.isArray(payload?.settings) || !payload.settings.length || settingsProblems(payload.settings).length) return [];
  return snapshotRows(payload.settings, digest, { recordedAt });
}

export function runRow({ execution, payload, finishedAt, recordedAt = new Date().toISOString(), source = 'cloud-logging' }) {
  if (!execution || !payload || payload.kind !== 'gemini-review') return null;
  const t = payload.tokens ?? {};
  // Refused before Gemini started (no tokens, no request): billed nothing, so 0.
  // A request that went out and came back with no usage may have been billed: unknown, never 0.
  const called = payload.tokens != null || payload.requestSent === true;
  return {
    execution,
    recorded_at: recordedAt,
    source,
    finished_at: finishedAt ?? recordedAt,
    pr: n(String(payload.prLine ?? '').match(/^PR #(\d+)/)?.[1]) ?? n(payload.pr),
    head: payload.head ?? null,
    model: payload.model ?? null,
    gate: payload.gate == null ? null : String(payload.gate).slice(0, 200),
    attempts: n(payload.attempts) ?? 1,
    input_tokens: n(t.input),
    cached_tokens: n(t.cached),
    output_tokens: n(t.output),
    cost_usd: n(payload.costUsd) ?? (called ? null : 0),
    seconds: n(payload.seconds),
    ...carColumn(payload.carIssue),
  };
}

/** Must exceed the job's task limit (30 minutes, deploy.sh). */
export const START_LEAD_MS = 60 * 60_000;

const EXECUTION_LABEL = 'run.googleapis.com/execution_name';

function logEntries(run, kind, since) {
  const filter = `resource.type="cloud_run_job" AND resource.labels.job_name="gemini-reviewer" AND jsonPayload.kind="${kind}" AND timestamp>="${since}"`;
  const out = run('gcloud', ['logging', 'read', filter, '--project', config().project, '--limit', '1000', '--format=json'], { encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024, env: gcloudEnv() });
  return JSON.parse(out || '[]');
}

/** `owner/name[@install] PR 7 ...` (cloud-run.mjs executionLabel); the first deployment's labels start with `PR`. @param {unknown} label */
export const labelRepo = (label) => String(label ?? '').match(/^([A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+(?:@[0-9a-f]{8})?) PR /)?.[1] ?? null;

// The stamp in its label, which names the install (#725), else its start line's `repo`.
export function repoByExecution(entries) {
  const repos = new Map();
  for (const e of entries) {
    const execution = e.labels?.[EXECUTION_LABEL];
    const repo = e.jsonPayload?.kind === 'gemini-review-start' ? labelRepo(e.jsonPayload.label) || e.jsonPayload.repo : null;
    if (execution && typeof repo === 'string' && repo) repos.set(execution, repo);
  }
  return repos;
}

/** The job serves every deployment; a run naming no repository ran on the job's own REPO, the first deployment's. @param {string | null | undefined} repo  the run's stamp, from repoByExecution @param {{ deployment: string | null, repo: string, installId?: string | null }} cfg */
export const ownRun = (repo, cfg) => (repo ? repo === journalRepo(cfg.repo, cfg.installId ?? null) : !cfg.deployment);

/** Each run's row with the version, provenance and settings of the image that ran it. @returns {{ row: Record<string, unknown>, version: string | null, provenance: import('../lib/provenance.mjs').Provenance, snapshot: Record<string, unknown>[] }[]} */
export function readRuns({ since, run = execFileSync, cfg = config() }) {
  const entries = logEntries(run, 'gemini-review', since);
  const startsSince = new Date(new Date(since).getTime() - START_LEAD_MS).toISOString();
  const repos = repoByExecution(logEntries(run, 'gemini-review-start', startsSince));
  return entries
    .filter((e) => ownRun(repos.get(e.labels?.[EXECUTION_LABEL]), cfg))
    .map((e) => ({ row: runRow({ execution: e.labels?.[EXECUTION_LABEL], payload: e.jsonPayload, finishedAt: e.timestamp }), version: runVersion(e.jsonPayload), provenance: provenanceOf(e.jsonPayload), snapshot: runSnapshot(e.jsonPayload, e.timestamp ?? new Date().toISOString()) }))
    .filter((r) => r.row);
}

/**
 * One group per producer context: a legacy payload's missing fields go as NULL, never the collector's (#939).
 * @param {{ row: Record<string, unknown>, version: string | null, provenance?: import('../lib/provenance.mjs').Provenance, snapshot?: Record<string, unknown>[] }[]} runs
 */
function byProducer(runs) {
  /** @type {Map<string, { version: string | null, provenance: import('../lib/provenance.mjs').Provenance, rows: Record<string, unknown>[], snapshot: Map<string, Record<string, unknown>> }>} */
  const groups = new Map();
  for (const { row, version, provenance = provenanceOf(null), snapshot = [] } of runs) {
    const key = contextKey(version, provenance);
    const group = groups.get(key) ?? { version, provenance, rows: [], snapshot: new Map() };
    group.rows.push(row);
    for (const s of snapshot) group.snapshot.set(String(s.key), s);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** Writes the last `days` days of runs. Never throws: resolves to how many, or why not. */
export async function syncGeminiRuns({ days = 3, now = new Date(), readImpl = readRuns, recordImpl = record, cloud = () => config().cloud } = {}) {
  try {
    if (!cloud()) return { ok: true, runs: 0, off: true };
    const since = new Date(now.getTime() - days * 86_400_000).toISOString();
    const runs = readImpl({ since });
    for (const { version, provenance, rows, snapshot } of byProducer(runs)) {
      // record() never throws; a refused write must not read as a sync.
      const wrote = await recordImpl({ gemini_runs: rows }, { version, provenance });
      if (wrote && wrote.ok === false) throw new Error(`gemini_runs not written (${wrote.error ?? 'refused'})`);
      // A snapshot not written warns, as record() does, and never fails the sync of the runs.
      if (snapshot.size) await recordImpl({ [SNAPSHOT_TABLE]: [...snapshot.values()] }, { version, provenance });
    }
    return { ok: true, runs: runs.length };
  } catch (error) {
    const reason = String(error?.message ?? error).split('\n')[0].slice(0, 200);
    process.stderr.write(`== gemini runs: not synced (${reason}); nothing else is affected\n`);
    return { ok: false, error: reason };
  }
}

if (isMain(import.meta.url)) {
  const { values: a } = parseArgs({ options: { days: { type: 'string', default: '3' } } });
  const r = await syncGeminiRuns({ days: Number(a.days) || 3 });
  if (r.ok) process.stdout.write(r.off ? '== gemini runs: none, Google Cloud is off (RT_GCP_PROJECT=none)\n' : `== gemini runs: ${r.runs} from the last ${Number(a.days) || 3} days\n`);
  process.exitCode = r.ok ? 0 : 1;
}
