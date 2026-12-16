#!/usr/bin/env node
// @ts-check
//   node rational-trains/ci/run-parts.mjs --part <i/n> --out <plan file> --picks <dir> [--durations <file>] [--static <seconds>]
//          [--suite none|whole|files:<vitest list>] [--app <dir>] [--lanes <RT_TEST_LANES>] [--gates <RT_GATES>] [--lane <name>=<test dir>]...
//   node rational-trains/ci/run-parts.mjs --record <durations file>
// A run in parts (#2224): one part's share, which every part works out alike from the same inputs. Writes each lane's files of
// this part into <picks>/<lane>; prints why this part skips the static stage, why it skips the suite (empty: it runs it),
// RT_TEST_LANES narrowed to the lanes it owns, and RT_GATES as this part judges by.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { readJson } from '../lib/files.mjs';
import { lanesOf } from '../lib/seams/lanes.mjs';
import { GATE_NAMES, NONE } from '../lib/settings.mjs';

/** @typedef {{ key: string, seconds: number, files?: { lane: string, path: string }[] }} Item */

const PART_LANES = 'report/rt-part-lanes.json';

/** @param {string} text */
export function parsePart(text) {
  const m = /^(\d+)\/(\d+)$/.exec(text);
  const [index, count] = m ? [Number(m[1]), Number(m[2])] : [0, 0];
  if (index < 1 || index > count) throw new Error(`--part takes i/n, a part of n from 1: not ${text}`);
  return { index, count };
}

/** @param {number[]} values */
const median = (values) => {
  const s = [...values].sort((a, b) => a - b);
  return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : 1;
};

const byKey = (/** @type {Item} */ a, /** @type {Item} */ b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

/**
 * Longest first, each to the least loaded part, a tie to the lower part: the same items give every part the same split.
 * @param {Item[]} items @param {number} count
 */
export function split(items, count) {
  const loads = Array(count).fill(0);
  /** @type {Map<string, number>} */
  const at = new Map();
  for (const item of [...items].sort((a, b) => b.seconds - a.seconds || byKey(a, b))) {
    const k = loads.indexOf(Math.min(...loads));
    loads[k] += item.seconds;
    at.set(item.key, k + 1);
  }
  return { at, loads };
}

/**
 * Vitest runs every file whose path holds a filter it is given, case aside: a file holding another's path goes with it.
 * @param {string[]} files @returns {string[][]}
 */
export function filterGroups(files) {
  /** @type {Map<string, string[]>} */
  const groups = new Map();
  for (const file of [...new Set(files)].sort((a, b) => a.length - b.length || (a < b ? -1 : 1))) {
    const root = [...groups.keys()].find((r) => file.toLowerCase().includes(r.toLowerCase()));
    if (root) groups.get(root)?.push(file);
    else groups.set(file, [file]);
  }
  return [...groups.values()];
}

/**
 * The split of a run's files and indivisible units (the static stage, a suite or a lane with no partition adapter), each file
 * weighed by its recorded seconds, one with none by the median of those recorded; a unit by its own, else that median.
 * @param {{ count: number, durations: { files?: Record<string, number>, units?: Record<string, number> }, files: { lane: string, path: string }[], units: { key: string, seconds?: number }[] }} input
 */
export function plan({ count, durations, files, units }) {
  const recorded = (/** @type {string} */ p) => durations.files?.[p];
  const fallback = median(files.map((f) => recorded(f.path)).filter((s) => typeof s === 'number' && s >= 0));
  const weigh = (/** @type {number | undefined} */ s) => (typeof s === 'number' && Number.isFinite(s) && s >= 0 ? s : fallback);
  const vitest = filterGroups(files.filter((f) => f.lane === 'vitest').map((f) => f.path)).map((g) => ({ key: `vitest:${g[0]}`, files: g.map((p) => ({ lane: 'vitest', path: p })) }));
  const lanes = files.filter((f) => f.lane !== 'vitest').map((f) => ({ key: `${f.lane}:${f.path}`, files: [f] }));
  /** @type {Item[]} */
  const items = [...vitest, ...lanes].map((g) => ({ ...g, seconds: g.files.reduce((n, f) => n + weigh(recorded(f.path)), 0) }));
  items.push(...units.map((u) => ({ key: u.key, seconds: weigh(u.seconds ?? durations.units?.[u.key]) })));
  const inputs = createHash('sha256').update(JSON.stringify([count, items.map((i) => [i.key, i.seconds]).sort()])).digest('hex').slice(0, 16);
  return { items, inputs, ...split(items, count) };
}

/** @param {string} file */
const nulList = (file) => fs.readFileSync(file, 'utf8').split('\0').filter(Boolean);

/** As run-tests.sh's glob had it: a lane folder's *.test.mjs and *.test.ts, not below. @param {string} dir */
const laneFiles = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /\.test\.(mjs|ts)$/.test(f)).map((f) => path.join(dir, f)) : []);

