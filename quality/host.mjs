// @ts-check
// The product's host as the journal's tools ask it (#2917): the ports on the runner a caller hands in, each call naming the repository.
import { portsAt, productHost, sourceHost, valueOf } from '../lib/code-host/hosts.mjs';
import { config } from '../lib/config.mjs';

/** A command's text, or that text read as JSON: the journal's callers hand in either. @typedef {(args: string[], input?: string, opts?: any) => any} Gh */

/** The host's own runner, looked up at the call. @type {import('../lib/code-host/hosts.mjs').Runner} */
export const hostText = (args, input, opts) => productHost().runner(args, input, opts);

/** @type {Gh} */
export const hostJson = (args, input, opts) => JSON.parse(hostText(args, input, opts));

/** @param {Gh} [gh] @param {string} [repo] owner/name */
export const portsOn = (gh = hostText, repo = config().repo) =>
  portsAt(productHost(), repo, {
    gh: (args, input, opts) => {
      const said = gh(args, input, opts);
      return typeof said === 'string' ? said : JSON.stringify(said);
    },
  });

/**
 * The product's tracker, or the one of `repo`, the system's own, for a tool that files in numbers: a rate limit is waited out,
 * a new issue's too, since a list half filed is worse than one filed late (#2916).
 * @param {Gh} [gh] @param {string | null} [repo] owner/name
 */
export function filingTracker(gh = hostText, repo = null) {
  /** @type {Gh} */
  const patient = (args, input, opts) => gh(args, input, { ...opts, waits: undefined });
  return (repo ? portsAt(sourceHost, repo, { gh: patient }) : portsOn(patient)).tracker;
}

/** An issue that has to be there. @template T @param {number} n @param {import('../lib/code-host/port.mjs').Result<T | null>} r @returns {T} */
export function issueThere(n, r) {
  const issue = valueOf(r);
  if (issue == null) throw new Error(`no issue #${n}`);
  return issue;
}

/** Why a call failed, in the host's own words: a failed command's message opens with its arguments, never the reason. @param {any} error */
export const whyOf = (error) => String(error?.stderr || error?.message || error).trim().split('\n')[0].slice(0, 200);

/** @typedef {import('../lib/code-host/port.mjs').IssueTracker} Tracker */
/** @typedef {import('../lib/code-host/port.mjs').Comment} Comment */

/** The one comment a tool keeps on an issue: this account's, opening with the tool's mark. @param {Pick<Tracker, 'account' | 'comments'>} tracker @param {number | string} issue @param {string} mark @returns {Comment | null} */
export function ownComment(tracker, issue, mark) {
  const { login } = valueOf(tracker.account());
  return valueOf(tracker.comments(Number(issue))).find((c) => c.author === login && c.body.startsWith(mark)) ?? null;
}

/** That comment edited in place, or made; a refusal throws with its reason. @param {Pick<Tracker, 'comment' | 'editComment'>} tracker @param {number | string} issue @param {string} body @param {Pick<Comment, 'id'> | null} existing */
export function putOwnComment(tracker, issue, body, existing) {
  const r = existing ? tracker.editComment(existing.id, body) : tracker.comment(Number(issue), body);
  if (r.ok === false) throw new Error(`the comment on #${issue} was not ${existing ? 'edited' : 'made'}: ${whyOf(r.cause)}`, { cause: r.cause });
}
