#!/usr/bin/env node
// @ts-check
//   node rational-trains/train/release-artifact.mjs --build --tag v<version> --out DIR [--repo <owner/repo>] [--from <url|path>]
//   node rational-trains/train/release-artifact.mjs --publish --tag v<version> [--repo <owner/repo>] [--from <url|path>]
//   node rational-trains/train/release-artifact.mjs --verify --tag v<version> [--repo <owner/repo>] [--from <url|path>]
// A release's copy and plugin from its exact tag, and its install.sh where the tag holds one, with SHA256SUMS and manifest.json; a
// published release's files are never edited.
// 0 built, published (or there alike) or verified; 1 a step failed or the release does not match; 2 usage or refused.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';

import { isMain } from '../lib/main.mjs';
import { COPY_FILE, hashes, parseRecord } from '../ci/copy-integrity.mjs';
import { compareVersions, copiedFiles, fetchTag, Refused, SOURCE, TAG, versionAt } from '../ci/copy-refresh.mjs';
import { releaseRepo } from '../lib/release-names.mjs';
import { isCopy } from '../ci/static/ratchet.mjs';
import { repoOf } from '../lib/config.mjs';
import { REPO_ROOT } from '../lib/settings.mjs';
import { installationOf, SYSTEM_FOLDER } from '../lib/system-root.mjs';
import { ghRun } from '../quality/gh.mjs';

const USAGE = 'node rational-trains/train/release-artifact.mjs --build --tag v<version> --out DIR | --publish --tag v<version> | --verify --tag v<version> [--repo <owner/repo>] [--from <url|path>]';
export const SUMS = 'SHA256SUMS';
export const MANIFEST = 'manifest.json';
export const INSTALLER = 'install.sh';
/** The Node a release runs on, committed: a rebuild of the tag reads the same bytes (train/node-release.mjs writes it). */
export const NODE_RECORD = 'lib/node-release.json';
const INSTALL_SCRIPT = 'bin/install.sh';
const RELEASE_SOURCE = 'lib/code-host/github/release-source.sh';
/** The whole line of bin/install.sh that RELEASE_SOURCE takes the place of; it never changes, as a later release rebuilds an earlier tag. */
export const SOURCE_LINE = '# @release-source@';
const OPTIONS = /** @type {const} */ ({ build: { type: 'boolean' }, publish: { type: 'boolean' }, verify: { type: 'boolean' }, tag: { type: 'string' }, out: { type: 'string' }, repo: { type: 'string' }, from: { type: 'string' } });

/** @typedef {(args: string[]) => { status: number | null, stdout: string, stderr: string }} Gh */
/** @typedef {{ name: string, size: number, sha256: string }} Asset */
/** @typedef {{ version: string, archives: Record<string, string> }} NodeRelease archives: an official archive's name → its sha256 */
/** @typedef {{ name: string, version: string, tag: string, commit: string, assets: Asset[], node?: NodeRelease, files: Record<string, string> }} Manifest */
/** @typedef {{ manifest: Manifest, digest: string, sums: string }} Built */
/** @typedef {{ isDraft: boolean, isImmutable: boolean, assets: { name: string }[] }} Release */

/** The copy's tarball, then the plugin's. @param {string} version */
export const assetNames = (version) => [`${SYSTEM_FOLDER}-${version}-copy.tar.gz`, `${SYSTEM_FOLDER}-${version}-plugin.tar.gz`];

/** What the build's tag gives, never what this code's version would. @param {Built} built */
const artifactNames = (built) => [...built.manifest.assets.map((a) => a.name), MANIFEST, SUMS];

