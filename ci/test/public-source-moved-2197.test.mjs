import { NAMES_ENV } from '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { main as pluginRefresh } from '../../lib/plugin-refresh.mjs';
import { ENV_FILE, PRODUCT_FILE } from '../../lib/settings.mjs';
import { COPY_FILE, FACTORY_REPO, OLD_PUBLIC_SOURCES, PUBLIC_SOURCE, SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { moveSources, movedSource, sourceMoves } from '../../lib/update-migrations.mjs';
import { catalog, CLAUDE_SETTINGS } from '../../lib/plugin-settings.mjs';
import { migrateSettings } from '../../train/update-migrate.mjs';
import { LAUNCHER_FILES } from '../copy-integrity.mjs';
import { judge } from '../system-smoke.mjs';

const ROOT = systemRoot();
const CAT = catalog();
const [OLD_NAME] = OLD_PUBLIC_SOURCES;
const [ERA_0_7, PREVIOUS, THIS] = ['0.7.47', '0.8.1', '0.8.3'];
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'public-source-2197-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const read = (/** @type {string} */ f) => fs.readFileSync(f, 'utf8');
const settingsText = (/** @type {string} */ repo, /** @type {string} */ ref) => `${JSON.stringify({ extraKnownMarketplaces: { [CAT.marketplace]: { source: { source: 'github', repo, ref } } }, enabledPlugins: { [CAT.key]: true } }, null, 2)}\n`;

let made = 0;
/** A copy-holding product recorded from `source` at `version`, its plugin pinned there. @param {string} source @param {string} version @param {string} [product] */
function fixture(source, version, product = 'RT_APP_DIR=.\nRT_VERSION_LINE=0.5\n') {
  const base = path.join(dir, `p${++made}`);
  const [root, home] = ['product', 'home'].map((n) => path.join(base, n));
  for (const d of [path.join(root, SYSTEM_FOLDER), path.join(root, '.claude'), home]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(root, SYSTEM_FOLDER, 'VERSION'), `${version}\n`);
  fs.writeFileSync(path.join(root, COPY_FILE), `source ${source}\ncommit 0123456789abcdef0123456789abcdef01234567\n`);
  fs.writeFileSync(path.join(root, CLAUDE_SETTINGS), settingsText(source, `v${version}`));
  fs.writeFileSync(path.join(root, PRODUCT_FILE), product);
  fs.writeFileSync(path.join(root, ENV_FILE), '');
  return { root, env: { ...NAMES_ENV, HOME: home, RT_PRODUCT_ROOT: root } };
}
const readers = { journal: () => [], run: () => ({ status: 1, stdout: '', stderr: 'no code host in this test' }) };
const where = (/** @type {string} */ root) => [/^source (\S+)$/m.exec(read(path.join(root, COPY_FILE)))?.[1], JSON.parse(read(path.join(root, CLAUDE_SETTINGS))).extraKnownMarketplaces[CAT.marketplace].source.repo];

/** The plugin's refresh, a check, of an account whose marketplace follows `followed`, for a product pinned on `pinned`. */
function refreshCheck(/** @type {string} */ followed, /** @type {string} */ pinned) {
  const base = path.join(dir, `a${++made}`);
  const [account, root] = ['account', 'product'].map((n) => path.join(base, n));
  fs.mkdirSync(path.join(account, 'plugins'), { recursive: true });
  fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(account, 'plugins', 'known_marketplaces.json'), JSON.stringify({ [CAT.marketplace]: { source: { source: 'github', repo: followed, ref: `v${PREVIOUS}` } } }));
  fs.writeFileSync(path.join(root, CLAUDE_SETTINGS), settingsText(pinned, `v${THIS}`));
  const claude = () => ({ status: 0, stdout: JSON.stringify([{ id: CAT.key, scope: 'user', version: PREVIOUS }]), stderr: '' });
  const said = /** @type {string[]} */ ([]);
  const code = pluginRefresh(['--check', '--root', root, '--config-dir', account], { env: { HOME: base }, claude, say: (l) => said.push(l) });
  return { code, line: said.join('\n') };
}

