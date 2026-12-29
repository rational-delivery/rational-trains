// @ts-check
// A machine asked whether its product can move to a pin: this code's release installed, a product that commits its copy, the
// dispatcher's worktree, a home with the launcher and a crontab of its own. Nothing here reaches this machine's own.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { formatRecord, hashes } from '../../copy-integrity.mjs';
import { runner } from '../../../lib/command-result.mjs';
import { activationFile } from '../../../lib/files.mjs';
import { sha256 } from '../../../lib/laid.mjs';
import { COPY_FILE, PUBLIC_SOURCE, releasesDir, SYSTEM_FOLDER, systemRoot } from '../../../lib/system-root.mjs';
import { rtVersion } from '../../../lib/version.mjs';
import { pinReady } from '../../../train/pin-ready.mjs';
import { SCHEDULE } from '../../../lib/schedule.mjs';
import { scheduleLine } from '../../../train/watch/schedule-line.mjs';
import { BIN, commit, dir, git } from './activation-world.mjs';
import { putAll } from './laid-release.mjs';
import { release, RELEASES, runtimeOf, systemOf } from './pinned-releases.mjs';

export { git, putAll };
export const OWN = String(rtVersion());
export const OLD = '0.8.10';
/** A later release, whose own check judges a deployment that is on it. */
export const LATER = '99.0.0';
const NODES = `${path.dirname(process.execPath)}:/usr/bin:/bin`;
const TMP = path.join(dir, 'tmp');
fs.mkdirSync(TMP);
process.env.TMPDIR = TMP;

release(OWN);

/** The product at each release, one commit after another, the copy's record beside it. */
const PRODUCT = path.join(dir, 'product');
putAll(PRODUCT, { 'package.json': '{ "name": "blank-product", "private": true }\n', 'rational-trains.product.conf': 'RT_APP_DIR=.\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\n', '.gitignore': 'rational-trains.env\n' });
git(dir, 'init', '-q', '-b', 'main', PRODUCT);
/** @param {string} root @param {string} [source] */
const recorded = (root, source = PUBLIC_SOURCE) => fs.writeFileSync(path.join(root, COPY_FILE), formatRecord({ source, commit: 'c0ffee1', files: hashes(root) }));
/** @type {Record<string, string>} */
const AT = {};
for (const version of [OLD, OWN, LATER]) {
  fs.rmSync(path.join(PRODUCT, SYSTEM_FOLDER), { recursive: true, force: true });
  systemOf(PRODUCT, version);
  recorded(PRODUCT);
  commit(PRODUCT, version);
  AT[version] = git(PRODUCT, 'rev-parse', 'HEAD');
}

/** @typedef {ReturnType<typeof world>} World */

let worlds = 0;
/**
 * @param {{ main?: string, dispatcher?: string, primary?: string, installed?: string[] }} [o] the release each place holds, and those under versions/
 */
