#!/usr/bin/env node
// @ts-check
// Pairs of product files changed together and the hot paths, as Markdown. Read-only telemetry, never a gate.
//   node rational-trains/quality/coupling.mjs [--train N] [--top 15]
import { parseArgs } from 'node:util';

import { gcloudToken, ofRepo, query } from './journal.mjs';
import { isMain } from '../lib/main.mjs';

const Q = '`{{project}}.{{dataset}}';
/** A cross-domain pair at this Jaccard and these co-changes goes to the Ambulance's decision list. */
export const AMBULANCE = Object.freeze({ jaccard: 0.5, cochanges: 4 });
const TIGHT_JACCARD = 0.8;

/** @param {unknown} train */
const trainNumber = (train) => {
  const n = Number(train);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`not a train issue: ${train}`);
  return n;
};
/** @param {unknown} train @param {boolean} [sqlite] */
const ofTrain = (train, sqlite = false) => {
  if (train == null) return '';
  const n = trainNumber(train);
  return sqlite ? ` AND ${n} IN (SELECT value FROM json_each(train_issues))` : ` AND ${n} IN UNNEST(train_issues)`;
};

/** @param {(filter: string) => string} text @param {unknown} train @returns {{ bigquery: string, sqlite: string }} */
const dialects = (text, train) => ({ bigquery: text(ofTrain(train)), sqlite: text(ofTrain(train, true)) });

export const pairsSql = ({ train = null } = {}) =>
  dialects(
    (filter) => `SELECT file_a, file_b, domain_a, domain_b, cross_domain, cochanges, cars_a, cars_b, jaccard
FROM ${Q}.v_cochange\` WHERE ${ofRepo()}${filter}
ORDER BY jaccard DESC, cochanges DESC, file_a, file_b`,
    train,
  );

export const hotSql = ({ train = null } = {}) =>
  dialects(
    (filter) => `SELECT path, trains, cars, additions, deletions
FROM ${Q}.v_hot_paths\` WHERE ${ofRepo()}${filter}
ORDER BY trains DESC, cars DESC, path`,
    train,
  );

/** @typedef {{ pairs: Record<string, any>[], hot: Record<string, any>[] }} Coupling */

/** @param {{ train?: unknown, token?: string, queryImpl?: typeof query }} [o] @returns {Promise<Coupling>} */
export async function readCoupling({ train = null, token, queryImpl = query } = {}) {
  const t = token ?? gcloudToken();
  const [pairs, hot] = await Promise.all([queryImpl(pairsSql({ train }), { token: t, from: 'write' }), queryImpl(hotSql({ train }), { token: t, from: 'write' })]);
  return { pairs, hot };
}

const yes = (/** @type {unknown} */ v) => v === true || v === 'true';
const pct = (/** @type {number} */ part, /** @type {number} */ all) => (all ? `${Math.round((100 * part) / all)}%` : 'no pairs');
const cell = (/** @type {unknown} */ v) => `\`${String(v).replaceAll('|', '\\|')}\``;
const table = (/** @type {string[]} */ head, /** @type {string[][]} */ rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');

/** @param {Record<string, any>[]} pairs */
export function partners(pairs) {
  /** @type {Map<string, { file: string, partners: number, cochanges: number }>} */
  const by = new Map();
  for (const p of pairs)
    for (const file of [p.file_a, p.file_b]) {
      const n = by.get(file) ?? { file, partners: 0, cochanges: 0 };
      by.set(file, { file, partners: n.partners + 1, cochanges: n.cochanges + Number(p.cochanges) });
    }
  return [...by.values()].sort((a, b) => b.partners - a.partners || b.cochanges - a.cochanges || a.file.localeCompare(b.file));
}

/** @param {Record<string, any>[]} pairs */
export const ambulancePairs = (pairs) => pairs.filter((p) => yes(p.cross_domain) && Number(p.jaccard) >= AMBULANCE.jaccard && Number(p.cochanges) >= AMBULANCE.cochanges);

/** @param {Coupling | Error} data @param {{ train?: unknown, top?: number }} [o] */
export function couplingReport(data, { train = null, top = 15 } = {}) {
  const head = `### Coupling${train == null ? '' : ` in train #${train}`}`;
  if (data instanceof Error) return `${head}\n\nNot read: ${data.message.split('\n')[0].slice(0, 200)}.`;
  const { pairs, hot } = data;
  const crossing = pairs.filter((p) => yes(p.cross_domain)).length;
  const tight = pairs.filter((p) => Number(p.jaccard) >= TIGHT_JACCARD).length;
  const flagged = ambulancePairs(pairs);
  const pairRow = (/** @type {Record<string, any>} */ p) => [cell(p.file_a), cell(p.file_b), String(p.cochanges), `${p.cars_a} / ${p.cars_b}`, Number(p.jaccard).toFixed(2), yes(p.cross_domain) ? `${p.domain_a} → ${p.domain_b}` : `${p.domain_a} (one)`];
  const pairHead = ['file', 'file', 'co-changes', 'cars (each)', 'Jaccard', 'domains'];
  return [
    head,
    `Telemetry, never a gate. Pairs: two product files changed in one car, of cars with at most 15 product files, 3 co-changes or more${train == null ? '' : `, one of them in #${train}`}. Hot paths: changed by 3 or more of the last 10 trains${train == null ? '' : `, #${train} among them`}. A module and its one caller couple by design; inside one domain a pair is cohesion.`,
    `**Cross-domain share: ${crossing} of ${pairs.length} pairs (${pct(crossing, pairs.length)})**, the figure to watch from train to train; ${tight} pair${tight === 1 ? '' : 's'} at Jaccard ≥ ${TIGHT_JACCARD}.`,
    `#### Pairs, tightest first\n\n${pairs.length ? table(pairHead, pairs.slice(0, top).map(pairRow)) : 'None.'}`,
    `#### Most coupled files (partners in the co-change graph)\n\n${pairs.length ? table(['file', 'partners', 'co-changes'], partners(pairs).slice(0, top).map((f) => [cell(f.file), String(f.partners), String(f.cochanges)])) : 'None.'}`,
    `#### Hot paths\n\n${hot.length ? table(['path', 'trains', 'cars', 'added', 'deleted'], hot.slice(0, top).map((h) => [cell(h.path), String(h.trains), String(h.cars), String(h.additions), String(h.deletions)])) : 'None.'}`,
    `#### For the Ambulance's decision list (across domains, Jaccard ≥ ${AMBULANCE.jaccard}, ${AMBULANCE.cochanges} co-changes or more)\n\n${flagged.length ? table(pairHead, flagged.map(pairRow)) : 'None.'}`,
  ].join('\n\n');
}

if (isMain(import.meta.url)) {
  const { values: a } = parseArgs({ options: { train: { type: 'string' }, top: { type: 'string', default: '15' } } });
  const top = Number(a.top);
  if (!Number.isInteger(top) || top <= 0) throw new Error(`--top takes a whole number above 0, not ${a.top}`);
  const train = a.train == null ? null : trainNumber(a.train);
  /** @type {Coupling | Error} */
  let data;
  try {
    data = await readCoupling({ train });
  } catch (error) {
    data = error instanceof Error ? error : new Error(String(error));
  }
  process.stdout.write(`${couplingReport(data, { train, top })}\n`);
  if (data instanceof Error) process.exitCode = 1;
}
