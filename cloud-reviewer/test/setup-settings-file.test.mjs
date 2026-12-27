import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ConfigError, ENV_FILE, loadSettings, PRODUCT_FILE, REGISTRY } from '../../lib/settings.mjs';
import { applyFile, gitignored, planFile } from '../../lib/settings-file.mjs';

const KEY = ['sk', 'ant', 'api03', 'Zq9'.repeat(14)].join('-');
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const EXAMPLE = [
  '# ---- Claude (required) ----',
  '# ANTHROPIC_API_KEY=',
  '# ---- GitHub (required) ----',
  'RT_REPO_OWNER=',
  'RT_REPO_NAME=',
  '# ---- Google Cloud (the cloud preset) ----',
  'RT_GCP_PROJECT=',
  '# ---- Notifications (optional) ----',
  'NTFY_SERVER=',
  '# ---- project ----',
].join('\n');
const PERSON = [
  '# my own notes, kept as written',
  '',
  '# ---- Claude (required: the subscription) ----',
  `ANTHROPIC_API_KEY=${KEY}`,
  '',
  '# ---- GitHub (required) ----',
  '# RT_REPO_NAME=',
  'RT_REPO_OWNER=old-owner   # who owns it',
  '',
  '# ---- Notifications (optional: the push to a phone, #984) ----',
  'NTFY_SERVER=https://ntfy.example',
  '',
  '# ---- project ----',
  'MY_APP_TOKEN=keep-me-as-is',
  '',
].join('\n');

/** @param {string} text @param {number} [mode] */
function scratch(text, mode = 0o644) {
  const dir = tmp('settings-file-');
  const file = path.join(dir, ENV_FILE);
  fs.writeFileSync(file, text);
  fs.chmodSync(file, mode);
  return { dir, file };
}
const local = (file, entries, o = {}) => planFile({ file, level: 'local', entries, example: EXAMPLE, ...o });
const loaderOf = (dir) => loadSettings({ env: {}, root: dir, repoRoot: dir, localDir: null });
/** @param {string} message */
const afterWhere = (message) => message.slice(message.indexOf(': ') + 2);

// protects: a second run of the wizard changes nothing, and a dry run (the plan alone) never touches the disk
test('#195 planning the same entries twice gives changed: false and writes nothing; a plan alone never writes', () => {
  const { dir, file } = scratch(PERSON);
  const entries = [{ variable: 'RT_REPO_OWNER', value: 'acme' }, { variable: 'RT_GCP_PROJECT', value: 'none' }];
  const first = local(file, entries);
  assert.equal(first.changed, true);
  assert.equal(fs.readFileSync(file, 'utf8'), PERSON, 'the plan wrote');
  assert.equal(applyFile(first), true);
  const written = fs.statSync(file);
  const second = local(file, entries);
  assert.deepEqual([second.changed, second.diff, second.after], [false, [], first.after]);
  assert.equal(applyFile(second), false);
  assert.equal(fs.statSync(file).ino, written.ino, 'an unchanged plan wrote the file');
  assert.deepEqual(fs.readdirSync(dir), [ENV_FILE], 'a partial file was left beside it');

  const missing = path.join(tmp('settings-file-dry-'), ENV_FILE);
  assert.equal(local(missing, entries).changed, true);
  assert.equal(fs.existsSync(missing), false);
});

// protects: the person's key, comments and project keys are never moved or changed, and the diff shows no key
test('#195 a write keeps the key line, every comment and the lines below the project line byte for byte; the diff never shows the key', () => {
  const { file } = scratch(PERSON);
  const plan = local(file, [{ variable: 'RT_REPO_OWNER', value: 'acme' }, { variable: 'RT_REPO_NAME', value: 'app' }, { variable: 'RT_GCP_PROJECT', value: 'none' }]);
  applyFile(plan);
  assert.equal(
    fs.readFileSync(file, 'utf8'),
    PERSON.replace('# RT_REPO_NAME=\nRT_REPO_OWNER=old-owner', '# RT_REPO_NAME=\nRT_REPO_NAME=app\nRT_REPO_OWNER=acme').replace(
      '\n# ---- Notifications',
      '\n# ---- Google Cloud (the cloud preset) ----\nRT_GCP_PROJECT=none\n\n# ---- Notifications',
    ),
  );
  assert.deepEqual(plan.diff, ['+ RT_REPO_NAME=app', '- RT_REPO_OWNER=old-owner   # who owns it', '+ RT_REPO_OWNER=acme   # who owns it', '+ # ---- Google Cloud (the cloud preset) ----', '+ RT_GCP_PROJECT=none']);
  assert.equal(loaderOf(path.dirname(file)).atLevel('repoOwner', 'local'), 'acme');
});

