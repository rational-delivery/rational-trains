import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { gcloudToken, storageCalls, TOKEN_CACHE_MS, tokenCacheDir, tokenHolder, withToken } from '../../lib/gcloud.mjs';
import { probe } from '../../lib/lock.mjs';
import { loadSettings, MACHINE_DIR, stateFolder } from '../../lib/settings.mjs';

const P = 'example-project';
const A = 'first@example.com';
const B = 'second@example.com';
const MIN = 60_000;
const HOUR = 60 * MIN;

/** A machine whose gcloud configuration names `account`, with a stand-in gcloud on its own clock. @param {{ account?: string | null, life?: number }} [o] */
function machine({ account = A, life = HOUR } = {}) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gcloud-token-2258-')));
  const config = path.join(home, '.config', 'gcloud');
  fs.mkdirSync(path.join(config, 'configurations'), { recursive: true });
  fs.writeFileSync(path.join(config, 'active_config'), 'default\n');
  const use = (/** @type {string | null} */ who) => fs.writeFileSync(path.join(config, 'configurations', 'config_default'), `[core]\n${who ? `account = ${who}\n` : ''}project = ${P}\n`);
  use(account);
  const root = path.join(home, 'checkout');
  fs.mkdirSync(path.join(root, '.git'), { recursive: true });
  fs.writeFileSync(path.join(root, 'rational-trains.env'), '');
  const id = crypto.randomBytes(4).toString('hex');
  const m = { home, root, cache: tokenCacheDir({ HOME: home }, null), clock: Date.parse('2026-12-16T10:00:00Z'), life, answers: /** @type {string | null} */ (null), calls: /** @type {string[]} */ ([]), locked: /** @type {boolean[]} */ ([]), use };
  /** @param {string} _file @param {string[]} args @param {{ env: NodeJS.ProcessEnv }} o */
  const exec = (_file, args, o) => {
    m.calls.push(args.join(' '));
    if (args[0] === 'config') m.locked.push(!probe(path.join(m.cache, 'refresh.lock')));
    const who = o.env.CLOUDSDK_CORE_ACCOUNT || /account = (\S+)/.exec(fs.readFileSync(path.join(config, 'configurations', 'config_default'), 'utf8'))?.[1];
    if (!who) throw new Error('no credentialed account');
    const token = `ya29.${id}-${who.split('@')[0]}-${m.calls.length}`;
    if (args[0] === 'auth') return `${token}\n`;
    const expiry = new Date(m.clock + m.life).toISOString().replace(/\.\d+Z$/, 'Z');
    return JSON.stringify({ credential: { access_token: token, token_expiry: expiry }, configuration: { active_configuration: 'default', properties: { core: { account: m.answers ?? who } } } });
  };
  /** @param {Record<string, string>} [more] */
  const token = (more = {}) => {
    const env = { HOME: home, PATH: process.env.PATH ?? '', RT_GCP_PROJECT: P, ...more };
    return gcloudToken({ env, settings: loadSettings({ env, root, repoRoot: root, localDir: null }), exec, now: () => m.clock });
  };
  return Object.assign(m, { token, done: () => fs.rmSync(home, { recursive: true, force: true }) });
}

test('[2258-4d420c] two calls within the token\'s life run gcloud once, and it is asked through config-helper with a minimum life', () => {
  const m = machine();
  try {
    const first = m.token();
    assert.equal(m.token(), first);
    m.clock += TOKEN_CACHE_MS - MIN;
    assert.equal(m.token(), first, 'still within its life');
    assert.deepEqual(m.calls, ['config config-helper --format=json --min-expiry=15m']);
    assert.deepEqual(m.locked, [true], 'gcloud is asked under the shared lock');
  } finally {
    m.done();
  }
});

