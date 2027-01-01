import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ConfigError, ENV_FILE, loadSettings, PRODUCT_FILE } from '../../lib/settings.mjs';
import { loadFacts } from '../../lib/product.mjs';
import { loadReleaseFiles, noVersionFile, OLD_RELEASE_FILES, releaseFiles, withManifestVersion } from '../../train/release-files.mjs';
import { PR_HEAD_FIELDS, RELEASE_FILES, releaseCar } from '../../train/release-queue.mjs';
import { trainRelease } from '../../train/train-release.mjs';
import { mainVersion } from '../../train/versions.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';
import { oneSide, productSettings, productTextCheck } from '../../ci/test/fixtures/product.mjs';
import { trackerAnswer } from '../../ci/test/fixtures/tracker-gh.mjs';

const textCheck = await productTextCheck();

const FIRST = Object.freeze({ ...OLD_RELEASE_FILES });
const MANIFEST = FIRST.versionManifest;
const CLIENT = FIRST.notesClient;
const MADE = FIRST.notesGenerated;
const GENERATE = FIRST.notesGenerate.split(' ');
const TODAY = ['VERSION', MANIFEST, MADE, 'CHANGELOG.md', CLIENT];
const TODAYS_TREES = { queue: '109793576147520a8eb3adfd34565ada092b721b', train: 'fa13d872d002b723ed3c8b978713ca6f330d4732' };
const filesOf = (values) => loadReleaseFiles({ fact: (key) => values[key] ?? null });
const unset = filesOf({});
const NO_PROBES = { metadata: () => null, gcloud: () => null, gitRemote: () => null };

const CHANGELOG = (...entries) => `# Changelog\n\n<!-- new entries go directly below this line -->\n${entries.map((e) => `\n${e}`).join('')}`;
const WHATSNEW = (...entries) => `<!--\n  rules\n-->\n${entries.map((e) => `\n${e}`).join('')}`;
const note = (v, date, text) => `## ${v} — ${date}\n\n- ${text}\n`;
const told = (v, text) => `## ${v}\n\n${text}\n`;
const GENERATOR = `import fs from 'node:fs';\nfs.writeFileSync('${MADE}', JSON.stringify([fs.readFileSync('VERSION', 'utf8').trim()]) + '\\n');\n`;
const PACKAGE = (three) => `{\n  "name": "app",\n  "version": "${three}",\n  "private": true\n}\n`;

