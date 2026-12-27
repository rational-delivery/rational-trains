// @ts-check
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { formatRecord } from '../copy-integrity.mjs';
import { sha256 } from '../../lib/laid.mjs';
import { IGNORE_LINE, PIN_FILE, pinText } from '../../lib/pin.mjs';
import { admitTrain, copyRevision, copyVersion, gateVersions, MANIFEST, readAdmission, readVersions } from '../../lib/plugin-version.mjs';
import { COPY_FILE, installationOf, SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { copyOf, offerOf, offerStep, offerText } from '../../train/copy-offer.mjs';
import { CLAUDE_HOST } from '../../train/doctor/claude-host.mjs';
import { systemRepository } from '../../train/release-artifact.mjs';
import { prune } from '../../train/release-prune.mjs';
import { catalog } from '../../train/setup/plugin-settings.mjs';
import { sourceReleaseItems } from '../../train/source-release.mjs';
import { installedCopy, ownRepository, whereItStands } from '../../train/update-changes.mjs';
import { update } from '../../train/update.mjs';

/** @typedef {import('../../lib/pin.mjs').Pin} Pin */

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pin-readers-2755-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const SOURCE = 'example-owner/example-system';
const NOW = new Date('2026-12-26T09:00:00Z');
/** @type {Pin} */
const PIN = { release: '0.7.5', manifest: 'a'.repeat(64), source: SOURCE };
const { key: KEY, marketplace } = catalog();

/** @param {string} file @param {string} text @param {number} [mode] */
function put(file, text, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, mode === undefined ? undefined : { mode });
}
/** A product's checkout holding `files`. @param {Record<string, string>} files */
function product(files) {
  const root = fs.mkdtempSync(path.join(dir, 'product-'));
  for (const [rel, text] of Object.entries(files)) put(path.join(root, rel), text);
  return root;
}
const VERSION = `${SYSTEM_FOLDER}/VERSION`;
const recordOf = (source = SOURCE, commit = 'c0ffee0') => formatRecord({ source, commit, files: new Map([[VERSION, 'a'.repeat(64)]]) });
const RECORD = recordOf('example-owner/old-system');
const pinned = (/** @type {Partial<Pin>} */ change = {}, /** @type {Record<string, string>} */ files = {}) => product({ [PIN_FILE]: pinText({ ...PIN, ...change }), ...files });
const copied = (version = '0.7.5', /** @type {Record<string, string>} */ files = {}) => product({ [COPY_FILE]: recordOf(), [VERSION]: `${version}\n`, ...files });

/** The forge's answers for SOURCE. @param {string[]} [tags] */
const github = (tags = ['v0.7.5', 'v0.7.6']) => (/** @type {string[]} */ args) => {
  const url = args.find((a) => a.startsWith('repos/'));
  if (url === `repos/${SOURCE}/git/matching-refs/tags/v`) return tags.map((t) => `refs/tags/${t}\n`).join('');
  if (url === `repos/${SOURCE}/contents/CHANGELOG.md?ref=v0.7.6`) return '# Changelog\n\n## 0.7.6 — 2026-11-02\n\n- **A** (#4).\n- **B** (#5).\n';
  throw new Error(`gh api: HTTP 404 (${url})`);
};

// protects: [2755-82668d] a pinned product read as holding nothing, or as the release a stale folder says (integration)
test('copyOf reads a copy, and a pin with or without a record beside it, laid or not: the pin answers', () => {
  assert.deepEqual(copyOf(copied()), { state: 'copy', version: '0.7.5', source: SOURCE, commit: 'c0ffee0' });
  assert.deepEqual(copyOf(product({ [COPY_FILE]: RECORD })), { state: 'before-releases', source: 'example-owner/old-system', commit: 'c0ffee0' });
  assert.equal(copyOf(product({})), null);
  const want = { state: 'copy', version: '0.7.5', source: SOURCE, commit: null, pinned: true };
  for (const [why, files] of /** @type {[string, Record<string, string>][]} */ ([['not laid', {}], ['laid', { [VERSION]: '0.7.5\n' }], ['a stale folder', { [VERSION]: '0.7.2\n' }], ['a record beside it', { [COPY_FILE]: RECORD, [VERSION]: '0.7.2\n' }]])) {
    const root = pinned({}, files);
    assert.deepEqual([copyOf(root), installedCopy(root), copyVersion(root)], [want, want, { version: '0.7.5', pinned: true }], why);
  }
  assert.throws(() => copyOf(product({ [PIN_FILE]: 'RT_PIN_RELEASE=latest\n', [COPY_FILE]: RECORD })), /RT_PIN_RELEASE is not/, 'never the record in its place');
  assert.deepEqual([pinned({}, { [COPY_FILE]: RECORD }), copied()].map(systemRepository), [SOURCE, SOURCE]);
});