// protects: [2197-e1ceb0] the public source named at its old place, or an installation made at the old name stranded by a pin on the new one
test('[2197-e1ceb0] PUBLIC_SOURCE is rational-delivery/rational-trains, and a marketplace on the old name follows a pin on the new one', () => {
  assert.deepEqual([PUBLIC_SOURCE, OLD_PUBLIC_SOURCES], ['rational-delivery/rational-trains', ['omicron-soft/rational-trains-adlc']]);
  for (const followed of [OLD_NAME, PUBLIC_SOURCE, FACTORY_REPO]) {
    const r = refreshCheck(followed, PUBLIC_SOURCE);
    assert.deepEqual([r.code, r.line.includes(`would follow v${PREVIOUS} → v${THIS}`)], [0, true], `${followed}: ${r.line}`);
  }
  const back = refreshCheck(PUBLIC_SOURCE, OLD_NAME);
  assert.ok(back.line.includes('would follow'), `a pin on the old name, as a rollback's, moves it back: ${back.line}`);
});

// protects: [2197-2ebedc] an update from 0.8.1 that leaves the copy or its marketplace on the old name, moves them twice, rewrites RT_SYSTEM_REPO, or a rollback that leaves them on the new one
test('[2197-2ebedc] the update 0.8.1 → 0.8.3 moves the record and the marketplace to the new name once, keeps RT_SYSTEM_REPO, and a rollback moves them back', () => {
  assert.deepEqual(sourceMoves(PREVIOUS, THIS), [[OLD_NAME, PUBLIC_SOURCE]]);
  assert.deepEqual(sourceMoves(THIS, PREVIOUS), [[PUBLIC_SOURCE, OLD_NAME]]);
  const product = `RT_APP_DIR=.\nRT_VERSION_LINE=0.5\nRT_SYSTEM_REPO=${OLD_NAME}\n`;
  const f = fixture(OLD_NAME, PREVIOUS, product);
  const r = migrateSettings({ root: f.root, from: PREVIOUS, to: THIS, env: f.env, readers });
  assert.deepEqual(where(f.root), [PUBLIC_SOURCE, PUBLIC_SOURCE]);
  assert.ok(r.steps.includes(`${COPY_FILE}: its source moved to ${PUBLIC_SOURCE} (was ${OLD_NAME})`), r.steps.join('\n'));
  assert.ok(r.steps.includes(`${CLAUDE_SETTINGS}: ${CAT.marketplace} moved to ${PUBLIC_SOURCE} (was ${OLD_NAME})`), r.steps.join('\n'));
  assert.equal(read(path.join(f.root, PRODUCT_FILE)), product, 'an explicit RT_SYSTEM_REPO is never rewritten');
  assert.deepEqual(moveSources(f.root, sourceMoves(PREVIOUS, THIS)), { files: [], steps: [] }, 'once: a second pass moves nothing');
  const back = moveSources(f.root, sourceMoves(THIS, PREVIOUS));
  assert.deepEqual([where(f.root), back.files], [[OLD_NAME, OLD_NAME], [COPY_FILE, CLAUDE_SETTINGS]]);
});

// protects: [2197-426f40] a 0.7 installation that an update leaves on the 0.8.0 name, or a rollback to 0.7 that never reaches the factory
test('[2197-426f40] an update from 0.7 ends on the new name, and a rollback to 0.7 on the factory', () => {
  assert.equal(movedSource(FACTORY_REPO, sourceMoves(ERA_0_7, THIS)), PUBLIC_SOURCE);
  assert.equal(movedSource(PUBLIC_SOURCE, sourceMoves(THIS, ERA_0_7)), FACTORY_REPO);
  const f = fixture(FACTORY_REPO, ERA_0_7);
  moveSources(f.root, sourceMoves(ERA_0_7, THIS));
  assert.deepEqual(where(f.root), [PUBLIC_SOURCE, PUBLIC_SOURCE]);
  moveSources(f.root, sourceMoves(THIS, ERA_0_7));
  assert.deepEqual(where(f.root), [FACTORY_REPO, FACTORY_REPO]);
});