function repo({ client = true, manifest = true, generator = true, pkg = PACKAGE } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-files-'));
  execFileSync('git', ['init', '-q', '--bare', 'origin.git'], { cwd: dir });
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  const g = (...a) => execFileSync('git', a, { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const w = (f, t) => {
    fs.mkdirSync(path.dirname(path.join(work, f)), { recursive: true });
    fs.writeFileSync(path.join(work, f), t);
  };
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@t');
  g('config', 'user.name', 't');
  g('remote', 'add', 'origin', path.join(dir, 'origin.git'));
  if (generator) w(GENERATE[1], GENERATOR);
  const r = {
    dir,
    work,
    g,
    w,
    has: (f) => fs.existsSync(path.join(work, f)),
    read: (f) => fs.readFileSync(path.join(work, f), 'utf8'),
    commit: (m) => g('add', '-A') + g('commit', '-qm', m),
    done: () => fs.rmSync(dir, { recursive: true, force: true }),
    stamp: (version, notes, clientNotes) => {
      w('VERSION', `${version}\n`);
      if (manifest) w(MANIFEST, pkg(version.split('.').slice(0, 3).join('.')));
      if (generator) w(MADE, `${JSON.stringify([version])}\n`);
      w('CHANGELOG.md', CHANGELOG(...notes));
      if (client) w(CLIENT, WHATSNEW(...clientNotes));
    },
  };
  return r;
}

const LAST = [note('0.5.31.0', '2026-10-22', 'the last train')];
const LAST_TOLD = [told('0.5.31.0', 'The last train.')];

function intoMain(shape) {
  const r = repo(shape);
  r.w('src/shared.js', 'export const a = 1;\n');
  r.stamp('0.5.31.0', LAST, LAST_TOLD);
  r.commit('base');
  r.g('push', '-q', 'origin', 'main');
  r.g('checkout', '-qb', 'feat/77-thing');
  r.w('src/car.js', 'export const car = 77;\n');
  r.stamp('0.5.32.0', [note('0.5.32.0', '2026-10-23', 'ours'), ...LAST], [told('0.5.32.0', 'Ours.'), ...LAST_TOLD]);
  r.commit('car');
  r.g('checkout', '-q', 'main');
  r.w('src/other.js', 'export const other = 1;\n');
  r.stamp('0.5.32.0', [note('0.5.32.0', '2026-10-23', 'theirs'), ...LAST], [told('0.5.32.0', 'Theirs.'), ...LAST_TOLD]);
  r.commit('another release');
  r.g('push', '-q', 'origin', 'main');
  r.g('checkout', '-q', 'feat/77-thing');
  return r;
}

function standIn(work) {
  const calls = [];
  let pushed = null;
  const sh = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === `${systemPrefix()}ci/cloud-test.sh`) return '';
    if (cmd === 'gh') {
      if (args.includes(PR_HEAD_FIELDS)) return JSON.stringify({ headRefName: execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: work, encoding: 'utf8' }).trim(), headRefOid: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: work, encoding: 'utf8' }).trim(), title: 'v0.5.32.0 feat: a thing (#77)' });
      if (args[1] === 'view' && args.includes('title')) return 'v0.5.32.0 feat: a thing (#77)\n';
      if (args[1] === 'view' && args.includes('state')) return 'MERGED\n';
      if (args[1] === 'view' && args.includes('headRefName')) return execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: work, encoding: 'utf8' });
      if (args[1] === 'view' && args.includes('headRefOid')) return `${pushed}\n`;
      const tracked = trackerAnswer(args);
      if (tracked !== null) return tracked;
      if (args[1] === 'create') return 'https://github.com/o/r/pull/1600\n';
      return '';
    }
    if (cmd === 'node' && /(prod|preview)-verify\.mjs$/.test(args[0])) return '';
    if (cmd === 'git' && args[0] === 'push') {
      pushed = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: work, encoding: 'utf8' }).trim();
      if (args[2]?.startsWith('HEAD:')) execFileSync(cmd, args, { cwd: work, stdio: 'ignore' });
      return '';
    }
    return execFileSync(cmd, args, { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  };
  return { sh, calls };
}

const inDir = async (dir, fn) => {
  const before = process.cwd();
  process.chdir(dir);
  try {
    return await fn();
  } finally {
    process.chdir(before);
  }
};
const shape = (calls) => calls.map((c) => c.map((a) => String(a).replace(/\b[0-9a-f]{40}\b/g, '<sha>')).join(' '));

