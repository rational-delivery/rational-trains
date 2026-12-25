#!/usr/bin/env node
// @ts-check
// node rational-trains/lib/gcloud.mjs --account   the account the system's gcloud runs as (RT_GCP_ACCOUNT), or an empty line
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { ConfigError, googleCloudOff, isMainModule, loadSettings } from './settings.mjs';
import { systemPrefix } from './system-root.mjs';

/** @typedef {{ env?: Record<string, string | undefined>, settings?: import('./settings.mjs').Settings }} Target */

export const SERVICE_ACCOUNT = /\.gserviceaccount\.com$/;

/** Where the wizard's cloud step writes the agent's key. @param {string} project @param {string} home */
export const agentKeyFile = (project, home) => path.join(home, '.config', 'gcloud', `claude-agent-${project}.json`);

/** The agent's project roles for the runtime calls the cloud step's other grants leave out, whatever RT_CAR_REVIEWERS says: a car's own line may name Gemini, and the market panel calls Vertex (#540). */
export const RUNTIME_ROLES = Object.freeze([
  { id: 'agent-run', role: 'roles/run.jobsExecutorWithOverrides', needs: ['run.jobs.runWithOverrides'], why: 'starts the Gemini review job with its brief, for any car that names Gemini' },
  { id: 'agent-run-reads', role: 'roles/run.viewer', needs: ['run.executions.get'], why: "reads the review job's execution, which its verdict waits on" },
  { id: 'agent-vertex', role: 'roles/aiplatform.user', needs: ['aiplatform.endpoints.predict'], why: 'calls Vertex for the one-request Gemini review and the market panel' },
  { id: 'agent-secrets', role: 'roles/secretmanager.viewer', needs: ['secretmanager.secrets.get'], why: "sees whether the Dependabot token's secret is there before a test build, never a value" },
]);

/** The project permissions the system's runtime calls need. */
export const RUNTIME_PERMISSIONS = Object.freeze(['bigquery.jobs.create', 'cloudbuild.builds.create', 'cloudbuild.builds.get', 'logging.logEntries.list', ...RUNTIME_ROLES.flatMap((r) => r.needs)]);

/** RT_GCP_ACCOUNT, or null: gcloud's active account. Unread with Google Cloud off. @param {Target} [t] */
export function gcloudAccount({ env = process.env, settings = loadSettings({ env }) } = {}) {
  return googleCloudOff(settings) ? null : settings.get('gcpAccount');
}

/** A gcloud child's environment: the account per process, never the operator's configuration (#523). @param {Target} [t] */
export function gcloudEnv({ env = process.env, settings = loadSettings({ env }) } = {}) {
  const account = gcloudAccount({ env, settings });
  return account ? { ...env, CLOUDSDK_CORE_ACCOUNT: account } : { ...env };
}

/** The command that signs `account` in and leaves the active account as it is. @param {string | null} account */
export function signInFix(account) {
  if (!account) return '`gcloud auth login <the account> --no-activate`, then RT_GCP_ACCOUNT=<that account> in rational-trains.env';
  if (!SERVICE_ACCOUNT.test(account)) return `\`gcloud auth login ${account} --no-activate\``;
  const project = /^claude-agent@([a-z][a-z0-9-]*)\.iam\.gserviceaccount\.com$/.exec(account)?.[1];
  return `\`gcloud auth login ${account} --cred-file=${project ? agentKeyFile(project, '~') : '<its key file>'} --no-activate\``;
}

/** #2258: in the machine's cache folder, never the state folder the image test runner mounts; one 0600 file per gcloud identity. */
const TOKEN_CACHE_DIR = 'rt-gcloud-tokens';

/** @param {NodeJS.ProcessEnv} env @param {string | null} deployment */
export const tokenCacheDir = (env, deployment) => path.join(env.XDG_CACHE_HOME?.trim() || path.join(env.HOME?.trim() || os.homedir(), '.cache'), deployment ? `${TOKEN_CACHE_DIR}-${deployment}` : TOKEN_CACHE_DIR);
const TOKEN_MARGIN_MS = 5 * 60_000;
export const TOKEN_CACHE_MS = 55 * 60_000;
const HELPER = Object.freeze(['config', 'config-helper', '--format=json']);

/** @param {string} text */
const digest = (text) => crypto.createHash('sha256').update(text).digest('hex');
const refused = new Set();
/** @type {Map<string, number>} */
const deadlines = new Map();

/** A 401's token: never served again, here or by the cache. @param {string} token */
const refuseToken = (token) => void refused.add(digest(token));
/** @param {string} token */
const isRefused = (token) => refused.has(digest(token));

/** @param {string} file */
const readText = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};

/** @param {string} text a gcloud configuration file */
const configAccount = (text) => {
  let core = false;
  for (const line of text.split('\n')) {
    const section = /^\s*\[([^\]]+)\]/.exec(line);
    if (section) core = section[1].trim() === 'core';
    const value = core ? /^\s*account\s*=\s*(\S+)\s*$/.exec(line) : null;
    if (value) return value[1];
  }
  return null;
};

