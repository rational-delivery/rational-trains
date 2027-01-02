import { NAMES_ENV, REPO } from '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { itemPlace } from '../../lib/boundary.mjs';
import { loadConfig, renderTemplate } from '../../lib/config.mjs';
import { recordInstall } from '../../lib/files.mjs';
import { systemRepo } from '../../lib/product.mjs';
import { ENV_FILE, isValid, loadSettings, PRODUCT_FILE, REGISTRY } from '../../lib/settings.mjs';
import { SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { OLD_WORKTREE_PREFIX } from '../../lib/product.mjs';
import { issueOf, worktreePrefix } from '../../quality/sessions.mjs';
import { migrateSettings } from '../../train/update-migrate.mjs';
import { copySystem } from './fixtures/product.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'early-settings-2001-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const [FROM, TO] = ['0.7.47', '0.8.0'];
const PRODUCT = 'RT_APP_DIR=.\nRT_VERSION_LINE=0.5\n';
const read = (/** @type {string} */ f) => fs.readFileSync(f, 'utf8');
const linesOf = (/** @type {string} */ text, /** @type {string} */ name) => text.split('\n').filter((l) => l.startsWith(`${name}=`));

/** @param {string} tag */
function world(tag, { product = PRODUCT, envFile = '', env = /** @type {Record<string, string>} */ ({}) } = {}) {
  const base = fs.mkdtempSync(path.join(dir, `${tag}-`));
  const [root, home] = ['product', 'home'].map((n) => path.join(base, n));
  for (const d of [root, home]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(root, PRODUCT_FILE), product);
  fs.writeFileSync(path.join(root, ENV_FILE), envFile);
  return { root, home, conf: path.join(root, PRODUCT_FILE), env: { ...NAMES_ENV, HOME: home, RT_PRODUCT_ROOT: root, ...env } };
}

/** The code host's answer for the repository. @param {string} type @param {string} login */
const repository = (type, login) => ({ status: 0, stdout: JSON.stringify({ owner: { type, login }, name: 'example-product', html_url: `https://github.com/${REPO}`, visibility: 'private' }) });

function stand({ grants = /** @type {object[]} */ ([]), views = /** @type {object[]} */ ([]), owner = repository('User', 'Example-Owner'), broken = false } = {}) {
  const asked = { journal: /** @type {string[]} */ ([]), run: /** @type {string[]} */ ([]) };
  const journal = (/** @type {string} */ sql) => {
    asked.journal.push(sql);
    if (broken) throw new Error('the journal could not be read: exit 1');
    return sql.includes('INFORMATION_SCHEMA.VIEWS') ? views : sql.includes('train_inputs') ? grants : [];
  };
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args) => (asked.run.push([cmd, ...args].join(' ')), owner);
  return { asked, readers: { journal, run } };
}

const migrate = (/** @type {ReturnType<typeof world>} */ w, /** @type {ReturnType<typeof stand>} */ s) => migrateSettings({ root: w.root, from: FROM, to: TO, env: w.env, readers: s.readers });
const settingsOf = (/** @type {ReturnType<typeof world>} */ w) => loadSettings({ env: w.env, root: w.root, repoRoot: w.root });
const grant = (/** @type {string | null} */ repo, /** @type {string} */ by) => ({ repo, value: `digest 0f3a9c at 2026-11-02T09:00:00Z by ${by}` });

