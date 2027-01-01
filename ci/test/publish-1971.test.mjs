// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { copiedFiles, fetchRelease } from '../copy-refresh.mjs';
import { REPOSITORY_OWN } from '../../lib/release-names.mjs';
import { PUBLIC_SOURCE } from '../../lib/system-root.mjs';
import { parseTaboo } from '../../lib/taboo.mjs';
import { INSTALL_FILES } from '../../move/paths.mjs';
import { dryRun, main, TRAILER } from '../../move/publish.mjs';
import { assetNames, MANIFEST, SUMS } from '../../train/release-artifact.mjs';
import { commitAnswer } from './fixtures/gh-answers.mjs';

const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
function scratch(prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  made.push(dir);
  return dir;
}

const run = (dir, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function write(root, files) {
  for (const [file, text] of Object.entries(files)) {
    const at = path.join(root, file);
    if (text === null) fs.rmSync(at, { force: true });
    else {
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.writeFileSync(at, text);
    }
  }
}

const AUTHOR = '1234567+owner@users.noreply.github.com';
const NAMES = [...assetNames('1.2.3'), MANIFEST, SUMS].sort();
const INSTALL = Object.fromEntries(Object.keys(INSTALL_FILES).map((f) => [f, `${f}\n`]));
const MARKETPLACE = `${JSON.stringify({ name: 'made-up', plugins: [{ name: 'rational-trains', source: './' }] })}\n`;
const release = (version, extra = {}) => ({
  ...INSTALL,
  VERSION: `${version}\n`,
  'package.json': '{ "name": "made-up" }\n',
  '.claude-plugin/marketplace.json': MARKETPLACE,
  'lib/boundary.mjs': 'export {};\n',
  'lib/kept.mjs': 'export const a = 1;\n',
  'README.md': 'the front page\n',
  'EVALUATION.md': 'the evaluation terms\n',
  'apps/web/index.js': 'x\n',
  ...extra,
});
const EXCLUDE = [{ path: 'EVALUATION.md', why: 'its own terms' }];
const TABOO = parseTaboo(JSON.stringify({ patterns: [{ id: 'made-up', regex: '\\bZORBLAX\\b' }] }), 'made-up patterns');
const none = () => [];
const LIST = (() => {
  const file = path.join(scratch('rt-1971-list-'), 'exclude.json');
  fs.writeFileSync(file, JSON.stringify({ exclude: EXCLUDE }));
  return file;
})();

/** @param {Record<string, Record<string, string | null>>} tags */
function source(tags) {
  const dir = scratch('rt-1971-source-');
  run(dir, 'init', '-q', '-b', 'main');
  for (const [tag, files] of Object.entries(tags)) {
    write(dir, files);
    run(dir, 'add', '-A', '-f');
    run(dir, 'commit', '-q', '--no-verify', '--allow-empty', '-m', tag);
    run(dir, 'tag', '-a', tag, '-m', tag);
  }
  return dir;
}

function bare(files) {
  const dir = path.join(scratch('rt-1971-target-'), 'public.git');
  run(path.dirname(dir), 'init', '-q', '--bare', dir);
  if (files) {
    const work = scratch('rt-1971-hand-');
    run(work, 'init', '-q', '-b', 'main');
    write(work, files);
    run(work, 'add', '-A');
    run(work, 'commit', '-q', '--no-verify', '-m', 'made by hand');
    run(work, 'push', '-q', dir, 'main');
  }
  return dir;
}

const refs = (target) => run(target, 'for-each-ref', '--format=%(refname) %(objectname)');
const lsTree = (target, rev) => run(target, 'ls-tree', '-r', '--full-tree', rev).split('\n').sort();

/** The commit of a tag: its sha alone where that is asked. @param {string[]} args @param {string} sha */
const tagged = (args, sha) => (args.includes('.sha') ? sha : commitAnswer(sha));

/** Answers that the repository is there, which the port asks where a release is not found. */
const knownRepository = (gh) => (args) => (args.includes('.full_name') ? { status: 0, stdout: args[1], stderr: '' } : gh(args));

function releases(target, { failCreate = 0, tagAt } = {}) {
  const store = scratch('rt-1971-releases-');
  const calls = [];
  let failures = failCreate;
  const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
  const no = (stderr) => ({ status: 1, stdout: '', stderr: `${stderr}\n` });
  const commitOf = (tag) => spawnSync('git', ['-C', target, 'rev-parse', '--verify', '-q', `refs/tags/${tag}^{commit}`], { encoding: 'utf8' });
  const gh = (args) => {
    calls.push(args);
    if (args[0] === 'api') {
      const r = commitOf(args[1].split('/').at(-1));
      return r.status === 0 ? ok(tagged(args, tagAt ?? r.stdout)) : no('gh: Not Found (HTTP 404)');
    }
    const [, verb, tag] = args;
    const at = path.join(store, tag);
    if (verb === 'list') return ok(JSON.stringify(fs.readdirSync(store).map((tagName) => ({ tagName }))));
    if (verb === 'edit') return ok();
    if (verb === 'create') {
      if (failures-- > 0) return no('HTTP 502: create is down');
      if (commitOf(tag).status !== 0) return no(`tag ${tag} doesn't exist in the repo`);
      fs.mkdirSync(at);
      for (const file of args.filter((a) => path.isAbsolute(a))) fs.copyFileSync(file, path.join(at, path.basename(file)));
      return ok();
    }
    if (!fs.existsSync(at)) return no('release not found');
    if (verb === 'view') return ok(JSON.stringify({ isDraft: false, isImmutable: true, assets: fs.readdirSync(at).map((name) => ({ name })) }));
    const patterns = args.filter((_, i) => args[i - 1] === '--pattern');
    for (const name of fs.readdirSync(at).filter((n) => !patterns.length || patterns.includes(n))) fs.copyFileSync(path.join(at, name), path.join(args[args.indexOf('--dir') + 1], name));
    return ok();
  };
  return Object.assign(knownRepository(gh), { calls, store });
}
const creates = (gh) => gh.calls.filter((c) => c[1] === 'create');
const held = (gh, tag) => (fs.existsSync(path.join(gh.store, tag)) ? fs.readdirSync(path.join(gh.store, tag)).sort() : []);

function publish(args, gh) {
  const out = [];
  const code = main(args, { log: (l) => out.push(l), error: (l) => out.push(l), gitleaks: none, gh, taboo: TABOO });
  return { code, text: out.join('\n') };
}
function withEnv(t, set) {
  const was = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]));
  Object.assign(process.env, set);
  t.after(() => {
    for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  });
}
const args = (repo, target, tag = 'v1.2.3') => ['--tag', tag, '--author', AUTHOR, ...(target ? ['--target', target] : []), '--repo', repo, '--exclude', LIST];

