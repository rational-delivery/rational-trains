// @ts-check
// The code-host port (#1997): the release queue's pull-request reads, checks and merge, and nothing else. The tracker
// and CI are other ports. Synchronous, as the queue's own runner is (#1997).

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
 * @typedef {{ ok: false, op: Op, reason: string, timedOut: boolean, indeterminate: boolean, cause: unknown }} Refusal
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

export const FIELDS = Object.freeze(/** @type {Field[]} */ (['head', 'state', 'title', 'branch', 'base', 'mergeCommit']));
export const WRITES = Object.freeze(/** @type {Op[]} */ (['setTitle', 'merge']));
export const OPS = Object.freeze(/** @type {Op[]} */ (['field', 'view', 'openPrs', 'files', 'checks', 'registration', 'releases', ...WRITES]));

/** @param {Op} op @param {unknown} error @returns {Refusal} */
function refused(op, error) {
  const e = /** @type {{ message?: unknown, timedOut?: unknown } | null | undefined} */ (error);
  return { ok: false, op, reason: String(e?.message ?? error), timedOut: e?.timedOut === true, indeterminate: WRITES.includes(op), cause: error };
}

/**
 * @template T
 * @param {Op} op @param {() => T} fn @returns {Result<T>}
 */
export function attempt(op, fn) {
  try {
    return { ok: true, value: fn() };
  } catch (error) {
    return refused(op, error);
  }
}