// protects: [2755-21e152] a pinned product never told of a release, told each day, or told to run an updater it has not laid (integration)
test('a pinned product behind the newest release is offered it once, by rt upgrade, and the updater reads its release', async () => {
  const root = pinned();
  /** @type {string[]} */
  const sent = [];
  const step = (/** @type {number} */ day) => offerStep({ root, gh: github(), notify: (m) => (sent.push(m), true), state: path.join(root, '.state.json'), now: new Date(NOW.getTime() + day * 86_400_000), dry: false, product: () => 'ACME' });
  assert.equal(step(0), 'PROPOSED Rational Trains 0.7.6 to ACME (on 0.7.5): one push');
  assert.equal(step(2), null);
  assert.deepEqual(sent, ['Rational Trains 0.7.6 is out; ACME is on 0.7.5: 2 changes, 0 breaking. To update: rt upgrade --to v0.7.6']);
  assert.equal(offerStep({ root, gh: github(), notify: () => true, state: path.join(root, '.none.json'), now: NOW, dry: true, product: () => 'ACME' }), 'would propose Rational Trains 0.7.6 (the pin is on 0.7.5): one push');

  const stand = whereItStands({ root, gh: github() });
  assert.deepEqual([stand.from, stand.to, stand.source], ['0.7.5', '0.7.6', SOURCE]);
  /** @type {string[]} */
  const said = [];
  const home = fs.mkdtempSync(path.join(dir, 'home-'));
  assert.equal(await update({ root, check: true, gh: github(['v0.7.5']), home, env: { ...process.env, HOME: home }, deployment: null, log: (l) => said.push(l) }), 0, said.join('\n'));
  assert.match(said.join('\n'), /installed 0\.7\.5; latest 0\.7\.5; target 0\.7\.5 \(example-owner\/example-system\)\nNothing to update: the pin is on 0\.7\.5 or later/);
  const none = product({});
  assert.throws(() => whereItStands({ root: none, gh: github() }), { message: `no ${PIN_FILE} and no ${COPY_FILE} under ${none}: nothing is installed to update (a first copy is copy-refresh.mjs --to v<version> --source <owner/repo>)` });
});

// protects: a pinned product's laid folder taken for the system's own checkout, whose update tags and publishes (integration)
test("the folder a pin lays is no repository of the system's own", () => {
  const own = { [`${SYSTEM_FOLDER}/lib/system-root.mjs`]: '' };
  assert.equal(ownRepository(path.join(product(own), SYSTEM_FOLDER)), true);
  assert.equal(ownRepository(path.join(pinned({}, own), SYSTEM_FOLDER)), false);
});

/** @param {string} root @param {string[]} [tags] */
const sourceCheck = (root, tags) => sourceReleaseItems({ root, gh: github(tags) }, 'owner/repo#2344', () => [])[0].check();

// protects: [2755-f81950] a pin to a release its source lacks passed as the system's own checkout (integration)
test("the source check holds a pin to its source's releases", async () => {
  assert.deepEqual(await sourceCheck(pinned()), { ok: true, note: `${SOURCE} holds v0.7.5 with its artifact` });
  const lacking = await sourceCheck(pinned({ release: '0.7.4' }));
  assert.equal(lacking.ok, false);
  assert.match(String(lacking.note), /^example-owner\/example-system holds no v0\.7\.4, the release the pin names: /);
});

