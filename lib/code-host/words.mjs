// @ts-check
// What a person reads, types or links of a code host, and who its owners are, in that host's own words (#2912, #2915).
import { loadSettings } from '../settings.mjs';
import { words as github } from './github/words.mjs';
import { factoryAccount, hostFor } from './hosts.mjs';
import { HOSTS } from './remotes.mjs';

/**
 * `newPr` is the command that opens a pull request, and `noLink` what it printed in place of a link, null for any other failure; `noPr`: a branch's pull request was asked for and it has none; `viewPr` and `mergePr` are commands for one, and `mergeCommit` stands for
 * its commit in a shell, of the checkout's own repository where none is named. `noreply`: the form of the address an account
 * commits by. `raw`: where a file's own text is read with no sign-in. `identity`: a written login as the host compares it,
 * null for none. `unread`: why a copy could not read `what`, `refused` where a second try helps nothing; `repo` is the
 * repository whose release or commit was asked. `signedOut`: the host's tool is missing or has no login.
 * `ownersOf`: RT_OWNERS as that comparison reads it; `notOwner`: the author those owners do not list (#1979), and any account the host knows for no person's (#2963). `labelIssue` is a
 * command. `linked`: what the issue, the pull request or the comment on one that a person links says, read through the
 * caller's `gh`; it throws on any other link, and on an answer from another address (#2090).
 * @typedef {object} Words
 * @property {string} newPr
 * @property {(cause: unknown) => string | null} noLink
 * @property {(cause: unknown) => boolean} noPr
 * @property {(n: number | string, repo: string) => string} viewPr
 * @property {(n: number | string, repo: string) => string} mergePr
 * @property {(n: number | string, repo?: string) => string} mergeCommit
 * @property {(train: number, car: number) => string} linkCar makes an issue a train's car, by hand
 * @property {string} noreply
 * @property {(repo: string, path: string, ref: string) => string} raw
 * @property {(login: unknown) => string | null} identity
 * @property {(value: string | null | undefined) => string[] | null} ownersOf
 * @property {(author: string | null | undefined, owners: string[] | null) => string | null} notOwner
 * @property {(n: number | string, label: string) => string} labelIssue
 * @property {(link: string, gh: (args: string[]) => string) => { repo: string, text: string, url: string }} linked
 * @property {(cause: unknown, what: string, repo?: string) => { refused: boolean, why: string }} unread
 * @property {(cause: unknown) => boolean} signedOut
 */

/** @type {ReadonlyMap<string, Readonly<Words>>} */
const WORDS = new Map([[HOSTS.github.host, github]]);

/** A host's words: its own, else those this release has for its address. @param {{ host: string, words?: Readonly<Words> }} at @returns {Readonly<Words>} */
export function wordsOf({ host, words = WORDS.get(host) }) {
  if (!words) throw new Error(`this release has no words for the code host at ${host}`);
  return words;
}

/** Those of the host this deployment's settings name (#2915). */
export const wordsHere = () => wordsOf(hostFor({ settings: () => loadSettings() }));

/**
 * The login of the factory's own account on a host, the one these settings name by default (#2963); null where it has none. One
 * that cannot be read is an account too, `''`, no login's: its own call says why.
 * @param {Parameters<typeof factoryAccount>[0]} [host] @param {Parameters<typeof factoryAccount>[1]} [o] @returns {string | null}
 */
export function ownLogin(host = hostFor({ settings: () => loadSettings() }), o = undefined) {
  try {
    return factoryAccount(host, o)?.login.toLowerCase() ?? null;
  } catch {
    return '';
  }
}
