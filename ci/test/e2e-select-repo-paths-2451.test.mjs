// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { main } from '../e2e-select.mjs';

process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_NOSYSTEM = '1';

const DOMAIN = 'packages/domain/src/propertyStream.js';
const APP_ONLY = { home: ['src/pages/home/'], money: ['src/pages/money/', 'src/shared/'] };
const COVERS = { rent: ['src/pages/rent/', ':/packages/domain/src/'], home: ['src/pages/home/'], money: ['src/pages/money/', ':/packages/domain/', ':/packages/domain/src/'] };

/** @param {string} dir @param {string} file @param {string} text */
function write(dir, file, text) {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
}

/**
 * A fixture product on a car branch, and its selector.
 * @param {import('node:test').TestContext} t
 * @param {Record<string, string[]>} covers
 * @param {string} [appDir]
 */
function product(t, covers, appDir = 'web') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2451-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (/** @type {string[]} */ ...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  write(dir, '.gitignore', '.cache/\n');
  write(dir, 'qa/flows/index.mjs', `export const COVERS = ${JSON.stringify(covers)};\n`);
  write(dir, DOMAIN, 'export const p = 1;\n');
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'base');
  git('checkout', '-q', '-b', 'car');
  const cache = path.join(dir, '.cache');
  const env = { ...process.env, XDG_CACHE_HOME: cache, RT_APP_DIR: appDir, RT_QA_DIR: 'qa', RT_FLAG_REGISTRY: 'none' };
  const select = async (/** @type {string[]} */ ...argv) => {
    /** @type {string[]} */
    const out = [];
    /** @type {string[]} */
    const err = [];
    const code = await main(argv, { cwd: dir, env, print: (s) => out.push(s), warn: (s) => err.push(s) });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };
  return { dir, select, selection: path.join(cache, 'rt-cloud-e2e', 'car.selection.json') };
}

// protects: a change to a sibling package alone selecting no flow (integration)
test('[2451-7932de] a change only to a sibling package selects each flow whose covers names it from the root, by --files and --base', async (t) => {
  const { dir, select, selection } = product(t, COVERS);
  assert.deepEqual(await select('--files', DOMAIN), { code: 0, out: 'rent,money', err: 'e2e: rent, money (the change reaches 2 of 3 flows)' });
  write(dir, DOMAIN, 'export const p = 2;\n');
  assert.equal((await select('--base', 'main')).out, 'rent,money');
  assert.deepEqual(JSON.parse(fs.readFileSync(selection, 'utf8')).flows, ['rent', 'money']);
  assert.equal((await select('--files', 'packages/domain-other/src/x.js')).out, '', 'a folder is matched to its slash');
  assert.equal((await select('--files', `web/${DOMAIN}`)).out, '', "a root entry is not the app's");
});

// protects: today's app-relative entries selecting anything else than they did (integration)
test('[2451-b4d80e] with no root entry the selection is as before', async (t) => {
  const { select } = product(t, APP_ONLY);
  const reached = async (/** @type {string} */ files) => (await select('--files', files)).out;
  assert.equal(await reached('web/src/shared/x.js'), 'money');
  assert.equal(await reached('qa/flows/home.mjs'), 'home');
  assert.equal(await reached(DOMAIN), '');
  assert.equal(await reached('src/pages/home/Home.js'), '', "a path outside the app's folder is not the app's");
  const odd = product(t, { home: ['../x/', 'src//y/', './'], money: ['src/shared/'] });
  assert.deepEqual([(await odd.select('--files', 'web/src/shared/x.js')).code, (await odd.select('--files', 'web/src/shared/x.js')).out], [0, 'money'], 'an entry without the mark is not checked');
  const atRoot = product(t, { ...APP_ONLY, rent: [':/packages/domain/src/'] }, '.');
  assert.equal((await atRoot.select('--files', 'src/pages/home/Home.js')).out, 'home');
  assert.equal((await atRoot.select('--files', DOMAIN)).out, 'rent');
});

// protects: a flow printed twice, or in the order of the changed files (integration)
test('[2451-e847a7] a mixed change and overlapping entries print each flow once, in the order of COVERS', async (t) => {
  const { select } = product(t, COVERS);
  const files = ['docs/page.md', 'qa/flows/home.mjs', 'web/src/pages/money/Money.js', 'web/src/pages/rent/Rent.js', DOMAIN];
  assert.equal((await select('--files', files.join(','))).out, 'rent,home,money');
  assert.equal((await select('--files', files.toReversed().join(','))).out, 'rent,home,money');
});

// protects: a mistyped root entry silently matching nothing, or everything (integration)
test('[2451-51abb6] a malformed root entry stops the selection, naming the flow and the entry, and writes no selection', async (t) => {
  for (const entry of [':/', ':/../x', '://x', ':/a//b', ':/a/./b', ':/a//']) {
    const { select, selection } = product(t, { home: ['src/pages/home/'], money: ['src/pages/money/', entry] });
    const { code, out, err } = await select('--files', 'docs/page.md');
    assert.deepEqual([code, out], [1, ''], entry);
    assert.ok(err.includes(`the flow money covers "${entry}"`), err);
    assert.equal(fs.existsSync(selection), false, entry);
  }
});