/** A product whose settings enable the plugin, the plugin at `version`, its admissions in a folder of its own. @param {string} root @param {string} version */
function withPlugin(root, version) {
  put(path.join(root, '.claude/settings.json'), JSON.stringify({ enabledPlugins: { [KEY]: true } }));
  put(path.join(root, '.plugin', MANIFEST), JSON.stringify({ version }));
  const listing = JSON.stringify([{ id: KEY, scope: 'user', enabled: true, installPath: path.join(root, '.plugin') }]);
  return { root, train: 940, env: { ...process.env, CLAUDE_CONFIG_DIR: path.join(root, '.account'), GATE_ADMIT_DIR: path.join(root, '.admitted') }, list: () => ({ status: 0, stdout: listing }) };
}

// protects: [2755-e7c01a] a release changed under a running train, the same version under another digest too (integration)
test("a train admitted on one pin is not admitted once the pin's bytes change", () => {
  const w = withPlugin(pinned(), '0.7.5');
  const pin = path.join(w.root, PIN_FILE);
  assert.deepEqual(gateVersions(w), { pass: true, lines: ["versions: the plugin and this product's pin are both 0.7.5"] });
  assert.equal(admitTrain({ ...w, car: 1 }).pass, true);
  const was = copyRevision(w.root);
  assert.deepEqual(was, { version: '0.7.5', record: sha256(fs.readFileSync(pin)), pinned: true });
  assert.equal(admitTrain({ ...w, car: 2 }).pass, true);
  for (const change of [{ manifest: 'b'.repeat(64) }, { release: '0.7.6' }]) {
    put(pin, pinText({ ...PIN, ...change }));
    const [gate, admit] = [gateVersions(w), admitTrain({ ...w, car: 3 })];
    assert.deepEqual([gate.pass, admit.pass], [false, false], JSON.stringify(change));
    for (const { reason } of [gate, admit]) assert.ok(reason?.includes(`the pin 0.7.5 (sha256 ${was.record?.slice(0, 12)})`) && reason.includes('an admitted train finishes on the pin it started on'), reason);
  }
  fs.rmSync(pin);
  assert.equal(gateVersions(w).pass, false, 'nor once the pin is gone');
  put(pin, pinText(PIN));
  assert.equal(gateVersions(w).pass, true);
});

// protects: a plugin past a pinned product's line, or its unread pin, passed, or cured by an updater that is not laid (integration)
test('the plugin is compared with the pin, in the words of a pin', () => {
  const said = (/** @type {string} */ root, /** @type {string} */ plugin) => {
    const v = readVersions(withPlugin(root, plugin));
    return [v.state, v.line];
  };
  assert.deepEqual(said(pinned(), '0.8.0'), ['plugin-ahead', "the plugin is 0.8.0 and this product's pin 0.7.5: 0.8.0 is past the 0.7 line this pin admits: move the pin (`rt upgrade --to v0.8.0`)"]);
  assert.deepEqual(said(pinned(), '0.7.6'), ['plugin-ahead', `the plugin is 0.7.6 and this product's pin 0.7.5: a newer product on this account holds 0.7.6, inside the 0.7 line this pin admits: follow this skill's text in the release the pin names, ${SYSTEM_FOLDER}/skills/<this skill>/SKILL.md, from its step after **Versions**`]);
  const older = said(pinned(), '0.7.4');
  assert.equal(older[0], 'copy-ahead');
  assert.match(older[1], /`rt lay && node rational-trains\/lib\/plugin-refresh\.mjs --refresh`$/, 'the refresh is a file of a release that may not be laid');
  assert.deepEqual(said(product({ [PIN_FILE]: 'RT_PIN_RELEASE=latest\n' }), '0.7.5'), ['unread', `the plugin is 0.7.5 and this product's pin names no version (${PIN_FILE}, line 1: RT_PIN_RELEASE is not v<x.y.z> or v<x.y.z.w>): put ${PIN_FILE} right`]);
});

/** The doctor's cure for a plugin at `version` that Claude Code refuses. @param {string} root @param {string} version */
function cureOf(root, version) {
  const { list } = withPlugin(root, version);
  const run = (/** @type {string} */ _cmd, /** @type {string[]} */ args) => (args[1] === 'list' ? { stderr: '', ...list() } : { status: 1, stdout: '✘ Found 1 error:\n\n  ❯ hooks: it does not load\n\n✘ Validation failed\n', stderr: '' });
  const asked = { root, env: {}, home: path.join(root, '.home'), platform: 'linux', run, list: () => [], exists: fs.existsSync, where: () => '/bin/the-claude', tilde: (/** @type {string} */ f) => f };
  return CLAUDE_HOST.pluginInterface(/** @type {any} */ (asked)).fix?.split(', then')[0];
}

