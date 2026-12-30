#!/usr/bin/env node
// node rational-trains/train/usage.mjs [--account <name> | --best]   the 5-hour and weekly windows for gate.sh, which
// decides from the lines: this script never exits non-zero on a failed read. The token is never printed, and only a
// local GATE_USAGE_URL is taken, so it is never sent anywhere else.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { LoginError, oauthToken, runSecurity } from '../lib/claude-login.mjs';
import { readSwitch } from '../lib/env-names.mjs';
import { stateRoot } from '../lib/files.mjs';
import { changeState, readState, stateDbFile } from '../lib/state-db.mjs';
import { API_KEY, claudeAccess, claudeAccountList, ConfigError, loadSettings } from '../lib/settings.mjs';
import { isMain } from '../lib/main.mjs';

export const DEFAULT_URL = 'https://api.anthropic.com/api/oauth/usage';
const FRESH_S = 60;
const STALE_S = 600;
const ROOM = 10;
const RETRIES = 2;
const RETRY_AFTER_MAX_S = 5;
const TIMEOUT_MS = 20_000;

/** Only a local stand-in, so the OAuth token is never sent anywhere else. */
export const usageUrl = (env) => (env.GATE_USAGE_URL && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(env.GATE_USAGE_URL) ? env.GATE_USAGE_URL : DEFAULT_URL);
/** Shared by every deployment on purpose: the windows are the one subscription's. */
export const cacheFile = (env) => env.GATE_USAGE_CACHE || path.join(stateRoot(env.HOME || os.homedir()), 'usage-cache.json');

/** @typedef {{ name: string, dir: string }} Account */

const DEFAULT_ACCOUNT = 'main';
/** @param {NodeJS.ProcessEnv} env @returns {Account} */
export const defaultAccount = (env) => ({ name: DEFAULT_ACCOUNT, dir: path.join(env.HOME || os.homedir(), '.claude') });
/** @param {string} dir @param {NodeJS.ProcessEnv} env */
export const inHome = (dir, env) => path.resolve(dir === '~' || dir.startsWith('~/') ? path.join(env.HOME || os.homedir(), dir.slice(1)) : dir);

/** Throws the loader's ConfigError: the caller never reads another account in its place. @param {NodeJS.ProcessEnv} env @returns {Account[]} */
export function accountsOf(env) {
  const list = claudeAccountList(loadSettings({ env }).get('claudeAccounts'));
  return list ? list.map((a) => ({ name: a.name, dir: inHome(a.dir, env) })) : [defaultAccount(env)];
}

/**
 * Claude Code's own default, the home's ~/.claude; else `main`; else the first listed.
 * @param {Account[]} accounts
 * @param {NodeJS.ProcessEnv} env
 * @returns {Account}
 */
export const unsetAccount = (accounts, env) => accounts.find((a) => path.resolve(a.dir) === path.resolve(defaultAccount(env).dir)) ?? accounts.find((a) => a.name === DEFAULT_ACCOUNT) ?? accounts[0];

/**
 * Throws for a name RT_CLAUDE_ACCOUNTS does not list.
 * @param {Account[]} accounts
 * @param {{ asked?: string | null, configDir?: string | null, env?: NodeJS.ProcessEnv }} [o]
 * @returns {Account & { how: string }}
 */
export function pickAccount(accounts, { asked = null, configDir = null, env = {} } = {}) {
  const names = accounts.map((a) => a.name).join(', ');
  if (asked != null) {
    const a = accounts.find((x) => x.name === asked);
    if (!a) throw new Error(`no account ${JSON.stringify(String(asked).slice(0, 40))} in RT_CLAUDE_ACCOUNTS (${names})`);
    return { ...a, how: '--account' };
  }
  const fallback = unsetAccount(accounts, env);
  const own = configDir?.trim() ? accounts.find((a) => a.dir === inHome(configDir.trim(), env)) : null;
  if (own) return { ...own, how: 'CLAUDE_CONFIG_DIR' };
  return { ...fallback, how: configDir?.trim() ? `CLAUDE_CONFIG_DIR ${configDir.trim().slice(0, 200)} is no account's folder: the default` : 'the default' };
}

/** One account's line is the same whatever CLAUDE_CONFIG_DIR says. @param {Account & { how: string }} account @param {Account[]} accounts */
const accountLine = (account, accounts) => (accounts.length > 1 ? `account: ${account.name} (${account.how}; accounts: ${accounts.map((a) => a.name).join(', ')})` : `account: ${account.name}`);

