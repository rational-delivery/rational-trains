// #2659: the make-up before a go is judged by main's files, whatever this checkout holds.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { fakeApprovals } from '../../lib/code-host/fake.mjs';
import { SIDE_LABELS } from '../../lib/boundary.mjs';
import { JS } from '../../lib/seams/product-adapter.mjs';
import { ANALYSIS_CLASSES } from '../../lib/seams/validate.mjs';
import { ConfigError, loadSettings, PRODUCT_FILE } from '../../lib/settings.mjs';
import { readAtMain } from '../../train/make-up-main.mjs';
import { armRead, armState } from '../../train/one-test-run.mjs';
import { lintMakeUp, makeUpComment, ratesRead } from '../../train/plan-lint.mjs';
import { lockedReport } from '../../train/queue-locked-tests.mjs';

const LINK = 'https://tracker.example/issues/7#comment-1';
const NOW = new Date('2026-12-23T12:00:00Z');
const DECISION = { checks: ['format'], reason: 'no formatter is chosen yet', decided: '2026-12-20', until: '2027-03-01', approved: LINK, stack: ['package.json'] };
const SAID = { author: 'example-owner', repoOwner: true, text: 'Keep `format` off: no formatter is chosen yet. Review by 2027-03-01.' };
const ASIDE = Object.fromEntries(ANALYSIS_CLASSES.map((c) => [c.id, { inapplicable: 'nothing to measure' }]));
const CONF = 'RT_APP_DIR=.\nRT_OWNERS=example-owner\nRT_ANALYSIS_CLASSES=classes.json\nRT_CHECK_DECISIONS=decisions.json\nRT_AUTOPILOT=full\nRT_AUTOPILOT_DECIDED=full 2026-12-08\n';
const FORMAT_ON = 'RT_FORMAT_CHECK=cmd:true\n';

