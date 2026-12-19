import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { MIGRATIONS } from '../../lib/update-migrations.mjs';
import { ConfigError, ENV_FILE, isNewer, loadSettings, ownVersion, REGISTRY, RETIRED } from '../../lib/settings.mjs';

const TOP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'settings-retired-929-')));
after(() => fs.rmSync(TOP, { recursive: true, force: true }));

const KEPT = { key: 'kept', variable: 'RT_KEPT_KEY', levels: ['local'], valid: /^[a-z]+$/, what: 'a kept key', readers: [] };
const GONE = Object.freeze({ variable: 'RT_GONE_KEY', removedIn: '1.2.3', until: '1.2.4', what: 'a fixture key' });

const load = (version) => {
  const root = fs.mkdtempSync(path.join(TOP, 'checkout-'));
  fs.mkdirSync(path.join(root, '.git'));
  fs.writeFileSync(path.join(root, ENV_FILE), 'RT_KEPT_KEY=abc\nRT_GONE_KEY=one\n');
  const localDir = path.join(root, 'local');
  fs.mkdirSync(localDir);
  fs.writeFileSync(path.join(localDir, 'dispatch.env'), 'RT_GONE_KEY=two\n');
  const told = [];
  const s = loadSettings({ env: {}, root, repoRoot: root, localDir, systemFile: path.join(root, 'none.conf'), registry: [KEPT], retired: [GONE], version, notice: (l) => told.push(l) });
  return { s, told, files: [path.join(root, ENV_FILE), path.join(localDir, 'dispatch.env')] };
};

// protects: a key an update removes stopping every tool between the merge and the machine step
test('a retired key in rational-trains.env and dispatch.env: one notice each and no ConfigError, through until', () => {
  for (const version of ['1.2.3', '1.2.4', null]) {
    const { s, told, files } = load(version);
    s.check();
    assert.equal(s.get('kept'), 'abc');
    assert.deepEqual(
      [...new Set(told)],
      files.map((f) => `${f}, line ${f.endsWith(ENV_FILE) ? 2 : 1}: RT_GONE_KEY (a fixture key) is retired in 1.2.3, read by nothing: take it out`),
      String(version),
    );
    assert.throws(() => s.get('RT_GONE_KEY'), /no setting is called "RT_GONE_KEY"/);
  }
});

// protects: the window never closing, a retired name hiding a stray line for good
test('past until, the retired key is refused with the retired hint, in either file', () => {
  const { s, files } = load('1.2.5');
  const refused = (file) => (e) => e instanceof ConfigError && e.variable === 'RT_GONE_KEY' && e.message.startsWith(`${file}, line `) && /which no tool reads: it was a fixture key, retired in 1\.2\.3 and let through with a notice up to 1\.2\.4\. Take the line out\./.test(e.message);
  assert.throws(() => s.check(), refused(files[0]));
  const { s: local, files: localFiles } = load('1.2.5');
  fs.writeFileSync(localFiles[0], 'RT_KEPT_KEY=abc\n');
  assert.throws(() => local.check(), refused(localFiles[1]));
});

const RELEASED = [...fs.readFileSync(new URL('../../CHANGELOG.md', import.meta.url), 'utf8').matchAll(/^## (\d+(?:\.\d+){2,3}) /gm)].map((m) => m[1]);
const previousRelease = (version) => RELEASED.filter((v) => isNewer(version, v)).reduce((a, v) => (isNewer(v, a) ? v : a), '0.0.0');

const windowGaps = (migrations, own, retired = RETIRED, registry = REGISTRY) => {
  const from = previousRelease(own);
  const gaps = [];
  for (const m of migrations.filter((x) => !isNewer(from, x.version))) {
    for (const name of m.settings.removed) {
      if (!retired.some((r) => r.variable === name && r.removedIn === m.version)) gaps.push(`${m.version}: ${name} removed, not in RETIRED`);
    }
    for (const [old, now] of m.settings.renamed) {
      if (!registry.some((e) => e.variable === now && e.was === old)) gaps.push(`${m.version}: ${old} → ${now}, no registry entry reads ${old}`);
    }
  }
  return gaps;
};

// protects: a release removing or renaming a key without the loader's one-release window
test('the window holds over MIGRATIONS, and a fixture migration that removes a key RETIRED lacks fails it', () => {
  const own = ownVersion();
  assert.ok(own, 'the copy carries its VERSION');
  assert.deepEqual(windowGaps(MIGRATIONS, own), []);
  const fixture = { version: own, settings: { renamed: [['RT_OLD_FIXTURE', 'RT_NEW_FIXTURE']], removed: ['RT_FIXTURE_GONE'] }, machine: [] };
  assert.deepEqual(windowGaps([...MIGRATIONS, fixture], own), [`${own}: RT_FIXTURE_GONE removed, not in RETIRED`, `${own}: RT_OLD_FIXTURE → RT_NEW_FIXTURE, no registry entry reads RT_OLD_FIXTURE`]);
  const covered = [{ variable: 'RT_FIXTURE_GONE', removedIn: own, until: '99.0.0', what: 'a fixture key' }];
  const renamed = [{ ...KEPT, variable: 'RT_NEW_FIXTURE', was: 'RT_OLD_FIXTURE' }];
  assert.deepEqual(windowGaps([...MIGRATIONS, fixture], own, covered, renamed), []);
  assert.deepEqual(windowGaps([{ ...fixture, version: '0.0.1' }], own), [], 'a migration before the previous release is out of the window');
});

// protects: a retired name that a registry entry still reads, or a window that ends before it opens
test('every RETIRED entry: a name no registry entry reads, its until after its removedIn', () => {
  for (const r of RETIRED) {
    assert.ok(!REGISTRY.some((e) => e.variable === r.variable || e.was === r.variable), r.variable);
    assert.ok(isNewer(r.until, r.removedIn), `${r.variable}: until ${r.until} after ${r.removedIn}`);
  }
});
