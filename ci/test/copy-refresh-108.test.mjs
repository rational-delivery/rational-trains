import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { boundaryPaths } from '../../move/paths.mjs';
import { processRows, running, seenRows } from '../../lib/supervise.mjs';
import { SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { assetNames, buildArtifact, MANIFEST, SUMS } from '../../train/release-artifact.mjs';
import { changesBetween, fetchRelease, fetchTag, FIRST_ARTIFACT, refresh as refreshIn, Refused } from '../copy-refresh.mjs';
import { artifactFiles, releaseRepo, REPOSITORY_OWN } from '../../lib/release-names.mjs';
import { COPY_FILE, LICENCE } from '../copy-integrity.mjs';
import { copySystem, limitTools, runNode, withPath } from './fixtures/product.mjs';
import { commitAnswer } from './fixtures/gh-answers.mjs';

const TOOL = path.join(systemRoot(), 'ci/copy-refresh.mjs');
const SOURCE = 'example-owner/example-repo';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copy-refresh-108-'));
const REAL_PATH = process.env.PATH;
const limits = limitTools(path.join(dir, 'bin'));
process.env.PATH = limits.PATH;
after(() => {
  const reached = limits.reached();
  fs.rmSync(dir, { recursive: true, force: true });
  assert.deepEqual(reached, []);
});

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const write = (root, files) => {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
};
const refresh = (root, ...args) => runNode([TOOL, '--root', root, '--from', SYSTEM, ...args]);
const filesUnder = (root, sub) =>
  fs
    .readdirSync(path.join(root, sub), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(root, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
    .sort();

const CHANGELOG = (entries) => `# Changelog\n\n<!-- new entries go directly below this line -->\n\n${entries.join('\n')}`;
const E010 = '## 0.1.0 — 2026-11-01\n\n- **First** (#1).\n';
const E011 = '## 0.1.1 — 2026-11-02\n\n- **A fix** (#2).\n';
const E020 = '## 0.2.0 — 2026-11-03\n\nBreaking:\n\n- **A setting renamed** (#3): run `setup.sh --tables` by hand.\n\n- **A feature** (#4).\n';

const SYSTEM = copySystem(path.join(dir, 'system'), { tests: false });
write(SYSTEM, {
  VERSION: '0.1.0\n',
  'CHANGELOG.md': CHANGELOG([E010]),
  'lib/gone-108.mjs': 'export {};\n',
  'ci/test/a.test.mjs': '',
  '.github/ISSUE_TEMPLATE/t.md': 'system\n',
  'docs/designs/d.md': 'system\n',
  LICENSE: 'system\n',
  'EVALUATION.md': 'system\n',
  'rational-trains.env.example': 'system\n',
  'rational-trains.product.conf': 'system\n',
});
git(SYSTEM, 'init', '-q', '-b', 'main');
git(SYSTEM, 'add', '-A');
git(SYSTEM, 'commit', '-qm', '0.1.0');
git(SYSTEM, 'tag', '-a', 'v0.1.0', '-m', '0.1.0');
write(SYSTEM, { VERSION: '0.1.1\n', 'CHANGELOG.md': CHANGELOG([E011, E010]) });
git(SYSTEM, 'commit', '-qam', '0.1.1');
git(SYSTEM, 'tag', '-a', 'v0.1.1', '-m', '0.1.1');
fs.rmSync(path.join(SYSTEM, 'lib/gone-108.mjs'));
write(SYSTEM, { VERSION: '0.2.0\n', 'CHANGELOG.md': CHANGELOG([E020, E011, E010]), 'lib/new-108.mjs': 'export {};\n', 'README.md': 'changed\n' });
git(SYSTEM, 'add', '-A');
git(SYSTEM, 'commit', '-qm', '0.2.0');
git(SYSTEM, 'tag', '-a', 'v0.2.0', '-m', '0.2.0');
git(SYSTEM, 'tag', '-a', 'v0.3.0', '-m', 'a tag whose VERSION disagrees');

const expected = (tag) =>
  git(SYSTEM, 'ls-tree', '-r', '--name-only', tag)
    .split('\n')
    .filter((f) => f && !REPOSITORY_OWN.includes(f.split('/')[0]) && !f.split('/').includes('test'))
    .flatMap((f) => (f === LICENCE ? [f, 'LICENSE'] : [f]))
    .map((f) => `${SYSTEM_FOLDER}/${f}`)
    .sort();

function productAt(tag) {
  const root = fs.mkdtempSync(path.join(dir, `product-${tag}-`));
  write(root, {
    'apps/x.js': 'product\n',
    'rational-trains.notes.md': 'a note beside the copy\n',
    '.github/ISSUE_TEMPLATE/p.md': 'product\n',
    'docs/p.md': 'product\n',
    'rational-trains.product.conf': 'RT_APP_DIR=apps\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\n',
  });
  git(root, 'init', '-q', '-b', 'main');
  const first = refresh(root, '--to', tag, '--source', SOURCE);
  assert.equal(first.status, 0, first.stderr + first.stdout);
  assert.match(first.stdout, /^copy refresh: rational-trains\/ \(none\) → 0\.1\.0 .*: \d+ added, 0 changed, 0 removed\n/);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'a copy');
  return root;
}

test('a refresh to a later tag leaves exactly its system files and a record --check accepts, the product untouched', () => {
  const root = productAt('v0.1.0');
  assert.deepEqual(filesUnder(root, SYSTEM_FOLDER), expected('v0.1.0'));
  const outside = () => Object.fromEntries(filesUnder(root, '.').filter((f) => !f.startsWith('.git/') && !f.startsWith(`${SYSTEM_FOLDER}/`) && f !== COPY_FILE).map((f) => [f, fs.readFileSync(path.join(root, f), 'utf8')]));
  const kept = outside();

  const r = refresh(root, '--to', 'v0.2.0');
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const files = filesUnder(root, SYSTEM_FOLDER);
  assert.deepEqual(files, expected('v0.2.0'));
  assert.ok(files.includes(`${SYSTEM_FOLDER}/lib/new-108.mjs`) && !files.includes(`${SYSTEM_FOLDER}/lib/gone-108.mjs`));
  assert.equal(fs.readFileSync(path.join(root, SYSTEM_FOLDER, 'README.md'), 'utf8'), 'changed\n');
  assert.deepEqual(outside(), kept);
  const record = fs.readFileSync(path.join(root, COPY_FILE), 'utf8').split('\n');
  assert.deepEqual(record.slice(0, 2), [`source ${SOURCE}`, `commit ${git(SYSTEM, 'rev-parse', 'v0.2.0^{commit}').trim()}`]);
  const checked = runNode([path.join(root, SYSTEM_FOLDER, 'ci/copy-integrity.mjs'), '--check', '--root', root]);
  assert.equal(checked.status, 0, checked.stdout);
  assert.match(r.stdout, /^copy refresh: rational-trains\/ 0\.1\.0 → 0\.2\.0 \(example-owner\/example-repo v0\.2\.0 at [0-9a-f]{12}\): 1 added, 3 changed, 1 removed\n/);
  assert.match(r.stdout, /\nBreaking between 0\.1\.0 and 0\.2\.0, the manual steps for the product train's \*\*Manual:\*\* line \(oldest first\):\n {2}0\.2\.0\n {2}- \*\*A setting renamed\*\* \(#3\): run `setup\.sh --tables` by hand\.\nChanged between 0\.1\.0 and 0\.2\.0 \(oldest first\):\n {2}0\.1\.1\n {2}- \*\*A fix\*\* \(#2\)\.\n {2}0\.2\.0\n {2}- \*\*A feature\*\* \(#4\)\.\n$/);
});

test('#178 a refresh of a recorded copy with no VERSION lists every release from 0.0.0, never as a first copy', () => {
  const root = productAt('v0.1.0');
  fs.rmSync(path.join(root, SYSTEM_FOLDER, 'VERSION'));
  const rewritten = runNode([path.join(root, SYSTEM_FOLDER, 'ci/copy-integrity.mjs'), '--write', '--source', 'example-owner/example-product', '--commit', 'c0ffee0', '--root', root]);
  assert.equal(rewritten.status, 0, rewritten.stderr + rewritten.stdout);
  const r = refresh(root, '--to', 'v0.2.0', '--source', SOURCE);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /^copy refresh: rational-trains\/ 0\.0\.0 \(before the system's releases\) → 0\.2\.0 /);
  assert.match(r.stdout, /\nBreaking between 0\.0\.0 \(before the system's releases\) and 0\.2\.0, the manual steps for the product train's \*\*Manual:\*\* line \(oldest first\):\n {2}0\.2\.0\n {2}- \*\*A setting renamed\*\* \(#3\)/);
  assert.match(r.stdout, /\nChanged between 0\.0\.0 \(before the system's releases\) and 0\.2\.0 \(oldest first\):\n {2}0\.1\.0\n {2}- \*\*First\*\* \(#1\)\./);
  assert.doesNotMatch(r.stdout, /first copy/);
});

test("#252 a copy with no VERSION and no --source takes RT_SYSTEM_REPO, never the record's source, and refuses with none (#1969: unset is the public source)", () => {
  const root = productAt('v0.1.0');
  fs.rmSync(path.join(root, SYSTEM_FOLDER, 'VERSION'));
  const era = runNode([path.join(root, SYSTEM_FOLDER, 'ci/copy-integrity.mjs'), '--write', '--source', 'example-owner/example-product', '--commit', 'c0ffee0', '--root', root]);
  assert.equal(era.status, 0, era.stderr + era.stdout);
  const record = fs.readFileSync(path.join(root, COPY_FILE), 'utf8');
  const conf = path.join(root, 'rational-trains.product.conf');
  const product = fs.readFileSync(conf, 'utf8');
  fs.writeFileSync(conf, `${product}RT_SYSTEM_REPO=none\n`);
  const refused = refresh(root, '--to', 'v0.2.0');
  assert.equal(refused.status, 2, refused.stdout);
  assert.match(refused.stderr, /--source <owner\/repo>[\s\S]*RT_SYSTEM_REPO/);
  assert.equal(fs.readFileSync(path.join(root, COPY_FILE), 'utf8'), record);
  fs.writeFileSync(conf, `${product}RT_SYSTEM_REPO=${SOURCE}\n`);
  const r = refresh(root, '--to', 'v0.2.0');
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(fs.readFileSync(path.join(root, COPY_FILE), 'utf8').split('\n')[0], `source ${SOURCE}`);
});

test("#252 the new copy's record is written with RT_PRODUCT_ROOT on the refreshed root, not the one inherited", () => {
  const root = productAt('v0.1.0');
  const r = runNode([TOOL, '--root', root, '--from', SYSTEM, '--to', 'v0.2.0'], { env: { ...process.env, RT_PRODUCT_ROOT: systemRoot() } });
  assert.equal(r.status, 0, r.stderr + r.stdout);
});

test('a refresh refuses a branch, an edited copy and a tag whose VERSION disagrees, touching nothing', () => {
  const root = productAt('v0.1.0');
  const record = fs.readFileSync(path.join(root, COPY_FILE), 'utf8');
  assert.equal(refresh(root, '--to', 'main').status, 2);
  assert.equal(refresh(root).status, 2);
  write(root, { [`${SYSTEM_FOLDER}/note.md`]: 'kept inside\n' });
  const edited = refresh(root, '--to', 'v0.2.0');
  assert.equal(edited.status, 2);
  assert.match(edited.stderr, /keep a note beside the folder[\s\S]*added rational-trains\/note\.md/);
  fs.rmSync(path.join(root, SYSTEM_FOLDER, 'note.md'));
  const wrong = refresh(root, '--to', 'v0.3.0');
  assert.deepEqual([wrong.status, wrong.stderr], [1, "copy-refresh: v0.3.0's VERSION reads 0.2.0, not 0.3.0: nothing is copied\n"]);
  assert.equal(fs.readFileSync(path.join(root, SYSTEM_FOLDER, 'VERSION'), 'utf8'), '0.1.0\n');
  assert.equal(fs.readFileSync(path.join(root, COPY_FILE), 'utf8'), record);
  assert.equal(refresh(systemRoot(), '--to', 'v0.2.0').status, 2, "the system's own repository");
});

test('the breaking bullets come apart from the rest, only between the two versions', () => {
  const text = CHANGELOG([E020, E011, E010]);
  assert.deepEqual(changesBetween(text, '0.1.0', '0.2.0'), [
    { version: '0.1.1', breaking: [], rest: ['- **A fix** (#2).'] },
    { version: '0.2.0', breaking: ['- **A setting renamed** (#3): run `setup.sh --tables` by hand.'], rest: ['- **A feature** (#4).'] },
  ]);
  assert.deepEqual(changesBetween(text, '0.2.0', '0.2.0'), []);
  assert.deepEqual(changesBetween('## 1.0.0 — x\n\n- a\n  wrapped\n', '0.9.9', '1.0.0'), [{ version: '1.0.0', breaking: [], rest: ['- a wrapped'] }]);
});

test("every root entry the boundary places outside the system's folder stays out of a copy", () => {
  const outside = boundaryPaths().flatMap((p) => (p.path.startsWith(`${SYSTEM_FOLDER}/`) ? [] : [p.path.split('/')[0]]));
  assert.deepEqual([...new Set(outside)].filter((e) => !REPOSITORY_OWN.includes(e)), []);
});

test("#163: a refresh refuses the release's files the product's git ignores, before it lays anything", () => {
  const root = productAt('v0.1.0');
  write(root, { '.gitignore': 'lib/\n' });
  git(root, 'add', '.gitignore');
  git(root, 'commit', '-qm', 'ignore lib/');
  const record = fs.readFileSync(path.join(root, COPY_FILE), 'utf8');
  const r = refresh(root, '--to', 'v0.2.0');
  assert.equal(r.status, 2, r.stdout);
  assert.match(r.stderr, /git ignores 1 of v0\.2\.0's files[\s\S]*\n {3}ignored rational-trains\/lib\/new-108\.mjs\n$/);
  assert.equal(fs.readFileSync(path.join(root, SYSTEM_FOLDER, 'VERSION'), 'utf8'), '0.1.0\n');
  assert.equal(fs.readFileSync(path.join(root, COPY_FILE), 'utf8'), record);
  assert.equal(fs.existsSync(path.join(root, SYSTEM_FOLDER, 'lib/new-108.mjs')), false);
});

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const [COPY_ASSET] = artifactFiles('0.2.0');
const failed = (stderr, error = new Error('gh failed')) => {
  throw Object.assign(error, { status: 1, stderr });
};
function fakeGh(store, { readable = true } = {}) {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    if (args[0] === 'api') {
      if (!readable) failed('gh: Not Found (HTTP 404)\n');
      return args[1] === `repos/${SOURCE}` ? SOURCE : commitAnswer(git(SYSTEM, 'rev-parse', `${args[1].split('/').at(-1)}^{commit}`));
    }
    const at = path.join(store, args[2]);
    if (!fs.existsSync(at)) failed('release not found\n');
    if (args[1] === 'view') return JSON.stringify({ isDraft: false, assets: fs.readdirSync(at).map((name) => ({ name })) });
    const patterns = args.filter((_, i) => args[i - 1] === '--pattern');
    for (const name of fs.readdirSync(at).filter((n) => patterns.includes(n))) fs.copyFileSync(path.join(at, name), path.join(args[args.indexOf('--dir') + 1], name));
    return '';
  };
  return Object.assign(gh, { calls });
}
const STORE = path.join(dir, 'releases');
const BUILT = buildArtifact({ tag: 'v0.2.0', out: path.join(STORE, 'v0.2.0'), from: SYSTEM });
function storeWith(edit) {
  const store = fs.mkdtempSync(path.join(dir, 'releases-'));
  const at = path.join(store, 'v0.2.0');
  fs.cpSync(path.join(STORE, 'v0.2.0'), at, { recursive: true });
  const manifest = edit(at, JSON.parse(fs.readFileSync(path.join(at, MANIFEST), 'utf8')));
  if (manifest) {
    const text = `${JSON.stringify(manifest, null, 2)}\n`;
    fs.writeFileSync(path.join(at, MANIFEST), text);
    fs.writeFileSync(path.join(at, SUMS), [...manifest.assets, { name: MANIFEST, sha256: sha256(text) }].map((a) => `${a.sha256}  ${a.name}\n`).join(''));
  }
  return store;
}
const lines = () => {
  const said = [];
  return Object.assign((line) => said.push(line), { said });
};
const refusal = (call) => {
  try {
    call();
  } catch (error) {
    return error;
  }
  return assert.fail('it went through');
};
// git's url.insteadOf sends the source's GitHub URL to the fixture: the fallback fetches its own URL, and no test reaches GitHub.
function offline(t) {
  const set = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${SYSTEM}.insteadOf`, GIT_CONFIG_VALUE_0: releaseRepo(SOURCE) };
  const was = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]));
  Object.assign(process.env, set);
  t.after(() => {
    for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  });
}

// protects: an update installing bytes other than the release's, or a refresh from its artifact laying another tree than its tag's
test('#944 a refresh installs the release from its artifact through gh, the files a refresh from the tag lays, and names its digest', () => {
  assert.deepEqual(artifactFiles('0.2.0'), [assetNames('0.2.0')[0], SUMS, MANIFEST]);
  const [viaArtifact, viaTag] = [productAt('v0.1.0'), productAt('v0.1.0')];
  const gh = fakeGh(STORE);
  const log = lines();
  refreshIn({ root: viaArtifact, tag: 'v0.2.0', gh, log });
  assert.equal(refresh(viaTag, '--to', 'v0.2.0').status, 0);
  assert.deepEqual(filesUnder(viaArtifact, SYSTEM_FOLDER), filesUnder(viaTag, SYSTEM_FOLDER));
  for (const f of [...filesUnder(viaTag, SYSTEM_FOLDER), COPY_FILE]) assert.ok(fs.readFileSync(path.join(viaArtifact, f)).equals(fs.readFileSync(path.join(viaTag, f))), f);
  assert.match(log.said[0], new RegExp(`^copy refresh: rational-trains/ 0\\.1\\.0 → 0\\.2\\.0 \\(example-owner/example-repo v0\\.2\\.0 at [0-9a-f]{12}, artifact sha256:${BUILT.digest}\\): 1 added, 3 changed, 1 removed$`));
  const at = gh.calls[1].at(gh.calls[1].indexOf('--dir') + 1);
  assert.deepEqual(gh.calls, [
    ['release', 'view', 'v0.2.0', '--repo', SOURCE, '--json', 'isDraft,isImmutable,assets,url,publishedAt'],
    ['release', 'download', 'v0.2.0', '--repo', SOURCE, '--dir', at, ...artifactFiles('0.2.0').flatMap((n) => ['--pattern', n])],
    ['api', `repos/${SOURCE}/commits/refs/tags/v0.2.0`, '--jq', '{sha, parents, author, commit}'],
  ]);
});

// protects: a changed asset, or a manifest forged to agree with its sums, reaching the product's copy
test('#944 a tampered copy, a manifest naming another commit, or one whose files disagree is refused, and nothing is copied', () => {
  const root = productAt('v0.1.0');
  const record = fs.readFileSync(path.join(root, COPY_FILE), 'utf8');
  const refused = (store) => {
    const error = refusal(() => refreshIn({ root, tag: 'v0.2.0', gh: fakeGh(store), log: lines() }));
    assert.ok(error instanceof Refused, error.stack);
    return error.message;
  };
  const tampered = storeWith((at) => {
    const bytes = fs.readFileSync(path.join(at, COPY_ASSET));
    bytes[bytes.length - 9] ^= 0xff;
    fs.writeFileSync(path.join(at, COPY_ASSET), bytes);
  });
  assert.equal(refused(tampered), `the release v0.2.0 of ${SOURCE} does not match its artifact, so nothing is copied:\n   ${COPY_ASSET}: its sha256 is not the one SHA256SUMS names\n   ${COPY_ASSET}: its sha256 is not the one manifest.json names`);
  const commit = git(SYSTEM, 'rev-parse', 'v0.2.0^{commit}').trim();
  assert.equal(refused(storeWith((_, m) => ({ ...m, commit: '0'.repeat(40) }))), `the release v0.2.0 of ${SOURCE} does not match its artifact, so nothing is copied:\n   manifest.json: its commit reads "${'0'.repeat(40)}", the tag's ${commit}`);
  const files = refused(storeWith((_, m) => ({ ...m, files: { ...m.files, [`${SYSTEM_FOLDER}/VERSION`]: sha256('0.9.9\n') } })));
  assert.equal(files, `the release v0.2.0 of ${SOURCE}: its copy's files are not the ones its manifest.json records, so nothing is copied:\n   ${SYSTEM_FOLDER}/VERSION`);
  assert.deepEqual(filesUnder(root, SYSTEM_FOLDER), expected('v0.1.0'));
  assert.equal(fs.readFileSync(path.join(root, COPY_FILE), 'utf8'), record);
});

// protects: a release from before the artifacts no longer refreshing, or one from after them silently read from its tag
test('#944 a release older than v0.7.23 with no artifact refreshes through git, saying so; a later one, or part of an artifact, is refused', (t) => {
  offline(t);
  const root = productAt('v0.1.0');
  const log = lines();
  const none = fs.mkdtempSync(path.join(dir, 'releases-none-'));
  refreshIn({ root, tag: 'v0.2.0', gh: fakeGh(none), log });
  assert.equal(log.said[0], `v0.2.0 of ${SOURCE} has no artifact (no release), as no release older than v${FIRST_ARTIFACT} has: its tag is fetched through git, with no checksum`);
  assert.match(log.said[1], /^copy refresh: rational-trains\/ 0\.1\.0 → 0\.2\.0 \(example-owner\/example-repo v0\.2\.0 at [0-9a-f]{12}\): 1 added, 3 changed, 1 removed$/);
  assert.deepEqual(filesUnder(root, SYSTEM_FOLDER), expected('v0.2.0'));

  const fetchFrom = (store, tag = 'v0.2.0', log = lines()) => fetchRelease({ source: SOURCE, tag, dir: fs.mkdtempSync(path.join(dir, 'fetch-')), gh: fakeGh(store), log });
  const empty = storeWith((at) => {
    fs.rmSync(at, { recursive: true });
    fs.mkdirSync(at);
  });
  const held = lines();
  assert.equal(fetchFrom(empty, 'v0.2.0', held).digest, null);
  assert.match(held.said[0], /^v0\.2\.0 of example-owner\/example-repo has no artifact \(its release holds none\)/);
  const later = refusal(() => fetchFrom(none, `v${FIRST_ARTIFACT}`));
  assert.ok(later instanceof Refused, later.stack);
  assert.equal(later.message, `v${FIRST_ARTIFACT} of ${SOURCE} has no release: a release from v${FIRST_ARTIFACT} on, or one with part of an artifact, installs from its whole artifact alone, so nothing is copied`);
  const part = refusal(() => fetchFrom(storeWith((at) => fs.rmSync(path.join(at, COPY_ASSET)))));
  assert.ok(part instanceof Refused, part.stack);
  assert.match(part.message, new RegExp(`^v0\\.2\\.0 of example-owner/example-repo has a release without its artifact's ${COPY_ASSET.replaceAll('.', '\\.')}: `));
});

// protects: a login that cannot read the release, or a GitHub that does not answer, taken for a legacy release and fetched through git
test('#944 a repository gh may not read, gh signed out or missing, or GitHub not answering is no legacy release: nothing is fetched', () => {
  const fetchWith = (gh) => refusal(() => fetchRelease({ source: SOURCE, tag: 'v0.2.0', dir: fs.mkdtempSync(path.join(dir, 'fetch-')), gh }));
  const denied = fakeGh(fs.mkdtempSync(path.join(dir, 'releases-denied-')), { readable: false });
  const unread = fetchWith(denied);
  assert.ok(unread instanceof Refused, unread.stack);
  assert.match(unread.message, /^GitHub refused the repository example-owner\/example-repo to gh \(gh: Not Found \(HTTP 404\)\): gh auth login as an account that reads it/);
  assert.deepEqual(denied.calls.map((c) => c.slice(0, 2)), [['release', 'view'], ['api', `repos/${SOURCE}`]]);
  const signedOut = fetchWith(() => failed('To get started with GitHub CLI, please run:  gh auth login\n'));
  assert.ok(signedOut instanceof Refused, signedOut.stack);
  const missing = fetchWith(() => failed(undefined, Object.assign(new Error('spawnSync gh ENOENT'), { code: 'ENOENT' })));
  assert.ok(missing instanceof Refused && /^gh, which reads example-owner\/example-repo's release v0\.2\.0, is not installed/.test(missing.message), missing.stack);
  const down = fetchWith(() => failed('error connecting to api.github.com\n'));
  assert.equal(down instanceof Refused, false);
  assert.equal(down.message, `gh could not read ${SOURCE}'s release v0.2.0 (error connecting to api.github.com): nothing is copied; refresh again once GitHub answers`);
});

// protects: [2854-1064dc] #1020, a git fetch that never ends holding the release queue's lock, or its transport helper left running (process)
test('#1020 a fetch whose server never answers is stopped at its timeout and ends as a failure', async () => {
  const sockets = [];
  const server = net.createServer((socket) => sockets.push(socket));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const from = `http://127.0.0.1:${server.address().port}/stalled.git`;
    const started = Date.now();
    // The limit is each step's, the git init before the fetch too: the real tools alone, with room for it.
    await withPath(REAL_PATH, () => assert.throws(() => fetchTag({ from, tag: 'v0.2.0', dir: fs.mkdtempSync(path.join(dir, 'stalled-')), timeout: 8000 }), /^Error: git -C fetch -q --depth did not end within 8 s, so it was stopped; /));
    assert.deepEqual(seenRows(processRows() ?? [], { limitMs: 60_000 }).filter((p) => p.command.includes(from)), []);
    assert.ok(Date.now() - started < 30_000, 'stopped at its timeout, not when the server gives up');
  } finally {
    for (const socket of sockets) socket.destroy();
    server.close();
  }
});

const script = (name, text) => {
  const file = path.join(dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode: 0o755 });
  return file;
};
const FOREVER = 'while :; do sleep 1; done';

// protects: a child of this file that never ends holding the run until its limit, with nothing said (process)
test('[2854-2150a0] a child that never ends fails with its step: a git of the setup, a step of a refresh, a node program', async () => {
  const hangs = script('hangs/git', `#!/bin/sh\necho "said before the limit"\n${FOREVER}\n`);
  const hung = limitTools(path.join(dir, 'bin-hung'), { limitMs: 5000, real: { git: hangs } });
  await withPath(hung.PATH, () => assert.throws(() => git(dir, 'commit', '-qm', 'the setup'), /git -c user\.name=t -c user\.email=t@t commit -qm the setup did not end within 5 s, so it was stopped; its output so far:\nsaid before the limit/));
  assert.equal(hung.reached().length, 1);

  git(SYSTEM, 'switch', '-q', '-c', 'hangs');
  write(SYSTEM, { VERSION: '0.4.0\n', 'ci/copy-integrity.mjs': 'setInterval(() => {}, 60_000);\n' });
  git(SYSTEM, 'commit', '-qam', '0.4.0');
  git(SYSTEM, 'tag', '-a', 'v0.4.0', '-m', '0.4.0');
  git(SYSTEM, 'switch', '-q', 'main');
  const root = fs.mkdtempSync(path.join(dir, 'product-hangs-'));
  git(root, 'init', '-q', '-b', 'main');
  assert.throws(() => refreshIn({ root, tag: 'v0.4.0', from: SYSTEM, source: SOURCE, timeout: 3000, log: lines() }), /the copy is laid, but its record is not: node \S+copy-integrity\.mjs --write .* did not end within 3 s, so it was stopped/);
  assert.throws(() => runNode([path.join(root, SYSTEM_FOLDER, 'ci/copy-integrity.mjs'), '--check'], {}, 3000), /^Error: node \S+copy-integrity\.mjs --check did not end within 3 s, so it was stopped/);
});

// protects: a limit that ends the command alone, its group left running or its output held open for ever (process)
for (const [name, own] of [
  ['a child that ignores TERM', `trap '' TERM\n${FOREVER}`],
  ['a child that ends on TERM, its descendant holding the output open', 'wait'],
]) {
  test(`[2854-5591f0] ${name} is ended at the limit, with all it started and the named failure`, async () => {
    const at = fs.mkdtempSync(path.join(dir, 'resists-'));
    const child = script(path.join(path.basename(at), 'git'), `#!/bin/sh\nsh -c 'trap "" TERM; echo $$ > "$0/below"; ${FOREVER}' ${at} &\necho $$ > ${at}/own\necho "said before the limit"\n${own}\n`);
    const hung = limitTools(path.join(at, 'bin'), { limitMs: 5000, graceMs: 1000, real: { git: child } });
    await withPath(hung.PATH, () => assert.throws(() => git(dir, 'fetch'), /git .*fetch did not end within 5 s, so it was stopped; its output so far:\nsaid before the limit/));
    const pids = ['own', 'below'].map((f) => Number(fs.readFileSync(path.join(at, f), 'utf8')));
    assert.deepEqual(pids.map(running), [false, false]);
  });
}
