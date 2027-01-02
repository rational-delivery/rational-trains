import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ConfigError, displayName, ENV_FILE, LEVELS, loadSettings, nearest, PRODUCT_FILE, REGISTRY, SYSTEM_FILE, OLD_MACHINE_NAMES } from '../../lib/settings.mjs';
import { KEYS } from '../../lib/config.mjs';
import { PRODUCT_KEYS } from '../../lib/product.mjs';
import { SYSTEM_FOLDER, productRoot, systemRoot } from '../../lib/system-root.mjs';
import { PRODUCT } from '../../ci/test/fixtures/product.mjs';
import { stubbedPath } from '../../ci/test/fixtures/stubs.mjs';

const root = productRoot();
const checkoutFile = (rel) => (rel.startsWith(`${SYSTEM_FOLDER}/`) ? path.join(systemRoot(), rel.slice(SYSTEM_FOLDER.length + 1)) : path.join(PRODUCT, rel));
const NONE = { metadata: () => null, gcloud: () => null, gitRemote: () => null };
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

const ANY = { key: 'any', variable: 'RT_ANY', levels: ['local', 'project', 'system'], valid: /^[a-z0-9-]+$/, what: 'a test key', readers: [] };
const ONLY_LOCAL = { key: 'onlyLocal', variable: 'RT_ONLY_LOCAL', levels: ['local'], valid: /^[a-z]+$/, what: 'a local-only key', readers: [] };
const SECRET = { key: 'token', variable: 'RT_TOKEN', levels: ['local'], valid: /^[a-z]+$/, what: 'a token', readers: [], secret: true };
const TEST_REGISTRY = [ANY, ONLY_LOCAL, SECRET];

