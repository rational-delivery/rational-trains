// @ts-check
// The system's tag on a main merge commit that moves its VERSION; release-queue.mjs alone calls it.
import { execFileSync } from 'node:child_process';
import { systemPrefix } from '../lib/system-root.mjs';
import { COPY_FILE } from '../ci/copy-integrity.mjs';
import { isCopy } from '../ci/static/ratchet.mjs';
import { isRelease } from '../lib/release.mjs';

const PREFIX = systemPrefix();

/** `v<version>` where the system is the repository's root, `rt-v<version>` beside a product: rt#2208 @param {string} version @param {string} [prefix] */
export const tagName = (version, prefix = PREFIX) => `${prefix ? 'rt-' : ''}v${version}`;

/** @typedef {(cmd: string, args: string[]) => string} Sh */

/** Null when the merge leaves the system's VERSION as it was. @param {{ sh: Sh, sha: string, prefix?: string }} o @returns {string | null} */
export function releasedSystemVersion({ sh, sha, prefix = PREFIX }) {
  /** @param {string} rev */
  const at = (rev) => {
    try {
      const v = String(sh('git', ['show', `${rev}:${prefix}VERSION`])).trim();
      return isRelease(v) ? v : null;
    } catch {
      return null;
    }
  };
  const now = at(sha);
  return now && now !== at(`${sha}^1`) ? now : null;
}

/** One attempt: a tag is pushed once. @param {string[]} args */
const gitOnce = (args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000, killSignal: 'SIGKILL' });

/**
 * A failure is one `!!` line: the release stands. `exact` false tags nothing, nor does a product's copy of the system: rt#86
 * @param {{ sh: Sh, sha: string, log: (line: string) => void, git?: (args: string[]) => string, exact?: boolean, prefix?: string, copy?: boolean }} o
 * @returns {string | null}
 */
export function tagRelease({ sh, sha, log, git = gitOnce, exact = true, prefix = PREFIX, copy = isCopy() }) {
  if (copy) {
    const moved = exact ? releasedSystemVersion({ sh, sha, prefix }) : null;
    if (moved) log(`== ${prefix}VERSION moves to ${moved} here, a refresh of the product's copy of the system (${COPY_FILE}): no tag, the system's releases are tagged in its own repository`);
    return null;
  }
  if (!exact) {
    const hand = tagName('X.Y.Z', prefix);
    log(`!! the release's own merge commit could not be read, so no system tag is made: if it moves ${prefix}VERSION, tag that commit by hand, git tag -a ${hand} -m "Rational Trains X.Y.Z" MERGE_COMMIT, then git push origin refs/tags/${hand}`);
    return null;
  }
  const version = releasedSystemVersion({ sh, sha, prefix });
  if (!version) return null;
  const tag = tagName(version, prefix);
  try {
    let tagged = null;
    try {
      tagged = String(git(['rev-parse', '-q', '--verify', `refs/tags/${tag}^{commit}`])).trim();
    } catch {
      // No such tag yet.
    }
    if (tagged && tagged !== sha) throw new Error(`${tag} already tags ${tagged.slice(0, 8)}`);
    if (!tagged) git(['tag', '-a', tag, '-m', `Rational Trains ${version}`, sha]);
    git(['push', 'origin', `refs/tags/${tag}`]);
  } catch (error) {
    const why = String(/** @type {any} */ (error)?.message ?? error).split('\n')[0].slice(0, 200);
    log(`!! the system's release ${version} is merged at ${sha.slice(0, 8)}, but its tag ${tag} was not pushed (${why}); the release stands: tag it by hand, git tag -a ${tag} -m "Rational Trains ${version}" ${sha}, then git push origin refs/tags/${tag}`);
    return null;
  }
  log(`== the system's release ${version} is tagged ${tag} at ${sha.slice(0, 8)}`);
  return tag;
}