/** RT_TEST_LANES with only `owned`'s lanes: a lanes file rewritten to PART_LANES, or the pairs kept. @param {string} value @param {Set<string>} owned */
function narrowLanes(value, owned) {
  if (!owned.size) return '';
  if (!value.endsWith('.json') || value.includes('=')) return value.split(' ').filter((p) => owned.has(p.slice(0, p.indexOf('=')))).join(' ');
  fs.mkdirSync(path.dirname(PART_LANES), { recursive: true });
  fs.writeFileSync(PART_LANES, `${JSON.stringify(JSON.parse(fs.readFileSync(value, 'utf8')).filter((/** @type {{ name: string }} */ l) => owned.has(l.name)), null, 2)}\n`);
  return PART_LANES;
}

const Q = '`{{project}}.{{dataset}}';

/** The durations every part reads (#2224): each file's median seconds of 14 days, the suite's and each extra lane's of the last full run. @param {string} file */
async function record(file) {
  const { JournalMissing, ofRepo, readOnlyQuery, readToken } = await import('../quality/journal.mjs');
  const ask = (/** @type {string} */ sql, /** @type {Record<string, string>} */ params = {}) => readOnlyQuery(sql, { token: readToken(), params });
  /** @type {Record<string, number>} */
  const files = {};
  /** @type {Record<string, number>} */
  const units = {};
  try {
    for (const r of await ask(`SELECT v.path, v.median_seconds FROM ${Q}.v_slowest_files\` AS v WHERE ${ofRepo('v')}`)) files[String(r.path)] = Number(r.median_seconds);
    const [run] = await ask(`SELECT r.run_id, r.vitest_seconds FROM ${Q}.test_runs_latest\` AS r WHERE ${ofRepo('r')} AND NOT IFNULL(r.coverage_build, FALSE) AND NOT IFNULL(r.dirty, FALSE) AND IFNULL(r.scope, 'full') = 'full' ORDER BY r.started_at DESC LIMIT 1`);
    if (run?.vitest_seconds != null) units.suite = Number(run.vitest_seconds);
    const lanes = run ? await ask(`SELECT f.suite, SUM(f.seconds) AS seconds FROM ${Q}.test_files_latest\` AS f WHERE ${ofRepo('f')} AND f.run_id = @run AND f.suite IS NOT NULL GROUP BY f.suite`, { run: String(run.run_id) }) : [];
    for (const l of lanes) if (!['reviewer', 'ci'].includes(String(l.suite))) units[`lane-${l.suite}`] = Number(l.seconds);
  } catch (error) {
    if (!(error instanceof JournalMissing)) throw error;
  }
  fs.writeFileSync(file, `${JSON.stringify({ version: 1, files, units })}\n`);
  return 0;
}

/**
 * The files a run splits: each lane's picks where the selection narrowed it, else its folder's; Vitest's from its list, which
 * failing makes the suite whole.
 * @param {{ picks: string, lane: string[], suite: string, app: string }} o
 */
function filesOf({ picks, lane, suite, app }) {
  const specs = lane.map((spec) => ({ name: spec.slice(0, spec.indexOf('=')), dir: spec.slice(spec.indexOf('=') + 1) })).map((s) => ({ ...s, picked: path.join(picks, s.name) }));
  // A lane with no folder is given no picks, so run-tests.sh fails it as a broken copy in every part.
  const found = specs.filter((s) => fs.existsSync(s.picked) || fs.existsSync(s.dir));
  const lanes = found.map((s) => s.name);
  const files = found.flatMap((s) => (fs.existsSync(s.picked) ? nulList(s.picked) : laneFiles(s.dir)).map((p) => ({ lane: s.name, path: path.normalize(p) })));
  if (!suite.startsWith('files:')) return { lanes, files, suite };
  const listed = readJson(suite.slice('files:'.length));
  if (!Array.isArray(listed)) return { lanes, files, suite: 'whole' };
  const named = listed.map((/** @type {string | { file?: string }} */ f) => (typeof f === 'string' ? f : String(f?.file)));
  return { lanes: [...lanes, 'vitest'], files: [...files, ...named.map((f) => ({ lane: 'vitest', path: path.relative(path.resolve(app), f) }))], suite: 'files' };
}

