// @ts-check
// The two repositories an update asks (#2912): the system's own source, whose releases it reads, and the product's.
import { chosenHost, portsAt, sourceHost } from './hosts.mjs';
import { remoteOf, slugOf } from './remotes.mjs';
import { wordsOf } from './words.mjs';

/** @typedef {import('./hosts.mjs').Runners['gh']} Gh the caller's own runner of the host's calls; without one, the host's */
/** @typedef {import('./hosts.mjs').Adapter & { words?: Readonly<import('./words.mjs').Words> }} Host */

/** The code host of a repository of the system's own source, every call naming it. @param {string} repo owner/name @param {Gh} [gh] */
export const sourceCode = (repo, gh) => portsAt(sourceHost, repo, { gh }).codeHost;

export const sourceWords = wordsOf(sourceHost);

/** The repository a remote's address names, and its host; null on a host that is none of `hosts`. @param {string} address @param {readonly Host[]} [hosts] @returns {{ repo: string, host: Host } | null} */
export function repoAt(address, hosts = [chosenHost()]) {
  const ref = remoteOf(address);
  const host = ref && hosts.find((h) => h.host === ref.host);
  return host ? { repo: slugOf(ref), host } : null;
}
