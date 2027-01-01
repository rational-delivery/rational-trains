import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { checkoutRoot, ConfigError, ENV_FILE, EXAMPLE_FILE, KEYS, loadConfig, parseEnvFile, parseRemote, FACT_PLACEHOLDERS, placeholdersOf, PLACEHOLDERS, primaryCheckout, renderTemplate } from '../../lib/config.mjs';
import { renderBuild } from '../../ci/cloud-checkout.mjs';
import { FAKE, NAMES_ENV } from '../../lib/test-names.mjs';
import { loadSettings, TEST_CHECKOUT, TEST_REAL_HOME } from '../../lib/settings.mjs';
import { repoOf } from '../../train/watchdog.mjs';
import { repoEnv } from '../../train/signal.mjs';
import { viewName } from '../../quality/check-views.mjs';
import { withHostUrls } from '../../quality/host-url-projections.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { readProduct } from '../../ci/test/fixtures/product.mjs';
import { stubbedPath } from '../../ci/test/fixtures/stubs.mjs';
import { standIn } from '../../ci/test/fixtures/bigquery-tables.mjs';

const root = productRoot();
const CONFIG = path.join(systemRoot(), 'lib/config.mjs');
const NONE = { metadata: () => null, gcloud: () => null, gitRemote: () => null };
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const envText = (vars) => `${Object.entries(vars).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join('\n')}\n`;

function checkout(vars = null) {
  const dir = tmp('rt-config-');
  fs.mkdirSync(path.join(dir, '.git'));
  if (vars) fs.writeFileSync(path.join(dir, ENV_FILE), envText(vars));
  return dir;
}

