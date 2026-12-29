// @ts-check
// A move's words (#2828), apart from update-move.mjs: the release step runs from the release being laid and loads no updater.
import { PIN_FILE } from '../lib/pin.mjs';
import { COPY_FILE, SYSTEM_FOLDER } from '../lib/system-root.mjs';

/** @typedef {import('./upgrade-record.mjs').Move} Move */

/** By the kind a move ends at, as installationOf names it; way: where it goes, after `its move`. @type {Readonly<Record<Move, { flag: string, title: string, way: string, holds: string, note: string, after: string[] }>>} */
export const MOVES = Object.freeze({
  copy: {
    flag: '--unpin', title: 'back to a committed copy', way: 'back to a committed copy', holds: 'a committed copy',
    note: `the system's files are in \`${SYSTEM_FOLDER}/\` again, with their record \`${COPY_FILE}\`, and \`${PIN_FILE}\` is gone; the release stays the same`,
    after: [`A session's start takes this commit by itself. After a pull by hand, delete \`${SYSTEM_FOLDER}/manifest.json\` where git shows it: it is what is left of the laid release.`],
  },
  pin: {
    flag: '--pin', title: "the system's files leave the repository", way: 'to a pin', holds: 'a pin',
    note: `\`${PIN_FILE}\` names the release, which each machine lays for itself; the release stays the same`, after: [],
  },
});

/** @param {unknown} word @returns {word is Move} */
export const isMove = (word) => typeof word === 'string' && Object.hasOwn(MOVES, word);

/** @param {Move} move @param {string} release */
export const movedTitle = (move, release) => `Rational Trains ${release}: ${MOVES[move].title}`;

/** What a move is, in the product's own notes and at the start of its pull request. @param {Move} move @param {string} release @param {string} source */
export const movedNote = (move, release, source) => `**${movedTitle(move, release)}** (\`${source}\`): ${MOVES[move].note}.`;
