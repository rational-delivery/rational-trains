#!/usr/bin/env node
// @ts-check
// rt check: reads the newest release and, where it is newer than every live deployment's copy on this machine, lays it beside
// the others with bin/install.sh --release-only. No deployment, launcher or Node link changes. The hub runs it too (#2674).
// 0 checked, 1 failed and in the record, 2 usage.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { obsoleteOf } from '../lib/deployment-obsolete.mjs';
import { refuseRealHome } from '../lib/files.mjs';
import { compareReleases, isRelease } from '../lib/release.mjs';
import { stateFolder } from '../lib/settings.mjs';
import { systemRoot } from '../lib/system-root.mjs';
import { rtVersion } from '../lib/version.mjs';
import { discover } from './ops/hub.mjs';
import { isLaid, readRecord, recordFile } from './fetched-release.mjs';

/** @typedef {import('./fetched-release.mjs').FetchRecord} FetchRecord */
/** @typedef {{ home: string, env: NodeJS.ProcessEnv }} Machine */

const INSTALL = path.join(systemRoot(), 'bin', 'install.sh');
export const NEWEST_MS = 3 * 60_000;
export const LAY_MS = 30 * 60_000;

/** The installer's words without a mirror's login, which ends at the last @ before the path, as curl reads it. @param {string} text */
export const noLogin = (text) => text.replace(/\/\/[^/\s]+@/g, '//');

/** Its own words for a stop. @param {string} text */
const whyOf = (text) => noLogin((text.trim().split('\n').at(-1) ?? '').replace(/^install\.sh: /, ''));

/** The installer alone reads a release's source and lays it. A killed one's lock is taken over by the next. @param {string[]} args @param {number} timeout @param {Machine & { version?: string }} o @returns {{ out: string, why: string | null }} */
export function install(args, timeout, { home, env, version }) {
  const r = spawnSync('sh', [INSTALL, ...args], { env: { ...env, HOME: home, RT_VERSION: version ?? '' }, encoding: 'utf8', timeout, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe'] });
  const late = /** @type {NodeJS.ErrnoException | undefined} */ (r.error)?.code === 'ETIMEDOUT';
  if (late) return { out: '', why: `the download did not end in ${timeout / 60_000} minutes and was stopped` };
  if (r.error) return { out: '', why: r.error.message };
  return { out: r.stdout.trim(), why: r.status === 0 ? null : whyOf(r.stderr) || `bin/install.sh exited ${r.status ?? r.signal}` };
}

/**
 * Each live deployment the schedule names, with the release the folder its line runs is at, null where that is not read.
 * @param {Machine & { run?: Parameters<typeof discover>[0]['run'] }} m
 * @returns {{ copies: { deployment: string | null, system: string | null, version: string | null }[], unread: string[] }} unread: why the schedule is not known
 */
export function liveCopies({ home, env, run }) {
  const { projects, unread } = discover({ home, env, run });
  const live = projects.filter((p) => p.from === 'schedule' && !obsoleteOf(stateFolder(home, p.deployment)));
  return { unread, copies: live.map(({ deployment, system = null }) => ({ deployment, system, version: system && rtVersion(path.join(system, 'VERSION')) })) };
}

/** The releases they are at. @param {Machine} m @returns {string[]} */
export const copiesOn = (m) => liveCopies(m).copies.flatMap((c) => c.version ?? []);

/** @param {string} home @param {FetchRecord} record */
function write(home, record) {
  const file = refuseRealHome(recordFile(home));
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(`${file}.${process.pid}`, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(`${file}.${process.pid}`, file);
}

/**
 * One check, its result in the record. A failed one keeps the version the last good check found.
 * @param {Machine & { now?: () => Date, say?: (line: string) => void }} o @returns {{ ok: boolean, line: string }}
 */
export function check({ home, env, now = () => new Date(), say = () => {} }) {
  const failed = (/** @type {string} */ why, /** @type {string | null} */ version) => {
    write(home, { ...readRecord(home), failure: { at: now().toISOString(), why, version } });
    return { ok: false, line: why };
  };
  const read = install(['--newest'], NEWEST_MS, { home, env });
  if (read.why !== null) return failed(read.why, null);
  const newest = read.out;
  if (!isRelease(newest)) return failed(`the newest release reads ${JSON.stringify(read.out.slice(0, 40))}, which is no release`, null);

  const checkedAt = now().toISOString();
  const done = (/** @type {string} */ line) => {
    write(home, { newest, checkedAt, installed: isLaid(home, newest), failure: null });
    return { ok: true, line };
  };
  const copies = copiesOn({ home, env });
  if (!copies.every((v) => compareReleases(newest, v) > 0)) return done(`${newest} is the newest release, and a deployment here runs ${copies.toSorted(compareReleases).at(-1)}: nothing to fetch`);

  if (!isLaid(home, newest)) say(`fetching ${newest}`);
  const laid = install(['--release-only'], LAY_MS, { home, env, version: newest });
  return laid.why === null ? done(`${newest} is ready: it is installed beside the others, and no deployment changed`) : failed(laid.why, newest);
}

/** @param {string[]} argv */
function main(argv) {
  if (argv.length) return (console.error('usage: rt check'), 2);
  try {
    const { ok, line } = check({ home: os.homedir(), env: process.env, say: console.log });
    (ok ? console.log : console.error)(ok ? line : `rt check: ${line}`);
    return ok ? 0 : 1;
  } catch (error) {
    console.error(`rt check: ${error instanceof Error ? error.message : error}`);
    return 1;
  }
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
