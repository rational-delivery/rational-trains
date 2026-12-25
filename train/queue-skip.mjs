import path from 'node:path';

import { cacheDir, readJson } from '../lib/files.mjs';
import { systemLanes } from '../lib/product.mjs';
import { gcloudToken, ofRepo, query } from '../quality/journal.mjs';
import { record } from '../quality/record.mjs';
import { eventRow } from '../quality/reviews.mjs';

/**
 * @typedef {{ source: 'journal' | 'report', run: string, commit: string, verdict: string | null, exit: number | null, dirty: boolean, coverage: boolean, report: string | null, narrowed: boolean, incomplete?: string | null, base?: string | null, said?: string[] }} CarRun  `incomplete`: why its static results are not known whole; `base`: what they were compared with, where its record says (#2341); `said`: newToolLines'
 */

/** @param {string} branch @param {NodeJS.ProcessEnv} [env] */
export const cloudRunCache = (branch, env = process.env) => path.join(cacheDir('cloud-test', { env }), `${String(branch || 'detached').replace(/[^A-Za-z0-9_.-]/g, '-').slice(0, 100)}.json`);

const yes = (v) => v === true || v === 'true';
const exitOf = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const lanesRunHere = () => {
  try {
    return systemLanes() === 'run';
  } catch {
    return true;
  }
};
const unrun = (/** @type {any} */ record) => (record?.staticAnalysis?.tools ?? []).filter((/** @type {any} */ t) => t.state === 'did not run' && t.mode === 'enforce');
/**
 * The enforced static tools a run's record has no result of; one only not installed, or whose declaration the merge base has not
 * got yet (#2742), is not among them, since no second run gives it. @param {any} record @returns {{ tool: string, reason: string }[]}
 */
export const unreadTools = (record) =>
  unrun(record).filter((/** @type {any} */ t) => !t.notInstalled && !t.newTool).map((/** @type {any} */ t) => ({ tool: t.tool, reason: t.reason }));
/** The line that names the enforced tools the branch itself adds, which no run reads before its merge; none for none. @param {any} record @returns {string[]} */
export const newToolLines = (record) =>
  unrun(record).filter((/** @type {any} */ t) => t.newTool).map((/** @type {any} */ t) => `== static: ${t.tool} is new on this branch, its declaration not at the merge base yet: no result of it is asked for before the merge (#2742)`);
/** What the record of `run` says of its static results: why not every enforced tool's is there, null where it is, and their base. @param {any} record @param {string} run @returns {Pick<CarRun, 'incomplete' | 'base' | 'said'>} */
function staticOf(record, run) {
  if (record?.run !== run) return { incomplete: 'its own record is not on this machine' };
  // The code host's own run (ci-status.mjs) never carries them.
  if (!record.staticAnalysis && record.source !== 'ci') return { incomplete: 'its record has no static results' };
  const base = record.staticAnalysis?.base;
  const said = newToolLines(record);
  return { ...(said.length ? { said } : {}), incomplete: unreadTools(record).map((t) => `${t.tool} did not run (${t.reason})`).join('; ') || null, ...(base === undefined ? {} : { base }) };
}
/** Why a passed run is not reused for `target`; null where it is. On another base it never judged what the car lowered or raised (#2341). @param {CarRun} run @param {string} target */
const unfit = ({ incomplete, base }, target) => incomplete || (base === undefined || base === `origin/${target}` ? null : `its static analysis compared with ${base ?? 'no known base'}, not origin/${target}`);
/** @param {any} c the run's own record @returns {CarRun | null} */
function ownRun(c) {
  if (!c?.run) return null;
  const commit = String(c.commit ?? '');
  return { source: 'report', run: String(c.run), commit, verdict: c.verdict ?? null, exit: exitOf(c.exit), dirty: commit.endsWith('-dirty'), coverage: yes(c.coverageBuild), report: c.report ?? null, narrowed: c.selection?.lanes?.scope === 'affected' };
}
const rowNarrowed = (/** @type {unknown} */ scope, /** @type {() => boolean} */ lanesRun) => scope === 'affected' && lanesRun();

/**
 * The newer of the journal's and the run's own record, so a missed journal write never hides a later run. `narrowed`: the system's
 * lanes ran affected (#1229); the journal's one `scope` cannot tell them from Vitest's, so where they run an affected row is narrowed.
 * @param {string} branch
 * @param {{ cacheFile?: string | null, queryImpl?: Function, token?: () => string, readCache?: (file: string) => any, lanesRun?: () => boolean }} [o]
 * @returns {Promise<CarRun | null>}
 */
