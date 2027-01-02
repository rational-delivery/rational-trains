// @ts-check
// The release PR into main waits for Codex's review of its own commits, the release commit and anything after the
// train's last car merge, at its exact head (#2117).
import { failureOf } from '../cloud-reviewer/lib/ladder.mjs';
import { closeoutOff, RELEASE_SOURCE } from '../cloud-reviewer/lib/train-run.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { readTrainReviews } from '../quality/train-reviews.mjs';
import { checkRedChecks } from './queue-red-checks.mjs';
import { coAuthorOf } from './settings.mjs';

export { checkRedChecks, coAuthorOf };

/** @typedef {import('../lib/code-host/port.mjs').Ci} Ci */
/** @typedef {import('../lib/code-host/port.mjs').IssueTracker} Tracker */
/** @typedef {import('./queue-red-checks.mjs').Clock} Clock */

const CLEARED = ['false', 'design', 'test'];

/** @typedef {{ pr: number | null, head: string, gate?: string, changedRead?: number | null, changedFiles?: number | null }} Row */
/** @typedef {{ id: string, pr: number | null, head: string, severity: string, verdict?: string }} Finding */
/** @typedef {{ source?: string, runAt: string, prs?: Row[], findings?: Finding[] }} ReviewRun */

/** @param {number} pr @param {number} train */
export const releaseReviewCommand = (pr, train) => `node ${systemPrefix()}cloud-reviewer/codex-train.mjs --train ${train} --release ${pr} --post ` + '<the close-out issue>';

export const isTrainBranch = (/** @type {unknown} */ branch) => /^train\/./.test(String(branch ?? ''));

const stop = (/** @type {string} */ why) => Object.assign(new Error(why), { step: 'start' });
const said = (/** @type {unknown} */ error) => String(error instanceof Error ? error.message : error).split('\n')[0].slice(0, 200);

/**
 * Null when the newest codex-release run of PR `pr` at `head` happened and left no P0 to P2 finding open; else why not.
 * @param {{ pr: number, train: number, head: string, store: { runs?: ReviewRun[] } }} o
 * @returns {string | null}
 */
export function releaseReviewRefusal({ pr, train, head, store }) {
  const at = `the release PR #${pr} at ${head.slice(0, 7)}`;
  const command = releaseReviewCommand(pr, train);
  const mine = (/** @type {{ pr: number | null, head: string }} */ x) => x.pr === pr && x.head === head;
  const run = (store.runs ?? [])
    .filter((r) => r.source === RELEASE_SOURCE && (r.prs ?? []).some(mine))
    .sort((a, b) => Date.parse(a.runAt) - Date.parse(b.runAt))
    .at(-1);
  if (!run) return `no Codex review of ${at}: run ${command}`;
  const row = /** @type {Row} */ ((run.prs ?? []).find(mine));
  if (failureOf(row.gate, row)) return `the Codex review of ${at} failed: ${row.gate}; mend it, then run ${command}. Codex has no stand-in at the close-out (#2100)`;
  const open = (run.findings ?? []).filter((f) => mine(f) && f.severity !== 'P3' && !CLEARED.includes(String(f.verdict)));
  if (!open.length) return null;
  const listed = open.map((f) => `${f.id} (${f.severity}, ${f.verdict ?? 'no verdict'})`).join(', ');
  return `the Codex review of ${at} has P0 to P2 findings not judged false, design or test: ${listed}. Verify each, then node ${systemPrefix()}quality/train-reviews.mjs --train ${train} --verdict ${open[0].id}=false:` + '<why>; a real one is fixed on the train branch and the release made again';
}

/**
 * Throws the refusal, step `start`, as checkReviews does; passes with a line where RT_CLOSEOUT_REVIEWERS leaves Codex out.
 * @param {{ pr: number, train: number, head: string, log: (line: string) => void, read?: (train: number) => { runs?: ReviewRun[] }, off?: () => string | null }} o
 */
export async function checkReleaseReview({ pr, train, head, log, read = readTrainReviews, off = () => closeoutOff('codex') }) {
  let offLine;
  try {
    offLine = off();
  } catch (error) {
    throw stop(`the release review: ${said(error)}; nothing was released`);
  }
  if (offLine) return void log(`== the release review: ${offLine.replace(/^== /, '')}; no Codex review holds PR #${pr}`);
  let store;
  try {
    store = read(train);
  } catch (error) {
    throw stop(`the release review: train #${train}'s review record could not be read (${said(error)}); nothing was released`);
  }
  const why = releaseReviewRefusal({ pr, train, head, store });
  if (why) throw stop(why);
  log(`== the release review: Codex read PR #${pr} at ${head.slice(0, 7)}, and none of its P0 to P2 findings is open`);
}

