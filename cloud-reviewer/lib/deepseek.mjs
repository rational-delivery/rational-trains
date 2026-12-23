// The key: DEEPSEEK_API_KEY through the settings loader, else its key file (said once); never an argument, a log line
// or a file. Settings are read when first used, never at import: the Gemini image loads this module.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { looksBinary } from './diff.mjs';
import { scrub } from './scrub.mjs';
import { git, reviewsDir } from './pr-checkout.mjs';
import { loader, reviewerSetting } from './reviewer-settings.mjs';
import { isPeak, priceOf, readLocal } from '../../quality/rates/index.mjs';

export { isPeak };

export const BILLING = 'platform key';

/**
 * @typedef {{ field: string, keyFile: string, ratesFile: string, effort: string, login: string, inSettings: boolean }} Provider
 * @type {Readonly<Record<string, Readonly<Provider>>>}
 */
export const PROVIDERS = Object.freeze({
  deepseek: Object.freeze({ field: 'DEEPSEEK_API_KEY', keyFile: 'RT_DEEPSEEK_KEY_FILE', ratesFile: 'RT_DEEPSEEK_RATES_FILE', effort: 'RT_DEEPSEEK_EFFORT', login: 'deepseek-login', inSettings: true }),
  kimi: Object.freeze({ field: 'KIMI_API_KEY', keyFile: 'RT_KIMI_KEY_FILE', ratesFile: 'RT_KIMI_RATES_FILE', effort: 'RT_KIMI_EFFORT', login: 'kimi-login', inSettings: false }),
});
/** @param {string} name */
const providerOf = (name) => {
  if (!Object.hasOwn(PROVIDERS, name)) throw new Error(`no such provider: ${name}`);
  return PROVIDERS[name];
};
/** @param {string} [provider] */
export const notLoggedIn = (provider = 'deepseek') => `not logged in: run ${providerOf(provider).login}`;
export const NOT_LOGGED_IN = notLoggedIn();

/** @param {string} [provider] */
export const effortDefault = (provider = 'deepseek') => reviewerSetting(providerOf(provider).effort);
/** @param {string} variable */
const fileOf = (variable) => {
  const value = reviewerSetting(variable);
  return value.startsWith('~/') ? path.join(os.homedir(), value.slice(2)) : value;
};
/** @param {string} [provider] */
export const authFile = (provider = 'deepseek') => fileOf(providerOf(provider).keyFile);
/** @param {string} [provider] */
export const ratesFile = (provider = 'deepseek') => fileOf(providerOf(provider).ratesFile);
/**
 * The rates file as its setting names it: `~/` kept, so a note that is posted shows no home folder.
 * @param {string} [provider]
 */
export const ratesShown = (provider = 'deepseek') => reviewerSetting(providerOf(provider).ratesFile);

export class LoginError extends Error {}

let saidOldPlace = false;

