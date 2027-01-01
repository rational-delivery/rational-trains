// @ts-check
// The three ports of one GitHub repository, as the chooser (../hosts.mjs) gives them (#2906).
import { config } from '../../config.mjs';
import { slugOf } from '../remotes.mjs';
import { githubCi } from './ci.mjs';
import { hostCalls } from './gh/calls.mjs';
import { ghText } from './gh/run.mjs';
import { githubTracker } from './issues.mjs';
import { githubHost } from './pr.mjs';

/** @typedef {import('./gh/once.mjs').Gh} Once */
/** @typedef {() => Pick<import('../../config.mjs').Config, 'codeHost' | 'repo'>} Product */

/** Whether gh, naming no repository, asks `repo`: the checkout's, which is the product's. With no product configured none is. @param {string} repo owner/name @param {Product} product */
function isCheckouts(repo, product) {
  try {
    const { codeHost, repo: name } = product();
    return codeHost === 'github' && name.toLowerCase() === repo.toLowerCase();
  } catch {
    return false;
  }
}

/** ghOnce's answer over a runner that throws. @param {(args: string[]) => any} gh @returns {Once} */
const onceOver = (gh) => (args) => {
  try {
    return { status: 0, stdout: String(gh(args)), stderr: '' };
  } catch (error) {
    const e = /** @type {{ stderr?: unknown, message?: unknown }} */ (error);
    return { status: 1, stdout: '', stderr: String(e.stderr || e.message) };
  }
};

/** Given `sh` and no `gh`, the tracker's calls go through it too (#2911). @param {import('../port.mjs').RepoRef} ref @param {import('../hosts.mjs').Runners} runners @param {Product} [product] @returns {import('../hosts.mjs').Ports} */
export function githubPorts(ref, { gh, sh, fetch, env }, product = config) {
  const repo = slugOf(ref);
  /** @type {import('./pr.mjs').Sh} */
  const run = sh ?? ((_cmd, args, opts) => String((gh ?? ghText)(args, opts?.input, opts)));
  // The checkout's repository goes unnamed, so the product's calls stay today's argv for argv.
  const named = isCheckouts(repo, product) ? undefined : repo;
  return {
    codeHost: githubHost({ sh: run, gh: gh && onceOver(gh), repo: named }),
    ci: githubCi({ sh: run, repo: named }),
    // Made when asked for: its board reads the settings, which an update may be there to repair (#2912).
    get tracker() {
      return githubTracker({ gh: gh ?? (sh && hostCalls(sh)), repo, fetch, env });
    },
  };
}
