// @ts-check
// What a person reads or types of GitHub, and how it writes a login (#2912).
import { HOST } from './web.mjs';

const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
/** gh's words where GitHub, or gh itself, says no; anything else is a failure to try again (#944). */
const DENIED = /HTTP 4(?!29)\d\d\b|not found|gh auth login|bad credentials|saml/i;
/** gh's exit code when it is not signed in. */
const SIGNED_OUT = 4;
const NEW_PR = 'gh pr create';

/** @param {string} [repo] owner/name */
const on = (repo) => (repo ? ` -R ${repo}` : '');

/** GitHub's logins are case-blind, so RT_OWNERS keeps each in lower case, without an `@`. @param {unknown} raw @returns {string | null} */
export function identity(raw) {
  const login = String(raw ?? '').trim().replace(/^@/, '');
  return LOGIN.test(login) ? login.toLowerCase() : null;
}

/** RT_OWNERS as the go's check compares it, in lower case; null where it is unset (#1979). @param {string | null | undefined} value */
export const ownersOf = (value) => (value ? value.split(',').map((o) => o.trim().toLowerCase()) : null);

/** As loginOf writes an App's (#2962). */
const APP = /\[bot\]$/;

/**
 * #1979: who ticked a go that RT_OWNERS does not list, `@login`, or `unknown` where no author was read; null where the
 * author is listed, or RT_OWNERS is unset. An App is never an owner, unset or not (#2963).
 * @param {string | null | undefined} author @param {string[] | null} owners
 */
export function notOwner(author, owners) {
  const login = author === 'unknown' ? '' : String(author ?? '').trim().replace(/^@/, '').toLowerCase();
  const listed = APP.test(login) ? [] : owners;
  if (!listed) return null;
  if (!login) return 'unknown';
  return listed.includes(login) ? null : `@${login}`;
}

const LINK = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/([1-9]\d{0,9})(?:#issuecomment-([1-9]\d{0,19}))?$/;

/** GitHub reads a comment by its id alone, so the address it answers with is compared with the one asked. @type {import('../words.mjs').Words['linked']} */
function linked(url, gh) {
  const asked = LINK.exec(url.trim());
  if (!asked) throw new Error('not a link to an issue, a pull request or a comment on one on GitHub');
  const got = JSON.parse(gh(['api', `repos/${asked[1]}/issues/${asked[3] ? `comments/${asked[3]}` : asked[2]}`]));
  const at = LINK.exec(String(got?.html_url ?? ''));
  if (!at || at[2] !== asked[2] || at[3] !== asked[3]) throw new Error(`GitHub answered with ${String(got?.html_url ?? 'no link').slice(0, 200)}`);
  return { repo: at[1].toLowerCase(), text: String(got.body ?? ''), url: at[0] };
}

/** @type {import('../words.mjs').Words['unread']} */
function unread(cause, what, repo) {
  const e = /** @type {{ stderr?: unknown, message?: unknown } | null | undefined} */ (cause);
  const line = String(e?.stderr || e?.message || cause).trim().split('\n')[0];
  if (/\bENOENT\b/.test(line)) return { refused: true, why: `gh, which reads ${what}, is not installed: install the GitHub CLI, then gh auth login; nothing is copied` };
  // The adapter answers null for a name that is not there, so a 404 it hands on is the repository's own.
  const asked = repo && /HTTP 404\b/.test(line) ? `the repository ${repo}` : what;
  if (DENIED.test(line) && !/rate limit/i.test(line)) return { refused: true, why: `GitHub refused ${asked} to gh (${line}): gh auth login as an account that reads it (gh auth status names the one now), then refresh again; nothing is copied` };
  return { refused: false, why: `gh could not read ${asked} (${line}): nothing is copied; refresh again once GitHub answers` };
}

/** @type {Readonly<import('../words.mjs').Words>} */
export const words = Object.freeze({
  newPr: NEW_PR,
  noLink: (cause) => String(/** @type {any} */ (cause)?.message).split(`${NEW_PR} printed no link: `)[1] ?? null,
  noPr: (cause) => /no pull requests? found/i.test(`${/** @type {any} */ (cause)?.stderr ?? ''}\n${/** @type {any} */ (cause)?.message ?? cause}`),
  viewPr: (n, repo) => `gh pr view ${n}${on(repo)}`,
  mergePr: (n, repo) => `gh pr merge ${n} --merge${on(repo)}`,
  mergeCommit: (n, repo) => `"$(gh pr view ${n}${on(repo)} --json mergeCommit --jq .mergeCommit.oid)"`,
  linkCar: (train, car) => `gh api -X POST repos/{owner}/{repo}/issues/${train}/sub_issues -F sub_issue_id=<#${car}'s id>`,
  noreply: `<ID+login@users.noreply.${HOST}>`,
  raw: (repo, path, ref) => `https://raw.githubusercontent.com/${repo}/${ref}/${path}`,
  labelIssue: (n, label) => `gh issue edit ${n} --add-label ${label}`,
  identity,
  ownersOf,
  notOwner,
  linked,
  unread,
  signedOut: (cause) => ['ENOENT', SIGNED_OUT].includes(/** @type {any} */ (cause)?.code),
});
