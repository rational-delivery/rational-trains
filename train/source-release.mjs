// @ts-check
// The deployment check's items for the releases a copy and its plugin name (#2344): each held by the repository it names, the
// copy's with its artifact, as the machine step and `marketplace add` read them. Never red on a read that did not answer, and
// the marketplace's item only warns: an account's registration is no product file a trial or an activation could put right.
import fs from 'node:fs';
import path from 'node:path';

import { COPY_FILE, parseRecord, SYSTEM_DIR } from '../ci/copy-integrity.mjs';
import { compareVersions, FIRST_ARTIFACT, versionAt } from '../ci/copy-refresh.mjs';
import { releaseArtifact, releaseTags } from '../lib/code-host/github/releases.mjs';
import { sourceIn } from '../lib/plugin-refresh.mjs';
import { RELEASE_TAG } from '../lib/release.mjs';
import { catalog } from './setup/plugin-settings.mjs';

/** @typedef {{ ok: boolean | null, note?: string, warn?: boolean }} Verdict */
/** @typedef {(args: string[]) => string} Gh */

/** @param {unknown} error */
const firstOf = (error) => String(/** @type {any} */ (error)?.stderr || /** @type {any} */ (error)?.message || error).trim().split('\n')[0].slice(0, 160);

/**
 * Whether `repo` holds v`version`, and its whole artifact where `artifact`; null where the forge did not answer.
 * @param {Gh} gh @param {string} repo @param {string} version @param {boolean} artifact @returns {{ held: boolean | null, why: string }}
 */
function heldBy(gh, repo, version, artifact) {
  let tags;
  try {
    tags = releaseTags(gh, repo);
  } catch (error) {
    return { held: null, why: `${repo}'s tags were not read (${firstOf(error)})` };
  }
  if (!tags.includes(version)) return { held: false, why: `${repo} holds no v${version}` };
  const got = artifact && compareVersions(version, FIRST_ARTIFACT) >= 0 ? releaseArtifact(gh, repo, version) : { state: 'complete' };
  if (got.state === 'complete') return { held: true, why: `${repo} holds v${version}${artifact ? ' with its artifact' : ''}` };
  const why = /** @type {{ why: string }} */ (got).why;
  return { held: got.state === 'unread' ? null : false, why };
}

const PUBLISH = 'the factory publishes it there (node move/publish.mjs --tag v<x.y.z>), or the pin moves to a release it holds';

/** The copy's record and version: the release it names in its source. @param {string | null} root @param {Gh} gh @returns {Verdict} */
function copyReleaseVerdict(root, gh) {
  const record = root && path.join(root, COPY_FILE);
  if (!record || !fs.existsSync(record)) return { ok: true, note: `not applicable: no ${COPY_FILE}, the system's own checkout` };
  const { source } = parseRecord(fs.readFileSync(record, 'utf8'));
  const version = versionAt(path.join(root, SYSTEM_DIR, 'VERSION'));
  if (!version) return { ok: true, note: "not applicable: a copy from before the system's releases names none" };
  const r = heldBy(gh, source, version, true);
  return r.held === true ? { ok: true, note: r.why } : r.held === null ? { ok: null, note: r.why } : { ok: false, note: `${r.why}, the release the copy names: ${PUBLISH}` };
}

/** Each account's marketplace of the plugin, at the release its repository holds. @param {string[]} accounts the check's, by its own settings @param {Gh} gh @returns {Verdict} */
function marketplaceReleaseVerdict(accounts, gh) {
  const { marketplace } = catalog();
  const notes = accounts.flatMap((account) => {
    const source = sourceIn(account, marketplace);
    const version = source?.source === 'github' && typeof source.repo === 'string' ? RELEASE_TAG.exec(String(source.ref ?? ''))?.[1] : undefined;
    return version ? [{ account, ...heldBy(gh, source.repo, version, false) }] : [];
  });
  if (!notes.length) return { ok: true, note: `not applicable: no account registers ${marketplace} at a release of a GitHub repository` };
  const said = (/** @type {typeof notes} */ list) => list.map((n) => `${n.account}: ${n.why}`).join('; ');
  const missing = notes.filter((n) => n.held === false);
  if (missing.length) return { ok: true, warn: true, note: `${said(missing)}, the release ${marketplace} is registered at: ${PUBLISH}` };
  return { ok: notes.some((n) => n.held === null) ? null : true, note: said(notes) };
}

/**
 * The two items, in the check's own shape; `cite` the issue as the check's lines name the system's, `accounts` the Claude
 * accounts the check reads from the target's settings. @param {{ root: string | null, gh: Gh }} io @param {string} cite @param {() => string[]} accounts
 */
export const sourceReleaseItems = (io, cite, accounts) => [
  { group: 'The checkout', label: `the copy's release in its source (${cite})`, check: () => copyReleaseVerdict(io.root, io.gh) },
  { group: 'The checkout', label: `the plugin's marketplace release (${cite})`, check: () => marketplaceReleaseVerdict(accounts(), io.gh) },
];
