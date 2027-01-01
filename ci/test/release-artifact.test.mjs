import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

import { Refused } from '../copy-refresh.mjs';
import { assetNames, buildArtifact, main, MANIFEST, publishArtifact, SUMS, verifyArtifact } from '../../train/release-artifact.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-artifact-test-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const REPO = 'example-owner/example-repo';
const NAMES = [...assetNames('0.1.0'), MANIFEST, SUMS].sort();
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const write = (root, files) => {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
};
const scratch = (name) => fs.mkdtempSync(path.join(dir, `${name}-`));

const SYSTEM = path.join(dir, 'system');
write(SYSTEM, {
  VERSION: '0.1.0\n',
  'CHANGELOG.md': '# Changelog\n',
  'lib/a.mjs': 'export {};\n',
  'ci/test/a.test.mjs': '',
  'docs/d.md': "the system repository's own\n",
  '.gitattributes': '**/test export-ignore\n',
  '.claude-plugin/marketplace.json': `${JSON.stringify({ name: 'example', plugins: [{ name: 'rational-trains', source: './' }] })}\n`,
});
git(SYSTEM, 'init', '-q', '-b', 'main');
git(SYSTEM, 'add', '-A');
git(SYSTEM, 'commit', '-qm', '0.1.0');
git(SYSTEM, 'tag', '-a', 'v0.1.0', '-m', '0.1.0');
write(SYSTEM, { VERSION: '0.2.0\n' });
git(SYSTEM, 'commit', '-qam', '0.2.0');
git(SYSTEM, 'tag', '-a', 'v0.2.0', '-m', '0.2.0');
git(SYSTEM, 'tag', '-a', 'v0.3.0', '-m', 'a tag whose VERSION disagrees');

function fakeGh(store) {
  fs.mkdirSync(store, { recursive: true });
  const calls = [];
  const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
  const gh = (args) => {
    if (args.includes('.full_name')) return ok(REPO);
    calls.push(args);
    const [, verb, tag] = args;
    const at = path.join(store, tag);
    const flag = (name) => args[args.indexOf(name) + 1];
    if (verb === 'list') return ok(JSON.stringify(fs.readdirSync(store).map((tagName) => ({ tagName }))));
    if (verb === 'create') {
      fs.mkdirSync(at);
      for (const file of args.filter((a) => path.isAbsolute(a))) fs.copyFileSync(file, path.join(at, path.basename(file)));
      return ok();
    }
    if (!fs.existsSync(at)) return { status: 1, stdout: '', stderr: 'release not found\n' };
    if (verb === 'view') return ok(JSON.stringify({ isDraft: false, isImmutable: true, assets: fs.readdirSync(at).map((name) => ({ name })) }));
    for (const name of fs.readdirSync(at).filter((n) => !args.includes('--pattern') || n === flag('--pattern'))) fs.copyFileSync(path.join(at, name), path.join(flag('--dir'), name));
    return ok();
  };
  return Object.assign(gh, { calls, store });
}

const lines = () => {
  const said = [];
  return Object.assign((line) => said.push(line), { said });
};
const publish = (gh, tag = 'v0.1.0', log = lines()) => publishArtifact({ tag, repo: REPO, from: SYSTEM, gh, copy: false, log });
const verify = (gh, log = lines()) => verifyArtifact({ tag: 'v0.1.0', repo: REPO, from: SYSTEM, gh, log });
const writes = (gh) => gh.calls.map((c) => c[1]).filter((verb) => !['view', 'list', 'download'].includes(verb));
const entries = (file) => execFileSync('tar', ['-tzf', file], { encoding: 'utf8' }).split('\n').filter((e) => e && !e.endsWith('/')).sort();

function sumsAgreeing(gh, edit) {
  const at = path.join(gh.store, 'v0.1.0');
  const manifest = JSON.parse(fs.readFileSync(path.join(at, MANIFEST), 'utf8'));
  edit(manifest, at);
  const text = `${JSON.stringify(manifest, null, 2)}\n`;
  fs.writeFileSync(path.join(at, MANIFEST), text);
  const sums = [...manifest.assets, { name: MANIFEST, sha256: sha256(text) }].map((a) => `${a.sha256}  ${a.name}\n`).join('');
  fs.writeFileSync(path.join(at, SUMS), sums);
}