test('[2258-9ccc3e] an expired token is asked for again: past the cache\'s deadline, and by a holder before gcloud\'s own expiry', () => {
  const m = machine();
  try {
    const first = m.token();
    m.clock += TOKEN_CACHE_MS;
    const second = m.token();
    assert.notEqual(second, first);
    assert.equal(m.calls.length, 2);

    m.life = 20 * MIN;
    m.clock += HOUR;
    const held = tokenHolder({ token: () => m.token(), now: () => m.clock });
    const short = held.get();
    m.clock += 14 * MIN;
    assert.equal(held.get(), short, 'within 20 minutes less the margin');
    m.clock += 2 * MIN;
    assert.notEqual(held.get(), short, 'a token gcloud gave 20 minutes is not held for 45');
    assert.equal(m.calls.length, 4);
  } finally {
    m.done();
  }
});

test('[2258-9ccc3e] a refused token is refreshed by force through a wrapper, one retry, and the cache then serves the new one', async () => {
  const m = machine();
  try {
    const wrapper = () => m.token();
    const refusedOnce = wrapper();
    const sent = [];
    const fetchImpl = /** @type {any} */ (async (_url, init) => {
      const auth = init.headers.Authorization.slice('Bearer '.length);
      sent.push(auth);
      return { status: auth === refusedOnce ? 401 : 200, ok: auth !== refusedOnce };
    });
    const { call } = storageCalls({ token: wrapper, fetchImpl, now: () => m.clock });
    const res = await call('https://storage.example/o');
    assert.equal(res.status, 200);
    assert.equal(sent.length, 2);
    assert.equal(sent[0], refusedOnce);
    assert.notEqual(sent[1], refusedOnce);
    assert.deepEqual(m.calls, ['config config-helper --format=json --min-expiry=15m', 'config config-helper --format=json --force-auth-refresh']);
    assert.equal(m.token(), sent[1], 'another reader takes the new token from the cache');

    const asked = [];
    const rows = await withToken(tokenHolder({ token: wrapper, now: () => m.clock }), async (t) => {
      asked.push(t);
      if (asked.length === 1) throw new Error('query: 401 Request had invalid authentication credentials.');
      return ['row'];
    });
    assert.deepEqual(rows, ['row']);
    assert.equal(asked[0], sent[1]);
    assert.notEqual(asked[1], asked[0]);
    assert.equal(m.calls.length, 3, 'one forced refresh for the journal read');
    assert.match(m.calls[2], /--force-auth-refresh$/);
  } finally {
    m.done();
  }
});

// protects: a revoked token served to every process after the person signed in again, though no caller of theirs refused it
test('[2258-9ccc3e] a new sign-in (gcloud\'s credential store rewritten) is asked for again, the configuration unchanged', () => {
  const m = machine();
  try {
    const store = path.join(m.home, '.config', 'gcloud', 'credentials.db');
    fs.writeFileSync(store, 'before');
    const before = m.token();
    assert.equal(m.token(), before);
    fs.writeFileSync(store, 'after the sign-in');
    const after = m.token();
    assert.notEqual(after, before);
    assert.equal(m.token(), after);
    assert.equal(m.calls.length, 2);
  } finally {
    m.done();
  }
});

// protects: a caller's own credential is asked again on a 401 and never sends gcloud a refresh
test('[2258-9ccc3e] a caller-managed token is retried as given, gcloud untouched', async () => {
  const m = machine();
  try {
    let n = 0;
    const own = () => `caller-${(n += 1)}`;
    const seen = [];
    await withToken(own, async (t) => {
      seen.push(t);
      if (seen.length === 1) throw new Error('query: 401 Request had invalid authentication credentials.');
      return [];
    });
    assert.deepEqual([seen, m.calls], [['caller-1', 'caller-2'], []]);
  } finally {
    m.done();
  }
});

