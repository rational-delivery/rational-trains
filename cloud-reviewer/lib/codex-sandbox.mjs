#!/usr/bin/env node
// @ts-check
//   node rational-trains/cloud-reviewer/lib/codex-sandbox.mjs [--fresh]
// Codex's sandbox, probed before it is trusted (#2099): `codex exec -s read-only` reads a file here, or the refusal and its cure.
// --fresh probes again whatever the cache holds; exit 0 ok, 1 refused, 3 unknown.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { CODEX_MODEL, codexEnv, codexVersionOf, cureOf, filesRead, limitOf, readEvents, refusalOf, refusedLine, SHELL_POLICY, USERNS_SYSCTL } from '../codex-train.mjs';
import { reviewsDir } from '../../lib/reviewers.mjs';
import { isMain } from '../../lib/main.mjs';

// #2099: defined beside readEvents, so codex-train.mjs imports nothing from here (no import cycle).
export { BWRAP_PROFILE, CURE_RISK, cureLine, cureOf, refusalOf, refusedLine } from '../codex-train.mjs';

export const FALLBACK =
  "Until it is cured, a grill runs on a fresh Claude session at high effort, a Codex car review or close-out review fails with this cure while Sonnet's round and the other close-out reviewers stand, a Codex developer lane is blocked, and a Codex test author is skipped for the next one in RT_TEST_AUTHORS.";

export const SANDBOX_FILE = 'codex-sandbox.json';
const PROBE_FILE = 'probe.txt';
const PROBE_MS = 120_000;
const KEEP_MS = Object.freeze({ ok: 7 * 86_400_000, refused: 60_000, unknown: 60_000 });

/**
 * @typedef {{ status: number | null, stdout: string, stderr: string, error?: NodeJS.ErrnoException }} Ran
 * @typedef {(cmd: string, args: string[], o?: { timeoutMs?: number }) => Ran} Run  the doctor's io.run
 * @typedef {{ state: 'ok' } | { state: 'refused', refusal: string } | { state: 'unknown', why: string }} Seen
 * @typedef {Seen & { version: string | null, checkedAt: string | null, cached: boolean, cure?: string, line?: string }} Verdict
 */

/** @type {Run} */
const spawnRun = (cmd, args, o = {}) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: o.timeoutMs ?? 30_000, maxBuffer: 16 << 20, stdio: ['ignore', 'pipe', 'pipe'] });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', ...(r.error ? { error: r.error } : {}) };
};

/** @param {string} file */
const readFile = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};

/** @param {string} why @returns {Seen} */
const unknown = (why) => ({ state: 'unknown', why });

/** @param {Ran} r @param {string} dir @param {string} nonce @returns {Seen} */
export function probeSeen(r, dir, nonce) {
  if (r.error) return unknown(r.error.code === 'ETIMEDOUT' ? `no answer in ${PROBE_MS / 1000} s` : `codex could not run (${r.error.code ?? r.error.message})`);
  if (limitOf(r.stdout)) return unknown("the plan's usage limit is reached");
  const refusal = refusalOf(r.stdout);
  if (refusal) return { state: 'refused', refusal };
  const ev = readEvents(r.stdout);
  const read = filesRead(ev.commands, [PROBE_FILE], dir).length > 0;
  if (read && ev.last.includes(nonce)) return { state: 'ok' };
  if (read) return unknown(`it read ${PROBE_FILE}, and its answer lacks the file's text`);
  if (r.status !== 0) return unknown(`codex exec exit ${r.status}${/log(?:ged)? ?in/i.test(r.stderr) ? ' (is it signed in? codex login)' : ''}`);
  return unknown(`it answered without reading ${PROBE_FILE}`);
}

/**
 * One short low-effort turn in a temporary git repository, its environment pinned by `env -i` and holding no key (#290).
 * @param {{ run?: Run, env?: Record<string, string | undefined>, nonce?: string, tmp?: string }} [o]
 * @returns {Seen}
 */
