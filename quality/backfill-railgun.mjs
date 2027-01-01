#!/usr/bin/env node
//   node rational-trains/quality/backfill-railgun.mjs [--prs 818,1073] [--again] [--since <YYYY-MM-DD>] [--dry-run]
//   node rational-trains/quality/backfill-railgun.mjs --main [--again] [--dry-run] [--build]
// Both loads are idempotent: a run cut short is run again. --again rewrites car_diffs (never commits) or every main commit.
// --build, the nightly's own (#1071): the clone's HEAD as the build left it, no fetch, the metadata server's token.
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';

import { portsOn } from './host.mjs';
import { gcloudToken, metadataToken, query, repoStamp, tableRows } from './journal.mjs';
import { MAIN_LOG_ARGS, mainRows, parseMainLog, recordRailgun } from './railgun.mjs';
import { record } from './record.mjs';
import { CHECKPOINT } from './check-views/freshness.mjs';
import { valueOf } from '../lib/code-host/hosts.mjs';
import { config } from '../lib/config.mjs';
import { isMain } from '../lib/main.mjs';
import { sleepSync } from '../train/gh-bounded.mjs';

// Under this many REST calls left in the hour, the load waits for GitHub's reset.
export const FLOOR = 300;
// GitHub's secondary limits are about rate, not totals.
const PAUSE_MS = 250;

/**
 * @param {Array<Record<string, any>>} rows cars_latest's pr, car_issue, head, merged_at (BigQuery's epoch seconds)
 * @param {number[]} [only]
 * @param {string | null} [since] a UTC day, YYYY-MM-DD
 */
export function planPrs(rows, only = [], since = null) {
  const want = new Set(only.map(Number));
  const from = since == null ? null : Date.parse(`${since}T00:00:00Z`) / 1000;
  if (Number.isNaN(from)) throw new Error(`--since ${since}: not a day (YYYY-MM-DD)`);
  return rows
    .filter((r) => r.merged_at != null && (from == null || Number(r.merged_at) >= from) && (!want.size || want.has(Number(r.pr))))
    .map((r) => ({ number: Number(r.pr), carIssue: r.car_issue == null ? null : Number(r.car_issue), headRefOid: r.head ?? null, mergedAt: r.merged_at }))
    .sort((a, b) => a.number - b.number);
}

/** @param {{ remaining: number, reset: number } | null | undefined} core the host's `budget`; none: no wait @param {number} [now] ms */
export function waitFor(core, now = Date.now()) {
  if (!core || Number(core.remaining) >= FLOOR) return 0;
  return Math.max(0, Number(core.reset) * 1000 - now) + 5_000;
}

/** A host that names no budget has none to wait for. @param {import('../lib/code-host/port.mjs').CodeHost} codeHost */
export function budgetOf(codeHost) {
  const said = codeHost.budget();
  return said.ok === false && said.reason === 'unsupported' ? null : valueOf(said);
}

/** @param {ReturnType<typeof parseMainLog>} parsed @param {Iterable<string>} seen */
export function unseenCommits(parsed, seen) {
  const have = new Set(seen);
  return parsed.filter((c) => !have.has(c.sha));
}

/**
 * This repository's loaded commits: its own rows, and the first deployment's rows from before it stamped them.
 * @param {Array<Record<string, any>>} rows main_commits' sha, path, repo @param {{ stamp?: string | null, first?: boolean }} [o]
 */
export function seenShas(rows, { stamp = repoStamp(), first = !config().deployment } = {}) {
  return new Set(rows.filter((r) => r.path == null && (r.repo === stamp || (r.repo == null && first))).map((r) => String(r.sha)));
}

/** @param {string} cwd @param {string[]} args */
const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 120_000 });

