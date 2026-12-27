#!/usr/bin/env node
// @ts-check
// Usage: node rational-trains/quality/backfill/methodology-version.mjs [--dry-run | --apply] [--evidence <file.json>]
// Stamps methodology_version on review_runs and findings written before the stamp, only where the evidence file names
// the commits the reviewer ran from and its triage ran by (each entry: pr, head, reviewer, run for a train-level review,
// commit, triage_commit); every other row stays NULL. A dry run by default, which writes nothing anywhere. #798
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { methodologyVersionAt } from '../../lib/methodology.mjs';
import { provenanceOf } from '../../lib/provenance.mjs';
import { isMain } from '../../lib/main.mjs';
import { appendRows, gcloudToken, JournalMissing, ofRepo, readOnlyQuery } from '../journal.mjs';

/** @import { Provenance } from '../../lib/provenance.mjs' */
/** @typedef {Record<string, any>} Row */
/** @typedef {{ row: Row, repo: string | null, version: string | null, provenance: Provenance }} Planned */
/** @typedef {{ pr?: number | null, head: string, reviewer: string, run?: string | null, commit?: string, triage_commit?: string }} Evidence */
/** @typedef {(commit: string, triageCommit: string) => string | null} VersionAt */

const SCHEMA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'schema');
const PLANNING = new Set(['grill', 'review']);
const MINUTE_US = 60_000_000n;

/** @type {Map<string, { name: string, type: string, mode?: string }[]>} */
const schemas = new Map();
/** @param {string} table */
const fields = (table) => {
  if (!schemas.has(table)) schemas.set(table, JSON.parse(fs.readFileSync(path.join(SCHEMA, `${table}.json`), 'utf8')));
  return /** @type {{ name: string, type: string, mode?: string }[]} */ (schemas.get(table));
};

/** A stored moment in whole microseconds, exactly: BigQuery answers '1.7627E9', SQLite '1762700000.123'. @param {unknown} v @returns {bigint | null} */
export function micros(v) {
  if (v == null || v === '') return null;
  const s = String(v).trim();
  const m = /^(\d+)(?:\.(\d+))?(?:E([+-]?\d+))?$/i.exec(s);
  if (!m) {
    const ms = Date.parse(s);
    return Number.isFinite(ms) ? BigInt(ms) * 1000n : null;
  }
  const shift = Number(m[3] ?? 0) - (m[2]?.length ?? 0) + 6;
  const digits = BigInt(m[1] + (m[2] ?? ''));
  if (shift >= 0) return digits * 10n ** BigInt(shift);
  const unit = 10n ** BigInt(-shift);
  return (digits + unit / 2n) / unit;
}

/** @param {bigint} us */
export const isoOf = (us) => new Date(Number(us / 1000n)).toISOString().replace('Z', `${String(us % 1000n).padStart(3, '0')}Z`);

/** @param {string} table @param {string} scope */
const latestSql = (table, scope, by, where = '') => `SELECT * FROM (
  SELECT *, COALESCE(repo, '{{repo}}') AS repo_key,
    ROW_NUMBER() OVER (PARTITION BY COALESCE(repo, '{{repo}}'), ${by} ORDER BY recorded_at DESC) AS rn
  FROM \`{{project}}.{{dataset}}.${table}\`
  WHERE ${scope}
) WHERE rn = 1${where}`;

/** The newest row of each review and each finding, as review_runs_latest and findings_latest fold them, this installation's only. */
export const reviewsSql = (scope = ofRepo(null, { raw: true })) => latestSql('review_runs', scope, 'pr, head, reviewer, IF(round IS NULL, COALESCE(train_run_at, recorded_at), NULL)', ' AND methodology_version IS NULL');
export const findingsSql = (scope = ofRepo(null, { raw: true })) => latestSql('findings', scope, 'pr, head, finding_id, train_run_at');

/** review_runs_latest's run key: a train-level review's run, its recorded_at before #986. @param {Row} r */
const runOf = (r) => (r.round == null ? (micros(r.train_run_at) ?? micros(r.recorded_at)) : null);
/** @param {unknown} pr @param {unknown} head @param {unknown} reviewer @param {bigint | null} run */
const keyOf = (pr, head, reviewer, run) => [pr ?? '', head, reviewer, run ?? ''].join('\0');

