// @ts-check
// #1414: the snapshot's writer, the guard that keeps an older one off a newer snapshot, and the readers' words for it.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { isRelease } from '../../lib/release.mjs';
import { isNewer, ownVersion } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

export const HELD_MS = 15 * 60_000;
/** lib/files.mjs activationFile's name, in the deployment's state folder beside snapshot.json. */
export const ACTIVATION = 'activation.json';
const SHA = /^[0-9a-f]{40}$/;

/** @typedef {{ version: string | null, sha: string | null }} Writer */

/** @param {unknown} a @param {unknown} b */
const newerThan = (a, b) => isRelease(a) && isRelease(b) && isNewer(a, b);

/** This copy's release and commit, each null where it cannot be read. @param {string} [root] @returns {Writer} */
export function ownWriter(root = systemRoot()) {
  let head = '';
  try {
    head = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_DIR: undefined, GIT_WORK_TREE: undefined } }).trim();
  } catch {
    head = '';
  }
  return { version: ownVersion(path.join(root, 'VERSION')), sha: SHA.test(head) ? head.slice(0, 8) : null };
}

/**
 * Why this write must leave `current` as it is, or null: a higher schema's, or a newer release's, written under HELD_MS ago.
 * A snapshot with no `writer` is from before #1414, and a reader's (`tw`, every 2 minutes) is never health: neither holds (#1499).
 * @param {any} current @param {{ schema: number, writer: Writer | null, now: number }} mine
 */
export function heldBy(current, { schema, writer, now }) {
  const age = now - Date.parse(String(current?.at ?? ''));
  if (!current || current.by === 'reader' || !(age < HELD_MS)) return null;
  const theirs = current.writer?.version ?? null;
  const ago = `${Math.max(0, Math.round(age / 60_000))} min ago`;
  if (Number(current.schema) > schema) return `the ${current.by ?? 'writer'}'s snapshot of schema ${current.schema}, written ${ago}, is above this writer's ${schema}: not written`;
  if (newerThan(theirs, writer?.version)) return `the ${current.by ?? 'writer'}'s snapshot by Rational Trains ${theirs}, written ${ago}, is newer than this writer's ${writer?.version}: not written`;
  return null;
}

/**
 * Who wrote the snapshot, at which release, and whether that is older than the reader's own copy: a snapshot with no
 * `writer` is older by definition. @param {any} snap @param {string | null} [own]
 */
export function writerOf(snap, own = ownVersion()) {
  const w = snap?.writer && typeof snap.writer === 'object' ? snap.writer : null;
  const version = typeof w?.version === 'string' ? w.version : null;
  return { by: typeof snap?.by === 'string' ? snap.by : null, version, sha: typeof w?.sha === 'string' ? w.sha : null, older: !w || newerThan(own, version), reader: own };
}

/** @param {ReturnType<typeof writerOf>} w */
export const writerWords = (w) => [w.by ?? 'an unnamed writer', w.version ?? (w.older ? 'of a version that names none' : null)].filter(Boolean).join(' ');

/**
 * #1414: a reader's write from a copy older than the release its deployment activated is refused, with the command that
 * brings the copy up. @param {string} dir the state folder @param {{ own?: string | null, root?: string }} [o]
 */
export function behindActivated(dir, { own = ownVersion(), root = systemRoot() } = {}) {
  let record = null;
  try {
    record = JSON.parse(fs.readFileSync(path.join(dir, ACTIVATION), 'utf8'));
  } catch {
    return null;
  }
  if (!newerThan(record?.version, own)) return null;
  const to = SHA.test(String(record.sha)) ? record.sha : 'origin/main';
  return `this copy (${root}) is Rational Trains ${own}, older than the ${record.version} this deployment activated: not written; bring it up first: git -C ${root} fetch -q origin && git -C ${root} merge --ff-only ${to}`;
}
