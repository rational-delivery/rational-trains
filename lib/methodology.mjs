#!/usr/bin/env node
// @ts-check
// node rational-trains/lib/methodology.mjs: prints the review method's version and its files' fingerprint now;
// exit 1 when they are not the pinned ones (a method file changed: take the next version, or pin the new fingerprint).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { isMainModule } from './settings.mjs';
import { systemRoot } from './system-root.mjs';

// The method a review's numbers depend on: the shared prompt, its assembly, the quote gate and the skill's triage section. #44
export const METHOD_FILES = Object.freeze(['prompts/review', 'cloud-reviewer/lib/prompt.mjs', 'cloud-reviewer/lib/check-quotes.mjs']);
export const TRIAGE = Object.freeze({ file: 'skills/train-review/SKILL.md', from: '## 3. Triage', to: '\n## ' });

// A changed method takes the next version; a change that leaves the method as it was pins the new fingerprint alone. #44
export const METHODOLOGY_VERSION = '5';
export const METHOD_FINGERPRINT = 'bfbc587a7f5a941d';
// #1574: the verdicts from a session that did not write the car; #1575: a last round's fix verified at the head; #2164: a real P2's kind; #2606: a test that waits on time or writes into the tree is a P2. A run at an earlier pinned fingerprint keeps its version.
const EARLIER = new Map([['31dd544064f0db09', '1'], ['f06400261efa9b4e', '2'], ['075c914430340682', '3'], ['804afb79582f425c', '3'], ['0b8a2bf3dae7fbda', '4']]);
/** @param {string} fingerprint */
const versionOf = (fingerprint) => (fingerprint === METHOD_FINGERPRINT ? METHODOLOGY_VERSION : (EARLIER.get(fingerprint) ?? null));

const MISSING = '\0missing';

/** @param {string} file @returns {string} */
const textOf = (file) => {
  try {
    return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  } catch {
    return MISSING;
  }
};

/** @typedef {{ list: (name: string) => string[] | null, text: (name: string) => string }} MethodSource  a folder's names (null: not a folder), a file's text */

/** @param {string} root @returns {MethodSource} */
const onDisk = (root) => ({
  list: (name) => {
    const at = path.join(root, name);
    return fs.statSync(at, { throwIfNoEntry: false })?.isDirectory() ? fs.readdirSync(at) : null;
  },
  text: (name) => textOf(path.join(root, name)),
});

/** @param {string} [root] @param {MethodSource} [source] @param {MethodSource} [triage] the triage section's source @returns {[string, string][]} each method file's name and its text */
export function methodTexts(root = systemRoot(), source = onDisk(root), triage = source) {
  /** @type {[string, string][]} */
  const out = [];
  for (const name of METHOD_FILES) {
    const inside = source.list(name)?.sort();
    if (!inside) out.push([name, source.text(name)]);
    else for (const f of inside) out.push([`${name}/${f}`, source.text(`${name}/${f}`)]);
  }
  const skill = triage.text(TRIAGE.file);
  const start = skill.indexOf(TRIAGE.from);
  const end = start < 0 ? -1 : skill.indexOf(TRIAGE.to, start + 1);
  out.push([`${TRIAGE.file}#triage`, start < 0 ? MISSING : skill.slice(start, end < 0 ? undefined : end)]);
  return out;
}

/** @param {[string, string][]} texts @returns {string} */
const fingerprintOf = (texts) => {
  const hash = createHash('sha256');
  for (const [name, text] of texts) hash.update(`${name}\0${text}\0`);
  return hash.digest('hex').slice(0, 16);
};

/** @param {string} [root] @returns {string} */
export function methodFingerprint(root = systemRoot()) {
  return fingerprintOf(methodTexts(root));
}

const COMMIT = /^[0-9a-f]{7,40}$/;

/** The system's files as a commit of its repository holds them; null when that is not a commit there. @param {string} commit @param {string} root @returns {MethodSource | null} */
function atCommit(commit, root) {
  if (!COMMIT.test(commit)) return null;
  /** @param {...string} args */
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 });
  let prefix;
  try {
    git('cat-file', '-e', `${commit}^{commit}`);
    prefix = git('rev-parse', '--show-prefix').trim();
  } catch {
    return null;
  }
  return {
    list: (name) => {
      try {
        return git('ls-tree', '-z', `${commit}:${prefix}${name}`).split('\0').filter(Boolean).map((line) => line.slice(line.indexOf('\t') + 1));
      } catch {
        return null;
      }
    },
    text: (name) => {
      try {
        return git('cat-file', 'blob', `${commit}:${prefix}${name}`).replace(/\r\n/g, '\n');
      } catch {
        return MISSING;
      }
    },
  };
}

/**
 * The version a run followed when its reviewer ran from `commit` and its triage by `triageCommit` (#798): null when
 * either is not a commit here or the method there is not the pinned one, never a guess.
 * @param {string} commit @param {string} triageCommit @param {string} [root]
 * @returns {string | null}
 */
export function methodologyVersionAt(commit, triageCommit, root = systemRoot()) {
  const method = atCommit(commit, root);
  const triage = atCommit(triageCommit, root);
  if (!method || !triage) return null;
  return versionOf(fingerprintOf(methodTexts(root, method, triage)));
}

/** The version this checkout reviews by, or null when its method files are not the pinned ones: never a guess. @param {string} [root] @returns {string | null} */
export function methodologyVersion(root = systemRoot()) {
  try {
    return methodFingerprint(root) === METHOD_FINGERPRINT ? METHODOLOGY_VERSION : null;
  } catch {
    return null;
  }
}

if (isMainModule(import.meta.url)) {
  const now = methodFingerprint();
  const same = now === METHOD_FINGERPRINT;
  process.stdout.write(`methodology ${METHODOLOGY_VERSION}, fingerprint ${now}${same ? '' : ` (pinned ${METHOD_FINGERPRINT}: the method's files changed)`}\n`);
  process.exitCode = same ? 0 : 1;
}
