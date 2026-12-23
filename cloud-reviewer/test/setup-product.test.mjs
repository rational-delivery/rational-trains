import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { blankSmoke } from '../../ci/system-smoke.mjs';
import { OLD_PRODUCT_LABEL, productLabel } from '../../lib/product.mjs';
import { ConfigError, isProductLabel, loadSettings, parseEnvFile, PRODUCT_FILE, REGISTRY } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { labelsFor } from '../../train/deployment.mjs';
import { loadReleaseFiles } from '../../train/release-files.mjs';
import { withChangelog } from '../../train/release-queue.mjs';
import { productFiles } from '../../train/setup/bootstrap.mjs';
import { HIDDEN, LEFT_OUT, proposals, questions, step, withAnchor } from '../../train/setup/steps/40-product.mjs';
import { main } from '../../train/setup/wizard.mjs';

const BLANK = path.join(systemRoot(), 'ci/test/fixtures/blank-product');
const ANCHOR = '<!-- new entries go directly below this line -->';

function product({ blank = true, bootstrap = true, files = {}, lockfile = blank } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-product-'));
  if (blank) fs.cpSync(BLANK, dir, { recursive: true });
  if (lockfile) fs.writeFileSync(path.join(dir, 'package-lock.json'), '{}');
  if (bootstrap) for (const rel of ['VERSION', 'CHANGELOG.md']) fs.writeFileSync(path.join(dir, rel), /** @type {string} */ (productFiles(dir).add[rel]));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

function fakeIo(root, { tags = '', local = false, origin = '', env = {} } = {}) {
  const said = [];
  return {
    said,
    text: () => said.join('\n'),
    io: {
      root,
      home: '/nonexistent',
      env,
      dryRun: false,
      tty: false,
      run: (file, args) => ({ status: 0, stdout: file !== 'git' ? '' : args.includes('tag') ? tags : args.includes('get-url') ? origin : '', stderr: '' }),
      gh: () => assert.fail('gh was asked'),
      say: (line) => said.push(line),
      ask: async () => false,
      settings: () => loadSettings({ env: {}, root: local ? root : null, localDir: null, repoRoot: root }),
    },
  };
}

const run = async (root, args = [], o = {}) => {
  const f = fakeIo(root, o);
  const status = await main(['--only', 'product', ...args], { io: f.io, steps: [step] });
  return { status, text: f.text() };
};
const conf = (root) => parseEnvFile(fs.readFileSync(path.join(root, PRODUCT_FILE), 'utf8'), PRODUCT_FILE);
const read = (root, rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const facts = (root, o) => step.detect(fakeIo(root, o).io, { facts: {}, steps: [] });
const projectKeys = REGISTRY.filter((e) => e.levels.includes('project'));

// protects: the blank product's file names every project key a value or none, and only the keys left out read their old path
test('#199 the blank product after bootstrap: every project key a value or none, its release reads, the first train is 1.0.0.0', async () => {
  const root = product();
  try {
    const { status, text } = await run(root);
    assert.equal(status, 0, text);
    const written = conf(root);
    const left = Object.keys(LEFT_OUT);
    for (const e of projectKeys.filter((k) => k.levels.length === 1)) assert.ok(left.includes(e.variable) !== Object.hasOwn(written, e.variable), `${e.variable}: written or left out, never both`);
    const unset = text.split('\n').find((l) => l.startsWith('left unset, so their defaults hold: ')) ?? '';
    for (const what of Object.values(LEFT_OUT)) assert.ok(unset.includes(what), `${what}: said in plain words`);
    const shared = projectKeys.filter((k) => k.levels.length > 1 && k.variable !== 'RT_POSTHOG_PROJECT_ID');
    for (const e of shared) assert.ok(!Object.hasOwn(written, e.variable), `${e.variable}: the system's or the operator's, left out`);
    assert.match(text, new RegExp(`^${shared.length} more settings are left to this machine's or the system's defaults$`, 'm'));
    assert.deepEqual(
      [written.RT_VERSION_FILE, written.RT_NOTES_CHANGELOG, written.RT_VERSION_MANIFEST, written.RT_NOTES_CLIENT, written.RT_NOTES_GENERATE, written.RT_VERSION_LINE, written.RT_SYSTEM_LANES, written.RT_TEST_COMMAND],
      ['VERSION', 'CHANGELOG.md', 'none', 'none', 'none', '1.0', 'skip', 'none'],
    );
    assert.equal(written.RT_NOTES_GENERATED, undefined);
    assert.equal(written.RT_POSTHOG_PROJECT_ID, 'none');
    assert.equal(written.RT_COPY_UPDATE_RELEASE, 'none');
    const settings = loadSettings({ env: {}, root: null, localDir: null, repoRoot: root });
    assert.equal(loadReleaseFiles({ fact: (key) => settings.get(key) ?? null }).changelog, 'CHANGELOG.md');
    assert.match(text, /✅ read back: the first train is 1\.0\.0\.0; a release writes VERSION, CHANGELOG\.md/);

    const { results, questions: asked } = blankSmoke({ product: root, names: [] });
    assert.deepEqual(results.filter((r) => !r.ok), []);
    const factsLeft = asked.filter((q) => q.how === 'old path').map((q) => q.variable);
    const notProject = REGISTRY.filter((e) => e.productFact && !e.levels.includes('project')).map((e) => e.variable);
    assert.deepEqual(factsLeft.sort(), [...left.filter((v) => REGISTRY.find((e) => e.variable === v)?.productFact), ...notProject].sort());
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// protects: a second run changes nothing, and a dry run writes nothing while it shows the diff
test('#199 a second run changes nothing; --dry-run writes nothing', async () => {
  const root = product();
  try {
    const before = read(root, PRODUCT_FILE);
    const dry = await run(root, ['--dry-run']);
    assert.equal(dry.status, 0, dry.text);
    assert.equal(read(root, PRODUCT_FILE), before);
    assert.match(dry.text, /would write rational-trains\.product\.conf:\n {2}\+ RT_VERSION_LINE=1\.0\n/);
    assert.match(dry.text, /✅ as it would read back: the first train is 1\.0\.0\.0/);
    assert.equal((await run(root)).status, 0);
    const once = read(root, PRODUCT_FILE);
    const again = await run(root);
    assert.equal(again.status, 0, again.text);
    assert.equal(read(root, PRODUCT_FILE), once);
    assert.match(again.text, /rational-trains\.product\.conf: nothing to change/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// protects: [2599-4a4d11] a product's scripts and version become its proposals, and a value the person wrote is never replaced
test('#199 scripts and VERSION 2.3.1 propose RT_TEST_COMMAND=test and RT_VERSION_LINE=2.3; a written value stays', async () => {
  const pkg = JSON.stringify({ name: 'shop', version: '2.3.1', scripts: { test: 'vitest run', 'test:e2e': 'playwright test', lint: 'eslint .' } });
  const root = product({
    blank: false,
    bootstrap: false,
    files: { 'package.json': pkg, 'package-lock.json': '{}', VERSION: '2.3.1\n', 'CHANGELOG.md': `# Changelog\n\n${ANCHOR}\n`, [PRODUCT_FILE]: 'RT_MIGRATIONS_DIR=db/migrations\n', 'supabase/migrations/.keep': '' },
  });
  try {
    const f = facts(root);
    const asked = Object.fromEntries(questions(f).map((q) => [q.id, q.default]));
    assert.deepEqual(asked, { RT_PRODUCT_LABEL: OLD_PRODUCT_LABEL, RT_VERSION_LINE: '2.3', RT_PRODUCTION_URL: 'none', RT_POSTHOG_PROJECT_ID: 'none', RT_COPY_UPDATE_RELEASE: 'none', RT_TEST_COMMAND: 'test', RT_GATES: 'tests lint crapper depcruise deps eslint gitleaks jscpd knip mutator osv semgrep', RT_AUTOPILOT: 'full' });
    const { wanted } = proposals(f, { ...asked, RT_NOTES_CHANGELOG: 'CHANGELOG.md' });
    const value = Object.fromEntries(wanted.map((w) => [w.variable, w.value]));
    assert.deepEqual([value.RT_TEST_COMMAND, value.RT_TEST_REPORT, value.RT_VERSION_MANIFEST, value.RT_APP_DIR, value.RT_INSTALL_FILTERS], ['test', 'vitest-json', 'package.json', '.', 'none']);
    assert.equal(value.RT_MIGRATIONS_DIR, undefined, 'the written value is not proposed again');
    const unit = proposals({ ...f, kept: { ...f.kept, RT_TEST_COMMAND: 'unit' }, vitest: ['unit'] }, { ...asked, RT_TEST_COMMAND: 'test' }).wanted;
    assert.equal(unit.find((w) => w.variable === 'RT_TEST_REPORT')?.value, 'vitest-json', 'the report follows the kept test script');

    const { status, text } = await run(root);
    assert.equal(status, 0, text);
    assert.deepEqual([conf(root).RT_MIGRATIONS_DIR, conf(root).RT_TEST_COMMAND, conf(root).RT_VERSION_LINE], ['db/migrations', 'test', '2.3']);
    assert.match(text, /kept as you set them: 1 line of rational-trains\.product\.conf/);
    assert.match(text, /the first train is 2\.3\.2\.0; a release writes VERSION, package\.json, CHANGELOG\.md/);
    assert.match(text, /an existing product: its first train is a survey of its tests and code, .*`node \S*ci\/survey\.mjs`/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// protects: the newest v* tag gives the line when nothing else carries a version, and the one workspace app is found
test('#199 a workspace app and a tag: RT_APP_DIR is the package with scripts, the line the newest tag', () => {
  const root = product({
    blank: false,
    bootstrap: false,
    files: {
      'package.json': JSON.stringify({ name: 'mono', private: true }),
      'pnpm-workspace.yaml': "packages:\n  - 'apps/*'\n  - packages/ui\n",
      'pnpm-lock.yaml': '',
      'apps/web/package.json': JSON.stringify({ name: '@mono/web', scripts: { build: 'vite build' } }),
      'apps/docs/package.json': JSON.stringify({ name: '@mono/docs' }),
      'packages/ui/package.json': JSON.stringify({ name: '@mono/ui' }),
    },
  });
  try {
    const f = facts(root, { tags: 'v0.9.0\nv0.10.2\nnot-a-version\n' });
    assert.deepEqual([f.appDir, f.lockfile, f.version, f.line, f.tests], ['apps/web', 'pnpm', '0.10.2.0', '0.10', []]);
    const value = Object.fromEntries(proposals(f, { RT_TEST_COMMAND: 'none' }).wanted.map((w) => [w.variable, w.value]));
    assert.deepEqual([value.RT_APP_DIR, value.RT_INSTALL_FILTERS, value.RT_TEST_COMMAND, value.RT_TEST_REPORT], ['apps/web', '@mono/web...', 'none', 'none']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// protects: a changelog with no anchor is asked about, and the release's withChangelog takes the file it leaves
test('#199 a CHANGELOG.md with no anchor is asked about; yes adds the line withChangelog writes under', async () => {
  const root = product({ files: { 'CHANGELOG.md': '# Changelog\n\n## 0.1.0\n- first\n', 'NOTES.md': `# Notes\n\n${ANCHOR}\n` } });
  try {
    const q = questions(facts(root)).find((x) => x.id === 'anchor');
    assert.equal(q?.default, 'yes');
    assert.ok(q.valid('NOTES.md') && !q.valid('../x'));
    const dry = await run(root, ['--dry-run']);
    assert.match(dry.text, /would write CHANGELOG\.md: \+ <!-- new entries/);
    assert.ok(!read(root, 'CHANGELOG.md').includes(ANCHOR));

    const answers = path.join(root, 'answers.json');
    fs.writeFileSync(answers, JSON.stringify({ 'product.anchor': 'NOTES.md' }));
    const other = await run(root, ['--dry-run', '--answers', answers]);
    assert.match(other.text, /\+ RT_NOTES_CHANGELOG=NOTES\.md/);
    assert.match(other.text, /a release writes VERSION, NOTES\.md/);

    const { status, text } = await run(root);
    assert.equal(status, 0, text);
    const changelog = read(root, 'CHANGELOG.md');
    assert.equal(changelog, `# Changelog\n\n${ANCHOR}\n\n## 0.1.0\n- first\n`);
    assert.match(withChangelog(changelog, '## 1.0.0.0 — today\n- second\n', '1.0.0.0', '1.0.0.0'), new RegExp(`${ANCHOR}\n\n## 1\\.0\\.0\\.0 — today\n- second\n\n## 0\\.1\\.0`));
    assert.equal(questions(facts(root)).find((x) => x.id === 'anchor'), undefined, 'asked once');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// protects: RT_VERSION_FILE=none is never proposed; a missing VERSION and a refused release are each a ❌ with the line
test('#199 RT_VERSION_FILE=none is never proposed; a missing VERSION or a refused release file is ❌', async () => {
  const bare = product({ bootstrap: false, files: { 'CHANGELOG.md': `# Changelog\n\n${ANCHOR}\n` } });
  const generated = product({ files: { [PRODUCT_FILE]: `${read(BLANK, PRODUCT_FILE)}RT_NOTES_GENERATED=notes.json\n` } });
  try {
    const f = facts(bare);
    assert.equal(proposals(f, { RT_TEST_COMMAND: 'none' }).wanted.find((w) => w.variable === 'RT_VERSION_FILE')?.value, 'VERSION');
    const missing = await run(bare);
    assert.equal(missing.status, 1);
    assert.match(missing.text, /❌ VERSION is not there, and every release numbers itself from it: echo 0\.0\.0 > VERSION, then run this step again/);
    assert.equal(conf(bare).RT_VERSION_FILE, 'VERSION');

    const refused = await run(generated);
    assert.equal(refused.status, 1);
    assert.match(refused.text, /left unset, the command that writes your generated notes: .*`RT_NOTES_GENERATE=<the command that writes it>`.*then run this step again/);
    assert.match(refused.text, /❌ the settings: RT_NOTES_GENERATED is set and RT_NOTES_GENERATE is not.* then run this step again/);
  } finally {
    for (const dir of [bare, generated]) fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: a key committed in the product file is named in the plan, its value never printed (#336, C7)
test('#336 the plan names a secret-shaped line of the product file and hides its value', async () => {
  const hex = '0'.repeat(40);
  const app = 'apps/CustomerPortal2/web-frontend';
  const root = product({ files: { [PRODUCT_FILE]: `${read(BLANK, PRODUCT_FILE)}GEMINI_API_KEY=fake-gemini\nSHOP_SECRET=fake-shop\nDEPLOY_HOOK=${hex}\nRT_APP_DIR=${app}\n` } });
  try {
    const f = facts(root);
    assert.deepEqual([f.kept.GEMINI_API_KEY, f.kept.SHOP_SECRET, f.kept.DEPLOY_HOOK, f.kept.RT_APP_DIR], [HIDDEN, HIDDEN, HIDDEN, app]);
    const { status, text } = await run(root, ['--plan']);
    assert.equal(status, 0, text);
    for (const name of ['GEMINI_API_KEY', 'SHOP_SECRET', 'DEPLOY_HOOK']) assert.ok(text.includes(name), name);
    for (const value of ['fake-gemini', 'fake-shop', hex]) assert.ok(!text.includes(value), 'a value is printed');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// protects: a flow-list pnpm-workspace.yaml finds its app and its test script (#336, C8)
test("#336 pnpm-workspace.yaml's packages: ['apps/*'] finds the app and proposes its test script", () => {
  const files = {
    'package.json': JSON.stringify({ name: 'mono', private: true }),
    'pnpm-lock.yaml': '',
    'apps/web/package.json': JSON.stringify({ name: '@mono/web', scripts: { test: 'vitest run' } }),
    'tools/package.json': JSON.stringify({ name: 'tools', scripts: { test: 'node --test' } }),
  };
  for (const yaml of ["packages: ['apps/*']\n", "packages:\r\n  - 'apps/*'\r\n",'packages: [\n  "apps/*", # the app\n  packages/ui\n]\nonlyBuiltDependencies:\n  - tools\n']) {
    const root = product({ blank: false, bootstrap: false, files: { ...files, 'pnpm-workspace.yaml': yaml } });
    try {
      const f = facts(root);
      assert.deepEqual([f.appDir, f.tests], ['apps/web', ['test']], yaml);
      assert.equal(proposals(f, { RT_TEST_COMMAND: f.tests[0] }).wanted.find((w) => w.variable === 'RT_TEST_COMMAND')?.value, 'test');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

// protects: [1813-1558a5] a trailing space or comment after `packages:` still yields the block's globs
test('[1813-1558a5] pnpm-workspace.yaml with a trailing space or a comment after packages: finds the app', () => {
  for (const yaml of ["packages: \n  - 'apps/*'\n", 'packages:\t# the apps\n  - apps/*\n']) {
    const root = product({ blank: false, bootstrap: false, files: { 'package.json': JSON.stringify({ name: 'mono', private: true }), 'pnpm-lock.yaml': '', 'pnpm-workspace.yaml': yaml, 'apps/web/package.json': JSON.stringify({ name: '@mono/web', scripts: { test: 'vitest run' } }) } });
    try {
      assert.deepEqual([facts(root).found, facts(root).foundWhy], ['apps/web', null], yaml);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

// protects: [1813-a76034] a workspace naming no one app says why its root stands in, bootstrap's RT_APP_DIR=. kept or not; ./apps/* is followed
test("[1813-a76034] RT_APP_DIR=. from several script packages or a ** glob says why; a leading ./ is followed", async () => {
  const pkg = (scripts) => JSON.stringify({ name: 'x', scripts });
  const top = { 'package.json': JSON.stringify({ name: 'mono', private: true }), 'pnpm-lock.yaml': '', 'apps/web/package.json': pkg({ test: 'vitest run' }) };
  const cases = [
    [{ 'pnpm-workspace.yaml': 'packages:\n  - apps/*\n', 'apps/admin/package.json': pkg({ build: 'vite build' }) }, '.', /^⚠️ your app's folder is \., the repository's root, as the files here name no one app: apps\/admin, apps\/web each have scripts of their own; where your app is elsewhere, write `RT_APP_DIR=<its folder>` into rational-trains\.product\.conf, then run this step again$/m],
    [{ 'pnpm-workspace.yaml': "packages:\n  - 'apps/**'\n" }, '.', /^⚠️ .* no one app: its workspace globs apps\/\*\* are not followed, only <folder>\/\* and plain folders are; /m],
    [{ 'package.json': JSON.stringify({ name: 'mono', private: true, workspaces: ['./apps/*/'] }) }, 'apps/web', null],
  ];
  for (const [files, found, said] of cases) {
    for (const kept of [{}, { [PRODUCT_FILE]: 'RT_APP_DIR=.\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\n' }]) {
      const root = product({ blank: false, bootstrap: false, files: { ...top, ...files, ...kept } });
      try {
        assert.equal(facts(root).found, found);
        const { text } = await run(root);
        if (said) assert.match(text, said, text);
        else assert.doesNotMatch(text, /no one app/);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

// protects: a workspace's exclusions hold: an excluded package with scripts is never the app, nor a second one
test("#1813 a workspace's ! exclusions leave their packages out of the app's folder", () => {
  const pkg = (scripts) => JSON.stringify({ name: 'x', scripts });
  const apps = { 'apps/web/package.json': pkg({ test: 'vitest run' }), 'apps/demo/package.json': pkg({ test: 'node --test' }), 'pnpm-lock.yaml': '' };
  const cases = [
    { 'package.json': JSON.stringify({ name: 'mono', private: true }), 'pnpm-workspace.yaml': "packages:\n  - './apps/*'\n  - '!apps/demo'\n" },
    { 'package.json': JSON.stringify({ name: 'mono', private: true, workspaces: ['apps/*', '!**/demo'] }) },
  ];
  for (const files of cases) {
    const root = product({ blank: false, bootstrap: false, files: { ...apps, ...files } });
    try {
      assert.deepEqual([facts(root).found, facts(root).foundWhy], ['apps/web', null], JSON.stringify(files));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

// protects: the version line's reason quotes the version as the product writes it, never the four-part form (#653)
test('#653 the version reason quotes VERSION as written', () => {
  const root = product({ blank: false, bootstrap: false, files: { 'package.json': JSON.stringify({ name: 'app' }), 'package-lock.json': '{}', VERSION: '0.1.0\n' } });
  try {
    assert.equal(questions(facts(root)).find((q) => q.id === 'RT_VERSION_LINE')?.why, 'VERSION says 0.1.0');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// protects: VERSION 0.0.0 beside the tag v1.2.0 proposes the line 1.3, and a kept line 1.2 is ❌ (#336, L6)
test('#336 a VERSION behind the newest tag: the first train is above the tag, never the tag again', async () => {
  const files = { 'package.json': JSON.stringify({ name: 'app', version: '0.0.0' }), 'package-lock.json': '{}', VERSION: '0.0.0\n', 'CHANGELOG.md': `# Changelog\n\n${ANCHOR}\n` };
  const tags = 'v1.1.0\nv1.2.0\n';
  const root = product({ blank: false, bootstrap: false, files });
  const kept = product({ blank: false, bootstrap: false, files: { ...files, [PRODUCT_FILE]: 'RT_VERSION_LINE=1.2\n' } });
  try {
    const f = facts(root, { tags });
    assert.deepEqual([f.version, f.line], ['1.2.0.0', '1.3']);
    assert.equal(questions(f).find((q) => q.id === 'RT_VERSION_LINE')?.why, 'the newest tag is v1.2.0, and VERSION says 0.0.0: one phase up, so the first release is above both');
    const { status, text } = await run(root, [], { tags });
    assert.equal(status, 0, text);
    assert.match(text, /✅ read back: the first train is 1\.3\.0\.0/);

    const refused = await run(kept, [], { tags });
    assert.equal(refused.status, 1);
    assert.match(refused.text, /❌ the first train would be 1\.2\.0\.0, not above v1\.2\.0, a version already released: run this step again and give a version line above it/);
  } finally {
    for (const dir of [root, kept]) fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: a changelog with no title gets the anchor above its first version, so a release never lands inside 1.0.0 (#336, L7)
test('#336 a changelog with no title: the anchor goes above its first version heading', () => {
  const changelog = withAnchor('## 1.0.0\n- first\n');
  assert.equal(changelog, `${ANCHOR}\n\n## 1.0.0\n- first\n`);
  assert.equal(withChangelog(changelog, '## 1.1.0.0 — today\n- second\n', '1.1.0.0', '1.1.0.0'), `${ANCHOR}\n\n## 1.1.0.0 — today\n- second\n\n## 1.0.0\n- first\n`);
  assert.equal(withAnchor('# Changelog\n\n## 1.0.0\n- first\n'), `# Changelog\n\n${ANCHOR}\n\n## 1.0.0\n- first\n`);
});

// protects: a running product moved off the label its trains carry, a new one left on the fallback, an explicit one replaced (#800)
test('#800 a product file with no RT_PRODUCT_LABEL: the wizard proposes one and writes it once; an explicit one is kept; none and the steering labels are no side label', async () => {
  const root = product({ files: { [PRODUCT_FILE]: 'RT_APP_DIR=.\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\n' } });
  try {
    const f = facts(root, { origin: 'https://github.com/example-owner/ops.git' });
    const asked = questions(f).find((q) => q.id === 'RT_PRODUCT_LABEL');
    assert.deepEqual([asked?.default, /in effect now/.test(asked?.why ?? '')], [OLD_PRODUCT_LABEL, true], 'a product file without the line: the label its trains already carry');
    const fresh = product({ blank: false, bootstrap: false });
    assert.equal(facts(fresh, { origin: 'https://github.com/example-owner/ops.git' }).label, 'ops-product', 'no product file: a reserved name made valid');
    fs.rmSync(fresh, { recursive: true, force: true });
    assert.equal(facts(root, { origin: 'git@github.com:o/shop.git', env: { RT_PRODUCT_LABEL: 'live' } }).label, 'live', 'the label in effect, where the environment sets one');
    assert.equal(step.apply(f, { RT_PRODUCT_LABEL: 'custom-shop' }, fakeIo(root).io).status, 0);
    assert.equal(conf(root).RT_PRODUCT_LABEL, 'custom-shop');
    const again = facts(root, { origin: 'git@github.com:o/shop.git' });
    assert.equal(questions(again).some((q) => q.id === 'RT_PRODUCT_LABEL'), false, 'never asked again');
    assert.equal(again.kept.RT_PRODUCT_LABEL, 'custom-shop');
    const { status, text } = await run(root);
    assert.equal(status, 0, text);
    assert.equal(conf(root).RT_PRODUCT_LABEL, 'custom-shop');
    const settings = loadSettings({ env: {}, root: null, localDir: null, repoRoot: root });
    assert.equal(productLabel((key) => settings.get(key)), 'custom-shop');

    fs.writeFileSync(path.join(root, PRODUCT_FILE), fs.readFileSync(path.join(root, PRODUCT_FILE), 'utf8').replace('RT_PRODUCT_LABEL=custom-shop\n', ''));
    fs.appendFileSync(path.join(root, PRODUCT_FILE), 'RT_PRODUCT_LABEL=None\n');
    assert.throws(() => loadSettings({ env: {}, root: null, localDir: null, repoRoot: root }).check(), (e) => e instanceof ConfigError && /RT_PRODUCT_LABEL.*none/.test(e.message));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  for (const label of ['none', 'NONE', 'rational-trains', 'P1', 'p2', 'P3', 'blocks-trains', 'Quality-History', 'OPS']) assert.equal(isProductLabel(label), false, label);
  for (const label of [OLD_PRODUCT_LABEL, 'example-product', 'P4', 'ops-tools', 'nonesuch']) assert.equal(isProductLabel(label), true, label);
  const steering = labelsFor('example-product').map((l) => l.name).filter((n) => n !== 'example-product');
  assert.deepEqual(steering.filter((n) => isProductLabel(n)), [], 'every label the deployment check makes, but the side label, is reserved');
});

// protects: #600 the PostHog question writes an answered id, and a kept value is settled and not asked
test('#600 RT_POSTHOG_PROJECT_ID: an answer is written, a kept value is not asked', () => {
  const root = product();
  try {
    const f = facts(root);
    const q = questions(f).find((x) => x.id === 'RT_POSTHOG_PROJECT_ID');
    assert.equal(q?.default, 'none');
    assert.ok(q.valid('100001') && q.valid('none') && !q.valid('0'));
    const { wanted, shared } = proposals(f, { RT_POSTHOG_PROJECT_ID: '100001' });
    assert.equal(wanted.find((w) => w.variable === 'RT_POSTHOG_PROJECT_ID')?.value, '100001');
    assert.ok(!shared.includes('RT_POSTHOG_PROJECT_ID'));
    const kept = { ...f, kept: { ...f.kept, RT_POSTHOG_PROJECT_ID: '42' } };
    assert.ok(!questions(kept).some((x) => x.id === 'RT_POSTHOG_PROJECT_ID'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// protects: a project id kept in rational-trains.env silently written over with none in the product file, for every other machine
test('#642 RT_POSTHOG_PROJECT_ID at the local level settles the question, and the product file leaves it out', async () => {
  const root = product({ files: { 'rational-trains.env': 'RT_POSTHOG_PROJECT_ID=100001\n' } });
  try {
    const f = facts(root, { local: true });
    assert.ok(!questions(f).some((x) => x.id === 'RT_POSTHOG_PROJECT_ID'));
    assert.match(String(step.settled?.(f, /** @type {any} */ ({})).RT_POSTHOG_PROJECT_ID), /^RT_POSTHOG_PROJECT_ID=100001, this machine's/);
    const { status, text } = await run(root, [], { local: true });
    assert.equal(status, 0, text);
    assert.equal(conf(root).RT_POSTHOG_PROJECT_ID, undefined);
    assert.match(text, /^\d+ more settings are left to this machine's or the system's defaults$/m);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// protects: #599 a new install's update is no release of its app, and an answers file may keep today's
test('#599 RT_COPY_UPDATE_RELEASE: asked with none, an answers file may write version, a kept value is not asked', async () => {
  const root = product();
  try {
    const q = questions(facts(root)).find((x) => x.id === 'RT_COPY_UPDATE_RELEASE');
    assert.equal(q?.default, 'none');
    assert.ok(q.valid('none') && q.valid('version') && !q.valid('yes'));
    const answers = path.join(root, 'answers.json');
    fs.writeFileSync(answers, JSON.stringify({ 'product.RT_COPY_UPDATE_RELEASE': 'version' }));
    const { status, text } = await run(root, ['--answers', answers]);
    assert.equal(status, 0, text);
    assert.equal(conf(root).RT_COPY_UPDATE_RELEASE, 'version');
    assert.ok(!questions(facts(root)).some((x) => x.id === 'RT_COPY_UPDATE_RELEASE'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// protects: a product with no lockfile written RT_INSTALL_COMMAND=none by guess, or a locked product's installs switched off
test('#604 RT_INSTALL_COMMAND: asked with no default where the root has no lockfile, written only from an answer', async () => {
  const root = product({ lockfile: false });
  try {
    const q = questions(facts(root)).find((x) => x.id === 'RT_INSTALL_COMMAND');
    assert.ok(q, 'asked');
    assert.equal(q.default, undefined, 'no default guessed from package.json');
    assert.ok(q.valid('none') && q.valid('make deps') && !q.valid('a\nb'));
    const open = await run(root);
    assert.equal(open.status, 1, open.text);
    assert.match(open.text, /❌ no product adapter at your product's root, so how it installs is not known: run this step again and give the command that installs its dependencies, or none/);
    assert.equal(conf(root).RT_INSTALL_COMMAND, undefined, 'an unanswered question never writes none');
    const answers = path.join(root, 'answers.json');
    fs.writeFileSync(answers, JSON.stringify({ 'product.RT_INSTALL_COMMAND': 'none' }));
    const answered = await run(root, ['--answers', answers]);
    assert.equal(answered.status, 0, answered.text);
    assert.equal(conf(root).RT_INSTALL_COMMAND, 'none');
    assert.doesNotMatch(answered.text, /lockfile|lock\.json/);
    assert.ok(!questions(facts(root)).some((x) => x.id === 'RT_INSTALL_COMMAND'), 'a kept value is not asked');
    fs.appendFileSync(path.join(root, PRODUCT_FILE), 'RT_INSTALL_COMMAND=make deps\n');
    const unnamed = await run(root);
    assert.equal(unnamed.status, 1, unnamed.text);
    assert.match(unnamed.text, /❌ the install command make deps: the cloud test run installs by it, and the runner's image is made from the files it reads: name them in rational-trains\.product\.conf, `RT_INSTALL_INPUTS=pyproject\.toml uv\.lock` say, then run this step again/, '#457');
    fs.appendFileSync(path.join(root, PRODUCT_FILE), 'RT_INSTALL_INPUTS=Makefile deps.txt\n');
    const lockless = await run(root);
    assert.equal(lockless.status, 0, lockless.text);
    assert.match(lockless.text, /^the install command make deps: the cloud test run installs by it, and the runner's image is made again when one of Makefile deps\.txt changes$/m);
    fs.writeFileSync(path.join(root, 'package-lock.json'), '{}');
    const locked = await run(root);
    assert.equal(locked.status, 0, locked.text);
    assert.match(locked.text, /the install command make deps: the cloud test run installs by it, not by your lockfile, and the runner's image/, '#733 L15: a command beside a lockfile is no longer refused (#457)');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// protects: a shrinkwrap-only product let past the install question that the runner, reading only the two lockfiles, needs
test('#642 npm-shrinkwrap.json alone is no runner lockfile: RT_INSTALL_COMMAND asked, and unanswered is ❌', async () => {
  const root = product({ lockfile: false, files: { 'npm-shrinkwrap.json': '{}' } });
  try {
    assert.ok(questions(facts(root)).some((x) => x.id === 'RT_INSTALL_COMMAND'));
    const open = await run(root);
    assert.equal(open.status, 1, open.text);
    assert.match(open.text, /❌ no pnpm-lock\.yaml or package-lock\.json at your product's root/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('#604 an npm or pnpm product: RT_INSTALL_COMMAND not asked, and left unset', async () => {
  for (const lock of ['package-lock.json', 'pnpm-lock.yaml']) {
    const root = product({ lockfile: false, files: { [lock]: '' } });
    try {
      assert.ok(!questions(facts(root)).some((x) => x.id === 'RT_INSTALL_COMMAND'), lock);
      const { status, text } = await run(root);
      assert.equal(status, 0, text);
      assert.equal(conf(root).RT_INSTALL_COMMAND, undefined, lock);
      assert.match(text, /left unset, so their defaults hold: .*the install command, which your lockfile gives/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});