/** @param {{ provider?: string, file?: string, settings?: typeof loader, oldPlace?: () => string, say?: (line: string) => void }} [options] */
export function readKey({ provider = 'deepseek', file, settings = loader, oldPlace = () => authFile(provider), say = (line) => process.stderr.write(`${line}\n`) } = {}) {
  const p = providerOf(provider);
  if (file) return readKeyFile(file, provider);
  if (!p.inSettings) return readKeyFile(oldPlace(), provider);
  let own = null;
  try {
    own = settings ? settings.get(p.field) : process.env[p.field]?.trim() || null;
  } catch (error) {
    throw new LoginError(`the settings could not be read: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (own) return own;
  const key = readKeyFile(oldPlace(), provider);
  if (!saidOldPlace) {
    saidOldPlace = true;
    say('deepseek: the key came from RT_DEEPSEEK_KEY_FILE, its old place: DEEPSEEK_API_KEY in rational-trains.env is its home now (#1430).');
  }
  return key;
}

/** The parser's own message is never passed on: it quotes the file. @param {string} file @param {string} provider */
function readKeyFile(file, provider) {
  const { field, login } = providerOf(provider);
  const none = notLoggedIn(provider);
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    throw new LoginError(none);
  }
  if (!stat.isFile()) throw new LoginError(none);
  // The message can reach a PR's car report: the home folder reads as "~".
  const shown = file.startsWith(os.homedir() + path.sep) ? `~${file.slice(os.homedir().length)}` : file;
  if (stat.mode & 0o077) throw new LoginError(`${shown} is open to other users (mode ${(stat.mode & 0o777).toString(8)}): chmod 600 it, or run ${login} again`);
  let key;
  try {
    key = JSON.parse(fs.readFileSync(file, 'utf8'))?.[field];
  } catch {
    throw new LoginError(none);
  }
  if (typeof key !== 'string' || !/^\S{8,}$/.test(key)) throw new LoginError(none);
  return key;
}

export const cleanWith = (...secrets) => {
  const known = secrets.filter((s) => typeof s === 'string' && s.length >= 8);
  return (text) => scrub(known.reduce((s, secret) => s.split(secret).join('[redacted]'), String(text ?? '')));
};

/** The operator's own prices, which win over the catalog's for the models they name. @param {string} [file] */
export const readRates = (file = ratesFile()) => readLocal(file);

const num = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * No rate, no usage or no way to tell peak: null, never $0. Reasoning is billed inside the output.
 * @param {{ cached: number, cacheMiss: number, cacheWrite?: number, output: number } | null | undefined} usage a write is one of its misses
 * @param {string} model @param {object | null} rates the operator's file @param {string | number | Date} at
 */
export function costOf(usage, model, rates, at) {
  if (!usage || ![usage.cached, usage.cacheMiss, usage.output].every(num)) return null;
  const written = num(usage.cacheWrite) ? Math.min(usage.cacheWrite, usage.cacheMiss) : 0;
  const priced = priceOf({ input: usage.cacheMiss - written, cache_read: usage.cached, cache_write: { '5m': written }, output: usage.output }, model, at, { local: rates });
  return 'window' in priced ? { usd: Math.round(priced.usd * 1000) / 1000, window: priced.window } : null;
}

export { estimateTokens } from './tokens.mjs';

// The prompt's boundary keeps every reviewer out of skill files, so none is handed them.
export const SKILL_FILES = /^(?:\.claude\/skills\/|rational-trains\/skills\/|\.agents\/|agents\/)/;

// Sent only when tracked at the head, not a skill file, regular (never a symlink), inside the checkout, and text.
export function collectFiles({ root, changed, tracked }) {
  const known = new Set(tracked);
  let realRoot;
  try {
    realRoot = fs.realpathSync(root);
  } catch {
    realRoot = path.resolve(root);
  }
  const files = [];
  const notSent = [];
  for (const rel of changed) {
    const no = (why) => notSent.push({ path: String(rel), why });
    const parts = String(rel).split('/');
    if (!rel || typeof rel !== 'string' || path.isAbsolute(rel) || rel.includes('\0') || parts.some((p) => p === '..' || p === '.git')) {
      no('a path outside the checkout');
      continue;
    }
    if (!known.has(rel)) {
      no('not a tracked file at this commit: deleted by the change, or never tracked');
      continue;
    }
    if (SKILL_FILES.test(rel)) {
      no("another AI system's skill file: outside the review's boundary");
      continue;
    }
    const abs = path.join(root, rel);
    let st;
    try {
      st = fs.lstatSync(abs);
    } catch {
      no('not in the checkout');
      continue;
    }
    if (st.isSymbolicLink()) {
      no('a symbolic link: never followed');
      continue;
    }
    if (!st.isFile()) {
      no('not a regular file');
      continue;
    }
    let real;
    try {
      real = fs.realpathSync(abs);
    } catch {
      no('unreadable');
      continue;
    }
    if (!real.startsWith(realRoot + path.sep)) {
      no('a path outside the checkout');
      continue;
    }
    let buf;
    try {
      buf = fs.readFileSync(real);
    } catch (error) {
      no(`unreadable (${error.code ?? 'error'})`);
      continue;
    }
    const raw = buf.toString('utf8');
    if (buf.includes(0) || looksBinary(raw)) {
      no('binary');
      continue;
    }
    files.push({ path: rel, text: scrub(raw) });
  }
  return { files, notSent };
}

const gitText = (cwd, args) => execFileSync('git', ['--literal-pathspecs', '-c', 'core.quotePath=false', ...args], { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

export const changedNames = (cwd, base, head) => gitText(cwd, ['diff', '-z', '--name-only', '--end-of-options', base, head]).split('\0').filter(Boolean);

export function retryWait(header, attempt, now = Date.now()) {
  const s = Number(header);
  let ms = Number.isFinite(s) && header !== null && header !== '' ? s * 1000 : NaN;
  if (!Number.isFinite(ms) && header) {
    const at = Date.parse(header);
    if (Number.isFinite(at)) ms = at - now;
  }
  if (!Number.isFinite(ms) || ms < 0) ms = 15_000 * attempt;
  return Math.min(ms, 60_000);
}

export function noteNoReview({ pr, out = null, gate, effort = effortDefault(), name = 'deepseek_agentic', fields = {} }) {
  let head = null;
  try {
    head = git(process.cwd(), 'rev-parse', 'HEAD');
  } catch {
    return null;
  }
  const dir = path.join(path.resolve(out ?? reviewsDir(), `${name}-${pr}`), `pr-${pr}`);
  fs.mkdirSync(dir, { recursive: true });
  const summary = { kind: 'deepseek-review', harness: 'agentic', model: null, effort, pr, head, gate, kept: [], dropped: [], stray: [], knownIssues: [], readable: 0, changedRead: 0, usage: null, costUsd: null, billing: BILLING, seconds: 0, startedAt: new Date().toISOString(), ...fields, out: dir };
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(summary, null, 2));
  return summary;
}

