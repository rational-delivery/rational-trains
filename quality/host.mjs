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
 * a new issue's too, since a list half filed is worse than one filed late (#2916). Every call for the system's is a person's,
 * the one that asks for the account too, which names no repository (#2987).
 * @param {Gh} [gh] @param {string | null} [repo] owner/name
 */
export function filingTracker(gh = hostText, repo = null) {
  /** @type {Gh} */
  const patient = (args, input, opts) => gh(args, input, { ...opts, waits: undefined, ...(repo ? { as: 'person' } : {}) });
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

/** `former`: written before the factory had an account of its own, so a new comment goes on from it. @typedef {Comment & { former?: true }} OwnComment */

const GOES_ON_LINE = /(?:\r?\n){2}<sub>Goes on from [^\r\n]*<\/sub>\s*$/;
/** The last line of a comment that takes the place of older ones, which no account but their own may be able to edit (#2962). @param {readonly string[]} urls */
export const goesOnFrom = (urls) => ['\n\n<sub>Goes on from ', urls.map((u) => `[an earlier comment](${u})`).join(', '), ', written before the factory had an account of its own.</sub>'].join('');
/** @param {string | null | undefined} body */
export const goesOnIn = (body) => GOES_ON_LINE.exec(body ?? '')?.[0] ?? '';
/** @param {string} body */
export const withoutGoesOn = (body) => body.replace(GOES_ON_LINE, '');

/**
 * The one comment a tool keeps, opening with its mark: this account's, else one of a login the factory wrote by before it had
 * an account of its own. @param {Pick<Tracker, 'account' | 'comments'>} tracker @param {number | string} issue @param {string} mark @returns {OwnComment | null}
 */
export function ownComment(tracker, issue, mark) {
  const { login, formerly = [] } = valueOf(tracker.account());
  const marked = valueOf(tracker.comments(Number(issue))).filter((c) => c.body.startsWith(mark));
  const own = marked.find((c) => c.author === login);
  if (own) return own;
  const former = marked.find((c) => formerly.includes(String(c.author).toLowerCase()));
  return former ? { ...former, former: true } : null;
}

/** That comment edited in place, or made, and made once more where it is a former login's; a refusal throws with its reason. @param {Pick<Tracker, 'comment' | 'editComment'>} tracker @param {number | string} issue @param {string} body @param {OwnComment | null} existing */
export function putOwnComment(tracker, issue, body, existing) {
  const edited = existing && !existing.former;
  const text = withoutGoesOn(body) + (existing?.former ? goesOnFrom([existing.url]) : goesOnIn(existing?.body));
  const r = edited ? tracker.editComment(existing.id, text) : tracker.comment(Number(issue), text);
  if (r.ok === false) throw new Error(`the comment on #${issue} was not ${edited ? 'edited' : 'made'}: ${whyOf(r.cause)}`, { cause: r.cause });
}
