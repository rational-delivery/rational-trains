// @ts-check
import { ciChecks, patient, testSource } from '../ci/ci-status.mjs';
import { portsOf, productRepo, valueOf } from '../lib/code-host/hosts.mjs';
import { loadSettings } from '../lib/settings.mjs';
import { pushLanded } from './queue-back.mjs';

/** @typedef {import('../ci/ci-status.mjs').TestSource} TestSource */
/** @typedef {import('../ci/ci-status.mjs').CiSource} CiSource */
/** @typedef {import('../lib/code-host/port.mjs').CodeHost} CodeHost */
/** @typedef {import('../lib/code-host/port.mjs').Ci} Ci */
/** @typedef {{ carHead: string | null, made: string | null, pushing: boolean, candidate?: { sha: string, ref: string } }} Run */
/** @typedef {(name: string, fn: () => Promise<unknown>) => Promise<unknown>} Step */
/** @typedef {(cmd: string, args: string[], opts?: object) => string} Sh */
/** @typedef {{ step: Step, sh: Sh, pr: number, head: string, run: Run, log: (line: string) => void, skipped: unknown, dryRun: boolean, clock?: Parameters<typeof patient>[2], host?: CodeHost, ci?: Ci }} CiOptions */

export const CI_STEP = 'CI tests on the tree being merged';

/** The product's three ports over the queue's own runner. @param {Sh} sh */
export const portsOver = (sh) => portsOf(productRepo(), { sh });

/** A train's body as its issue has it now; one that is not there throws. @param {import('../lib/code-host/port.mjs').IssueTracker} tracker @param {number} train @returns {string} */
export function trainBody(tracker, train) {
  const found = valueOf(tracker.issue(train, ['body']));
  if (!found) throw new Error(`the tracker has no issue #${train}`);
  return found.body;
}

/** Giving up costs a whole second queue run, so waiting longer is never the dearer choice. */
export const HEAD_WAIT_MS = 120_000;
export const HEAD_POLL_MS = 3_000;

/**
 * A merge asked before GitHub moved the head is refused; throws, nothing merged, when the wait runs out.
 * @param {{ pr: number, head: string, sh: Sh, sleep?: (ms: number) => Promise<unknown>, clock?: () => number, waitMs?: number, pollMs?: number, log?: (line: string) => void, host?: CodeHost }} o
 */
export async function waitForHead({ pr, head, sh, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), clock = () => Date.now(), waitMs = HEAD_WAIT_MS, pollMs = HEAD_POLL_MS, log = () => {}, host = portsOver(sh).codeHost }) {
  const deadline = clock() + waitMs;
  let seen = '';
  for (let polls = 1; ; polls += 1) {
    try {
      seen = valueOf(host.field(pr, 'head'));
    } catch (error) {
      seen = `unreadable (${String(/** @type {any} */ (error)?.message ?? error).split('\n')[0].slice(0, 80)})`;
    }
    if (seen === head) {
      if (polls > 1) log(`== GitHub shows PR #${pr} at ${head.slice(0, 8)} after ${polls} looks`);
      return polls;
    }
    if (clock() >= deadline) throw new Error(`GitHub still shows PR #${pr} at ${/^[0-9a-f]{40}$/.test(seen) ? seen.slice(0, 8) : seen}, ${Math.round(waitMs / 1000)} s after the push of ${head.slice(0, 8)}; nothing was merged: run the queue again (#652)`);
    await sleep(pollMs);
  }
}

/** Read in the tree being merged, after the merge, as crapHeld reads its own (#974). */
export const treeSource = (root = process.cwd()) => testSource(loadSettings({ repoRoot: root }).get('testSource'), root);

/** Through the queue's own calls and their time limits (#1258), on the port's checks. @param {Ci} ci */
const queueChecks = (ci) => (/** @type {string} */ sha) => valueOf(ci.checks(sha));

/**
 * HEAD to the PR's own head branch, not the local branch's name; `run.pushing` keeps a push that may have landed (#752).
 * @param {{ sh: Sh, pr: number, head: string, run: Run, host?: CodeHost }} o @returns {string} the branch
 */
export function publishHead({ sh, pr, head, run, host = portsOver(sh).codeHost }) {
  const ref = valueOf(host.field(pr, 'branch'));
  if (!ref) throw new Error(`PR #${pr}'s head branch reads empty: nothing was pushed`);
  try {
    sh('git', ['push', 'origin', `HEAD:refs/heads/${ref}`]);
  } catch (error) {
    run.pushing = pushLanded({ sh, ref: `refs/heads/${ref}`, head });
    throw error;
  }
  run.pushing = true;
  return ref;
}

/**
 * A remote CI tests only a pushed commit: the candidate is published, then read on its SHA alone (#1194, G4).
 * @param {CiOptions & { source: CiSource }} o
 */
function ciTests({ source, step, sh, pr, head, run, log, skipped, dryRun, clock, host = portsOver(sh).codeHost, ci = portsOver(sh).ci }) {
  return step(CI_STEP, async () => {
    if (skipped || dryRun) return;
    const ref = publishHead({ sh, pr, head, run, host });
    run.candidate = { sha: head, ref };
    log(`== the candidate ${head.slice(0, 8)} is published on ${ref}; waiting up to ${source.timeoutMinutes} min for the product's CI on it (${source.checks.join(', ')})`);
    const result = await patient(ciChecks(source, queueChecks(ci)), source.timeoutMinutes, clock).read(head);
    if (result.state !== 'passed') throw new Error(`the candidate ${head.slice(0, 12)}, published on ${ref}, reads ${result.state} in the product's CI: ${result.reason}`);
    log(`== the product's CI passed on ${head.slice(0, 8)}`);
  });
}

/**
 * The tests step the tree's own source names; a declaration that cannot be read stops it, every problem on one line.
 * @param {CiOptions & { read?: () => TestSource, cloudTests: () => Promise<unknown> }} o
 */
export function treeTests({ read = treeSource, cloudTests, ...o }) {
  /** @type {TestSource} */
  let source;
  try {
    source = read();
  } catch (error) {
    return o.step(CI_STEP, async () => {
      throw new Error(String(/** @type {Error} */ (error)?.message ?? error).replace(/\n+/g, ' '));
    });
  }
  return source.kind === 'ci' ? ciTests({ ...o, source }) : cloudTests();
}
