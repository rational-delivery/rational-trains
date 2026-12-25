import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { lintArgs, lintRuns } from '../static/eslint.mjs';
import { sourceFiles, sourceOf } from '../static/knip.mjs';
import { foldersOf } from '../static/depcruise.mjs';
import { notApplicable } from '../static/run.mjs';
import { FACT_KEYS, inApp, product } from '../../lib/product.mjs';
import { ConfigError, loadSettings } from '../../lib/settings.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';

const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = (prefix) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  made.push(dir);
  return dir;
};
const unset = () => null;
/** @param {Record<string, string>} values */
const given = (values) => (key) => values[key] ?? null;

/** A tree of typed files: src holds every kind, lib the scope's own, node_modules and tools stay out. */
function fixture() {
  const root = tmp('rt-879-');
  const files = ['src/a.js', 'src/b.jsx', 'src/c.ts', 'src/d.tsx', 'src/e.mjs', 'lib/f.mjs', 'lib/g.ts', 'lib/h.js', 'lib/sub/j.ts', 'lib/node_modules/x/k.mjs', 'tools/l.mjs'];
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), 'export {};\n');
  }
  return root;
}

// protects: an unset scope runs each adapter exactly as before the fact, so the first product's gates do not move
test('unset reads as the first product: src, ESLint .js,.jsx, knip .js,.jsx,.ts,.tsx, dependency-cruiser every kind', () => {
  assert.deepEqual(lintArgs(unset), ['src', '--ext', '.js,.jsx']);
  assert.deepEqual(sourceOf(unset), { folders: [inApp('src', product().appDir)], extensions: ['.js', '.jsx', '.ts', '.tsx'] });
  assert.deepEqual(foldersOf(unset), ['src']);
  const root = fixture();
  assert.equal(sourceFiles(path.join(root, 'src')), 4);
  assert.equal(sourceFiles(path.join(root, 'src'), sourceOf(unset).extensions), 4);
});

// protects: dependency-cruiser gets folders, never a glob, which would skip the config's exclude and doNotFollow
test('a set scope reaches the three: its folders, and its extensions as ESLint --ext and the knip count', () => {
  const fact = given({ staticSource: 'src lib', staticExtensions: '.mjs,.ts' });
  assert.deepEqual(lintArgs(fact), ['src', 'lib', '--ext', '.mjs,.ts']);
  assert.deepEqual(sourceOf(fact).extensions, ['.mjs', '.ts']);
  assert.deepEqual(foldersOf(fact), ['src', 'lib']);
  assert.deepEqual(lintArgs(given({ staticExtensions: '.ts' })), ['src', '--ext', '.ts'], 'extensions alone: src');
  const root = fixture();
  assert.deepEqual(['src', 'lib'].map((dir) => sourceFiles(path.join(root, dir), ['.mjs', '.ts'])), [2, 3]);
});

/** Every rule the checkout's depcruise baseline may hold, the first product's or the factory's: the adapter refuses a run without one. */
const RULES = ['import-cycle', 'cross-page-import', 'component-in-utils-or-metrics', 'shared-imports-pages', 'domain-imports-ui', 'import-from-test'];

/** What each adapter's run() starts, in a child whose environment says the scope; the app at the fixture's root. */
function commands(env) {
  const root = fixture();
  fs.writeFileSync(path.join(root, '.dependency-cruiser.cjs'), `module.exports = { forbidden: ${JSON.stringify(RULES.map((name) => ({ name })))} };\n`);
  const out = tmp('rt-879-out-');
  const url = (tool) => JSON.stringify(pathToFileURL(path.join(systemRoot(), `ci/static/${tool}.mjs`)).href);
  const script = `
    import fs from 'node:fs';
    import path from 'node:path';
    const [eslint, knip, depcruise] = await Promise.all([${['eslint', 'knip', 'depcruise'].map(url).join(', ')}].map((u) => import(u)));
    const root = ${JSON.stringify(root)};
    const tmp = ${JSON.stringify(out)};
    const seen = {};
    const ctx = (tool, write) => ({ root, tmp, rel: (f) => f, npmVersion: () => '0', appBin: (name) => '/bin/' + name,
      exec: async (cmd, args) => { seen[tool] = { cmd, args: args.slice(0, args.findIndex((a) => a.startsWith('--') && a !== '--ext')) }; if (!write) throw new Error('stopped'); write(args); return { code: 0, signal: null }; } });
    await eslint.run(ctx('eslint')).catch(() => {});
    const kinds = { files: [], exports: [], types: [], dependencies: [], devDependencies: [], unlisted: [], binaries: [] };
    const counters = { total: 0, ...Object.fromEntries(Object.keys(kinds).map((k) => [k, 0])) };
    seen.knipError = await knip.run(ctx('knip', () => fs.writeFileSync(path.join(tmp, 'knip-report.json'), JSON.stringify({ counters, kinds })))).then(() => null, (e) => e.message);
    const forbidden = ${JSON.stringify(RULES)}.map((name) => ({ name }));
    const modules = [{ source: 'lib/f.mjs', dependencies: [] }, { source: 'src/a.js', dependencies: [] }];
    const report = { modules, summary: { violations: [], totalCruised: 2, optionsUsed: { parser: 'tsc' }, environment: { transpilersFound: [{ name: 'typescript', available: true }] }, ruleSetUsed: { forbidden } } };
    seen.modules = (await depcruise.run(ctx('depcruise', (args) => fs.writeFileSync(args[args.indexOf('--output-to') + 1], JSON.stringify(report))))).metrics.modules;
    console.log(JSON.stringify(seen));
  `;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: productRoot(), encoding: 'utf8', env: { ...process.env, RT_APP_DIR: '.', ...env } });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

