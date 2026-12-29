// @ts-check
// Releases of this very system as bin/install.sh lays them, one folder of them for a test file, which each machine of activation-world.mjs links.
import fs from 'node:fs';
import path from 'node:path';

import { sha256 } from '../../../lib/laid.mjs';
import { PUBLIC_SOURCE, releasesDir, SYSTEM_FOLDER } from '../../../lib/system-root.mjs';
import { dir, SYSTEM } from './activation-world.mjs';
import { putAll } from './laid-release.mjs';

export const RELEASES = path.join(dir, 'versions');

/** Every file under `root`, from it. @param {string} root */
export const filesOf = (root) => /** @type {string[]} */ (fs.readdirSync(root, { recursive: true })).filter((rel) => fs.lstatSync(path.join(root, rel)).isFile()).sort();

/** What ci/cloud-test.sh adds to its upload, by the system's own .gitignore: no release holds it. */
const UPLOADED = fs.readFileSync(path.join(SYSTEM, '.gitignore'), 'utf8').split('\n').filter((line) => line.startsWith('ci/')).map((line) => path.join(SYSTEM, line));

/** This system in `at` as release `version` has it: with a file no other release has and a watchdog that says which it is. @param {string} at @param {string} version */
export function systemOf(at, version) {
  fs.cpSync(SYSTEM, path.join(at, SYSTEM_FOLDER), { recursive: true, filter: (src) => !UPLOADED.includes(src) });
  putAll(path.join(at, SYSTEM_FOLDER), { VERSION: `${version}\n`, [`lib/only-${version}.mjs`]: 'export {};\n' });
  fs.appendFileSync(path.join(at, SYSTEM_FOLDER, 'train/watchdog.sh'), `# ${version}\n`);
}

/** This system as an installed release. @param {string} version @returns {import('../../../lib/pin.mjs').Pin} */
export function release(version) {
  const at = path.join(RELEASES, version);
  systemOf(at, version);
  const files = Object.fromEntries(filesOf(at).map((rel) => [rel, sha256(fs.readFileSync(path.join(at, rel)))]));
  const manifest = `${JSON.stringify({ version, commit: 'c0ffee1', files })}\n`;
  fs.writeFileSync(path.join(at, 'manifest.json'), manifest);
  return { release: version, manifest: sha256(manifest), source: PUBLIC_SOURCE };
}

/** The Node an install lays beside its releases, as the launcher looks for it. @param {string} home */
export const runtimeOf = (home) => path.join(path.dirname(releasesDir(home)), 'runtimes', `node-${JSON.parse(fs.readFileSync(path.join(SYSTEM, 'lib/node-release.json'), 'utf8')).version}`, 'bin/node');

/** Those releases as the ones installed under `home`: the link, and this Node as theirs. @param {string} home */
export function linkReleases(home) {
  const [versions, node] = [releasesDir(home), runtimeOf(home)];
  fs.mkdirSync(path.dirname(node), { recursive: true });
  fs.rmSync(node, { force: true });
  fs.symlinkSync(process.execPath, node);
  fs.symlinkSync(RELEASES, versions);
  return versions;
}
