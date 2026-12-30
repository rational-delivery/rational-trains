#!/usr/bin/env node
// @ts-check
// node train/rt.mjs [--checkout=<dir>] <command> [arguments]: the release's side of the launcher, bin/rt, which picks the
// release and its Node and hands over the checkout it was called in. In a checkout with a rational-trains.pin a command starts from
// the laid rational-trains/, laid and checked first. Exits as the command does; 1 where that failed, 2 on an unknown command.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

/** @typedef {{ about: string, argv: (checkout: string | null, args: string[]) => string[] | Promise<string[]> }} Command  argv: a script, from this folder, and its arguments */

// No module of the system is imported here: launcher 1 starts this file from a laid folder nobody has checked, which may be edited or
// half of two releases. One imported later writes a --root into this environment, which a command gets as it was.
const ENV = { ...process.env };
const SELF = fileURLToPath(import.meta.url);
const HERE = path.dirname(SELF);
const CHECKOUT = '--checkout=';

const PIN = 'rational-trains.pin';
const WIZARD = 'rational-trains/train/setup/wizard.mjs';
/** A checkout with a recorded copy, never a folder that a clone of the system lies in. */
const INSTALLED = ['.git', 'rational-trains.copy', WIZARD];

/** As bin/rt tells one: the system's own checkout runs its own tree. @param {string} root */
const hasPin = (root) => fs.existsSync(path.join(root, PIN)) && !fs.existsSync(path.join(root, 'lib/system-root.mjs'));

/** To the error output, so a command's own output is unchanged. @param {string} checkout */
async function layIn(checkout) {
  const { lay } = await import('../lib/lay.mjs');
  lay(checkout, undefined, { log: (line) => console.error(line) });
}

/** By what the product holds, so it can be run again at any point: its own release's wizard, a pinned one laid first, else this release's bootstrap, which refuses what is no product (#2672). @type {Command['argv']} */
async function setup(checkout, args) {
  const { root } = parseArgs({ args, options: { root: { type: 'string' } }, strict: false }).values;
  const product = path.resolve(typeof root === 'string' ? root : (checkout ?? '.'));
  if (hasPin(product) && fs.existsSync(path.join(product, '.git'))) {
    await layIn(product);
    return [path.join(product, WIZARD), ...args];
  }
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
  upgrade: { about: 'moves this checkout\'s deployment, or with --all every one on this machine, to the newest release; --pin moves one from its committed copy to a pin, and --unpin back', argv: (checkout, args) => ['upgrade.mjs', ...(checkout ? ['--checkout', checkout] : []), ...args] },
  lay: { about: 'lays the release this checkout\'s pin names into its rational-trains/, and does nothing else', argv: (checkout, args) => ['../lib/lay.mjs', ...(checkout ? ['--root', checkout] : []), ...args] },
  tick: { about: 'runs the dispatcher\'s tick in the worktree --checkout names, its pinned release laid first: the schedule\'s command', argv: (_checkout, args) => ['rt-tick.mjs', ...args] },
  // After the --, whatever a person types is a name, never an option.
  skill: { about: 'prints a skill\'s text from the release this checkout runs; with no name, lists that release\'s skills', argv: (checkout, args) => ['rt-skill.mjs', ...(checkout ? ['--checkout', checkout] : []), '--', ...args] },
  prune: { about: 'removes the installed releases and Nodes that nothing on this machine uses', argv: (_checkout, args) => ['release-prune.mjs', ...args] },
});

const list = () => ['usage: rt <command> [arguments]', ...Object.entries({ ...COMMANDS, version: { about: 'which release and which Node run here, and why' } }).map(([name, { about }]) => `  ${name.padEnd(9)} ${about}`)].join('\n');

/** The commands bin/rt gives the newest release, whatever the checkout names. `lay` is one from launcher 2 on, `tick` from 3 on, `skill` from 5 on. */
const MACHINE = Object.freeze(['setup', 'check', 'upgrade', 'prune', 'tick', 'skill']);

/** @param {string} script @param {string[]} args */
function start(script, args) {
  const r = spawnSync(process.execPath, [script, ...args], { stdio: 'inherit', env: ENV });
  if (r.error) console.error(`rt: ${r.error.message}`);
  return r.status ?? 1;
}

/** The pinned release's installed rt.mjs, or null, found as bin/rt finds it. @param {string} checkout */
function installedRt(checkout) {
  const release = /^RT_PIN_RELEASE=v(\d+(?:\.\d+){2,3})$/m.exec(fs.readFileSync(path.join(checkout, PIN), 'utf8'))?.[1];
  const rt = path.join(os.homedir(), '.local/share/rational-trains/versions', release ?? 'none', 'rational-trains/train/rt.mjs');
  return fs.existsSync(rt) ? rt : null;
}

/**
 * Where a pinned checkout's command starts: its laid train/, laid and checked by the pinned release's own code. Launcher 1 comes here
 * from another release or from the laid folder itself, so it is sent on to that code first (#2750).
 * @param {string} checkout @param {string} name @param {string[]} argv @returns {Promise<{ from: string } | { exit: number }>}
 */
async function inPinned(checkout, name, argv) {
  if (name !== 'lay' && !installedRt(checkout)) await layIn(checkout);
  const rt = installedRt(checkout);
  if (rt && fs.realpathSync(rt) !== SELF) return { exit: start(rt, argv) };
  if (name === 'lay' || !Object.hasOwn(COMMANDS, name)) return { from: HERE };
  await layIn(checkout);
  return { from: path.join(checkout, 'rational-trains', 'train') };
}

/** The folder a command starts from, this one but for a pin; or the exit of what ended it. @param {string | null} checkout @param {string} name @param {string[]} argv @returns {Promise<{ from: string } | { exit: number }>} */
async function placeOf(checkout, name, argv) {
  if (!checkout || ENV.RT_VERSION || MACHINE.includes(name) || !hasPin(checkout)) return { from: HERE };
  try {
    return await inPinned(checkout, name, argv);
  } catch (error) {
    console.error(`rt: ${/** @type {Error} */ (error).message}`);
    return name === 'doctor' ? { from: HERE } : { exit: 1 };
  }
}

/** @param {string[]} argv */
async function main(argv) {
  const checkout = argv[0]?.startsWith(CHECKOUT) ? argv[0].slice(CHECKOUT.length) : null;
  const [name, ...args] = checkout === null ? argv : argv.slice(1);
  if (!name || ['help', '--help', '-h'].includes(name)) return (console.log(list()), 0);
  const place = await placeOf(checkout, name, argv);
  if ('exit' in place) return place.exit;
  if (!Object.hasOwn(COMMANDS, name)) return (console.error(`rt: this release has no command '${name}'\n${list()}`), 2);
  try {
    const [script, ...rest] = await COMMANDS[name].argv(checkout, args);
    return start(path.resolve(place.from, script), rest);
  } catch (error) {
    console.error(`rt ${name}: ${/** @type {Error} */ (error).message}`);
    return 1;
  }
}

if (fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === SELF) process.exitCode = await main(process.argv.slice(2));