// protects: the commands run from the app's own node_modules/.bin, never pnpm exec, over the scope the product names
test("each adapter's command: unset (facts off) as before, set by the product's file", () => {
  const before = commands({ RT_PRODUCT_FACTS: 'off' });
  assert.deepEqual(before.eslint, { cmd: '/bin/eslint', args: ['src', '--ext', '.js,.jsx'] });
  assert.deepEqual(before.knip.cmd, '/bin/knip');
  assert.match(before.knipError, /^knip read 0 files, and src alone has 4: /);
  assert.deepEqual([before.depcruise, before.modules], [{ cmd: '/bin/depcruise', args: ['src'] }, 1]);
  const set = commands({ RT_PRODUCT_FACTS: 'on', RT_STATIC_SOURCE: 'src lib', RT_STATIC_EXTENSIONS: '.mjs,.ts' });
  assert.deepEqual(set.eslint, { cmd: '/bin/eslint', args: ['src', 'lib', '--ext', '.mjs,.ts'] });
  assert.match(set.knipError, /^knip read 0 files, and src lib alone has 5: /);
  assert.deepEqual([set.depcruise, set.modules], [{ cmd: '/bin/depcruise', args: ['src', 'lib'] }, 2]);
});

test('the two keys are facts the blank smoke asks for, and refuse what is not a folder list or an extension list', () => {
  for (const key of ['staticSource', 'staticExtensions']) assert.ok(FACT_KEYS.includes(key), key);
  const read = (env, key) => loadSettings({ env, root: null, localDir: null }).get(key);
  assert.equal(read({ RT_STATIC_SOURCE: 'lib train' }, 'staticSource'), 'lib train');
  assert.equal(read({ RT_STATIC_EXTENSIONS: '.mjs,.ts' }, 'staticExtensions'), '.mjs,.ts');
  for (const bad of ['none', 'lib  train', '../lib', '.', 'lib none']) assert.throws(() => read({ RT_STATIC_SOURCE: bad }, 'staticSource'), ConfigError, bad);
  for (const bad of ['mjs', '.mjs, .ts', '.mjs,.mjs', '.MJS', '.d.ts']) assert.throws(() => read({ RT_STATIC_EXTENSIONS: bad }, 'staticExtensions'), ConfigError, bad);
});

const ownRoot = systemPrefix() === '' ? false : 'only where the system is the repository';
test("this repository names its own scope: ESLint, knip and dependency-cruiser run over it (#880, #881, #882)", { skip: ownRoot }, async () => {
  const s = loadSettings({ env: {}, root: null, localDir: null });
  const folders = s.get('staticSource')?.split(' ') ?? [];
  assert.deepEqual(s.get('staticExtensions'), '.mjs,.js,.ts,.mts');
  for (const folder of ['ci', 'cloud-reviewer', 'lib', 'quality', 'train']) assert.ok(folders.includes(folder), folder);
  for (const folder of folders) assert.ok(fs.statSync(path.join(productRoot(), folder)).isDirectory(), folder);
  for (const tool of ['eslint', 'knip', 'depcruise']) assert.equal(await notApplicable(tool), null, tool);
});

// protects: [2452-0cea20] this repository's own files read by another command once a scope may name a sibling (unit)
test("this repository's own scope is the one run, the folders and the kinds it was before a sibling could be named", { skip: ownRoot }, async () => {
  const s = loadSettings({ env: {}, root: null, localDir: null });
  const fact = (/** @type {string} */ key) => s.get(key);
  const folders = fs.readFileSync(path.join(productRoot(), 'rational-trains.product.conf'), 'utf8').match(/^RT_STATIC_SOURCE=(.+)$/m)?.[1].split(' ') ?? [];
  assert.ok(folders.length > 1, 'the file names the folders');
  assert.deepEqual(await lintRuns(productRoot(), fact), [{ cwd: '.', config: path.join(productRoot(), 'eslint.factory.config.mjs'), args: [...folders, '--ext', '.mjs,.js,.ts,.mts'] }]);
  assert.deepEqual(sourceOf(fact), { folders, extensions: ['.mjs', '.js', '.ts', '.mts'] });
  assert.deepEqual(foldersOf(fact), folders);
});
