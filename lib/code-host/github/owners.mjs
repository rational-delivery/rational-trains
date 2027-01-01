// @ts-check
// RT_OWNERS's GitHub side (#2001): the registry holds identities of any code host; the shape and the lookup are GitHub's.
// And the comment a recorded approval links (#2602), read where GitHub keeps each kind.
import { config } from '../../config.mjs';
import { ghText } from './gh/run.mjs';
import { restPages } from './gh/pages.mjs';
import { identity, notOwner, ownersOf } from './words.mjs';
import { attempt } from '../port.mjs';

export { identity, notOwner, ownersOf };

/** RT_OWNERS as the wizard writes it: each login once, as identity() keeps it, anything else as typed. @param {unknown} raw */
export const ownersLine = (raw) => [...new Set(String(raw ?? '').split(',').map((o) => identity(o) ?? o.trim()).filter(Boolean))].join(',');

/**
 * Whose word a comment is, by GitHub's `author_association` (#2907). A MEMBER is of the organisation, and GitHub does not
 * say that one may write here: null, as for a word not known, and nobody is trusted on that.
 * @type {Readonly<Record<string, import('../port.mjs').Standing>>}
 */
const STANDINGS = Object.freeze({ OWNER: 'owner', COLLABORATOR: 'writer', CONTRIBUTOR: 'none', FIRST_TIME_CONTRIBUTOR: 'none', FIRST_TIMER: 'none', MANNEQUIN: 'none', NONE: 'none' });
/** @param {unknown} association @returns {import('../port.mjs').Standing | null} */
export const standingOf = (association) => (Object.hasOwn(STANDINGS, String(association)) ? STANDINGS[String(association)] : null);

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
        return { author: String(c.user?.login ?? 'unknown'), repoOwner: standingOf(c.author_association) === 'owner', text: String(c.body ?? '') };
      }),
  });
}
