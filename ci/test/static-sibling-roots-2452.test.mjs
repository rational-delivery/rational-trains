import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { staticScope } from '../../lib/product.mjs';
import { ConfigError, loadSettings } from '../../lib/settings.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';

const TREE = fileURLToPath(new URL('./fixtures/static-sibling-roots', import.meta.url));
const TOOLS = ['.bin', 'dependency-cruiser', 'eslint', 'eslint-plugin-sonarjs', 'knip', 'typescript'];
const APP = 'apps/web';
const SCOPE = 'src :/packages/domain/src';
const APP_FILES = ['index.js', 'label.js'].map((f) => `${APP}/src/${f}`);
const DOMAIN_FILES = ['currency.js', 'index.js', 'round.js', 'tax.js', 'total.js'].map((f) => `packages/domain/src/${f}`);
// Not a file of the fixture: rt-max-lines' ESLint would take it for the config of the fixture's folder.
const ESLINT_CONFIG = `import sonarjs from 'eslint-plugin-sonarjs';
export default [{
  files: ['src/**/*.js'],
  plugins: { sonarjs },
  rules: { eqeqeq: 'warn', complexity: ['warn', 20], 'sonarjs/cognitive-complexity': ['warn', 15] },
}];
`;
// The tools are this repository's own devDependencies: a product's copy has none.
const skip = systemPrefix() === '' ? false : 'only where the system is the repository';

/** The fixture monorepo in a folder of the test's own, this repository's tools linked into its app. */
function monorepo(t, files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2452-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(fs.realpathSync(dir), 'repo');
  fs.cpSync(TREE, root, { recursive: true });
  const modules = path.join(root, APP, 'node_modules');
  fs.mkdirSync(path.join(modules, '@acme'), { recursive: true });
  for (const tool of TOOLS) fs.symlinkSync(path.join(productRoot(), 'node_modules', tool), path.join(modules, tool));
  fs.symlinkSync(path.join(root, 'packages/domain'), path.join(modules, '@acme/domain'));
  for (const [file, text] of Object.entries({ [`${APP}/eslint.config.mjs`]: ESLINT_CONFIG, ...files })) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  return root;
}

/** `body` in a process whose app is the fixture's, with `tool` the adapter, `ran` its commands and `files` what ESLint's output or the cruise names. */
function inApp(root, tool, body, env = {}) {
  const url = (/** @type {string} */ rel) => JSON.stringify(pathToFileURL(path.join(systemRoot(), rel)).href);
  const script = `
    import fs from 'node:fs';
    import path from 'node:path';
    const tool = await import(${url(`ci/static/${tool}.mjs`)});
    const { context, tally } = await import(${url('ci/static/run.mjs')});
    const root = ${JSON.stringify(root)};
    const tmp = path.join(path.dirname(root), 'tmp');
    fs.mkdirSync(tmp, { recursive: true });
    const ctx = context({ tool: '${tool}', root, tmp, limitMs: 240_000 });
    const [ran, files, exec] = [[], [], ctx.exec];
    ctx.exec = async (cmd, args, options) => {
      const done = await exec(cmd, args, options);
      ran.push({ cwd: options.cwd, args: args.map((a) => a.replace(root + '/', '')) });
      const out = args[args.indexOf('--output-file') + 1];
      if (args.includes('--output-file') && fs.existsSync(out)) files.push(...JSON.parse(fs.readFileSync(out, 'utf8')).map((f) => ctx.rel(f.filePath)));
      return done;
    };
    const answer = async () => { ${body} };
    console.log(JSON.stringify(await answer().catch((e) => ({ error: e.message }))));
  `;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: productRoot(), encoding: 'utf8', env: { ...process.env, RT_APP_DIR: APP, RT_PRODUCT_FACTS: 'on', RT_STATIC_SOURCE: SCOPE, RT_STATIC_EXTENSIONS: '.js', RT_ESLINT_CONFIG: 'eslint.config.mjs', ...env } });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}
const RUN = 'const r = await tool.run(ctx); return { ran, files: files.sort(), metrics: r.metrics, ...tally(r.findings, { root }) };';
const placesOf = (result, rule) => result.rules[rule]?.places;