// protects: a rebuild of a release from its tag gives the bytes it published, the copy and the plugin each what they serve
test('two builds of one tag are byte-identical: the copy as copiedFiles lays it, the plugin as the marketplace serves it', () => {
  const [a, b] = [scratch('build-a'), scratch('build-b')];
  const built = buildArtifact({ tag: 'v0.1.0', out: a, from: SYSTEM });
  buildArtifact({ tag: 'v0.1.0', out: b, from: SYSTEM });
  assert.deepEqual(fs.readdirSync(a).sort(), NAMES);
  for (const name of NAMES) assert.ok(fs.readFileSync(path.join(a, name)).equals(fs.readFileSync(path.join(b, name))), `${name} is byte-identical`);

  const copy = ['.claude-plugin/marketplace.json', '.gitattributes', 'CHANGELOG.md', 'VERSION', 'lib/a.mjs'].map((rel) => `rational-trains/${rel}`).sort();
  assert.deepEqual(entries(path.join(a, assetNames('0.1.0')[0])), copy);
  assert.deepEqual(entries(path.join(a, assetNames('0.1.0')[1])), [...copy, 'rational-trains/docs/d.md'].sort(), 'the whole tree but test/');

  const manifest = JSON.parse(fs.readFileSync(path.join(a, MANIFEST), 'utf8'));
  assert.deepEqual(manifest, built.manifest);
  assert.deepEqual([manifest.version, manifest.tag, manifest.commit], ['0.1.0', 'v0.1.0', git(SYSTEM, 'rev-parse', 'v0.1.0^{commit}').trim()]);
  assert.deepEqual(Object.keys(manifest.files), copy);
  assert.equal(manifest.files['rational-trains/VERSION'], sha256('0.1.0\n'));
  assert.deepEqual(manifest.assets.map((x) => [x.name, x.size, x.sha256]), assetNames('0.1.0').map((n) => [n, fs.statSync(path.join(a, n)).size, sha256(fs.readFileSync(path.join(a, n)))]));
  assert.equal(built.digest, sha256(fs.readFileSync(path.join(a, MANIFEST))));
  assert.equal(fs.readFileSync(path.join(a, SUMS), 'utf8'), [...manifest.assets, { name: MANIFEST, sha256: built.digest }].map((x) => `${x.sha256}  ${x.name}\n`).join(''));
});

// protects: an artifact is never built from a tag that is not the release it names
test('a tag that is no release, or whose VERSION disagrees, is not built', () => {
  assert.throws(() => buildArtifact({ tag: 'main', out: scratch('no-tag'), from: SYSTEM }), Refused);
  assert.throws(() => buildArtifact({ tag: 'v0.3.0', out: scratch('disagrees'), from: SYSTEM }), /VERSION reads 0\.2\.0, not 0\.3\.0: nothing is built/);
});

// protects: a release is created once with its four files on an existing tag, and the same bytes again change nothing
test('a publish makes the release with --verify-tag and the four files; the same bytes again do nothing', () => {
  const gh = fakeGh(scratch('store-once'));
  const log = lines();
  const first = publish(gh, 'v0.1.0', log);
  assert.equal(first.published, true);
  const [create] = gh.calls.filter((c) => c[1] === 'create');
  assert.deepEqual(create.slice(0, 6), ['release', 'create', 'v0.1.0', '--repo', REPO, '--verify-tag']);
  assert.deepEqual(fs.readdirSync(path.join(gh.store, 'v0.1.0')).sort(), NAMES);
  assert.match(log.said.join('\n'), new RegExp(`published with its artifact.*digest sha256:${first.digest}`));

  const again = publish(gh, 'v0.1.0', log);
  assert.deepEqual(again, { published: false, digest: first.digest });
  assert.deepEqual(writes(gh), ['create']);
  assert.match(log.said.at(-1), /already holds this artifact: nothing to do/);
});

