import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { journalTables, tableSchema } from '../../quality/sqlite-schema.mjs';
import { trial } from '../../train/update-trial.mjs';
import { copySystem } from './fixtures/product.mjs';
import { standIn } from './fixtures/bigquery-tables.mjs';

const LABEL = "the journal's tables carry repo";
const NEW_TABLE = 'finding_actions';
const FROM = '0.8.4';
const TO = '0.8.5';
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

// File descriptors also work in sandboxes where Node cannot open pipe handles.
// The command, arguments, environment and exit status stay those of the CLI.
function runCommand(cmd, args, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'table-command-2414-'));
  const files = ['stdout', 'stderr'].map(name => path.join(dir, name));
  const fds = files.map(file => fs.openSync(file, 'w'));
  try {
    const r = spawnSync(cmd, args, { ...options, env: { ...process.env, ...options.env },
      timeout: 30_000, stdio: ['ignore', ...fds] });
    return { status: r.status, stdout: fs.readFileSync(files[0], 'utf8'),
      stderr: fs.readFileSync(files[1], 'utf8') + String(r.error ?? '') };
  } finally {
    fds.forEach(fd => fs.closeSync(fd));
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Run the actual deployment CLI so the trial's arguments/environment reach its
// actual reader. Only accounts and BigQuery are replaced; the journal verdict,
// its words, and the trial's decision are production code.
const READERS = `
  import cp from 'node:child_process';
  import { syncBuiltinESMExports } from 'node:module';
  import fs from 'node:fs';
  const exec = cp.execFileSync;
  cp.execFileSync = (file, args, options) => {
    if (file === 'git') return exec(file, args, options);
    if (file === 'gcloud' && args[0] === 'auth' && args[1] === 'print-access-token') return 'stand-in-token\\n';
    throw new Error('an unrelated account/command is outside this fixture');
  };
  syncBuiltinESMExports();
  const tablesFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (!url.startsWith('https://bigquery.googleapis.com/'))
      throw new Error('no network in the journal regression fixture');
    const body = init.body == null ? null : JSON.parse(String(init.body));
    if (body?.query?.includes('INFORMATION_SCHEMA.COLUMNS')) {
      const { tables } = JSON.parse(fs.readFileSync(process.env.BQ_TABLES_FILE, 'utf8'));
      const rows = Object.entries(tables).map(([name, resource]) => ({ f: [
        { v: name }, { v: resource.schema.fields.some(f => f.name === 'repo') ? '1' : '0' }
      ] }));
      return new Response(JSON.stringify({ jobComplete: true,
        schema: { fields: [{ name: 'table_name' }, { name: 'repo' }] }, rows }),
        { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return tablesFetch(input, init);
  };
`;

function fixture(t, { installer = true, unkeyed = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'new-table-2414-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const seed = copySystem(path.join(dir, 'release'), {
    tests: false,
    skip: rel => rel.split('/')[0].startsWith('.'),
  });
  const schema = path.join(seed, 'quality/schema', `${NEW_TABLE}.json`);
  const newSchema = fs.readFileSync(schema);
  // The installed release does not yet know the new table. The target's check
  // and installer both discover schemas from the candidate tree, as in a release.
  fs.rmSync(schema);
  write(path.join(seed, 'VERSION'), `${FROM}\n`);
  git(seed, 'init', '-q', '-b', 'main');
  git(seed, 'add', '.');
  git(seed, 'commit', '-qm', 'installed release fixture');
  git(seed, 'branch', 'installed');
  write(schema, newSchema);
  write(path.join(seed, 'VERSION'), `${TO}\n`);
  if (!installer) fs.rmSync(path.join(seed, 'quality/journal-install.mjs'));
  git(seed, 'add', '.');
  git(seed, 'commit', '-qm', 'target release adds a table');
  git(seed, 'tag', `v${TO}`);
  const repo = path.join(dir, 'factory');
  git(dir, 'clone', '-q', '-b', 'installed', seed, repo);

  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  const tables = Object.fromEntries(journalTables().filter(name => name !== NEW_TABLE).map(name => [name, { type: 'TABLE', schema: { fields: tableSchema(name) } }]));
  if (unkeyed) tables[unkeyed].schema.fields = tables[unkeyed].schema.fields.filter(f => f.name !== 'repo');
  const cloud = standIn(dir, { tables, rows: {} });
  const readers = path.join(dir, 'readers.mjs');
  write(readers, READERS);
  const env = {
    ...process.env, ...cloud.env, HOME: home, RT_PRODUCT_ROOT: repo,
    RT_DEPLOYMENT: 'fixture-factory', RT_GCP_PROJECT: 'example-project', RT_DATASET: 'example_dataset',
    RT_REPO_OWNER: 'example-owner', RT_REPO_NAME: 'example-repo', RT_PRIMARY_FOLLOWS_MAIN: 'no',
    RT_GCP_ACCOUNT: '', RT_TICKS_HOME: home,
    NODE_OPTIONS: `${cloud.env.NODE_OPTIONS} --import=${pathToFileURL(readers).href}`,
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  };
  const checks = [];
  let smokeRan = false;
  const check = (args, options) => {
    const root = args[args.indexOf('--root') + 1];
    const r = runCommand(process.execPath, args, { ...options, env: { ...env, ...options?.env, RT_PRODUCT_ROOT: root } });
    const line = r.stdout.split('\n').find(l => l.includes(` ${LABEL}:`));
    assert.ok(line, `the real settings command must run its table item: ${r.stdout}\n${r.stderr}`);
    checks.push(line);
    // Other deployment items (logins, crontab, labels) are outside this bug.
    return { status: line.includes('❌') ? 1 : 0, stdout: `${line}\n`, stderr: '' };
  };
  const run = (cmd, args, options) => {
    if (args[0]?.endsWith('train/deployment.mjs')) return check(args, options);
    if (args[0]?.endsWith('train/update-migrate.mjs')) return {
      status: 0, stderr: '', stdout: JSON.stringify({ ok: true, files: [], steps: [], localDir: null,
        machine: { ok: true, lines: ['nothing written: the journal waits for activation'] } }),
    };
    if (args[0]?.endsWith('ci/system-smoke.mjs')) {
      smokeRan = true;
      return { status: 0, stdout: 'system smoke: ok\n', stderr: '' };
    }
    return runCommand(cmd, args, { ...options, env: { ...env, ...options?.env } });
  };
  const result = trial({ repo, tag: `v${TO}`, deployment: env.RT_DEPLOYMENT, run, env });
  return { dir, repo, env, cloud, checks, result, check, smokeRan };
}