// protects: [2082-5c4893] the first product's release files read through OLD_RELEASE_FILES, never a literal, and the queue's own through the product's facts
test("#1548 unset, the first product's values, or the switch off: today's five files, in today's order", () => {
  assert.deepEqual({ ...unset }, { version: 'VERSION', manifest: MANIFEST, changelog: 'CHANGELOG.md', client: CLIENT, generate: GENERATE, generated: MADE, list: TODAY });
  assert.deepEqual(filesOf(FIRST), unset);
  const own = loadReleaseFiles({ fact: (key) => productSettings().get(key) ?? null });
  assert.deepEqual(RELEASE_FILES, own.list, "set: the product's own files");
  assert.deepEqual(releaseFiles(), own);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-files-facts-'));
  try {
    fs.mkdirSync(path.join(dir, '.git'));
    fs.writeFileSync(path.join(dir, PRODUCT_FILE), 'RT_VERSION_FILE=REL\nRT_VERSION_MANIFEST=none\nRT_NOTES_CHANGELOG=HISTORY.md\nRT_NOTES_CLIENT=none\nRT_NOTES_GENERATE=python3 tools/notes.py\nRT_NOTES_GENERATED=site/notes.json\n');
    const read = (local) => {
      fs.writeFileSync(path.join(dir, ENV_FILE), local);
      const settings = loadSettings({ env: {}, root: dir, repoRoot: dir, localDir: null, probes: NO_PROBES });
      return loadReleaseFiles({ fact: loadFacts({ env: {}, settings }).get });
    };
    const theirs = read('');
    assert.deepEqual({ ...theirs }, { version: 'REL', manifest: null, changelog: 'HISTORY.md', client: null, generate: ['python3', 'tools/notes.py'], generated: 'site/notes.json', list: ['REL', 'site/notes.json', 'HISTORY.md'] });
    assert.deepEqual(read('RT_PRODUCT_FACTS=off\n'), unset, "off: today's files, whatever the product's file says");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#1548 none leaves a file out; a key the release cannot use is one error naming it', () => {
  const none = filesOf({ versionFile: 'none', versionManifest: 'none', notesClient: 'none', notesGenerate: 'none' });
  assert.deepEqual({ ...none }, { version: null, manifest: null, changelog: 'CHANGELOG.md', client: null, generate: null, generated: null, list: ['CHANGELOG.md'] });
  assert.deepEqual(filesOf({ notesClient: 'none' }).list, TODAY.slice(0, 4), 'no client notes: the other four');
  assert.deepEqual(filesOf({ versionManifest: 'none' }).list, TODAY.filter((f) => f !== MANIFEST));
  assert.match(noVersionFile('a release into main'), /^a release into main takes its version from the product's version file, and RT_VERSION_FILE is none/);
  const refused = (values, message) => assert.throws(() => filesOf(values), (e) => e instanceof ConfigError && message.test(e.message), message.source);
  refused({ notesChangelog: 'none' }, /^RT_NOTES_CHANGELOG is none, and every release writes its notes there/);
  refused({ notesGenerated: 'none' }, /^RT_NOTES_GENERATED is none: .*write RT_NOTES_GENERATE=none/);
  refused({ notesGenerate: 'none', notesGenerated: 'site/notes.json' }, /^RT_NOTES_GENERATE is none, and RT_NOTES_GENERATED names site\/notes\.json/);
  refused({ notesGenerate: 'python3 tools/notes.py' }, /^RT_NOTES_GENERATE is set and RT_NOTES_GENERATED is not: .*named together/);
  refused({ notesGenerated: 'site/notes.json' }, /^RT_NOTES_GENERATED is set and RT_NOTES_GENERATE is not/);
  assert.deepEqual(filesOf({ notesGenerate: 'python3 tools/notes.py', notesGenerated: 'site/notes.json' }).generate, ['python3', 'tools/notes.py']);
});

// protects: [2082-084c74] the tree and commands the queue made before #1548, the same with the fixture product renamed
test("#1548 the queue's dry run into main: the same tree and commands, unset or the first product's", async () => {
  const r = intoMain();
  try {
    const runs = [];
    for (const release of [unset, filesOf(FIRST)]) {
      const { sh, calls } = standIn(r.work);
      const out = await inDir(r.work, () => releaseCar({ pr: 77, dryRun: true, releaseDate: () => '2026-10-24', sh, log: () => {}, release }));
      runs.push({ out, tree: r.g('rev-parse', `${out.head}^{tree}`).trim(), calls: shape(calls) });
      assert.equal(r.g('status', '--porcelain'), '', 'the dry run left the branch as it found it');
    }
    const [today, ...others] = runs;
    for (const run of others) {
      assert.equal(run.tree, today.tree, 'the same release tree');
      assert.deepEqual(run.calls, today.calls, 'the same commands');
      assert.equal(run.out.version, '0.5.33.0');
    }
    const at = (f) => r.g('show', `${today.out.head}:${f}`);
    assert.equal(at('VERSION'), '0.5.33.0\n');
    assert.equal(at(MANIFEST), PACKAGE('0.5.33'));
    assert.equal(at(MADE), '["0.5.33.0"]\n');
    assert.equal(at('CHANGELOG.md'), CHANGELOG(note('0.5.33.0', '2026-10-24', 'ours'), note('0.5.32.0', '2026-10-23', 'theirs'), ...LAST));
    assert.equal(at(CLIENT), WHATSNEW(told('0.5.33.0', 'Ours.'), told('0.5.32.0', 'Theirs.'), ...LAST_TOLD));
    assert.ok(today.calls.includes(GENERATE.join(' ')), 'the generator, as before');
    assert.ok(today.calls.includes(`git add -- ${TODAY.join(' ')}`), 'the five files, in their order');
    assert.equal(today.tree, TODAYS_TREES.queue, 'the tree the queue made of this fixture before #1548');
  } finally {
    r.done();
  }
});

test('#1548 into main with no client notes, no manifest, nothing generated', async () => {
  for (const [name, layout, values, absent] of [
    ['no client notes', { client: false }, { notesClient: 'none' }, [CLIENT]],
    ['no manifest', { manifest: false }, { versionManifest: 'none' }, [MANIFEST]],
    ['none of the three', { client: false, manifest: false, generator: false }, { versionManifest: 'none', notesClient: 'none', notesGenerate: 'none' }, [MANIFEST, CLIENT, MADE]],
  ]) {
    const r = intoMain(layout);
    try {
      const { sh, calls } = standIn(r.work);
      const out = await inDir(r.work, () => releaseCar({ pr: 77, releaseDate: () => '2026-10-24', sh, log: () => {}, release: filesOf(values) }));
      assert.equal(out.version, '0.5.33.0', name);
      assert.equal(r.read('VERSION'), '0.5.33.0\n', name);
      assert.equal(r.read('CHANGELOG.md'), CHANGELOG(note('0.5.33.0', '2026-10-24', 'ours'), note('0.5.32.0', '2026-10-23', 'theirs'), ...LAST), name);
      for (const f of absent) assert.equal(r.has(f), false, `${name}: no ${f}, never created`);
      if (!absent.includes(MANIFEST)) assert.equal(r.read(MANIFEST), PACKAGE('0.5.33'), name);
      if (!absent.includes(CLIENT)) assert.equal(r.read(CLIENT), WHATSNEW(told('0.5.33.0', 'Ours.'), told('0.5.32.0', 'Theirs.'), ...LAST_TOLD), name);
      if (!absent.includes(MADE)) assert.equal(r.read(MADE), '["0.5.33.0"]\n', name);
      assert.deepEqual(out.files.sort(), [...TODAY, 'src/car.js'].filter((f) => !absent.includes(f)).sort(), name);
      assert.equal(calls.some((c) => c[0] === 'node' && c[1] === GENERATE[1]), !absent.includes(MADE), `${name}: the generator runs only where there is one`);
      assert.ok(calls.some((c) => c[1] === `${systemPrefix()}quality/prod-verify.mjs` && c.includes('0.5.33.0')), name);
    } finally {
      r.done();
    }
  }
});

test('#1548 no version file: refused where a version is needed, a train car released', { skip: oneSide() }, async () => {
  const noVersion = filesOf({ versionFile: 'none' });
  const r = intoMain();
  try {
    const { sh, calls } = standIn(r.work);
    await assert.rejects(inDir(r.work, () => releaseCar({ pr: 77, sh, log: () => {}, release: noVersion })), (e) => e.step === 'start' && e.message === noVersionFile('a release into main'));
    assert.equal(calls.some((c) => (c[0] === 'gh' && !c.includes(PR_HEAD_FIELDS)) || (c[0] === 'git' && c[1] === 'merge')), false, "nothing merged, nothing asked but the start's read");
    assert.throws(() => mainVersion({ file: null, run: () => assert.fail('no git') }), { message: noVersionFile('versions.mjs next') });
    assert.equal(mainVersion({ file: 'REL', run: (cmd, args) => (args[0] === 'show' ? `${args[1]}\n` : ''), warn: () => {} }), 'origin/main:REL', "main's version, from the product's file");
    r.g('checkout', '-q', 'main');
    r.g('checkout', '-qb', 'train/0.5.33');
    r.g('push', '-q', 'origin', 'train/0.5.33');
    r.g('checkout', '-qb', 'feat/78-other');
    r.w('src/other-car.js', 'export const car = 78;\n');
    r.w('changelog.d/78.md', '- **Another car** (#78).\n');
    r.commit('car 78');
    const out = await inDir(r.work, () => releaseCar({ pr: 78, target: 'train/0.5.33', train: 1552, sh: standIn(r.work).sh, log: () => {}, release: noVersion }));
    assert.equal(out.version, null);
  } finally {
    r.done();
  }
});

function trainBranch(shape) {
  const r = repo(shape);
  r.stamp('0.5.31.0', LAST, LAST_TOLD);
  r.w('changelog.d/README.md', 'fragments\n');
  r.commit('base');
  r.g('push', '-q', 'origin', 'main');
  r.g('checkout', '-qb', 'train/0.5.32');
  r.w('changelog.d/1545.md', '- **Keys** (#1545).\n');
  r.w('changelog.d/1548.md', '- **Files** (#1548).\n');
  r.commit('two cars');
  r.g('push', '-q', 'origin', 'train/0.5.32');
  return r;
}
const PLAN = '| # | car |\n|---|---|\n| 1 | #1545: keys |\n| 2 | #1548: files |\n';
const TRAIN = { train: 1552, lowerImpl: () => ({ run: 'stand-in', lowered: [], files: [], didNotRun: [], above: [], invalid: [] }), today: () => '2026-10-24', log: () => {}, textCheck };
const issueWith = (whatsNew) => () => ({ title: 'Product Facts', body: `**Short name:** Product Facts\n**Version:** 0.5.32\n\n${PLAN}\n${whatsNew}## Rules\n`, cars: [1545, 1548] });

test("#1548 the train's release: the same tree and PR, unset or the first product's", { skip: oneSide() }, () => {
  const runs = [];
  const cwd = process.cwd();
  try {
    for (const release of [unset, filesOf(FIRST)]) {
      const r = trainBranch();
      const run = { r };
      runs.push(run);
      process.chdir(r.work);
      const { sh, calls } = standIn(r.work);
      const readTrainImpl = issueWith("## What's new\n\nYou can now see a thing.\n\n");
      const dry = trainRelease({ ...TRAIN, dryRun: true, sh, readTrainImpl, release });
      assert.equal(r.g('status', '--porcelain'), '', 'a dry run writes nothing');
      trainRelease({ ...TRAIN, sh, readTrainImpl, release });
      Object.assign(run, { dry: { entry: dry.entry, whatsNew: dry.whatsNew, title: dry.title }, tree: r.g('rev-parse', 'HEAD^{tree}').trim(), pr: calls.find((c) => c[0] === 'gh'), calls: shape(calls) });
      assert.equal(r.g('rev-parse', 'HEAD').trim(), r.g('rev-parse', 'origin/train/0.5.32').trim(), 'pushed');
      process.chdir(cwd);
    }
    const [today, ...others] = runs;
    for (const run of others) {
      assert.deepEqual(run.dry, today.dry);
      assert.equal(run.tree, today.tree, 'the same release tree');
      assert.deepEqual(run.pr, today.pr, 'the same release PR');
      assert.deepEqual(run.calls, today.calls, 'the same commands');
    }
    const { r } = today;
    assert.equal(r.read('VERSION'), '0.5.32.0\n');
    assert.equal(r.read(MANIFEST), PACKAGE('0.5.32'));
    assert.equal(r.read(MADE), '["0.5.32.0"]\n');
    assert.equal(r.read('CHANGELOG.md'), CHANGELOG('## 0.5.32.0 — 2026-10-24\n\n- **Keys** (#1545).\n- **Files** (#1548).\n', ...LAST));
    assert.equal(r.read(CLIENT), WHATSNEW(told('0.5.32.0', 'You can now see a thing.'), ...LAST_TOLD));
    assert.deepEqual(fs.readdirSync(path.join(r.work, 'changelog.d')), ['README.md']);
    assert.match(today.pr.at(-1), /the CHANGELOG entry is their fragments, the What's new entry is the train issue's\./);
    assert.ok(today.calls.includes(`git add -- ${TODAY.join(' ')}`), 'the five files, in their order');
    assert.equal(today.tree, TODAYS_TREES.train, "the tree the train's release made of this fixture before #1548");
  } finally {
    process.chdir(cwd);
    for (const run of runs) run.r.done();
  }
});

test("#1548 a train's release with no client notes, no manifest, nothing generated", { skip: oneSide() }, () => {
  const r = trainBranch({ client: false, manifest: false, generator: false });
  const cwd = process.cwd();
  process.chdir(r.work);
  try {
    const { sh, calls } = standIn(r.work);
    assert.throws(() => trainRelease({ ...TRAIN, dryRun: true, sh, readTrainImpl: issueWith(''), release: unset }), /no "## What's new" section/);
    assert.throws(() => trainRelease({ ...TRAIN, sh, readTrainImpl: () => assert.fail('read before the refusal'), release: filesOf({ versionFile: 'none' }) }), { message: noVersionFile("a train's release") });
    assert.equal(r.g('status', '--porcelain'), '');
    const release = filesOf({ versionManifest: 'none', notesClient: 'none', notesGenerate: 'none' });
    const lines = [];
    const out = trainRelease({ ...TRAIN, sh, readTrainImpl: issueWith(''), release, log: (l) => lines.push(l) });
    assert.equal(out.version, '0.5.32.0');
    assert.equal(out.whatsNew, null);
    assert.equal(r.read('VERSION'), '0.5.32.0\n');
    assert.equal(r.read('CHANGELOG.md'), CHANGELOG('## 0.5.32.0 — 2026-10-24\n\n- **Keys** (#1545).\n- **Files** (#1548).\n', ...LAST));
    for (const f of [MANIFEST, CLIENT, MADE]) assert.equal(r.has(f), false, f);
    assert.equal(r.g('status', '--porcelain'), '', 'all of it committed');
    assert.ok(lines.some((l) => /no client notes \(RT_NOTES_CLIENT=none\); VERSION 0\.5\.32\.0; no baseline to lower/.test(l)), lines.join('\n'));
    const pr = calls.find((c) => c[0] === 'gh');
    assert.match(pr.at(-1), /the CHANGELOG entry is their fragments\.\n/);
    assert.doesNotMatch(pr.at(-1), /What's new/);
    assert.equal(calls.some((c) => c[0] === 'node'), false, 'no generator');
  } finally {
    process.chdir(cwd);
    r.done();
  }
});

const COMPACT = (three) => `{"name":"app","version":"${three}","private":true}\n`;
const NESTED_FIRST = (three) => `{\n\t"name": "app",\n\t"pnpm": { "overrides": { "x": { "version": "${three}" } } },\n\t"version"\t:  "${three}"\n}\n`;
const lastSet = (text, from, to) => {
  const at = text.lastIndexOf(`"${from}"`);
  return `${text.slice(0, at)}"${to}"${text.slice(at + from.length + 2)}`;
};

test('#1588 the manifest version: the top-level field, whatever the spacing, or one error naming the file', () => {
  const old = (text, three) => text.replace(`"version": "${JSON.parse(text).version}"`, `"version": "${three}"`);
  assert.equal(withManifestVersion(PACKAGE('0.5.31'), '0.5.32'), old(PACKAGE('0.5.31'), '0.5.32'), "the first product's: the old replacement's bytes");
  assert.equal(withManifestVersion(PACKAGE('0.5.32'), '0.5.32'), PACKAGE('0.5.32'), 'already there: unchanged');
  assert.equal(old(COMPACT('0.5.31'), '0.5.32'), COMPACT('0.5.31'), 'the old replacement left a compact manifest behind (the finding)');
  assert.equal(withManifestVersion(COMPACT('0.5.31'), '0.5.32'), COMPACT('0.5.32'));
  assert.equal(withManifestVersion(NESTED_FIRST('0.5.31'), '0.5.32'), lastSet(NESTED_FIRST('0.5.31'), '0.5.31', '0.5.32'), 'the nested one kept');
  const tricky = '{"description":"\\"version\\": \\"0.5.31\\"","deps":[{"version":"0.5.31"}],"version":"0.5.31"}';
  assert.deepEqual(JSON.parse(withManifestVersion(tricky, '0.5.32')), { description: '"version": "0.5.31"', deps: [{ version: '0.5.31' }], version: '0.5.32' });
  // Two top-level keys: JSON.parse keeps the last, and so does the write.
  assert.equal(JSON.parse(withManifestVersion('{"version":1,"version":"0.5.31"}', '0.5.32')).version, '0.5.32');
  const refused = (text, why) => assert.throws(() => withManifestVersion(text, '0.5.32', 'site/release.json'), (e) => e.message.startsWith(`site/release.json: ${why}`) && /cannot write 0\.5\.32/.test(e.message), why);
  refused('{"name":"app"}\n', 'it has no string "version" at its top level');
  refused('{"name":"app","version":5}\n', 'it has no string "version" at its top level');
  refused('{"x":{"version":"0.5.31"}}\n', 'it has no string "version" at its top level');
  refused('["0.5.31"]\n', 'it is not a JSON object');
  refused('{"version":"0.5.31",}\n', 'it is not JSON');
});

test("#1588 the queue into main and the train's release set any manifest's version, or stop", { skip: oneSide() }, async () => {
  const notes = issueWith("## What's new\n\nA thing.\n\n");
  for (const [name, pkg] of [
    ['compact', COMPACT],
    ['a nested version first', NESTED_FIRST],
  ]) {
    const r = intoMain({ pkg });
    try {
      const out = await inDir(r.work, () => releaseCar({ pr: 77, releaseDate: () => '2026-10-24', sh: standIn(r.work).sh, log: () => {}, release: unset }));
      assert.equal(out.version, '0.5.33.0', name);
      assert.equal(r.read(MANIFEST), lastSet(pkg('0.5.32'), '0.5.32', '0.5.33'), `${name}: the queue wrote the top-level version`);
    } finally {
      r.done();
    }
    const t = trainBranch({ pkg });
    const cwd = process.cwd();
    try {
      process.chdir(t.work);
      trainRelease({ ...TRAIN, sh: standIn(t.work).sh, readTrainImpl: notes, release: unset });
      assert.equal(t.read(MANIFEST), lastSet(pkg('0.5.31'), '0.5.31', '0.5.32'), `${name}: the train's release wrote the top-level version`);
      assert.equal(t.g('status', '--porcelain'), '', `${name}: committed`);
    } finally {
      process.chdir(cwd);
      t.done();
    }
  }
  const noVersion = () => '{"name":"app"}\n';
  const t = trainBranch({ pkg: noVersion });
  const cwd = process.cwd();
  try {
    process.chdir(t.work);
    assert.equal(trainRelease({ ...TRAIN, dryRun: true, sh: standIn(t.work).sh, readTrainImpl: notes, release: unset }).version, '0.5.32.0');
    const { sh, calls } = standIn(t.work);
    const lowered = [];
    const lowerImpl = (args) => (lowered.push(args), TRAIN.lowerImpl(args));
    assert.throws(() => trainRelease({ ...TRAIN, lowerImpl, sh, readTrainImpl: notes, release: unset }), new RegExp(`^Error: ${MANIFEST}: it has no string "version" at its top level`));
    assert.deepEqual(lowered, [], 'stopped before the baselines were lowered');
    assert.equal(t.g('status', '--porcelain'), '', 'nothing written');
    assert.equal(calls.some((c) => c[0] === 'gh' || (c[0] === 'git' && c[1] === 'push')), false, 'nothing pushed');
  } finally {
    process.chdir(cwd);
    t.done();
  }
  const q = intoMain({ pkg: noVersion });
  try {
    const { sh, calls } = standIn(q.work);
    await assert.rejects(
      inDir(q.work, () => releaseCar({ pr: 77, releaseDate: () => '2026-10-24', sh, log: () => {}, release: unset })),
      (e) => e.message.includes(`${MANIFEST}: it has no string "version"`),
    );
    assert.equal(calls.some((c) => c[0] === 'git' && c[1] === 'push'), false, 'nothing pushed');
  } finally {
    q.done();
  }
});