/** @param {string} root @param {Record<string, unknown>} files */
function put(root, files) {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), typeof text === 'string' ? text : JSON.stringify(text));
  }
}
const git = (/** @type {string} */ root, /** @type {string[]} */ ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
/** @param {string} root @param {Record<string, unknown>} files */
function commit(root, files) {
  put(root, files);
  git(root, 'add', '--', ...Object.keys(files));
  git(root, 'commit', '-qm', 'x');
  return git(root, 'rev-parse', 'HEAD');
}

/** A product whose `format` alone is off, with no decision on it. @param {import('node:test').TestContext} t @param {Record<string, unknown>} [files] */
function product(t, files = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2659-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  git(root, 'init', '-q');
  const head = commit(root, { [PRODUCT_FILE]: CONF, 'classes.json': ASIDE, 'decisions.json': [], 'package.json': { name: 'shop' }, ...files });
  return { root, head };
}

/** @param {string} root @param {string} head */
const readAt = (root, head) =>
  readAtMain({ head, files: git(root, 'ls-tree', '-r', '--name-only', head).split('\n') }, { root, now: NOW, has: null, host: () => fakeApprovals({ comments: { [LINK]: SAID } }), load: (at) => loadSettings({ env: {}, root: null, localDir: null, ...at }) });

/** A make-up with nothing wrong of its own. @param {object} read */
const lint = (read) =>
  lintMakeUp({
    train: 42, line: '0.5', head: { kind: 'cart', state: 'draft', stateWord: 'draft', version: '0.5.4.1', shortName: 'Fixture', manual: 'none' }, whatsNew: { found: true, text: 'A change.' }, lanes: 1, rehearsal: false,
    plan: { order: [42], depends: { 42: [] }, touches: { 42: [] }, cells: { 42: '—' }, noTouchesCell: [] }, subIssues: [{ number: 42, open: true }],
    cars: { 42: { title: 'A car', body: '**Bug fix:** yes', open: true, effort: 'high', size: { lines: 20 }, labels: [SIDE_LABELS.system, 'P1'], milestone: 'Phase 1', onBoard: true, status: 'Todo' } },
    vehicles: [], prs: [], files: [], manualSteps: [], check: { head: 'c0ffee00', stale: [], unplaced: [], version: { main: '0.5.4' } }, ...read,
  }, { now: NOW, board: false });

/** The verdict, and what the make-up says of the checks, the mode and the checkout. @param {string} root @param {string} head */
async function judged(root, head) {
  const r = lint(await readAt(root, head));
  const texts = r.sections[0].items.map((/** @type {{ text: string }} */ i) => i.text);
  const one = (/** @type {string} */ start) => texts.filter((/** @type {string} */ x) => x.startsWith(start)).join('\n');
  return { ready: r.ready, checks: one('checks off'), mode: /^autopilot: (\w+)/.exec(one('autopilot: '))?.[1], other: one('not on main yet') };
}

// protects: [2659-9311b3] a train started on a decision, a gate or a mode nobody merged
test("[2659-9311b3] a decision, a gate or a mode changed in the checkout alone leaves main's verdict, and one line says it is not on main yet", async (t) => {
  const { root, head } = product(t);
  const held = await judged(root, head);
  assert.deepEqual([held.ready, held.mode, held.other], [false, 'full', '']);
  assert.match(held.checks, /^checks off with no owner decision: format; /);

  put(root, { 'decisions.json': [DECISION] });
  const decided = await judged(root, head);
  assert.deepEqual({ ...decided, other: '' }, held, 'an unmerged decision covers nothing');
  assert.match(decided.other, /^not on main yet, so not counted: this checkout reads checks off: by the owner's decision: format until 2027-03-01 \(.*\) \(a change to merge first, /);

  const merged = commit(root, { 'decisions.json': [DECISION] });
  assert.deepEqual(await judged(root, merged), { ready: true, checks: `checks off by the owner's decision: format until 2027-03-01 (${LINK})`, mode: 'full', other: '' });

  for (const [conf, said] of /** @type {[string, RegExp][]} */ ([
    [`${CONF}RT_GATES=lint format typecheck\n`, /reads checks off: no owner decision: test count; by the owner's decision: format [^;]*$/],
    [CONF.replace('OPILOT=full', 'OPILOT=soft'), /reads autopilot: soft, recorded as full 2026-12-08 \(/],
    ['RT_NO_SUCH_NAME=1\n', /reads checks off: no owner decision: every check; autopilot: soft, /],
  ])) {
    put(root, { [PRODUCT_FILE]: conf });
    const got = await judged(root, merged);
    assert.deepEqual([got.ready, got.mode], [true, 'full'], conf);
    assert.match(got.other, said);
  }
});

// protects: [2659-6d2cb0] every start refused from a checkout behind main, for a check main switched on
test('[2659-6d2cb0] a check switched on at the fetched commit passes from a checkout behind it', async (t) => {
  const { root, head: behind } = product(t);
  const main = commit(root, { [PRODUCT_FILE]: CONF + FORMAT_ON });
  git(root, 'checkout', '-q', '--detach', behind);
  const got = await judged(root, main);
  assert.deepEqual([got.ready, got.checks], [true, '']);
  assert.match(got.other, /this checkout reads checks off: no owner decision: format \(a change to merge first, or a checkout behind main\)$/);
});

// protects: a decision judged on a stack main does not have, or standing on one main has moved from
test("a manifest in the index alone leaves main's decision valid, and one at the judged commit asks for it again from a checkout without it", async (t) => {
  const { root, head } = product(t, { 'decisions.json': [DECISION] });
  put(root, { 'Cargo.toml': '' });
  git(root, 'add', '--', 'Cargo.toml');
  const indexed = await judged(root, head);
  assert.equal(indexed.ready, true, indexed.checks);
  assert.match(indexed.other, /made on another stack, without Cargo\.toml/);
  const main = commit(root, { 'Cargo.toml': '' });
  git(root, 'checkout', '-q', '--detach', head);
  const moved = await judged(root, main);
  assert.equal(moved.ready, false);
  assert.match(moved.checks, /^checks off with no owner decision: format \(its decision was made on another stack, without Cargo\.toml\)/);
});

// protects: a make-up clean because nobody could read main, and a worktree left behind by each reading
test("main's settings nobody can read, or a commit that is not there, refuse the make-up; no reading leaves a worktree", async (t) => {
  const { root, head } = product(t);
  const broken = commit(root, { [PRODUCT_FILE]: `${CONF}RT_NO_SUCH_NAME=1\n` });
  put(root, { [PRODUCT_FILE]: CONF });
  await assert.rejects(readAt(root, broken), /^Error: main's settings cannot be read by this checkout \(rational-trains\.product\.conf, line 7: RT_NO_SUCH_NAME, /);
  await assert.rejects(readAtMain({ head: 'c0ffee00', files: [] }, { root }), /git worktree add failed: /);
  await readAt(root, head);
  assert.equal(git(root, 'worktree', 'list').split('\n').length, 1);
});

// protects: a running check read as off at the commit, for a package the app installs and does not declare
test("a tool the app installs and does not declare is on at main's commit too, and its folder is left whole", async (t) => {
  const { duplication: _, ...others } = ASIDE;
  const { root, head } = product(t, { [PRODUCT_FILE]: `${CONF}${FORMAT_ON}RT_STATIC_BASELINES=base\n`, 'classes.json': others, 'base/jscpd.json': { tool: 'jscpd', mode: 'enforce', note: 'x', rules: {}, reportOnly: {} }, '.jscpd.json': '{}' });
  put(root, { 'node_modules/jscpd/package.json': '{}' });
  assert.deepEqual((await readAt(root, head)).checksOff, []);
  assert.ok(fs.existsSync(path.join(root, 'node_modules/jscpd/package.json')));
});

// protects: a check main runs read as off because this checkout's app is in another folder
test("a tool's config is looked for in main's app folder, not the checkout's", async (t) => {
  const { duplication: _, ...others } = ASIDE;
  const jscpd = { 'classes.json': others, 'base/jscpd.json': { tool: 'jscpd', mode: 'enforce', note: 'x', rules: {}, reportOnly: {} } };
  const { root, head } = product(t, { ...jscpd, [PRODUCT_FILE]: `${CONF}${FORMAT_ON}RT_STATIC_BASELINES=base\n` });
  const moved = `${CONF.replace('RT_APP_DIR=.', 'RT_APP_DIR=apps/new')}${FORMAT_ON}RT_STATIC_BASELINES=base\n`;
  const main = commit(root, { [PRODUCT_FILE]: moved, 'apps/new/package.json': { devDependencies: { jscpd: '1' } }, 'apps/new/.jscpd.json': '{}' });
  git(root, 'checkout', '-q', '--detach', head);
  assert.deepEqual((await readAt(root, main)).checksOff, []);
});

// protects: a scan main runs read as off because this checkout names other lockfiles, or one main lacks read as on
test("the lockfiles a scan needs are those of main's product adapter, not the checkout's", async (t) => {
  const { vulnerabilities: _, ...others } = ASIDE;
  const conf = `${CONF}${FORMAT_ON}RT_STATIC_BASELINES=base\n`;
  const adapter = { ...JS, id: 'front', lockfiles: [{ file: 'front/deps.lock', manager: 'npm', format: 'npm-lock', osv: true, installs: true }] };
  const { root, head } = product(t, { [PRODUCT_FILE]: conf, 'classes.json': others, 'base/osv.json': { tool: 'osv', mode: 'enforce', note: 'x', rules: {}, reportOnly: {} }, 'adapter.json': adapter });
  const main = commit(root, { [PRODUCT_FILE]: `${conf}RT_PRODUCT_ADAPTER=adapter.json\n`, 'front/deps.lock': '{}' });
  git(root, 'checkout', '-q', '--detach', head);
  assert.deepEqual((await readAt(root, main)).checksOff, []);
  put(root, { [PRODUCT_FILE]: `${conf}RT_PRODUCT_ADAPTER=adapter.json\n` });
  assert.deepEqual((await readAt(root, head)).checksOff.map((o) => o.check), ['class:vulnerabilities']);
});

// protects: [2659-1a4f9b] an account's name posted on a train's issue with the path of its settings file
test("[2659-1a4f9b] the make-up's comment names a settings file and its line, never the machine's path", async (t) => {
  const { root, head } = product(t);
  const read = await readAt(root, head);
  const load = () => loadSettings({ env: {}, root: null, localDir: null, repoRoot: root });
  const comment = (/** @type {object} */ facts) => makeUpComment(lint({ ...read, ...facts }), { now: NOW });
  put(root, { [PRODUCT_FILE]: `${CONF}RT_TEST_ONE=none\n` });
  const off = comment({ lockedArm: armRead(load) });
  assert.match(off, /: RT_TEST_ONE=none in rational-trains\.product\.conf:7$/m);
  put(root, { [PRODUCT_FILE]: 'RT_NO_SUCH_NAME=1\n', 'decisions.json': '{' });
  const refused = new ConfigError(`RT_OWNERS is set in /home/a b/.config/rt-train/dispatch.env (line 1) and in ${path.join(root, PRODUCT_FILE)} (line 2)`);
  const broken = comment({ lockedArm: armRead(load), rates: ratesRead({ train: 42 }, () => { throw refused; }), go: { unread: `the settings could not be read (${refused.message})` } });
  assert.match(broken, /could not be read \(rational-trains\.product\.conf, line 1: RT_NO_SUCH_NAME, /);
  assert.match(broken, /could not be read \(RT_OWNERS is set in dispatch\.env \(line 1\) and in rational-trains\.product\.conf \(line 2\)\)/);
  for (const text of [off, broken]) assert.ok(!text.includes(root) && !text.includes('/home/'), text);
  put(root, { [PRODUCT_FILE]: CONF });
  fs.rmSync(path.join(root, 'decisions.json'));
  const gone = comment(await readAt(root, head));
  assert.match(gone, /this checkout reads checks off: no owner decision: format \(RT_CHECK_DECISIONS cannot be read: ENOENT/);
  assert.ok(!gone.includes(root), gone);
});

// protects: [2659-1a4f9b] the same path on a car's pull request, or a journal row that no longer says which file it was
test("[2659-1a4f9b] the car report's locked-test line names the settings file alone, and the reason the journal keeps names its path", async (t) => {
  const { root, head } = product(t, { [PRODUCT_FILE]: `${CONF}RT_TEST_ONE=none\n` });
  const { said } = armState(loadSettings({ env: {}, root: null, localDir: null, repoRoot: root }));
  assert.equal(said, `RT_TEST_ONE=none in ${path.join(root, PRODUCT_FILE)}:7`);
  const row = { revision: 1, state: 'none', path: null, commit: null, blob: null, author: null, reason: `${said}: no locked test can be run`, recorded_ms: 1 };
  const report = await lockedReport({ car: 42, head, sh: () => assert.fail('not asked here'), env: {}, authors: () => [], queryImpl: async () => [row], token: () => 'x' });
  assert.equal(report?.line, '**Locked test:** none: ` RT_TEST_ONE=none in rational-trains.product.conf:7: no locked test can be run `.');
});