const num = (x) => {
  const v = typeof x === 'number' ? x : typeof x === 'string' && x.trim() !== '' ? Number(x) : NaN;
  return Number.isFinite(v) ? v : null;
};

/**
 * Without gate.sh's values, the loader's: never a 0 that would let any stale reading stand; null when it refuses.
 * @param {NodeJS.ProcessEnv} env
 * @returns {{ reserve: number, weeklyReserve: number } | null}
 */
function reservesNow(env) {
  const reserve = num(env.GATE_RESERVE_NOW);
  const weeklyReserve = num(env.GATE_WEEKLY_RESERVE_NOW);
  if (reserve != null || weeklyReserve != null) return { reserve: reserve ?? 0, weeklyReserve: weeklyReserve ?? 0 };
  try {
    const s = loadSettings({ env });
    return { reserve: num(s.get('gateReserve')) ?? 0, weeklyReserve: num(s.get('gateWeeklyReserve')) ?? 0 };
  } catch (error) {
    if (error instanceof ConfigError) return null;
    throw error;
  }
}

const NONE = 'none on this plan';
const WINDOWS = ['five_hour', 'seven_day'];
/** @param {any} w */
const readable = (w) => num(w?.left) != null || w?.none === true;

/** Unrounded: 14.96 must not read as 15. A window the answer leaves out or nulls is the plan's: neither 0 nor 100. */
function windowOf(d, key) {
  const w = d?.[key];
  if (w == null) return { left: null, none: true };
  // The weekly limit missing is unreadable, never 100% left.
  const used = num(key === 'seven_day' ? w.utilization : w.utilization === undefined ? 100 : w.utilization);
  if (used == null) throw Object.assign(new Error('no utilization'), { name: key === 'seven_day' ? 'KeyError' : 'TypeError' });
  return { left: 100 - used, resets_at: w.resets_at ?? '?' };
}

/** Twelve significant digits, written out: no float noise, no exponent form the gate takes for unreadable. */
export function figure(x) {
  const v = Number(Number(x).toPrecision(12));
  const s = String(v);
  return /e/i.test(s) ? v.toFixed(20).replace(/0+$/, '').replace(/\.$/, '') : s;
}

/** A figure is what is left, and its line says so (#1848); gate.sh reads `<N>% left, resets <when>` back. */
export function linesOf(c, note) {
  const out = WINDOWS.map((key) => {
    const w = c?.[key] ?? {};
    const left = num(w.left);
    return left != null ? `${figure(left)}% left, resets ${w.resets_at ?? '?'}` : w.none === true ? NONE : `? ${w.why ?? 'missing'}`;
  });
  return [...out, note ?? ''];
}

const cacheWhole = (file) => {
  try {
    const whole = JSON.parse(fs.readFileSync(file, 'utf8'));
    return whole && typeof whole === 'object' && !Array.isArray(whole) ? whole : {};
  } catch {
    return {};
  }
};

/**
 * Keyed by folder, never by name: every deployment shares the file. Null for the home's ~/.claude, the top level.
 * @param {Account} account
 * @param {NodeJS.ProcessEnv} env
 * @returns {string | null}
 */
export const cacheKey = (account, env) => (path.resolve(account.dir) === path.resolve(defaultAccount(env).dir) ? null : path.resolve(account.dir));

/** Null for none, broken, or from the future. */
const pick = (whole, now, key) => {
  const c = key == null ? whole : whole.accounts?.[key];
  const age = now / 1000 - Number(c?.read_at);
  return c && typeof c === 'object' && Number.isFinite(age) && age >= -5 ? { c, age } : null;
};

const merged = (whole, c, key) => {
  const others = whole.accounts && typeof whole.accounts === 'object' && !Array.isArray(whole.accounts) ? whole.accounts : null;
  return key == null ? { ...c, ...(others ? { accounts: others } : {}) } : { ...whole, accounts: { ...others, [key]: c } };
};

export function readCache(file, now = Date.now(), key = null) {
  return pick(cacheWhole(file), now, key);
}

/** By a rename, so no reader sees half a file. */
export function writeCache(file, c, key = null) {
  const dir = path.dirname(file);
  const tmp = path.join(dir, `.usage-cache.${process.pid}.${Math.random().toString(36).slice(2)}`);
  try {
    const next = merged(cacheWhole(file), c, key);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(next));
    fs.renameSync(tmp, file);
  } catch {
    fs.rmSync(tmp, { force: true });
  }
}

export const CACHE_ROW = 'usage-cache';
const WRITER = 'train/usage.mjs';
const objectOr = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

const newer = (a, b) => (a && (!b || a.age <= b.age) ? a : b);

