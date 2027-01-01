#!/usr/bin/env node
// @ts-check
// node rational-trains/move/transfer.mjs --plan <map.json> [--only N,…] [--limit N] [--journal F]
//   | --apply <map.json> --to <owner/name> --day YYYY-MM-DD [--only N,…] [--limit N] [--journal F]
// Transfers a map's issues (issues-plan.mjs --json) in its order. Exit 0 planned or all read back; 1 a transfer failed; 2 a read, an argument or a refusal.
import fs from 'node:fs';

import { config } from '../lib/config.mjs';
import { isMainModule } from '../lib/settings.mjs';
import { ghText, sleepSync } from '../lib/code-host/github/gh/run.mjs';
import { SIDES, sideOf } from './issues.mjs';
import { PACE_MS } from './refs.mjs';

/** @typedef {{ number: number, title: string, state: string, why: 'labelled' | 'linked' }} Entry */
/** @typedef {{ repo: string, to: string, number: number, new: number, url: string, result: string, at: string }} Done */

/** Still in scope by its labels now. @param {Entry} e @param {string[]} labels */
export const inScope = (e, labels) => (e.why === 'linked' ? !labels.includes(SIDES.product) : sideOf(labels) === 'system');

/** @param {unknown} e @param {number} [max] */
const firstLine = (e, max = 200) => String((e instanceof Error ? e.message : e) ?? '').split('\n')[0].slice(0, max);
/** @param {any} e */
const gone = (e) => /HTTP 404|HTTP 410|Not Found|\bGone\b/i.test(String(e?.stderr ?? e?.message ?? ''));
/** @param {any} issue @param {string} repo */
const inRepo = (issue, repo) => String(issue?.repository_url ?? '').toLowerCase().endsWith(`/repos/${repo.toLowerCase()}`);

/** @param {unknown} a @param {unknown} b */
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
/** @param {any} e */
const pairOf = (e) => `${e.repo || '(no source)'} → ${e.to || '(no destination)'}`;

/**
 * The issues a journal holds done; one line of another source or destination, or of none, refuses the whole file.
 * @param {string} text one JSON line per issue done
 * @param {{ repo: string, to?: string }} run no `to` (`--plan`): the journal's first line names it
 * @returns {Map<number, Done>}
 */
export function journalOf(text, run) {
  /** @type {Done[]} */
  const lines = [];
  for (const line of String(text ?? '').split('\n')) {
    try {
      const e = JSON.parse(line);
      if (Number.isInteger(e?.number) && Number.isInteger(e?.new)) lines.push(e);
    } catch {
      // A line cut mid-write: the issue is read again, and found done if it went.
    }
  }
  const to = run.to || lines[0]?.to;
  if (lines.some((e) => !same(e.repo, run.repo) || !same(e.to, to))) {
    throw new Error(`holds issues done for ${[...new Set(lines.map(pairOf))].join(', ')}, and this run is ${run.repo} → ${run.to || '(one destination)'}: refused, nothing read; name another file with --journal`);
  }
  return new Map(lines.map((e) => [e.number, e]));
}

/**
 * Each issue read again, transferred, read back and journalled; stops at the first failed read or transfer.
 * @param {{ repo: string, to: string, issues: Entry[] }} run
 * @param {{ gh?: (args: string[]) => string, sleep?: (ms: number) => void, log?: (line: string) => void, done?: Map<number, Done>,
 *   record?: (e: Done) => void, limit?: number }} [io]
 */
