import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { copiedFiles } from '../copy-refresh.mjs';
import { planExport } from '../../move/publish.mjs';
import { main as nodeRelease, PLATFORMS } from '../../train/node-release.mjs';
import { assetNames, buildArtifact, INSTALLER, MANIFEST, NODE_RECORD, publishArtifact, SOURCE_LINE, SUMS, verifyArtifact } from '../../train/release-artifact.mjs';
import { filesOf } from '../../train/setup/rehearsal-repos.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-install-assets-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const REPO = 'example-owner/example-repo';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const scratch = (name) => fs.mkdtempSync(path.join(dir, `${name}-`));
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

const archives = (version) => Object.fromEntries(PLATFORMS.map((p, i) => [`node-v${version}-${p}.tar.gz`, String(i).repeat(64)]));
const NODE = { version: '24.1.2', archives: archives('24.1.2') };
const SOURCE = "newest() { echo 'the newest: $& $1'; }\nasset() { echo \"$1\"; }\n";
const OLD = {
  VERSION: '0.1.0\n',
  'package.json': '{ "engines": { "node": ">=24" } }\n',
  'lib/boundary.mjs': 'export {};\n',
  '.claude-plugin/marketplace.json': `${JSON.stringify({ name: 'example', plugins: [{ name: 'rational-trains', source: './' }] })}\n`,
};
const NEW = {
  ...OLD,
  'bin/install.sh': `#!/bin/sh\nset -eu\n${SOURCE_LINE}\nnewest\n`,
  'lib/code-host/github/release-source.sh': SOURCE,
  [NODE_RECORD]: `${JSON.stringify(NODE)}\n`,
};

/** A system's repository at v0.1.0 that holds `files`. */
function system(files) {
  const root = scratch('system');
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', '0.1.0');
  git(root, 'tag', '-a', 'v0.1.0', '-m', '0.1.0');
  return root;
}
const build = (from) => {
  const out = scratch('build');
  return { out, ...buildArtifact({ tag: 'v0.1.0', out, from }) };
};
const contents = (at) => Object.fromEntries(fs.readdirSync(at).sort().map((name) => [name, sha256(fs.readFileSync(path.join(at, name)))]));

/** The release published from `from`, its files in `at`. */
function published(from) {
  const at = path.join(scratch('store'), 'v0.1.0');
  const gh = (args) => {
    const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
    if (args[1] === 'list') return ok('[]');
    if (args.includes('.full_name')) return ok(args[1]);
    if (args[1] === 'create') {
      fs.mkdirSync(at);
      for (const file of args.filter((a) => path.isAbsolute(a))) fs.copyFileSync(file, path.join(at, path.basename(file)));
      return ok();
    }
    if (!fs.existsSync(at)) return { status: 1, stdout: '', stderr: 'release not found\n' };
    if (args[1] === 'view') return ok(JSON.stringify({ isDraft: false, isImmutable: true, assets: fs.readdirSync(at).map((name) => ({ name })) }));
    fs.cpSync(at, args[args.indexOf('--dir') + 1], { recursive: true });
    return ok();
  };
  const quiet = () => {};
  publishArtifact({ tag: 'v0.1.0', repo: REPO, from, gh, copy: false, log: quiet });
  return { at, verify: () => verifyArtifact({ tag: 'v0.1.0', repo: REPO, from, gh, log: quiet }) };
}

/** The release's manifest edited, its own sums agreeing with it and with each asset as it is now. */
function resum(at, edit = () => {}) {
  const manifest = JSON.parse(fs.readFileSync(path.join(at, MANIFEST), 'utf8'));
  for (const a of manifest.assets) a.sha256 = sha256(fs.readFileSync(path.join(at, a.name)));
  edit(manifest);
  const text = `${JSON.stringify(manifest, null, 2)}\n`;
  fs.writeFileSync(path.join(at, MANIFEST), text);
  fs.writeFileSync(path.join(at, SUMS), [...manifest.assets, { name: MANIFEST, sha256: sha256(text) }].map((a) => `${a.sha256}  ${a.name}\n`).join(''));
}