test("[1971-9fd7c8] publishing a tag into a local bare repository makes one commit of the dry run's published tree, by --author, tagged v<version>, its release from it", () => {
  const repo = source({ 'v1.2.3': release('1.2.3'), 'v1.2.4': release('1.2.4', { 'lib/kept.mjs': 'export const a = 2;\n' }) });
  const target = bare();
  const gh = releases(target);
  const first = publish(args(repo, target), gh);
  assert.equal(first.code, 0, first.text);
  assert.equal(run(target, 'rev-list', '--count', 'main'), '1');
  assert.equal(run(target, 'rev-parse', 'v1.2.3^{commit}'), run(target, 'rev-parse', 'main'));
  assert.equal(run(target, 'cat-file', '-t', 'v1.2.3'), 'tag');
  const dry = dryRun({ repo, tag: 'v1.2.3', exclude: EXCLUDE, taboo: TABOO, gitleaks: none });
  assert.deepEqual(lsTree(target, 'main'), dry.published.map((p) => `${p.mode} blob ${p.id}\t${p.path}`).sort());
  assert.ok(!lsTree(target, 'main').some((l) => /\t(?:EVALUATION\.md|apps\/)/.test(l)), 'a path left out reached the public tree');
  assert.equal(run(target, 'log', '-1', '--format=%an %ae %cn %ce', 'main'), ['owner', AUTHOR, 'owner', AUTHOR].join(' '));
  assert.equal(run(target, 'log', '-1', '--format=%B', 'main'), ['Rational Trains 1.2.3', '', `${TRAILER}: 1.2.3`].join('\n'));
  assert.deepEqual(held(gh, 'v1.2.3'), NAMES);
  assert.equal(creates(gh)[0][4], PUBLIC_SOURCE);
  assert.match(first.text, /^== v1\.2\.3 is published on .*public\.git: commit [0-9a-f]{12} on main \(its parent none, the first\), its tree the export's \d+ files, by 1234567\+owner@/m);

  const next = publish(args(repo, target, 'v1.2.4'), gh);
  assert.equal(next.code, 0, next.text);
  assert.equal(run(target, 'rev-list', '--count', 'main'), '2');
  assert.equal(run(target, 'rev-parse', 'main^'), run(target, 'rev-parse', 'v1.2.3^{commit}'));
  assert.equal(run(target, 'show', 'v1.2.4:lib/kept.mjs'), 'export const a = 2;');
});

test('an rt-v tag of a system nested in rational-trains/ is published at the root as v<x.y.z>', () => {
  const { 'apps/web/index.js': product, ...system } = release('1.2.3');
  const nested = Object.fromEntries(Object.entries(system).map(([f, t]) => [`rational-trains/${f}`, t]));
  const repo = source({ 'rt-v1.2.3': { ...nested, 'apps/web/index.js': product } });
  const target = bare();
  const r = publish(args(repo, target, 'rt-v1.2.3'), releases(target));
  assert.equal(r.code, 0, r.text);
  assert.equal(run(target, 'show', 'v1.2.3:VERSION'), '1.2.3');
  assert.ok(!lsTree(target, 'v1.2.3').some((l) => /\t(?:rational-trains|apps)\//.test(l)), 'the nested folder or the product reached the public tree');
});

test('[1971-ca8b14] a foreign commit on main, the tag on another tree, a red dry run, a target not the public source, or an older release is refused with its reason, and the target is unchanged', () => {
  const repo = source({ 'v1.2.3': release('1.2.3'), 'v1.2.4': release('1.2.4') });
  const refused = (target, call, code, why) => {
    const before = target && refs(target);
    const gh = releases(target ?? '/nowhere');
    const r = publish(call, gh);
    assert.equal(r.code, code, r.text);
    assert.match(r.text, why);
    if (target) assert.equal(refs(target), before);
    assert.deepEqual(creates(gh), []);
  };
  const foreign = bare({ 'README.md': 'made by hand\n' });
  refused(foreign, args(repo, foreign), 2, new RegExp(`!! publish: the target's main holds 1 commit\\(s\\) with no ${TRAILER} trailer, which the publish did not write, the newest [0-9a-f]{12}: nothing is published over them`));

  const taken = bare();
  const other = source({ 'v1.2.3': release('1.2.3', { 'lib/kept.mjs': 'export const a = 3;\n' }) });
  assert.equal(publish(args(other, taken), releases(taken)).code, 0);
  refused(taken, args(repo, taken), 2, /the target's v1\.2\.3 is at [0-9a-f]{12}, whose tree is not the export's \([0-9a-f]{12}\): a published tag is never moved/);

  const red = source({ 'v1.2.3': release('1.2.3', { 'lib/a.mjs': "import '../quality/gone.mjs';\n" }) });
  const clean = bare();
  refused(clean, args(red, clean), 1, /^!! lib\/a\.mjs:1: imports \.\.\/quality\/gone\.mjs[^\n]*\n!! red: 0 install file\(s\) missing, 1 finding\(s\); nothing is published/m);

  refused(null, args(repo, 'https://github.com/example-owner/example-repo.git'), 2, /the target "https:\/\/github\.com\/example-owner\/example-repo\.git" is neither the public source, [^ ]+ \(#1969\), nor a local bare repository/);
  refused(null, args(repo, repo), 2, /is neither the public source/);

  const later = bare();
  assert.equal(publish(args(repo, later, 'v1.2.4'), releases(later)).code, 0);
  refused(later, args(repo, later), 2, /the target's main already holds the release 1\.2\.4 \([0-9a-f]{12}\), not older than 1\.2\.3/);

  const disagrees = source({ 'v1.2.3': release('1.2.2') });
  refused(clean, args(disagrees, clean), 1, /the commit's artifact does not build \(v1\.2\.3's VERSION reads 1\.2\.2, not 1\.2\.3: nothing is built\), so nothing is pushed/);
});

test('[1971-bc5c56] a second publish of the same version changes nothing on the target or its release, and says so', () => {
  const repo = source({ 'v1.2.3': release('1.2.3') });
  const target = bare();
  const gh = releases(target);
  assert.equal(publish(args(repo, target), gh).code, 0);
  const before = refs(target);
  const calls = gh.calls.length;
  const again = publish(args(repo, target), gh);
  assert.equal(again.code, 0, again.text);
  assert.equal(refs(target), before);
  assert.deepEqual(creates({ calls: gh.calls.slice(calls) }), []);
  assert.deepEqual(held(gh, 'v1.2.3'), NAMES);
  assert.match(again.text, /^== v1\.2\.3 is on .*public\.git already, at [0-9a-f]{12}, its tree the export's: no commit$/m);
  assert.match(again.text, /^== nothing to do: v1\.2\.3 on .*public\.git holds the export of v1\.2\.3, and its release its artifact$/m);
});

test('an artifact that failed after the push is published by the same publish again, with no second commit, and installs through the release', () => {
  const repo = source({ 'v1.2.3': release('1.2.3') });
  const target = bare();
  const gh = releases(target, { failCreate: 1 });
  const failed = publish(args(repo, target), gh);
  assert.equal(failed.code, 1, failed.text);
  assert.match(failed.text, /!! publish: v1\.2\.3 is on .*public\.git at [0-9a-f]{12}, and its artifact is not published \(gh release create failed: HTTP 502: create is down\): the same publish again retries it/);
  assert.deepEqual(held(gh, 'v1.2.3'), []);
  const pushed = refs(target);

  const retried = publish(args(repo, target), gh);
  assert.equal(retried.code, 0, retried.text);
  assert.equal(refs(target), pushed);
  assert.deepEqual(held(gh, 'v1.2.3'), NAMES);
  assert.doesNotMatch(retried.text, /nothing to do/);
  assert.match(publish(args(repo, target), gh).text, /== nothing to do/);

  const strict = (call) => {
    const r = gh(call);
    if (r.status !== 0) throw Object.assign(new Error('gh failed'), { status: r.status, stderr: r.stderr });
    return r.stdout;
  };
  const got = fetchRelease({ source: PUBLIC_SOURCE, tag: 'v1.2.3', dir: scratch('rt-1971-install-'), gh: strict });
  assert.equal(got.commit, run(target, 'rev-parse', 'v1.2.3^{commit}'));
  const files = lsTree(target, 'v1.2.3').map((l) => l.split('\t')[1]).filter((f) => !REPOSITORY_OWN.includes(f.split('/')[0])).sort();
  assert.deepEqual(copiedFiles(got.tree), files);
  for (const f of files) assert.equal(fs.readFileSync(path.join(got.tree, f), 'utf8'), `${run(target, 'show', `v1.2.3:${f}`)}\n`, f);
});

test("no artifact is published where the release service's tag names another commit than the target's", () => {
  const repo = source({ 'v1.2.3': release('1.2.3') });
  const target = bare();
  const gh = releases(target, { tagAt: `${'0'.repeat(40)}\n` });
  const r = publish(args(repo, target), gh);
  assert.equal(r.code, 2, r.text);
  assert.match(r.text, /'s v1\.2\.3 is at 000000000000 on the release service, the target's at [0-9a-f]{12}: no artifact is published for another commit/);
  assert.deepEqual(creates(gh), []);
});

test('without --target the publish goes to the public source, by its https or ssh URL alike', (t) => {
  const repo = source({ 'v1.2.3': release('1.2.3'), 'v1.2.4': release('1.2.4') });
  const target = bare();
  // Each URL of the public source is sent to the local bare repository, and https and ssh are off: nothing reaches GitHub.
  const set = {
    GIT_CONFIG_COUNT: '4',
    GIT_CONFIG_KEY_0: `url.${target}.insteadOf`,
    GIT_CONFIG_VALUE_0: `https://github.com/${PUBLIC_SOURCE}.git`,
    GIT_CONFIG_KEY_1: `url.${target}.insteadOf`,
    GIT_CONFIG_VALUE_1: `git@github.com:${PUBLIC_SOURCE}.git`,
    GIT_CONFIG_KEY_2: 'protocol.https.allow',
    GIT_CONFIG_VALUE_2: 'never',
    GIT_CONFIG_KEY_3: 'protocol.ssh.allow',
    GIT_CONFIG_VALUE_3: 'never',
  };
  withEnv(t, set);
  const gh = releases(target);
  const first = publish(args(repo, null), gh);
  assert.equal(first.code, 0, first.text);
  assert.match(first.text, new RegExp(`^== v1\\.2\\.3 is published on ${PUBLIC_SOURCE}: `, 'm'));
  const next = publish(args(repo, `git@github.com:${PUBLIC_SOURCE}.git`, 'v1.2.4'), gh);
  assert.equal(next.code, 0, next.text);
  assert.equal(run(target, 'rev-list', '--count', 'main'), '2');
});

// protects: a main moved back between the read and the push, which a plain fast-forward push would publish over
test("a main moved back while the publish runs refuses its push, the lease being the main it read, and the target keeps what was there", (t) => {
  const repo = source({ 'v1.2.2': release('1.2.2'), 'v1.2.3': release('1.2.3'), 'v1.2.4': release('1.2.4') });
  const target = bare();
  const gh = releases(target);
  for (const tag of ['v1.2.2', 'v1.2.3']) assert.equal(publish(args(repo, target, tag), gh).code, 0);
  const back = run(target, 'rev-parse', 'v1.2.2^{commit}');
  const hooks = scratch('rt-1971-hooks-');
  const moved = path.join(hooks, 'moved');
  const hook = ['#!/bin/sh', '[ "$1" = committed ] || exit 0', 'grep -q " refs/tags/v1.2.4$" || exit 0', `[ -e '${moved}' ] && exit 0`, `touch '${moved}'`, `env -u GIT_DIR -u GIT_INDEX_FILE git -C '${target}' update-ref refs/heads/main ${back}`];
  fs.writeFileSync(path.join(hooks, 'reference-transaction'), `${hook.join('\n')}\n`, { mode: 0o755 });
  withEnv(t, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: hooks });
  const r = publish(args(repo, target, 'v1.2.4'), gh);
  assert.ok(fs.existsSync(moved), 'main was not moved back during the publish');
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /!! publish: git push: ! \[rejected\][^\n]*main \(stale info\)/);
  assert.equal(run(target, 'rev-parse', 'main'), back);
  assert.equal(spawnSync('git', ['-C', target, 'rev-parse', '-q', '--verify', 'refs/tags/v1.2.4']).status, 1);
  assert.deepEqual(held(gh, 'v1.2.4'), []);
});

test('the publish names its author, a GitHub noreply address, and its tag; usage exits 2 and changes nothing', () => {
  const repo = source({ 'v1.2.3': release('1.2.3') });
  const target = bare();
  const usage = (call) => {
    const r = publish(call, releases(target));
    assert.equal(r.code, 2, r.text);
    return r.text;
  };
  assert.match(usage(['--tag', 'v1.2.3', '--target', target, '--repo', repo]), /the publish names its author/);
  assert.match(usage(['--tag', 'v1.2.3', '--author', 'owner@example.com', '--target', target, '--repo', repo]), /--author takes the owner's GitHub noreply address[^\n]*: "owner@example\.com"/);
  assert.match(usage(['--author', AUTHOR, '--target', target, '--repo', repo]), /name the release tag/);
  assert.equal(refs(target), '');
});