/** @template T @param {T[]} list @param {(x: T) => string} by @returns {Map<string, T[]>} */
function grouped(list, by) {
  /** @type {Map<string, T[]>} */
  const out = new Map();
  for (const x of list) out.set(by(x), [...(out.get(by(x)) ?? []), x]);
  return out;
}

/**
 * The one entry naming a review, with both its commits, or why the review stays NULL: two entries are two provenances
 * for one run, and neither is taken (#846).
 * @param {Evidence[] | undefined} entries @returns {{ proof: Evidence & { commit: string, triage_commit: string } } | { why: string }}
 */
function provenOf(entries) {
  if (!entries?.length) return { why: 'no provenance' };
  if (entries.length > 1) return { why: `${entries.length} evidence entries name it, and one review has one provenance: none is taken` };
  const [e] = entries;
  return e.commit && e.triage_commit ? { proof: { ...e, commit: e.commit, triage_commit: e.triage_commit } } : { why: 'incomplete provenance: a commit and a triage_commit' };
}

/** A row as the journal answered it, as its writer takes it: exact moments, plain lists, no stamps or helpers. @param {string} table @param {Row} row */
function writable(table, row) {
  const { rn: _rn, repo_key: _key, repo: _repo, rt_version: _version, plugin_version: _plugin, node_version: _node, settings_digest: _digest, ...out } = row;
  for (const f of fields(table)) {
    if (!(f.name in out) || out[f.name] == null) continue;
    if (f.mode === 'REPEATED') out[f.name] = out[f.name].map((/** @type {any} */ c) => (c && typeof c === 'object' && 'v' in c ? c.v : c));
    else if (f.type === 'TIMESTAMP') out[f.name] = isoOf(/** @type {bigint} */ (micros(out[f.name])));
  }
  return out;
}

/**
 * What the backfill would write: each provable review's replacement and its active findings' at one moment just after
 * them, the same minute, so no date moves; every other review left NULL with its reason.
 * @param {{ reviews: Row[], findings: Row[], evidence?: Evidence[], versionAt?: VersionAt }} o
 */
export function planBackfill({ reviews, findings, evidence = [], versionAt = methodologyVersionAt }) {
  const proofs = grouped(evidence, (e) => keyOf(e.pr, e.head, e.reviewer, micros(e.run)));
  const byRun = grouped(findings, (f) => `${f.repo_key}\0${keyOf(f.pr, f.head, f.reviewer, micros(f.train_run_at))}`);
  /** @type {Map<string, string | null>} */
  const versions = new Map();
  /** @type {{ review_runs: Planned[], findings: Planned[] }} */
  const writes = { review_runs: [], findings: [] };
  /** @type {{ review: Row, version: string, findings: number }[]} */
  const stamped = [];
  /** @type {{ review: Row, why: string }[]} */
  const left = [];
  for (const r of reviews) {
    const proven = provenOf(proofs.get(keyOf(r.pr, r.head, r.reviewer, runOf(r))));
    const why = (/** @type {string} */ reason) => left.push({ review: r, why: reason });
    if (PLANNING.has(r.source)) { why('a planning review: the review method does not apply'); continue; }
    if ('why' in proven) { why(proven.why); continue; }
    const { proof } = proven;
    const pair = `${proof.commit}:${proof.triage_commit}`;
    if (!versions.has(pair)) versions.set(pair, versionAt(proof.commit, proof.triage_commit));
    const version = versions.get(pair);
    if (!version) { why(`the method at ${proof.commit.slice(0, 12)} (triage ${proof.triage_commit.slice(0, 12)}) is no pinned version's`); continue; }
    const since = /** @type {bigint} */ (micros(r.recorded_at));
    const run = runOf(r);
    const active = (byRun.get(`${r.repo_key}\0${keyOf(r.pr, r.head, r.reviewer, run)}`) ?? []).filter((f) => /** @type {bigint} */ (micros(f.recorded_at)) >= since);
    const at = [since, ...active.map((f) => /** @type {bigint} */ (micros(f.recorded_at)))].reduce((a, b) => (b > a ? b : a)) + 1000n;
    if (at / MINUTE_US !== since / MINUTE_US) { why('its date would move: no moment after its findings is in its own minute'); continue; }
    const stamps = { repo: r.repo ?? null, version: r.rt_version ?? null, provenance: provenanceOf(r) };
    const when = isoOf(at);
    writes.review_runs.push({ ...stamps, row: { ...writable('review_runs', r), methodology_version: version, recorded_at: when, ...(r.round == null ? { train_run_at: isoOf(/** @type {bigint} */ (run)) } : {}) } });
    for (const f of active) writes.findings.push({ repo: f.repo ?? null, version: f.rt_version ?? null, provenance: provenanceOf(f), row: { ...writable('findings', f), methodology_version: f.methodology_version ?? version, recorded_at: when } });
    stamped.push({ review: r, version, findings: active.length });
  }
  return { writes, stamped, left };
}

