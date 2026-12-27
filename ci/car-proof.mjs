#!/usr/bin/env node
// @ts-check
//   node rational-trains/ci/car-proof.mjs --pr <n> --file <path> --caption "<words>" [--dry-run]
// Stores one file that proves a car works and writes its car_proofs row, the table's one writer (#1507). Never GitHub.
// Exit 0 stored and written (or planned, --dry-run), 1 a copy or a row that failed, 2 refused.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { isMain } from '../lib/main.mjs';
import { scrubPosted } from '../cloud-reviewer/lib/scrub.mjs';
import { carColumn, carIssueOf } from '../lib/car-issue.mjs';
import { config } from '../lib/config.mjs';
import { gcloudToken } from '../lib/gcloud.mjs';
import { record } from '../quality/record.mjs';
import { upload } from './upload-report.mjs';

export const MAX_BYTES = 20 * 1024 * 1024;
const CAPTION_MAX = 200;
const FOLDER = 'folder:';

/** Exit 2: the input is refused, nothing stored. @param {string} message */
const refused = (message) => Object.assign(new Error(message), { refused: true });

/** @typedef {{ ext: string, type: string, kind: 'screenshot' | 'recording' | 'file', is: (b: Buffer) => boolean }} Type */

const ascii = (/** @type {Buffer} */ b, /** @type {number} */ from, /** @type {number} */ to) => b.toString('latin1', from, to);
const MP4_BRANDS = /^(iso\w|mp4\d|avc1|M4V |dash)$/;

