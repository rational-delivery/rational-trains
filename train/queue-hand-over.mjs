// @ts-check
// A car enters the queue into its train's branch only with its lane's hand-over, `ready` at the head it merges (#2620): the
// file car-result.mjs put into the inbox (#1854), or its row in the journal, read where it is written, never its pulled copy.
import { freshThroughMerges } from '../cloud-reviewer/lib/fresh-merges.mjs';
import { repoOf } from '../lib/config.mjs';
import { newestResult, openInbox } from '../lib/inbox.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { gcloudToken, ofRepo, query } from '../quality/journal.mjs';
import { qualityOff } from '../quality/record.mjs';
import { releaseFiles, withOrca, writtenFiles } from './release-files.mjs';

/** @typedef {(cmd: string, args: string[]) => string} Sh */
/** @typedef {{ head: string, status: string, block: string | null }} HandOver */
/** @typedef {(head: unknown) => boolean} At */
/** @typedef {(at: At, limit?: number) => Promise<HandOver | null>} Read a store's newest hand-over at a head `at` takes, its calls stopped after `limit` ms */
/** @typedef {{ found: HandOver | null, unread: string[] }} Seen */

// car-result.mjs's kind and stage, named here: an import would put it under every lane test (#1230).
const CAR_RESULT = 'car-result';
const HANDED_BACK = 'handed_back';
const AGAIN_MS = 60_000;
const PAUSE_MS = 10_000;
const MOST_BUILT = 20;
/** The queue's own release-files commit, as release-queue.mjs words it. */
const RELEASE_COMMIT = /^chore: release.* through the queue \(#614\)$/;

const why = (/** @type {unknown} */ error) => String(error instanceof Error ? error.message : error).split('\n')[0].slice(0, 160);
const short = (/** @type {string} */ sha) => sha.slice(0, 12);

/** @param {(args: string[]) => string} git @param {string} commit @param {string[]} files */
function releaseCommit(git, commit, files) {
  const [subject, ...changed] = git(['log', '-1', '--format=%s', '--name-only', '--no-renames', commit]).split('\n').filter(Boolean);
  return RELEASE_COMMIT.test(subject) && changed.every((f) => files.includes(f));
}

/**
 * `head`, then each commit it was built from by the queue's work alone: a merge of the target that is git's own, tree for
 * tree, or the release-files commit. A merge with a conflict is never one, whoever resolved it.
 * @param {{ sh: Sh, head: string, target: string, files?: string[] }} o @returns {string[]}
 */
export function builtFrom({ sh, head, target, files = writtenFiles(withOrca(releaseFiles(), () => true)) }) {
  const git = (/** @type {string[]} */ args) => sh('git', args);
  const base = /** @type {any} */ (target);
  const heads = [head];
  for (let at = head; heads.length <= MOST_BUILT; heads.push(at)) {
    const [own, brought] = git(['rev-list', '--parents', '-n', '1', at]).trim().split(/\s+/).slice(1);
    const queues = own && (brought ? freshThroughMerges({ reportHead: own, prHead: at, base, git, maxMerges: 1 }) : releaseCommit(git, at, files));
    if (!queues) break;
    at = own;
  }
  return heads;
}

/** A status row's `ready`, or `blocked: <why>`. @param {unknown} head @param {unknown} detail @returns {HandOver} */
function handOverOf(head, detail) {
  const [status, ...block] = String(detail ?? '').split(': ');
  return { head: String(head), status, block: block.join(': ') || null };
}

/** @param {number} [limit] @returns {typeof fetch | undefined} */
const fetchWithin = (limit) => {
  if (limit === undefined) return undefined;
  const signal = AbortSignal.timeout(Math.max(1, limit));
  return (url, init) => fetch(url, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal });
};

/**
 * The inbox first: the station appends a file's row before it claims the file, so one gone from there is in the journal. A
 * row names its car since 0.8.0 (car-issue.mjs); one that names none counts, and the query names no column a table may lack.
 * @param {{ car: number, pr: number, env: NodeJS.ProcessEnv, open?: typeof openInbox, queryImpl?: typeof query, token?: () => string }} o @returns {Record<string, Read>}
 */
