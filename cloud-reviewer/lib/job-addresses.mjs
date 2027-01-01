// @ts-check
//   node lib/job-addresses.mjs <owner/name> <brief, as JSON>   in the review job (#2919): the clone address, then the comment's.
// The job's token is sent to both, so a brief's own address is taken only where it is a registered host's for that repository:
// whoever may start the job may not read the token. A brief with none is an older starter's, which reviewed GitHub alone.
import { HOSTS } from '../../lib/code-host/remotes.mjs';
import { isMain } from '../../lib/main.mjs';

/** @typedef {{ pr?: number | string | null, cloneUrl?: string | null, commentUrl?: string | null }} Brief */

/** @param {string} repo @param {Brief} brief @param {readonly import('../../lib/code-host/remotes.mjs').Host[]} [hosts] @returns {{ clone: string, comment: string }} */
export function addressesOf(repo, { pr, cloneUrl, commentUrl }, hosts = Object.values(HOSTS)) {
  const known = hosts.map((h) => ({ clone: h.web(repo).clone, comment: pr == null ? '' : h.web(repo).postComment(pr) }));
  const found = known.find((k) => (cloneUrl ?? known[0].clone) === k.clone && (commentUrl ?? k.comment) === k.comment);
  if (!found) throw new Error(`the brief's addresses are no known host's for ${repo}: refused, nothing was cloned`);
  return found;
}

if (isMain(import.meta.url)) {
  try {
    const { clone, comment } = addressesOf(process.argv[2], JSON.parse(process.argv[3]));
    process.stdout.write(`${clone}\n${comment}\n`);
  } catch (error) {
    process.stderr.write(`entrypoint: ${/** @type {Error} */ (error).message}\n`);
    process.exitCode = 1;
  }
}