export function applyMap(run, { gh = (args) => ghText(args), sleep = sleepSync, log = (line) => process.stdout.write(`${line}\n`), done = new Map(), record = () => {}, limit = Infinity } = {}) {
  const r = { moved: /** @type {number[]} */ ([]), found: /** @type {number[]} */ ([]), resumed: /** @type {number[]} */ ([]), skipped: /** @type {{ number: number, why: string }[]} */ ([]), failed: '', stopped: '' };
  let taken = 0;
  let wrote = false;
  for (const e of run.issues) {
    if (done.has(e.number)) {
      r.resumed.push(e.number);
      continue;
    }
    if (taken >= limit) break;
    taken += 1;
    // The pause comes before the read, so a relabel made during it is read, not transferred past.
    if (wrote) sleep(PACE_MS);
    wrote = false;
    let now;
    try {
      now = JSON.parse(gh(['api', `repos/${run.repo}/issues/${e.number}`]));
    } catch (err) {
      if (gone(err)) {
        r.skipped.push({ number: e.number, why: 'gone: not readable here any more' });
        log(`== #${e.number}: skipped, gone`);
        continue;
      }
      r.stopped = `#${e.number}: the read failed: ${firstLine(err)}`;
      break;
    }
    if (inRepo(now, run.to)) {
      record({ repo: run.repo, to: run.to, number: e.number, new: now.number, url: now.html_url, result: 'found done', at: new Date().toISOString() });
      r.found.push(e.number);
      log(`== #${e.number}: already ${now.html_url}`);
      continue;
    }
    const labels = (now.labels ?? []).map((/** @type {any} */ l) => (typeof l === 'string' ? l : l.name));
    const why = !inRepo(now, run.repo) ? `now in ${String(now.repository_url ?? '').replace(/^.*\/repos\//, '')}` : now.pull_request ? 'a pull request' : !inScope(e, labels) ? `its labels (${labels.join(', ') || 'none'}) no longer put it in scope` : '';
    if (why) {
      r.skipped.push({ number: e.number, why });
      log(`== #${e.number}: skipped, ${why}`);
      continue;
    }
    // A refused transfer is a request too: the pace counts it.
    wrote = true;
    try {
      const out = gh(['issue', 'transfer', String(e.number), run.to, '--repo', run.repo]);
      const n = /\/issues\/(\d+)\s*$/.exec(String(out).trim())?.[1];
      // No address printed: the old one redirects to the new.
      const back = JSON.parse(gh(['api', n ? `repos/${run.to}/issues/${n}` : `repos/${run.repo}/issues/${e.number}`]));
      if (!inRepo(back, run.to) || back.title !== now.title) throw new Error(`read back otherwise: ${n ? `${run.to}#${n}` : `#${e.number}`} is "${firstLine(back.title)}" in ${String(back.repository_url ?? '').replace(/^.*\/repos\//, '')}`);
      record({ repo: run.repo, to: run.to, number: e.number, new: Number(back.number), url: back.html_url, result: 'transferred', at: new Date().toISOString() });
      r.moved.push(e.number);
      log(`== #${e.number}: ${back.html_url}`);
    } catch (err) {
      r.failed = `#${e.number}: ${firstLine(err)}`;
      break;
    }
  }
  return r;
}

const USAGE = 'node rational-trains/move/transfer.mjs --plan <map.json> | --apply <map.json> --to <owner/name> --day YYYY-MM-DD [--only N,…] [--limit N] [--journal F]';

/** @param {string[]} argv */
export function parseArgs(argv) {
  const o = { plan: '', apply: '', to: '', day: '', journal: '', only: /** @type {number[]} */ ([]), limit: Infinity };
  for (let i = 0; i < argv.length; i += 1) {
    const [a, v] = [argv[i], argv[i + 1]];
    if (!['--plan', '--apply', '--to', '--day', '--journal', '--only', '--limit'].includes(a) || v === undefined || v.startsWith('--')) throw new Error(`unknown argument ${a}\n${USAGE}`);
    i += 1;
    if (a === '--only') {
      if (!/^\d+(,\d+)*$/.test(v)) throw new Error(`--only takes issue numbers with commas, not ${v}`);
      o.only = v.split(',').map(Number);
    } else if (a === '--limit') {
      if (!/^[1-9]\d*$/.test(v)) throw new Error(`--limit takes a number above 0, not ${v}`);
      o.limit = Number(v);
    } else o[/** @type {'plan' | 'apply' | 'to' | 'day' | 'journal'} */ (a.slice(2))] = v;
  }
  if (Boolean(o.plan) === Boolean(o.apply)) throw new Error(`name one of --plan (read-only) or --apply\n${USAGE}`);
  if (o.plan && (o.to || o.day)) throw new Error(`--to and --day go with --apply\n${USAGE}`);
  if (o.to && !/^[\w.-]+\/[\w.-]+$/.test(o.to)) throw new Error(`--to takes owner/name, not ${o.to}`);
  if (o.day && !/^\d{4}-\d{2}-\d{2}$/.test(o.day)) throw new Error(`--day takes YYYY-MM-DD, not ${o.day}`);
  return o;
}

/**
 * The map's issues in its order, narrowed by --only and --limit.
 * @param {string} file @param {string} repo @param {{ only: number[] }} o
 */
function loadMap(file, repo, o) {
  const map = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!map?.repo || !Array.isArray(map?.scope?.issues)) throw new Error(`${file}: not a map issues-plan.mjs --json saved (no repo, no scope)`);
  if (String(map.repo).toLowerCase() !== repo.toLowerCase()) throw new Error(`${file}: the map is of ${map.repo}, this checkout's repository is ${repo}`);
  /** @type {Entry[]} */
  const all = map.scope.issues;
  const missing = o.only.filter((n) => !all.some((e) => e.number === n));
  if (missing.length) throw new Error(`--only ${missing.map((n) => `#${n}`).join(', ')}: not in the map's scope (${map.scope.name})`);
  return { map, issues: o.only.length ? all.filter((e) => o.only.includes(e.number)) : all };
}

/**
 * @param {string[]} argv
 * @param {{ gh?: (args: string[]) => string, sleep?: (ms: number) => void, repo?: string, today?: string }} [io]
 */
export function main(argv, io = {}) {
  const fail = (/** @type {unknown} */ e, max = 200) => {
    process.stderr.write(`transfer: ${firstLine(e, max)}\n`);
    return 2;
  };
  let o;
  let m;
  try {
    o = parseArgs(argv);
    const repo = io.repo ?? config().repo;
    if (o.apply) {
      if (!o.to || o.to.toLowerCase() === repo.toLowerCase()) throw new Error(`--apply needs --to, the new repository (not ${repo})`);
      const today = io.today ?? new Date().toISOString().slice(0, 10);
      if (o.day !== today) throw new Error(`--day ${o.day || '(none)'} is not today (${today}, UTC): --apply transfers issues on the move day only, attended`);
    }
    m = loadMap(o.plan || o.apply, repo, o);
  } catch (e) {
    return fail(e);
  }
  const journal = o.journal || `${o.plan || o.apply}.journal`;
  let done;
  try {
    done = journalOf(fs.existsSync(journal) ? fs.readFileSync(journal, 'utf8') : '', { repo: m.map.repo, to: o.to });
  } catch (e) {
    return fail(`${journal}: ${firstLine(e, Infinity)}`, Infinity);
  }
  if (o.plan) {
    const left = m.issues.filter((e) => !done.has(e.number)).slice(0, o.limit);
    const out = [`## The transfer: ${m.map.repo}, scope \`${m.map.scope.name}\`${m.map.scope.keep?.length ? `, kept: ${m.map.scope.keep.map((/** @type {number} */ n) => `#${n}`).join(', ')}` : ''}`, ''];
    out.push(`Read-only. ${m.issues.length} issues in the order below; ${m.issues.filter((e) => done.has(e.number)).length} done in ${journal}${done.size ? `, all ${pairOf([...done.values()][0])}` : ''}.`);
    out.push(`This run: ${left.length} transfers, one every ${PACE_MS / 1000} s, each issue read before and after (${2 * left.length} reads): about ${Math.ceil((left.length * PACE_MS) / 60000)} minutes.`, '');
    for (const e of m.issues) out.push(`- #${e.number} (${e.state}, ${e.why})${done.has(e.number) ? ` done: ${done.get(e.number)?.url}` : ''} ${e.title}`);
    process.stdout.write(`${out.join('\n')}\n`);
    return 0;
  }
  const r = applyMap(
    { repo: m.map.repo, to: o.to, issues: m.issues },
    { ...(io.gh ? { gh: io.gh } : {}), ...(io.sleep ? { sleep: io.sleep } : {}), done, limit: o.limit, record: (e) => fs.appendFileSync(journal, `${JSON.stringify(e)}\n`) },
  );
  const parts = [`${r.moved.length} transferred and read back`, `${r.found.length} found done`, `${r.resumed.length} done in an earlier run (${journal})`];
  if (r.skipped.length) parts.push(`${r.skipped.length} skipped: ${r.skipped.map((s) => `#${s.number} (${s.why})`).join(', ')}`);
  if (r.failed) parts.push(`stopped, a transfer failed: ${r.failed}`);
  if (r.stopped) parts.push(`stopped, ${r.stopped}`);
  process.stdout.write(`transfer: of ${m.issues.length} issues, ${parts.join('; ')}\n`);
  return r.failed ? 1 : r.stopped ? 2 : 0;
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
