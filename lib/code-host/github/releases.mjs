// @ts-check
// The system's releases as GitHub holds them (#2344): a repository's release tags, a release's artifact and the account a step
// runs as, each read from the forge, never guessed.
import { compareReleases, RELEASE_TAG } from '../../release.mjs';
import { artifactFiles } from '../../release-names.mjs';

/** @typedef {(args: string[]) => string} Gh  throws where gh fails */
/** @typedef {{ state: 'complete' } | { state: 'missing' | 'draft' | 'incomplete' | 'unread', why: string }} Artifact */

const LOGIN = /^[A-Za-z\d](?:[A-Za-z\d-]*[A-Za-z\d])?$/;

/** @param {unknown} error */
const said = (error) => `${/** @type {any} */ (error)?.stderr ?? ''}\n${/** @type {any} */ (error)?.message ?? error}`;

/** @param {unknown} error */
const firstOf = (error) => said(error).split('\n').map((l) => l.trim()).find(Boolean)?.slice(0, 200) ?? 'no reason given';

/** The versions of the repository's v<x.y.z> tags, oldest first; throws where they are not read. @param {Gh} gh @param {string} repo owner/name */
export function releaseTags(gh, repo) {
  const refs = gh(['api', '--paginate', `repos/${repo}/git/matching-refs/tags/v`, '--jq', '.[].ref']);
  return refs.split('\n').flatMap((ref) => RELEASE_TAG.exec(ref.trim().replace(/^refs\/tags\//, ''))?.[1] ?? []).sort(compareReleases);
}

/** The repository's published releases of the system, each with its moment and page, oldest first; throws where they are not read. @param {Gh} gh @param {string} repo owner/name */
export function publishedReleases(gh, repo) {
  const listed = gh(['api', '--paginate', `repos/${repo}/releases?per_page=100`, '--jq', '.[] | select(.draft | not) | {tag: .tag_name, at: .published_at, url: .html_url}']);
  return listed
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => /** @type {{ tag: string, at: string, url: string }} */ (JSON.parse(line)))
    .flatMap(({ tag, at, url }) => (RELEASE_TAG.test(tag) ? [{ version: String(RELEASE_TAG.exec(tag)?.[1]), at, url }] : []))
    .sort((a, b) => compareReleases(a.version, b.version));
}

/** The pull request whose merge the repository's v`version` tag is on, null where that commit's subject names none; throws where it is not read. @param {Gh} gh @param {string} repo owner/name @param {string} version x.y.z */
export function releasePr(gh, repo, version) {
  const message = gh(['api', `repos/${repo}/commits/refs/tags/v${version}`, '--jq', '.commit.message']);
  return Number(/^Merge pull request #(\d+) /.exec(message)?.[1]) || null;
}

/**
 * The release of v`version` in `repo` as an install reads it (copy-refresh.mjs's fetchRelease): published, not a draft, with
 * the files of its artifact an install checks.
 * @param {Gh} gh @param {string} repo owner/name @param {string} version x.y.z @returns {Artifact}
 */
export function releaseArtifact(gh, repo, version) {
  const tag = `v${version}`;
  let release;
  try {
    release = JSON.parse(gh(['release', 'view', tag, '--repo', repo, '--json', 'isDraft,assets']));
  } catch (error) {
    return /release not found/i.test(said(error)) ? { state: 'missing', why: `${repo} has no release ${tag}` } : { state: 'unread', why: `${repo}'s release ${tag} was not read (${firstOf(error)})` };
  }
  if (release?.isDraft) return { state: 'draft', why: `${repo}'s release ${tag} is a draft` };
  const names = new Set((Array.isArray(release?.assets) ? release.assets : []).map((/** @type {any} */ a) => a?.name));
  const lacking = artifactFiles(version).filter((name) => !names.has(name));
  return lacking.length ? { state: 'incomplete', why: `${repo}'s release ${tag} lacks its artifact's ${lacking.join(', ')}` } : { state: 'complete' };
}

/** The account gh runs as: its login, and its noreply address as GitHub's email settings show it. @param {Gh} gh */
export function releaseAccount(gh) {
  const user = JSON.parse(gh(['api', 'user']));
  if (!Number.isInteger(user?.id) || typeof user?.login !== 'string' || !LOGIN.test(user.login)) throw new Error('the forge named no account id and login');
  return { login: String(user.login), email: `${user.id}+${user.login}@users.noreply.github.com` };
}
