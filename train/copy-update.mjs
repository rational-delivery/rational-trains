// @ts-check
// What a merge into main carries: the product's version, or, under RT_COPY_UPDATE_RELEASE=none, a copy update (#599).
import path from 'node:path';

import { compareVersions } from '../ci/copy-refresh.mjs';
import { BASELINE_DIR } from '../ci/static/ratchet.mjs';
import { DIRECTION_SINCE, DIRECTION_STRENGTHS_SINCE, directionFiles, placesOf, SESSIONS_RULE_SINCE, sessionsOutFiles, sessionsRuleFiles, strengthsFiles, TODO_RULE_SINCE, todoRuleFiles } from '../lib/instructions.mjs';
import { NONE, PRODUCT_FILE, REPO_ROOT } from '../lib/product.mjs';
import { loadSettings, parseEnvFile } from '../lib/settings.mjs';
import { SKILLS_HOST } from '../lib/skills.mjs';
import { COPY_FILE, copyPrefix, systemPrefix } from '../lib/system-root.mjs';
import { noVersionFile, shortName } from './release-files.mjs';
import { COPY_VERSION } from './copy-offer.mjs';
import { ownedAt, sameSettings, withoutOwned } from './setup/claude-settings.mjs';
import { CLAUDE_SETTINGS, pluginChangeAlone } from './setup/plugin-settings.mjs';
import { TEMPLATE_DIR, TEMPLATES } from './setup/templates.mjs';
import { parse } from './versions.mjs';

/** @typedef {(cmd: string, args: string[], opts?: { inherit?: boolean }) => string} Sh */
/** @typedef {{ version: string, files: string[], prefix: string, allowOut?: boolean }} CopyUpdate allowOut: the factory's allow rules out, ahead of a rollback (#2156) */

/** Unset is `version`: an update is a release of the product as before. @param {(key: string) => string | null | undefined} [get] */
export const copyUpdateNone = (get = (key) => loadSettings().get(key)) => get('copyUpdateRelease') === NONE;

/** What an update writes (updating.md, "What it never does"), and nothing else. @param {string} file @param {{ prefix?: string | null, baselines?: string | null }} [o] */
export function copyPath(file, { prefix = copyPrefix(), baselines = BASELINE_DIR && path.relative(REPO_ROOT, BASELINE_DIR) } = {}) {
  if (!prefix) return false;
  return file.startsWith(prefix) || [COPY_FILE, PRODUCT_FILE, ...TEMPLATES.map((t) => `${TEMPLATE_DIR}/${t}`)].includes(file) || Boolean(baselines && file.startsWith(`${baselines}/`));
}

/** The merge commit as a shell reads it, for a hand-finish when the queue could not. @param {number | string} pr */
export const mergeCommitOf = (pr) => `"$(gh pr view ${pr} --json mergeCommit --jq .mergeCommit.oid)"`;

/** @param {{ version: string, sha?: string | null, pr: number | string, prefix?: string }} o */
export const copyVerifyCommand = ({ version, sha, pr, prefix = systemPrefix() }) => `node ${prefix}quality/prod-verify.mjs --copy-update ${version} --sha ${sha ?? mergeCommitOf(pr)} --pr ${pr}`;

/** Null when every file is the copy's; else why not, naming at most ten. @param {string[]} files @param {{ prefix: string, isCopyPath?: typeof copyPath }} o */
function outsideCopy(files, { prefix, isCopyPath = copyPath }) {
  const other = files.filter((f) => !isCopyPath(f, { prefix }));
  return other.length ? `this PR changes ${other.length} file(s) outside the copy: ${other.slice(0, 10).join(', ')}${other.length > 10 ? ', …' : ''}` : null;
}

/** @param {Sh} sh @returns {(rev: string, file: string) => string | null} */
const reader = (sh) => (rev, file) => {
  try {
    return sh('git', ['show', `${rev}:${file}`]).trim();
  } catch {
    return null;
  }
};

/**
 * A copy in .claude/skills/ as the update's sync leaves it (#755): its source's bytes at head, or removed with its source.
 * @param {(rev: string, file: string) => string | null} at @param {{ prefix: string, base: string, head: string }} o
 */
const syncedSkill = (at, { prefix, base, head }) => (/** @type {string} */ file) => {
  if (!file.startsWith(SKILLS_HOST)) return false;
  const source = `${prefix}skills/${file.slice(SKILLS_HOST.length)}`;
  const copy = at(head, file);
  return copy == null ? at(head, source) == null && at(base, source) != null : copy === at(head, source);
};

/**
 * #827 L3: the settings as the sync's ruleSkills leaves them, the plugin's entries their only change; #2156: or the factory's allow
 * rules, a file they alone filled removed with them.
 * @param {(rev: string, file: string) => string | null} at @param {{ base: string, head: string }} o
 */