// protects: [2452-60125d] a sibling's root refused, a path out of the repository taken, or an app-relative scope moved (unit)
test('an entry that opens with :/ is from the root, any other from the app', () => {
  const read = (value) => loadSettings({ env: { RT_STATIC_SOURCE: value }, root: null, localDir: null }).get('staticSource');
  assert.equal(read(SCOPE), SCOPE);
  for (const bad of [':/../x', ':/', '../x', '://x', ':/a//b', 'src :/a/', ':x', ':/a none', Array(17).fill('a').join(' ')]) {
    assert.throws(() => read(bad), (e) => e instanceof ConfigError && /plain paths separated by single spaces, at most 16, each inside the app, or inside the repository after :\//.test(e.message), bad);
  }
  const folders = (value, app) => staticScope({ folders: ['src'], extensions: null }, (key) => (key === 'staticSource' ? value : null), app).folders;
  assert.deepEqual(folders(SCOPE, APP), ['apps/web/src', 'packages/domain/src']);
  assert.deepEqual([folders(null, APP), folders('src lib', APP), folders('src src/a', APP)], [['apps/web/src'], ['apps/web/src', 'apps/web/lib'], ['apps/web/src', 'apps/web/src/a']]);
  assert.deepEqual([folders(null, '.'), folders('src lib', '.'), folders('src :/lib', '.')], [['src'], ['src', 'lib'], ['src', 'lib']]);
});

// protects: a folder named twice through the root's form, whose files and findings would count twice (unit)
test('a :/ entry that holds the app, or meets another entry, is refused by name', () => {
  const folders = (value) => staticScope({ folders: ['src'], extensions: null }, (key) => (key === 'staticSource' ? value : null), APP);
  for (const [value, words] of [
    [':/apps', /:\/apps and apps\/web hold the same files/],
    [':/apps/web', /:\/apps\/web and apps\/web hold/],
    ['src :/apps/web/src', /:\/apps\/web\/src and apps\/web\/src hold/],
    [':/packages :/packages/domain/src', /:\/packages and packages\/domain\/src hold/],
  ]) assert.throws(() => folders(value), (e) => e instanceof ConfigError && words.test(e.message), value);
  assert.deepEqual(folders(':/apps/web/lib :/apps/web2').folders, ['apps/web/lib', 'apps/web2']);
});

// protects: [2452-3f4bcf] a sibling ESLint never read, or read with the config's src/** rules lost (integration)
test('ESLint: both passes read the sibling, and a rule under src/** is counted in both roots', { skip }, (t) => {
  const both = inApp(monorepo(t), 'eslint', RUN);
  assert.deepEqual(both.files, [...APP_FILES, ...DOMAIN_FILES]);
  assert.deepEqual(placesOf(both, 'eqeqeq'), ['apps/web/src/index.js:4', 'packages/domain/src/total.js:4']);
  assert.deepEqual([both.metrics.files, both.metrics['files-measured'], both.metrics['functions-measured']], [7, 7, 7]);
  assert.deepEqual(both.ran.map(({ cwd, args }) => [cwd, ...args.slice(0, 5)]), [
    [APP, 'src', '--ext', '.js', '--config', 'apps/web/eslint.config.mjs'],
    ['packages/domain', 'src', '--ext', '.js', '--config', 'apps/web/eslint.config.mjs'],
  ]);
});

// protects: [2452-3f4bcf] an app-only scope linted by another command than before (integration)
test('ESLint: an app-only scope is one run from the app, its own config lookup kept', { skip }, (t) => {
  const own = inApp(monorepo(t), 'eslint', RUN, { RT_STATIC_SOURCE: 'src' });
  assert.deepEqual([own.files, own.metrics.files, own.ran.length], [APP_FILES, 2, 1]);
  assert.deepEqual([own.ran[0].cwd, ...own.ran[0].args.slice(0, 5)], [APP, 'src', '--ext', '.js', '--config', 'apps/web/eslint.config.mjs']);
  const unset = inApp(monorepo(t), 'eslint', RUN, { RT_PRODUCT_FACTS: 'off' });
  assert.deepEqual([unset.ran[0].cwd, ...unset.ran[0].args.slice(0, 4)], [APP, 'src', '--ext', '.js,.jsx', '--format'], 'no --config');
  assert.deepEqual(unset.files, APP_FILES);
});

const LOOKUP = `const fact = (key) => ({ staticSource: process.env.RT_STATIC_SOURCE })[key] ?? null;
  return (await tool.lintRuns(root, fact)).map((r) => ({ cwd: r.cwd, folder: r.args[0], config: r.config && ctx.rel(r.config) }));`;

// protects: a sibling linted from a folder its config's patterns are not written from (integration)
test("ESLint: each sibling's working folder and config, the default lookup's", { skip }, (t) => {
  const root = monorepo(t, { 'shared/a.js': '', 'packages/bare/src/a.js': '' });
  const config = 'apps/web/eslint.config.mjs';
  const RT_STATIC_SOURCE = ':/packages/domain :/packages/bare/src :/shared';
  assert.deepEqual(inApp(root, 'eslint', LOOKUP, { RT_STATIC_SOURCE }), [
    { cwd: 'packages/domain', folder: '.', config },
    { cwd: 'packages/bare', folder: 'src', config },
    { cwd: '.', folder: 'shared', config },
  ]);
  fs.renameSync(path.join(root, config), path.join(root, 'eslint.config.mjs'));
  assert.deepEqual(inApp(root, 'eslint', LOOKUP, { RT_STATIC_SOURCE: SCOPE }), [
    { cwd: APP, folder: 'src' },
    { cwd: '.', folder: 'packages/domain/src', config: 'eslint.config.mjs' },
  ], "a config above both is read from its own folder, which its patterns are written from");
  fs.rmSync(path.join(root, 'eslint.config.mjs'));
  assert.match(inApp(root, 'eslint', LOOKUP).error, /^eslint finds no config for apps\/web, .*: name it in RT_ESLINT_CONFIG$/);
});

// protects: a sibling read with no rule on, whose zero findings would look clean (integration)
test('ESLint: a sibling no pattern of the config reaches fails the run, naming it', { skip }, (t) => {
  const root = monorepo(t, { 'packages/bare/lib/a.js': 'export const a = 1 == 2;\n' });
  assert.equal(inApp(root, 'eslint', RUN, { RT_STATIC_SOURCE: 'src :/packages/bare/lib' }).error, "eslint's config turns no rule on for the files of lib in packages/bare: check its `files` patterns, which are read from there");
});

// protects: a figure of two runs that only one of them measured (unit)
test('ESLint: the two second passes are one distribution, cognitive only where both measured it', { skip }, (t) => {
  const root = monorepo(t);
  const joined = (cognitive) => inApp(root, 'eslint', `
    let n = 0;
    const pass = async (paths) => { n += 1; return { cyclomatic: new Map([[paths[0], [n]]]), cognitive: n === 2 ? ${cognitive} : [1], volumes: new Map(), counted: { null: n } }; };
    return (await tool.run(ctx, pass)).metrics;`);
  const both = joined('[5]');
  assert.deepEqual([both['functions-measured'], both['complexity-max'], both['cognitive-max'], both['null-count']], [2, 2, 5, 3]);
  const one = joined('null');
  assert.deepEqual([one['functions-measured'], 'cognitive-max' in one], [2, false]);
});

// protects: [2452-882de2] a sibling knip never read, passed as clean (integration)
test("knip: the floor counts the sibling's files, and a config that leaves it out fails naming the floor", { skip }, (t) => {
  const root = monorepo(t);
  const both = inApp(root, 'knip', RUN);
  assert.deepEqual(both.rules['unused-exports'].places, ['packages/domain/src/tax.js:3'], 'a finding of the sibling is counted, at its path from the root');
  assert.ok(both.metrics.files >= 7, String(both.metrics.files));
  fs.writeFileSync(path.join(root, APP, 'knip.config.mjs'), "export default { entry: ['src/index.js'], project: ['src/**/*.js'], include: ['files', 'exports', 'types', 'dependencies', 'unlisted', 'binaries'] };\n");
  assert.match(inApp(root, 'knip', RUN).error, /^knip read \d files, and apps\/web\/src packages\/domain\/src alone has 7: check `project` and `entry` in apps\/web\/knip\.config\.mjs$/);
});

// protects: [2452-958c98] a sibling cruised as somebody else's, or not at all (integration)
test('dependency-cruiser: the sibling is cruised, its modules are the product\'s own and an import into it is followed', { skip }, (t) => {
  const root = monorepo(t, { 'packages/domain/src/round.js': `import '../../../${APP}/src/index.js';\nexport const round = (value) => Math.round(value * 100) / 100;\n` });
  const both = inApp(root, 'depcruise', RUN);
  assert.deepEqual(both.metrics, { modules: 7, imports: 7, unresolved: 0 });
  assert.deepEqual(placesOf(both, 'import-cycle'), ['apps/web/src/index.js:1', 'packages/domain/src/index.js:2', 'packages/domain/src/round.js:1', 'packages/domain/src/total.js:1'], 'a cycle through both roots, each file by its path from the root');
  assert.deepEqual(both.ran[0].args.slice(0, 2), ['src', '../../packages/domain/src']);
  assert.equal(inApp(root, 'depcruise', RUN, { RT_STATIC_SOURCE: 'src' }).metrics.modules, 2, "an app-only scope counts the app's modules alone");
});

// protects: a config that drops the sibling, read as a sibling with no finding (integration)
test('dependency-cruiser: a sibling with no module cruised fails the run, naming it', { skip }, (t) => {
  const root = monorepo(t);
  const config = path.join(root, APP, '.dependency-cruiser.cjs');
  fs.writeFileSync(config, fs.readFileSync(config, 'utf8').replace("parser: 'tsc',", "parser: 'tsc', exclude: { path: '^[.][.]/' },"));
  assert.equal(inApp(root, 'depcruise', RUN).error, 'depcruise cruised no file of packages/domain/src: check `exclude` in apps/web/.dependency-cruiser.cjs');
});
