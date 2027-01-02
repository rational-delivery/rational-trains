// @ts-check
// Which repository an address names, and the addresses of each host the system knows (#2906). Below the settings: it reads none.
import { github } from './github/web.mjs';

/** The host's own commands, for a runner that carries others too and for a message that names one (#2911). */
export { answered, BY_HAND, hostCall, hostCalls, PR_HEAD_FIELDS } from './github/gh/calls.mjs';

/** @typedef {import('./port.mjs').RepoRef} RepoRef */
/**
 * The web addresses of one repository; an anchor in a page is its caller's to add. `comment` is one of an issue or a pull request, `postComment`
 * where a new one is sent, as `{ body }` under the account's token.
 * @typedef {{ repository: string, clone: string, issue: (n: number | string) => string, pr: (n: number | string) => string, commit: (sha: string) => string, file: (path: string, branch: string) => string, wiki: (page: string) => string, comment: (n: number | string, id: import('./port.mjs').Id) => string, postComment: (n: number | string) => string }} Web
 */
/**
 * What a machine needs to reach a host (#2920): `name` the host in words, `tools` the commands a scheduled job runs for it, and
 * its sign-in: `key` its name among the logins, `label` what the check calls it, `variables` those that stand for it, `ask`
 * the command that succeeds only signed in, `own` the setting that, once it has a value, gives the factory an account of its own in
 * the person's place (#2965).
 * @typedef {{ name: string, tools: readonly string[], login: { key: string, label: string, variables: readonly string[], ask: readonly [string, ...string[]], own?: string } }} Needs
 */
/**
 * What a build with a deploy key clones a repository by (#2919): its ssh address, and the known_hosts lines that pin the host's keys.
 * @typedef {{ remote: (repo: string) => string, knownHosts: string }} Checkout
 */
/** Three of them as text, for a reader that calls no function (#2924): `{n}` is the number, `{sha}` the commit. @typedef {{ issue: string, pr: string, commit: string }} Templates */
/** What a caller that can hold no port runs itself (#2914): the installed watchdog, the pane's page. `comment` takes its words as one argument more. @typedef {{ comment: (n: number | string) => string[], star: readonly string[] }} Argv */
/**
 * A host's addresses in a journal view, SQL expressions over one row (#2924): `repo` and `url`, its pull request's address, are
 * expressions too. `mine` says whether that address is this host's; it is asked only of a row that has one.
 * @typedef {{ repo: string, url: string }} RowSql
 * @typedef {{ mine: (url: string) => string, issue: (row: RowSql, n: string) => string, commit: (row: RowSql, sha: string) => string }} UrlSql
 */
/**
 * A host: `host` as a RepoRef names it, `origin` what its https addresses open with, `ssh` what the ssh forms of a remote open
 * with, `web` the addresses of one of its repositories, `owner/name`, `templates` and `sql` the same as text
 * and in each of the journal's two stores, `argv` its commands.
 * @typedef {{ host: string, origin: string, ssh: readonly string[], web: (repo: string) => Web, templates: (repo: string) => Readonly<Templates>, argv: (repo: string) => Readonly<Argv>, sql: Readonly<Record<'bigquery' | 'sqlite', UrlSql>>, checkout: Checkout, needs: Needs }} Host
 */

/** Each value of RT_CODE_HOST and its host: settings.mjs's CODE_HOSTS are its names. */
export const HOSTS = Object.freeze({ github });

/** The host of a record that names none: a snapshot from before #2924, a journal row with no pull request's address. */
export const LEGACY = HOSTS.github;

const REMOTE = /^(?:https?:\/\/(?:[^@/]+@)?([^/:@\s]+(?::\d+)?)\/|git@([^/:\s]+):|ssh:\/\/git@([^/\s]+)\/)([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/;

/** The repository a git remote's address names, on whatever host; null for an address of no such form. @param {string | null | undefined} address @returns {RepoRef | null} */
export function remoteOf(address) {
  const m = REMOTE.exec(String(address ?? '').trim());
  return m && { host: m[1] ?? m[2] ?? m[3], owner: m[4], name: m[5] };
}

/** @param {{ owner: string, name: string }} ref */
export const slugOf = ({ owner, name }) => `${owner}/${name}`;

/** owner/name in lower case of a repository on `host`, from an address, `host/owner/name` or owner/name alone; null for any other. @param {string | null | undefined} text @param {string} [host] */
export function repoOf(text, host = LEGACY.host) {
  const t = String(text ?? '').trim();
  const remote = remoteOf(t);
  if (remote) return remote.host === host ? slugOf(remote).toLowerCase() : null;
  const m = /^([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?$/.exec(t.startsWith(`${host}/`) ? t.slice(host.length + 1) : t);
  return m ? `${m[1]}/${m[2]}`.toLowerCase() : null;
}

/** An address a refusal names: without its user's part, its query and its fragment, each of which may be a secret. @param {string} text */
export function addressShown(text) {
  const t = text.trim();
  if (!/^(?:https?:|[a-z][a-z0-9+.-]*:\/\/)/i.test(t)) return t.replace(/[?#].*$/s, '').replace(/^[^/]*@/, '').slice(0, 80);
  if (!URL.canParse(t)) return 'an address that does not read';
  const { protocol, host, pathname } = new URL(t);
  return `${protocol}//${host}${pathname}`.slice(0, 80);
}

/** A repository of the system's own source, on GitHub wherever the product's is. @param {string} repo owner/name @returns {RepoRef} */
export function sourceRepo(repo) {
  const [owner, name] = repo.split('/');
  return { host: HOSTS.github.host, owner, name };
}

/** The one of `hosts` a repository is on; one that is on none of them is refused, never given another. @template {Host} H @param {RepoRef} ref @param {readonly H[]} hosts @returns {H} */
export function hostOf(ref, hosts) {
  const found = hosts.find((h) => h.host === ref.host);
  if (!found) throw new Error(`no code host is known at ${ref.host}, where ${slugOf(ref)} is: this release knows ${hosts.map((h) => h.host).join(', ')}`);
  return found;
}

/** A repository's web addresses. @param {RepoRef} ref @param {readonly Host[]} [hosts] */
export const webOf = (ref, hosts = Object.values(HOSTS)) => hostOf(ref, hosts).web(slugOf(ref));

/** The same as templates (#2924). @param {RepoRef} ref @param {readonly Host[]} [hosts] */
export const templatesOf = (ref, hosts = Object.values(HOSTS)) => hostOf(ref, hosts).templates(slugOf(ref));

/** Its commands (#2914). @param {RepoRef} ref @param {readonly Host[]} [hosts] */
export const argvOf = (ref, hosts = Object.values(HOSTS)) => hostOf(ref, hosts).argv(slugOf(ref));