test('[2258-05e11e] the active account changed while RT_GCP_ACCOUNT is unset is asked again, each account in its own 0600 file', () => {
  const m = machine();
  try {
    const a = m.token();
    m.use(B);
    const b = m.token();
    assert.notEqual(b, a);
    assert.match(b, /-second-/);
    m.use(A);
    assert.equal(m.token(), a, "A's own entry, no gcloud run");
    const pinned = m.token({ RT_GCP_ACCOUNT: B });
    assert.match(pinned, /-second-/, 'RT_GCP_ACCOUNT=B is B, whatever is active');
    assert.equal(m.token({ RT_GCP_ACCOUNT: B }), pinned);
    assert.equal(m.calls.length, 3, 'RT_GCP_ACCOUNT is its own identity, apart from the active account');
    const files = fs.readdirSync(m.cache).filter((f) => f.endsWith('.json'));
    assert.equal(files.length, 3);
    assert.equal(fs.statSync(m.cache).mode & 0o777, 0o700);
    for (const f of files) {
      assert.equal(fs.statSync(path.join(m.cache, f)).mode & 0o777, 0o600, f);
      assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(m.cache, f), 'utf8'))), ['token', 'expires_at']);
    }
    fs.chmodSync(path.join(m.cache, files[0]), 0o644);
    const before = m.calls.length;
    for (const who of [B, A]) {
      m.use(who);
      m.token();
    }
    m.token({ RT_GCP_ACCOUNT: B });
    assert.equal(fs.readdirSync(m.cache).filter((x) => x.endsWith('.json')).length, 3);
    assert.equal(m.calls.length, before + 1, 'a file others can read is never served');
    for (const f of fs.readdirSync(m.cache).filter((x) => x.endsWith('.json'))) assert.equal(fs.statSync(path.join(m.cache, f)).mode & 0o777, 0o600, f);
  } finally {
    m.done();
  }
});

// protects: no cache where gcloud's identity cannot be told, or where gcloud answers as another account
test('[2258-05e11e] an identity that cannot be read is never cached, and no token reaches a log or another file', () => {
  const m = machine({ account: null });
  const said = [];
  const writes = { out: process.stdout.write, err: process.stderr.write };
  process.stdout.write = /** @type {any} */ ((chunk, ...rest) => (said.push(String(chunk)), writes.out.call(process.stdout, chunk, ...rest)));
  process.stderr.write = /** @type {any} */ ((chunk, ...rest) => (said.push(String(chunk)), writes.err.call(process.stderr, chunk, ...rest)));
  const tokens = [];
  try {
    assert.throws(() => m.token(), /gcloud gave no access token for the active account/);
    m.use(A);
    m.answers = B;
    tokens.push(m.token(), m.token());
    assert.notEqual(tokens[0], tokens[1], 'gcloud answered as another account: nothing kept');
    m.answers = null;
    fs.rmSync(path.join(m.home, '.config', 'gcloud', 'active_config'));
    tokens.push(m.token(), m.token());
    assert.match(m.calls.at(-1) ?? '', /^auth print-access-token$/);
    assert.equal(new Set(tokens).size, 4);
    fs.writeFileSync(path.join(m.home, '.config', 'gcloud', 'active_config'), 'default\n');
    tokens.push(m.token());
  } finally {
    process.stdout.write = writes.out;
    process.stderr.write = writes.err;
  }
  try {
    for (const t of tokens) assert.ok(!said.some((s) => s.includes(t)), 'a token in the output');
    const elsewhere = fs.readdirSync(m.home, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !e.parentPath.startsWith(m.cache));
    for (const e of elsewhere) {
      const text = fs.readFileSync(path.join(e.parentPath, e.name), 'utf8');
      for (const t of tokens) assert.ok(!text.includes(t), `a token in ${e.name}`);
    }
    const kept = fs.readdirSync(m.cache).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(m.cache, f), 'utf8')).token);
    assert.deepEqual(kept, [tokens[4]], 'the one identity read whole and answered as itself');
  } finally {
    m.done();
  }
});

// protects: a cached credential inside a folder the image test runner mounts into its container (ci/local-run.sh)
test('[2258-05e11e] the cache lives outside the state folder and the machine settings, each deployment its own', () => {
  const home = '/home/someone';
  const at = tokenCacheDir({ HOME: home }, 'alpha');
  assert.equal(at, path.join(home, '.cache', 'rt-gcloud-tokens-alpha'));
  assert.equal(tokenCacheDir({ HOME: home, XDG_CACHE_HOME: '/c' }, null), '/c/rt-gcloud-tokens');
  for (const mounted of [stateFolder(home, null), path.join(home, '.config', MACHINE_DIR)]) assert.ok(!at.startsWith(mounted), mounted);
});