// protects: a refused plugin's cure naming the marketplace alone, or an updater, for a pinned product (integration)
test('the doctor cures a refused plugin beside a pin with rt upgrade, and an older one with the refresh to the pin', () => {
  assert.equal(cureOf(pinned(), '0.7.5'), 'rt upgrade');
  assert.equal(cureOf(pinned(), '0.7.4'), 'rt lay && node rational-trains/lib/plugin-refresh.mjs --refresh --to 0.7.5');
});

/** @param {string} cwd @param {string[]} args */
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** A home with releases 9.1.0 to 9.4.0 and one deployment on 9.3.0, moved there from 9.2.0 by nobody's record. */
function machine() {
  const home = fs.mkdtempSync(path.join(dir, 'home-'));
  const versions = path.join(home, '.local/share/rational-trains/versions');
  for (const n of [1, 3, 4, 5]) put(path.join(versions, `9.${n}.0`, 'manifest.json'), JSON.stringify({ version: `9.${n}.0` }));
  const checkout = path.join(home, 'shop');
  put(path.join(checkout, '.gitignore'), `${IGNORE_LINE}\n`);
  put(path.join(checkout, PIN_FILE), pinText({ ...PIN, release: '9.1.0' }));
  git(home, 'init', '-q', '-b', 'main', checkout);
  git(checkout, 'add', '.');
  git(checkout, 'commit', '-qm', 'the pin');
  put(path.join(checkout, VERSION), '9.1.0\n');
  put(path.join(checkout, SYSTEM_FOLDER, 'train/dispatch.sh'), '');
  put(path.join(home, 'bin/crontab'), `#!/bin/sh\necho '4-59/20 * * * * ${checkout}/${SYSTEM_FOLDER}/train/dispatch.sh --tick >> /dev/null 2>&1  # #706 train dispatcher, deployment shop'\n`, 0o755);
  const env = { ...process.env, HOME: home, DISPATCH_CRONTAB: path.join(home, 'bin/crontab') };
  return { checkout, left: () => fs.readdirSync(versions).sort(), prune: () => prune({ home, env, live: () => ({ places: [], args: new Map() }) }) };
}