export function probe({ run = spawnRun, env = process.env, nonce = randomBytes(8).toString('hex'), tmp = os.tmpdir() } = {}) {
  const dir = fs.mkdtempSync(path.join(tmp, 'rt-codex-probe-'));
  try {
    fs.writeFileSync(path.join(dir, PROBE_FILE), `${nonce}\n`);
    run('git', ['init', '-q', dir]);
    const pinned = Object.entries(codexEnv('chatgpt', env)).map(([k, v]) => `${k}=${v}`);
    const prompt = `Run \`cat ${PROBE_FILE}\` and answer with its contents alone.`;
    const args = ['-i', ...pinned, 'codex', 'exec', '-s', 'read-only', '-C', dir, '--json', '-c', `model="${CODEX_MODEL}"`, '-c', 'model_reasoning_effort="low"', '-c', SHELL_POLICY, prompt];
    return probeSeen(run('env', args, { timeoutMs: PROBE_MS }), dir, nonce);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** @param {unknown} a @param {unknown} b */
const sameKey = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** @param {string | null} cache @returns {string} */
const cacheFile = (cache) => cache ?? path.join(reviewsDir(), SANDBOX_FILE);

/** @param {string | null} cache @param {object} key @param {number} now @returns {{ checkedAt: string, seen: Seen } | null} */
function kept(cache, key, now) {
  let had;
  try {
    had = JSON.parse(readFile(cacheFile(cache)) ?? 'null');
  } catch {
    return null;
  }
  const state = /** @type {keyof typeof KEEP_MS} */ (had?.seen?.state);
  if (!had || !sameKey(had.key, key) || !(state in KEEP_MS)) return null;
  const age = now - Date.parse(had.checkedAt);
  return age >= 0 && age < KEEP_MS[state] ? had : null;
}

/** @param {string | null} cache @param {object} record */
function keep(cache, record) {
  try {
    const file = cacheFile(cache);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
  } catch {
    // A cache that cannot be written probes again next time.
  }
}

/**
 * The last verdict for this codex-cli, kernel and sysctl value: `ok` kept 7 days, `refused` or `unknown` 60 seconds; `fresh` probes
 * again, `write: false` keeps nothing (the doctor), `probe` stands in the Codex call (a runner hands what it saw).
 * @param {{ run?: Run, read?: (file: string) => string | null, env?: Record<string, string | undefined>, kernel?: string, cache?: string | null, write?: boolean, fresh?: boolean, now?: number, probe?: () => Seen }} [o]
 * @returns {Verdict}
 */
export function sandboxVerdict(o = {}) {
  const s = { run: spawnRun, read: readFile, env: process.env, kernel: os.release(), cache: null, write: true, fresh: false, now: Date.now(), ...o };
  const said = s.run('codex', ['--version']);
  const version = said.status === 0 ? codexVersionOf(said.stdout) : null;
  if (!version) return { ...unknown('codex --version named no version (not installed, or not on this PATH)'), version: null, checkedAt: null, cached: false };
  const key = { codex: said.stdout.trim(), kernel: s.kernel, userns: s.read(USERNS_SYSCTL)?.trim() ?? null };
  const had = s.fresh ? null : kept(s.cache, key, s.now);
  const checkedAt = had?.checkedAt ?? new Date(s.now).toISOString();
  const seen = had?.seen ?? (s.probe ?? (() => probe({ run: s.run, env: s.env })))();
  if (!had && s.write) keep(s.cache, { key, checkedAt, seen });
  return { ...seen, ...cured(seen, s.read), version, checkedAt, cached: Boolean(had) };
}

/** @param {Seen} seen @param {(file: string) => string | null} read */
const cured = (seen, read) => (seen.state === 'refused' ? { cure: cureOf(seen.refusal, { read }), line: refusedLine(seen.refusal, { read }) } : {});

/** The deployment check's row (#2099). @param {Verdict} v @returns {{ ok: boolean, note: string, warn?: boolean }} */
export function sandboxRow(v) {
  if (v.state === 'ok') return { ok: true, note: `reads a file (codex-cli ${v.version}, checked ${String(v.checkedAt).slice(0, 10)})` };
  if (v.state === 'refused') return { ok: false, note: `refused: ${v.refusal}. ${v.cure}\nuntil then: ${FALLBACK}` };
  return { ok: true, warn: true, note: `unknown: ${v.why}` };
}

/** @param {Verdict} v */
function say(v) {
  if (v.state === 'ok') return `ok: codex exec -s read-only reads a file (codex-cli ${v.version}, checked ${v.checkedAt}${v.cached ? ', kept' : ''})`;
  if (v.state === 'refused') return `refused: ${v.refusal}\n${v.cure}\nuntil then: ${FALLBACK}`;
  return `unknown: ${v.why}`;
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({ options: { fresh: { type: 'boolean', default: false } } });
  const v = sandboxVerdict({ fresh: values.fresh });
  process.stdout.write(`${say(v)}\n`);
  process.exitCode = { ok: 0, refused: 1, unknown: 3 }[v.state];
}
