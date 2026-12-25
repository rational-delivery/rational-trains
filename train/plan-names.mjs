// @ts-check
// What a car's touches say by their names (#2338): whether a bare `node --test` collects a path, and which files the
// repository's checks change with a touch. docs/designs/train-dispatcher.md, "Accepting a train's make-up".
import path from 'node:path';

import { hostPathOf } from '../lib/skills.mjs';
import { systemPrefix } from '../lib/system-root.mjs';

const RT = systemPrefix();

/** Node 24's default patterns, TypeScript's among them: nodejs.org/docs/latest-v24.x/api/test.html, "Running tests from the command line". */
const NODE_TEST_PATTERNS = /(?:^|\/)(?:[^/]*[.\-_]test|test-[^/]*|test|test\/.*)\.[cm]?[jt]s$/;
const NOT_WALKED = /(?:^|\/)(?:\.|node_modules\/)/;

/** A touch as a path from the root, its `./` or `/` cut. @param {string} touch */
export const rooted = (touch) => path.posix.join('/', touch).slice(1);

/** Whether a bare `node --test` at the root would run this path as a test file. @param {string} file */
export const nodeTestCollects = (file) => NODE_TEST_PATTERNS.test(rooted(file)) && !NOT_WALKED.test(rooted(file));

/**
 * The files the repository's checks change with a touch; `why`: the tool that writes the one from the other.
 * @type {readonly Readonly<{ when: RegExp, also: (file: string) => string, why: string }>[]}
 */
export const COMPANIONS = Object.freeze([
  { when: new RegExp(`^${RT}quality/schema/[^/]+\\.json$`), also: () => `${RT}types/journal.generated.d.ts`, why: `${RT}quality/schema-types.mjs` },
  { when: new RegExp(`^${RT}lib/settings\\.mjs$`), also: () => 'docs/designs/rational-trains-settings.md', why: `${RT}lib/settings-page.mjs` },
  { when: new RegExp(`^${RT}skills/[^/]+/SKILL\\.md$`), also: (file) => String(hostPathOf(file)), why: `${RT}lib/skills.mjs` },
]);

/**
 * Per companion, the touches that are its `when` and the files they leave out. A folder or a glob is a `when` only where
 * every file it names is one: a wide touch does not say which file changes.
 * @param {string[]} touches @param {string[]} files main's @param {(touch: string, file: string) => boolean} covers
 */
export function companionsMissed(touches, files, covers) {
  const paths = touches.map(rooted);
  return COMPANIONS.flatMap(({ when, also, why }) => {
    const hits = paths.flatMap((touch) => {
      const onMain = files.filter((file) => covers(touch, file));
      const named = onMain.length ? onMain : [touch];
      const missed = named.every((file) => when.test(file)) ? named.map(also).filter((file) => !paths.some((p) => covers(p, file))) : [];
      return missed.length ? [{ touch, missed }] : [];
    });
    return hits.length ? [{ touches: hits.map((h) => h.touch), missed: [...new Set(hits.flatMap((h) => h.missed))], why }] : [];
  });
}
