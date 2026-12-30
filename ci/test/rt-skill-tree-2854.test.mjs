// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { MARKER } from '../../lib/skill-pointers.mjs';
import { releasesDir, SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { skillText } from '../../train/rt-skill.mjs';
import { installRelease, pinned, putAll } from './fixtures/laid-release.mjs';
import { scratch } from './fixtures/pinned-product.mjs';

const SKILL = path.join(systemRoot(), 'train/rt-skill.mjs');
const home = scratch('home');
/** @param {string} version */
const small = (version) => ({
  VERSION: `${version}\n`,
  'lib/system-root.mjs': '',
  'skills/groom/SKILL.md': `---\nname: groom\ndescription: Forms a train in ${version}.\n---\n# Groom ${version}\n`,
  'skills/plain/SKILL.md': '# No front matter\n',
  'skills/empty/notes.md': 'no skill\n',
});
const pin = installRelease(home, '0.9.0', small('0.9.0'));

/** A folder with `files`, each under `below`. @param {Record<string, string>} files @param {string} [below] */
function folder(files, below = '') {
  const root = scratch('a checkout');
  putAll(path.join(root, below), files);
  return root;
}
/** @param {string | undefined} name @param {string | undefined} checkout @param {NodeJS.ProcessEnv} [env] */
const said = (name, checkout, env = {}) => skillText(name, checkout, { home, env, log: assert.fail });
/** @param {string} version @param {string} tree */
const groom = (version, tree) => `skill groom, release ${version}, in ${tree}/skills/groom\n# Groom ${version}\n`;

// protects: a skill's text read from another release than the one the checkout runs (process)
test('each kind of checkout is answered from the tree it runs, and RT_VERSION from the release it names', () => {
  const own = folder(small('0.8.7'));
  assert.equal(said('groom', own), groom('0.8.7', own));
  const copied = folder(small('0.8.8'), SYSTEM_FOLDER);
  assert.equal(said('groom', copied), groom('0.8.8', path.join(copied, SYSTEM_FOLDER)));

  const pins = folder(pinned(pin));
  execFileSync('git', ['init', '-q', '-b', 'main', pins]);
  assert.equal(skillText('groom', pins, { home, env: { PATH: process.env.PATH }, log: () => {} }), groom('0.9.0', path.join(pins, SYSTEM_FOLDER)));

  for (const named of ['0.9.0', 'v0.9.0']) assert.equal(said('groom', own, { RT_VERSION: named }), groom('0.9.0', path.join(releasesDir(home), '0.9.0', SYSTEM_FOLDER)));
  assert.throws(() => said('groom', own, { RT_VERSION: '../0.9.0' }), /^Error: RT_VERSION takes a release, as 0\.8\.9: '\.\.\/0\.9\.0' is none$/);

  const here = `, in ${systemRoot()}/skills/writing-tests\n`;
  for (const none of [undefined, folder({ 'README.md': 'a product\n' })]) assert.ok(said('writing-tests', none).split('\n', 1)[0].endsWith(here.trimEnd()), String(none));
});

// protects: a repository's own skill hidden by the system's of the same name, or a pointer printed as a text (unit)
test('a repository without the system answers with its own skill, and never with a pointer', () => {
  const own = folder({ '.claude/skills/writing-tests/SKILL.md': '---\nname: writing-tests\n---\n# Dogs\n' });
  assert.equal(said('writing-tests', own), `skill writing-tests, this repository's own, in ${own}/.claude/skills/writing-tests\n# Dogs\n`);
  const pointer = folder({ '.claude/skills/writing-tests/SKILL.md': `---\nname: writing-tests\n---\n${MARKER}\n` });
  assert.match(said('writing-tests', pointer), /^skill writing-tests, release /);
});

// protects: a missing skill answered with an empty text, or a list that hides one (unit)
test('the list names every skill, and a name that is none is refused with the names there are', () => {
  const own = folder(small('0.8.7'));
  assert.equal(said(undefined, own), `the skills of release 0.8.7, in ${own}/skills\n  groom: Forms a train in 0.8.7.\n  plain: \n`);
  assert.throws(() => said('empty', own), /^Error: release 0\.8\.7 ships no skill 'empty'; it ships groom, plain$/);
  assert.throws(() => said('../lib', own), /^Error: "\.\.\/lib" is no skill's name/);
  const bare = folder({ 'lib/system-root.mjs': '' });
  assert.throws(() => said('groom', bare), /^Error: release of no version ships no skill 'groom'; it ships none$/);
});

// protects: an agent reading a refusal as a skill's text (process)
test('the command prints a text with exit 0, a refusal in one line with 1, and its usage with 2', () => {
  const own = folder(small('0.8.7'));
  const run = (/** @type {string[]} */ ...args) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [SKILL, '--checkout', own, ...args], { env: { ...process.env, HOME: home, RT_VERSION: '' }, encoding: 'utf8', timeout: 60_000 });
    return { status, stdout, stderr };
  };
  assert.deepEqual(run('groom'), { status: 0, stdout: groom('0.8.7', own), stderr: '' });
  assert.deepEqual(run('none'), { status: 1, stdout: '', stderr: "rt skill: release 0.8.7 ships no skill 'none'; it ships groom, plain\n" });
  assert.deepEqual(run('groom', 'plain'), { status: 2, stdout: '', stderr: 'usage: rt skill [<name>]\n' });
});
