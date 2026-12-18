#!/usr/bin/env node
// @ts-check
// node rational-trains/lib/deployment-obsolete.mjs --line <reader> <state folder>   the reader's one skip line, exit 0; exit 1 with no mark
// The obsolete mark (#2420): a deployment that moved to another machine keeps its state folder here as a backup.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { refuseRealHome } from './files.mjs';
import { isMainModule } from './settings.mjs';

/** train/watchdog.mjs keeps a copy of this name and of obsoleteOf's reading: deployment-obsolete-2420.test.mjs holds them equal. */
export const OBSOLETE_FILE = 'obsolete.json';

/** @typedef {{ to: string | null, at: string | null, by: string | null }} Mark */

/** @param {unknown} x */
const text = (x) => (typeof x === 'string' && x.trim() ? x.replace(/\s+/g, ' ').trim().slice(0, 200) : null);

/** The mark in this state folder, null with none; a mark that does not read still marks, its fields null. @param {string} dir @returns {Mark | null} */
export function obsoleteOf(dir) {
  const file = path.join(dir, OBSOLETE_FILE);
  if (!fs.existsSync(file)) return null;
  let v = null;
  try {
    v = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    v = null;
  }
  return { to: text(v?.to), at: text(v?.at), by: text(v?.by) };
}

/** @param {Mark} m */
export const movedWords = (m) => `moved to ${m.to ?? 'another machine'}${m.at ? ` on ${m.at.slice(0, 10)}` : ''}${m.by ? ` (marked by ${m.by})` : ''}`;

/** @param {string} reader @param {string} dir @param {Mark} m */
export const skipLine = (reader, dir, m) => `${reader}: skipped, this deployment is obsolete: it ${movedWords(m)}, and ${dir} is its backup here; nothing run (${path.join(dir, OBSOLETE_FILE)} marks it)`;

/** The hub's words for its greyed row. @param {string} dir @param {Mark} m */
export const hubWhy = (dir, m) => `Moved, backup: it ${movedWords(m)}; ${dir} is its backup here, and no server starts for it`;

/** Every scheduled thing that skips a marked deployment, as the marking names them (#2525). */
export const SKIPPERS = "its tick, watchdog, update and this machine's nightly test runs";

/** Each reader's file in the installed system, and the import that reads the mark there. */
const READERS = Object.freeze([['tick', 'train/dispatch.mjs'], ['update', 'train/update.mjs']]);

/**
 * #2525: what the installed copy runs without reading the mark, said in one line; none where every reader there holds it.
 * A reader whose file is not there runs nothing. @param {{ copies: string[], prefix: string, watchdog: string, nightly: string[] }} at the dispatcher's worktree, else the checkout; the system's folder in a product; the watchdog's folder; the launchers the nightly crontab lines call @param {string} mark the mark's file @returns {string[]}
 */
export function predating({ copies, prefix, watchdog, nightly }, mark) {
  const copy = copies.find((d) => fs.existsSync(d));
  const system = copy && (fs.existsSync(path.join(copy, prefix, 'train')) ? path.join(copy, prefix) : copy);
  const files = [...(system ? READERS.map(([what, rel]) => [what, path.join(system, rel), 'deployment-obsolete.mjs']) : []), ...nightly.map((file) => ['nightly test runs', file, 'deployment-obsolete.mjs']), ['watchdog', path.join(watchdog, 'watchdog.mjs'), OBSOLETE_FILE]];
  const old = files.filter(([, file, word]) => fs.existsSync(file) && !fs.readFileSync(file, 'utf8').includes(word)).map(([what, file]) => `${what} (${file})`);
  return old.length ? [`but the installed copy predates the mark for its ${old.join(', ')}: these still run; update it first (delete ${mark}, run train/update.mjs, then mark again)`] : [];
}

const whoOf = () => {
  try {
    return `${os.userInfo().username}@${os.hostname()}`;
  } catch {
    return os.hostname();
  }
};

/** @param {string} dir @param {{ to: string, by?: string, now?: Date }} o @returns {string} the mark's file */
export function markObsolete(dir, { to, by = whoOf(), now = new Date() }) {
  const file = refuseRealHome(path.join(dir, OBSOLETE_FILE));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ to: text(to), at: now.toISOString(), by: text(by) })}\n`, { mode: 0o600 });
  return file;
}

/**
 * An entrypoint's guard: with the mark, its one line and exit 0; a folder that cannot be named reads as no mark.
 * @param {string} reader @param {() => string} dirOf @param {{ log?: (line: string) => void, exit?: (code: number) => void }} [o]
 */
export function exitIfObsolete(reader, dirOf, { log = console.log, exit = process.exit } = {}) {
  let dir;
  try {
    dir = dirOf();
  } catch {
    return;
  }
  const m = obsoleteOf(dir);
  if (!m) return;
  log(skipLine(reader, dir, m));
  exit(0);
}

if (isMainModule(import.meta.url)) {
  const [flag, reader, dir] = process.argv.slice(2);
  const m = flag === '--line' && reader && dir ? obsoleteOf(dir) : null;
  if (m) console.log(skipLine(/** @type {string} */ (reader), /** @type {string} */ (dir), m));
  process.exitCode = m ? 0 : 1;
}