export const pluginSettingsAlone = (at, { base, head }) => (/** @type {string} */ file) => {
  const [now, was] = file === CLAUDE_SETTINGS ? [at(head, file), at(base, file)] : [null, null];
  return (now ?? was) != null && pluginChangeAlone(now ?? '{}', was);
};

const ENTRY_FILES = ['AGENTS.md', 'CLAUDE.md'];

/**
 * #1432: a root entry file, or the file its link names, exactly as the update crossing TODO_RULE_SINCE lays the to-do pointer in it;
 * #1578: and the direction's drafts and pointer as the update crossing DIRECTION_SINCE lays them over it, at the places head's files give;
 * #2326: and that pointer's line as the update crossing DIRECTION_STRENGTHS_SINCE refreshes it;
 * #2139: and the session rules' pointer as the update crossing SESSIONS_RULE_SINCE lays it, or as a rollback below it takes it out.
 * @param {Sh} sh @param {{ base: string, head: string, prefix?: string }} o @returns {(file: string) => boolean}
 */
export function todoPointerAlone(sh, { base, head, prefix = systemPrefix() }) {
  const show = (/** @type {string} */ rev, /** @type {string} */ file) => {
    try {
      return sh('git', ['show', `${rev}:${file}`]);
    } catch {
      return null;
    }
  };
  /** @type {Record<string, string> | null} */
  let laid = null;
  const lay = () => {
    const [from, to] = [base, head].map((rev) => show(rev, COPY_VERSION)?.trim());
    const crosses = (/** @type {string} */ since) => Boolean(from && to) && compareVersions(String(from), since) < 0 && compareVersions(String(to), since) >= 0;
    const below = Boolean(from && to) && compareVersions(String(to), SESSIONS_RULE_SINCE) < 0 && compareVersions(String(from), SESSIONS_RULE_SINCE) >= 0;
    if (![TODO_RULE_SINCE, DIRECTION_SINCE, DIRECTION_STRENGTHS_SINCE, SESSIONS_RULE_SINCE].some(crosses) && !below) return {};
    const links = new Map(sh('git', ['ls-tree', base, '--', ...ENTRY_FILES]).split('\n').filter((l) => l.startsWith('120000 ')).map((l) => l.split('\t')[1]).map((rel) => [rel, path.posix.normalize(show(base, rel) ?? '')]));
    const real = (/** @type {string} */ rel) => links.get(rel) ?? rel;
    /** @type {Record<string, string>} */
    const out = {};
    const read = (/** @type {string} */ rel) => out[real(rel)] ?? show(base, real(rel));
    const keep = (/** @type {Record<string, string>} */ files) => Object.entries(files).forEach(([rel, text]) => (out[real(rel)] = text));
    const oneFile = real('AGENTS.md') === real('CLAUDE.md');
    if (crosses(TODO_RULE_SINCE)) keep(todoRuleFiles(read, oneFile));
    const places = placesOf(show(head, `${prefix}settings.defaults.conf`), show(head, PRODUCT_FILE));
    if (crosses(DIRECTION_SINCE)) keep(directionFiles(read, places));
    if (crosses(DIRECTION_STRENGTHS_SINCE)) keep(strengthsFiles(read, places));
    if (crosses(SESSIONS_RULE_SINCE)) keep(sessionsRuleFiles(read, oneFile));
    if (below) keep(sessionsOutFiles(read));
    return out;
  };
  return (file) => {
    laid ??= lay();
    return Object.hasOwn(laid, file) && show(head, file) === laid[file];
  };
}

/** @param {typeof copyPath} isCopyPath @param {Sh} sh @param {{ prefix: string, base: string, head: string }} o @returns {typeof copyPath} */
const orSynced = (isCopyPath, sh, o) => {
  const at = reader(sh);
  const [skill, settings, todo] = [syncedSkill(at, o), pluginSettingsAlone(at, o), todoPointerAlone(sh, o)];
  return (file, p) => isCopyPath(file, p) || skill(file) || settings(file) || todo(file);
};

/**
 * The diff as it would merge, after the queue's own steps, checked again: a generator or a merge may have added to it.
 * @param {string[]} files @param {CopyUpdate} copyUpdate @param {{ sh?: Sh, target?: string }} [o] without sh, a skill copy is outside the copy
 */
export function copyAlone(files, { prefix }, { sh, target = 'main' } = {}) {
  const isCopyPath = sh ? orSynced(copyPath, sh, { prefix, base: `origin/${target}`, head: 'HEAD' }) : copyPath;
  const other = outsideCopy(files, { prefix, isCopyPath });
  if (other) throw new Error(`${other}, as it would merge: a copy update merges nothing else (#599)`);
}

/**
 * #2156: the settings alone, and exactly base's without the allow rules its last update added: under none the older release's
 * queue takes no such removal, so a rollback sends it first, through this one's. @param {Sh} sh @param {string[]} files @param {{ base: string, head: string }} o
 */
