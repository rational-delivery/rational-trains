// @ts-check
// The release's files are the product's, from rational-trains.product.conf; unset, each is the first product's of today
// (OLD_RELEASE_FILES), and `none` means the product has no such file.
import { ConfigError, REGISTRY } from '../lib/settings.mjs';
import { NONE, productFact } from '../lib/product.mjs';
import { systemPrefix } from '../lib/system-root.mjs';

/** @typedef {'versionFile' | 'versionManifest' | 'notesChangelog' | 'notesClient' | 'notesGenerate' | 'notesGenerated'} ReleaseKey */

/** What an unset key reads as, and every key under RT_PRODUCT_FACTS=off. @type {Readonly<Record<ReleaseKey, string>>} */
export const OLD_RELEASE_FILES = Object.freeze({
  versionFile: 'VERSION',
  versionManifest: 'apps/app/package.json',
  notesChangelog: 'CHANGELOG.md',
  notesClient: 'apps/app/src/content/whats-new.md',
  notesGenerate: 'node apps/app/scripts/generate-changelog.mjs',
  notesGenerated: 'apps/app/src/utils/changelog.generated.json',
});

export const CHANGELOG_ANCHOR = '<!-- new entries go directly below this line -->\n';

/**
 * @typedef {object} ReleaseFiles
 * @property {string | null} version
 * @property {string | null} manifest
 * @property {string} changelog
 * @property {string | null} client
 * @property {string[] | null} generate
 * @property {string | null} generated
 * @property {string[]} list
 * @property {string} [orca] the Orca plugin's manifest, where the system is the repository: out of `list`, as a car may change it
 */

/** @param {ReleaseKey} key */
const variableOf = (key) => REGISTRY.find((e) => e.key === key)?.variable ?? key;

/**
 * Throws one ConfigError for `none` on the developers' notes, or the generated file and its command named apart.
 * @param {{ fact?: (key: ReleaseKey) => string | null }} [options]
 * @returns {Readonly<ReleaseFiles>}
 */
export function loadReleaseFiles({ fact = productFact } = {}) {
  /** @param {ReleaseKey} key */
  const given = (key) => fact(key) ?? null;
  const [command, generated] = [given('notesGenerate'), given('notesGenerated')];
  if (given('notesChangelog') === NONE) throw new ConfigError(`${variableOf('notesChangelog')} is none, and every release writes its notes there (the cars' fragments, under the release's heading): name the file`);
  // The generator and its file are one fact in two keys: both given, both unset, or the command none.
  if (generated === NONE) throw new ConfigError(`${variableOf('notesGenerated')} is none: it names the file ${variableOf('notesGenerate')} writes; for no generated file, write ${variableOf('notesGenerate')}=none`);
  if (command === NONE && generated != null) throw new ConfigError(`${variableOf('notesGenerate')} is none, and ${variableOf('notesGenerated')} names ${generated}: with nothing to regenerate there is no generated file; take that line out`);
  if (command !== NONE && (command == null) !== (generated == null)) {
    const [set, unset] = command == null ? ['notesGenerated', 'notesGenerate'] : ['notesGenerate', 'notesGenerated'];
    throw new ConfigError(`${variableOf(/** @type {ReleaseKey} */ (set))} is set and ${variableOf(/** @type {ReleaseKey} */ (unset))} is not: the command that regenerates a notes file and the file it writes are named together (or ${variableOf('notesGenerate')}=none), never one of them beside the other's old value`);
  }
  /** @param {ReleaseKey} key */
  const file = (key) => {
    const value = given(key) ?? OLD_RELEASE_FILES[key];
    return value === NONE ? null : value;
  };
  const words = file('notesGenerate');
  const version = file('versionFile');
  const manifest = file('versionManifest');
  const changelog = /** @type {string} */ (file('notesChangelog'));
  const client = file('notesClient');
  const made = words ? file('notesGenerated') : null;
  const list = /** @type {string[]} */ ([version, manifest, made, changelog, client].filter((f) => f != null));
  return Object.freeze({ version, manifest, changelog, client, generate: words ? words.split(' ') : null, generated: made, list: [...new Set(list)] });
}

/** @type {Readonly<ReleaseFiles> | null} */
let mine = null;
export const releaseFiles = () => (mine ??= loadReleaseFiles());

