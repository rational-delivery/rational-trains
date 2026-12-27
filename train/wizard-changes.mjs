// @ts-check
import path from 'node:path';

import { directionFiles, placesAt } from '../lib/instructions.mjs';
import { ConfigError, parseEnvFile, PRODUCT_FILE, readIfThere } from '../lib/settings.mjs';
import { SYSTEM_FOLDER } from '../lib/system-root.mjs';
import { CHANGELOG_ANCHOR, OLD_RELEASE_FILES } from './release-files.mjs';
import { CLAUDE_SETTINGS, pluginChangeAlone, pluginUnshared } from '../lib/plugin-settings.mjs';

/** @typedef {{ file: string, state: 'uncommitted' | 'unpushed' | 'ignored' | 'yours', main: string | null, rule?: string }} WizardChange */

/** The branches the wizard's files ride while the push guard keeps main: #1870 */
export const FACTS_BRANCH = `${SYSTEM_FOLDER}/facts-`;

/** @param {WizardChange} o */
export const changeWords = (o) => (o.state === 'ignored' ? `ignored by git (${o.rule})` : o.state === 'yours' ? `holds changes of yours beside the ${o.file === CLAUDE_SETTINGS ? 'plugin' : 'wizard'}'s` : o.state);

/** The rule `check-ignore -v` names when it ignores the file: -v names a `!` rule that un-ignores it too. @param {string | null | undefined} out */
export const ignoringRule = (out) => {
  const rule = out?.split('\t')[0].trim();
  return rule && !/^.*?:\d+:!/.test(rule) ? rule : null;
};

/** @param {string} root */
export const notesFileOf = (root) => {
  try {
    return parseEnvFile(readIfThere(path.join(root, PRODUCT_FILE)) ?? '', PRODUCT_FILE).RT_NOTES_CHANGELOG || OLD_RELEASE_FILES.notesChangelog;
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return OLD_RELEASE_FILES.notesChangelog;
  }
};

/** @param {{ status: number | null, stdout: string }} r @returns {string | null} null where git failed */
export const outOf = (r) => (r.status === 0 ? r.stdout : null);

/** null: origin/main holds the file's last commit. @param {(args: string[]) => string | null} git @param {string} file @param {boolean} yours @returns {'uncommitted' | 'unpushed' | 'yours' | null} */
function offMain(git, file, yours) {
  if (yours) return 'yours';
  if (git(['status', '--porcelain', '--', file])) return 'uncommitted';
  const last = git(['log', '-1', '--format=%H', '--', file])?.trim();
  return !last || git(['merge-base', '--is-ancestor', last, 'origin/main']) == null ? 'unpushed' : null;
}

/** What the wizard lays over the files `read` gives, at the checkout's places; none where its product file is refused. @param {string} root @param {(rel: string) => string | null} read @returns {Record<string, string>} */
export function directionLaid(root, read) {
  try {
    return directionFiles(read, placesAt(root));
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return {};
  }
}

/**
 * #1702: the direction's drafts and AGENTS.md's pointer that the checkout holds and origin/main lacks, less the ones git ignores.
 * One whose text is not what the wizard lays on origin/main's is `yours`.
 * @param {(args: string[]) => string | null} git @param {string} root @returns {WizardChange[]}
 */
export function directionOff(git, root) {
  /** @type {WizardChange[]} */
  const off = [];
  const here = (/** @type {string} */ rel) => readIfThere(path.join(root, rel));
  const unlaid = directionLaid(root, here);
  // Only a file the checkout holds can be off origin/main, so only its text there is read.
  for (const [file, wanted] of Object.entries(directionLaid(root, (rel) => (here(rel) == null ? null : git(['show', `origin/main:${rel}`]))))) {
    const text = here(file);
    if (text == null || file in unlaid || ignoringRule(git(['check-ignore', '-v', '--', file]))) continue;
    const state = offMain(git, file, text !== wanted);
    if (state) off.push({ file, state, main: git(['show', `origin/main:${file}`]) });
  }
  return off;
}

/**
 * The wizard's files that origin/main, the dispatcher's worktree, does not hold yet: the product file, the notes file's anchor (#592), the direction's documents (#1702).
 * A file behind origin/main is on it. Null: no origin/main to compare with. `ignored` and `yours` (#827) take no commit of the wizard's.
 * @param {(args: string[]) => string | null} git  null when git fails @param {string} root
 * @returns {WizardChange[] | null}
 */
export function wizardChangesOff(git, root) {
  if (git(['rev-parse', '--verify', '-q', 'origin/main']) == null) return null;
  const notes = notesFileOf(root);
  /** @type {WizardChange[]} */
  const off = [];
  for (const file of new Set([PRODUCT_FILE, notes, CLAUDE_SETTINGS])) {
    const text = readIfThere(path.join(root, file));
    if (text == null) continue;
    const main = git(['show', `origin/main:${file}`]);
    const plugin = file === CLAUDE_SETTINGS && (pluginChangeAlone(text, main) ? 'alone' : pluginUnshared(text, main) ? 'yours' : null);
    if (file === notes ? !text.includes(CHANGELOG_ANCHOR) || Boolean(main?.includes(CHANGELOG_ANCHOR)) : main === text || plugin === null) continue;
    const rule = ignoringRule(git(['check-ignore', '-v', '--', file]));
    const state = rule ? 'ignored' : offMain(git, file, plugin === 'yours');
    if (state) off.push({ file, state, main, ...(rule && { rule }) });
  }
  return [...off, ...directionOff(git, root)];
}
