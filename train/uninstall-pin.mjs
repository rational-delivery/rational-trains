// @ts-check
// What only a pinned product has for the uninstall to take out: the pin, the laid rational-trains/ git ignores, the ignore line and the
// lay's lock (docs/designs/removing.md). The installed releases stay: `rt prune` owns them.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { refuseRealHome } from '../lib/files.mjs';
import { fileAt, LAID_MANIFEST, laidCheck, manifestOf, sha256 } from '../lib/laid.mjs';
import { lay } from '../lib/lay.mjs';
import { tryHold } from '../lib/lock.mjs';
import { IGNORE_LINE, PIN_FILE, readPin } from '../lib/pin.mjs';
import { SKILLS_HOST } from '../lib/skills.mjs';
import { installedManifest } from '../lib/system-at.mjs';
import { SYSTEM_FOLDER } from '../lib/system-root.mjs';
import { quote } from '../lib/command-result.mjs';
import { HUB_UNIT } from './machine.mjs';

/** @typedef {import('../lib/pin.mjs').Pin} Pin */
/** @typedef {{ pin: Pin | null, tracked: boolean, folder: boolean, ignored: boolean }} Pinned  pin: null for a malformed one; tracked: git tracks rational-trains/, a committed copy beside the pin; folder: a laid one is there; ignored: IGNORE_LINE is in .gitignore */

const IGNORE_FILE = '.gitignore';
/** The person's yes to losing what a laid folder holds beside its release. */
export const DROP_EDITS = 'drop-edits';
const NAMED = 10;

/** @param {string} root @param {string[]} args */
function git(root, args) {
  const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', env: { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined } });
  if (r.status !== 0) throw new Error(`git ${args[0]} in ${root}: ${String(r.error?.message ?? r.stderr).trim().split('\n')[0]}`);
  return r.stdout.trim();
}

/** Every byte but the line's own kept, so latin1; git reads a line that ends in CR as the same pattern. @param {string} root */
function ignoreFile(root) {
  const file = path.join(root, IGNORE_FILE);
  const lines = fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() ? fs.readFileSync(file, 'latin1').split('\n') : [];
  const kept = lines.filter((l) => l.replace(/\r$/, '') !== IGNORE_LINE);
  return { file, has: kept.length < lines.length, text: kept.join('\n') };
}

/** @param {string} root */
const isThere = (root) => Boolean(fs.lstatSync(path.join(root, SYSTEM_FOLDER), { throwIfNoEntry: false }));

/** @param {string} root @returns {Pin | null} */
function pinOrNull(root) {
  try {
    return readPin(root);
  } catch {
    return null;
  }
}

/** Read before anything is written, since the commit takes the pin; null with no pin. @param {string} root @returns {Pinned | null} */
export function pinnedAt(root) {
  if (!fs.existsSync(path.join(root, PIN_FILE))) return null;
  const tracked = git(root, ['ls-files', '--', SYSTEM_FOLDER]) !== '';
  return { pin: pinOrNull(root), tracked, folder: !tracked && isThere(root), ignored: ignoreFile(root).has };
}

/** What a laid folder holds that its release does not, in words; null where it is the pin's release. @param {string} root @param {Pin | null} pin @returns {string | null} */
function editsIn(root, pin) {
  if (!pin) return `cannot be compared, since ${PIN_FILE} names no release`;
  const { state, manifest, changed, added, missing } = laidCheck(root, pin);
  if (state !== 'differs') return null;
  if (!manifest) return `is not release ${pin.release}, which ${PIN_FILE} names: \`rt lay\` puts that one there`;
  const all = Object.entries({ changed, added, missing }).flatMap(([how, list]) => list.map((rel) => `${how} ${rel}`));
  return `differs from release ${pin.release}: ${all.slice(0, NAMED).join(', ')}${all.length > NAMED ? ` and ${all.length - NAMED} more` : ''}`;
}

/** Why the uninstall cannot delete the laid folder yet; null where it may. @param {string} root @param {boolean} dropEdits @returns {string | null} */
export function laidRefusal(root, dropEdits) {
  const at = dropEdits ? null : pinnedAt(root);
  const edits = at?.folder ? editsIn(root, at.pin) : null;
  return edits && `${path.join(root, SYSTEM_FOLDER)} ${edits}. Git keeps no copy of that folder: copy out what you want to keep, then add --${DROP_EDITS}, which deletes it as it is`;
}

/**
 * The names of the skills the system ships here, for its copies in .claude/skills/: the folder's, and, under a pin, those of its
 * release's manifest, the laid one or else the installed one. Throws where neither is there. @param {string} root @param {string} home @returns {string[]}
 */
