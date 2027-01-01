// @ts-check
// An update's pull request on the product's own host: its calls, that host's words and its state (#2912).
import { scrub } from '../cloud-reviewer/lib/scrub.mjs';
import { portsAt, valueOf } from '../lib/code-host/hosts.mjs';
import { wordsOf } from '../lib/code-host/words.mjs';

/** @typedef {Pick<import('./update-run.mjs').Here, 'repo' | 'host' | 'gh'>} Here */

export const NO_REPO = "the checkout's origin names no GitHub repository, so the update's PR would have no repository of its own";
const REASON_CAP = 300;

/** @param {unknown} error */
export const firstOf = (error) => String(/** @type {Error} */ (error)?.message ?? error).trim().split('\n')[0];

/** The host's tool's own stderr: the message's first line is the command, a PR body's first line in it. @param {unknown} error */
export const reasonOf = (error) => {
  const said = scrub(String(/** @type {{ stderr?: unknown }} */ (error)?.stderr ?? '')).split('\n').map((l) => l.trim()).filter(Boolean).join(' ');
  return said ? said.slice(0, REASON_CAP) : scrub(firstOf(error));
};

/** The product's repository on its own host, every call naming it, whatever this folder or GH_REPO says (rt#500). @param {Here} u */
export function ownHost(u) {
  if (!u.repo || !u.host) throw new Error(NO_REPO);
  return portsAt(u.host, u.repo, { gh: u.gh }).codeHost;
}

/** The words of the product's host. @param {Here} u */
export function ownWords(u) {
  if (!u.host) throw new Error(NO_REPO);
  return wordsOf(u.host);
}

/** @type {readonly ['number', 'state', 'url', 'head']} */
const PR_FIELDS = Object.freeze(['number', 'state', 'url', 'head']);

/** @param {string} ref */
const isNumber = (ref) => /^\d+$/.test(ref);

/** The pull request of the product's own branch, never a fork's of the same name; a throw where it has none. @param {Here} u @param {string} branch */
function ofBranch(u, branch) {
  if (!u.repo || !u.host) throw new Error(NO_REPO);
  return u.host.ownPr(u.gh ?? u.host.runner, branch, u.repo);
}

/** @param {Here} u @param {string} ref a pull request's number or its branch */
export function stateOf(u, ref) {
  try {
    return isNumber(ref) ? valueOf(ownHost(u).field(Number(ref), 'state')) : ofBranch(u, ref).state;
  } catch (error) {
    return `not read (${reasonOf(error)})`;
  }
}

/**
 * An update's pull request; null where its branch has none. @param {Here} u @param {string} ref its number or its branch
 * @returns {{ number: number | null, state: string, url: string, headRefOid: string } | null}
 */
export function prOf(u, ref) {
  try {
    const number = isNumber(ref) ? Number(ref) : ofBranch(u, ref).number;
    const found = valueOf(ownHost(u).pr(number, PR_FIELDS));
    if (!found) throw new Error(`${u.repo} has no pull request #${number}`);
    return { number: found.number, state: found.state, url: found.url, headRefOid: found.head };
  } catch (error) {
    if (u.host && ownWords(u).noPr(error)) return null;
    return { number: Number(ref) || null, state: `not read (${reasonOf(error)})`, url: '', headRefOid: '' };
  }
}
