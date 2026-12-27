#!/usr/bin/env node
// @ts-check
// node train/ops/node/star-source.mjs [--json] [--now]   the reader's star on the system's repository through gh, read-only, one cache for the Factory Center and the train pane (#1540, #1654)
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { isMain } from '../../../lib/main.mjs';
import { PUBLIC_SOURCE } from '../../../lib/system-root.mjs';
import { machineRoot } from '../../watch/ui-settings.mjs';

export const STAR_EVERY_MS = 24 * 60 * 60_000;
export const STAR_RETRY_MS = 60 * 60_000;
export const STAR_FILE = 'star.json';
/** gh's exit code when it is not signed in. */
const GH_SIGNED_OUT = 4;

/** @typedef {{ state: 'private' | 'none' | 'starred' | 'unknown', error: string | null, repo: string, ms: number, read_at: string, gh: boolean }} Star read_at: when the read started; gh: false where gh is missing or signed out */

const ghRun = (/** @type {string} */ gh, /** @type {string[]} */ args) => new Promise((resolve) => {
  execFile(gh, args, { encoding: 'utf8', timeout: 30_000 }, (err, stdout, stderr) => resolve({ err, out: String(stdout ?? '').trim(), said: String(stderr || err?.message || '').trim() }));
});

/** @param {any} err */
const ghThere = (err) => !(err && (err.code === 'ENOENT' || err.code === GH_SIGNED_OUT));

/**
 * @param {{ gh?: string, repo?: string, now?: () => number }} [o]
 * @returns {Promise<Star>}
 */
export async function readStar({ gh = 'gh', repo = PUBLIC_SOURCE, now = Date.now } = {}) {
  const t0 = Date.now();
  const started = new Date(now()).toISOString();
  const done = (/** @type {Star['state']} */ state, error = null, there = true) => ({ state, error, repo, ms: Date.now() - t0, read_at: started, gh: there });
  const r = await ghRun(gh, ['api', `repos/${repo}`, '--jq', '.private']);
  if (r.err) return done('unknown', r.said.slice(0, 300), ghThere(r.err));
  if (r.out === 'true') return done('private');
  if (r.out !== 'false') return done('unknown', `the repository's answer names no private flag: ${r.out.slice(0, 100)}`);
  const s = await ghRun(gh, ['api', `/user/starred/${repo}`]);
  if (!s.err) return done('starred');
  return /HTTP 404/.test(s.said) ? done('none') : done('unknown', s.said.slice(0, 300), ghThere(s.err));
}

/** @param {string} [home] */
export const starFile = (home = os.homedir()) => path.join(machineRoot(home), STAR_FILE);

/** The cached answer while it is young: a day, or an hour for one that could not be read. @param {string} file @param {string} repo @param {number} at @param {number} every @returns {Star | null} */
function keptStar(file, repo, at, every) {
  const kept = fileStar(file);
  const age = at - Date.parse(kept?.read_at ?? '');
  return kept?.repo === repo && age >= 0 && age < (kept.state === 'unknown' ? Math.min(every, STAR_RETRY_MS) : every) ? kept : null;
}

/** @param {string} file @returns {Star | null} */
function fileStar(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** #1654 C1: a read that started before the file's answer never overwrites it, so a slow read cannot undo a press; the newer answer is returned. @param {string} file @param {Star} star @param {number} at @returns {Star} */
function keepStar(file, star, at) {
  const kept = fileStar(file);
  const keptAt = Date.parse(kept?.read_at ?? '');
  if (kept?.repo === star.repo && keptAt > Date.parse(star.read_at) && keptAt <= at) return kept;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.${process.pid}`, JSON.stringify(star));
    fs.renameSync(`${file}.${process.pid}`, file);
  } catch {
    // Unkept: the next reader asks gh again.
  }
  return star;
}

/** One cache for every reader, at most one read a day, one at a time; `force` (Refresh all, a press) reads now. @param {{ gh?: string, repo?: string, every?: number, now?: () => number, file?: string }} [o] */
export function starSource({ gh, repo = PUBLIC_SOURCE, every = STAR_EVERY_MS, now = Date.now, file = starFile() } = {}) {
  /** @type {Promise<Star> | null} */
  let reading = null;
  return {
    /** @param {boolean} [force] @returns {Promise<Star>} */
    read(force = false) {
      if (reading) return reading;
      const kept = force ? null : keptStar(file, repo, now(), every);
      if (kept) return Promise.resolve(kept);
      reading = readStar({ gh, repo, now }).then((r) => {
        reading = null;
        return keepStar(file, r, now());
      });
      return reading;
    },
  };
}

if (isMain(import.meta.url)) {
  const star = await starSource().read(process.argv.includes('--now'));
  process.stdout.write(process.argv.includes('--json') ? `${JSON.stringify(star)}\n` : `star on ${star.repo}: ${star.state}${star.error ? ` (${star.error})` : ''}\n`);
}