// protects: a published release is never overwritten, whatever bytes a later build makes
test('a second publish with other bytes is refused, and the release is never edited', () => {
  const gh = fakeGh(scratch('store-other'));
  publish(gh);
  const at = path.join(gh.store, 'v0.1.0');
  sumsAgreeing(gh, (m) => (m.commit = '0'.repeat(40)));
  const before = Object.fromEntries(NAMES.map((n) => [n, fs.readFileSync(path.join(at, n))]));
  assert.throws(() => publish(gh), (e) => e instanceof Refused && /with other assets or contents than this build's: a published release is never edited/.test(e.message));
  assert.deepEqual(writes(gh), ['create'], 'no create, upload, edit or delete after the first');
  for (const n of NAMES) assert.ok(fs.readFileSync(path.join(at, n)).equals(before[n]), `${n} as it was`);
  fs.rmSync(path.join(at, SUMS));
  assert.throws(() => publish(gh), Refused, 'a release missing an asset is refused too');
});

// protects: publishing an older release after a newer one leaves the newer one Latest
test('an older release published after a newer one does not take the Latest mark', () => {
  const gh = fakeGh(scratch('store-latest'));
  publish(gh, 'v0.2.0');
  publish(gh, 'v0.1.0');
  const latest = gh.calls.filter((c) => c[1] === 'create').map((c) => [c[2], c.find((a) => a.startsWith('--latest='))]);
  assert.deepEqual(latest, [['v0.2.0', '--latest=true'], ['v0.1.0', '--latest=false']]);
});

// protects: [1810-dd2865] C2: two publishers at once leaving the older release marked Latest
test('[1810-dd2865] an older release whose create raced a newer one gives the Latest mark back to the newer', () => {
  const race = (edit) => {
    const gh = fakeGh(scratch('store-race'));
    const raced = (args) => {
      if (args[1] === 'create' && args[2] === 'v0.1.0') fs.mkdirSync(path.join(gh.store, 'v0.2.0'));
      if (args[1] !== 'edit') return gh(args);
      gh.calls.push(args);
      return edit;
    };
    const log = lines();
    const out = publish(raced, 'v0.1.0', log);
    const marks = gh.calls.filter((c) => ['create', 'edit'].includes(c[1])).map((c) => [c[1], c[2], c.find((a) => a.startsWith('--latest'))]);
    return { out, marks, said: log.said.join('\n') };
  };
  const back = race({ status: 0, stdout: '', stderr: '' });
  assert.deepEqual(back.marks, [['create', 'v0.1.0', '--latest=true'], ['edit', 'v0.2.0', '--latest']]);
  assert.match(back.said, /v0\.2\.0 of example-owner\/example-repo was published meanwhile and is newer: the Latest mark is back on it/);
  const refused = race({ status: 1, stdout: '', stderr: 'HTTP 403: Resource not accessible\n' });
  assert.equal(refused.out.published, true, 'the release stands');
  assert.match(refused.said, /!! the Latest mark was not checked again after the create \(gh release edit failed: HTTP 403: Resource not accessible\)/);
});

// protects: a product's copy of the system never publishes the system's releases (rt#86)
test("a product's copy publishes nothing, and asks gh nothing", () => {
  const gh = fakeGh(scratch('store-copy'));
  assert.throws(() => publishArtifact({ tag: 'v0.1.0', repo: REPO, from: SYSTEM, gh, copy: true, log: lines() }), (e) => e instanceof Refused && /copy of the system/.test(e.message));
  assert.deepEqual(gh.calls, []);
});

// protects: a release's assets are checked against their own checksums and against what the tag builds
test('verify passes on the published release, and fails on a tampered asset or a manifest naming another commit', () => {
  const gh = fakeGh(scratch('store-verify'));
  const published = publish(gh);
  const log = lines();
  assert.deepEqual(verify(gh, log), { ok: true, problems: [], digest: published.digest });
  assert.match(log.said.join('\n'), /verified, byte-identical to a fresh build from the tag/);

  const copy = path.join(gh.store, 'v0.1.0', assetNames('0.1.0')[0]);
  const good = fs.readFileSync(copy);
  const bad = Buffer.from(good);
  bad[bad.length - 9] ^= 0xff;
  fs.writeFileSync(copy, bad);
  const tampered = verify(gh);
  assert.equal(tampered.ok, false);
  assert.ok(tampered.problems.includes(`${assetNames('0.1.0')[0]}: its sha256 is not the one ${SUMS} names`), tampered.problems.join('\n'));
  assert.ok(tampered.problems.includes(`${assetNames('0.1.0')[0]}: it does not unpack to a fresh build's tar`), tampered.problems.join('\n'));

  fs.writeFileSync(copy, good);
  sumsAgreeing(gh, (m) => (m.commit = '0'.repeat(40)));
  const other = verify(gh);
  assert.equal(other.ok, false);
  assert.match(other.problems.join('\n'), /manifest\.json: its commit reads "0{40}", a fresh build's [0-9a-f]{40}/);
  assert.doesNotMatch(other.problems.join('\n'), /SHA256SUMS names/, 'the sums agree with the forged manifest: the fresh build is what finds it');
});

// protects: a tarball another machine's gzip compressed otherwise is no tampering when its tar is the tag's
test("a tarball gzipped otherwise passes verify, saying so, and a publish again does nothing, when its tar is a fresh build's", () => {
  const gh = fakeGh(scratch('store-gzip'));
  publish(gh);
  sumsAgreeing(gh, (m, at) => {
    const file = path.join(at, m.assets[0].name);
    const bytes = gzipSync(gunzipSync(fs.readFileSync(file)), { level: 1 });
    fs.writeFileSync(file, bytes);
    Object.assign(m.assets[0], { size: bytes.length, sha256: sha256(bytes) });
  });
  const log = lines();
  assert.equal(verify(gh, log).ok, true);
  assert.match(log.said.join('\n'), /the same tars as a fresh build from the tag, which this machine's gzip compresses otherwise/);
  const digest = sha256(fs.readFileSync(path.join(gh.store, 'v0.1.0', MANIFEST)));
  assert.deepEqual(publish(gh, 'v0.1.0', log), { published: false, digest }, "the release's own digest");
  assert.deepEqual(writes(gh), ['create']);
});

// protects: the command's exit says which kind of stop it was, as every system command's does
test('the command: usage is 2, a build 0, a refusal 2, a release that does not match or is missing 1', () => {
  const out = [];
  const io = (gh) => ({ gh, log: (l) => out.push(l), error: (l) => out.push(l) });
  const gh = fakeGh(scratch('store-cli'));
  for (const argv of [[], ['--build', '--tag', 'v0.1.0'], ['--verify', '--tag', 'v0.1.0', '--out', 'x'], ['--publish', '--verify', '--tag', 'v0.1.0'], ['--verify', '--tag', 'v0.1.0', '--repo', 'no repo'], ['--verify', '--nope']]) assert.equal(main(argv, io(gh)), 2, argv.join(' '));

  const at = scratch('cli-build');
  assert.equal(main(['--build', '--tag', 'v0.1.0', '--out', at, '--repo', REPO, '--from', SYSTEM], io(gh)), 0);
  assert.deepEqual(fs.readdirSync(at).sort(), NAMES);
  assert.match(out.at(-1), /^== v0\.1\.0 at [0-9a-f]{12}: .* digest sha256:[0-9a-f]{64}$/);
  assert.equal(main(['--build', '--tag', 'v1', '--out', at, '--repo', REPO, '--from', SYSTEM], io(gh)), 2);

  const cli = (mode) => main([mode, '--tag', 'v0.1.0', '--repo', REPO, '--from', SYSTEM], io(gh));
  assert.equal(cli('--verify'), 1, 'no release yet');
  assert.match(out.at(-1), /v0\.1\.0 has no release in example-owner\/example-repo/);
  assert.equal(cli('--publish'), 0);
  assert.equal(cli('--verify'), 0);
  fs.appendFileSync(path.join(gh.store, 'v0.1.0', 'extra.txt'), 'x');
  assert.equal(cli('--verify'), 1);
  assert.ok(out.includes('   extra.txt: an asset no artifact holds'), out.join('\n'));
  assert.equal(cli('--publish'), 2, 'a release holding other assets is refused');
});