// protects: the writer can never produce a file the loader refuses, nor write a key, and a refusal writes nothing
test("#195 a secret, an unknown name, a refused value and a project key aimed at the env file are refused in the loader's words", () => {
  const { dir, file } = scratch(PERSON);
  /** @param {object[]} entries @param {string} words */
  const refused = (entries, words, o = {}) =>
    assert.throws(
      () => local(file, entries, o),
      (e) => e instanceof ConfigError && e.message.includes(words) && !e.message.includes(KEY),
      words,
    );
  refused([{ variable: 'RT_REPO_OWNER', value: 'acme' }, { variable: 'ANTHROPIC_API_KEY', value: KEY }], 'the wizard never writes a key');
  refused([{ variable: 'WATCHDOG_NOTIFY_CMD', value: '/opt/rt/notify.sh' }], 'the wizard never writes a key');
  refused([{ variable: 'NTFY_TOPIC', value: 'a-topic', builtValue: true }], 'the wizard never writes a key');
  refused([{ variable: 'RT_REPO_OWNR', value: 'acme' }], 'RT_REPO_OWNR, which no tool reads: a misspelt name? The nearest known one is RT_REPO_OWNER');
  refused([{ variable: 'RT_DATASET', value: 'not a dataset' }], 'the BigQuery dataset of the journal (RT_DATASET) is not valid: "not a dataset"');
  refused([{ variable: 'RT_REPO_OWNER', value: 'acme' }], 'writes rational-trains.env at the local level', { level: 'project' });

  const misplaced = scratch('RT_APP_DIR=apps/web\n');
  const loader = (() => {
    try {
      loaderOf(misplaced.dir).check();
    } catch (error) {
      return error.message;
    }
  })();
  assert.throws(() => local(file, [{ variable: 'RT_APP_DIR', value: 'apps/web' }]), (e) => afterWhere(e.message) === afterWhere(loader) && e.message.includes(PRODUCT_FILE));
  assert.equal(fs.readFileSync(file, 'utf8'), PERSON);
  assert.deepEqual(fs.readdirSync(dir), [ENV_FILE]);
});

// protects: the env file is never left readable by others, and a write the loader would refuse leaves the old text
test('#195 the written env file is mode 600, and a write the loader would refuse is rolled back to the text it read', () => {
  const { file } = scratch(PERSON, 0o644);
  applyFile(local(file, [{ variable: 'RT_REPO_OWNER', value: 'acme' }]));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  const before = fs.readFileSync(file, 'utf8');
  const looser = [...REGISTRY, { key: 'madeUp', variable: 'RT_MADE_UP', levels: ['local'], valid: /^x$/, what: 'a name only this test knows', readers: [] }];
  assert.throws(() => applyFile(local(file, [{ variable: 'RT_MADE_UP', value: 'x' }], { registry: looser })), (e) => e instanceof ConfigError && e.message.includes('RT_MADE_UP, which no tool reads'));
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  const fresh = path.join(tmp('settings-file-new-'), ENV_FILE);
  assert.throws(() => applyFile(local(fresh, [{ variable: 'RT_MADE_UP', value: 'x' }], { registry: looser })), ConfigError);
  assert.equal(fs.existsSync(fresh), false);

  const stale = local(file, [{ variable: 'RT_REPO_OWNER', value: 'other' }]);
  fs.writeFileSync(file, before.replace('# my own notes', '# my own notes, edited since'));
  assert.throws(() => applyFile(stale), /changed since its plan was made/);
  assert.match(fs.readFileSync(file, 'utf8'), /edited since/);
});

