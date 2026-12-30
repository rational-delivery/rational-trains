// @ts-check
// Where Orca is on this machine and lacks this release's plugin, or has an older one: the lines that name its install (#2874).
// It reads Orca's list and runs nothing else of it: a person installs the plugin, and approves in Orca what it asks for.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { quote } from '../lib/command-result.mjs';
import { compareReleases, isRelease } from '../lib/release.mjs';

const LIST_MS = 10_000;
/** Orca names its command `orca-ide` on Linux, where `orca` may be GNOME's screen reader, a Python script. */
const NAMES = ['orca-ide', 'orca'];
const SCREEN_READER = /^#!.*python/;
/** Orca's launcher in WSL, which hands the command to Orca on Windows. */
const WSL_BRIDGE = 'orca-wsl-bridge.ps1';
const HEAD_BYTES = 8192;

/** @param {string} file */
function headOf(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(HEAD_BYTES);
    return head.toString('utf8', 0, fs.readSync(fd, head));
  } finally {
    fs.closeSync(fd);
  }
}

/** @param {string} file */
function runs(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile() && !SCREEN_READER.test(headOf(file));
  } catch {
    return false;
  }
}

/** @param {string | undefined} PATH */
const orcaOn = (PATH = '') => NAMES.flatMap((name) => PATH.split(path.delimiter).filter(Boolean).map((dir) => path.join(dir, name))).find(runs);

/** A plugin's version as the release it is of: Orca takes a hotfix's fourth part after a plus. @param {unknown} version */
const releaseOf = (version) => String(version).replace('+', '.');

/** @param {string} stdout @param {string} here the release at hand */
function lacks(stdout, here) {
  const { plugins } = JSON.parse(stdout).result;
  const had = plugins.filter((/** @type {any} */ p) => /^[^.]+\.rational-trains$/.test(p.pluginKey)).map((/** @type {any} */ p) => releaseOf(p.version));
  return had.every((/** @type {string} */ v) => isRelease(v) && compareReleases(v, here) < 0);
}

/**
 * None where there is no Orca, where its plugin is this release's or newer, and where anything of it is not read: the plugin is optional.
 * @param {{ system: string, env: Record<string, string | undefined>, limitMs?: number }} o system: the release's own folder @returns {string[]}
 */
export function orcaOffer({ system, env, limitMs = LIST_MS }) {
  try {
    const plugin = path.join(system, 'orca');
    const here = releaseOf(JSON.parse(fs.readFileSync(path.join(plugin, 'orca-plugin.json'), 'utf8')).version);
    const orca = orcaOn(env.PATH);
    if (!orca) return [];
    const read = (/** @type {string} */ file, /** @type {string[]} */ args) => {
      const r = spawnSync(file, args, { env, encoding: 'utf8', timeout: limitMs, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'ignore'] });
      if (r.status !== 0) throw new Error(`${file} was not read`);
      return r.stdout;
    };
    if (!lacks(read(orca, ['plugin', 'list', '--json']), here)) return [];
    // That launcher refuses a folder of WSL's, so the command is for Windows, with the folder as Windows names it.
    const command = headOf(orca).includes(WSL_BRIDGE)
      ? `in a Windows terminal: orca plugin install "${read('wslpath', ['-w', plugin]).trim()}"`
      : `${path.basename(orca)} plugin install ${quote(plugin)}`;
    return [
      `Your trains in Orca's status bar and in a panel, ${here}: ${command}`,
      "  It asks for its own settings and its own secrets, and runs its own code in Orca: Orca shows that access, and you approve it there",
    ];
  } catch {
    return [];
  }
}
