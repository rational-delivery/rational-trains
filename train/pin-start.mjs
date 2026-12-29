// @ts-check
// What a move to a pin asks of the commit it starts from, and what it leaves the product's other machines to see to: pin-ready.mjs asks
// it of origin/main before a move, and the move's trial asks it again of its own worktree, before the copy there is touched.
import fs from 'node:fs';
import path from 'node:path';

import { check, parseRecord } from '../ci/copy-integrity.mjs';
import { callersOf } from '../ci/pin-callers.mjs';
import { quote } from '../lib/command-result.mjs';
import { difference, fileAt, manifestOf } from '../lib/laid.mjs';
import { PIN_SINCE } from '../lib/pin.mjs';
import { laySnippet } from '../lib/pin-line.mjs';
import { COPY_FILE, PUBLIC_SOURCE, releasesDir, sourceOf, SYSTEM_FOLDER, systemRoot } from '../lib/system-root.mjs';
import { isLaid } from './fetched-release.mjs';
import { INSTALL_LAUNCHER } from './watch/schedule-line.mjs';

/** @typedef {{ why: string, cure: string | null }} Refusal  cure: the command that clears it; null where `why` ends with it */
/** @typedef {{ main: string, primary: string, home: string, release: string }} Start  main: a checkout of the commit; primary: the product's primary checkout; release: the one it moves at */

/** What no command can check from here; the move's pull request repeats it. */
export const OTHERS = Object.freeze([
  `another machine whose dispatcher runs this product: rt upgrade there before the merge. A dispatcher from before ${PIN_SINCE} fails its activation at each tick and stays on its old release; rt upgrade there puts it right later too`,
  `a teammate's clone, once it takes the commit: git deletes ${SYSTEM_FOLDER}/ there. A session hook from ${PIN_SINCE} on lays the release itself; an older hook, or a plain git pull, leaves the folder missing until rt lay is run there. With no rt there, first: ${INSTALL_LAUNCHER}`,
  'an open branch or worktree made before the move: it works as it is, and needs rt lay once it merges main',
  "any other CI, one that this repository's files do not show: it needs the lay step before it calls the system",
]);

const MAX_NAMED = 5;

/** @param {string} rel @param {string} [system] */
export const tool = (rel, system = systemRoot()) => `node ${quote(path.join(system, rel))}`;
/** @param {string} release */
export const installer = (release) => `RT_VERSION=${release} sh ${quote(path.join(systemRoot(), 'bin', 'install.sh'))}`;

/** Where the release installed here is not the one the copy records, whose place its files would take: a fork's of one number, or a record written over an edit. None with nothing installed. @param {Pick<Start, 'main' | 'home' | 'release'>} o @returns {Refusal[]} */
export function otherRelease({ main, home, release }) {
  const dir = path.join(releasesDir(home), release);
  const manifest = manifestOf(fileAt(path.join(dir, 'manifest.json')));
  if (!manifest) return [];
  const { files } = parseRecord(fs.readFileSync(path.join(main, COPY_FILE), 'utf8'));
  // The record's LICENSE is laid by its own --write (ci/copy-integrity.mjs), and a manifest does not name it.
  const differs = Object.entries(difference(manifest.files, files)).flatMap(([how, rels]) => rels.map((rel) => `${how} ${rel}`)).filter((line) => line !== `added ${SYSTEM_FOLDER}/LICENSE`);
  if (!differs.length) return [];
  const more = differs.length > MAX_NAMED ? `, and ${differs.length - MAX_NAMED} more` : '';
  return [{ why: `the release ${release} installed here is not the one the copy on origin/main records, and its files would take the copy's place: ${differs.slice(0, MAX_NAMED).join(', ')}${more}. Where the copy is right, put its own release in ${dir}; where the installed one is, take the difference out of main by a pull request`, cure: null }];
}

/** What the move would lose of the copy on origin/main, or could not give another machine. @param {Start} o @returns {Refusal[]} */
function copyLost({ main, primary, home, release }) {
  const { state, reason, changed = [], added = [], missing = [] } = check(main);
  const differs = Object.entries({ changed, added, missing }).flatMap(([how, files]) => files.map((f) => `${how} ${f}`));
  const source = sourceOf(main);
  return [
    ...(state === 'ok' ? otherRelease({ main, home, release }) : [{ why: `the copy on origin/main is not proven to be its release, and the move would lose what differs: ${reason ?? (differs.join(', ') || 'it has no record, rational-trains.copy')}`, cure: `git -C ${quote(primary)} log --oneline origin/main -- ${SYSTEM_FOLDER} names the commits: take each edit out of main, or into the system, by a pull request` }]),
    ...(source === PUBLIC_SOURCE || isLaid(home, release) ? [] : [{ why: `no other machine could fetch ${release}: the copy is from ${source ?? 'a source its record does not name'}, not ${PUBLIC_SOURCE}, and ${release} is not in ${releasesDir(home)}`, cure: `${installer(release)} --release-only` }]),
  ];
}

/** The step is printed here: ci/pin-callers.mjs prints it for the checkout it reads, which may hold it already. @param {ReturnType<typeof callersOf>['blockers']} blockers @returns {Refusal[]} */
function notLaid(blockers) {
  if (!blockers.length) return [];
  const calls = blockers.map(({ file, line, why }) => `${file}:${line} (${why})`).join('; ');
  return [{ why: `the CI on origin/main calls the system where no lay step is proven to run first: ${calls}`, cure: `merge this step, for the checkout's root, before the first call of each job, which ${tool('ci/pin-callers.mjs')} --root <the branch's checkout> then proves. In a Cloud Build step's args each $ is written $$.\n\n${laySnippet()}\n` }];
}

/** Why no move may start from that commit, its copy and its CI read, and the CI's notices. @param {Start} o */
export function startRefusals(o) {
  const { blockers, notices } = callersOf(o.main);
  return { refusals: [...copyLost(o), ...notLaid(blockers)], notices };
}