// protects: a first run creates a file a shell and the loader both read, grouped as the example is, the notify command hidden
test("#195 a missing env file is created with the wizard's header, each name under its group in the example's order, a built notify command hidden in the diff", () => {
  const dir = tmp('settings-file-new-');
  const file = path.join(dir, ENV_FILE);
  const command = '/opt/rt/notify.sh --quiet';
  const plan = planFile({
    file,
    level: 'local',
    entries: [
      { variable: 'RT_GCP_PROJECT', value: 'none' },
      { variable: 'RT_REPO_OWNER', value: 'acme' },
      { variable: 'RT_SYSTEM_NAME', value: "Owner's Trains" },
      { variable: 'WATCHDOG_NOTIFY_CMD', value: command, builtValue: true },
    ],
  });
  assert.equal(plan.before, null);
  assert.ok(plan.diff.includes('+ WATCHDOG_NOTIFY_CMD=(a secret, not shown)'), plan.diff.join('\n'));
  assert.ok(!plan.diff.join('\n').includes(command));
  applyFile(plan);
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  assert.match(lines[0], /^# rational-trains\.env: written by \S*train\/setup\/wizard\.mjs/);
  const headers = lines.filter((l) => l.startsWith('# ----')).map((l) => l.replace(/ \(.*/, ''));
  assert.deepEqual(headers, ['# ---- GitHub', '# ---- Google Cloud', '# ---- Notifications']);
  const at = ['RT_REPO_OWNER=acme', `RT_SYSTEM_NAME="Owner's Trains"`, 'RT_GCP_PROJECT=none'].map((l) => lines.indexOf(l));
  assert.ok(at[0] < at[1] && at[1] < at[2], lines.join('\n'));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  const settings = loaderOf(dir);
  assert.deepEqual([settings.get('systemName'), settings.get('notifyCommand'), settings.get('repoOwner')], ["Owner's Trains", command, 'acme']);
  const shell = spawnSync('bash', ['-c', 'set -a; . "$1"; printf "%s|%s" "$RT_SYSTEM_NAME" "$WATCHDOG_NOTIFY_CMD"', 'sh', file], { encoding: 'utf8' });
  assert.equal(shell.stdout, `Owner's Trains|${command}`);
});

// protects: the product file keeps its line endings, comments and mode, its new names at the end
test('#195 the product file takes a changed value in place and a missing name at its end, its comment, line endings and mode kept', () => {
  const dir = tmp('settings-file-product-');
  const file = path.join(dir, PRODUCT_FILE);
  fs.writeFileSync(file, 'RT_APP_DIR=apps/web\r\nexport RT_QA_DIR="qa"  # the flows\r\n# a note\r\n');
  fs.chmodSync(file, 0o664);
  const entries = [{ variable: 'RT_QA_DIR', value: 'e2e' }, { variable: 'RT_VERSION_LINE', value: '1.0' }, { variable: 'RT_APP_DIR', value: 'apps/web' }];
  const plan = planFile({ file, level: 'project', entries });
  assert.equal(plan.after, 'RT_APP_DIR=apps/web\r\nexport RT_QA_DIR=e2e  # the flows\r\n# a note\r\nRT_VERSION_LINE=1.0\r\n');
  assert.deepEqual(plan.diff, ['- export RT_QA_DIR="qa"  # the flows', '+ export RT_QA_DIR=e2e  # the flows', '+ RT_VERSION_LINE=1.0']);
  applyFile(plan);
  assert.equal(fs.statSync(file).mode & 0o777, 0o664);
  const settings = loaderOf(dir);
  assert.deepEqual([settings.atLevel('qaDir', 'project'), settings.atLevel('versionLine', 'project')], ['e2e', '1.0']);
  assert.equal(planFile({ file, level: 'project', entries }).changed, false);
});

// protects: a worktree reading its primary checkout's env file whole never gets one of its own that hides those keys
test("#195 no env file is created in a linked worktree whose primary checkout has one", () => {
  const primary = tmp('settings-file-primary-');
  const worktree = tmp('settings-file-worktree-');
  const gitdir = path.join(primary, '.git', 'worktrees', 'wt');
  fs.mkdirSync(gitdir, { recursive: true });
  fs.writeFileSync(path.join(gitdir, 'commondir'), '../..\n');
  fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${gitdir}\n`);
  fs.writeFileSync(path.join(primary, ENV_FILE), `ANTHROPIC_API_KEY=${KEY}\n`);
  const entries = [{ variable: 'RT_REPO_OWNER', value: 'acme' }];
  assert.throws(() => local(path.join(worktree, ENV_FILE), entries), (e) => e instanceof ConfigError && e.message.includes(`reads ${path.join(primary, ENV_FILE)} whole`));
  assert.equal(local(path.join(primary, ENV_FILE), entries).changed, true);
});

// protects: the wizard's steps can tell a tracked env file (❌) from an ignored one
test('#195 gitignored is true for an ignored env file, false for one git tracks or does not ignore, null outside a repository', () => {
  const dir = tmp('settings-file-git-');
  const git = (...args) => assert.equal(spawnSync('git', ['-C', dir, ...args], { stdio: 'ignore' }).status, 0, args.join(' '));
  git('init', '-q');
  fs.writeFileSync(path.join(dir, ENV_FILE), 'RT_REPO_OWNER=acme\n');
  assert.equal(gitignored(dir, ENV_FILE), false);
  fs.writeFileSync(path.join(dir, '.gitignore'), `${ENV_FILE}\n`);
  assert.equal(gitignored(dir, ENV_FILE), true);
  git('add', '-f', ENV_FILE);
  assert.equal(gitignored(dir, ENV_FILE), false);
  assert.equal(gitignored(tmp('settings-file-nogit-'), ENV_FILE), null);
});
