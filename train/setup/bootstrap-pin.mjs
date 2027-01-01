// @ts-check
// How a new product starts (#2830): on a pin, whose release each machine lays for itself, or on a committed copy, as --copy asks and
// where no pin can be. bootstrap.mjs asks here which of the two it is, what stops a pin, its lay, and whether its commit holds it.
import fs from 'node:fs';
import path from 'node:path';

import { check, integrityLines } from '../../ci/copy-integrity.mjs';
import { callersOf } from '../../ci/pin-callers.mjs';
import { valueOf } from '../../lib/code-host/hosts.mjs';
import { sourceCode } from '../../lib/code-host/source.mjs';
import { fileAt } from '../../lib/laid.mjs';
import { installed, lay } from '../../lib/lay.mjs';
import { IGNORE_LINE, PIN_FILE, PINNED_START_SINCE, pinText, readPin } from '../../lib/pin.mjs';
import { laySnippet } from '../../lib/pin-line.mjs';
import { compareReleases } from '../../lib/release.mjs';
import { COPY_FILE, PUBLIC_SOURCE, releasesDir, SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { isLaid } from '../fetched-release.mjs';
import { launcherAt, launcherOf } from '../schedule-command.mjs';
import { pinFor } from '../update-pin.mjs';
import { INSTALL_LAUNCHER } from '../watch/schedule-line.mjs';

export { PINNED_START_SINCE };

/** @typedef {(args: string[]) => { ok: boolean, out: string, err: string }} Git  git in the product's checkout */
/** @typedef {{ root: string, source: string, version: string, home: string, git: Git, gh: (args: string[]) => string, copy?: boolean, from?: string }} Asked  copy: --copy; from: --from */
/** @typedef {{ pinned: boolean, first: string, note: string }} Choice  first: which of the two and how to have the other; note: why no pin, for the pull request */
/**
 * What the two ways to start differ in. files: its own at the product's root; ignore: its lines still to add to .gitignore; others: what
 * the other machines need; broken: how the commit differs from what was written, none where it does not; broke and keep name that.
 * @typedef {{ plan: string, files: string[], ignore: string[], others: string[], commit: string, body: string, lay: (log: (line: string) => void) => void, broken: () => string[], broke: string, keep: string }} Start
 */

const IGNORE_FILE = '.gitignore';
/** The first launcher that hands `rt lay` to an installed release (train/rt.mjs). */
const LAUNCHER_LAYS = 2;
const MAX_NAMED = 5;

const OTHERS = `The repository holds ${PIN_FILE} and the ${IGNORE_FILE} line ${IGNORE_LINE}, never the system's files. So each teammate's machine needs the install line once (${INSTALL_LAUNCHER}), and then, after a clone, rt lay in it, or a Claude Code session's start there.`;

/** An installed release is told by its number alone, so another source's is proven by the commit of that source's tag. @param {Asked} o */
function isOfSource({ source, version, home, gh }) {
  try {
    const { commit } = JSON.parse(String(fileAt(path.join(releasesDir(home), version, 'manifest.json'))));
    return Boolean(commit) && valueOf(sourceCode(source, gh).commit(`refs/tags/v${version}`))?.sha === commit;
  } catch {
    return false;
  }
}

/** @typedef {{ why: string, other: string } | null} NotPinned  why this run cannot start on a pin, and what would; null where it can */

/** For a source that the installer does not read. @param {Asked} o @returns {NotPinned} */
function notOfSource(o) {
  const { source, version, home } = o;
  if (!isLaid(home, version)) return { why: `release ${version} of ${source} is not installed on this machine, and the installer reads ${PUBLIC_SOURCE} alone`, other: 'once it is installed, the same command starts on one' };
  if (!isOfSource(o)) return { why: `the release ${version} installed on this machine is not shown to be ${source}'s, whose tag v${version} names another commit or could not be read`, other: `with ${source}'s own release installed, the same command starts on one` };
  return null;
}

/** @param {Asked} o @returns {NotPinned} */
function notPinned(o) {
  const { source, version, from } = o;
  if (compareReleases(version, PINNED_START_SINCE) < 0) return { why: `release ${version} is older than ${PINNED_START_SINCE}, the first that sets up a product on a pin`, other: `--to v${PINNED_START_SINCE} or later starts on one` };
  if (from) return { why: '--from fetches a release of its own, and a pin is laid from an installed one', other: 'without --from it starts on one' };
  return source === PUBLIC_SOURCE ? null : notOfSource(o);
}

/** @param {Asked} o @returns {Choice} */
export function startOf(o) {
  if (o.copy) return { pinned: false, first: "on a committed copy, as --copy asks: the system's files go into its repository. Without --copy it starts on a pin", note: '' };
  const not = notPinned(o);
  if (not) return { pinned: false, first: `on a committed copy, not on a pin, since ${not.why}: ${not.other}`, note: ` It is a committed copy, not a pin, since ${not.why}.` };
  return { pinned: true, first: `on a pin: its repository names the release, and each machine lays that release for itself. With --copy the system's files go into the repository instead`, note: '' };
}

/** Git reads a line that ends in CR as the same pattern. @param {string} root */
const ignoresLaid = (root) => bytesOf(path.join(root, IGNORE_FILE)).split('\n').some((line) => line.replace(/\r$/, '') === IGNORE_LINE);

/** Its text byte for byte, empty for no file. @param {string} file */
const bytesOf = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'latin1') : '');

