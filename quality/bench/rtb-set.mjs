#!/usr/bin/env node
// @ts-check
//   node quality/bench/rtb-set.mjs --select --window 2026-03-01..2026-05-31 --model-release 2026-02-20 --count 40 [--seed RTB-1] [--set RTB-1] [--out quality/bench/rtb-1.json]
//   node quality/bench/rtb-set.mjs --verify [--manifest quality/bench/rtb-1.json]
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { isMain, runMain } from '../../lib/main.mjs';

export const LEADERBOARD = 'nebius/SWE-rebench-leaderboard';
export const FULL_SET = 'nebius/SWE-rebench';
const ROWS = 'https://datasets-server.huggingface.co';
const PAGE = 100;
const VALUE_OPTIONS = new Set(['-W', '-c', '-o', '-k', '-m', '-p', '-n', '--deselect', '--ignore', '--ignore-glob', '--rootdir', '--confcutdir', '--basetemp', '--junitxml', '--cov', '--log-file', '--settings']);
const DEFAULT_MANIFEST = path.join(path.dirname(fileURLToPath(import.meta.url)), 'rtb-1.json');

/** @typedef {(url: string) => Promise<any>} FetchJson */

/** @type {FetchJson} */
export async function fetchJson(url) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url);
    if (res.ok) return res.json();
    if (res.status === 404) return null;
    if (attempt === 4 || (res.status < 500 && res.status !== 429)) throw new Error(`${url}: HTTP ${res.status}`);
    await new Promise((r) => setTimeout(r, 2000 * attempt));
  }
}

const sha256 = (/** @type {string} */ s) => crypto.createHash('sha256').update(s).digest('hex');
const list = (/** @type {unknown} */ v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? []));
const object = (/** @type {unknown} */ v) => (typeof v === 'string' ? (v ? JSON.parse(v) : null) : (v ?? null));
const day = (/** @type {string} */ s) => String(s).slice(0, 10);
const newestDay = (/** @type {any[]} */ rows) => rows.map((r) => day(r.created_at)).sort().at(-1) ?? 'none';

/** @param {string} text 2026-03-01..2026-05-31 */
function parseWindow(text) {
  const m = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(text ?? '');
  if (!m || m[1] > m[2]) throw new Error(`a window is written 2026-03-01..2026-05-31, not "${text}"`);
  return { from: m[1], to: m[2] };
}

/** Every split up to the window's end: a label month bounds no task's date, `eligible` does (#865). @param {string[]} splits @param {{ from: string, to: string }} window */
function windowSplits(splits, window) {
  const months = splits.filter((s) => /^\d{4}_\d{2}$/.test(s));
  if (!months.length) return splits.includes('test') ? ['test'] : splits;
  return months.filter((s) => s.replace('_', '-') <= window.to.slice(0, 7));
}

/** The set's name and its file agree: `--set RTB-2` is `rtb-2.json`, and either one gives the other. @param {{ set?: string, out?: string }} o */
export function setFile({ set, out }) {
  if (out && !out.endsWith('.json')) throw new Error(`--out is a set's file, <name>.json, not ${path.basename(out)}`);
  const named = out && path.basename(out, '.json');
  const name = (set ?? named ?? 'RTB-1').toUpperCase();
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name)) throw new Error(`a set's name is letters, digits, dashes and underscores, not "${name}"`);
  if (named && named.toLowerCase() !== name.toLowerCase()) throw new Error(`--set ${name} is written to ${name.toLowerCase()}.json, not ${path.basename(out)}`);
  return { name, out: out ?? path.join(path.dirname(DEFAULT_MANIFEST), `${name.toLowerCase()}.json`) };
}

/** @param {string} dataset @param {{ from: string, to: string }} window @param {FetchJson} get */
export async function readSource(dataset, window, get = fetchJson) {
  const info = await get(`https://huggingface.co/api/datasets/${dataset}`);
  const all = (await get(`${ROWS}/splits?dataset=${encodeURIComponent(dataset)}`)).splits.map((/** @type {any} */ s) => s.split);
  const splits = windowSplits(all, window);
  const rows = [];
  for (const split of splits) {
    for (let offset = 0, total = Infinity; offset < total; offset += PAGE) {
      const page = await get(`${ROWS}/rows?dataset=${encodeURIComponent(dataset)}&config=default&split=${split}&offset=${offset}&length=${PAGE}`);
      total = page.num_rows_total;
      rows.push(...page.rows.map((/** @type {any} */ r) => r.row));
    }
  }
  return { dataset, revision: info?.sha ?? null, splits, rows };
}