// protects: a key a car of 0.8.0 reads that is not registered, sits at another level, takes a value it cannot read, or is off the settings page
test('[2001-c1dc6a] every key 0.8.0 adds is registered at the project level with its validation, readers and unset meaning, and the settings page lists it', () => {
  const page = read(path.join(systemRoot(), 'docs/designs/rational-trains-settings.md'));
  const samples = {
    RT_BILLING_EXPORT: [['example-project.billing_export.gcp_billing_export_v1_0A', 'none'], ['billing_export.gcp_table', 'example-project.billing_export', 'example-project.billing export.t']],
    RT_OWNERS: [['example-owner', 'example-owner,second-login,third.one'], ['example-owner, second-login', 'one,ONE', ',one', 'none', 'NONE']],
    RT_WORKTREE_PREFIX: [['shop-wt-', OLD_WORKTREE_PREFIX], ['shop-', 'Shop-wt-', '-wt-', 'shop-wt']],
    RT_REPORT_QUERIES: [['report/product-queries.sql', 'none'], ['/etc/queries.sql']],
    RT_TRIPWIRE_PATHS: [['supabase/** policies/*.sql', 'none'], ['a  b', 'a a']],
  };
  for (const [variable, [good, bad]] of Object.entries(samples)) {
    const e = REGISTRY.find((x) => x.variable === variable);
    assert.ok(e, variable);
    assert.deepEqual(e.levels, ['project'], variable);
    assert.ok(e.readers.length > 0 && /unset|none/.test(e.what), variable);
    for (const v of good) assert.ok(isValid(e, v), `${variable}=${v}`);
    for (const v of bad) assert.ok(!isValid(e, v), `${variable}=${v} is refused`);
    assert.match(page, new RegExp(`^\\| \`${variable}\` \\| env, project \\|`, 'm'), variable);
  }
  assert.match(String(REGISTRY.find((x) => x.variable === 'RT_SYSTEM_REPO')?.what), /none: every item stays in the product; unset: .*#1969/);
});

const BILLING = ['v_costs', 'v_gemini_reconcile'];
const viewsOf = (/** @type {ReturnType<typeof world>} */ w) => BILLING.map((v) => renderTemplate(read(path.join(systemRoot(), 'quality/views', `${v}.sql`)), loadConfig({ settings: settingsOf(w) })));
const tableOf = (/** @type {string} */ sql) => /`([^`]+\.billing_export\.\w+)`/.exec(sql)?.[1];

// protects: an update that loses the bill a deployment's views read, or writes one it guessed
test('[2001-11255b] an update of a deployment whose views read the billing export writes RT_BILLING_EXPORT with that table, and the views read the same rows before and after', () => {
  const w = world('billing');
  // #1986: the views a deployment before 0.8.0 has installed read the export's table, which no shipped file names now.
  const before = viewsOf(world('installed', { env: { RT_BILLING_EXPORT: `${NAMES_ENV.RT_GCP_PROJECT}.billing_export.gcp_billing_export_v1_0A` } }));
  const table = tableOf(before[0]);
  assert.ok(table?.startsWith(`${NAMES_ENV.RT_GCP_PROJECT}.billing_export.`), before[0]);
  assert.deepEqual(viewsOf(w).map(tableOf), [undefined, undefined], 'unset, the views read no export');
  const s = stand({ views: before.map((view_definition) => ({ view_definition })) });
  const r = migrate(w, s);
  assert.deepEqual(linesOf(read(w.conf), 'RT_BILLING_EXPORT'), [`RT_BILLING_EXPORT=${table}`]);
  assert.ok(r.steps.includes(`${PRODUCT_FILE}: ${TO} RT_BILLING_EXPORT=${table} written: unset, it read that until now`), r.steps.join('\n'));
  assert.equal(settingsOf(w).get('billingExport'), table);
  const after = viewsOf(w);
  assert.deepEqual(after, before, 'the views as installed read the rows they read');
  assert.deepEqual(after.map(tableOf), [table, table]);

  const two = [{ view_definition: '`example-project.billing_export.one`' }, { view_definition: '`other-project.billing_export.two`' }];
  for (const [tag, o, env] of /** @type {[string, Parameters<typeof stand>[0], Record<string, string>][]} */ ([['no-view', { views: [] }, {}], ['two-tables', { views: two }, {}], ['unread', { broken: true }, {}], ['cloud-off', { views: before.map((view_definition) => ({ view_definition })) }, { RT_GCP_PROJECT: 'none' }]])) {
    const x = world(tag, { env });
    const t = stand(o);
    migrate(x, t);
    assert.deepEqual(linesOf(read(x.conf), 'RT_BILLING_EXPORT'), [], tag);
    if (tag === 'cloud-off') assert.ok(!t.asked.journal.some((q) => q.includes('INFORMATION_SCHEMA')), 'no view is asked for where Google Cloud is off');
  }
});

// protects: RT_OWNERS written from another installation's or another repository's goes, from a guess, from an App (#2963) or from an organisation
test('[2001-4f54e9] an update writes RT_OWNERS from the recorded go authors of its own installation, else a user owner of the repository, else leaves it unset', () => {
  const rows = [
    grant(`${REPO}@aaaa1111`, 'Alice'),
    grant(`${REPO}@aaaa1111`, 'alice'),
    grant(`${REPO}@aaaa1111`, 'bob-two'),
    grant(`${REPO}@aaaa1111`, 'unknown'),
    grant(`${REPO}@aaaa1111`, 'example-trains[bot]'),
    { repo: `${REPO}@aaaa1111`, value: 'unestablished at 2026-11-02T09:00:00Z by mallory: the plan could not be read' },
    grant(`${REPO}@bbbb2222`, 'carol'),
    grant(`${REPO}@cccc3333`, 'eve'),
    grant('example-owner/other-repo', 'trent'),
    grant(REPO, 'dave'),
    grant(null, 'frank'),
  ];
  const was = process.env.RT_INSTALL_ID;
  process.env.RT_INSTALL_ID = 'cccc3333';
  try {
    const alpha = world('alpha', { env: { RT_DEPLOYMENT: 'alpha' } });
    recordInstall(alpha.home, 'alpha', { repo: REPO, id: 'aaaa1111' });
    const beta = world('beta', { envFile: 'RT_DEPLOYMENT=beta\n', env: { RT_INSTALL_ID: 'bbbb2222' } });
    const first = world('first');
    for (const [w, want] of /** @type {const} */ ([[alpha, 'alice,bob-two'], [beta, 'carol'], [first, 'dave,frank']])) {
      const s = stand({ grants: rows });
      migrate(w, s);
      assert.deepEqual(linesOf(read(w.conf), 'RT_OWNERS'), [`RT_OWNERS=${want}`], w.root);
      assert.deepEqual(s.asked.run, [], 'the goes are read: the code host is not asked');
      assert.equal(settingsOf(w).get('owners'), want);
    }
  } finally {
    if (was === undefined) delete process.env.RT_INSTALL_ID;
    else process.env.RT_INSTALL_ID = was;
  }

  const user = world('user', { env: { RT_DEPLOYMENT: 'gamma', RT_INSTALL_ID: 'dddd4444' } });
  const u = stand({ grants: rows });
  migrate(user, u);
  assert.deepEqual(linesOf(read(user.conf), 'RT_OWNERS'), ['RT_OWNERS=example-owner'], 'none of its goes recorded: the owner, a user');
  assert.deepEqual(u.asked.run, [`gh api repos/${REPO}`]);

  for (const [tag, o] of /** @type {[string, Parameters<typeof stand>[0]][]} */ ([
    ['organisation', { owner: repository('Organization', 'example-owner') }],
    ['unreadable', { owner: { status: 1, stdout: '' } }],
    ['unshaped', { owner: { status: 0, stdout: '{"owner":{"type":"User"}}\n' } }],
    ['no-journal', { broken: true }],
  ])) {
    const w = world(tag, { env: { RT_DEPLOYMENT: 'gamma', RT_INSTALL_ID: 'dddd4444' } });
    const s = stand(o);
    migrate(w, s);
    assert.deepEqual(linesOf(read(w.conf), 'RT_OWNERS'), [], tag);
    if (tag === 'no-journal') assert.deepEqual(s.asked.run, [], 'goes not read are not taken for none: no owner is written in their place');
  }

  const set = world('set', { product: `${PRODUCT}RT_OWNERS=someone-else\n`, env: { RT_DEPLOYMENT: 'alpha' } });
  const s = stand({ grants: rows });
  migrate(set, s);
  assert.deepEqual(linesOf(read(set.conf), 'RT_OWNERS'), ['RT_OWNERS=someone-else']);
  assert.ok(!s.asked.journal.some((q) => q.includes('train_inputs')) && s.asked.run.length === 0, 'a value set reads nothing');

  const blank = world('blank', { env: { RT_DEPLOYMENT: '' }, envFile: 'RT_DEPLOYMENT=alpha\n' });
  recordInstall(blank.home, 'alpha', { repo: REPO, id: 'aaaa1111' });
  migrate(blank, stand({ grants: rows }));
  assert.deepEqual(linesOf(read(blank.conf), 'RT_OWNERS'), ['RT_OWNERS=alice,bob-two'], 'a blank RT_DEPLOYMENT reads the env file, as the loader does');
});

// protects: an update's trial that makes, upgrades or gives views to the machine's live SQLite journal while it reads the goes
test("[2001-4f54e9] the update's own journal reads change no journal: a cloud-off deployment with none gets none, and RT_OWNERS stays unset", async () => {
  const w = world('read-only', { env: { RT_GCP_PROJECT: 'none', PATH: String(process.env.PATH) } });
  copySystem(path.join(w.root, SYSTEM_FOLDER), { tests: false });
  const trial = await import(pathToFileURL(path.join(w.root, SYSTEM_FOLDER, 'train/update-migrate.mjs')).href);
  const r = trial.migrateSettings({ root: w.root, from: FROM, to: TO, env: w.env });
  assert.ok(r.steps.some((/** @type {string} */ s) => s.includes('RT_SYSTEM_REPO=none written')), r.steps.join('\n'));
  const made = fs.readdirSync(w.home, { recursive: true }).map(String).filter((f) => path.basename(f).startsWith('journal.db'));
  assert.deepEqual(made, []);
  assert.deepEqual(linesOf(read(w.conf), 'RT_OWNERS'), []);
});

// protects: an unnamed installation whose prefix moves with the 0.8.0 default, losing its state namespace and its old worktrees' sessions
test('[2001-0c91e0] an update pins an existing unnamed installation worktree prefix to the one it resolved, and its old worktrees still read as its own', () => {
  const w = world('unnamed');
  const old = path.join(w.home, `${OLD_WORKTREE_PREFIX}1234`, 'src', 'a.mjs');
  assert.equal(issueOf(old, OLD_WORKTREE_PREFIX), 1234);
  assert.notEqual(worktreePrefix(null, null), OLD_WORKTREE_PREFIX, 'unpinned, the 0.8.0 default is no longer its prefix');
  const r = migrate(w, stand());
  assert.deepEqual(linesOf(read(w.conf), 'RT_WORKTREE_PREFIX'), [`RT_WORKTREE_PREFIX=${OLD_WORKTREE_PREFIX}`]);
  const pinned = String(settingsOf(w).get('worktreePrefix'));
  assert.equal(worktreePrefix(null, pinned), OLD_WORKTREE_PREFIX);
  assert.equal(issueOf(old, pinned), 1234);
  const again = migrateSettings({ root: w.root, from: FROM, to: TO, env: w.env, readers: stand().readers });
  assert.deepEqual([again.files.includes(PRODUCT_FILE), r.files.includes(PRODUCT_FILE)], [false, true], 'repeatable: a second run changes nothing');

  for (const [tag, o] of [
    ['named-env', { env: { RT_DEPLOYMENT: 'delta' } }],
    ['named-file', { envFile: 'RT_DEPLOYMENT=delta\n' }],
    ['blank-env-named-file', { env: { RT_DEPLOYMENT: ' ' }, envFile: 'RT_DEPLOYMENT=delta\n' }],
    ['declared', { product: `${PRODUCT}RT_WORKTREE_PREFIX=shop-wt-\n` }],
  ]) {
    const x = world(tag, o);
    migrate(x, stand());
    assert.deepEqual(linesOf(read(x.conf), 'RT_WORKTREE_PREFIX'), tag === 'declared' ? ['RT_WORKTREE_PREFIX=shop-wt-'] : [], tag);
  }
});

// protects: an existing copy whose system-only items move to another repository with the update, or an explicit value rewritten
test('[2001-b0ad22] an update writes RT_SYSTEM_REPO=none where unset and keeps every explicit value; system-only items route the same before and after', () => {
  const sys = 'rational-trains/train/gate.sh fails on a fresh clone';
  const files = ['rational-trains/train/gate.sh', 'apps/web/src/a.jsx', 'rational-trains.copy'];
  const place = (/** @type {string | null} */ repo) => itemPlace([sys], { files, systemRepo: repo });
  // #1969: the reading before the update is 0.7.47's, where unset read none; after it, this release's.
  const was = (/** @type {ReturnType<typeof world>} */ w) => {
    const value = settingsOf(w).get('systemRepo');
    return value && value !== 'none' ? value : null;
  };
  for (const [tag, product, want, repo] of [
    ['unset', PRODUCT, ['RT_SYSTEM_REPO=none'], null],
    ['none', `${PRODUCT}RT_SYSTEM_REPO=none\n`, ['RT_SYSTEM_REPO=none'], null],
    ['explicit', `${PRODUCT}RT_SYSTEM_REPO=example-owner/example-system\n`, ['RT_SYSTEM_REPO=example-owner/example-system'], 'example-owner/example-system'],
  ]) {
    const w = world(`system-${tag}`, { product });
    const before = place(was(w));
    assert.equal(before.repo, repo, tag);
    migrate(w, stand());
    assert.deepEqual(linesOf(read(w.conf), 'RT_SYSTEM_REPO'), want, tag);
    assert.deepEqual(place(systemRepo({ settings: settingsOf(w) })), before, `${tag}: the backlog item and the known issue go where they went`);
  }
});
