// Which migration files have no ledger row on dev or production: compares names, not schemas, and never throws.
//   node rational-trains/quality/migration-ledger.mjs [--json] | --tables <table>[,<table>...]
// --json is what the dispatcher's signal reads; --tables exits 0 only when every table exists and is granted on both, 1 otherwise, 2 none named.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { config } from '../lib/config.mjs';
import { OLD_DATABASE, placeOf, productFact, productFacts, REPO_ROOT } from '../lib/product.mjs';
// lib's, not cloud-reviewer's: the telemetry receiver's image (quality/telemetry/deploy.sh) copies lib/, quality/ and train/ alone (#1171).
import { ConfigError, isMainModule, loadSettings } from '../lib/settings.mjs';

// Read when each is asked for: an unconfigured environment is that environment's error, never a throw.
export const PROJECTS = Object.freeze({
  get dev() {
    return config().supabaseDev;
  },
  get prod() {
    return config().supabaseProd;
  },
});

const ROOT = REPO_ROOT;

export function parseMigration(file) {
  const m = /^(\d{14})_([a-z0-9_]+)\.sql$/.exec(file);
  return m ? { version: m[1], name: m[2] } : null;
}

/** @param {'migrationsDir' | 'functionsDir'} key @param {(key: string) => string | null} fact @param {boolean | undefined} off */
const databaseDir = (key, fact, off) => placeOf(key, (off ?? (fact === productFact && !productFacts().on)) ? OLD_DATABASE[key] : null, fact);
/** @param {(key: string) => string | null} [fact]  productFact, or a test's @param {boolean} [off]  RT_PRODUCT_FACTS=off; productFact's own switch when not given */
export const migrationsDir = (fact = productFact, off = undefined) => databaseDir('migrationsDir', fact, off);
/** @param {(key: string) => string | null} [fact] @param {boolean} [off] */
export const functionsDir = (fact = productFact, off = undefined) => databaseDir('functionsDir', fact, off);

export function migrationFiles(dir = defaultDir()) {
  if (dir == null) return [];
  return fs.readdirSync(dir).map(parseMigration).filter(Boolean).sort((a, b) => a.version.localeCompare(b.version));
}

function defaultDir() {
  const dir = migrationsDir();
  return dir == null ? null : path.join(ROOT, dir);
}

export function unapplied(files, ledgerVersions) {
  const have = new Set(ledgerVersions);
  return files.filter((f) => !have.has(f.version));
}

/** @type {ReturnType<typeof loadSettings> | null} */
let settings = null;

/**
 * A worktree has no copy (gitignored): the primary checkout is the parent of the git common dir. A ConfigError when no level names it.
 * @param {string} [root]
 * @param {{ env?: Record<string, string | undefined> }} [options]  a test passes its own
 */