export const ORCA_MANIFEST = 'orca/orca-plugin.json';
/** The system's own second manifest (#2872), where the tree holds it: no product has one, so no product fact names it. @param {Readonly<ReleaseFiles>} files @param {(file: string) => boolean} holds @returns {Readonly<ReleaseFiles>} */
export const withOrca = (files, holds) => (systemPrefix() === '' && files.manifest === '.claude-plugin/plugin.json' && holds(ORCA_MANIFEST) ? Object.freeze({ ...files, orca: ORCA_MANIFEST }) : files);

/** Orca takes semver alone, so a hotfix's fourth part is build metadata there. @param {string} version */
export const orcaVersion = (version) => version.replace(/^(\d+\.\d+\.\d+)\.(\d+)$/, '$1+$2');

/** Every file a release writes. @param {Readonly<ReleaseFiles>} files @returns {string[]} */
export const writtenFiles = (files) => [...files.list, ...(files.orca ? [files.orca] : [])];

/** @param {string} file @param {Readonly<ReleaseFiles>} files */
export const isManifest = (file, files) => file === files.manifest || (files.orca !== undefined && file === files.orca);

/** Each manifest with the version a release writes into it. @param {Readonly<ReleaseFiles>} files @param {string} version @returns {[string, string][]} */
export const manifestVersions = (files, version) => [...(files.manifest ? [/** @type {[string, string]} */ ([files.manifest, version])] : []), ...(files.orca ? [/** @type {[string, string]} */ ([files.orca, orcaVersion(version)])] : [])];

/** @param {string} what */
export const noVersionFile = (what) => `${what} takes its version from the product's version file, and ${variableOf('versionFile')} is none: a release without a version is not built (#1548). Name the file in rational-trains.product.conf`;

/** @param {string} file */
export const shortName = (file) => file.slice(file.lastIndexOf('/') + 1);

/** The files a release writes and its size counts apart, in the classifier's old order; the version manifest is code. @param {Readonly<ReleaseFiles>} files @returns {string[]} */
export const releasePaths = (files) => [files.changelog, files.version, files.generated, files.client].filter((f) => f != null && f !== '').map(String);

/** releasePaths by their last part, each once: the views' and the classifiers' `release` names. @param {Readonly<ReleaseFiles>} files */
export const releaseNames = (files) => [...new Set(releasePaths(files).map(shortName))];

/** releaseNames as one regex alternation, each escaped: the views' and the twins' {{release_files}}. @param {Readonly<ReleaseFiles>} files */
export const releaseAlternation = (files) => releaseNames(files).map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');

/**
 * Replaces only the top-level "version" value's characters; throws when the result would not read back as `three`.
 * @param {string} text
 * @param {string} three
 * @param {string} [file]
 */
export function withManifestVersion(text, three, file = 'the manifest') {
  const refuse = (why) => new Error(`${file}: ${why}, so the release cannot write ${three} into it (RT_VERSION_MANIFEST names a JSON manifest whose top-level "version" carries the version's three parts)`);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw refuse(`it is not JSON (${error.message})`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw refuse('it is not a JSON object');
  if (typeof parsed.version !== 'string') throw refuse('it has no string "version" at its top level');
  // A string at depth 1 followed by `:` is a top-level key; like JSON.parse, the last of two equal keys wins.
  /** @param {number} at */
  const closing = (at) => {
    let end = at + 1;
    while (text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
    return end;
  };
  /** @param {number} at */
  const skip = (at) => {
    while (/\s/.test(text[at] ?? '')) at++;
    return at;
  };
  /** @type {[number, number] | null} */
  let span = null;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      const end = closing(i);
      const colon = skip(end + 1);
      if (depth === 1 && text[colon] === ':' && JSON.parse(text.slice(i, end + 1)) === 'version') {
        const value = skip(colon + 1);
        // Not a string here: a later "version" is the one JSON.parse keeps (it was checked to be a string above).
        span = text[value] === '"' ? [value, closing(value) + 1] : null;
        i = span ? span[1] - 1 : colon;
      } else i = end;
    } else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') depth--;
  }
  if (!span) throw refuse('its top-level "version" was not found in its text');
  const out = `${text.slice(0, span[0])}${JSON.stringify(three)}${text.slice(span[1])}`;
  if (JSON.parse(out).version !== three) throw refuse(`the written text reads "version" as ${JSON.stringify(JSON.parse(out).version)}`);
  return out;
}
