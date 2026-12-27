#!/usr/bin/env node
// @ts-check
//   node quality/bench/report.mjs [--set RTB-1]
import { parseArgs } from 'node:util';

import { isMain, runMain } from '../../lib/main.mjs';
import { bqMs } from '../../lib/time.mjs';
import { gcloudToken, JournalMissing, ofRepo, readOnlyQuery } from '../journal.mjs';

export const NONE = 'no RTB run in the journal';

const runsSql = () =>
  `SELECT arm, run_id, model, effort, rt_version, resolved, regressions, abstained, cost_usd, resolved_rate, last_row_at
FROM \`{{project}}.{{dataset}}.v_benchmark\` WHERE ${ofRepo()} AND set_name = @set`;

const num = (/** @type {unknown} */ v) => (v == null ? null : Number(v));
const sum = (/** @type {any[]} */ rows, /** @type {string} */ k) => rows.reduce((n, r) => n + (num(r[k]) ?? 0), 0);
const signed = (/** @type {number} */ x) => `${x < 0 ? '-' : '+'}${Math.abs(x).toFixed(1)}`;

/** Mean and sample standard deviation over the arm's runs, as SWE-rebench publishes its own. @param {any[]} runs */
function armFigures(runs) {
  const rates = runs.map((r) => 100 * Number(r.resolved_rate));
  const mean = rates.reduce((a, b) => a + b, 0) / rates.length;
  const sd = rates.length > 1 ? Math.sqrt(rates.reduce((a, x) => a + (x - mean) ** 2, 0) / (rates.length - 1)) : null;
  const resolved = sum(runs, 'resolved');
  const cost = runs.some((r) => r.cost_usd == null) ? null : sum(runs, 'cost_usd');
  return { runs: runs.length, mean, sd, regressions: sum(runs, 'regressions'), abstained: sum(runs, 'abstained'), perResolved: cost == null || !resolved ? null : cost / resolved };
}

/** One measurement: a set on one RT version, model and effort, every arm's runs. @param {string} set @param {any[]} runs */
function rtbLine(set, runs) {
  const { rt_version: version, model, effort } = runs[0];
  const arms = [...new Set(runs.map((r) => String(r.arm)))].sort().map((arm) => [arm, armFigures(runs.filter((r) => r.arm === arm))]);
  const each = (/** @type {(f: ReturnType<typeof armFigures>) => string} */ fn) => arms.map(([arm, f]) => `${arm} ${fn(/** @type {any} */ (f))}`).join(', ');
  const by = Object.fromEntries(arms);
  return [
    `${set} on RT ${version ?? 'unknown'} with ${model} (${effort ?? 'no effort'}): ${each((f) => `${f.mean.toFixed(1)}%${f.sd == null ? '' : ` ±${f.sd.toFixed(1)}`} (${f.runs} run${f.runs === 1 ? '' : 's'})`)}`,
    by.A && by.B ? ` (B−A ${signed(by.B.mean - by.A.mean)} pp)` : '',
    `; regressions ${each((f) => String(f.regressions))}; abstained ${each((f) => String(f.abstained))}; $ per resolved task ${each((f) => (f.perResolved == null ? 'unknown' : f.perResolved.toFixed(2)))}`,
  ].join('');
}

/** The latest measurement's line and the one before it, or NONE. @param {string} set @param {any[]} rows v_benchmark's rows of the set */
function rtbReport(set, rows) {
  /** @type {Map<string, any[]>} */
  const groups = new Map();
  for (const r of rows) {
    const key = JSON.stringify([r.rt_version, r.model, r.effort]);
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const last = (/** @type {any[]} */ g) => Math.max(...g.map((r) => bqMs(r.last_row_at) ?? 0));
  const ordered = [...groups.values()].sort((a, b) => last(b) - last(a));
  if (!ordered.length) return NONE;
  return [rtbLine(set, ordered[0]), `previous: ${ordered[1] ? rtbLine(set, ordered[1]) : 'none'}`].join('\n');
}

/** From the write store: benchmark_runs is never pulled (NOT_PULLED, #1339). @param {{ set?: string, read?: typeof readOnlyQuery }} [o] */
export async function readReport({ set = 'RTB-1', read = readOnlyQuery } = {}) {
  try {
    return rtbReport(set, await read(runsSql(), { token: gcloudToken(), from: 'write', params: { set } }));
  } catch (e) {
    if (e instanceof JournalMissing) return NONE;
    throw e;
  }
}

async function main() {
  const { values: a } = parseArgs({ options: { set: { type: 'string', default: 'RTB-1' } } });
  process.stdout.write(`${await readReport({ set: a.set })}\n`);
}

if (isMain(import.meta.url)) runMain('rtb-report', main, { what: 'no RTB line read' });