async function loadCars({ only, dryRun, again = false, since = null }) {
  const { codeHost } = portsOn();
  const token = gcloudToken();
  const rows = await query('SELECT pr, car_issue, head, merged_at FROM `{{project}}.{{dataset}}.cars_latest`', { token });
  const todo = planPrs(rows, only, since);
  console.log(`${rows.length} PRs in cars_latest, ${todo.length} merged to load${again ? ', each diff written again' : ''}${dryRun ? ' (dry run)' : ''}`);
  if (dryRun) return;
  const tally = { written: 0, seen: 0, empty: 0, failed: [] };
  for (const node of todo) {
    const wait = waitFor(budgetOf(codeHost));
    if (wait) {
      console.log(`  GitHub's REST budget is low: waiting ${Math.round(wait / 60_000)} min for its reset`);
      sleepSync(wait);
    }
    if (!node.headRefOid) node.headRefOid = valueOf(codeHost.pr(node.number, ['head']))?.head ?? null;
    const r = await recordRailgun(node, { carIssue: node.carIssue, source: 'backfill', again });
    if (!r.ok) tally.failed.push(node.number);
    else if (r.skipped === 'seen') tally.seen += 1;
    else if (r.skipped) tally.empty += 1;
    else tally.written += 1;
    const what = r.ok ? (r.skipped ?? `diff ${r.written?.car_diffs ?? 0}, commits ${r.written?.car_commits ?? 0}`) : `FAILED ${r.error}`;
    console.log(`  #${node.number}${node.carIssue ? ` (car #${node.carIssue})` : ''}: ${what}`);
    sleepSync(PAUSE_MS);
  }
  console.log(`done: ${tally.written} PRs written, ${tally.seen} already whole, ${tally.empty} with nothing to write, ${tally.failed.length} failed${tally.failed.length ? ` (${tally.failed.join(', ')}: run again)` : ''}`);
  if (tally.failed.length) process.exitCode = 1;
}

/** main's head and first-parent commits; a shallow clone is refused. @param {string} cwd @param {boolean} build */
function mainLog(cwd, build) {
  if (!build) execFileSync('git', ['fetch', '--quiet', 'origin', 'main'], { cwd, stdio: 'inherit', timeout: 120_000 });
  if (git(cwd, ['rev-parse', '--is-shallow-repository']).trim() === 'true') throw new Error('the clone is shallow: its oldest commits would be counted against parents it does not hold; fetch its whole history first (git fetch --unshallow)');
  const head = git(cwd, ['rev-parse', '--verify', `${build ? 'HEAD' : 'origin/main'}^{commit}`]).trim();
  return { head, parsed: parseMainLog(git(cwd, [...MAIN_LOG_ARGS, head])) };
}

const LOAD_MAIN = { dryRun: false, again: false, build: false, fetchImpl: fetch, read: tableRows, write: record, now: () => new Date(), log: console.log };

/**
 * The checkpoint is written last, a run with nothing to load included: it says the collection completed (#1071).
 * @param {Partial<typeof LOAD_MAIN> & { cwd?: string }} [o]
 */
export async function loadMain(o = {}) {
  const { dryRun, again, build, fetchImpl, read, write, now, log } = { ...LOAD_MAIN, ...o };
  const { head, parsed } = mainLog(o.cwd ?? process.cwd(), build);
  const token = build ? await metadataToken(fetchImpl) : gcloudToken();
  const seen = seenShas(await read('main_commits', ['sha', 'path', 'repo'], { token, fetchImpl }));
  const todo = again ? parsed : unseenCommits(parsed, seen);
  const rows = mainRows(todo);
  log(`${parsed.length} first-parent commits of main at ${head.slice(0, 8)}, ${seen.size} already loaded: ${todo.length} to load, ${rows.length} rows${dryRun ? ' (dry run)' : ''}`);
  if (dryRun) return;
  if (rows.length) {
    const result = await write({ main_commits: rows }, { token });
    if (!result.ok) throw new Error(`main_commits not written: ${result.error} (run again: the commits written are skipped)`);
    log(`done: ${result.written.main_commits ?? 0} rows`);
  }
  const mark = await write({ journal_identity: [{ key: CHECKPOINT, value: head, recorded_at: now().toISOString() }] }, { token });
  if (!mark.ok) throw new Error(`the collection's checkpoint not written: ${mark.error}`);
  log(`checkpoint: main_commits collected at ${head.slice(0, 8)}`);
}

if (isMain(import.meta.url)) {
  const { values: a } = parseArgs({ options: { prs: { type: 'string' }, main: { type: 'boolean', default: false }, again: { type: 'boolean', default: false }, since: { type: 'string' }, 'dry-run': { type: 'boolean', default: false }, build: { type: 'boolean', default: false } } });
  if (a.build && !a.main) {
    console.error('--build is the nightly\'s --main run, never a load of cars');
    process.exit(2);
  }
  const only = String(a.prs ?? '')
    .split(',')
    .map((n) => Number(n.trim()))
    .filter(Boolean);
  const run = a.main ? loadMain({ dryRun: a['dry-run'], again: a.again, build: a.build }) : loadCars({ only, dryRun: a['dry-run'], again: a.again, since: a.since ?? null });
  run.catch((error) => {
    console.error(`backfill failed: ${error.message}`);
    process.exitCode = 1;
  });
}
