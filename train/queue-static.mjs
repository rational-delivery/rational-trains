// The queue's cloud run of the tree being merged, and what it does without an enforced static tool's result: one more run,
// then a hold, into main (#1700) and into a train branch (#2341) alike.
import { missingOnly } from '../ci/static/ratchet.mjs';
import { readJson } from '../lib/files.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { cloudRunCache, newToolLines, unreadTools } from './queue-skip.mjs';

/** @typedef {{ tool: string, reason: string }[]} Tools */
/** @typedef {{ sh: Function, target: string, readCache: (file: string) => any, file: string, log: (line: string) => void }} Run */

/** Into main a release run (`--release`), whose static analysis also fails on slack below a baseline. @param {string} target */
export const cloudTestArgs = (target) => (target === 'main' ? ['--release', 'release-queue'] : ['release-queue']);

/** Only this run's own summary counts: a wrapper that stopped before writing one leaves the last run's there. */
const ownRun = (/** @type {any} */ now, /** @type {string | null} */ before) => (now?.run && now.run !== before ? now : null);

/** A failure's evidence, given the report its own run wrote (#2115); null with none. @param {any} error @param {any} own */
function withReport(error, own) {
  const evidence = error?.evidence ?? null;
  if (evidence && own?.report) evidence.report = own.report;
  return evidence;
}

const UNREAD = [{ tool: 'the static analysis', reason: "the run's summary could not be read" }];

/** The enforced tools a passed run has no result of, all of them where its record came with no summary; a release fails without one, so only a train branch's run is read. @param {Run} o @param {() => any} own @returns {Tools} */
function passedWithout({ target, log }, own) {
  if (target === 'main') return [];
  const record = own();
  newToolLines(record).forEach(log);
  if (record) return record.staticAnalysis ? unreadTools(record) : UNREAD;
  log(`== the queue's run into ${target} left no record of its own: whether every enforced static tool ran is not known (#2341)`);
  return [];
}

/** One run: what it threw, and the enforced tools whose missing result alone stands between it and the merge. @param {Run} o @returns {{ error: any, tools: Tools, evidence: any }} */
function runOnce(o) {
  const { sh, target, readCache, file } = o;
  const before = readCache(file)?.run ?? null;
  const own = () => ownRun(readCache(file), before);
  try {
    sh(`${systemPrefix()}ci/cloud-test.sh`, cloudTestArgs(target), { inherit: true, log: `${file.replace(/\.json$/, '')}.log` });
  } catch (error) {
    const record = own();
    return { error, tools: (record && missingOnly(record)) ?? [], evidence: withReport(error, record) };
  }
  return { error: null, tools: passedWithout(o, own), evidence: null };
}

/** What the queue says of a run without a result, the first time and the second. @param {string} target @param {Tools} tools */
function wordsOf(target, tools) {
  const said = tools.map((t) => `${t.tool} (${t.reason})`).join('; ');
  if (target !== 'main') return { once: `the queue's run into ${target} has no result of ${said}; running the cloud tests once more (#2341)`, twice: `the queue's run into ${target} has no result of ${said} twice` };
  const why = `because an enforced static tool did not run: ${said}`;
  return { once: `the release run failed only ${why}; running the cloud tests once more (#1700)`, twice: `the release run failed twice ${why}` };
}

/**
 * A run with no result of an enforced tool, failed for that alone or passed into a train branch, is run once more, and a
 * second such run throws; any other failure throws at once. Its output is kept beside the run's cache, and a failure carries
 * it with the report this run wrote (#2115).
 * @param {{ sh: Function, target: string, log?: (line: string) => void, readCache?: (file: string) => any, cacheFile?: string | null }} o
 */
export function runCloudTests({ sh, target, log = () => {}, readCache = readJson, cacheFile = null }) {
  const file = cacheFile ?? cloudRunCache(sh('git', ['branch', '--show-current']).trim());
  for (let attempt = 1; ; attempt += 1) {
    const { error, tools, evidence } = runOnce({ sh, target, readCache, file, log });
    if (!tools.length) {
      if (error) throw error;
      return;
    }
    const words = wordsOf(target, tools);
    if (attempt > 1) throw Object.assign(new Error(words.twice), { evidence });
    log(`== ${words.once}`);
  }
}