/** @typedef {(table: string, rows: Row[], stamps: { repo: string | null, version: string | null, provenance: Provenance }) => Promise<number>} Write */

/** Findings first: a review's replacement written alone would leave them older than it, so inactive. @param {ReturnType<typeof planBackfill>['writes']} writes @param {Write} write */
async function applyPlan(writes, write) {
  let n = 0;
  for (const table of /** @type {const} */ (['findings', 'review_runs'])) {
    /** @type {Map<string, { repo: string | null, version: string | null, provenance: Provenance, rows: Row[] }>} */
    const groups = new Map();
    for (const { row, repo, version, provenance } of writes[table]) {
      const key = JSON.stringify([repo, version, provenance]);
      if (!groups.has(key)) groups.set(key, { repo, version, provenance, rows: [] });
      groups.get(key)?.rows.push(row);
    }
    for (const g of groups.values()) n += await write(table, g.rows, { repo: g.repo, version: g.version, provenance: g.provenance });
  }
  return n;
}

/** @param {Row} r */
const named = (r) => `${r.pr == null ? `train #${r.train_issue ?? '?'}` : `PR #${r.pr}`} ${String(r.head).slice(0, 12)} ${r.reviewer}${r.round == null ? ` run ${isoOf(/** @type {bigint} */ (runOf(r)))}` : ` round ${r.round}`}`;

/**
 * @param {{ apply?: boolean, evidence?: Evidence[], read: (sql: string) => Promise<Row[]>, write: Write, versionAt?: VersionAt, out?: (line: string) => void }} o
 * @returns {Promise<number>} the exit code
 */
export async function runBackfill({ apply = false, evidence = [], read, write, versionAt, out = (line) => process.stdout.write(`${line}\n`) }) {
  let reviews;
  let findings;
  try {
    reviews = await read(reviewsSql());
    findings = await read(findingsSql());
  } catch (error) {
    const message = String(/** @type {any} */ (error)?.message ?? error);
    if (error instanceof JournalMissing) out(`methodology backfill: ${message}`);
    else if (/methodology_version/.test(message)) out('methodology backfill: the journal has no methodology_version column yet: the schema step (setup.sh --tables) comes first; nothing was read or changed');
    else throw error;
    return 1;
  }
  const plan = planBackfill({ reviews, findings, evidence, versionAt });
  for (const s of plan.stamped) out(`${apply ? 'stamp' : 'would stamp'} ${named(s.review)}: methodology ${s.version}, ${s.findings} active finding(s) carried`);
  const unproven = plan.left.filter((l) => l.why === 'no provenance').length;
  for (const l of plan.left) if (l.why !== 'no provenance') out(`leave NULL ${named(l.review)}: ${l.why}`);
  out(`methodology backfill: ${reviews.length} unstamped review(s); ${plan.stamped.length} provable, ${plan.left.length} left NULL (${unproven} with no provenance)${apply ? '' : '; a dry run: nothing written'}`);
  if (!apply) return 0;
  const n = await applyPlan(plan.writes, write);
  out(`methodology backfill: ${n} row(s) appended`);
  return 0;
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({ options: { 'dry-run': { type: 'boolean' }, apply: { type: 'boolean' }, evidence: { type: 'string' } } });
  if (values['dry-run'] && values.apply) {
    process.stderr.write('methodology backfill: --dry-run or --apply, not both\n');
    process.exit(2);
  }
  const evidence = values.evidence ? JSON.parse(fs.readFileSync(values.evidence, 'utf8')) : [];
  if (!Array.isArray(evidence)) throw new Error(`${values.evidence}: a list of { pr, head, reviewer, run, commit, triage_commit }`);
  const token = gcloudToken();
  process.exitCode = await runBackfill({
    apply: Boolean(values.apply),
    evidence,
    read: (sql) => readOnlyQuery(sql, { token, from: 'write' }),
    write: (table, rows, stamps) => appendRows(table, rows, { token, ...stamps }),
  });
}