/**
 * The identity a gcloud child with `env` runs as, from gcloud's own files; null where it cannot be told, which caches nothing.
 * @param {NodeJS.ProcessEnv} env @returns {{ key: string, account: string, configuration: string } | null}
 */
function gcloudIdentity(env) {
  const dir = env.CLOUDSDK_CONFIG?.trim() || path.join(env.HOME?.trim() || os.homedir(), '.config', 'gcloud');
  if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return null;
  const configuration = env.CLOUDSDK_ACTIVE_CONFIG_NAME?.trim() || readText(path.join(dir, 'active_config'))?.trim();
  if (!configuration || !/^[\w.-]+$/.test(configuration)) return null;
  const text = readText(path.join(dir, 'configurations', `config_${configuration}`)) ?? '';
  const account = env.CLOUDSDK_CORE_ACCOUNT?.trim() || configAccount(text);
  if (!account) return null;
  const overrides = Object.entries(env).filter(([name, value]) => name.startsWith('CLOUDSDK_') && value).sort(([a], [b]) => (a < b ? -1 : 1));
  const signIn = fs.statSync(path.join(dir, 'credentials.db'), { throwIfNoEntry: false });
  const signedIn = signIn ? [signIn.ino, signIn.size, signIn.mtimeMs] : null;
  return { key: digest(JSON.stringify([fs.realpathSync(dir), configuration, account, text, overrides, signedIn])).slice(0, 32), account, configuration };
}

/** @param {string} file @returns {{ token: string, deadline: number } | null} */
function readEntry(file) {
  try {
    if (fs.statSync(file).mode & 0o077) return null;
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    const deadline = Date.parse(v?.expires_at);
    return typeof v?.token === 'string' && v.token && deadline ? { token: v.token, deadline } : null;
  } catch {
    return null;
  }
}

/** @param {{ token: string, deadline: number } | null} entry @param {number} at */
const servable = (entry, at) => (entry && entry.deadline > at && !isRefused(entry.token) ? entry : null);

/** @param {{ token: string, deadline: number }} entry */
const served = (entry) => (deadlines.set(digest(entry.token), entry.deadline), entry.token);

/** @param {string} file @param {{ token: string, deadline: number }} entry */
function writeEntry(file, entry) {
  const temp = `${file}.${process.pid}.tmp`;
  fs.rmSync(temp, { force: true });
  fs.writeFileSync(temp, `${JSON.stringify({ token: entry.token, expires_at: new Date(entry.deadline).toISOString() })}\n`, { mode: 0o600 });
  fs.renameSync(temp, file);
}