// protects: [2755-bc60f8] the release of a running train's worktree removed while its lanes are still cut (integration)
test("rt prune keeps the release a worktree is pinned to, and removes nothing where a pin or the worktrees are not read", () => {
  const m = machine();
  const worktree = `${m.checkout}-wt-7`;
  git(m.checkout, 'worktree', 'add', '-q', '-b', 'feat/7', worktree);
  const pin = path.join(worktree, PIN_FILE);
  put(pin, 'RT_PIN_RELEASE=latest\n');
  const malformed = m.prune();
  assert.deepEqual([malformed.ok, m.left().length], [false, 4]);
  assert.equal(malformed.lines[0], `nothing was removed: which release ${worktree} is pinned to is not known: ${PIN_FILE}, line 1: RT_PIN_RELEASE is not v<x.y.z> or v<x.y.z.w>`);

  put(pin, pinText({ ...PIN, release: '9.3.0' }));
  const r = m.prune();
  assert.deepEqual([r.ok, m.left()], [true, ['9.1.0', '9.3.0', '9.5.0']], r.lines.join('\n'));
  assert.ok(r.kept.includes(`kept release 9.3.0: ${worktree} is pinned to it`), r.kept.join('\n'));

  git(m.checkout, 'worktree', 'remove', '--force', worktree);
  fs.renameSync(path.join(m.checkout, '.git'), path.join(m.checkout, 'gone'));
  const unlisted = m.prune();
  assert.deepEqual([unlisted.ok, m.left()], [false, ['9.1.0', '9.3.0', '9.5.0']]);
  assert.match(unlisted.lines[0], /^nothing was removed: which worktrees shop has is not known \(git worktree list: fatal: not a git repository/);
  fs.renameSync(path.join(m.checkout, 'gone'), path.join(m.checkout, '.git'));
  assert.deepEqual([m.prune().ok, m.left()], [true, ['9.1.0', '9.5.0']], 'with the worktree gone, so is its reason');
});

// protects: [2755-4ace71] a product with a committed copy reading another word, or another admission, than before the pin (integration)
test('every answer for a committed copy is what it was', async () => {
  const root = copied();
  const behind = offerOf({ root, gh: github(), product: () => 'ACME' });
  assert.deepEqual(behind, { state: 'behind', product: 'ACME', before: '0.7.5', version: '0.7.6', changes: 2, breaking: 0 });
  assert.ok(behind.state === 'behind');
  assert.equal(offerText(behind), 'Rational Trains 0.7.6 is out; ACME is on 0.7.5: 2 changes, 0 breaking. Proposed for the next train: a copy refresh, node rational-trains/ci/copy-refresh.mjs --to v0.7.6');
  assert.equal(offerText({ ...behind, update: true }), 'Rational Trains 0.7.6 is out; ACME is on 0.7.5: 2 changes, 0 breaking. To update: node rational-trains/train/update.mjs --to v0.7.6');
  assert.deepEqual(offerOf({ root: copied('0.7.6'), gh: github(), product: () => 'ACME' }), { state: 'current', version: '0.7.6' });
  assert.deepEqual(await sourceCheck(root), { ok: true, note: `${SOURCE} holds v0.7.5 with its artifact` });
  assert.match(String((await sourceCheck(copied('0.7.4'))).note), /holds no v0\.7\.4, the release the copy names: /);
  assert.deepEqual(await sourceCheck(product({})), { ok: true, note: "not applicable: no rational-trains.copy, the system's own checkout" });
  assert.deepEqual(await sourceCheck(product({ [COPY_FILE]: RECORD })), { ok: true, note: "not applicable: a copy from before the system's releases names none" });

  const w = withPlugin(root, '0.7.5');
  const record = sha256(fs.readFileSync(path.join(root, COPY_FILE)));
  assert.deepEqual([copyVersion(root), copyRevision(root)], [{ version: '0.7.5' }, { version: '0.7.5', record }]);
  assert.deepEqual(readVersions(w), { state: 'equal', plugin: '0.7.5', copy: '0.7.5', line: "the plugin and this product's copy are both 0.7.5" });
  assert.match(admitTrain({ ...w, car: 1 }).lines[0], /^admission: train #940 admitted on the copy 0\.7\.5 by car #1: it finishes on it$/);
  const held = readAdmission(String(w.env.GATE_ADMIT_DIR), 940);
  assert.ok(held.state === 'admitted');
  assert.deepEqual(held.admission.copy, { version: '0.7.5', record });
  put(path.join(root, COPY_FILE), recordOf(SOURCE, 'c0ffee1'));
  assert.equal(gateVersions(w).reason, `versions: train #940 was admitted on the copy 0.7.5 and this checkout holds the copy 0.7.5: an admitted train finishes on the copy it started on; restore it, or remove ${held.file} while no lane of #940 runs to admit #940 on this one`);

  assert.equal(cureOf(copied(), '0.7.5'), 'node rational-trains/train/update.mjs');
  assert.equal(cureOf(copied(), '0.7.4'), 'node rational-trains/lib/plugin-refresh.mjs --refresh --to 0.7.5');
  assert.equal(cureOf(product({}), '0.7.5'), `claude plugin marketplace update ${marketplace} && claude plugin update ${KEY} --scope user`);
});

// protects: the command's own lines calling a pin a copy, or naming one file where either would do (integration)
test('copy-offer.mjs names both files where neither is there, and says a pin it cannot read', () => {
  const said = (/** @type {string} */ root) => {
    const r = spawnSync(process.execPath, [path.join(systemRoot(), 'train/copy-offer.mjs'), '--root', root], { encoding: 'utf8' });
    return [r.status, r.stdout];
  };
  assert.deepEqual(said(product({})), [0, `copy offer: none (no ${PIN_FILE} and no ${COPY_FILE}: the system is not a copy here)\n`]);
  assert.deepEqual(said(product({ [PIN_FILE]: 'RT_PIN_RELEASE=latest\n' })), [1, `copy offer: not read (${PIN_FILE}, line 1: RT_PIN_RELEASE is not v<x.y.z> or v<x.y.z.w>)\n`]);
  assert.equal(installationOf(systemRoot())?.kind, 'own');
});