/** @typedef {import('./queue-ci.mjs').Run} Run */
/** @typedef {(o: { pr: number, train: number, head: string, log: (line: string) => void }) => Promise<void>} Check */

/**
 * The queue's own commits made a new head: it merges only once Codex has read that head too. A refusal publishes it on
 * the PR first, so the review and the next run start from it.
 * @param {{ check: Check, pr: number, train: number, head: string, carHead: string, run: Run, dryRun: boolean, publish: () => string, log: (line: string) => void }} o
 */
async function checkCandidate({ check, pr, train, head, carHead, run, dryRun, publish, log }) {
  if (head === carHead) return;
  log(`== the release review of the merge candidate ${head.slice(0, 7)}`);
  try {
    await check({ pr, train, head, log });
  } catch (error) {
    if (!dryRun) run.candidate = { sha: head, ref: publish() };
    throw Object.assign(new Error(`the merge candidate ${head.slice(0, 7)}, published as the PR's head: ${String(error instanceof Error ? error.message : error).split('\n')[0]}`), { step: 'start', merged: false });
  }
}

/** @typedef {{ head: string, carHead: string, run: Run, dryRun: boolean, publish: () => string }} Candidate */
/** @typedef {typeof checkRedChecks} RedChecks */

const NO_HOLD = Object.freeze({ start: async (/** @type {string} */ _head) => {}, candidate: async (/** @type {Candidate} */ _o) => {}, letThrough: () => '' });

/**
 * The red-check gate on the final candidate (#2155): one the queue made is published first, so the CI's checks
 * run on it; a hold leaves it published, as the PR's head, nothing merged. `letThrough` is the release comment's
 * sentence on the checks the owner's lines let through.
 * @param {{ red: RedChecks, ci: Ci, body?: () => string, tracker?: Tracker, pr: number, train: number, clock?: Clock, log: (line: string) => void }} o
 */
function redGate({ red, ci, body, tracker, pr, train, clock, log }) {
  /** @type {string[]} */
  const through = [];
  const readBody = () => String(body?.() ?? '');
  return {
    candidate: async (/** @type {Candidate} */ { head, carHead, run, dryRun, publish }) => {
      if (head !== carHead && !dryRun && !run.pushing) run.candidate = { sha: head, ref: publish() };
      try {
        through.push(...(await red({ pr, train, head, ci, readBody, tracker, dryRun, clock, log })));
      } catch (error) {
        throw Object.assign(error instanceof Error ? error : new Error(String(error)), { step: 'start', merged: false });
      }
    },
    letThrough: () => (through.length ? ` The owner's **Allowed red:** lines let through ${through.join('; ')} (#2155).` : ''),
  };
}

/**
 * A train's release PR into main (a train/… head) wants its train; `check` holds it at its head, then at the merge
 * candidate the queue's own commits make, and `red` holds that candidate on its checks; any other PR meets no hold.
 * `body` reads the train issue, where the owner's **Allowed red:** lines are, and `tracker` who wrote them (#2963).
 * @param {{ today: boolean, branch: string, train: number | null, pr: number, check?: Check | null, red?: RedChecks | null, body?: () => string, tracker?: Tracker, ci: Ci, clock?: Clock, log: (line: string) => void }} o
 */
export function releaseHoldOf({ today, branch, train, pr, check, red, body, tracker, ci, clock, log }) {
  if (!today || !isTrainBranch(branch)) return NO_HOLD;
  if (!(Number.isInteger(train) && Number(train) > 0)) throw stop(`a train's release PR into main is checked against its train: node ${systemPrefix()}train/release-queue.mjs --pr ${pr} --train ` + '<the train issue>');
  if (!check && !red) return NO_HOLD;
  const t = Number(train);
  const gate = red ? redGate({ red, ci, body, tracker, pr, train: t, clock, log }) : null;
  return {
    start: async (/** @type {string} */ head) => check?.({ pr, train: t, head, log }),
    candidate: async (/** @type {Candidate} */ o) => {
      if (check) await checkCandidate({ ...o, check, pr, train: t, log });
      await gate?.candidate(o);
    },
    letThrough: () => gate?.letThrough() ?? '',
  };
}
