// @ts-check
// A person's machine with releases of the seamless world installed, the launcher, and products of theirs that hold no system yet.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { SOURCE, world } from './seamless/world.mjs';
import { sha256 } from '../../../lib/laid.mjs';
import { releasesDir, SYSTEM_FOLDER } from '../../../lib/system-root.mjs';
import { assetNames } from '../../../train/release-artifact.mjs';

/** @typedef {{ code: number | null, out: string, text: string }} Said  out: its stdout; text: both */

/** @param {{ versions?: string[], install?: string[] }} [o] versions: the world's; install: those on the machine, the last one its newest; all of them by default */
export function setupMachine({ versions, install } = {}) {
  const w = world(versions ? { versions } : {});
  const home = path.join(w.dir, 'machine');
  const on = install ?? fs.readdirSync(path.join(w.hub, `${SOURCE}.releases`)).map((tag) => tag.slice(1));
  for (const version of on) {
    const laid = path.join(releasesDir(home), version);
    fs.mkdirSync(laid, { recursive: true });
    const from = path.join(w.hub, `${SOURCE}.releases`, `v${version}`);
    execFileSync('tar', ['-xzf', path.join(from, assetNames(version)[0]), '-C', laid]);
    fs.copyFileSync(path.join(from, 'manifest.json'), path.join(laid, 'manifest.json'));
  }
  const release = path.join(releasesDir(home), String(on.at(-1)), SYSTEM_FOLDER);
  const launcher = path.join(home, '.local/bin/rt');
  fs.mkdirSync(path.dirname(launcher), { recursive: true });
  fs.copyFileSync(path.join(release, 'bin/rt'), launcher);
  fs.chmodSync(launcher, 0o755);

  const { git, env } = w.factory();
  // The person's git has no stand-in for github.com, so a product's origin reads as the GitHub repository it is.
  fs.writeFileSync(path.join(home, 'gitconfig'), '[user]\n\tname = t\n\temail = t@t\n');
  const machine = { ...env, HOME: home, GIT_CONFIG_GLOBAL: path.join(home, 'gitconfig'), DISPATCH_CHECKOUT: undefined, DISPATCH_WORKTREE: undefined };

  /** The launcher, as a person calls it. @param {Record<string, string>} more @param {string} cwd @param {string[]} args @returns {Said} */
  const rtSetupOn = (more, cwd, ...args) => {
    const r = spawnSync('sh', [path.join(release, 'bin/rt'), 'setup', ...args], { cwd, env: { ...machine, ...more }, encoding: 'utf8', timeout: 300_000 });
    return { code: r.status, out: r.stdout.trimEnd(), text: `${r.stdout}${r.stderr}` };
  };

  /** Another clone of a product, each time in a folder of its own. @param {string} name @param {string} at */
  const clone = (name, at) => {
    git(w.dir, 'clone', '-q', `https://github.com/example-owner/${name}.git`, at);
    return at;
  };

  /** A person's product, cloned from its repository; `own` are its files. @param {string} name @param {Record<string, string | Buffer>} [own] */
  const product = (name, own = {}) => {
    git(w.dir, 'init', '-q', '--bare', '-b', 'main', path.join(w.hub, 'example-owner', `${name}.git`));
    const root = clone(name, path.join(w.dir, name));
    for (const [rel, text] of Object.entries({ 'package.json': '{"version":"1.2.3"}\n', 'src/app.js': 'the product\n', ...own })) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), text);
    }
    git(root, 'switch', '-q', '-C', 'main');
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'the product');
    git(root, 'push', '-q', '-u', 'origin', 'main');
    return root;
  };

  /** The branch's pull request, merged where the person has no checkout. @param {string} name @param {string} root @param {string} branch */
  const merge = (name, root, branch) => {
    git(root, 'push', '-q', '-u', 'origin', branch);
    const elsewhere = clone(name, path.join(w.dir, `${name} merged elsewhere`));
    git(elsewhere, 'merge', '-q', '--no-ff', '-m', 'the install', `origin/${branch}`);
    git(elsewhere, 'push', '-q', 'origin', 'main');
  };

  /** @param {string} root */
  const stateOf = (root) => [filesIn(root), git(root, 'for-each-ref'), git(root, 'symbolic-ref', 'HEAD'), git(root, 'status', '--porcelain')];

  return { w, home, release, launcher, git, rtSetupOn, clone, product, merge, stateOf };
}

/** Every file with its content's sum, a repository's own folder left out. @param {string} dir */
export const filesIn = (dir) =>
  fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !path.relative(dir, e.parentPath).split(path.sep).includes('.git'))
    .map((e) => `${path.relative(dir, path.join(e.parentPath, e.name))} ${sha256(fs.readFileSync(path.join(e.parentPath, e.name)))}`).sort();