/** @param {Buffer | string} bytes */
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** Through the wrapper, which waits out a rate limit (#1736). @type {Gh} */
export const ghOnce = (args) => {
  try {
    return { status: 0, stdout: ghRun(args, { timeout: 600_000, killSignal: 'SIGKILL' }), stderr: '' };
  } catch (error) {
    const e = /** @type {{ status?: number | null, stderr?: string, message?: string }} */ (error);
    return { status: e.status ?? 1, stdout: '', stderr: String(e.stderr || e.message || error) };
  }
};

/** @param {ReturnType<Gh>} r @param {string} what */
function ghOut(r, what) {
  if (r.status !== 0) throw new Error(`gh release ${what} failed: ${r.stderr.trim().split('\n')[0]}`);
  return r.stdout;
}

/** No person's or machine's git or gzip config, so every machine packs a tag alike. */
const packEnv = () => ({ ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1', GZIP: undefined });

/** @param {string} cmd @param {string[]} args @param {Buffer} [input] @returns {Buffer} */
function pack(cmd, args, input) {
  const r = spawnSync(cmd, args, { input, maxBuffer: 1024 ** 3, env: packEnv() });
  if (r.status !== 0) throw new Error(`${cmd} failed: ${String(r.error ?? r.stderr ?? '').trim().split('\n')[0]}`);
  return r.stdout;
}

/** @template T @param {string} prefix @param {(dir: string) => T} fn @returns {T} */
function inScratch(prefix, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The tag's files at `paths`, every file for none, under rational-trains/ and its commit's time. @param {string} repo @param {string} tag @param {string[]} paths */
const archive = (repo, tag, paths) => pack('git', ['--literal-pathspecs', '-C', repo, 'archive', '--format=tar', `--prefix=${SYSTEM_FOLDER}/`, `refs/tags/${tag}`, '--', ...paths]);

/** The plugin is the tree the tag's marketplace serves; only its root is packed. @param {string} tree */
function servedRoot(tree) {
  const file = path.join(tree, '.claude-plugin/marketplace.json');
  const source = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8'))?.plugins?.[0]?.source : undefined;
  if (source !== './') throw new Refused(`the tag's .claude-plugin/marketplace.json serves its plugin from ${JSON.stringify(source ?? null)}, and only "./", the tag's whole tree, is packed`);
}

/** bin/install.sh with the release source in it, one self-contained file; null for a tree that holds none. @param {string} tree @returns {Buffer | null} */
function installerOf(tree) {
  const script = bytesOf(path.join(tree, INSTALL_SCRIPT));
  if (!script) return null;
  const source = bytesOf(path.join(tree, RELEASE_SOURCE));
  if (!source) throw new Error(`the tag holds ${INSTALL_SCRIPT} and no ${RELEASE_SOURCE}, which goes into it: nothing is built`);
  const lines = String(script).split('\n');
  const at = lines.indexOf(SOURCE_LINE);
  if (at < 0 || lines.includes(SOURCE_LINE, at + 1)) throw new Error(`the tag's ${INSTALL_SCRIPT} holds the line ${JSON.stringify(SOURCE_LINE)} ${at < 0 ? 'nowhere' : 'more than once'}: nothing is built`);
  return Buffer.from(lines.with(at, String(source).trimEnd()).join('\n'));
}

/** The manifest's `node`, absent for a tree with no record. @param {string} tree @returns {{ node?: NodeRelease }} */
function nodeOf(tree) {
  const text = bytesOf(path.join(tree, NODE_RECORD));
  if (!text) return {};
  const { version, archives } = JSON.parse(String(text));
  return { node: { version, archives } };
}

/**
 * The release's files into `out`, from the exact tag: two builds of one tag are byte-identical.
 * @param {{ tag: string, out: string, from: string }} o @returns {Built}
 */
export function buildArtifact({ tag, out, from }) {
  const version = TAG.exec(tag)?.[1];
  if (!version) throw new Refused(`--tag takes a release tag of the system, v<major>.<minor>.<patch>: ${JSON.stringify(tag)}`);
  return inScratch('release-artifact-', (dir) => {
    const { tree, commit } = fetchTag({ from, tag, dir });
    const found = versionAt(path.join(tree, 'VERSION'));
    if (found !== version) throw new Error(`${tag}'s VERSION reads ${found ?? 'nothing'}, not ${version}: nothing is built`);
    servedRoot(tree);
    // fetchTag's bare repository.
    const repo = path.join(dir, 'repo.git');
    const copy = archive(repo, tag, copiedFiles(tree));
    const root = path.join(dir, 'copy');
    fs.mkdirSync(root);
    pack('tar', ['-x', '-C', root], copy);
    // The packed copy's, never fetchTag's tree: a person's git config may have changed that one's line endings.
    const packed = path.join(root, SYSTEM_FOLDER);
    const installer = installerOf(packed);
    const tarballs = [copy, archive(repo, tag, [])].map((tar, i) => ({ name: assetNames(version)[i], bytes: pack('gzip', ['-n', '-9'], tar) }));
    fs.mkdirSync(out, { recursive: true });
    const assets = [...tarballs, ...(installer ? [{ name: INSTALLER, bytes: installer }] : [])].map(({ name, bytes }) => {
      fs.writeFileSync(path.join(out, name), bytes);
      return { name, size: bytes.length, sha256: sha256(bytes) };
    });
    const manifest = { name: SYSTEM_FOLDER, version, tag, commit, assets, ...nodeOf(packed), files: Object.fromEntries(hashes(root)) };
    const text = `${JSON.stringify(manifest, null, 2)}\n`;
    const digest = sha256(text);
    const sums = [...assets, { name: MANIFEST, sha256: digest }].map((a) => `${a.sha256}  ${a.name}\n`).join('');
    fs.writeFileSync(path.join(out, MANIFEST), text);
    fs.writeFileSync(path.join(out, SUMS), sums);
    return { manifest, digest, sums };
  });
}

/** @param {Gh} gh @param {string} repo @param {string} tag @returns {Release | null} */
function releaseOf(gh, repo, tag) {
  const r = gh(['release', 'view', tag, '--repo', repo, '--json', 'isDraft,isImmutable,assets']);
  return r.status !== 0 && /release not found/i.test(r.stderr) ? null : JSON.parse(ghOut(r, 'view'));
}

/** @param {Release | null} release @param {string} tag @param {(line: string) => void} log */
function immutableLine(release, tag, log) {
  if (release && !release.isImmutable) log(`!! the release ${tag} is not immutable, so its assets can still change: turn on the repository's immutable releases (Settings, General, Releases)`);
}

/**
 * The release's manifest digest where it holds this build's files and passes the verify's checks against it, else null.
 * @param {Gh} gh @param {string} repo @param {string} tag @param {Release} there @param {Built} built @param {string} fresh @returns {string | null}
 */
function sameRelease(gh, repo, tag, there, built, fresh) {
  if (there.assets.map((a) => a.name).sort().join('\n') !== artifactNames(built).sort().join('\n')) return null;
  const got = path.join(fresh, 'there');
  fs.mkdirSync(got);
  ghOut(gh(['release', 'download', tag, '--repo', repo, '--dir', got]), 'download');
  const alike = !againstSums(got, artifactNames(built)).length && !againstBuild(got, built, fresh).length;
  return alike ? sha256(fs.readFileSync(path.join(got, MANIFEST))) : null;
}

/** The newest release's tag where one is newer than `version`, else null. @param {Gh} gh @param {string} repo @param {string} version @returns {string | null} */
function newerRelease(gh, repo, version) {
  /** @type {{ tagName: string }[]} */
  const releases = JSON.parse(ghOut(gh(['release', 'list', '--repo', repo, '--exclude-drafts', '--json', 'tagName', '--limit', '1000']), 'list'));
  let [newest, at] = [/** @type {string | null} */ (null), version];
  for (const r of releases) {
    const v = TAG.exec(r.tagName)?.[1];
    if (v && compareVersions(v, at) > 0) [newest, at] = [r.tagName, v];
  }
  return newest;
}

/**
 * After a create that took Latest, a newer release another publisher made meanwhile takes the mark back (#1013 C2); a
 * failure here is said and never fails the publish, whose release stands.
 * @param {Gh} gh @param {string} repo @param {string} version @param {(line: string) => void} log
 */
function latestBack(gh, repo, version, log) {
  try {
    const newer = newerRelease(gh, repo, version);
    if (!newer) return;
    ghOut(gh(['release', 'edit', newer, '--repo', repo, '--latest']), 'edit');
    log(`== ${newer} of ${repo} was published meanwhile and is newer: the Latest mark is back on it`);
  } catch (error) {
    const why = String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0];
    log(`!! the Latest mark was not checked again after the create (${why}): where a release newer than ${version} is out, gh release edit <its tag> --repo ${repo} --latest`);
  }
}

/**
 * Builds the tag's artifact and makes its release once; a release already there is left alike or refused, never edited.
 * Only the system's own repository publishes, as only it tags (train/release-tag.mjs), and the public source, from the commit
 * move/publish.mjs wrote there (#1971): the release names its repository, so its check holds from any checkout.
 * @param {{ tag: string, repo: string, from?: string, gh?: Gh, copy?: boolean, log?: (line: string) => void }} o
 * @returns {{ published: boolean, digest: string }}
 */
export function publishArtifact({ tag, repo, from = releaseRepo(repo), gh = ghOnce, copy = isCopy(), log = console.log }) {
  if (copy) throw new Refused(`a product's copy of the system (${COPY_FILE}) publishes no release: the system's releases are published in its own repository`);
  return inScratch('release-publish-', (dir) => {
    const built = buildArtifact({ tag, out: dir, from });
    const { version, commit } = built.manifest;
    const there = releaseOf(gh, repo, tag);
    if (there?.isDraft) throw new Refused(`${tag} has a draft release in ${repo}, which a failed publish may have left: it is never edited; delete it (gh release delete ${tag} --repo ${repo}), then publish again`);
    const held = there && sameRelease(gh, repo, tag, there, built, dir);
    if (there && !held) throw new Refused(`${tag} already has a release in ${repo} with other assets or contents than this build's: a published release is never edited; --verify --tag ${tag} --repo ${repo} names how it differs`);
    if (held) {
      log(`== the release ${tag} of ${repo} already holds this artifact: nothing to do (digest sha256:${held})`);
      immutableLine(there, tag, log);
      return { published: false, digest: held };
    }
    const notes = `The copy and the plugin of Rational Trains ${version}, built from ${tag} at ${commit}. SHA256SUMS holds each asset's sha256; manifest.json's digest is sha256:${built.digest}. Check them: node rational-trains/train/release-artifact.mjs --verify --tag ${tag} --repo ${repo}`;
    const files = artifactNames(built).map((name) => path.join(dir, name));
    // Latest only where no release is newer, so an older release published later never takes the mark.
    const latest = newerRelease(gh, repo, version) === null;
    ghOut(gh(['release', 'create', tag, '--repo', repo, '--verify-tag', `--latest=${latest}`, '--title', `Rational Trains ${version}`, '--notes', notes, ...files]), 'create');
    log(`== the release ${tag} of ${repo} is published with its artifact, ${commit.slice(0, 12)}: digest sha256:${built.digest}`);
    if (latest) latestBack(gh, repo, version, log);
    immutableLine(releaseOf(gh, repo, tag), tag, log);
    return { published: true, digest: built.digest };
  });
}

/** @param {string} file @returns {Buffer | null} */
const bytesOf = (file) => (fs.existsSync(file) ? fs.readFileSync(file) : null);

/** @param {Buffer | null} bytes @returns {Record<string, any>} */
function jsonOf(bytes) {
  try {
    return JSON.parse(String(bytes)) ?? {};
  } catch {
    return {};
  }
}

/** @param {string} text @returns {Map<string, string>} name → sha256, as `sha256sum -c` reads the lines */
export const sumsOf = (text) =>
  new Map(
    text.split('\n').flatMap((line) => {
      const m = /^([0-9a-f]{64}) {2}(\S.*)$/.exec(line);
      return m ? [/** @type {[string, string]} */ ([m[2], m[1]])] : [];
    }),
  );

/** Each downloaded file's sha256 as SHA256SUMS names it, and each asset's as manifest.json does. @param {string} got @param {string[]} names @returns {string[]} */
function againstSums(got, names) {
  const sums = sumsOf(String(bytesOf(path.join(got, SUMS)) ?? ''));
  const assets = jsonOf(bytesOf(path.join(got, MANIFEST))).assets;
  const recorded = new Map((Array.isArray(assets) ? assets : []).map((/** @type {Partial<Asset>} */ a) => [a?.name, a?.sha256]));
  const problems = [];
  for (const name of names) {
    const bytes = bytesOf(path.join(got, name));
    const sha = bytes && sha256(bytes);
    if (!sha) problems.push(`${name}: missing`);
    else if (name !== SUMS && sha !== sums.get(name)) problems.push(`${name}: its sha256 is not the one ${SUMS} names`);
    else if (name !== SUMS && name !== MANIFEST && sha !== recorded.get(name)) problems.push(`${name}: its sha256 is not the one ${MANIFEST} names`);
  }
  return problems;
}

/** @param {string} a @param {string} b */
function sameTar(a, b) {
  try {
    return gunzipSync(fs.readFileSync(a)).equals(gunzipSync(fs.readFileSync(b)));
  } catch {
    return false;
  }
}

/** The manifest's commit, Node and files, the installer and each tarball's tar, as a fresh build from the tag has them. @param {string} got @param {Built} built @param {string} fresh @returns {string[]} */
function againstBuild(got, built, fresh) {
  const manifest = jsonOf(bytesOf(path.join(got, MANIFEST)));
  const fields = /** @type {const} */ (['version', 'tag', 'commit']);
  const problems = fields.filter((k) => manifest[k] !== built.manifest[k]).map((k) => `${MANIFEST}: its ${k} reads ${JSON.stringify(manifest[k] ?? null)}, a fresh build's ${built.manifest[k]}`);
  if (JSON.stringify(manifest.files) !== JSON.stringify(built.manifest.files)) problems.push(`${MANIFEST}: its files' sha256 are not a fresh build's`);
  if (JSON.stringify(manifest.node) !== JSON.stringify(built.manifest.node)) problems.push(`${MANIFEST}: its node is not the tag's ${NODE_RECORD}`);
  const [installer, own] = [got, fresh].map((dir) => bytesOf(path.join(dir, INSTALLER)));
  if (own && !installer?.equals(own)) problems.push(`${INSTALLER}: it is not a fresh build's`);
  for (const name of assetNames(built.manifest.version)) if (!sameTar(path.join(got, name), path.join(fresh, name))) problems.push(`${name}: it does not unpack to a fresh build's tar`);
  return problems;
}

/**
 * Downloads the release's assets and checks them against SHA256SUMS, manifest.json and a fresh build from the tag.
 * @param {{ tag: string, repo: string, from?: string, gh?: Gh, log?: (line: string) => void }} o
 * @returns {{ ok: boolean, problems: string[], digest: string | null }}
 */
export function verifyArtifact({ tag, repo, from = releaseRepo(repo), gh = ghOnce, log = console.log }) {
  const there = releaseOf(gh, repo, tag);
  if (!there) {
    log(`!! ${tag} has no release in ${repo}: no artifact to verify`);
    return { ok: false, problems: [`${tag} has no release in ${repo}`], digest: null };
  }
  return inScratch('release-verify-', (dir) => {
    const [got, fresh] = [path.join(dir, 'got'), path.join(dir, 'fresh')];
    fs.mkdirSync(got);
    if (there.assets.length) ghOut(gh(['release', 'download', tag, '--repo', repo, '--dir', got]), 'download');
    const built = buildArtifact({ tag, out: fresh, from });
    const others = fs.readdirSync(got).filter((name) => !artifactNames(built).includes(name));
    const problems = [...others.map((name) => `${name}: an asset no artifact holds`), ...againstSums(got, artifactNames(built)), ...againstBuild(got, built, fresh)];
    const manifest = bytesOf(path.join(got, MANIFEST));
    const digest = manifest && sha256(manifest);
    const alike = String(bytesOf(path.join(got, SUMS))) === built.sums ? 'byte-identical to a fresh build from the tag' : "the same tars as a fresh build from the tag, which this machine's gzip compresses otherwise";
    if (problems.length) for (const line of [`!! the release ${tag} of ${repo} does not match its artifact:`, ...problems.map((p) => `   ${p}`)]) log(line);
    else log(`== the release ${tag} of ${repo} is verified, ${alike}: digest sha256:${digest}`);
    immutableLine(there, tag, log);
    return { ok: !problems.length, problems, digest };
  });
}

/** The system's own repository: a product's pin names it, or its copy's record; the system's own checkout is it. */
export function systemRepository(root = REPO_ROOT) {
  const held = installationOf(root);
  if (held?.kind === 'pin') return held.pin.source;
  const record = path.join(root, COPY_FILE);
  return fs.existsSync(record) ? parseRecord(fs.readFileSync(record, 'utf8')).source : repoOf();
}

/** One mode and its tag, --out with --build alone, a repository as owner/repo; null otherwise. @param {string[]} argv */
function parsed(argv) {
  /** @type {{ build?: boolean, publish?: boolean, verify?: boolean, tag?: string, out?: string, repo?: string, from?: string }} */
  let values;
  try {
    ({ values } = /** @type {any} */ (parseArgs({ args: argv, options: OPTIONS })));
  } catch {
    return null;
  }
  const modes = [values.build, values.publish, values.verify].filter(Boolean).length;
  const fits = modes === 1 && Boolean(values.tag) && Boolean(values.build) === (values.out !== undefined) && (values.repo === undefined || SOURCE.test(values.repo));
  return fits ? values : null;
}

/** @param {string[]} argv @param {{ gh?: Gh, log?: (line: string) => void, error?: (line: string) => void }} [io] @returns {number} */
export function main(argv, { gh = ghOnce, log = console.log, error = console.error } = {}) {
  const a = parsed(argv);
  if (!a) {
    error(USAGE);
    return 2;
  }
  const tag = String(a.tag);
  try {
    const repo = a.repo ?? systemRepository();
    const from = a.from ?? releaseRepo(repo);
    if (a.verify) return verifyArtifact({ tag, repo, from, gh, log }).ok ? 0 : 1;
    if (a.publish) publishArtifact({ tag, repo, from, gh, log });
    else {
      const built = buildArtifact({ tag, out: path.resolve(String(a.out)), from });
      log(`== ${tag} at ${built.manifest.commit.slice(0, 12)}: ${artifactNames(built).join(', ')} in ${a.out}; digest sha256:${built.digest}`);
    }
    return 0;
  } catch (e) {
    error(`release-artifact: ${/** @type {Error} */ (e).message}`);
    return e instanceof Refused ? 2 : 1;
  }
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