function allowOutAlone(sh, files, { base, head }) {
  if (files.join() !== CLAUDE_SETTINGS) return false;
  const git = (/** @type {string[]} */ args) => {
    try {
      return sh('git', args);
    } catch {
      return null;
    }
  };
  const owned = ownedAt(git, base);
  const json = (/** @type {string} */ rev) => JSON.parse(git(['show', `${rev}:${CLAUDE_SETTINGS}`]) ?? 'null');
  try {
    return owned != null && sameSettings(json(head), withoutOwned(json(base), owned));
  } catch {
    return false;
  }
}

/**
 * Null: a merge that takes its version. A version-less one is a copy update only under none here and on the target, its copy moved, every path the copy's; else it throws.
 * @param {{ sh: Sh, target: string, head: string, release: { version: string | null }, none?: boolean, copy?: () => string | null, isCopyPath?: typeof copyPath }} o
 * @returns {CopyUpdate | null}
 */
export function copyUpdateCheck({ sh, target, head, release, none = copyUpdateNone(), copy = () => copyPrefix(), isCopyPath = copyPath }) {
  const prefix = none ? copy() : null;
  if (!prefix) return null;
  const at = reader(sh);
  sh('git', ['fetch', 'origin', target]);
  const base = sh('git', ['merge-base', head, `origin/${target}`]).trim();
  if (release.version && at(base, release.version) !== at(head, release.version)) return null;
  const refuse = (/** @type {string} */ why) => Object.assign(new Error(`a merge into ${target} with no version of the product is only a copy update (RT_COPY_UPDATE_RELEASE=none), and ${why}: bump the version and write the notes (release.md)`), { step: 'start' });
  const there = parseEnvFile(at(`origin/${target}`, PRODUCT_FILE) ?? '', PRODUCT_FILE).RT_COPY_UPDATE_RELEASE;
  if (there !== NONE) throw refuse(`origin/${target}'s ${PRODUCT_FILE} reads ${there ?? 'no'} RT_COPY_UPDATE_RELEASE, so this PR cannot make itself one`);
  const version = at(head, COPY_VERSION);
  const files = sh('git', ['diff', '--name-only', '--no-renames', `${base}..${head}`]).split('\n').filter(Boolean);
  if (version && version === at(base, COPY_VERSION) && allowOutAlone(sh, files, { base, head })) return { version, files, prefix, allowOut: true };
  if (!version || version === at(base, COPY_VERSION)) throw refuse(`this PR leaves ${COPY_VERSION} at ${version ?? 'nothing'}`);
  const other = outsideCopy(files, { prefix, isCopyPath: orSynced(isCopyPath, sh, { prefix, base, head }) });
  if (other) throw refuse(other);
  return { version, files, prefix };
}

/**
 * Into main: the copy update, or the car's version as its version file reads it; each refusal is the start step's.
 * @param {{ sh: Sh, target: string, head: string, release: { version: string | null }, readFile: (f: string) => string, log: (line: string) => void, check?: typeof copyUpdateCheck }} o
 * @returns {{ copyUpdate: CopyUpdate | null, carVersion: string | null }}
 */
export function mainStart({ sh, target, head, release, readFile, log, check = copyUpdateCheck }) {
  const copyUpdate = check({ sh, target, head, release });
  if (copyUpdate?.allowOut) log(`== the factory's allow rules out ahead of a rollback (RT_COPY_UPDATE_RELEASE=none): ${CLAUDE_SETTINGS} alone, exactly the rules its last update added: no version, no notes, no tag (#2156)`);
  else if (copyUpdate) log(`== a copy update (RT_COPY_UPDATE_RELEASE=none): ${COPY_VERSION} ${copyUpdate.version}, ${copyUpdate.files.length} file(s), all the copy's: no version, no notes, no tag (#599)`);
  if (copyUpdate) return { copyUpdate, carVersion: null };
  if (!release.version) throw Object.assign(new Error(noVersionFile('a release into main')), { step: 'start' });
  const carVersion = readFile(release.version).trim();
  if (!parse(carVersion)) throw Object.assign(new Error(`the car's ${shortName(release.version)} is not a release version: "${carVersion}"`), { step: 'start' });
  return { copyUpdate: null, carVersion };
}

/** Throws as a merged step: the PR is in, and the hand-finish is the copy's own verification. @param {{ sh: Sh, version: string, sha: string, pr: number }} o */
export function verifyCopyMerge({ sh, version, sha, pr }) {
  try {
    sh('node', [`${systemPrefix()}quality/prod-verify.mjs`, '--copy-update', version, '--sha', sha, '--pr', String(pr)], { inherit: true });
  } catch (error) {
    throw Object.assign(/** @type {Error} */ (error), { merged: true, version: null, copy: { version, sha } });
  }
}