/** `line` at the end of the product's `rel`, every other byte kept. @param {string} root @param {string} rel @param {string} line */
export function appendLine(root, rel, line) {
  const file = path.join(root, rel);
  const before = bytesOf(file);
  fs.appendFileSync(file, `${before && !before.endsWith('\n') ? '\n' : ''}${line}\n`);
}

/** @param {string} home @returns {string[]} */
function launcherStops(home) {
  const rt = launcherOf(home);
  if (!rt) return [`this machine has no rt, by which its schedule and each teammate lay the release: install it with ${INSTALL_LAUNCHER}`];
  const number = launcherAt(rt);
  return number !== null && number < LAUNCHER_LAYS ? [`${rt} is a launcher from before the pin: bring it up to date with ${INSTALL_LAUNCHER}`] : [];
}

/** @param {string} root @returns {string[]} */
function callerStops(root) {
  const { blockers } = callersOf(root);
  if (!blockers.length) return [];
  const calls = blockers.map(({ file, line, why }) => `${file}:${line} (${why})`).join('; ');
  return [`its CI calls the system where no lay step is proven to run first, ${calls}: commit this step, for the checkout's root, before the first call of each job. In a Cloud Build step's args each $ is written $$.\n\n${laySnippet()}\n`];
}

/** What a person has to put right before a pin, each with its repair, and the way round them all; null for nothing. @param {Asked} o @param {string} self the command, as a person types it @returns {string | null} */
export function pinRefusal({ root, home }, self) {
  const linked = fs.lstatSync(path.join(root, IGNORE_FILE), { throwIfNoEntry: false })?.isSymbolicLink();
  const stops = [...launcherStops(home), ...(linked ? [`its ${IGNORE_FILE} is a link, which git does not read, so nothing would keep ${SYSTEM_FOLDER}/ out of a commit: make it a file`] : []), ...callerStops(root)];
  if (!stops.length) return null;
  return [`the product cannot start on a pin yet. Put this right, then run ${self} again, or run it with --copy, which commits the system's files instead:`, ...stops.map((stop) => `  - ${stop}`)].join('\n');
}

/** HEAD's pin as its text; null for none, or for one that does not read. @param {string} root */
function headPin(root) {
  try {
    const pin = readPin(root, { ref: 'HEAD' });
    return pin && pinText(pin);
  } catch {
    return null;
  }
}

/** @param {string} what @param {string} out git's lines @returns {string[]} */
function named(what, out) {
  const lines = out.split('\n').filter(Boolean);
  return [...lines.slice(0, MAX_NAMED).map((line) => `   ${what} ${line.trim()}`), ...(lines.length > MAX_NAMED ? [`   … and ${lines.length - MAX_NAMED} more`] : [])];
}

/** @param {Asked} o @param {import('../../lib/pin.mjs').Pin} pin @returns {string[]} */
function brokenPin({ root, git }, pin) {
  const laid = check(root);
  return [
    ...(headPin(root) === pinText(pin) ? [] : [`   ${PIN_FILE} in the commit is not as it was written`]),
    ...named('git tracks', git(['ls-files', '--', SYSTEM_FOLDER, COPY_FILE]).out),
    ...named('git status shows', git(['status', '--porcelain', '--', PIN_FILE, IGNORE_FILE, SYSTEM_FOLDER]).out),
    ...(laid.state === 'ok' ? [] : integrityLines(laid)),
  ];
}

/** @param {Asked} o @returns {Start} */
export function pinnedStart(o) {
  const { root, source, version, home } = o;
  const ignore = ignoresLaid(root) ? [] : [IGNORE_LINE];
  return {
    plan: `${PIN_FILE}: ${source} v${version}, laid into ${SYSTEM_FOLDER}/ on this machine, which git ignores`,
    files: [PIN_FILE, IGNORE_FILE],
    ignore,
    others: [OTHERS],
    commit: 'the pin',
    body: `Rational Trains on a pin. ${OTHERS} Read: ${PIN_FILE}`,
    lay(log) {
      const at = { home, env: process.env, log };
      installed({ release: version, source }, { ...at, fetch: true });
      fs.writeFileSync(path.join(root, PIN_FILE), pinText(pinFor(version, source, home)));
      for (const line of ignore) appendLine(root, IGNORE_FILE, line);
      lay(root, undefined, at);
    },
    broken: () => brokenPin(o, pinFor(version, source, home)),
    broke: 'the commit does not hold the pin as it was laid',
    keep: `${PIN_FILE}, ${IGNORE_FILE} and ${SYSTEM_FOLDER}/`,
  };
}
