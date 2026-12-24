// A machine with no Node of its own: its tools, and Node's archive as nodejs.org lays it, of the Node that runs this test (#2680).
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { PLATFORMS } from '../../../train/node-release.mjs';

export const NODE = process.versions.node;
const ARCHIVE = `node-v${NODE}-${process.platform}-${process.arch}`;

/** @param {string} mirror nodejs.org/dist's stand-in @returns {string} the archive's sha256 */
export function nodeArchive(mirror) {
  const dir = path.join(mirror, `v${NODE}`);
  const node = path.join(dir, ARCHIVE, 'bin/node');
  fs.mkdirSync(path.dirname(node), { recursive: true });
  fs.copyFileSync(process.execPath, node, fs.constants.COPYFILE_FICLONE);
  fs.chmodSync(node, 0o755);
  execFileSync('sh', ['-c', 'tar -cf - "$0" | gzip -1n >"$0.tar.gz"', ARCHIVE], { cwd: dir });
  fs.rmSync(path.join(dir, ARCHIVE), { recursive: true });
  return createHash('sha256').update(fs.readFileSync(path.join(dir, `${ARCHIVE}.tar.gz`))).digest('hex');
}

/** @param {string} tree the system's, before its commit @param {string} sum */
export function nameNode(tree, sum) {
  const archives = Object.fromEntries(PLATFORMS.map((p) => [`node-v${NODE}-${p}.tar.gz`, sum]));
  fs.writeFileSync(path.join(tree, 'lib/node-release.json'), `${JSON.stringify({ version: NODE, archives }, null, 2)}\n`);
}

/** The commands of this machine's own folders but its Nodes and `taken`, as links in `dir`. @param {string} dir @param {string[]} [taken] */
export function toolsWithoutNode(dir, taken = []) {
  fs.mkdirSync(dir);
  for (const from of ['/usr/bin', '/bin', '/usr/local/bin'].filter((d) => fs.existsSync(d))) {
    for (const tool of fs.readdirSync(from)) {
      const left = taken.includes(tool) || /^(?:n|node|nodejs|npm|npx|corepack|pnpm|pnpx|yarn)$/.test(tool) || fs.lstatSync(path.join(dir, tool), { throwIfNoEntry: false });
      if (!left) fs.symlinkSync(path.join(from, tool), path.join(dir, tool));
    }
  }
}
