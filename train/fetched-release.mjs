// @ts-check
// The next release as this machine fetched it: release-fetch.json in the machine's folder, which train/release-fetch.mjs alone writes.
// The status line reads it each minute, so it imports no lib/settings.mjs, whose import asks git: #766
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { compareReleases, isRelease } from '../lib/release.mjs';
import { releasesDir } from '../lib/system-root.mjs';
import { machineRoot } from './watch/ui-settings.mjs';

/** @typedef {{ at: string, why: string, version: string | null }} Failure version: the release that was not laid, null where the newest was not read */
/** @typedef {{ newest: string | null, checkedAt: string | null, installed: boolean, failure: Failure | null }} FetchRecord failure: the last check's, null once one passes */

/** @param {string} home */
export const recordFile = (home) => path.join(machineRoot(home), 'release-fetch.json');

const isTime = (/** @type {unknown} */ at) => typeof at === 'string' && Number.isFinite(Date.parse(at));

/** Never throws: a file that does not read is an empty record. @param {string} [home] @returns {FetchRecord} */
export function readRecord(home = os.homedir()) {
  /** @type {any} */
  let r = null;
  try {
    r = JSON.parse(fs.readFileSync(recordFile(home), 'utf8'));
  } catch {}
  const f = r?.failure;
  return {
    newest: isRelease(r?.newest) ? r.newest : null,
    checkedAt: isTime(r?.checkedAt) ? r.checkedAt : null,
    installed: r?.installed === true,
    failure: isTime(f?.at) ? { at: f.at, why: String(f.why ?? 'no reason was kept'), version: isRelease(f.version) ? f.version : null } : null,
  };
}

/** By its manifest, as bin/install.sh and bin/rt tell an installed release. @param {string} home @param {string} version */
export const isLaid = (home, version) => fs.existsSync(path.join(releasesDir(home), version, 'manifest.json'));

/** The fetched release that is installed here still, for a page to call ready; null with none. @param {string} [home] @returns {string | null} */
export function readyRelease(home = os.homedir()) {
  const { newest, installed } = readRecord(home);
  return newest && installed && isLaid(home, newest) ? newest : null;
}

/** @param {unknown} running a deployment's release @param {string | null} ready */
export const isBehind = (running, ready) => isRelease(running) && ready !== null && compareReleases(running, ready) < 0;
