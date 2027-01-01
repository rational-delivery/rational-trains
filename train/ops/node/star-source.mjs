#!/usr/bin/env node
// @ts-check
// node train/ops/node/star-source.mjs [--json] [--now]   the reader's star on the system's repository through its host, read-only, one cache for the Factory Center and the train pane (#1540, #1654)
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { sourceHost } from '../../../lib/code-host/hosts.mjs';
import { sourceRepo, webOf } from '../../../lib/code-host/remotes.mjs';
import { sourceCode, sourceWords } from '../../../lib/code-host/source.mjs';
import { isMain } from '../../../lib/main.mjs';
import { PUBLIC_SOURCE } from '../../../lib/system-root.mjs';
import { machineRoot } from '../../watch/ui-settings.mjs';

export const STAR_EVERY_MS = 24 * 60 * 60_000;
export const STAR_RETRY_MS = 60 * 60_000;
export const STAR_FILE = 'star.json';

/** @typedef {{ state: 'private' | 'none' | 'starred' | 'unknown', error: string | null, repo: string, ms: number, read_at: string, gh: boolean, url?: string }} Star read_at: when the read started; gh: false where the host's tool is missing or signed out; url: the repository's page, for a reader with no host of its own */

/** @typedef {{ err: any, out: string }} Ran */
/** @typedef {import('../../../lib/code-host/port.mjs').CodeHost} CodeHost */

/** @param {string} tool @param {string[]} args @returns {Promise<Ran>} */
const run = (tool, args) => new Promise((resolve) => {
  execFile(tool, args, { encoding: 'utf8', timeout: 30_000 }, (err, stdout, stderr) => resolve({ err: err && Object.assign(err, { stderr: String(stderr || err.message).trim() }), out: String(stdout ?? '') }));
});

/**
 * One operation of the source's host, never holding the server that asks: the port is synchronous, so each command it wants
 * runs beside it, and the operation is asked again with every answer so far. @template T
 * @param {string} tool @param {string} repo @param {(host: CodeHost) => import('../../../lib/code-host/port.mjs').Result<T>} ask
 */
async function asked(tool, repo, ask) {
  /** @type {Map<string, Ran>} */
  const ran = new Map();
  for (;;) {
    /** @type {string[][]} */
    const wanted = [];
    const answer = ask(sourceCode(repo, (args) => {
      const got = ran.get(JSON.stringify(args));
      if (!got) {
        wanted.push(args);
        throw new Error('not run yet');
      }
      if (got.err) throw got.err;
      return got.out;
    }));
    if (!wanted.length) return answer;
    for (const args of wanted) ran.set(JSON.stringify(args), await run(tool, args));
  }
}

/**
 * @param {{ gh?: string, repo?: string, now?: () => number }} [o]
 * @returns {Promise<Star>}
 */
export async function readStar({ gh = sourceHost.needs.tools[0], repo = PUBLIC_SOURCE, now = Date.now } = {}) {
  const t0 = Date.now();
  const started = new Date(now()).toISOString();
  const done = (/** @type {Star['state']} */ state, error = null, there = true) => ({ state, error, repo, ms: Date.now() - t0, read_at: started, gh: there });
  const unknown = (/** @type {any} */ { cause }) => done('unknown', String(cause?.stderr ?? cause?.message).slice(0, 300), !sourceWords.signedOut(cause));
  const at = await asked(gh, repo, (host) => host.repository());
  if (!at.ok) return unknown(at);
  if (at.value.visibility !== 'public') return done('private');
  const star = await asked(gh, repo, (host) => host.starred());
  return star.ok ? done(star.value ? 'starred' : 'none') : unknown(star);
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

/** The page is no part of the cache, which an older release may have written. @param {Star} star @returns {Star} */
const linked = (star) => ({ ...star, url: webOf(sourceRepo(star.repo)).repository });

/** One cache for every reader, at most one read a day, one at a time; `force` (Refresh all, a press) reads now. @param {{ gh?: string, repo?: string, every?: number, now?: () => number, file?: string }} [o] */
export function starSource({ gh, repo = PUBLIC_SOURCE, every = STAR_EVERY_MS, now = Date.now, file = starFile() } = {}) {
  /** @type {Promise<Star> | null} */
  let reading = null;
  return {
    /** @param {boolean} [force] @returns {Promise<Star>} */
    read(force = false) {
      if (reading) return reading;
      const kept = force ? null : keptStar(file, repo, now(), every);
      if (kept) return Promise.resolve(linked(kept));
      reading = readStar({ gh, repo, now }).then((r) => {
        reading = null;
        return linked(keepStar(file, r, now()));
      });
      return reading;
    },
  };
}

if (isMain(import.meta.url)) {
  const star = await starSource().read(process.argv.includes('--now'));
  process.stdout.write(process.argv.includes('--json') ? `${JSON.stringify(star)}\n` : `star on ${star.repo}: ${star.state}${star.error ? ` (${star.error})` : ''}\n`);
}