export async function carLastRun(branch, { cacheFile = cloudRunCache(branch), queryImpl = query, token = gcloudToken, readCache = readJson, lanesRun = lanesRunHere } = {}) {
  let journal = null;
  try {
    const [row] = await queryImpl(`SELECT run_id, \`commit\`, verdict, exit_code, dirty, coverage_build, report_url, scope FROM \`{{project}}.{{dataset}}.test_runs_latest\` WHERE branch = @branch AND NOT IFNULL(coverage_build, FALSE) AND ${ofRepo()} ORDER BY started_at DESC LIMIT 1`, { token: token(), params: { branch }, from: 'write' });
    if (row?.run_id) journal = { source: 'journal', run: String(row.run_id), commit: String(row.commit ?? ''), verdict: row.verdict ?? null, exit: exitOf(row.exit_code), dirty: yes(row.dirty), coverage: yes(row.coverage_build), report: row.report_url ?? null, narrowed: rowNarrowed(row.scope, lanesRun) };
  } catch {
    // Unreadable: the run's own record alone decides.
  }
  const record = cacheFile ? readCache(cacheFile) : null;
  const newest = [journal, ownRun(record)].filter((r) => r !== null).sort((a, b) => (a.run < b.run ? 1 : a.run > b.run ? -1 : 0))[0];
  return newest ? { ...newest, ...staticOf(record, newest.run) } : null;
}

export const passedOnHead = (run, head) => Boolean(run?.run) && /^[0-9a-f]{7,40}$/.test(run.commit) && String(head).startsWith(run.commit) && !run.dirty && !run.coverage && run.verdict === 'PASSED' && run.exit === 0;

/**
 * Into a train branch only, never main (the release gate always runs), and never after a run whose system lanes ran affected:
 * the queue's run stays full (#1229). Nor one whose own record lacks an enforced static tool's result, or compared with another base (#2341). Any doubt is null.
 * @param {{ sh: Function, target: string, head: string, carHead: string, lastRun?: ((branch: string) => Promise<CarRun | null>) | null, log?: (line: string) => void }} o
 * @returns {Promise<CarRun | null>}
 */
export async function passedBefore({ sh, target, head, carHead, lastRun = null, log = () => {} }) {
  if (target === 'main' || !lastRun || !head || head !== carHead) return null;
  try {
    const branch = sh('git', ['branch', '--show-current']).trim();
    const run = branch ? await lastRun(branch) : null;
    if (!passedOnHead(run, head) || run.narrowed) return null;
    const why = unfit(run, target);
    if (why) {
      log(`== run ${run.run} passed on ${head.slice(0, 8)} and is not reused: ${why}; the tests run (#2341)`);
      return null;
    }
    // The short commit names exactly this one: an ambiguous or another object fails the read or differs.
    return sh('git', ['rev-parse', '--verify', '--quiet', `${run.commit}^{commit}`]).trim() === head ? run : null;
  } catch {
    return null;
  }
}

const skippedLine = (run, head) => `tests: skipped, run ${run.run} already passed on ${head.slice(0, 8)}`;

/**
 * Never throws.
 * @param {{ sh: Function, target: string, head: string, carHead: string, lastRun?: Function | null, pr: number, log: (line: string) => void, recordImpl?: Function }} o
 * @returns {Promise<{ run: string, sha: string, line: string } | null>}
 */
export async function skipIfPassed({ sh, target, head, carHead, lastRun = null, pr, log, recordImpl = record }) {
  const passed = await passedBefore({ sh, target, head, carHead, lastRun, log });
  if (!passed) return null;
  for (const line of passed.said ?? []) log(line);
  const skipped = { run: passed.run, sha: head, line: skippedLine(passed, head) };
  log(`== ${skipped.line} (from the ${passed.source === 'journal' ? "journal's test_runs" : "run's own record"}; the merge changed nothing, #1780)`);
  try {
    await recordImpl({ car_events: [eventRow({ id: `${pr}:tests_skipped:${head}`, stage: 'tests_skipped', ts: new Date(), pr, head, detail: 'already passed', link: passed.report, source: 'release-queue' })].filter(Boolean) });
  } catch {
    // The ride's event never stops a release.
  }
  return skipped;
}