function sandbox({ env = null, dispatch = null, notify = null, product = null, system = null } = {}) {
  const dir = tmp('rt-settings-');
  const checkout = path.join(dir, 'repo');
  fs.mkdirSync(path.join(checkout, '.git'), { recursive: true });
  const localDir = path.join(dir, 'home', '.config', OLD_MACHINE_NAMES.dir);
  const systemFile = path.join(checkout, 'rational-trains', 'settings.defaults.conf');
  if (env != null) write(path.join(checkout, ENV_FILE), env);
  if (dispatch != null) write(path.join(localDir, 'dispatch.env'), dispatch);
  if (notify != null) write(path.join(localDir, 'notify.env'), notify);
  if (product != null) write(path.join(checkout, PRODUCT_FILE), product);
  if (system != null) write(systemFile, system);
  const load = (over = {}) => loadSettings({ env: {}, root: checkout, repoRoot: checkout, localDir, systemFile, probes: NONE, registry: TEST_REGISTRY, ...over });
  return { dir, checkout, localDir, systemFile, load, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('the levels, one by one: env, then local, then project, then system; an empty value is no value', () => {
  const box = sandbox({ env: 'RT_ANY=from-local\n', dispatch: '', product: 'RT_ANY=from-project\n', system: 'RT_ANY=from-system\n' });
  try {
    const sourceOf = (s) => s.sourceOf('any');
    let s = box.load({ env: { RT_ANY: ' from-env ' } });
    assert.equal(s.get('any'), 'from-env');
    assert.deepEqual(sourceOf(s), { level: 'env', file: null, line: null, text: 'RT_ANY in the environment' });

    s = box.load({ env: { RT_ANY: '  ' } });
    assert.equal(s.get('any'), 'from-local', 'a blank variable is no value');
    assert.deepEqual(sourceOf(s), { level: 'local', file: path.join(box.checkout, ENV_FILE), line: 1, text: `RT_ANY in ${path.join(box.checkout, ENV_FILE)}` });

    write(path.join(box.checkout, ENV_FILE), 'RT_ANY=\n');
    s = box.load();
    assert.equal(s.get('any'), 'from-project', 'an empty line at the local level is no value');
    assert.equal(sourceOf(s).level, 'project');
    assert.equal(sourceOf(s).file, path.join(box.checkout, PRODUCT_FILE));

    fs.rmSync(path.join(box.checkout, PRODUCT_FILE));
    s = box.load();
    assert.equal(s.get('any'), 'from-system');
    assert.deepEqual(sourceOf(s), { level: 'system', file: box.systemFile, line: 1, text: `RT_ANY in ${box.systemFile}` });

    fs.rmSync(box.systemFile);
    s = box.load();
    assert.equal(s.get('any'), null, 'no level has it: null, and the reader says whether that is an error');
    assert.equal(s.sourceOf('any'), null);
    assert.deepEqual(LEVELS, ['env', 'local', 'project', 'system']);
  } finally {
    box.done();
  }
});

test(`the local level: rational-trains.env and ~/.config/${OLD_MACHINE_NAMES.dir}/; a key only where its levels allow; one home`, () => {
  const box = sandbox({ env: '# nothing\n', dispatch: 'RT_ONLY_LOCAL=fromdispatch\n' });
  try {
    const s = box.load();
    assert.equal(s.get('onlyLocal'), 'fromdispatch');
    assert.equal(s.sourceOf('onlyLocal').level, 'local');
    assert.equal(s.sourceOf('onlyLocal').file, path.join(box.localDir, 'dispatch.env'));

    write(path.join(box.localDir, 'notify.env'), 'RT_ONLY_LOCAL=fromnotify\n');
    assert.throws(() => box.load().get('onlyLocal'), (e) => e instanceof ConfigError && e.message.includes(`${path.join(box.localDir, 'dispatch.env')} (line 1)`) && e.message.includes(`${path.join(box.localDir, 'notify.env')} (line 1)`) && /one value has one home/.test(e.message));
    fs.rmSync(path.join(box.localDir, 'notify.env'));

    write(path.join(box.checkout, PRODUCT_FILE), 'RT_ONLY_LOCAL=committed\n');
    assert.throws(
      () => box.load().check(),
      (e) => e instanceof ConfigError && e.message.startsWith(`${path.join(box.checkout, PRODUCT_FILE)}, line 1: RT_ONLY_LOCAL is a local-only key, a setting of the local level`),
    );
    assert.equal(box.load().get('onlyLocal'), 'fromdispatch');

    assert.equal(loadSettings({ env: {}, root: box.checkout, repoRoot: box.checkout, systemFile: box.systemFile, probes: NONE, registry: TEST_REGISTRY }).get('onlyLocal'), null);
    assert.equal(loadSettings({ env: { HOME: path.join(box.dir, 'home') }, root: box.checkout, repoRoot: box.checkout, systemFile: box.systemFile, probes: NONE, registry: TEST_REGISTRY }).get('onlyLocal'), 'fromdispatch', '$HOME of the environment it is given');
  } finally {
    box.done();
  }
});

test('an unknown name fails loudly, in rational-trains.env, the product file and the system file alike', () => {
  const box = sandbox();
  try {
    const real = (over = {}) => loadSettings({ env: {}, root: box.checkout, repoRoot: box.checkout, localDir: box.localDir, systemFile: box.systemFile, probes: NONE, ...over });
    const cases = [
      [path.join(box.checkout, ENV_FILE), '# the deployment\nRT_GCP_PROJECT=a-project\nRT_DATSET=x\n', 3, 'RT_DATSET', 'RT_DATASET'],
      [path.join(box.checkout, PRODUCT_FILE), 'RT_APP_DIR=apps/web\n\nRT_QA_DRI=tools/qa\n', 3, 'RT_QA_DRI', 'RT_QA_DIR'],
      [box.systemFile, 'RT_SONNET_MODLE=claude-x\n', 1, 'RT_SONNET_MODLE', 'RT_SONNET_MODEL'],
    ];
    for (const [file, text, line, name, near] of cases) {
      write(file, text);
      assert.throws(
        () => real().check(),
        (e) => {
          assert.ok(e instanceof ConfigError);
          assert.ok(e.message.startsWith(`${file}, line ${line}: ${name}, which no tool reads`), e.message);
          assert.ok(e.message.includes(`The nearest known one is ${near}`), e.message);
          assert.match(e.message, /refused, never ignored/);
          return true;
        },
        file,
      );
      fs.rmSync(file);
    }
    write(path.join(box.checkout, ENV_FILE), 'RT_DATASET=d\nRT_DATASETS=e\n');
    assert.throws(() => real().get('dataset'), /line 2: RT_DATASETS, which no tool reads.*RT_DATASET \(the BigQuery dataset of the journal\), which line 1 sets: take this line out/);
    fs.rmSync(path.join(box.checkout, ENV_FILE));
    write(box.systemFile, 'RT_DATASET=d\n');
    assert.throws(() => real().check(), (e) => e.message.startsWith(`${box.systemFile}, line 1: RT_DATASET is the BigQuery dataset of the journal, a setting of the local or project level`));
    fs.rmSync(box.systemFile);

    write(path.join(box.localDir, 'dispatch.env'), `DISPATCH_CLAUDE=/home/x/bin/claude-conductor\nDISPATCH_CONDUCTOR_MODEL=claude-opus-5-5\nDISPATCH_CONDUCTOR_EFFORT=medium\nDISPATCH_DEVELOPER_EFFORT=high\nWATCHDOG_NOTIFY_CMD=/home/x/.local/lib/${OLD_MACHINE_NAMES.dir}/notify.sh\n`);
    write(path.join(box.localDir, 'notify.env'), 'NTFY_TOPIC=secret-topic\n');
    assert.doesNotThrow(() => real().check());
    for (const [name, near] of [['DISPATCH_CONDUCTOR_EFORT', 'DISPATCH_CONDUCTOR_EFFORT'], ['GATE_RESERVE', 'GATE_RESERVE_PCT'], ['DISPATCH_GH', null]]) {
      write(path.join(box.localDir, 'dispatch.env'), `DISPATCH_CLAUDE=/bin/claude\n${name}=x\n`);
      assert.throws(() => real().check(), (e) => e.message.startsWith(`${path.join(box.localDir, 'dispatch.env')}, line 2: ${name}, which no tool reads`) && (!near || e.message.includes(`The nearest known one is ${near}`)), name);
    }
    fs.rmSync(path.join(box.localDir, 'dispatch.env'));
    write(path.join(box.localDir, 'notify.env'), 'NTFY_TOPIC=secret-topic\nPATH=/x\n');
    assert.throws(() => real().check(), (e) => e.message.startsWith(`${path.join(box.localDir, 'notify.env')}, line 2: PATH, which no tool reads`) && !e.message.includes('secret-topic'));
    fs.rmSync(box.localDir, { recursive: true });
    write(path.join(box.checkout, ENV_FILE), 'DISPATCH_TMUX=/bin/tmux\n');
    assert.throws(() => real().check(), (e) => e.message.startsWith(`${path.join(box.checkout, ENV_FILE)}, line 1: DISPATCH_TMUX, which no tool reads`));
    assert.equal(nearest('RT_DATSET', REGISTRY).variable, 'RT_DATASET');
  } finally {
    box.done();
  }
});

test('an invalid value fails with its file and line; a secret is never printed', () => {
  const box = sandbox({ env: 'RT_ONLY_LOCAL=fine\nRT_TOKEN=Not-Valid-Secret\n' });
  try {
    assert.throws(
      () => box.load().get('onlyLocal'),
      (e) => e.message === `${path.join(box.checkout, ENV_FILE)}, line 2: a token (RT_TOKEN) is not valid: (a secret, not shown). Correct it there.`,
    );
    write(path.join(box.checkout, ENV_FILE), 'RT_ANY=Bad Value\n');
    assert.throws(() => box.load().get('onlyLocal'), /line 1: a test key \(RT_ANY\) is not valid: "Bad Value"\. Correct it there\./);
    assert.throws(() => box.load({ env: { RT_ONLY_LOCAL: 'NOPE1' } }).get('onlyLocal'), /a local-only key \(RT_ONLY_LOCAL\) is not valid: "NOPE1", from RT_ONLY_LOCAL in the environment/);
    fs.rmSync(path.join(box.checkout, ENV_FILE));
    write(path.join(box.localDir, 'notify.env'), 'NTFY_TOPIC="the-secret-topic\n');
    assert.throws(() => box.load().get('onlyLocal'), (e) => e.message.startsWith(`${path.join(box.localDir, 'notify.env')}, line 1: a quoted value must close its quote once`) && !e.message.includes('the-secret-topic'));
    write(path.join(box.checkout, ENV_FILE), 'RT_ONLY_LOCAL "x"\n');
    assert.throws(() => box.load().get('onlyLocal'), (e) => /line 1: not a NAME=value line \(its text is not shown/.test(e.message) && !e.message.includes('"x"'));
  } finally {
    box.done();
  }
});

test("the worktree fallback: the primary checkout's rational-trains.env, replaced whole by the worktree's own", () => {
  const dir = tmp('rt-settings-wt-');
  try {
    const primary = path.join(dir, 'primary');
    const linked = path.join(dir, 'wt-1');
    fs.mkdirSync(primary);
    const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, stdio: 'ignore' });
    git(primary, 'init', '-q', '-b', 'main');
    git(primary, 'commit', '-q', '--allow-empty', '-m', 'base');
    git(primary, 'worktree', 'add', '-q', linked);
    const load = () => loadSettings({ env: {}, root: linked, repoRoot: linked, localDir: null, systemFile: path.join(dir, 'none.conf'), probes: NONE, registry: TEST_REGISTRY });
    write(path.join(primary, ENV_FILE), 'RT_ANY=primary\nRT_ONLY_LOCAL=primary\n');
    assert.equal(load().get('any'), 'primary');
    assert.equal(load().sourceOf('any').file, path.join(primary, ENV_FILE));
    assert.equal(load().envFile(), path.join(primary, ENV_FILE));
    write(path.join(linked, ENV_FILE), 'RT_ANY=own\n');
    assert.equal(load().get('any'), 'own', "the worktree's own file wins");
    assert.equal(load().get('onlyLocal'), null, "the primary's file is not read name by name beside it");
    fs.rmSync(path.join(linked, ENV_FILE));
    write(path.join(primary, ENV_FILE), 'RT_ANNY=x\n');
    assert.throws(() => load().get('any'), (e) => e.message.startsWith(`${path.join(primary, ENV_FILE)}, line 1: RT_ANNY`));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: #1415 a fresh machine or a cloud run with nothing local naming the product's trains by the deployment's name, or a machine's own name lost under the product's
test("#1415 RT_SYSTEM_NAME: the project only, the local only, both (the local wins), neither (the deployment's name); its shape at both levels", () => {
  const box = sandbox({ env: 'RT_DEPLOYMENT=shop\n' });
  try {
    const shown = () => {
      const s = loadSettings({ env: {}, root: box.checkout, repoRoot: box.checkout, localDir: box.localDir, systemFile: box.systemFile, probes: NONE });
      return [s.get('systemName'), s.sourceOf('systemName')?.level ?? null, displayName({ name: s.get('systemName'), deployment: s.get('deployment'), repo: 'shop-app' })];
    };
    assert.deepEqual(shown(), [null, null, 'shop'], 'neither: the deployment\'s name, as before');
    write(path.join(box.checkout, PRODUCT_FILE), 'RT_SYSTEM_NAME=Shop trains\n');
    assert.deepEqual(shown(), ['Shop trains', 'project', 'Shop trains']);
    write(path.join(box.checkout, ENV_FILE), "RT_DEPLOYMENT=shop\nRT_SYSTEM_NAME='Shop here'\n");
    assert.deepEqual(shown(), ['Shop here', 'local', 'Shop here'], "this machine's own name wins");
    fs.rmSync(path.join(box.checkout, PRODUCT_FILE));
    assert.deepEqual(shown(), ['Shop here', 'local', 'Shop here']);
    write(path.join(box.checkout, ENV_FILE), 'RT_DEPLOYMENT=shop\n');
    write(path.join(box.checkout, PRODUCT_FILE), 'RT_SYSTEM_NAME=a `b`\n');
    assert.throws(() => shown(), /line 1: the display name the trains go by.* \(RT_SYSTEM_NAME\) is not valid: "a `b`"/);
  } finally {
    box.done();
  }
});

const TRAIN_1441 = ['DISPATCH_CONDUCTOR_MODEL', 'DISPATCH_CONDUCTOR_EFFORT', 'DISPATCH_SUBAGENT_MODEL', 'DISPATCH_DEVELOPER_EFFORT', 'DISPATCH_CLAUDE', 'DISPATCH_IDLE_MINUTES', 'DISPATCH_STALLED_MINUTES', 'DISPATCH_NUDGE_MINUTES', 'DISPATCH_PROMPT_MINUTES', 'DISPATCH_LOOP_MINUTES', 'DISPATCH_KICK_WAIT_SECONDS', 'GATE_RESERVE_PCT', 'GATE_WEEKLY_RESERVE_PCT', 'GATE_LEASE_TTL_MIN', 'WATCHDOG_NOTIFY_CMD', 'NTFY_TOPIC', 'NTFY_SERVER', 'NTFY_TOKEN'];

test('the registry: every key once, the two modules\' keys and RT_REVIEW_FACTS; the committed files read clean', () => {
  const keys = REGISTRY.map((e) => e.key);
  const variables = REGISTRY.map((e) => e.variable);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(new Set(variables).size, variables.length);
  for (const e of REGISTRY) {
    assert.ok(e.levels.length > 0 && e.levels.every((l) => ['local', 'project', 'system'].includes(l)), e.key);
    assert.ok(e.what && Array.isArray(e.readers) && (e.valid instanceof RegExp || typeof e.valid === 'function'), e.key);
  }
  for (const [key, spec] of Object.entries(KEYS)) assert.equal(REGISTRY.find((e) => e.key === key)?.variable, spec.variable, key);
  for (const [key, spec] of Object.entries(PRODUCT_KEYS)) assert.equal(REGISTRY.find((e) => e.key === key)?.variable, spec.variable, key);
  for (const variable of TRAIN_1441) assert.ok(variables.includes(variable), variable);
  assert.equal(REGISTRY.length, Object.keys(KEYS).length + Object.keys(PRODUCT_KEYS).length + 1 + 18 + TRAIN_1441.length + 13 + 14 + 6 + 1 + 2 + 1 + 1 + 1 + 5 + 1 + 1 + 1 + 1 + 1 + 1 + 6 + 2 + 1 + 1 + 3 + 1 + 1 + 1 + 1 + 1 + 3 + 1 + 3 + 1 + 1 + 2 + 1 + 2 + 1 + 3 + 1 + 1 + 1 + 4 + 1 + 1 + 1 + 1 + 1 + 1 + 2 + 1 + 1 + 2 + 1 + 2 + 1 + 4 + 1 + 1 + 1 + 2 + 1 + 2 + 1 + 1 + 1 + 1 + 2 + 2 + 1 + 1 + 1 + 5 + 4 + 1 + 1 + 1 + 1 + 1 + 1 + 1 + 2 + 4 + 1 + 1 + 2 + 1 + 1 + 3 + 2 + 1 + 1 + 1 + 1 + 1 + 1 + 1);
  assert.deepEqual(REGISTRY.find((e) => e.variable === 'RT_REVIEW_FACTS')?.levels, ['project']);

  const s = loadSettings({ env: {}, root: null, localDir: null, repoRoot: PRODUCT, probes: NONE });
  assert.doesNotThrow(() => s.check(), 'rational-trains.product.conf and settings.defaults.conf read clean');
  assert.equal(SYSTEM_FILE, path.join(systemRoot(), 'settings.defaults.conf'));
  assert.equal(s.get('reviewFacts'), 'docs/designs/reviewer-facts.md');
  assert.ok(fs.existsSync(path.join(PRODUCT, s.get('reviewFacts'))));
  assert.deepEqual(s.read('system'), [SYSTEM_FILE]);
});

test('the CLI: --show, one NAME, a refused line; config.mjs --show as before', () => {
  const dir = tmp('rt-settings-cli-');
  const home = tmp('rt-settings-home-');
  try {
    fs.mkdirSync(path.join(dir, '.git'));
    for (const rel of ['rational-trains/lib/release.mjs', 'rational-trains/lib/settings.mjs', 'rational-trains/lib/env-names.mjs', 'rational-trains/lib/pin.mjs', 'rational-trains/lib/config.mjs', 'rational-trains/lib/system-root.mjs', 'rational-trains/settings.defaults.conf', PRODUCT_FILE]) write(path.join(dir, rel), fs.readFileSync(checkoutFile(rel), 'utf8'));
    write(path.join(dir, ENV_FILE), 'RT_DATASET=a_dataset\n');
    write(path.join(home, '.config', OLD_MACHINE_NAMES.dir, 'dispatch.env'), 'RT_BOARD_NUMBER=7\nDISPATCH_DEVELOPER_EFFORT=high\n');
    const env = { HOME: home, PATH: stubbedPath('/usr/bin:/bin'), RT_SYSTEM_NAME: 'Some Trains' };
    const ask = (file, ...args) => spawnSync(process.execPath, [path.join(dir, 'rational-trains/lib', file), ...args], { cwd: home, env, encoding: 'utf8', timeout: 60_000 });
    const shown = ask('settings.mjs', '--show');
    assert.equal(shown.status, 0, shown.stderr);
    const lines = shown.stdout.trim().split('\n');
    assert.equal(lines.length, REGISTRY.length, 'one line per key');
    const lineOf = (out, variable) => out.split('\n').find((l) => l.startsWith(`${variable} `))?.trim().split(/ {2,}/);
    assert.deepEqual(lineOf(shown.stdout, 'RT_DATASET'), ['RT_DATASET', 'a_dataset (local)', `from RT_DATASET in ${path.join(dir, ENV_FILE)}`]);
    assert.deepEqual(lineOf(shown.stdout, 'RT_BOARD_NUMBER'), ['RT_BOARD_NUMBER', '7 (local)', `from RT_BOARD_NUMBER in ${path.join(home, '.config', OLD_MACHINE_NAMES.dir, 'dispatch.env')}`]);
    assert.deepEqual(lineOf(shown.stdout, 'RT_SYSTEM_NAME'), ['RT_SYSTEM_NAME', 'Some Trains (env)', 'from RT_SYSTEM_NAME in the environment']);
    assert.deepEqual(lineOf(shown.stdout, 'RT_APP_DIR'), ['RT_APP_DIR', 'apps/web (project)', `from RT_APP_DIR in ${path.join(dir, PRODUCT_FILE)}`]);
    assert.deepEqual(lineOf(shown.stdout, 'RT_SUPABASE_DEV').slice(0, 2), ['RT_SUPABASE_DEV', '(not set)']);

    const one = ask('settings.mjs', 'RT_DATASET');
    assert.equal(one.status, 0, one.stderr);
    assert.equal(one.stdout, 'a_dataset\n');
    assert.equal(ask('settings.mjs', 'boardNumber').stdout, '7\n');
    assert.equal(ask('settings.mjs', 'supabaseDev').status, 1, 'not set: exit 1');
    assert.equal(ask('settings.mjs', 'toString').status, 64, 'a name is one of the registry\'s, never an inherited one');

    const cfg = ask('config.mjs', '--show');
    assert.equal(cfg.status, 0, cfg.stderr);
    assert.deepEqual(lineOf(cfg.stdout, 'RT_DATASET'), ['RT_DATASET', 'a_dataset', `from RT_DATASET in ${path.join(dir, ENV_FILE)}`]);
    assert.deepEqual(lineOf(cfg.stdout, 'RT_SUPABASE_DEV'), ['RT_SUPABASE_DEV', '(not configured)']);

    write(path.join(dir, ENV_FILE), 'RT_DATASET=a_dataset\nRT_DATASET_NAME=x\n');
    for (const file of ['settings.mjs', 'config.mjs']) {
      const bad = ask(file, '--show');
      assert.equal(bad.status, 1, `${file}: a refused line is never "not set"`);
      assert.ok(bad.stderr.includes(`${path.join(dir, ENV_FILE)}, line 2: RT_DATASET_NAME, which no tool reads`), bad.stderr);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});
