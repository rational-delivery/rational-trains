// @ts-check
// RT_OWNERS's GitHub side (#2001): the registry holds identities of any code host; the shape and the lookup are GitHub's.
// And the comment a recorded approval links (#2602), read where GitHub keeps each kind.
import { config } from '../../config.mjs';
import { ghText } from '../../../quality/gh.mjs';
import { restPages } from '../../../quality/gh/pages.mjs';
import { attempt } from '../port.mjs';

const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

/** GitHub's logins are case-blind, so RT_OWNERS keeps each in lower case, without an `@`. @param {unknown} raw @returns {string | null} */
export function identity(raw) {
  const login = String(raw ?? '').trim().replace(/^@/, '');
  return LOGIN.test(login) ? login.toLowerCase() : null;
}

/** RT_OWNERS as the wizard writes it: each login once, as identity() keeps it, anything else as typed. @param {unknown} raw */
export const ownersLine = (raw) => [...new Set(String(raw ?? '').split(',').map((o) => identity(o) ?? o.trim()).filter(Boolean))].join(',');

/** RT_OWNERS as the go's check compares it, in lower case; null where it is unset (#1979). @param {string | null | undefined} value */
export const ownersOf = (value) => (value ? value.split(',').map((o) => o.trim().toLowerCase()) : null);

/**
 * #1979: who ticked a go that RT_OWNERS does not list, `@login`, or `unknown` where no author was read; null where the
 * author is listed, or RT_OWNERS is unset. @param {string | null | undefined} author @param {string[] | null} owners
 */
export function notOwner(author, owners) {
  if (!owners) return null;
  const login = author === 'unknown' ? '' : String(author ?? '').trim().replace(/^@/, '').toLowerCase();
  if (!login) return 'unknown';
  return owners.includes(login) ? null : `@${login}`;
}

/**
 * null for an organisation, an answer not read, or a login of no shape: never a guess.
 * @param {string} repo owner/name @param {(cmd: string, args: string[]) => { status: number | null, stdout: string }} run
 * @returns {string | null}
 */
export function userOwner(repo, run) {
  const r = run('gh', ['api', `repos/${repo}`, '--jq', '.owner.type + " " + .owner.login']);
  const [type, login] = r.status === 0 ? String(r.stdout).trim().split(' ') : [];
  return type === 'User' ? identity(login) : null;
}

/** The shape ci/static/raises.mjs's isApproval takes, its parts read: repository, number, kind and id. */
const COMMENT = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull|discussions)\/(\d+)#(issuecomment-|discussioncomment-|pullrequestreview-|discussion_r)(\d+)$/i;
/** Where GitHub's REST keeps a comment but a Discussion's, which it reads by no id. @param {string} number @param {string} kind @param {string} id */
const placeOf = (number, kind, id) => (kind === 'issuecomment-' ? `issues/comments/${id}` : kind === 'discussion_r' ? `pulls/comments/${id}` : `pulls/${number}/reviews/${id}`);
/** No wait at a limit: the signal's tick reads this too. */
const ONCE = Object.freeze({ timeout: 20_000, waits: [] });

/** A link's parts, its repository and kind in lower case. @param {unknown} url */
const partsOf = (url) => COMMENT.exec(String(url ?? ''))?.slice(1).map((part) => part.toLowerCase()) ?? null;

/**
 * @param {{ gh?: (args: string[], input?: string, opts?: object) => string, repo?: string }} [o] repo: owner/name
 * @returns {Readonly<import('../port.mjs').Approvals>}
 */
export function githubApprovals({ gh = ghText, repo = config().repo } = {}) {
  const read = (/** @type {string[]} */ args) => gh(args, undefined, ONCE);
  /** A Discussion's comments are listed, its own found among them. @param {string} number @param {string} kind @param {string} id */
  const found = (number, kind, id) =>
    kind === 'discussioncomment-'
      ? restPages(read, `repos/${repo}/discussions/${number}/comments?per_page=100`).flat().find((c) => String(c?.id) === id)
      : JSON.parse(read(['api', `repos/${repo}/${placeOf(number, kind, id)}`]));
  return Object.freeze({
    approval: (ref) =>
      attempt('approval', () => {
        const asked = partsOf(ref);
        if (!asked || asked[0] !== repo.toLowerCase()) throw new Error(`not a link to a comment on an issue, a pull request or a Discussion of ${repo}`);
        const [, number, kind, id] = asked;
        let c;
        try {
          c = found(number, kind, id);
        } catch (error) {
          const { stderr, message } = /** @type {{ stderr?: unknown, message?: unknown }} */ (error);
          if (/\bHTTP 404\b/.test(`${stderr} ${message}`)) return null;
          throw error;
        }
        // GitHub reads a comment by its id alone, whatever issue the link names.
        if (partsOf(c?.html_url)?.join() !== asked.join()) return null;
        return { author: String(c.user?.login ?? 'unknown'), repoOwner: c.author_association === 'OWNER', text: String(c.body ?? '') };
      }),
  });
}
