#!/usr/bin/env node
// @ts-check
// rt skill [<name>]
// A skill's text from the release its checkout runs, under one line that names the skill, the release and the text's folder; with no
// name, that release's skills. The newest installed release runs this, whatever the checkout holds; RT_VERSION names the release
// whose text is read (docs/designs/binary-install.md). A repository without the system answers with its own skill of the name. 0 printed; 1 refused, in one line and with an empty output; 2 usage.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { frontMatter, textUnder } from '../lib/front-matter.mjs';
import { installed, lay } from '../lib/lay.mjs';
import { isMain } from '../lib/main.mjs';
import { PIN_FILE } from '../lib/pin.mjs';
import { isRelease } from '../lib/release.mjs';
import { readIfThere } from '../lib/settings.mjs';
import { isPointer } from '../lib/skill-pointers.mjs';
import { PUBLIC_SOURCE, SYSTEM_FOLDER, systemRoot } from '../lib/system-root.mjs';
import { rtVersion } from '../lib/version.mjs';

/** @typedef {{ home: string, env: NodeJS.ProcessEnv, log: (line: string) => void }} Where */

const USAGE = 'usage: rt skill [<name>]';
const NAME = /^[a-z0-9-]+$/;

/** As bin/rt tells one. @param {string} dir */
const isSystem = (dir) => fs.existsSync(path.join(dir, 'lib', 'system-root.mjs'));

/** @param {string} named RT_VERSION's value @param {Where} o */
function treeNamed(named, o) {
  const release = named.replace(/^v/, '');
  if (!isRelease(release)) throw new Error(`RT_VERSION takes a release, as 0.8.9: '${named}' is none`);
  return path.join(installed({ release, source: PUBLIC_SOURCE }, { ...o, fetch: true }), SYSTEM_FOLDER);
}

/** The tree `checkout` runs, by bin/rt's own rules and in their order, a pinned release laid first. @param {string | undefined} checkout @param {Where} o */
function treeOf(checkout, o) {
  if (o.env.RT_VERSION) return treeNamed(o.env.RT_VERSION, o);
  if (!checkout) return systemRoot();
  if (isSystem(checkout)) return checkout;
  const folder = path.join(checkout, SYSTEM_FOLDER);
  if (fs.existsSync(path.join(checkout, PIN_FILE))) return (lay(checkout, undefined, o), folder);
  return isSystem(folder) ? folder : systemRoot();
}

/**
 * The skill of that name of a repository the system is not in: an agent lists the machine's pointer over it (#2865), so its text is
 * found here. Null in any other, and for a pointer, which would name this command again. @param {string} name @param {string | undefined} checkout @param {Where} o
 */
function ownSkill(name, checkout, o) {
  if (o.env.RT_VERSION || !checkout || isSystem(checkout) || isSystem(path.join(checkout, SYSTEM_FOLDER)) || fs.existsSync(path.join(checkout, PIN_FILE))) return null;
  const dir = path.join(checkout, '.claude', 'skills', name);
  const text = readIfThere(path.join(dir, 'SKILL.md'));
  return text === null || isPointer(text) ? null : `skill ${name}, this repository's own, in ${dir}\n${textUnder(text)}`;
}

/** The skills a tree ships, each with its SKILL.md. @param {string} tree @returns {Map<string, string>} */
function skillsIn(tree) {
  const dir = path.join(tree, 'skills');
  const names = fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
  return new Map(names.map((name) => /** @type {const} */ ([name, path.join(dir, name, 'SKILL.md')])).filter(([name, file]) => NAME.test(name) && fs.existsSync(file)));
}

/** What the command prints; a refusal throws. @param {string | undefined} name @param {string | undefined} checkout @param {Where} o */
export function skillText(name, checkout, o) {
  if (name !== undefined && !NAME.test(name)) throw new Error(`${JSON.stringify(name)} is no skill's name: one is of a-z, 0-9 and - alone`);
  const own = name === undefined ? null : ownSkill(name, checkout, o);
  if (own !== null) return own;
  const tree = treeOf(checkout, o);
  const release = `release ${rtVersion(path.join(tree, 'VERSION')) ?? 'of no version'}`;
  const skills = skillsIn(tree);
  if (name === undefined) {
    const lines = [...skills].map(([each, file]) => `  ${each}: ${frontMatter(fs.readFileSync(file, 'utf8'))?.description ?? ''}\n`);
    return `the skills of ${release}, in ${path.join(tree, 'skills')}\n${lines.join('')}`;
  }
  const file = skills.get(name);
  if (!file) throw new Error(`${release} ships no skill '${name}'; it ships ${[...skills.keys()].join(', ') || 'none'}`);
  return `skill ${name}, ${release}, in ${path.dirname(file)}\n${textUnder(fs.readFileSync(file, 'utf8'))}`;
}

/** @param {string[]} argv */
function main(argv) {
  const { values, positionals } = parseArgs({ args: argv, options: { checkout: { type: 'string' } }, allowPositionals: true });
  if (positionals.length > 1) return (console.error(USAGE), 2);
  try {
    // Never process.exit after it: on a Mac a pipe is written later than the call returns.
    process.stdout.write(skillText(positionals[0], values.checkout, { home: os.homedir(), env: process.env, log: console.error }));
    return 0;
  } catch (error) {
    console.error(`rt skill: ${/** @type {Error} */ (error).message.trim().replace(/\s*\n\s*/g, ' ')}`);
    return 1;
  }
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