// protects: [2197-092e88] a comparison by the bare name that takes rational-delivery/rational-trains, or any other owner's rational-trains, for the factory
test('[2197-092e88] no comparison takes the new public name, or another owner of the name, for the factory', () => {
  assert.equal(PUBLIC_SOURCE.split('/')[1], FACTORY_REPO.split('/')[1], 'the case this guards: one repository name, two owners');
  assert.equal(movedSource(PUBLIC_SOURCE, sourceMoves(ERA_0_7, '0.8.0')), PUBLIC_SOURCE, "the factory's move never takes the new name");
  assert.equal(movedSource(FACTORY_REPO, sourceMoves(PREVIOUS, THIS)), FACTORY_REPO, "the old name's move never takes the factory");
  const other = `example-owner/${FACTORY_REPO.split('/')[1]}`;
  assert.match(refreshCheck(other, PUBLIC_SOURCE).line, new RegExp(`left on ${other}: `));
  assert.match(refreshCheck(PUBLIC_SOURCE, other).line, new RegExp(`left on ${PUBLIC_SOURCE}: `));
  const owner = 'rational-delivery';
  const blank = { scratch: '/tmp/acme/x', values: [owner], unset: () => false };
  const out = (/** @type {string} */ stdout) => ({ status: 0, signal: null, stdout, stderr: '' });
  for (const name of [PUBLIC_SOURCE, OLD_NAME, FACTORY_REPO]) assert.equal(judge({ name: 'the deployment check' }, out(`  the glossary: https://github.com/${name}/blob/main/docs/glossary.md`), blank).ok, true, name);
});

const ALLOWED = new Set(['CHANGELOG.md', 'lib/system-root.mjs', 'lib/update-migrations.mjs']);
// The launcher's files a test run lays beside the tree (the commits gitleaks reads quote the history), never the code's.
const LAID = new Set(LAUNCHER_FILES.map((f) => `ci/${path.basename(f)}`));
const SKIP = new Set(['node_modules', '.git']);
/** @param {string} at @returns {string[]} every file under the system's root but dependencies, git and dot folders other than .github */
const files = (at = '') =>
  fs.readdirSync(path.join(ROOT, at), { withFileTypes: true }).flatMap((e) => {
    const rel = at ? `${at}/${e.name}` : e.name;
    if (e.isDirectory()) return SKIP.has(e.name) || (e.name.startsWith('.') && e.name !== '.github' && e.name !== '.claude-plugin') ? [] : files(rel);
    return e.isFile() ? [rel] : [];
  });

// protects: [2197-c3c306] the old public name written anywhere a person or the code reads it as the public source
test('[2197-c3c306] the old public name appears only in CHANGELOG.md, SOURCE_0_8_0, OLD_PUBLIC_SOURCES and tests', () => {
  const holding = files().filter((rel) => !/(?:^|\/)test\//.test(rel) && !LAID.has(rel) && fs.statSync(path.join(ROOT, rel)).size < 4_000_000 && read(path.join(ROOT, rel)).includes(OLD_NAME));
  assert.deepEqual(holding.filter((rel) => !ALLOWED.has(rel)), []);
  const lines = (/** @type {string} */ rel) => read(path.join(ROOT, rel)).split('\n').filter((l) => l.includes(OLD_NAME));
  assert.deepEqual(lines('lib/update-migrations.mjs').map((l) => l.split(' = ')[0]), ['const SOURCE_0_8_0']);
  assert.deepEqual(lines('lib/system-root.mjs').map((l) => l.split(' = ')[0]), ['export const OLD_PUBLIC_SOURCES']);
});