/** @type {readonly Type[]} */
const TYPES = Object.freeze([
  { ext: 'png', type: 'image/png', kind: 'screenshot', is: (b) => ascii(b, 0, 8) === '\x89PNG\r\n\x1a\n' },
  { ext: 'jpg', type: 'image/jpeg', kind: 'screenshot', is: (b) => ascii(b, 0, 3) === '\xff\xd8\xff' },
  { ext: 'webp', type: 'image/webp', kind: 'screenshot', is: (b) => ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP' },
  { ext: 'mp4', type: 'video/mp4', kind: 'recording', is: (b) => ascii(b, 4, 8) === 'ftyp' && MP4_BRANDS.test(ascii(b, 8, 12)) },
  { ext: 'webm', type: 'video/webm', kind: 'recording', is: (b) => ascii(b, 0, 4) === '\x1a\x45\xdf\xa3' && ascii(b, 0, 64).includes('webm') },
  { ext: 'pdf', type: 'application/pdf', kind: 'file', is: (b) => ascii(b, 0, 5) === '%PDF-' },
]);

/** By the file's first bytes, never its name. @param {Buffer} bytes @returns {Type | null} */
export const typeOf = (bytes) => TYPES.find((t) => t.is(bytes)) ?? null;

/** @param {unknown} words */
const captionOf = (words) => scrubPosted(String(words ?? '')).replace(/\s+/g, ' ').trim().slice(0, CAPTION_MAX);

/** @param {string} cwd @returns {(args: string[]) => string} */
const gitIn = (cwd) => (args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

/** The worktree's HEAD and branch, once HEAD is the branch's pushed head with nothing tracked left uncommitted. @param {(args: string[]) => string} git */
function pushedHead(git) {
  const head = git(['rev-parse', 'HEAD']);
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
  if (branch === 'HEAD') throw refused(`the worktree is at ${head.slice(0, 7)} on no branch: run it from the car's worktree, on its branch`);
  let pushed = '';
  try {
    pushed = git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`]);
  } catch {}
  if (!pushed) throw refused(`${branch} has no pushed head here (origin/${branch}): push the branch first, then store the proof of its head`);
  if (pushed !== head) throw refused(`the worktree's HEAD ${head.slice(0, 7)} is not ${branch}'s pushed head ${pushed.slice(0, 7)}: a proof is of the commit the PR shows, so push it first`);
  if (git(['status', '--porcelain', '--untracked-files=no'])) throw refused(`the worktree has uncommitted changes over ${head.slice(0, 7)}: a proof is of the pushed commit alone, so commit and push them, or set them aside`);
  return { head, branch };
}

/** The reports bucket, or under a local journal the reports folder. @param {{ cloud: boolean, reportsBucket: string, reportsDir: string }} [cfg] */
const storeOf = (cfg = config()) => (cfg.cloud ? cfg.reportsBucket : `${FOLDER}${cfg.reportsDir}`);

/** @param {string} store @param {string} object */
const linkOf = (store, object) => (store.startsWith(FOLDER) ? pathToFileURL(path.resolve(store.slice(FOLDER.length), object)).href : `https://storage.cloud.google.com/${store}/${object}`);

/** @param {string} file @returns {Buffer} */
function readProof(file) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    throw refused(`no file at ${file}`);
  }
  if (!stat.isFile()) throw refused(`${file} is not a file`);
  if (stat.size > MAX_BYTES) throw refused(`${file} is ${(stat.size / 1024 / 1024).toFixed(1)} MB, over the 20 MB a proof may be: cut it, or store a shorter recording`);
  return fs.readFileSync(file);
}

/**
 * @typedef {{ git?: (args: string[]) => string, store?: string, token?: () => string, put?: typeof upload, write?: typeof record, now?: () => Date }} Seams
 * @param {{ pr: unknown, file: string, caption: unknown, dryRun?: boolean }} a @param {Seams} [seams]
 */
export async function carProof({ pr, file, caption, dryRun = false }, { git = gitIn(process.cwd()), store = storeOf(), token = () => gcloudToken(), put = upload, write = record, now = () => new Date() } = {}) {
  const n = Number(pr);
  if (!Number.isInteger(n) || n <= 0) throw refused(`--pr is the car's pull request number, not ${JSON.stringify(pr)}`);
  const words = captionOf(caption);
  if (!words) throw refused('--caption says what the file shows, and it is required');
  const bytes = readProof(file);
  const type = typeOf(bytes);
  if (!type) throw refused(`${file} is not a PNG, JPEG, WebP, MP4, WebM or PDF by its first bytes: no other type is stored`);
  const { head, branch } = pushedHead(git);
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const folder = `evidence/proofs/${n}/${head}`;
  const object = `${folder}/${sha256}.${type.ext}`;
  const row = { pr: n, head, sha256, recorded_at: now().toISOString(), kind: type.kind, caption: words, object, url: linkOf(store, object), bytes: bytes.length, content_type: type.type, source: 'car-proof', ...carColumn(carIssueOf({ branch })) };
  if (dryRun) return { row, stored: false };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-proof-'));
  try {
    fs.writeFileSync(path.join(dir, `${sha256}.${type.ext}`), bytes);
    await put(dir, store, folder, store.startsWith(FOLDER) ? {} : { token: token() });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const written = await write({ car_proofs: [row] });
  if (!written.ok || written.skipped) throw new Error(`${row.url} is stored, but its car_proofs row was not written (${written.skipped ? 'RT_QUALITY_OFF=1' : written.error}): run the same command again, which writes the same key`);
  return { row, stored: true };
}

async function main() {
  const { values: a } = parseArgs({ options: { pr: { type: 'string' }, file: { type: 'string' }, caption: { type: 'string' }, 'dry-run': { type: 'boolean', default: false } } });
  if (!a.file) throw refused('--file is required: node rational-trains/ci/car-proof.mjs --pr <n> --file <path> --caption "<words>" [--dry-run]');
  const { row, stored } = await carProof({ pr: a.pr, file: a.file, caption: a.caption, dryRun: a['dry-run'] });
  console.log(`${stored ? 'PROOF' : 'PLAN '} ${row.kind} of PR #${row.pr} at ${row.head.slice(0, 7)}: ${row.url} (sha256 ${row.sha256.slice(0, 12)}, ${row.bytes} bytes)${stored ? '' : ': --dry-run, nothing stored or written'}`);
}

if (isMain(import.meta.url)) {
  main().catch((error) => {
    console.error(`car-proof: ${error instanceof Error ? error.message : error}`);
    process.exitCode = error?.refused ? 2 : 1;
  });
}
