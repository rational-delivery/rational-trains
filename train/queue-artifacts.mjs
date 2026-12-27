// @ts-check
// After the queue tags a release: its artifact published and verified, then each earlier release's from FIRST that has none (#943),
// then the factory's release on the public source (#2344).
import { compareVersions, TAG } from '../ci/copy-refresh.mjs';
import { releaseRepo } from '../lib/release-names.mjs';
import { releaseAccount, releaseTags } from '../lib/code-host/github/releases.mjs';
import { githubHost } from '../lib/code-host/github/pr.mjs';
import { repoOf } from '../lib/config.mjs';
import { FACTORY_REPO, PUBLIC_SOURCE, systemPrefix } from '../lib/system-root.mjs';
import { ownersNow } from './plan-digest.mjs';
import { ghOnce, publishArtifact, verifyArtifact } from './release-artifact.mjs';

/** The last release before the bridge (#922 row 14): every release from it on carries its artifact. */
const FIRST = '0.7.23';

/** @typedef {import('./release-artifact.mjs').Gh} Gh */
/** @typedef {import('../lib/code-host/port.mjs').CodeHost} CodeHost */
/** @typedef {import('../lib/code-host/port.mjs').Refusal} Refusal */
/** @typedef {(cmd: string, args: string[]) => string} Sh */

/** @param {unknown} error */
const why = (error) => String(/** @type {any} */ (error)?.message ?? error).split('\n')[0].slice(0, 200);

/** @param {string} tag */
const versionOf = (tag) => /** @type {string} */ (TAG.exec(tag)?.[1]);