/** @param {typeof execFileSync} exec @param {NodeJS.ProcessEnv} env @param {number} timeoutMs @param {boolean} force */
function askHelper(exec, env, timeoutMs, force) {
  try {
    const out = JSON.parse(String(exec('gcloud', [...HELPER, force ? '--force-auth-refresh' : '--min-expiry=15m'], { encoding: 'utf8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'ignore'], env })));
    const token = out?.credential?.access_token;
    if (typeof token !== 'string' || !/^\S+$/.test(token)) return null;
    return { token, expiry: Date.parse(out.credential.token_expiry ?? ''), account: out.configuration?.properties?.core?.account ?? null, configuration: out.configuration?.active_configuration ?? null };
  } catch {
    return null;
  }
}

/** @param {string} file @param {number} waitMs */
const holdOrNot = (file, waitMs) => {
  try {
    // Loaded here, not imported: ci/lib.sh's `--account` runs where lib/ holds only this file's imports (#1258).
    /** @type {typeof import('./lock.mjs')} */
    const { holdWithin } = createRequire(import.meta.url)('./lock.mjs');
    return holdWithin(file, waitMs);
  } catch {
    return null;
  }
};

/**
 * The cache's token, else gcloud's, asked under one lock and kept while gcloud's answer is this identity's; null: ask uncached.
 * @param {{ env: NodeJS.ProcessEnv, exec: typeof execFileSync, timeoutMs: number, folder: string, now: () => number }} o
 */
function cachedToken({ env, exec, timeoutMs, folder, now }) {
  const who = gcloudIdentity(env);
  if (!who) return null;
  const file = path.join(folder, `${who.key}.json`);
  const hit = servable(readEntry(file), now());
  if (hit) return served(hit);
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const lock = holdOrNot(path.join(folder, 'refresh.lock'), timeoutMs);
  try {
    const held = readEntry(file);
    if (servable(held, now())) return served(/** @type {{ token: string, deadline: number }} */ (held));
    let got = askHelper(exec, env, timeoutMs, Boolean(held && isRefused(held.token)));
    if (got && isRefused(got.token)) got = askHelper(exec, env, timeoutMs, true);
    if (!got) return null;
    const entry = { token: got.token, deadline: Math.min(got.expiry - TOKEN_MARGIN_MS, now() + TOKEN_CACHE_MS) };
    if (got.account !== who.account || got.configuration !== who.configuration || !(entry.deadline > now())) return got.token;
    writeEntry(file, entry);
    return served(entry);
  } finally {
    if (lock != null) fs.closeSync(lock);
  }
}

/** The system account's access token, cached for its life (#2258). Never printed. @param {Target & { exec?: typeof execFileSync, timeoutMs?: number, now?: () => number }} [o] */
export function gcloudToken({ env = process.env, settings = loadSettings({ env }), exec = execFileSync, timeoutMs = 20_000, now = Date.now } = {}) {
  if (googleCloudOff(settings)) throw new ConfigError('Google Cloud is off (RT_GCP_PROJECT=none): no gcloud token is asked for', 'RT_GCP_PROJECT');
  const account = settings.get('gcpAccount');
  const child = gcloudEnv({ env, settings });
  let token = null;
  try {
    token = cachedToken({ env: child, exec, timeoutMs, folder: tokenCacheDir(env, settings.get('deployment') ?? null), now });
  } catch {
  }
  try {
    token ||= String(exec('gcloud', ['auth', 'print-access-token'], { encoding: 'utf8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'ignore'], env: child })).trim();
  } catch {
  }
  if (!token) throw new Error(`gcloud gave no access token for ${account ?? "the active account (RT_GCP_ACCOUNT unset)"}: ${signInFix(account)}`);
  return token;
}

/** An access token lives an hour: a run holds one for 45 minutes at most (#1943). */
export const TOKEN_MAX_AGE_MS = 45 * 60_000;

/** @typedef {{ get: () => string, renew: () => string }} TokenHolder */

/** One run's token, asked again once it is `maxAgeMs` old or past the cache's deadline, or on renew() after a 401. @param {{ token?: () => string, now?: () => number, maxAgeMs?: number }} [o] @returns {TokenHolder} */
export function tokenHolder({ token = gcloudToken, now = Date.now, maxAgeMs = TOKEN_MAX_AGE_MS } = {}) {
  /** @type {string | null} */
  let got = null;
  let at = 0;
  const renew = () => {
    got = token();
    at = now();
    return got;
  };
  const aged = () => got == null || now() - at >= maxAgeMs || now() >= (deadlines.get(digest(got)) ?? Infinity);
  return { get: () => (aged() ? renew() : /** @type {string} */ (got)), renew };
}

/** A 401 as BigQuery's answer (`query: 401 …`), its schema read (`could not be read (401 …`) and storageCalls' fail (`HTTP 401`) word it. @param {unknown} reason */
export const unauthorized = (reason) => /(?::|HTTP|could not be read) \(?401\b/.test(String(/** @type {any} */ (reason)?.message ?? reason ?? ''));

/**
 * `call` with the held token; a 401, thrown or as its answer's `error`, refuses that token and gets one new token and one retry, whose answer stands.
 * @template T @param {TokenHolder | (() => string)} holder @param {(token: string) => Promise<T>} call @returns {Promise<T>}
 */
export async function withToken(holder, call) {
  const h = typeof holder === 'function' ? { get: holder, renew: holder } : holder;
  const token = h.get();
  try {
    const first = await call(token);
    if (!unauthorized(/** @type {any} */ (first)?.error)) return first;
  } catch (error) {
    if (!unauthorized(error)) throw error;
  }
  refuseToken(token);
  return call(h.renew());
}

/** Cloud Storage JSON calls on one held token, asked again as tokenHolder() says and once on a 401. @param {{ token?: () => string, fetchImpl?: typeof fetch, timeoutMs?: number, now?: () => number }} [o] */
export function storageCalls({ token = gcloudToken, fetchImpl = fetch, timeoutMs = 15_000, now = Date.now } = {}) {
  const held = tokenHolder({ token, now });
  /** @param {string} url @param {RequestInit} init @param {string} auth */
  const send = (url, init, auth) => fetchImpl(url, { ...init, headers: { ...(init.headers ?? {}), Authorization: `Bearer ${auth}` }, signal: AbortSignal.timeout(timeoutMs) });
  /** @param {string} url @param {RequestInit} [init] */
  const call = async (url, init = {}) => {
    const auth = held.get();
    const res = await send(url, init, auth);
    if (res.status !== 401) return res;
    refuseToken(auth);
    return send(url, init, held.renew());
  };
  /** @param {Response} res @param {string} what @returns {Promise<never>} */
  const fail = async (res, what) => {
    const text = await res.text().catch(() => '');
    throw new Error(`${what}: HTTP ${res.status}${text ? ` ${text.replace(/\s+/g, ' ').slice(0, 160)}` : ''}`);
  };
  return { call, fail };
}

if (isMainModule(import.meta.url)) {
  if (process.argv[2] !== '--account') {
    console.error(`usage: node ${systemPrefix()}lib/gcloud.mjs --account`);
    process.exitCode = 64;
  } else {
    try {
      process.stdout.write(`${gcloudAccount() ?? ''}\n`);
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      console.error(`gcloud: ${error.message}`);
      process.exitCode = 1;
    }
  }
}