// protects: a release a person cannot install from, its installer or its Node unnamed where the installer looks (integration)
test('[2667-f8a702] a tag with an install script and a Node record releases both, named in the sums and the manifest, byte for byte again', () => {
  const from = system(NEW);
  const { out, manifest } = build(from);
  assert.deepEqual(Object.keys(contents(out)), [...assetNames('0.1.0'), INSTALLER, MANIFEST, SUMS].sort());
  const bytes = fs.readFileSync(path.join(out, INSTALLER));
  assert.deepEqual(manifest.assets.map((a) => a.name), [...assetNames('0.1.0'), INSTALLER]);
  assert.deepEqual(manifest.assets.at(-1), { name: INSTALLER, size: bytes.length, sha256: sha256(bytes) });
  assert.ok(fs.readFileSync(path.join(out, SUMS), 'utf8').includes(`${sha256(bytes)}  ${INSTALLER}\n`));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, MANIFEST), 'utf8')).node, NODE);
  assert.deepEqual(contents(build(from).out), contents(out));
});

// protects: a machine whose git rewrites line endings building another installer than the release's (integration)
test("a person's own git config does not change the installer's bytes", (t) => {
  const from = system(NEW);
  const plain = contents(build(from).out);
  const config = path.join(scratch('config'), 'gitconfig');
  fs.writeFileSync(config, '[core]\n\tautocrlf = true\n');
  const was = process.env.GIT_CONFIG_GLOBAL;
  t.after(() => (was === undefined ? delete process.env.GIT_CONFIG_GLOBAL : (process.env.GIT_CONFIG_GLOBAL = was)));
  process.env.GIT_CONFIG_GLOBAL = config;
  assert.deepEqual(contents(build(from).out), plain);
});

// protects: an installer that asks for a second file, or that a shell cannot read (process)
test('[2667-8e53bd] the built install.sh holds the release source in place of its marker line, and runs alone', () => {
  const file = path.join(build(system(NEW)).out, INSTALLER);
  assert.equal(fs.readFileSync(file, 'utf8'), `#!/bin/sh\nset -eu\n${SOURCE}newest\n`);
  execFileSync('sh', ['-n', file]);
  assert.equal(execFileSync('sh', [file], { encoding: 'utf8' }), 'the newest: $& $1\n');
});

// protects: a release published for good with an installer that lacks its release source (integration)
test('an install script with no marker line, two of them, or no release source to put there is not built', () => {
  const script = (text) => ({ ...NEW, 'bin/install.sh': text });
  assert.throws(() => build(system(script('#!/bin/sh\n'))), /bin\/install\.sh holds the line "# @release-source@" nowhere: nothing is built/);
  assert.throws(() => build(system(script(`${SOURCE_LINE}\n${SOURCE_LINE}\n`))), /more than once: nothing is built/);
  const { 'lib/code-host/github/release-source.sh': _, ...without } = NEW;
  assert.throws(() => build(system(without)), /no lib\/code-host\/github\/release-source\.sh, which goes into it: nothing is built/);
});

// protects: a changed installer or Node checksum passing as the release's because its own sums agree with it (integration)
test("[2667-d4ecae] verify names an install.sh or a Node record that is not the tag's, though the release's own sums agree", () => {
  const { at, verify } = published(system(NEW));
  assert.deepEqual(verify().problems, []);
  const good = fs.readFileSync(path.join(at, INSTALLER));
  fs.appendFileSync(path.join(at, INSTALLER), 'echo more\n');
  resum(at);
  assert.deepEqual(verify().problems, [`${INSTALLER}: it is not a fresh build's`]);
  fs.writeFileSync(path.join(at, INSTALLER), good);
  resum(at, (m) => (m.node.archives['node-v24.1.2-linux-x64.tar.gz'] = 'f'.repeat(64)));
  assert.deepEqual(verify().problems, [`${MANIFEST}: its node is not the tag's ${NODE_RECORD}`]);
  resum(at, (m) => delete m.node);
  assert.deepEqual(verify().problems, [`${MANIFEST}: its node is not the tag's ${NODE_RECORD}`]);
  resum(at, (m) => (m.node = NODE));
  fs.rmSync(path.join(at, INSTALLER));
  assert.ok(verify().problems.includes(`${INSTALLER}: missing`));
});

// protects: every release published before this one failing its verify, or an older one published late with a file its tag lacks (integration)
test('[2667-121e81] a tag with neither file gives the four files and the manifest it always gave, and verifies', () => {
  const { at, verify } = published(system(OLD));
  assert.deepEqual(fs.readdirSync(at).sort(), [...assetNames('0.1.0'), MANIFEST, SUMS].sort());
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(at, MANIFEST), 'utf8'))), ['name', 'version', 'tag', 'commit', 'assets', 'files']);
  assert.deepEqual(verify().problems, []);
});