/**
 * The row usage-cache in state.db and usage-cache.json, both written, the newer read: a deployment under files shares
 * the reading (rt#365). An unreadable state.db leaves the file.
 * @param {string} db @param {string} json
 */
export function sqliteCache(db, json) {
  const where = { file: db, writer: WRITER };
  const imported = (cur) => (cur === undefined ? cacheWhole(json) : objectOr(cur));
  return {
    read(now = Date.now(), key = null) {
      let row = null;
      try {
        row = pick(objectOr(readState(CACHE_ROW, where)), now, key);
      } catch {
        row = null;
      }
      return newer(row, readCache(json, now, key));
    },
    write(c, key = null) {
      try {
        changeState(CACHE_ROW, (cur) => merged(imported(cur), c, key), where);
      } catch {
        // As a failed rename: the file's reading stands.
      }
      writeCache(json, c, key);
    },
  };
}

/** GATE_USAGE_CACHE, a test's file, keeps the file whatever RT_STATE_STORE says. @param {NodeJS.ProcessEnv} env */
export function cacheStore(env) {
  const json = cacheFile(env);
  if (env.GATE_USAGE_CACHE || loadSettings({ env }).get('stateStore') !== 'sqlite') return { read: (now = Date.now(), key = null) => readCache(json, now, key), write: (c, key = null) => writeCache(json, c, key) };
  return sqliteCache(stateDbFile(env.HOME || os.homedir()), json);
}

/** Seconds or an HTTP-date, between 0 and 5; 2 when it reads as neither. */
export function retryAfterS(header, nowMs = Date.now()) {
  const given = header == null ? '' : String(header).trim();
  const seconds = num(given);
  const at = seconds == null && /[a-z]/i.test(given) ? Date.parse(given) : NaN;
  const after = seconds ?? (Number.isFinite(at) ? (at - nowMs) / 1000 : null);
  return after == null ? 2 : Math.min(RETRY_AFTER_MAX_S, Math.max(0, after));
}

const fresh = (r) => r && r.age < FRESH_S && readable(r.c?.five_hour);
const errorName = (e) => (e instanceof LoginError ? e.message : e?.code === 'ENOENT' ? 'FileNotFoundError' : e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'TimeoutError' : e?.cause?.code ? `URLError ${e.cause.code}` : e?.name || 'Error');

