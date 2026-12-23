// @ts-check
// The code-host port (#1997): the release queue's pull-request reads, checks and merge. Beside it, the issue tracker's part a
// tool that files an issue by itself needs (#2608), and the comment a recorded approval links (#2602); CI is another port.
// Synchronous, as the queue's own runner is (#1997).

/**
 * How an adapter reaches its host (#2289), RT_CODE_HOST_TRANSPORT: `rest` REST alone; `graphql-then-rest` GraphQL, then REST
 * where GraphQL refused or did not answer, a write only where it was refused; `graphql` no fallback. Every adapter has REST
 * and names its own default: GitHub's is the system's default, and one with no GraphQL (Forgejo) says `rest`.
 * @typedef {'graphql-then-rest' | 'rest' | 'graphql'} Transport
 */
/** @typedef {import('../../ci/ci-status.mjs').HostCheck} HostCheck */
/** @typedef {'head' | 'state' | 'title' | 'branch' | 'base' | 'mergeCommit'} Field */
/** @typedef {'field' | 'view' | 'openPrs' | 'files' | 'checks' | 'registration' | 'releases' | 'setTitle' | 'merge'} Op */
/**
 * One registered run of checks, `run` its checks' `run`, `attempt` its latest attempt and `conclusion` that attempt's once
 * `done` (`''` before): a host that gives neither has its runs judged by their checks alone (#2359).
 * @typedef {{ name: string, run: number, attempt?: number, done: boolean, conclusion?: string }} Producer
 */
/**
 * Whether every producer of checks that applies to a pull request's commit has registered there (#2155): `none` no
 * producer applies, `complete` each has, `incomplete` one has not yet, `unknown` the host cannot tell; an empty list of
 * checks alone is never `none`.
 * @typedef {{ state: 'none' | 'complete' | 'incomplete' | 'unknown', producers: Producer[], reason: string }} Registration
 */
/** @typedef {{ head: string, branch: string, title: string }} HeadView */
/** @typedef {{ number: number, title: string, branch: string }} OpenPr */
/** @typedef {{ tag: string, draft: boolean }} Release */
/**
 * @template T
 * @typedef {{ ok: true, value: T }} Done
 */
/**
 * `timedOut`: the runner stopped the call at its limit. `indeterminate`: a write whose answer does not settle whether it
 * landed, so the caller reads the state before it says nothing changed. `cause`: what the runner threw, kept whole.
 * @typedef {{ ok: false, op: Op | TrackerOp | 'approval', reason: string, timedOut: boolean, indeterminate: boolean, cause: unknown }} Refusal
 */
/**
 * @template T
 * @typedef {Done<T> | Refusal} Result
 */
/**
 * @typedef {object} CodeHost
 * @property {(pr: number, name: Field) => Result<string>} field one field of a pull request, its text trimmed
 * @property {(pr: number) => Result<HeadView>} view the head commit, head branch and title in one read
 * @property {() => Result<OpenPr[]>} openPrs
 * @property {(pr: number) => Result<string[]>} files every path the pull request changes, a rename's old path too
 * @property {(sha: string) => Result<HostCheck[]>} checks a job its needs preflight refused on this commit, run and attempt reads `not run`, with `refused` (#2169)
 * @property {(pr: number, sha: string) => Result<Registration>} registration
 * @property {(repo: string) => Result<Release[]>} releases
 * @property {(pr: number, title: string) => Result<null>} setTitle
 * @property {(pr: number, head: string) => Result<null>} merge a merge commit, only while the head is exactly `head`
 */

/** @typedef {'openIssueWith' | 'createIssue' | 'advisories'} TrackerOp */
/** @typedef {{ number: number, url: string }} IssueRef */
/** What a new issue is, in no tracker's own words: its labels are the adapter's. @typedef {{ title: string, body: string, kind: 'bug', priority: 'P1', side: 'product' }} NewIssue */
/** An open critical or high advisory on a dependency. `fixed` null: no patched version. @typedef {{ package: string, severity: string, id: string, url: string | null, range: string | null, fixed: string | null }} Advisory */
/**
 * @typedef {object} IssueTracker
 * @property {(marker: string) => Result<IssueRef | null>} openIssueWith the open issue whose body holds the marker, null for none
 * @property {(issue: NewIssue) => Result<IssueRef>} createIssue
 * @property {() => Promise<Result<Advisory[]>>} [advisories] an enrichment: a tracker that has none leaves it out, and one whose issues more people read than its advisories refuses
 */

/** A comment as its host has it. `repoOwner`: the host says the repository is its author's. @typedef {{ author: string, repoOwner: boolean, text: string }} Approval */
/**
 * @typedef {object} Approvals
 * @property {(ref: string) => Result<Approval | null>} approval  the comment a reference names, null where the repository has none there; a reference the host's comments never have is refused
 */

export const FIELDS = Object.freeze(/** @type {Field[]} */ (['head', 'state', 'title', 'branch', 'base', 'mergeCommit']));
export const WRITES = Object.freeze(/** @type {Op[]} */ (['setTitle', 'merge']));
export const OPS = Object.freeze(/** @type {Op[]} */ (['field', 'view', 'openPrs', 'files', 'checks', 'registration', 'releases', ...WRITES]));

/** @type {readonly Refusal['op'][]} */
const UNSETTLED = Object.freeze([...WRITES, 'createIssue']);

/** @param {Refusal['op']} op @param {unknown} error @returns {Refusal} */
function refused(op, error) {
  const e = /** @type {{ message?: unknown, timedOut?: unknown } | null | undefined} */ (error);
  return { ok: false, op, reason: String(e?.message ?? error), timedOut: e?.timedOut === true, indeterminate: UNSETTLED.includes(op), cause: error };
}

/**
 * @template T
 * @param {Refusal['op']} op @param {() => T} fn @returns {Result<T>}
 */
export function attempt(op, fn) {
  try {
    return { ok: true, value: fn() };
  } catch (error) {
    return refused(op, error);
  }
}