test('[2414-ed0e8b] a BigQuery trial passes a missing table made by the target machine step without writing the journal', t => {
  const w = fixture(t);
  const lines = w.result.lines.join('\n');
  assert.equal(w.checks.length, 2, lines);
  assert.match(w.checks[0], /✅/, 'the installed release is healthy with its older table set');
  assert.equal(w.cloud.tables()[NEW_TABLE], undefined, 'the trial leaves the new table for activation');
  assert.ok(w.cloud.requests().every(r => r.table == null || r.method === 'GET'), 'the trial sends no table write');
  assert.equal(fs.readFileSync(path.join(w.repo, 'VERSION'), 'utf8').trim(), FROM);
  assert.equal(w.result.ok, true, lines);
  assert.doesNotMatch(w.checks[1], /❌/, 'the target check must read the table as work its machine step will do');
  assert.match(w.checks[1], /machine|activation|install|step/i, 'the check explains why the table is pending');
  assert.equal(w.smokeRan, true, 'the update progresses beyond settings');
});

test('[2414-807c4a] activation makes the deferred table and its following BigQuery settings check is green', t => {
  const w = fixture(t);
  const target = w.result.worktree;
  // Use activation's real machine routine and real table installer. Stand in
  // for unrelated installers; no watchdog, account or service is needed outside
  // this fixture's HOME. An empty migration list isolates the additive install.
  const machine = path.join(w.dir, 'activate-machine.mjs');
  write(machine, `
    import { spawnSync } from 'node:child_process';
    import fs from 'node:fs';
    import { pathToFileURL } from 'node:url';
    const { migrateMachine } = await import(pathToFileURL(process.argv[2]).href);
    const run = (cmd, args, options) => {
      if (args[0].endsWith('quality/journal-install.mjs') && args[1] === '--tables') {
        const out = fs.openSync(process.env.TABLE_INSTALL_OUT, 'w');
        try {
          const r = spawnSync(cmd, args, { ...options, env: { ...process.env, ...options?.env }, stdio: ['ignore', out, out] });
          return { status: r.status, stdout: fs.readFileSync(process.env.TABLE_INSTALL_OUT, 'utf8'), stderr: '' };
        } finally { fs.closeSync(out); }
      }
      return { status: 0, stderr: '', stdout: JSON.stringify({ ok: true, store: 'bigquery', did: [], left: [] }) };
    };
    console.log(JSON.stringify(migrateMachine({ from: '${FROM}', to: '${TO}',
      env: process.env, list: [], refresh: false, run })));
  `);
  const activated = runCommand(process.execPath, [machine, path.join(target, 'train/update-migrate.mjs')], {
    cwd: target, env: { ...w.env, RT_PRODUCT_ROOT: target, TABLE_INSTALL_OUT: path.join(w.dir, 'table-install.out') },
  });
  assert.equal(activated.status, 0, activated.stdout + activated.stderr);
  const result = JSON.parse(activated.stdout.trim().split('\n').at(-1));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(w.cloud.requests().some(r => r.method === 'POST' && r.table === NEW_TABLE), 'the machine step creates the target release table');
  assert.ok(w.cloud.tables()[NEW_TABLE].schema.fields.some(f => f.name === 'repo'));
  const checked = w.check([path.join(target, 'train/deployment.mjs'), '--check', '--root', target], { env: w.env });
  assert.equal(checked.status, 0, checked.stdout);
  assert.match(checked.stdout, /✅/);
  assert.doesNotMatch(checked.stdout, /machine|activation|not yet/i, 'the ordinary check now observes the table itself');
});

test('[2414-0db51e] a missing table still blocks when the target release has no table installer', t => {
  const w = fixture(t, { installer: false });
  const lines = w.result.lines.join('\n');
  assert.equal(w.checks.length, 2, lines);
  assert.match(w.checks[0], /✅/);
  assert.match(w.checks[1], /❌/);
  assert.deepEqual([w.result.ok, w.result.step, w.smokeRan], [false, 'settings', false], lines);
  assert.equal(w.cloud.tables()[NEW_TABLE], undefined);
});

test('[2414-0db51e] deferring a new table never hides an existing table without its repo column', t => {
  const w = fixture(t, { unkeyed: 'cars' });
  // The old release already sees cars as broken; a direct target check must
  // still report it red, even though finding_actions can be made at activation.
  const checked = w.check([path.join(w.result.worktree, 'train/deployment.mjs'), '--check', '--root', w.result.worktree], { env: w.env });
  assert.equal(checked.status, 1, checked.stdout);
  assert.match(checked.stdout, /❌/);
});