/** The release tags `from` holds, as its remote lists them: a tag made on another machine is there too. @param {Sh} sh @param {string} from */
const remoteTags = (sh, from) => sh('git', ['ls-remote', '--tags', '--refs', from]).split('\n').map((line) => line.split('\t')[1]?.replace(/^refs\/tags\//, '') ?? '').filter((t) => TAG.test(t));

/** The tags at `from` from `first` up to `version`, oldest first, with no published release. @param {{ sh: Sh, host: CodeHost, repo: string, from: string, first: string, version: string }} o */
function unpublished({ sh, host, repo, from, first, version }) {
  const tags = remoteTags(sh, from);
  const listed = host.releases(repo);
  if (!listed.ok) throw (/** @type {Refusal} */ (listed).cause);
  const released = new Set(listed.value.filter((r) => !r.draft).map((r) => r.tag));
  const due = tags.filter((t) => compareVersions(versionOf(t), first) >= 0 && compareVersions(versionOf(t), version) < 0 && !released.has(t));
  return [...new Set(due)].sort((a, b) => compareVersions(versionOf(a), versionOf(b)));
}

/**
 * Never throws: a failure is one `!!` line, and the release stands, as a tag that failed does (release-tag.mjs).
 * @param {{ tag: string, sh: Sh, log: (line: string) => void, repo?: string, from?: string, gh?: Gh, host?: CodeHost, first?: string, train?: number | null }} o
 * @returns {string[]} the tags whose artifact is published and verified
 */
export function publishReleases({ tag, sh, log, repo, from, gh = ghOnce, host = githubHost({ sh, gh }), first = FIRST, train = null }) {
  if (!TAG.test(tag)) {
    log(`== ${tag} is the system's tag beside a product: an artifact is published only where the system is the repository's root`);
    return [];
  }
  const hand = (/** @type {string} */ t) => `node ${systemPrefix()}train/release-artifact.mjs --publish --tag ${t}, then --verify --tag ${t}`;
  let source;
  try {
    source = { repo: repo ?? repoOf(), from: from ?? releaseRepo(repo ?? repoOf()) };
  } catch (error) {
    log(`!! the artifact of ${tag} was not published (${why(error)}); the release stands: ${hand(tag)}`);
    return [];
  }
  let tags = [tag];
  try {
    tags = [tag, ...unpublished({ sh, host, ...source, first, version: versionOf(tag) })];
  } catch (error) {
    log(`!! the releases from v${first} before ${tag} were not checked for an artifact (${why(error)}); they stand: for each with none, ${hand('v<version>')}`);
  }
  const done = [];
  for (const t of tags) {
    try {
      publishArtifact({ tag: t, ...source, gh, log });
      if (verifyArtifact({ tag: t, ...source, gh, log }).ok) done.push(t);
    } catch (error) {
      log(`!! the artifact of ${t} was not published (${why(error)}); the release stands: ${hand(t)}`);
    }
  }
  if (source.repo.toLowerCase() === FACTORY_REPO.toLowerCase()) publishPublic({ tag, sh, gh, log, train, from: source.from, verified: done.includes(tag) });
  return done;
}

/** The publish's own `!!` verdict where it printed one, else the call's first line. @param {unknown} error */
function toolWhy(error) {
  const e = /** @type {any} */ (error);
  const said = [e?.stderr, e?.stdout].flatMap((t) => String(t ?? '').split('\n')).map((l) => l.trim()).filter((l) => l.startsWith('!!'));
  const verdict = said.find((l) => /^!! red:/.test(l));
  return (verdict ? [verdict, said.find((l) => l !== verdict)].filter(Boolean).join('; ') : (said.at(-1) ?? why(error))).replace(/^!!\s*/, '').slice(0, 300);
}

/** gh's answer as text, its failure thrown. @param {Gh} gh @returns {(args: string[]) => string} */
const textOf = (gh) => (args) => {
  const r = gh(args);
  if (r.status !== 0) throw new Error(r.stderr.trim().split('\n')[0] || `gh exited ${r.status}`);
  return r.stdout;
};

/**
 * The factory's releases the public source lacks between its newest and `tag`, oldest first, then `tag`: the publish writes one
 * commit per release in their order, so one published over a missing release would leave that one unpublishable. `tag` alone
 * where the public source holds none: its first publish is an owner's. The factory's tags are its remote's, `from`, as the
 * artifact's step reads them: a release tagged on another machine is no local tag here.
 * @param {{ sh: Sh, read: (args: string[]) => string, tag: string, from: string }} o
 */
function dueTags({ sh, read, tag, from }) {
  const newest = releaseTags(read, PUBLIC_SOURCE).at(-1);
  if (!newest) return [tag];
  const gap = [...new Set(remoteTags(sh, from).map(versionOf))].filter((v) => compareVersions(v, newest) > 0 && compareVersions(v, versionOf(tag)) < 0).sort(compareVersions);
  return [...gap.map((v) => `v${v}`), tag];
}

/**
 * The publish's steps for one release; null once it is published and verified there, else why it stopped. An earlier release's
 * tag is fetched from `from` first, since the publish reads the tag in this checkout, and never moved where it is here.
 * @param {{ sh: Sh, tag: string, email: string, from: string | null }} o
 */
function publishOne({ sh, tag, email, from }) {
  const [tool, verify] = [`${systemPrefix()}move/publish.mjs`, `${systemPrefix()}train/release-artifact.mjs`];
  const fetch = from ? [['its tag', 'git', ['fetch', '-q', '--no-tags', from, `refs/tags/${tag}:refs/tags/${tag}`]]] : [];
  const steps = [...fetch, ['its dry run', 'node', [tool, '--dry-run', '--tag', tag]], ['the publish', 'node', [tool, '--tag', tag, '--author', email]], ['its verify', 'node', [verify, '--verify', '--tag', tag, '--repo', PUBLIC_SOURCE]]];
  for (const [what, cmd, args] of /** @type {[string, string, string[]][]} */ (steps)) {
    try {
      sh(cmd, args);
    } catch (error) {
      return `${what} stopped: ${toolWhy(error)}`;
    }
  }
  return null;
}

/** The releases left to publish, said with their commands, and put on the train's manual tail in their order. @param {{ sh: Sh, log: (line: string) => void, train: number | null, tags: string[], reason: string }} o */
function toTail({ sh, log, train, tags, reason }) {
  const [tool, verify] = [`${systemPrefix()}move/publish.mjs`, `${systemPrefix()}train/release-artifact.mjs`];
  const hand = (/** @type {string} */ t) => `node ${tool} --dry-run --tag ${t}, then node ${tool} --tag ${t} --author <ID+login@users.noreply.github.com>, then node ${verify} --verify --tag ${t} --repo ${PUBLIC_SOURCE}`;
  const [named, order] = [tags.join(', '), tags.length > 1 ? ' in this order' : ''];
  log(`!! ${named} not published on the public source, ${PUBLIC_SOURCE} (${reason}); the factory's release stands. By hand, from the factory's checkout${order}: ${tags.map(hand).join('; ')}`);
  if (!train) return false;
  try {
    sh('node', [`${systemPrefix()}train/manual-step.mjs`, '--train', String(train), '--add', `Publish ${named} on ${PUBLIC_SOURCE}${order} with an owner's access (#2344): node ${tool} --tag <each> --author <noreply>, after its --dry-run; ${reason}`]);
    log(`== the publish of ${named} is on train #${train}'s manual tail`);
  } catch (error) {
    log(`!! the publish of ${named} was not put on train #${train}'s manual tail (${why(error)}): add it, node ${systemPrefix()}train/manual-step.mjs --train ${train} --add "Publish ${named} on ${PUBLIC_SOURCE}${order}"`);
  }
  return false;
}

/**
 * #2344: the factory's release on the public source, once its own artifact is verified, after any earlier one it lacks: for
 * each, the publish's dry run, the publish by the release account's noreply address (read from the forge at the step, an
 * RT_OWNERS login, never a setting), then its artifact verified there. Never throws: a step that stops leaves the factory's
 * release as it stands and puts what is left on the train's manual tail with its reason. Which releases go public is #2134's
 * to decide; until then every one does.
 * @param {{ tag: string, sh: Sh, gh?: Gh, log: (line: string) => void, train?: number | null, from?: string, verified: boolean, owners?: () => string[] | null }} o
 *   `from`: the factory's repository its tags are read from
 * @returns {boolean} published and verified there
 */
export function publishPublic({ tag, sh, gh = ghOnce, log, train = null, from = releaseRepo(FACTORY_REPO), verified, owners = ownersNow }) {
  const tail = (/** @type {string} */ reason, tags = [tag]) => toTail({ sh, log, train, tags, reason });
  if (!verified) return tail(`the factory's own artifact of ${tag} is not verified`);
  const read = textOf(gh);
  let account;
  let listed;
  try {
    account = releaseAccount(read);
    listed = owners();
  } catch (error) {
    return tail(`the account the release runs as, or RT_OWNERS, was not read: ${why(error)}`);
  }
  if (!listed?.includes(account.login.toLowerCase())) return tail(`the release runs as @${account.login}, ${listed ? `not one of RT_OWNERS (${listed.join(', ')})` : 'and RT_OWNERS is unset'}: only an owner's account publishes there`);
  let due;
  try {
    due = dueTags({ sh, read, tag, from });
  } catch (error) {
    return tail(`the public source's or the factory's releases were not read: ${why(error)}`);
  }
  for (const [i, t] of due.entries()) {
    const stopped = publishOne({ sh, tag: t, email: account.email, from: t === tag ? null : from });
    if (stopped) return tail(`${t}: ${stopped}`, due.slice(i));
    log(`== ${t} is published on ${PUBLIC_SOURCE} by ${account.email}, its artifact verified there`);
  }
  return true;
}