/** RT_GATES for a part without the static stage: its gates kept, every tool left out, so none is judged as not run. @param {string} gates */
export function gatesWithoutTools(gates) {
  if (gates === NONE) return gates;
  const kept = (gates ? gates.split(' ') : GATE_NAMES.gates).filter((g) => GATE_NAMES.gates.includes(g));
  return kept.length ? kept.join(' ') : NONE;
}

/** The tools the merge of the parts runs after the tests (AFTER_TESTS): the static stage's part defers them (#2475). */
async function afterTestsTools() {
  const [{ listTools }, { waitsForTests }, { productAdapters }] = await Promise.all([import('./static/ratchet.mjs'), import('./static/run.mjs'), import('./static/registry.mjs')]);
  const [tools, adapters] = [listTools(), productAdapters()];
  const waits = await Promise.all(tools.map((tool) => waitsForTests(tool, { adapters })));
  return tools.filter((_, i) => waits[i]);
}

/** @param {string[]} argv */
async function main(argv) {
  const { values: v } = parseArgs({ args: argv, options: { record: { type: 'string' }, part: { type: 'string' }, out: { type: 'string' }, picks: { type: 'string' }, durations: { type: 'string' }, static: { type: 'string' }, suite: { type: 'string', default: 'none' }, app: { type: 'string', default: '.' }, lanes: { type: 'string', default: '' }, gates: { type: 'string', default: '' }, lane: { type: 'string', multiple: true, default: [] } } });
  if (v.record) return record(v.record);
  if (!v.part || !v.out || !v.picks) throw new Error('--part, --out and --picks are needed, or --record');
  const { index, count } = parsePart(v.part);
  const { lanes, files, suite } = filesOf({ picks: v.picks, lane: v.lane, suite: v.suite, app: v.app });
  const extra = lanesOf(v.lanes || null).map((l) => l.name);
  const units = [{ key: 'static', seconds: Number(v.static) }, ...(suite === 'whole' ? [{ key: 'suite' }] : []), ...extra.map((n) => ({ key: `lane-${n}` }))];
  const { items, inputs, at, loads } = plan({ count, durations: readJson(v.durations ?? '', {}) ?? {}, files, units });
  const heldBy = (/** @type {number} */ k) => items.filter((i) => at.get(i.key) === k).flatMap((i) => i.files ?? []);
  const mine = heldBy(index);
  for (const lane of lanes) fs.writeFileSync(path.join(v.picks, lane), mine.filter((f) => f.lane === lane).map((f) => `${f.path}\0`).join(''));
  const owners = Object.fromEntries(units.map((u) => [u.key, at.get(u.key)]));
  const counts = Object.fromEntries(lanes.map((l) => [l, Array.from({ length: count }, (_, k) => heldBy(k + 1).filter((f) => f.lane === l).length)]));
  const deferred = owners.static === index ? await afterTestsTools() : [];
  fs.writeFileSync(v.out, `${JSON.stringify({ part: index, parts: count, inputs, loads: loads.map((s) => Math.round(s * 10) / 10), owners, files: counts, ...(deferred.length ? { deferred } : {}) }, null, 2)}\n`);
  const elsewhere = (/** @type {string} */ what, /** @type {string} */ key) => (owners[key] === index ? '' : `${what} runs in part ${owners[key]}/${count}`);
  const idle = suite === 'files' && !mine.some((f) => f.lane === 'vitest') ? `part ${index}/${count} holds none of the suite's files` : '';
  const gates = owners.static === index ? v.gates : gatesWithoutTools(v.gates);
  process.stdout.write(`${elsewhere('the static stage', 'static')}\n${suite === 'whole' ? elsewhere('the suite', 'suite') : idle}\n${narrowLanes(v.lanes, new Set(extra.filter((n) => owners[`lane-${n}`] === index)))}\n${gates}\n`);
  return 0;
}

if (isMain(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`run-parts: ${error.message}\n`);
    return 2;
  });
}
