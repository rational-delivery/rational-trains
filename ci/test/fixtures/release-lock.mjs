import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { takeRelease } from '../../../train/release-lock.mjs';

/** @param {import('node:test').TestContext} t */
export function homeOf(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'release-lock-2824-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

export const endedPid = () => Number(spawnSync('true').pid);

/**
 * One release asking for its locks: `taken` is its answer, `waits` its first line, rejected where it ends with none.
 * @param {import('node:test').TestContext} t @param {string} home
 * @param {{ pr?: number, repo?: string, target?: string, branch?: string, branchOf?: () => string, waitS?: number }} o
 */
export function ask(t, home, { pr = 1, repo = 'acme/shop', target = 'main', branch = 'feat/1-x', branchOf = () => branch, waitS = 120 }) {
  /** @type {string[]} */
  const said = [];
  /** @type {PromiseWithResolvers<string>} */
  const first = Promise.withResolvers();
  first.promise.catch(() => {});
  const log = (/** @type {string} */ line) => {
    said.push(line);
    first.resolve(line);
  };
  const taken = takeRelease({ repo, target, pr, waitS, branchOf, home, log });
  const letGo = async () => (await taken)?.letGo();
  const run = { said, taken, waits: first.promise, letGo, ended: false };
  const end = () => {
    run.ended = true;
    first.reject(new Error(`PR #${pr} waited for nothing`));
  };
  taken.then(end, end);
  t.after(() => letGo().catch(() => {}));
  return run;
}