export function storesOf({ car, pr, env, open = openInbox, queryImpl = query, token = gcloudToken }) {
  const sql = `SELECT * FROM \`{{project}}.{{dataset}}.car_events\` WHERE stage = '${HANDED_BACK}' AND pr = ${Math.trunc(pr)} AND event_id NOT LIKE '%:refused:%' AND event_id NOT LIKE '%:running:%' AND ${ofRepo(null, { raw: true })} ORDER BY ts DESC`;
  return {
    'the inbox': async (at, limit) => {
      const repo = repoOf(env);
      const file = await newestResult({ box: open({ env, fetchImpl: fetchWithin(limit) }), kind: CAR_RESULT, match: (f) => f.repo === repo && f.subject?.car === car && f.subject?.pr === pr && at(f.subject?.head) });
      const id = `${pr}:${HANDED_BACK}:${file?.subject.head}:${file?.subject.hand_back}`;
      return file && handOverOf(file.subject.head, file.rows.car_events?.find((/** @type {Record<string, unknown>} */ r) => r.event_id === id)?.detail);
    },
    'the journal': async (at, limit) => {
      const row = (await queryImpl(sql, { token: token(), from: 'write', fetchImpl: fetchWithin(limit) })).find((r) => at(r.head) && Number(r.car_issue ?? car) === car);
      return row ? handOverOf(row.head, row.detail) : null;
    },
  };
}

/** @param {Record<string, Read>} stores @param {At} at @param {number} [limit] @returns {Promise<Seen>} */
async function look(stores, at, limit) {
  const unread = [];
  for (const [name, read] of Object.entries(stores)) {
    try {
      const found = await read(at, limit);
      if (found) return { found, unread };
    } catch (error) {
      unread.push(`${name}: ${why(error)}`);
    }
  }
  return { found: null, unread };
}

/** @typedef {{ log: (line: string) => void, clock: () => number, sleep: (ms: number) => Promise<unknown> }} Wait */

/** An unread store is read again for a minute at most, its target's release lock being held. @param {Record<string, Read>} stores @param {At} at @param {Wait} o @returns {Promise<Seen>} */
async function settled(stores, at, { log, clock, sleep }) {
  let seen = await look(stores, at);
  const end = clock() + AGAIN_MS;
  while (!seen.found && seen.unread.length && clock() + PAUSE_MS < end) {
    log(`== hand-over: ${seen.unread.join('; ')}: reading again in ${PAUSE_MS / 1000} s, for ${Math.round((end - clock()) / 1000)} s more at most`);
    await sleep(PAUSE_MS);
    seen = await look(stores, at, end - clock());
  }
  return seen;
}

/**
 * Null when the car may go on; an unread store is a hold, never a missing hand-over.
 * @param {{ car: number, pr: number, target: string, head: string, sh: Sh, env?: NodeJS.ProcessEnv, stores?: Record<string, Read>, files?: string[] } & Partial<Wait>} o
 * @returns {Promise<string | null>}
 */
export async function handOverRefusal({ car, pr, target, head, sh, env = process.env, stores = storesOf({ car, pr, env }), files, log = (l) => process.stdout.write(`${l}\n`), clock = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  if (qualityOff(env)) {
    log('== the hand-over check is off: RT_QUALITY_OFF=1 writes no hand-over, so none is asked for (#2620)');
    return null;
  }
  const heads = builtFrom({ sh, head, target, files });
  const { found, unread } = await settled(stores, (h) => heads.includes(String(h)), { log, clock, sleep });
  if (found?.status === 'ready') {
    log(`== hand-over: #${car} is handed back ready at ${short(found.head)}${found.head === head ? '' : `, which the queue built ${short(head)} from`}`);
    return null;
  }
  const write = `once the car is ready at this head, its lane (or the conductor) writes it from the car's worktree, \`node ${systemPrefix()}train/car-result.mjs --car ${car} --pr ${pr} --status ready\`, then run the queue again; nothing was released`;
  if (found) return `#${car}'s hand-over at ${short(found.head)} is ${found.status || 'of no status'}${found.block ? `: ${found.block}` : ''}: ${write}`;
  if (unread.length) return `#${car}'s hand-over could not be read (${unread.join('; ')}): the car is held at its start, not refused; nothing was released; run the queue again`;
  const older = (await look(stores, () => true)).found;
  if (older) return `#${car}'s hand-over is stale: it is at ${short(older.head)}, and PR #${pr}'s head is ${short(head)}: ${write}`;
  return `#${car} has no hand-over at PR #${pr}'s head ${short(head)} (#2620): ${write}`;
}

/** The queue's start step into a train branch: a refusal throws, step `start`, and the next run takes the car again. @param {Parameters<typeof handOverRefusal>[0]} o */
export async function checkHandOver(o) {
  const refused = await handOverRefusal(o);
  if (refused) throw Object.assign(new Error(refused), { step: 'start' });
}
