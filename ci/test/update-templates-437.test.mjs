import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { PRODUCT_FACTS_ENV, VERSION_LINE_ENV } from '../../lib/test-names.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { CHANGELOG_START } from '../../train/setup/bootstrap.mjs';
import { OLD_PRODUCT_LABEL } from '../../lib/product.mjs';
import { classify, fingerprint, forProduct, labelled, MANIFEST, readManifest, withTemplates } from '../../train/setup/templates.mjs';
import { LABEL_PLACEHOLDER, TEMPLATE_DIR, TEMPLATES, unlabelled } from '../../lib/issue-templates.mjs';
import { closeOutSteps } from '../../train/render.mjs';
import { refreshTemplates } from '../../train/update-release.mjs';
import { copySystem } from './fixtures/product.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-templates-437-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const env = { ...process.env };
for (const k of Object.keys({ ...PRODUCT_FACTS_ENV, ...VERSION_LINE_ENV })) delete env[k];

const OLD = `labels: ${OLD_PRODUCT_LABEL}\nan old train\n`;
const manifest = readManifest(systemRoot());

function product(files) {
  const root = fs.mkdtempSync(path.join(dir, 'product-'));
  for (const [rel, text] of Object.entries({ 'rational-trains.product.conf': 'RT_PRODUCT_LABEL=shop\n', ...files })) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
}

// protects: the release step refreshes a released template (labelled), keeps a hand-edited one, and names both
test('the release step replaces a template a release laid and keeps a hand-edited one, naming both', () => {
  const sysRoot = fs.mkdtempSync(path.join(dir, 'system-'));
  const m = structuredClone(manifest);
  m['autopilot-train.md'].released[fingerprint(OLD)] = '0.7.8';
  fs.mkdirSync(path.dirname(path.join(sysRoot, MANIFEST)), { recursive: true });
  fs.writeFileSync(path.join(sysRoot, MANIFEST), JSON.stringify(m));
  const root = product({ [`${TEMPLATE_DIR}/autopilot-train.md`]: OLD.replace(OLD_PRODUCT_LABEL, 'shop'), [`${TEMPLATE_DIR}/ambulance-train.md`]: 'ours\n' });
  const r = refreshTemplates({ root, sysRoot });
  assert.deepEqual(r.files, [`${TEMPLATE_DIR}/autopilot-train.md`]);
  assert.equal(fs.readFileSync(path.join(root, TEMPLATE_DIR, 'autopilot-train.md'), 'utf8'), labelled(m['autopilot-train.md'].text, 'shop'));
  assert.equal(fs.readFileSync(path.join(root, TEMPLATE_DIR, 'ambulance-train.md'), 'utf8'), 'ours\n');
  assert.match(r.lines.join('\n'), /autopilot-train\.md: v0\.7\.8's template, replaced[\s\S]*! \.github\/ISSUE_TEMPLATE\/ambulance-train\.md: the product's own/);
  assert.ok(!fs.existsSync(path.join(root, TEMPLATE_DIR, 'train-close-out.md')), 'an absent template is not laid by an update');
});

// protects: an older updater stages only the step's `files`: the refreshed templates are among them, with a version file and without
test("the new release's step, as an older updater runs it, returns the refreshed templates among its files", () => {
  const m = structuredClone(manifest);
  for (const t of TEMPLATES) m[t].released[fingerprint(OLD)] = '0.7.8';
  const olds = Object.fromEntries(TEMPLATES.map((t) => [`${TEMPLATE_DIR}/${t}`, OLD]));
  for (const withVersion of [false, true]) {
    const root = product({ ...olds, ...(withVersion ? { VERSION: '1.2.3\n', 'CHANGELOG.md': CHANGELOG_START, 'rational-trains.product.conf': 'RT_PRODUCT_LABEL=shop\nRT_APP_DIR=.\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\nRT_VERSION_FILE=VERSION\nRT_VERSION_LINE=1.0\nRT_VERSION_MANIFEST=none\nRT_NOTES_CHANGELOG=CHANGELOG.md\nRT_NOTES_CLIENT=none\nRT_NOTES_GENERATE=none\nRT_STATIC_BASELINES=none\n', 'package.json': '{}\n' } : {}) });
    const sys = copySystem(path.join(root, 'rational-trains'), { tests: false });
    fs.writeFileSync(path.join(sys, MANIFEST), JSON.stringify(m));
    const r = spawnSync(process.execPath, [path.join(sys, 'train/update-release.mjs'), '--from', '0.7.8', '--to', '0.7.16', '--source', 'example-owner/example-system'], { encoding: 'utf8', env: { ...env, RT_PRODUCT_ROOT: root } });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout.trim().split('\n').at(-1));
    assert.equal(Boolean(out.version), withVersion, r.stdout);
    for (const t of TEMPLATES) {
      assert.ok(out.files.includes(`${TEMPLATE_DIR}/${t}`), `${t} (version file: ${withVersion})`);
      assert.equal(fs.readFileSync(path.join(root, TEMPLATE_DIR, t), 'utf8'), labelled(m[t].text, 'shop'));
    }
  }
});

