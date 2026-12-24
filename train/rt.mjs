#!/usr/bin/env node
// @ts-check
// node train/rt.mjs [--checkout=<dir>] <command> [arguments]: the release's side of the launcher, bin/rt, which picks the
// release and its Node and hands over the checkout it was called in. Exits as the command does; 2 on an unknown one.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { isMain } from '../cloud-reviewer/lib/main.mjs';

/** @typedef {{ about: string, argv: (checkout: string | null, args: string[]) => string[] }} Command  argv: a script, from this folder, and its arguments */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHECKOUT = '--checkout=';

const WIZARD = 'rational-trains/train/setup/wizard.mjs';
/** A checkout with a recorded copy, never a folder that a clone of the system lies in. */
const INSTALLED = ['.git', 'rational-trains.copy', WIZARD];

/** By what the product holds, so it can be run again at any point: its copy's own wizard, else this release's bootstrap, which refuses what is no product (#2672). @type {Command['argv']} */
function setup(checkout, args) {
  const { root } = parseArgs({ args, options: { root: { type: 'string' } }, strict: false }).values;
  const product = path.resolve(typeof root === 'string' ? root : (checkout ?? '.'));
  if (INSTALLED.every((rel) => fs.existsSync(path.join(product, rel)))) return [path.join(product, WIZARD), ...args];
  const version = fs.readFileSync(path.join(HERE, '..', 'VERSION'), 'utf8').trim();
  return ['setup/bootstrap.mjs', '--root', product, '--to', `v${version}`, ...args];
}

/** @type {Readonly<Record<string, Command>>} */
const COMMANDS = Object.freeze({
  setup: { about: 'puts Rational Trains into this product; run again once that is merged, sets it up', argv: setup },
  // The person's own --root comes later, so it wins.
  doctor: { about: 'checks that this machine can run the trains, and says what fixes it', argv: (checkout, args) => ['doctor.mjs', ...(checkout ? ['--root', checkout] : []), ...args] },
  check: { about: 'fetches the next release, checked, beside the installed ones; no deployment changes', argv: (_checkout, args) => ['release-fetch.mjs', ...args] },
  upgrade: { about: 'moves this checkout\'s deployment, or with --all every one on this machine, to the newest release', argv: (checkout, args) => ['upgrade.mjs', ...(checkout ? ['--checkout', checkout] : []), ...args] },
  prune: { about: 'removes the installed releases and Nodes that nothing on this machine uses', argv: (_checkout, args) => ['release-prune.mjs', ...args] },
});

const list = () => ['usage: rt <command> [arguments]', ...Object.entries({ ...COMMANDS, version: { about: 'which release and which Node run here, and why' } }).map(([name, { about }]) => `  ${name.padEnd(9)} ${about}`)].join('\n');

/** @param {string[]} argv */
function main(argv) {
  const checkout = argv[0]?.startsWith(CHECKOUT) ? argv[0].slice(CHECKOUT.length) : null;
  const [name, ...args] = checkout === null ? argv : argv.slice(1);
  if (!name || ['help', '--help', '-h'].includes(name)) return (console.log(list()), 0);
  if (!Object.hasOwn(COMMANDS, name)) return (console.error(`rt: this release has no command '${name}'\n${list()}`), 2);
  const [script, ...rest] = COMMANDS[name].argv(checkout, args);
  const r = spawnSync(process.execPath, [path.resolve(HERE, script), ...rest], { stdio: 'inherit' });
  if (r.error) console.error(`rt ${name}: ${r.error.message}`);
  return r.status ?? 1;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