// protects: a rehearsal that releases or checks N without the installer its artifact holds (integration)
test("the rehearsal carries each release's own files, an installer only where the artifact has one", () => {
  const [withIt, without] = [build(system(NEW)).out, build(system(OLD)).out];
  assert.deepEqual(filesOf(withIt, '0.1.0').sort(), fs.readdirSync(withIt).sort());
  assert.deepEqual(filesOf(without, '0.1.0').sort(), fs.readdirSync(without).sort());
  assert.deepEqual(filesOf(scratch('nothing'), '0.1.0').sort(), fs.readdirSync(without).sort(), 'an artifact that did not download still owes its four');
});

// protects: the launcher and the installer left out of the public source or of a product's copy (integration)
test("[2667-810fab] the public export and a product's copy both hold bin/", () => {
  const from = system(NEW);
  const entries = Object.keys(NEW).map((file) => ({ mode: '100644', type: 'blob', id: sha256(file), file }));
  assert.ok(planExport(entries, []).published.some((p) => p.path === 'bin/install.sh'));
  assert.ok(copiedFiles(from).includes('bin/install.sh'));
  assert.ok('rational-trains/bin/install.sh' in build(from).manifest.files);
});

/** node-release.mjs over a tree that holds `record`. */
async function nodeCommand(argv, { record, sums, status = 200 } = {}) {
  const root = scratch('node');
  fs.mkdirSync(path.join(root, 'lib'));
  fs.writeFileSync(path.join(root, 'package.json'), OLD['package.json']);
  const file = path.join(root, NODE_RECORD);
  if (record) fs.writeFileSync(file, JSON.stringify(record));
  const [said, asked] = [[], []];
  const get = async (url) => {
    asked.push(url);
    return new Response(sums, { status });
  };
  const code = await nodeRelease(argv, { root, get, log: (l) => said.push(l), error: (l) => said.push(l) });
  return { code, said: said.join('\n'), asked, written: fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null };
}

// protects: a release that names no Node for a person's platform, or one the system does not run on (integration)
test('[2667-14a887] --check refuses a record that misses a platform, is below engines.node or is not there, and passes a whole one', async () => {
  assert.equal((await nodeCommand(['--check'], { record: NODE })).code, 0);
  for (const platform of PLATFORMS) {
    const { [`node-v24.1.2-${platform}.tar.gz`]: _, ...rest } = NODE.archives;
    const r = await nodeCommand(['--check'], { record: { ...NODE, archives: rest } });
    assert.deepEqual([r.code, r.said], [1, `!! ${NODE_RECORD}: no sha256 for ${platform}, node-v24.1.2-${platform}.tar.gz`]);
  }
  const old = await nodeCommand(['--check'], { record: { version: '22.9.0', archives: archives('22.9.0') } });
  assert.deepEqual([old.code, old.said], [1, `!! ${NODE_RECORD}: Node 22.9.0 is below package.json's engines.node, >=24`]);
  const none = await nodeCommand(['--check']);
  assert.deepEqual([none.code, none.said], [1, `!! ${NODE_RECORD} names no Node version x.y.z`]);
});

// protects: engines.node raised, or the record edited, with the release still naming a Node the system refuses (integration)
test("the system's own Node record is one a release may run on", async () => {
  const said = [];
  assert.equal(await nodeRelease(['--check'], { log: (l) => said.push(l), error: (l) => said.push(l) }), 0, said.join('\n'));
});

// protects: a checksum typed by hand, or a record half written from an answer that lacks a platform (integration)
test("--write takes the four sums from nodejs.org's own file, and writes nothing it would refuse", async () => {
  const listed = (names) => [...names.map(([name, sum]) => `${sum}  ${name}`), `${'9'.repeat(64)}  node-v24.1.2-win-x64.zip`, ''].join('\n');
  const all = Object.entries(NODE.archives);
  const good = await nodeCommand(['--write', '24.1.2'], { sums: listed(all) });
  assert.deepEqual([good.code, good.asked, good.written], [0, ['https://nodejs.org/dist/v24.1.2/SHASUMS256.txt'], NODE]);
  const partial = await nodeCommand(['--write', '24.1.2'], { sums: listed(all.slice(1)) });
  assert.deepEqual([partial.code, partial.written], [1, null]);
  const absent = await nodeCommand(['--write', '24.1.2'], { sums: 'not found', status: 404 });
  assert.deepEqual([absent.code, absent.written], [1, null]);
  assert.match(absent.said, /SHASUMS256\.txt answered 404/);
  for (const argv of [[], ['--write', 'latest'], ['--check', '--write', '24.1.2'], ['--nope']]) assert.equal((await nodeCommand(argv)).code, 2, argv.join(' '));
});