// protects: #2556 a rollback written by the installed release's tool laying that release's templates over the older copy's
test("#2556 the release step run from the installed copy beside the one laid reads the laid copy's templates", () => {
  const root = product({ [`${TEMPLATE_DIR}/autopilot-train.md`]: OLD });
  for (const [folder, text] of [['rational-trains', 'labels: LAID\n'], ['.rational-trains-installed', 'labels: INSTALLED\n']]) {
    const sys = copySystem(path.join(root, folder), { tests: false });
    const m = structuredClone(manifest);
    m['autopilot-train.md'] = { ...m['autopilot-train.md'], text, released: { [fingerprint(OLD)]: '0.8.7.1' } };
    fs.writeFileSync(path.join(sys, MANIFEST), JSON.stringify(m));
    fs.writeFileSync(path.join(sys, path.dirname(MANIFEST), 'templates', 'autopilot-train.md'), text);
  }
  const r = spawnSync(process.execPath, [path.join(root, '.rational-trains-installed/train/update-release.mjs'), '--from', '0.8.7.1', '--to', '0.8.7', '--source', 'example-owner/example-system'], { encoding: 'utf8', env: { ...env, RT_PRODUCT_ROOT: root } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(fs.readFileSync(path.join(root, TEMPLATE_DIR, 'autopilot-train.md'), 'utf8'), /LAID/);
});

// protects: a refused release step leaves the product's templates as they were
test('a release step refused after its templates were planned writes none of them', () => {
  const root = product({ [`${TEMPLATE_DIR}/autopilot-train.md`]: manifest['autopilot-train.md'].text.replace(`labels: ${OLD_PRODUCT_LABEL}`, 'labels: x'), VERSION: '1.2.3\n', 'CHANGELOG.md': CHANGELOG_START, 'rational-trains.product.conf': 'RT_PRODUCT_LABEL=shop\nRT_APP_DIR=.\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\nRT_VERSION_FILE=VERSION\n', 'package.json': '{}\n' });
  const sys = copySystem(path.join(root, 'rational-trains'), { tests: false });
  const m = JSON.parse(fs.readFileSync(path.join(sys, MANIFEST), 'utf8'));
  const old = fs.readFileSync(path.join(root, TEMPLATE_DIR, 'autopilot-train.md'), 'utf8');
  m['autopilot-train.md'].released[fingerprint(old)] = '0.7.8';
  fs.writeFileSync(path.join(sys, MANIFEST), JSON.stringify(m));
  const r = spawnSync(process.execPath, [path.join(sys, 'train/update-release.mjs'), '--from', '0.7.8', '--to', '0.7.16', '--source', 'example-owner/example-system'], { encoding: 'utf8', env: { ...env, RT_PRODUCT_ROOT: root } });
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /RT_VERSION_LINE/);
  assert.equal(fs.readFileSync(path.join(root, TEMPLATE_DIR, 'autopilot-train.md'), 'utf8'), old);
});

// The copy era's own texts as the first product's history holds them (#606), by fingerprint: the fixture holds them
// scrubbed, so the shipped manifest is pinned to the real ones here.
const COPY_ERA = {
  'autopilot-train.md': 'b122b7de738b8cfb807feeef96c67987aac775495d8f3ed827ff1c69afdc6b3e',
  'ambulance-train.md': 'e8d3d182580c60065dc8ae04d05210e470d6c16c8edf48c45da5c5c4f975618d',
};

// protects: a template the system wrote inside the first product (#606) is replaced in bootstrap and the update; a hand edit of it is kept
test("the first product's copy-era templates are stale; a hand edit of one is still the product's own", () => {
  const era = Object.fromEntries(['autopilot-train.md', 'ambulance-train.md'].map((t) => [t, fs.readFileSync(path.join(import.meta.dirname, 'fixtures/copy-era-606', t), 'utf8')]));
  const sysRoot = fs.mkdtempSync(path.join(dir, 'system-'));
  const m = structuredClone(manifest);
  for (const [t, text] of Object.entries(era)) {
    assert.equal(manifest[t].released[COPY_ERA[t]], 'copy era', `${t}: the release knows the copy era's own text`);
    m[t].released[fingerprint(text)] = 'copy era';
  }
  fs.mkdirSync(path.dirname(path.join(sysRoot, MANIFEST)), { recursive: true });
  fs.writeFileSync(path.join(sysRoot, MANIFEST), JSON.stringify(m));
  const files = { 'rational-trains.product.conf': `RT_PRODUCT_LABEL=${OLD_PRODUCT_LABEL}\n`, ...Object.fromEntries(Object.entries(era).map(([t, text]) => [`${TEMPLATE_DIR}/${t}`, text])) };
  const stale = Object.keys(era).map((t) => ({ rel: `${TEMPLATE_DIR}/${t}`, from: 'copy era' }));
  assert.deepEqual(classify(product(files), OLD_PRODUCT_LABEL, m).stale, stale);
  const root = product(files);
  const r = refreshTemplates({ root, sysRoot });
  assert.deepEqual(r.files, stale.map((s) => s.rel));
  assert.match(r.lines[0], /autopilot-train\.md: copy era's template, replaced by the system's$/);
  for (const t of Object.keys(era)) assert.equal(fs.readFileSync(path.join(root, TEMPLATE_DIR, t), 'utf8'), labelled(m[t].text, OLD_PRODUCT_LABEL));
  const edited = product({ ...files, [`${TEMPLATE_DIR}/autopilot-train.md`]: `${era['autopilot-train.md']}our own line\n` });
  assert.deepEqual(classify(edited, OLD_PRODUCT_LABEL, m).kept, [`${TEMPLATE_DIR}/autopilot-train.md`]);
});

// protects: the system's release records the shipped templates under its version and keeps each older fingerprint's first version
test("the release's manifest: the new text, its fingerprint under the version, older ones kept", () => {
  const once = JSON.parse(withTemplates(null, { 'a.md': 'one\n' }, '0.1.0'));
  const twice = JSON.parse(withTemplates(JSON.stringify(once), { 'a.md': 'two\n' }, '0.2.0'));
  const again = JSON.parse(withTemplates(JSON.stringify(twice), { 'a.md': 'two\n' }, '0.3.0'));
  assert.deepEqual(again, { 'a.md': { released: { [fingerprint('one\n')]: '0.1.0', [fingerprint('two\n')]: '0.2.0' } } });
});

// protects: a template that names one product, and an old release's text missed once its token is neutral (#800)
test('#800 the templates carry a neutral side label; a text an older release laid under the old token is still that release\'s', () => {
  for (const t of TEMPLATES) {
    const text = fs.readFileSync(path.join(systemRoot(), TEMPLATE_DIR, t), 'utf8');
    assert.doesNotMatch(text, new RegExp(`(^labels: |side label \`|--label )${OLD_PRODUCT_LABEL}\\b`, 'm'), t);
    assert.equal(labelled(text, 'shop').includes(LABEL_PLACEHOLDER), false, t);
  }
  const close = fs.readFileSync(path.join(systemRoot(), TEMPLATE_DIR, 'train-close-out.md'), 'utf8');
  assert.match(labelled(close, 'shop'), /^labels: shop$/m);
  assert.equal(unlabelled(labelled(close, 'shop'), 'shop'), forProduct(close));
  const legacy = close.replaceAll(LABEL_PLACEHOLDER, OLD_PRODUCT_LABEL);
  assert.equal(labelled(legacy, 'shop'), labelled(close, 'shop'), "an older release's text renders as the new one");
  const before = `${legacy.replace(/^<!-- \/?rt:system-release-check.*\n/gm, '')}an older line\n`;
  const m = structuredClone(manifest);
  m['train-close-out.md'].released = { [fingerprint(before)]: '0.7.12' };
  const old = product({ [`${TEMPLATE_DIR}/train-close-out.md`]: labelled(before, 'shop') });
  assert.deepEqual(classify(old, 'shop', m).stale, [{ rel: `${TEMPLATE_DIR}/train-close-out.md`, from: '0.7.12' }]);
  const sysRoot = fs.mkdtempSync(path.join(dir, 'system-'));
  fs.mkdirSync(path.dirname(path.join(sysRoot, MANIFEST)), { recursive: true });
  fs.writeFileSync(path.join(sysRoot, MANIFEST), JSON.stringify(m));
  fs.cpSync(path.join(systemRoot(), 'train/setup/templates'), path.join(sysRoot, 'train/setup/templates'), { recursive: true });
  assert.deepEqual(refreshTemplates({ root: old, sysRoot }).files, [`${TEMPLATE_DIR}/train-close-out.md`]);
  assert.equal(fs.readFileSync(path.join(old, TEMPLATE_DIR, 'train-close-out.md'), 'utf8'), labelled(close, 'shop'));
  const edited = product({ [`${TEMPLATE_DIR}/train-close-out.md`]: labelled(`${before}our own line\n`, 'shop') });
  assert.deepEqual(classify(edited, 'shop', m).kept, [`${TEMPLATE_DIR}/train-close-out.md`]);
});

// protects: #1100 a product's close-out carries no system release check, fresh or refreshed, and its rendering stays a release's after the next one
test("#1100 a product's close-out has 2c not needed and no --release-check: the release records its rendering, an older release's text and this one's are stale", () => {
  const close = fs.readFileSync(path.join(systemRoot(), TEMPLATE_DIR, 'train-close-out.md'), 'utf8');
  assert.match(close, /rehearsal\.mjs --release-check/, "the system's own close-out keeps it");
  const shop = labelled(close, 'shop');
  assert.doesNotMatch(shop, /--release-check|rt:system-release-check/);
  assert.deepEqual(closeOutSteps(shop).find((x) => x.id === '2c'), { id: '2c', done: true });
  const sysRoot = fs.mkdtempSync(path.join(dir, 'system-'));
  fs.cpSync(path.join(systemRoot(), 'train/setup/templates'), path.join(sysRoot, 'train/setup/templates'), { recursive: true });
  const texts = Object.fromEntries(TEMPLATES.map((t) => [t, fs.readFileSync(path.join(systemRoot(), TEMPLATE_DIR, t), 'utf8')]));
  const unreleased = JSON.parse(fs.readFileSync(path.join(systemRoot(), MANIFEST), 'utf8'));
  delete unreleased['train-close-out.md'].released[fingerprint(forProduct(close))];
  const old = close.replace(/^<!-- \/?rt:system-release-check.*\n/gm, '');
  unreleased['train-close-out.md'].released[fingerprint(old)] = '0.7.26';
  const released = withTemplates(JSON.stringify(unreleased), texts, '9.9.9');
  assert.equal(JSON.parse(released)['train-close-out.md'].released[fingerprint(forProduct(close))], '9.9.9');
  assert.equal(JSON.parse(released)['train-close-out.md'].released[fingerprint(old)], '0.7.26', "an older release's fingerprint is kept");
  fs.writeFileSync(path.join(sysRoot, MANIFEST), released);
  const rel = `${TEMPLATE_DIR}/train-close-out.md`;
  const updated = product({ [rel]: labelled(old, 'shop') });
  assert.deepEqual(refreshTemplates({ root: updated, sysRoot }).files, [rel]);
  assert.equal(fs.readFileSync(path.join(updated, rel), 'utf8'), shop);
  fs.appendFileSync(path.join(sysRoot, 'train/setup/templates/train-close-out.md'), 'a later line\n');
  assert.deepEqual(classify(product({ [rel]: shop }), 'shop', readManifest(sysRoot)).stale, [{ rel, from: '9.9.9' }]);
});

// protects: #1153 a template a product receives names no step that moves the factory, the plugin, Claude Code or a skill
test("#1153 a product's train and close-out templates name no update.mjs, rehearsal, plugin refresh, gstack-upgrade or claude update", () => {
  const factoryStep = /(?<![\w-])update\.mjs|rehearsal\.mjs|--release-check|plugin-refresh\.mjs|plugin refresh|gstack-upgrade|claude update/i;
  const close = fs.readFileSync(path.join(systemRoot(), TEMPLATE_DIR, 'train-close-out.md'), 'utf8');
  assert.match(close, factoryStep, "the system's own close-out keeps its factory steps");
  for (const t of TEMPLATES) {
    const shipped = labelled(fs.readFileSync(path.join(systemRoot(), TEMPLATE_DIR, t), 'utf8'), 'shop');
    assert.doesNotMatch(shipped, factoryStep, t);
  }
});