/** `journal` is called once for a run that asked the endpoint; whatever it does, the lines are the same. */
export async function readUsage({ env = process.env, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), fetchImpl = fetch, journal = null, account = defaultAccount(env), run = runSecurity, store = cacheStore(env) } = {}) {
  const own = account.name;
  const slot = cacheKey(account, env);
  let kept = store.read(now(), slot);
  if (fresh(kept)) return linesOf(kept.c, `read ${Math.max(0, Math.floor(kept.age))} s ago`);

  const startedMs = now();
  let tries = 0;
  let why = null;
  let d = null;
  const done = (lines, from, reading, ageS) => {
    if (journal) {
      try {
        journal({ startedMs, endedMs: now(), tries, error: why, from, reading, ageS, account: own });
      } catch {
        // The record never changes the read.
      }
    }
    return lines;
  };
  try {
    const token = oauthToken(account, { run, env });
    for (let attempt = 0; attempt <= RETRIES; attempt += 1) {
      tries += 1;
      const res = await fetchImpl(usageUrl(env), { headers: { Authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (res.ok) {
        // A 200 whose body is no object is no reading, and says so.
        const body = await res.json();
        // Neither window an object is no reading either: both would read as none on this plan.
        if (body && typeof body === 'object' && WINDOWS.some((k) => body[k] && typeof body[k] === 'object')) d = body;
        else why = `HTTP ${res.status} with no reading (${body === null ? 'null' : typeof body === 'object' ? 'no window' : typeof body})`;
        break;
      }
      await res.body?.cancel().catch(() => {});
      why = attempt === RETRIES ? `HTTPError ${res.status}, ${RETRIES + 1} tries` : `HTTPError ${res.status}`;
      if (attempt === RETRIES) break;
      await sleep(retryAfterS(res.headers.get('retry-after'), now()) * 1000);
    }
  } catch (e) {
    why = errorName(e);
  }

  if (d != null) {
    const at = now() / 1000;
    const out = { read_at: at, read_at_iso: new Date(at * 1000).toISOString().replace(/\.\d+Z$/, 'Z') };
    for (const key of WINDOWS) {
      try {
        out[key] = windowOf(d, key);
      } catch (e) {
        out[key] = { left: null, why: e.name };
      }
    }
    if (readable(out.five_hour)) store.write(out, slot);
    return done(linesOf(out, ''), 'live', out, 0);
  }

  // Another caller may have read it meanwhile: a reading under a minute old is used as it is.
  kept = store.read(now(), slot);
  if (fresh(kept)) return done(linesOf(kept.c, `read ${Math.max(0, Math.floor(kept.age))} s ago`), 'shared', kept.c, kept.age);
  if (kept && kept.age < STALE_S) {
    const reserves = reservesNow(env);
    if (!reserves) return done([`? ${why}`, `? ${why}`, ''], 'unreadable', null, null);
    const { reserve, weeklyReserve } = reserves;
    const room = (w, r) => w?.none === true || (num(w?.left) != null && num(w.left) >= r + ROOM);
    if (room(kept.c?.five_hour, reserve) && (weeklyReserve === 0 || room(kept.c?.seven_day, weeklyReserve))) return done(linesOf(kept.c, `from the cache, ${Math.floor(kept.age / 60)} min old: the endpoint said ${why}`), 'stale', kept.c, kept.age);
  }
  return done([`? ${why}`, `? ${why}`, ''], 'unreadable', null, null);
}

const issueOf = (v) => {
  const n = num(v);
  return n != null && Number.isInteger(n) && n > 0 ? n : null;
};
/** Epoch milliseconds, unlike render.mjs's isoOf, which reads BigQuery's seconds. */
const msIso = (v) => {
  if (v == null || v === '' || v === '?') return null;
  const ms = typeof v === 'number' ? v : Date.parse(String(v));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};
const textOf = (v, max) => (v == null || String(v).trim() === '' ? null : String(v).trim().slice(0, max));

/** Named fields only: nothing of the credentials file is in reach, so the token cannot be written. */
export function usageRow(fact, { env = process.env, hostname = os.hostname(), pid = process.pid } = {}) {
  const recordedAt = msIso(fact.endedMs) ?? new Date().toISOString();
  const c = fact.reading ?? null;
  const windowOf = (key) => {
    const left = num(c?.[key]?.left);
    return [left, left == null ? null : msIso(c?.[key]?.resets_at)];
  };
  const [five, fiveResets] = windowOf('five_hour');
  const [week, weekResets] = windowOf('seven_day');
  const readAt = num(c?.read_at);
  const age = num(fact.ageS);
  const took = num(fact.endedMs) != null && num(fact.startedMs) != null ? fact.endedMs - fact.startedMs : null;
  return {
    read_id: `${recordedAt}:${hostname}:${pid}`,
    recorded_at: recordedAt,
    started_at: msIso(fact.startedMs),
    source: textOf(env.GATE_USAGE_SOURCE, 40) ?? 'hand',
    train_issue: issueOf(env.GATE_USAGE_TRAIN),
    car_issue: issueOf(env.GATE_USAGE_CAR),
    lane: textOf(env.GATE_USAGE_LANE, 20),
    account: textOf(fact.account, 40),
    usage_from: ['live', 'shared', 'stale', 'unreadable'].includes(fact.from) ? fact.from : 'unreadable',
    reading_at: readAt == null ? null : msIso(readAt * 1000),
    usage_age_s: age == null ? null : Math.max(0, Math.floor(age)),
    five_hour_left_pct: five,
    five_hour_resets_at: fiveResets,
    weekly_left_pct: week,
    weekly_resets_at: weekResets,
    tries: Number.isInteger(fact.tries) ? fact.tries : null,
    error: textOf(fact.error, 100),
    duration_ms: took == null ? null : Math.max(0, Math.round(took)),
  };
}

/** Detached, never waited for; never throws. */
export function journalOf(env = process.env, { spawnImpl = spawn, hostname = os.hostname(), pid = process.pid, stderrTTY = Boolean(process.stderr.isTTY) } = {}) {
  return (fact) => {
    try {
      const row = usageRow(fact, { env, hostname, pid });
      if (env.GATE_USAGE_ROWS_FILE) {
        fs.appendFileSync(env.GATE_USAGE_ROWS_FILE, `${JSON.stringify(row)}\n`);
        return;
      }
      if (readSwitch('QUALITY_OFF', env) === '1' || usageUrl(env) !== DEFAULT_URL) return;
      const child = spawnImpl(process.execPath, [fileURLToPath(import.meta.url), '--record', JSON.stringify(row)], { detached: true, stdio: ['ignore', 'ignore', stderrTTY ? 'inherit' : 'ignore'], env });
      child.on?.('error', () => {});
      child.unref?.();
    } catch {
      // A read is never held up or changed by its record.
    }
  };
}

/** Never throws; resolves to 0 always. */
export async function recordRow(json, { env = process.env, write = null, warn = (line) => process.stderr.write(`${line}\n`) } = {}) {
  const say = (why) => warn(`== usage_reads: not written (${String(why).split('\n')[0].slice(0, 200)}); the reading stands`);
  try {
    const row = JSON.parse(json);
    const send = write ?? (await import('../quality/record.mjs')).record;
    let r = await send({ usage_reads: [row] }, { env, warn: () => true });
    // A table not set up for it refuses the account column: the row goes once more without it.
    if (!r?.ok && /no such field/i.test(String(r?.error ?? '')) && 'account' in row) {
      const { account: _late, ...older } = row;
      r = await send({ usage_reads: [older] }, { env, warn: () => true });
      if (r?.ok) warn('== usage_reads: written without account (bash rational-trains/quality/setup.sh --tables adds it)');
    }
    if (!r?.ok) say(r?.error ?? 'no reason given');
  } catch (error) {
    say(error?.message ?? error);
  }
  return 0;
}

/** Infinity for a window the plan does not have: it holds no account back. @param {string | undefined} line */
const leftOf = (line) => (/^-?\d/.test(line ?? '') ? num(String(line).split(/%? /)[0]) : line === NONE ? Infinity : null);

/**
 * Of the accounts with both windows at or above their reserves, the most weekly window left; the first listed wins a tie.
 * @param {Account[]} accounts
 * @param {{ env?: NodeJS.ProcessEnv, read?: (a: Account) => Promise<string[]> }} [o]
 * @returns {Promise<string[]>}
 */
export async function bestAccount(accounts, { env = process.env, read = (a) => readUsage({ env, account: a, journal: journalOf(env) }) } = {}) {
  const reserves = reservesNow(env);
  if (!reserves) return ['? the reserves could not be read through the settings loader'];
  const { reserve, weeklyReserve } = reserves;
  const each = [];
  for (const a of accounts) {
    const lines = await read(a);
    each.push({ name: a.name, five: leftOf(lines[0]), week: leftOf(lines[1]) });
  }
  const room = (x) => (x.week == null ? -Infinity : x.week - weeklyReserve);
  const fit = each.filter((x) => x.five != null && x.five >= reserve && (weeklyReserve === 0 || (x.week != null && x.week >= weeklyReserve)));
  const best = fit.reduce((b, x) => (b == null || room(x) > room(b) ? x : b), null);
  const said = (v) => (v == null ? '? left' : v === Infinity ? NONE : `${figure(v)}% left`);
  return [best ? best.name : `? no account has room (reserves: 5-hour ${reserve}%, weekly ${weeklyReserve}%)`, ...each.map((x) => `${x.name}: 5-hour ${said(x.five)}, weekly ${said(x.week)}`)];
}

/**
 * An account that cannot be named reads nothing and says why on all four.
 * @param {string[]} argv
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<string[]>}
 */
export async function cli(argv, env = process.env) {
  const at = argv.findIndex((a) => a === '--account' || a.startsWith('--account='));
  const asked = at < 0 ? null : argv[at] === '--account' ? (argv[at + 1] ?? '') : argv[at].slice('--account='.length);
  let accounts;
  let account;
  let store;
  try {
    if (claudeAccess(loadSettings({ env })) === API_KEY) return argv.includes('--best') ? [API_KEY] : [NONE, NONE, 'API key: no usage window', `account: ${API_KEY}`];
    accounts = accountsOf(env);
    account = pickAccount(accounts, { asked, configDir: env.CLAUDE_CONFIG_DIR ?? null, env });
    store = cacheStore(env);
  } catch (e) {
    const why = String(e?.message ?? e).split('\n')[0].slice(0, 300);
    return [`? ${why}`, `? ${why}`, '', `account: ? ${why}`];
  }
  if (argv.includes('--best')) return bestAccount(accounts, { env, read: (a) => readUsage({ env, account: a, journal: journalOf(env), store }) });
  return [...(await readUsage({ env, account, journal: journalOf(env), store })), accountLine(account, accounts)];
}

if (isMain(import.meta.url)) {
  if (process.argv[2] === '--record') {
    recordRow(process.argv[3] ?? '').then((code) => (process.exitCode = code));
  } else {
    cli(process.argv.slice(2))
      .then((lines) => process.stdout.write(`${lines.join('\n')}\n`))
      .catch((e) => process.stdout.write(`? ${errorName(e)}\n? ${errorName(e)}\n\n`));
  }
}