export function world({ main = OWN, dispatcher = main, primary = main, installed = [OWN] } = {}) {
  const at = path.join(dir, `world-${++worlds}`);
  const [origin, root, wt, home, tab, bin] = ['origin.git', 'primary', 'rt-dispatcher', 'home', 'crontab', 'bin'].map((n) => path.join(at, n));
  git(dir, 'clone', '-q', '--bare', PRODUCT, origin);
  git(origin, 'update-ref', 'refs/heads/main', AT[primary]);
  git(dir, 'clone', '-q', origin, root);
  git(origin, 'update-ref', 'refs/heads/main', AT[main]);
  git(root, 'fetch', '-q', 'origin', 'main');
  git(root, 'worktree', 'add', '-q', '--detach', wt, AT[dispatcher]);
  putAll(root, { 'rational-trains.env': 'RT_GCP_PROJECT=none\n' });
  fs.writeFileSync(path.join(root, '.git/hooks/post-checkout'), `#!/bin/sh\necho ran >> '${at}/hook-ran'\n`, { mode: 0o755 });
  fs.mkdirSync(releasesDir(home), { recursive: true });
  for (const version of installed) fs.symlinkSync(path.join(RELEASES, fs.existsSync(path.join(RELEASES, version)) ? version : OWN), path.join(releasesDir(home), version));
  const node = runtimeOf(home);
  fs.mkdirSync(path.dirname(node), { recursive: true });
  fs.symlinkSync(process.execPath, node);
  const launchers = path.join(home, '.local/bin');
  fs.mkdirSync(launchers, { recursive: true });
  for (const name of ['rt', 'rational-trains']) fs.copyFileSync(path.join(systemRoot(), 'bin/rt'), path.join(launchers, name));
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'crontab'), `#!/bin/sh\n[ "$1" = -l ] || { echo 'the check writes no crontab' >&2; exit 1; }\nexec cat '${tab}'\n`, { mode: 0o755 });
  /** @type {NodeJS.ProcessEnv} */
  const env = { ...process.env, HOME: home, RT_GCP_PROJECT: 'none', DISPATCH_CRONTAB: path.join(bin, 'crontab'), PATH: `${bin}:${launchers}:${process.env.PATH}` };
  const w = {
    at, origin, root, wt, home, env, bin, launchers, node,
    /** @param {{ dispatcher?: string, PATH?: string }} [o] */
    schedule({ dispatcher: runs = wt, PATH = NODES } = {}) {
      fs.writeFileSync(tab, `${scheduleLine({ schedule: SCHEDULE, env: `PATH=${PATH}`, script: path.join(runs, SYSTEM_FOLDER, 'train/dispatch.sh'), log: path.join(at, 'log'), deployment: null })}\n`);
    },
    unscheduled: () => fs.writeFileSync(tab, ''),
    /** `files` committed on origin/main alone. @param {Record<string, string>} files @param {(root: string) => void} [then] */
    push(files, then = () => {}) {
      const up = path.join(at, 'up');
      if (!fs.existsSync(up)) git(dir, 'clone', '-q', origin, up);
      putAll(up, files);
      then(up);
      commit(up, 'a change');
      git(up, 'push', '-q', 'origin', 'HEAD:main');
      // The check's own fetch then moves nothing that was not moved already.
      git(root, 'fetch', '-q', 'origin', 'main');
    },
    /** This machine activated what origin/main holds, as a tick records it. @param {object} [more] */
    activated: (more = {}) => putAll('/', { [activationFile(home, null)]: `${JSON.stringify({ version: main, sha: git(origin, 'rev-parse', 'main'), at: '2026-12-28T00:00:00.000Z', caller: 'tick', ...more })}\n` }),
    /** @param {typeof runner} [run] */
    ask: (run) => pinReady({ root, home, env, run }),
    /** Each file of the product, its worktrees, its origin, the home and the crontab, by the digest of its bytes or where its link leads. */
    state: () => Object.fromEntries([origin, root, wt, home].flatMap((d) => filesOfAll(d)).concat(tab).map((f) => [f, fs.lstatSync(f).isSymbolicLink() ? fs.readlinkSync(f) : sha256(fs.readFileSync(f))])),
    /** What the check left in the temporary folder. */
    left: () => fs.readdirSync(TMP).filter((n) => n.startsWith('rt-pin-ready-')),
  };
  w.schedule();
  w.activated();
  return w;
}

/** @param {string} root */
const filesOfAll = (root) => /** @type {string[]} */ (fs.readdirSync(root, { recursive: true })).map((rel) => path.join(root, rel)).filter((f) => !fs.lstatSync(f).isDirectory());

/** The one refusal there is. @param {World} w @param {RegExp} why @param {string | RegExp | null} cure */
export function refusedFor(w, why, cure) {
  const { refusals } = w.ask();
  assert.equal(refusals.length, 1, JSON.stringify(refusals, null, 2));
  assert.match(refusals[0].why, why);
  if (cure instanceof RegExp) assert.match(String(refusals[0].cure), cure);
  else assert.equal(refusals[0].cure, cure);
  return String(refusals[0].cure);
}

export { recorded, RELEASES };