export function shippedSkills(root, home) {
  const source = `${SYSTEM_FOLDER}/skills/`;
  const dir = path.join(root, source);
  const here = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  const at = pinnedAt(root);
  if (!at || at.tracked || (at.folder && !at.pin)) return here;
  const pin = at.pin ?? /** @type {Pin} */ (readPin(root));
  const laid = fileAt(path.join(root, LAID_MANIFEST));
  const { files } = (laid && sha256(laid) === pin.manifest ? manifestOf(laid) : null) ?? installedManifest(pin, home);
  return [...new Set([...here, ...Object.keys(files).filter((f) => f.startsWith(source)).map((f) => f.split('/')[2])])];
}

/** Why the system's skills cannot be told from the product's; null where they can. @param {string} root @param {string} home @returns {string | null} */
export function skillsRefusal(root, home) {
  try {
    shippedSkills(root, home);
    return null;
  } catch (error) {
    return `the system's skills in ${SKILLS_HOST} cannot be told from yours, since no release is laid in ${root} (${/** @type {Error} */ (error).message}): run \`rt lay\` there, then this command again`;
  }
}

/** @param {Pinned | null} at @returns {string[]} */
export const pinnedLines = (at) => [
  ...(at?.folder ? [`    - ${SYSTEM_FOLDER} (the laid release, which git ignores), deleted from this checkout after the commit, with the lay's lock`] : []),
  ...(at?.ignored ? [`    ${IGNORE_FILE}: the line ${IGNORE_LINE} out, every other line kept`] : []),
];

/** Takes the ignore line out of the working tree, for the commit; the git steps that stage it. @param {string} root @param {Pinned | null} at @returns {string[][]} */
export function unignored(root, at) {
  if (!at?.ignored) return [];
  const { file, text } = ignoreFile(root);
  fs.writeFileSync(refuseRealHome(file), text, 'latin1');
  return [['add', '--', IGNORE_FILE]];
}

/**
 * The laid folder and the lay's lock deleted, under that lock, the folder looked for and compared anew: the machine's side may have taken minutes.
 * @param {string} root @param {Pinned | null} at @param {{ dropEdits: boolean, say: (line: string) => void }} o @returns {boolean} whether nothing is left
 */
export function dropLaid(root, at, { dropEdits, say }) {
  if (!at) return true;
  const folder = path.join(root, SYSTEM_FOLDER);
  const lock = path.join(git(root, ['rev-parse', '--absolute-git-dir']), 'rt-lay.lock');
  const kept = (/** @type {string} */ why) => (say(`  FAILED: ${folder} is kept, ${why}; once that is settled: rm -rf ${quote(folder)} ${quote(lock)}`), false);
  try {
    const fd = tryHold(lock);
    if (fd === null) return kept(`something lays it (its lock is ${lock})`);
    try {
      const there = isThere(root);
      const edits = there && !dropEdits ? editsIn(root, at.pin) : null;
      if (edits) return kept(`it ${edits}`);
      if (there) fs.rmSync(refuseRealHome(folder), { recursive: true, force: true });
      fs.rmSync(refuseRealHome(lock), { force: true });
      if (there) say(`  deleted ${folder}, the laid release`);
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    return kept(`not deleted (${/** @type {Error} */ (error).message})`);
  }
  return true;
}

/** @param {string} system */
const shipsHub = (system) => fs.existsSync(path.join(system, 'train', 'systemd', HUB_UNIT));
/** Whether its next tick lays a release there. @param {string} system */
const laysLater = (system) => path.basename(system) === SYSTEM_FOLDER && fs.existsSync(path.join(path.dirname(system), PIN_FILE));

/** The deployment that takes the hub over: one whose folder ships it, else one laidForHub() can lay. @template {{ system?: string }} D @param {D[]} others @returns {(D & { system: string }) | undefined} */
export function nextSupplier(others) {
  const named = /** @type {(D & { system: string })[]} */ (others.filter((d) => d.system));
  return named.find((d) => shipsHub(d.system)) ?? named.find((d) => laysLater(d.system));
}

/** Lays the hub's next supplier now where its folder ships no hub yet; the lines of it. @param {string} system @param {string} home @returns {string[]} */
export function laidForHub(system, home) {
  if (shipsHub(system)) return [];
  /** @type {string[]} */
  const lines = [];
  try {
    lay(path.dirname(system), undefined, { home, log: (line) => lines.push(line) });
  } catch (error) {
    lines.push(`${system} is not laid: ${/** @type {Error} */ (error).message}`);
  }
  return lines;
}
