#!/usr/bin/env node
// @ts-check
//   node rational-trains/quality/policy-moments.mjs --set <moment>=<ISO instant> [--set ...]
//   node rational-trains/quality/policy-moments.mjs --show
// A deployment's rulings (#1986): v_train_scorecard and reliability.mjs read them from policy_moments_latest, each
// repository its own. Exit 0 done, 1 the journal could not be read or written, 2 usage.
import { append, gcloudToken, ofRepo, query, writeStore } from './journal.mjs';
import { isMain } from '../lib/main.mjs';
import { bqIso } from '../lib/time.mjs';

export const MOMENTS = Object.freeze(['no_per_car_codex_from', 'deepseek_from', 'deepseek_closeout_from', 'reliability_from']);

/** The first deployment's rulings, made rows by the 0.8.0 update's tables step; never a deployment's that came after them. */
export const SEED = Object.freeze({
  no_per_car_codex_from: '2026-10-05T18:28:07.000Z',
  reliability_from: '2026-10-08T00:00:00.000Z',
  deepseek_from: '2026-10-13T01:05:34.000Z',
  deepseek_closeout_from: '2026-10-14T23:36:47.000Z',
});
const SEEDED_BEFORE = Object.values(SEED).sort().at(-1);
const Q = '`{{project}}.{{dataset}}';

/** @typedef {Partial<Record<string, string>>} Moments */
/** @typedef {{ token?: string, queryImpl?: typeof query }} Reading */

/** @param {Moments} moments @param {{ source: 'seed' | 'set', recordedAt: string }} o */
const momentRows = (moments, { source, recordedAt }) => Object.entries(moments).map(([moment, at]) => ({ moment, at, recorded_at: recordedAt, source }));

/** This repository's rulings, by moment; none is an empty object. @param {Reading} [o] @returns {Promise<Moments>} */
export async function readMoments({ token, queryImpl = query } = {}) {
  const rows = await queryImpl(`SELECT moment, \`at\` FROM ${Q}.policy_moments_latest\` WHERE ${ofRepo()}`, { token: String(token), from: 'write' });
  return Object.fromEntries(rows.flatMap((r) => (MOMENTS.includes(String(r.moment)) && bqIso(r.at) ? [[String(r.moment), String(bqIso(r.at))]] : [])));
}

/**
 * SEED written for this repository once, where its journal holds a train recorded before the last of them and no ruling
 * of its own: a deployment that started after them never gets them.
 * @param {Reading & { appendImpl?: typeof append, now?: () => string, fetchImpl?: typeof fetch, project?: string, dataset?: string }} [o]
 * @returns {Promise<{ seeded: boolean, why: string }>}
 */
export async function seedMoments({ queryImpl = query, appendImpl = append, now = () => new Date().toISOString(), ...target } = {}) {
  const opts = { ...target, token: String(target.token), from: /** @type {const} */ ('write') };
  const own = ofRepo(null, { raw: true });
  const [r] = await queryImpl(`SELECT (SELECT COUNT(*) FROM ${Q}.policy_moments\` WHERE ${own}) AS n, (SELECT MIN(recorded_at) FROM ${Q}.trains\` WHERE ${own}) AS first`, opts);
  if (Number(r?.n) > 0) return { seeded: false, why: 'it holds rulings of its own' };
  const since = bqIso(r?.first);
  if (!since || since >= String(SEEDED_BEFORE)) return { seeded: false, why: `no train of its own recorded before ${SEEDED_BEFORE}` };
  await appendImpl('policy_moments', momentRows(SEED, { source: 'seed', recordedAt: now() }), { ...target, token: String(target.token) });
  return { seeded: true, why: `its first train was recorded at ${since}, before the rulings' last` };
}

/** @param {string[]} pairs @returns {{ moments: Moments, problems: string[] }} */
export function parseSet(pairs) {
  /** @type {Moments} */
  const moments = {};
  const problems = [];
  for (const pair of pairs) {
    const [moment, value = ''] = pair.split('=');
    const at = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z$/.test(value) ? bqIso(value) : null;
    if (!MOMENTS.includes(moment)) problems.push(`${moment}: not a moment (${MOMENTS.join(', ')})`);
    else if (!at) problems.push(`${moment}: ${JSON.stringify(value)} is not an ISO instant in UTC (2026-10-08T00:00:00Z)`);
    else moments[moment] = at;
  }
  return { moments, problems };
}

/** setup.sh --tables's last step (#1986): seedMoments, said in setup.sh's words; 1 when the rows could not be written. @param {{ out: (line: string) => void, token: () => string, queryImpl: typeof query, appendImpl: typeof append }} o */
async function seedStep({ out, token, queryImpl, appendImpl }) {
  try {
    const s = await seedMoments({ token: token(), queryImpl, appendImpl });
    out(`OK    the policy moments: ${s.seeded ? "the first deployment's rulings written" : 'none written'}, ${s.why}`);
    return 0;
  } catch (error) {
    out(`FAIL  the policy moments: the first deployment's rulings not written (${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 300)}): bash rational-trains/quality/setup.sh --tables again`);
    return 1;
  }
}

/** @param {string[]} argv @param {{ out?: (line: string) => void, appendImpl?: typeof append, queryImpl?: typeof query, token?: () => string, now?: () => string }} [deps] */
export async function main(argv, { out = console.log, appendImpl = append, queryImpl = query, token = () => (writeStore() === 'bigquery' ? gcloudToken() : ''), now = () => new Date().toISOString() } = {}) {
  if (argv.includes('--seed')) return seedStep({ out, token, queryImpl, appendImpl });
  const sets = argv.flatMap((a, i) => (a === '--set' && argv[i + 1] != null ? [argv[i + 1]] : []));
  if (!sets.length && !argv.includes('--show')) {
    out('usage: node rational-trains/quality/policy-moments.mjs --set <moment>=<ISO instant> [--set ...] | --show | --seed');
    return 2;
  }
  const { moments, problems } = parseSet(sets);
  if (problems.length) {
    for (const p of problems) out(`!! ${p}`);
    return 2;
  }
  try {
    if (sets.length) out(`== ${await appendImpl('policy_moments', momentRows(moments, { source: 'set', recordedAt: now() }), { token: token() })} ruling(s) written`);
    const own = await readMoments({ token: token(), queryImpl });
    for (const moment of MOMENTS) out(`${moment}: ${own[moment] ?? 'none: nothing is judged by it'}`);
    return 0;
  } catch (error) {
    out(`!! the journal: ${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 300)}`);
    return 1;
  }
}

if (isMain(import.meta.url)) process.exit(await main(process.argv.slice(2)));