export function tokenPath(root = ROOT, { env } = {}) {
  const s = env ? loadSettings({ env }) : (settings ??= loadSettings());
  const rel = s.get('supabaseTokenFile');
  if (!rel) throw new ConfigError('RT_SUPABASE_TOKEN_FILE is not set: rational-trains/settings.defaults.conf holds its default');
  const own = path.join(root, rel);
  if (fs.existsSync(own)) return own;
  try {
    const common = execFileSync('git', ['-C', root, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' }).trim();
    return path.join(path.dirname(common), rel);
  } catch {
    return own;
  }
}

let saidOldPlace = false;

/**
 * SUPABASE_ACCESS_TOKEN through the settings loader, else the old token file (said once on stderr). Never printed; throws when neither has it.
 * @param {{ loaded?: ReturnType<typeof loadSettings>, file?: string, say?: (line: string) => void }} [options]  a test passes
 *   its own loader and the old place's file
 * @returns {string}
 */
export function readToken({ loaded, file, say = (line) => process.stderr.write(`${line}\n`) } = {}) {
  const s = loaded ?? (settings ??= loadSettings());
  const own = s.get('supabaseAccessToken');
  if (own) return own;
  const oldPlace = file ?? tokenPath();
  const token = fs.readFileSync(oldPlace, 'utf8').trim();
  if (!token) throw new ConfigError(`${oldPlace} is empty`);
  if (!saidOldPlace) {
    saidOldPlace = true;
    say(`migration-ledger: the Management API token came from ${oldPlace}, its old place: SUPABASE_ACCESS_TOKEN in rational-trains.env is its home now (#1430).`);
  }
  return token;
}

async function ledger(ref, token, fetchImpl) {
  const res = await fetchImpl(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: 'select version from supabase_migrations.schema_migrations' }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const rows = await res.json();
  if (!Array.isArray(rows)) throw new Error('unexpected answer');
  return rows.map((r) => String(r.version));
}

/** @param {string | undefined} token */
function tokenOr(token) {
  if (token) return { key: token, failed: null };
  try {
    return { key: readToken(), failed: null };
  } catch (error) {
    // A settings file the loader refuses is said (its message never holds a secret's value); a missing token is just that.
    const why = error instanceof ConfigError ? `no Management API token (${error.message})` : 'no Management API token';
    return { key: '', failed: { ok: false, envs: { dev: { error: why }, prod: { error: why } } } };
  }
}

// `ok` only when every environment answered and none misses a file; the type generator passes dev alone so it never reads production.
/** @param {{ files?: { version: string, name: string }[], dir?: string | null, fetchImpl?: typeof fetch, token?: string, projects?: Record<string, string>, fact?: typeof productFact }} [opts] */
export async function checkLedgers({ files, dir, fetchImpl = fetch, token, projects = PROJECTS, fact } = {}) {
  // Inside the "never throws": prod-verify records the release after this.
  let list = files;
  if (!list) {
    try {
      const folder = dir !== undefined ? dir : migrationsDir(fact);
      if (folder == null) return { ok: true, none: true, envs: Object.fromEntries(Object.keys(projects).map((env) => [env, { missing: [] }])) };
      list = migrationFiles(dir !== undefined ? dir : path.join(ROOT, folder));
    } catch (error) {
      return { ok: false, envs: { dev: { error: `no migrations directory (${error.code ?? error.message}): RT_MIGRATIONS_DIR in rational-trains.product.conf names a folder that is not there; none for a product with no migrations` }, prod: { error: 'not checked' } } };
    }
  }
  const { key, failed } = tokenOr(token);
  if (failed) return failed;
  const envs = {};
  // By name, the ref read inside the try: a ref the config cannot give is that environment's error.
  for (const env of Object.keys(projects)) {
    try {
      envs[env] = { missing: unapplied(list, await ledger(projects[env], key, fetchImpl)) };
    } catch (error) {
      envs[env] = { error: error.message };
    }
  }
  const ok = Object.values(envs).every((e) => e.missing && e.missing.length === 0);
  return { ok, envs };
}

/** @param {{ envs: object, none?: boolean }} result */
export function describe({ envs, none }) {
  if (none) return ['== migrations: none to check (RT_MIGRATIONS_DIR is none: the product has no migrations folder)'];
  return Object.entries(envs).map(([env, e]) => {
    if (e.error) return `== migrations on ${env}: could not check (${e.error})`;
    if (!e.missing.length) return `== migrations on ${env}: every file has a ledger row`;
    const names = e.missing.map((f) => `${f.version}_${f.name}`).join(', ');
    return `!! migrations on ${env}: ${e.missing.length} file(s) not applied: ${names}. Apply by hand (CLAUDE.md), dev first.`;
  });
}

// Both environments always named, so an answer that lost one is unreadable rather than clean.
export function asJson({ ok, envs }) {
  const out = { ok: Boolean(ok), envs: {} };
  for (const env of Object.keys(PROJECTS)) {
    const e = envs?.[env];
    out.envs[env] = !e ? { error: 'not checked' } : e.error ? { error: String(e.error) } : { missing: e.missing.map((f) => `${f.version}_${f.name}`) };
  }
  return out;
}

const READER_ROLE = 'authenticated';
const READER_GRANTS = Object.freeze(['SELECT', 'INSERT']);
/** Each privilege and the function that reads it: INSERT may be granted per column. */
const GRANT_CHECK = Object.freeze({ SELECT: 'has_table_privilege', INSERT: 'has_any_column_privilege' });

// Read from the schema, not the ledger, BEFORE a flag release merges: a missing table or a per-table GRANT production missed locks readers out.
// INSERT is any column's: eligibility_confirmations grants it on some columns only.
/** @param {string[]} tables @param {{ fetchImpl?: typeof fetch, token?: string, role?: string, grants?: readonly string[] }} [opts] */
export async function checkTables(tables, { fetchImpl = fetch, token, role = READER_ROLE, grants = READER_GRANTS } = {}) {
  if (!tables.every((t) => /^[a-z_][a-z0-9_]*$/.test(t))) throw new Error('a table name is letters, digits and underscores');
  if (!/^[a-z_][a-z0-9_]*$/.test(role) || !grants.every((g) => Object.hasOwn(GRANT_CHECK, g))) throw new Error(`a role is letters, digits and underscores, a grant one of ${Object.keys(GRANT_CHECK).join(', ')}`);
  const { key, failed } = tokenOr(token);
  if (failed) return failed;
  // A missing table's oid is null, and each privilege function then answers null: no error for the whole query.
  const query = `select ${tables.map((t) => [`to_regclass('public.${t}') is not null as "${t}"`, ...grants.map((g) => `${GRANT_CHECK[g]}('${role}', to_regclass('public.${t}'), '${g}') as "${t}:${g}"`)].join(', ')).join(', ')}`;
  const envs = {};
  for (const env of Object.keys(PROJECTS)) {
    try {
      const ref = PROJECTS[env];
      const res = await fetchImpl(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const [row] = await res.json();
      const missing = tables.filter((t) => row?.[t] !== true);
      envs[env] = { missing, ungranted: tables.filter((t) => !missing.includes(t)).flatMap((t) => grants.filter((g) => row?.[`${t}:${g}`] !== true).map((g) => `${t} ${g}`)) };
    } catch (error) {
      envs[env] = { error: error.message };
    }
  }
  return { ok: Object.values(envs).every((e) => e.missing && e.missing.length === 0 && e.ungranted.length === 0), envs };
}

function describeTables(tables, { envs }) {
  return Object.entries(envs).map(([env, e]) => {
    if (e.error) return `!! tables on ${env}: could not check (${e.error})`;
    const wrong = [...(e.missing.length ? [`MISSING ${e.missing.join(', ')}`] : []), ...(e.ungranted?.length ? [`NOT GRANTED to ${READER_ROLE}: ${e.ungranted.join(', ')}`] : [])];
    return wrong.length ? `!! tables on ${env}: ${wrong.join('; ')}` : `== tables on ${env}: ${tables.join(', ')} present, ${READER_GRANTS.join(' and ')} granted to ${READER_ROLE}`;
  });
}

export async function runTables(arg, { check = checkTables, log = (line) => console.log(line) } = {}) {
  const tables = String(arg ?? '').split(',').map((t) => t.trim()).filter(Boolean);
  if (!tables.length) {
    log('usage: migration-ledger.mjs --tables <table>[,<table>...]');
    return 2;
  }
  let result;
  try {
    result = await check(tables);
  } catch (error) {
    log(`!! tables: not checked (${error.message})`);
    return 1;
  }
  for (const line of describeTables(tables, result)) log(line);
  return result.ok ? 0 : 1;
}

if (isMainModule(import.meta.url)) {
  const at = process.argv.indexOf('--tables');
  if (at > -1) process.exit(await runTables(process.argv[at + 1]));
  const result = await checkLedgers();
  if (process.argv.includes('--json')) console.log(JSON.stringify(asJson(result)));
  else for (const line of describe(result)) console.log(line);
}