/** @param {string} image swerebench/name:tag @param {FetchJson} get @returns {Promise<string | null>} */
export async function imageDigest(image, get = fetchJson) {
  const m = /^(swerebench)\/([^:@]+)(?::([^@]+))?$/.exec(image ?? '');
  if (!m) return null;
  const tag = await get(`https://hub.docker.com/v2/repositories/${m[1]}/${m[2]}/tags/${m[3] ?? 'latest'}`);
  return tag?.digest ?? tag?.images?.find((/** @type {any} */ i) => i.architecture === 'amd64')?.digest ?? null;
}

/** The test patch's paths and the F2P/P2P ids are the hidden selectors: the recipe keeps only the runner. */
export function testRecipe(/** @type {any} */ row) {
  const config = object(row.install_config) ?? {};
  const hidden = [...list(row.FAIL_TO_PASS), ...list(row.PASS_TO_PASS)];
  const touched = [...String(row.test_patch ?? '').matchAll(/^\+\+\+ b\/(\S+)/gm)].map((m) => m[1]);
  const selector = (/** @type {string} */ t) => !t.startsWith('-') && (t.includes('/') || /\.py(::|$)/.test(t) || touched.includes(t));
  const kept = [];
  for (const t of String(config.test_cmd ?? '').split(/\s+/).filter(Boolean)) {
    if (!selector(t)) kept.push(t);
    else if (VALUE_OPTIONS.has(kept.at(-1))) kept.pop();
  }
  const command = kept.join(' ');
  const leaks = [...hidden, ...touched].filter((s) => s && command.includes(s));
  if (!command) return { recipe: null, abstain: 'no public test command in install_config' };
  if (VALUE_OPTIONS.has(kept.at(-1))) return { recipe: null, abstain: `the command ends in ${kept.at(-1)} with no value` };
  if (leaks.length) return { recipe: null, abstain: `the command names a hidden selector: ${leaks[0]}` };
  return {
    recipe: {
      command,
      cwd: '/testbed',
      env: object(config.env_vars) ?? {},
      timeout_sec: Number(row.harbor_verifier_timeout_sec) || 1800,
      source: 'install_config.test_cmd, its file and test selectors removed',
      baseline: 'not run: the image is pulled at evaluation (#790)',
    },
    abstain: null,
  };
}

/** @param {any} row @param {string} digest */
export function taskEntry(row, digest) {
  const { recipe, abstain } = testRecipe(row);
  return {
    instance_id: row.instance_id,
    repo: row.repo,
    base_commit: row.base_commit,
    created_at: row.created_at,
    image: row.docker_image ?? row.image_name,
    digest,
    fail_to_pass_sha256: sha256(JSON.stringify(list(row.FAIL_TO_PASS))),
    pass_to_pass_sha256: sha256(JSON.stringify(list(row.PASS_TO_PASS))),
    recipe,
    ...(abstain ? { abstain } : {}),
  };
}

/** @param {any[]} rows @param {{ window: { from: string, to: string }, modelRelease: string }} o */
export function eligible(rows, { window, modelRelease }) {
  return rows.filter((r) => {
    const d = day(r.created_at);
    return d > modelRelease && d >= window.from && d <= window.to && String(r.docker_image ?? r.image_name ?? '').startsWith('swerebench/');
  });
}

/** @param {any[]} rows @param {string} seed */
export const seededOrder = (rows, seed) =>
  rows.map((r) => ({ r, k: sha256(`${seed}\0${r.instance_id}`) })).sort((a, b) => (a.k < b.k ? -1 : 1)).map((x) => x.r);