test('the environment first, then rational-trains.env, then the probes; an empty value is no value', () => {
  const dir = checkout({ RT_GCP_PROJECT: 'file-project', RT_DATASET: 'file_dataset', RT_REPO_OWNER: '', RT_BOARD_NUMBER: '5' });
  try {
    let gcloud = 0;
    const c = loadConfig({ root: dir, env: { RT_GCP_PROJECT: 'env-project', RT_DATASET: '  ' }, probes: { ...NONE, gcloud: () => (gcloud++, 'gcloud-project') } });
    assert.equal(c.project, 'env-project');
    assert.equal(c.sourceOf('project'), 'RT_GCP_PROJECT in the environment');
    assert.equal(c.dataset, 'file_dataset', 'a blank variable is no value: the file has it');
    assert.equal(c.sourceOf('dataset'), `RT_DATASET in ${path.join(dir, ENV_FILE)}`);
    assert.equal(c.boardNumber, 5);
    assert.equal(gcloud, 0, 'a name found earlier asks no probe');
    assert.throws(() => c.repoOwner, (e) => e instanceof ConfigError && /RT_REPO_OWNER/.test(e.message), 'an empty line in the file is no value either');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the probes: the metadata server, then gcloud, for the project; the remote for the repository', () => {
  const calls = [];
  const probes = { metadata: () => (calls.push('metadata'), 'meta-project'), gcloud: () => (calls.push('gcloud'), 'gcloud-project'), gitRemote: () => (calls.push('git'), 'git@github.com:some-owner/some.repo.git') };
  const c = loadConfig({ root: null, env: {}, probes });
  assert.equal(c.project, 'meta-project');
  assert.deepEqual(calls, ['metadata'], 'gcloud is not asked once the metadata server answered');
  assert.equal(c.repo, 'some-owner/some.repo');
  assert.equal(c.sourceOf('repoName'), '`git remote get-url origin`');
  assert.deepEqual(calls, ['metadata', 'git'], 'the remote is read once for both halves');
  assert.equal(loadConfig({ root: null, env: {}, probes: { ...probes, metadata: () => null } }).project, 'gcloud-project');
  assert.throws(() => c.dataset, ConfigError, 'no probe stands in for the dataset');
  assert.throws(() => c.boardNumber, ConfigError);
  assert.throws(() => c.supabaseDev, ConfigError);
  for (const [url, want] of [
    ['https://github.com/o-1/r.name.git', { owner: 'o-1', name: 'r.name' }],
    ['https://someone@github.com/o/r', { owner: 'o', name: 'r' }],
    ['ssh://git@github.com/o/r.git', { owner: 'o', name: 'r' }],
    ['git@github.com:o/r', { owner: 'o', name: 'r' }],
    ['https://gitlab.com/o/r.git', null],
    ['/srv/origin.git', null],
    ['', null],
  ]) assert.deepEqual(parseRemote(url), want, url);
});

test('nothing resolves: one error, naming the file to create', () => {
  const dir = checkout();
  try {
    const c = loadConfig({ root: dir, env: {}, probes: NONE, settings: loadSettings({ env: {}, root: dir, repoRoot: dir, probes: NONE }) });
    for (const key of Object.keys(KEYS)) {
      assert.throws(
        () => c[key],
        (e) => {
          assert.ok(e instanceof ConfigError);
          assert.match(e.message, new RegExp(`\\(${KEYS[key].variable}\\)`));
          assert.ok(e.message.includes(`Create ${path.join(dir, ENV_FILE)} from ${EXAMPLE_FILE}`), e.message);
          assert.match(e.message, /Nothing is assumed in its place\.$/);
          return true;
        },
        key,
      );
    }
    fs.writeFileSync(path.join(dir, ENV_FILE), 'RT_GCP_PROJECT=p-roject\nRT_DATSET=typo\n');
    const d = loadConfig({ root: dir, env: {}, probes: NONE });
    assert.throws(() => d.dataset, (e) => /has no RT_DATASET/.test(e.message) && /RT_DATSET, which no tool reads/.test(e.message) && /Add RT_DATASET=… to /.test(e.message));
    assert.throws(() => d.project, (e) => e instanceof ConfigError && e.message.includes(`${path.join(dir, ENV_FILE)}, line 2: RT_DATSET`));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a value is checked before it is handed out', () => {
  for (const [variable, bad] of [
    ['RT_GCP_PROJECT', 'Ratio-Project'],
    ['RT_GCP_PROJECT', 'p'],
    ['RT_DATASET', 'a-b'],
    ['RT_DATASET', 'x`; DROP'],
    ['RT_REPO_OWNER', 'o/r'],
    ['RT_REPO_NAME', '..'],
    ['RT_REPO_NAME', 'a b'],
    ['RT_BOARD_NUMBER', '0'],
    ['RT_BOARD_NUMBER', '2a'],
    ['RT_SUPABASE_DEV', 'short'],
  ]) {
    const key = Object.keys(KEYS).find((k) => KEYS[k].variable === variable);
    assert.throws(() => loadConfig({ root: null, env: { [variable]: bad }, probes: NONE })[key], (e) => e instanceof ConfigError && e.message.includes(`(${variable}) is not valid`) && e.message.includes('in the environment'), `${variable}=${bad}`);
  }
});

test('derived: the buckets, the repository and a table, from the configured names', () => {
  const c = loadConfig({ root: null, env: NAMES_ENV, probes: NONE });
  assert.equal(c.locksBucket, `${FAKE.project}-train-locks`);
  assert.equal(c.reportsBucket, `${FAKE.project}-test-reports`);
  assert.equal(c.repo, `${FAKE.repoOwner}/${FAKE.repoName}`);
  assert.equal(c.repoUrl, `https://github.com/${FAKE.repoOwner}/${FAKE.repoName}`);
  assert.equal(c.table('cars_latest'), `\`${FAKE.project}.${FAKE.dataset}.cars_latest\``);
  assert.throws(() => c.table('x` UNION SELECT'), ConfigError);
  assert.equal(c.systemName, FAKE.systemName);
});

test('rational-trains.env: the lines a shell and systemd both read, and nothing else', () => {
  assert.deepEqual(parseEnvFile('# a comment\n\nRT_A=one\nexport RT_B="two words"\nRT_C=\'three\'\nRT_D=four # why\nRT_E=\n'), { RT_A: 'one', RT_B: 'two words', RT_C: 'three', RT_D: 'four', RT_E: '' });
  assert.throws(() => parseEnvFile('RT_A=1\nthis is not a line\n', '/x/rational-trains.env'), (e) => e instanceof ConfigError && /\/x\/rational-trains\.env, line 2: not a NAME=value line/.test(e.message));
  const example = parseEnvFile(fs.readFileSync(path.join(root, EXAMPLE_FILE), 'utf8'));
  for (const spec of Object.values(KEYS)) assert.ok(Object.hasOwn(example, spec.variable), spec.variable);
  assert.ok(Object.values(example).every((v) => v === ''), 'the example carries no deployment');
  const ignored = spawnSync('git', ['-C', root, 'check-ignore', '-q', ENV_FILE]);
  if (ignored.error?.code !== 'ENOENT' && fs.existsSync(path.join(root, '.git')) && fs.existsSync(path.join(root, '.gitignore'))) {
    assert.equal(ignored.status, 0, `${ENV_FILE} is gitignored`);
    assert.equal(spawnSync('git', ['-C', root, 'check-ignore', '-q', EXAMPLE_FILE]).status, 1, `${EXAMPLE_FILE} is not`);
  }
  assert.match(readProduct('.gitignore'), /^\/rational-trains\.env$/m);
});

test('a fresh worktree reads the primary checkout\'s file; its own wins; with neither, the error names both', () => {
  const dir = tmp('rt-worktree-');
  try {
    const primary = path.join(dir, 'primary');
    const linked = path.join(dir, 'wt-1');
    fs.mkdirSync(primary);
    const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, stdio: 'ignore' });
    git(primary, 'init', '-q', '-b', 'main');
    git(primary, 'commit', '-q', '--allow-empty', '-m', 'base');
    git(primary, 'worktree', 'add', '-q', linked);
    assert.equal(primaryCheckout(linked), primary);
    assert.equal(primaryCheckout(primary), primary);
    assert.equal(checkoutRoot(path.join(linked, 'rational-trains', 'lib')), linked, 'the root is found from below, not from the working directory');

    assert.throws(() => loadConfig({ root: linked, env: {}, probes: NONE }).dataset, (e) => e.message.includes(path.join(linked, ENV_FILE)) && e.message.includes(`nor ${path.join(primary, ENV_FILE)}`));
    fs.writeFileSync(path.join(primary, ENV_FILE), envText({ RT_DATASET: 'primary_dataset' }));
    const c = loadConfig({ root: linked, env: {}, probes: NONE });
    assert.equal(c.dataset, 'primary_dataset');
    assert.equal(c.sourceOf('dataset'), `RT_DATASET in ${path.join(primary, ENV_FILE)}`);
    fs.writeFileSync(path.join(linked, ENV_FILE), envText({ RT_DATASET: 'own_dataset' }));
    assert.equal(loadConfig({ root: linked, env: {}, probes: NONE }).dataset, 'own_dataset', "the worktree's own file wins");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: #650 a local test run reads the primary checkout's deployment name, and a fixture's fallback stops working under the harness
test("#650 under a test the code's own checkout gives no setting, while a fixture worktree still reads its named primary's", () => {
  assert.equal(process.env[TEST_CHECKOUT], checkoutRoot() ?? '', 'the test lanes import test-names.mjs');
  const harness = { [TEST_REAL_HOME]: '/nowhere' };
  const own = loadSettings({ env: harness, localDir: null, probes: NONE });
  assert.equal(own.envFile(), null, `read ${own.envFile()}`);
  assert.equal(own.get('deployment'), null);
  const dir = tmp('rt-worktree-650-');
  try {
    const primary = path.join(dir, 'primary');
    const linked = path.join(dir, 'wt-650');
    fs.mkdirSync(primary);
    const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, stdio: 'ignore' });
    git(primary, 'init', '-q', '-b', 'main');
    git(primary, 'commit', '-q', '--allow-empty', '-m', 'base');
    git(primary, 'worktree', 'add', '-q', linked);
    fs.writeFileSync(path.join(primary, ENV_FILE), envText({ RT_DEPLOYMENT: 'named-650', RT_DATASET: 'primary_dataset' }));
    const fixture = loadSettings({ env: harness, root: linked, repoRoot: linked, localDir: null, probes: NONE });
    assert.equal(fixture.get('deployment'), 'named-650');
    assert.equal(fixture.get('dataset'), 'primary_dataset');
    assert.equal(fixture.envFile(), path.join(primary, ENV_FILE));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("cron's environment: the file is found from the code's place, not the working directory", () => {
  const dir = checkout();
  const home = tmp('rt-home-');
  try {
    fs.mkdirSync(path.join(dir, 'rational-trains', 'lib'), { recursive: true });
    fs.copyFileSync(CONFIG, path.join(dir, 'rational-trains', 'lib', 'config.mjs'));
    for (const f of ['release.mjs', 'settings.mjs', 'env-names.mjs', 'pin.mjs']) fs.copyFileSync(path.join(systemRoot(), 'lib', f), path.join(dir, 'rational-trains', 'lib', f));
    fs.copyFileSync(path.join(systemRoot(), 'lib/system-root.mjs'), path.join(dir, 'rational-trains', 'lib', 'system-root.mjs'));
    const cron = { HOME: home, LOGNAME: 'test', SHELL: '/bin/sh', PATH: stubbedPath('/usr/bin:/bin') };
    const ask = (...args) => spawnSync(process.execPath, [path.join(dir, 'rational-trains/lib/config.mjs'), ...args], { cwd: home, env: cron, encoding: 'utf8', timeout: 30_000 });
    const none = ask('dataset');
    assert.equal(none.status, 1);
    assert.equal(none.stdout, '');
    assert.equal(none.stderr.trim().split('\n').length, 1, 'one line');
    assert.ok(none.stderr.includes(`Create ${path.join(dir, ENV_FILE)} from ${EXAMPLE_FILE}`), none.stderr);
    fs.writeFileSync(path.join(dir, ENV_FILE), envText(NAMES_ENV));
    for (const [name, want] of [['dataset', FAKE.dataset], ['repo', `${FAKE.repoOwner}/${FAKE.repoName}`], ['locksBucket', `${FAKE.project}-train-locks`], ['boardNumber', FAKE.boardNumber]]) {
      const r = ask(name);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout, `${want}\n`, name);
    }
    const shown = ask('--show');
    assert.equal(shown.status, 0, shown.stderr);
    assert.match(shown.stdout, new RegExp(`^RT_DATASET +${FAKE.dataset} +from RT_DATASET in ${path.join(dir, ENV_FILE).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
    assert.equal(ask('nonsense').status, 64);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('a template: every placeholder filled, a misspelt one refused', () => {
  const c = loadConfig({ root: null, env: NAMES_ENV, probes: NONE });
  assert.equal(renderTemplate('SELECT 1 FROM `{{project}}.{{dataset}}.t` -- {{ repo_url }}/issues', c), `SELECT 1 FROM \`${FAKE.project}.${FAKE.dataset}.t\` -- https://github.com/${FAKE.repoOwner}/${FAKE.repoName}/issues`);
  assert.equal(renderTemplate('no braces at all, ${x} and $PROJECT_ID stay', loadConfig({ root: null, env: {}, probes: NONE })), 'no braces at all, ${x} and $PROJECT_ID stay', 'nothing to fill asks nothing');
  assert.throws(() => renderTemplate('`{{projcet}}.x`', c), (e) => e instanceof ConfigError && /unknown placeholder \{\{projcet\}\}/.test(e.message));
  assert.throws(() => renderTemplate('{{dataset}}', loadConfig({ root: null, env: {}, probes: NONE })), ConfigError);
  assert.deepEqual(placeholdersOf('{{a}} {{b}} {{a}}'), ['a', 'b']);
});

const TEMPLATES = [
  ...fs.readdirSync(path.join(systemRoot(), 'quality/views')).map((f) => `${systemPrefix()}quality/views/${f}`),
  `${systemPrefix()}ci/cloudbuild-tests.yaml`,
  `${systemPrefix()}ci/cloudbuild-sweep.yaml`,
  `${systemPrefix()}ci/cloudbuild-e2e.yaml`,
  `${systemPrefix()}ci/cloudbuild-runner.yaml`,
  `${systemPrefix()}ci/coverage-daily-build.json`,
  `${systemPrefix()}ci/nightly-train-build.json`,
  `${systemPrefix()}cloud-reviewer/cloudbuild.yaml`,
];

test('the templates: known placeholders only, every table under the configured project', () => {
  const c = loadConfig({ root: null, env: NAMES_ENV, probes: NONE });
  for (const file of TEMPLATES) {
    const text = withHostUrls(fs.readFileSync(path.join(root, file), 'utf8'), 'bigquery');
    for (const name of placeholdersOf(text)) assert.ok(Object.hasOwn(PLACEHOLDERS, name) || Object.hasOwn(FACT_PLACEHOLDERS, name) || (file.endsWith('-build.json') && ['checkout_remote', 'checkout_known_hosts'].includes(name)), `${file}: {{${name}}}`);
    const rendered = renderBuild(text, c);
    assert.doesNotMatch(rendered, /\{\{|\}\}/, file);
    if (file.endsWith('.json')) assert.doesNotThrow(() => JSON.parse(rendered), file);
    if (!file.endsWith('.sql')) {
      assert.ok(placeholdersOf(text).includes('project'), `${file}: names its project from the config`);
      continue;
    }
    const view = path.basename(file, '.sql');
    assert.equal(viewName(text), view, `${file} creates the view it is named for`);
    for (const [, ref] of text.replace(/--[^\n]*/g, '').matchAll(/`([^`\n]*\.[^`\n]*)`/g)) {
      assert.match(ref, /^\{\{project\}\}\.(\{\{dataset\}\}|billing_export)\.[A-Za-z0-9_]+$/, `${file}: \`${ref}\``);
    }
    assert.match(rendered, new RegExp(`CREATE OR REPLACE VIEW \`${FAKE.project}\\.${FAKE.dataset}\\.${view}\``));
  }
});

function fakeBq() {
  const dir = tmp('rt-bq-');
  const log = path.join(dir, 'calls.jsonl');
  fs.writeFileSync(path.join(dir, 'bq'), `#!${process.execPath}\nconst fs = require('fs');\nlet sql = '';\ntry { sql = fs.readFileSync(0, 'utf8'); } catch {}\nfs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), sql }) + '\\n');\n`, { mode: 0o755 });
  return { dir, calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []), done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('setup.sh renders each view from the config, and sends nothing without one', () => {
  const bq = fakeBq();
  const box = tmp('rt-setup-');
  try {
    const run = (cwd, script, env) => spawnSync('bash', [script, '--views', 'v_cars', 'cars_latest'], { cwd, env: { ...env, PATH: `${bq.dir}:${process.env.PATH}` }, encoding: 'utf8', timeout: 60_000 });
    const journal = standIn(tmp('rt-journal-'), { tables: {} });
    const r = run(root, path.join(systemRoot(), 'quality/setup.sh'), { ...process.env, ...journal.env });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(bq.calls().every((c) => c.args.includes(`--project_id=${FAKE.project}`) && !c.args.includes('query')), 'setup.sh itself sends no view');
    const sent = journal.requests().filter((q) => q.method === 'POST');
    assert.deepEqual(sent.map((q) => q.body.tableReference), ['cars_latest', 'v_cars'].map((tableId) => ({ projectId: FAKE.project, datasetId: FAKE.dataset, tableId })));
    for (const q of sent) assert.doesNotMatch(q.body.view.query, /\{\{/);
    assert.match(sent[0].body.view.query, new RegExp(`FROM \`${FAKE.project}\\.${FAKE.dataset}\\.cars\``));
    assert.match(sent[1].body.view.query, /CONCAT\('https:\/\/github\.com\/', c\.repo, '\/issues\/'/, "v_cars's links name the row's own repository");
    assert.ok(!sent[1].body.view.query.includes(`${FAKE.repoOwner}/${FAKE.repoName}`), "v_cars names no repository of the checkout's");

    for (const rel of ['quality/setup.sh', 'lib/config.mjs', 'lib/release.mjs', 'lib/settings.mjs', 'lib/env-names.mjs', 'lib/pin.mjs', 'lib/system-root.mjs']) {
      fs.mkdirSync(path.dirname(path.join(box, 'rational-trains', rel)), { recursive: true });
      fs.copyFileSync(path.join(systemRoot(), rel), path.join(box, 'rational-trains', rel));
    }
    fs.cpSync(path.join(systemRoot(), 'quality/views'), path.join(box, 'rational-trains/quality/views'), { recursive: true });
    const bare = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('RT_')));
    const before = bq.calls().length;
    const refused = run(box, path.join(box, 'rational-trains/quality/setup.sh'), { ...bare, RT_GCP_PROJECT: FAKE.project });
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /The BigQuery dataset of the journal is not configured \(RT_DATASET\)/);
    assert.match(refused.stderr, /rational-trains\.env/);
    assert.equal(bq.calls().length, before, 'bq was never called');
  } finally {
    bq.done();
    fs.rmSync(box, { recursive: true, force: true });
  }
});

test("the watchdog's repository: the heartbeat's, else the environment's, else none", () => {
  assert.equal(repoOf('o/r.x'), 'o/r.x');
  assert.equal(repoOf(null, { RT_REPO_OWNER: 'e', RT_REPO_NAME: 'r' }), 'e/r');
  assert.equal(repoOf('not a repo; rm', { RT_REPO_OWNER: 'e', RT_REPO_NAME: 'r' }), 'e/r');
  assert.equal(repoOf(undefined, {}), null);
  assert.equal(repoOf('--repo=x/y', {}), null);
  assert.deepEqual(repoEnv(), { RT_REPO_OWNER: FAKE.repoOwner, RT_REPO_NAME: FAKE.repoName, RT_SYSTEM_NAME: FAKE.systemName });
  assert.deepEqual(
    repoEnv(() => loadConfig({ root: null, env: {}, probes: NONE })),
    {},
    'no repository configured: the push still goes, without a link',
  );
});