/** @param {{ window: { from: string, to: string }, modelRelease: string, count: number, seed: string, set?: string, get?: FetchJson }} o */
export async function select({ window, modelRelease, count, seed, set = 'RTB-1', get = fetchJson }) {
  if (!(count >= 30 && count <= 50)) throw new Error(`--count is 30 to 50, not ${count}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(modelRelease ?? '')) throw new Error('--model-release is a date, 2026-02-20');
  let source = await readSource(LEADERBOARD, window, get);
  let pool = eligible(source.rows, { window, modelRelease });
  const read = [`${LEADERBOARD} ${newestDay(source.rows)}`];
  if (pool.length < count) {
    source = await readSource(FULL_SET, window, get);
    pool = eligible(source.rows, { window, modelRelease });
    read.push(`${FULL_SET} ${newestDay(source.rows)}`);
  }
  const tasks = [];
  const dropped = [];
  for (const row of seededOrder(pool, seed)) {
    if (tasks.length === count) break;
    const digest = await imageDigest(row.docker_image ?? row.image_name, get);
    if (digest) tasks.push(taskEntry(row, digest));
    else dropped.push({ instance_id: row.instance_id, reason: 'no published image digest' });
  }
  if (tasks.length < count) throw new Error(`${tasks.length} of ${count} tasks: ${pool.length} created after ${modelRelease} in ${window.from}..${window.to} (the newest task read: ${read.join(', ')})`);
  return { set, source: { dataset: source.dataset, revision: source.revision, splits: source.splits }, window, model_release: modelRelease, seed, count, tasks, dropped };
}

/** @param {any} manifest @param {FetchJson} get @returns {Promise<{ ok: boolean, drift: string[], notes: string[] }>} */
export async function verify(manifest, get = fetchJson) {
  const source = await readSource(manifest.source.dataset, manifest.window, get);
  const byId = new Map(source.rows.map((r) => [r.instance_id, r]));
  const drift = [];
  for (const task of manifest.tasks) {
    const row = byId.get(task.instance_id);
    if (!row) {
      drift.push(`${task.instance_id}: gone from ${manifest.source.dataset}`);
      continue;
    }
    const now = taskEntry(row, await imageDigest(task.image, get));
    for (const key of ['repo', 'base_commit', 'created_at', 'image', 'digest', 'fail_to_pass_sha256', 'pass_to_pass_sha256']) {
      if (now[key] !== task[key]) drift.push(`${task.instance_id}: ${key} ${task[key]} -> ${now[key]}`);
    }
  }
  const notes = source.revision === manifest.source.revision ? [] : [`the dataset moved to ${source.revision}; its tasks are compared, not its revision`];
  return { ok: drift.length === 0, drift, notes };
}

async function main() {
  const { values: a } = parseArgs({
    options: { select: { type: 'boolean' }, verify: { type: 'boolean' }, window: { type: 'string' }, 'model-release': { type: 'string' }, count: { type: 'string' }, seed: { type: 'string', default: 'RTB-1' }, set: { type: 'string' }, out: { type: 'string' }, manifest: { type: 'string', default: DEFAULT_MANIFEST } },
  });
  if (a.select) {
    const { name, out } = setFile({ set: a.set, out: a.out });
    if (fs.existsSync(out)) throw new Error(`${out} exists: a frozen set is never edited; RTB-2 is a new file (--set RTB-2)`);
    const manifest = await select({ window: parseWindow(a.window), modelRelease: a['model-release'], count: Number(a.count), seed: a.seed, set: name });
    fs.writeFileSync(out, `${JSON.stringify(manifest, null, 2)}\n`);
    process.stdout.write(`rtb-set: ${manifest.set}, ${manifest.tasks.length} tasks from ${manifest.source.dataset}@${manifest.source.revision} -> ${out}\n`);
  } else if (a.verify) {
    const result = await verify(JSON.parse(fs.readFileSync(a.manifest, 'utf8')));
    for (const line of [...result.notes, ...result.drift]) process.stdout.write(`${line}\n`);
    if (!result.ok) throw new Error(`${result.drift.length} drift(s) against the source`);
    process.stdout.write(`rtb-set: ${a.manifest} verified, no drift\n`);
  } else throw new Error('usage: rtb-set.mjs --select --window <from>..<to> --model-release <date> --count <30-50> [--set RTB-1] [--out <name>.json] | --verify');
}

if (isMain(import.meta.url)) runMain('rtb-set', main, { what: 'no set written or verified' });
