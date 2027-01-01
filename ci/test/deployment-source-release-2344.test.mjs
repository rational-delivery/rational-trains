// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { COPY_FILE, FACTORY_REPO, OLD_PUBLIC_SOURCES, PUBLIC_SOURCE, SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { assetNames, MANIFEST, SUMS } from '../../train/release-artifact.mjs';
import { catalog } from '../../lib/plugin-settings.mjs';
import { copySystem } from './fixtures/product.mjs';
import { COMMIT } from './fixtures/gh-answers.mjs';

// The deployment check as the update trial invokes it: the product's own copy, `train/deployment.mjs --check --root`.
// Every GitHub URL is a local bare repository, git may use no other protocol, and gh and claude are stand-ins.

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2344-check-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const CAT = catalog();
const GITCONFIG = path.join(dir, 'gitconfig');
const STATE = path.join(dir, 'gh-state.json');
const BIN = path.join(dir, 'bin');
const FACTORY = ['0.7.47', '0.8.0', '0.8.1', '0.8.2', '0.8.3'];

const FAKE_GH = `#!${process.execPath}
const fs = require('node:fs'); const { execFileSync } = require('node:child_process');
const state = JSON.parse(fs.readFileSync(${JSON.stringify(STATE)}, 'utf8'));
const argv = process.argv.slice(2);
const fail = (m) => { process.stderr.write(m + '\\n'); process.exit(1); };
const flag = (...names) => { for (const n of names) { const i = argv.indexOf(n); if (i >= 0) return argv[i + 1]; } return undefined; };
const out = (value) => {
  const jq = flag('--jq', '-q');
  if (!jq || jq.startsWith('{')) process.stdout.write(typeof value === 'string' ? value : JSON.stringify(value));
  else {
    let at = [value];
    for (const key of jq.replace(/^\\./, '').split('.').filter(Boolean)) at = at.flatMap((x) => (key === '[]' ? x : key.endsWith('[]') ? x[key.slice(0, -2)] : [x?.[key]]));
    process.stdout.write(at.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join('\\n') + '\\n');
  }
  process.exit(0);
};
const git = (repo, ...a) => execFileSync('git', ['-C', state.repos[repo].bare, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const tags = (repo) => git(repo, 'tag', '-l').split('\\n').filter(Boolean);
const released = (repo) => state.repos[repo].releases;
const release = (repo, tag) => ({ tag_name: tag, tagName: tag, draft: false, isDraft: false, isImmutable: true, assets: state.assets[tag].map((name) => ({ name })) });
if (argv[0] === 'api') {
  const at = argv.slice(1).find((a) => a.startsWith('repos/'));
  const m = /^repos\\/([^/]+\\/[^/?]+)\\/?(.*)$/.exec(at || '');
  if (!m || !state.repos[m[1]]) fail('gh: Not Found (HTTP 404)');
  const [, repo, rest] = m;
  if (!rest) out({ full_name: repo });
  if (rest.startsWith('git/matching-refs/tags/')) out(tags(repo).map((t) => ({ ref: 'refs/tags/' + t })));
  const commit = /^(?:commits\\/(?:refs\\/tags\\/)?|git\\/refs?\\/tags\\/)([^?]+)$/.exec(rest);
  if (commit) { if (!tags(repo).includes(commit[1])) fail('gh: Not Found (HTTP 404)'); const sha = git(repo, 'rev-parse', commit[1] + '^{commit}'); out({ sha, ref: 'refs/tags/' + commit[1], object: { sha, type: 'commit' }, ...${JSON.stringify(COMMIT)} }); }
  const one = /^releases\\/tags\\/(.+)$/.exec(rest);
  if (one) { if (!released(repo).includes(one[1])) fail('gh: Not Found (HTTP 404)'); out(release(repo, one[1])); }
  if (rest === 'releases/latest') out(release(repo, released(repo).at(-1)));
  if (rest.startsWith('releases')) out(released(repo).map((t) => release(repo, t)));
  if (rest.startsWith('tags')) out(tags(repo).map((name) => ({ name })));
  fail('gh: the stand-in has no ' + at);
}
const [noun, verb, tag] = argv;
const repo = flag('--repo', '-R');
if (noun !== 'release' || !state.repos[repo]) fail('the stand-in gh has no ' + argv.join(' '));
if (verb === 'list') out(released(repo).map((t) => release(repo, t)));
if (verb === 'view') { if (!released(repo).includes(tag)) fail('release not found'); out(release(repo, tag)); }
fail('the stand-in gh has no ' + argv.join(' '));
`;

/** Claude Code's two listings, read from the account's own files; it changes nothing. */
const FAKE_CLAUDE = `#!${process.execPath}
const fs = require('node:fs'); const path = require('node:path');
const account = process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME, '.claude');
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(account, 'plugins', f), 'utf8')); } catch { return d; } };
const argv = process.argv.slice(2).join(' ');
if (argv.startsWith('plugin list')) console.log(JSON.stringify(Object.entries(read('installed_plugins.json', { plugins: {} }).plugins).flatMap(([id, es]) => es.map((e) => ({ id, enabled: true, ...e })))));
else if (argv.startsWith('plugin marketplace list')) console.log(JSON.stringify(Object.entries(read('known_marketplaces.json', {})).map(([name, m]) => ({ name, ...m.source }))));
else process.exit(1);
`;

fs.mkdirSync(BIN);
fs.writeFileSync(path.join(BIN, 'gh'), FAKE_GH, { mode: 0o755 });
fs.writeFileSync(path.join(BIN, 'claude'), FAKE_CLAUDE, { mode: 0o755 });
for (const tool of ['systemctl', 'crontab']) fs.writeFileSync(path.join(BIN, tool), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
Object.assign(process.env, {
  PATH: `${BIN}${path.delimiter}${process.env.PATH}`,
  GIT_CONFIG_GLOBAL: GITCONFIG,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_ALLOW_PROTOCOL: 'file',
  GIT_TERMINAL_PROMPT: '0',
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.com',
});
delete process.env.RT_PRODUCT_ROOT;

const git = (at, ...args) => execFileSync('git', args, { cwd: at, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** A source's bare repository with one tag per version. */
function source(name, versions) {
  const work = path.join(dir, `${name}-work`);
  git(dir, 'init', '-q', '-b', 'main', work);
  for (const v of versions) {
    fs.writeFileSync(path.join(work, 'VERSION'), `${v}\n`);
    git(work, 'add', '-A');
    git(work, 'commit', '-qm', v);
    git(work, 'tag', '-a', `v${v}`, '-m', v);
  }
  const bare = path.join(dir, `${name}.git`);
  git(dir, 'clone', '-q', '--bare', work, bare);
  return bare;
}

/** The incident's sources: the factory up to 0.8.3, the public one (its old names redirecting to it) v0.8.1 alone. */
const factoryBare = source('factory', FACTORY);
const publicBare = source('public', ['0.8.1']);
const PUBLIC_NAMES = [PUBLIC_SOURCE, ...OLD_PUBLIC_SOURCES];
{
  const tags = FACTORY.map((v) => `v${v}`);
  const assets = Object.fromEntries(tags.map((t) => [t, [...assetNames(t.slice(1)), MANIFEST, SUMS]]));
  const repos = Object.fromEntries([[FACTORY_REPO, { bare: factoryBare, releases: tags }], ...PUBLIC_NAMES.map((n) => [n, { bare: publicBare, releases: ['v0.8.1'] }])]);
  fs.writeFileSync(STATE, JSON.stringify({ repos, assets }));
  fs.writeFileSync(GITCONFIG, [[factoryBare, [FACTORY_REPO]], [publicBare, PUBLIC_NAMES]].map(([at, names]) => `[url "${at}"]\n${names.map((n) => `\tinsteadOf = https://github.com/${n}.git\n`).join('')}`).join(''));
}

let products = 0;
/**
 * A product whose copy and pin name the public source at `pin`, and whose account registers the marketplace at `market`.
 * @param {{ pin: string, market: { repo: string, version: string } }} o
 */
function checked({ pin, market }) {
  const base = path.join(dir, `p${++products}`);
  const root = path.join(base, 'product');
  const home = path.join(base, 'home');
  const write = (file, value) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  };
  git(dir, 'init', '-q', '-b', 'main', root);
  copySystem(path.join(root, SYSTEM_FOLDER), { tests: false });
  write(path.join(root, SYSTEM_FOLDER, 'VERSION'), `${pin}\n`);
  write(path.join(root, COPY_FILE), `source ${PUBLIC_SOURCE}\ncommit ${'a'.repeat(40)}\n${'b'.repeat(64)}  ${SYSTEM_FOLDER}/VERSION\n`);
  write(path.join(root, '.claude', 'settings.json'), { extraKnownMarketplaces: { [CAT.marketplace]: { source: { source: 'github', repo: PUBLIC_SOURCE, ref: `v${pin}` } } }, enabledPlugins: { [CAT.key]: true } });
  const at = path.join(home, '.claude', 'plugins', 'cache', CAT.marketplace, CAT.plugin, market.version);
  write(path.join(at, '.claude-plugin', 'plugin.json'), { name: CAT.plugin, version: market.version });
  write(path.join(home, '.claude', 'plugins', 'known_marketplaces.json'), { [CAT.marketplace]: { source: { source: 'github', repo: market.repo, ref: `v${market.version}` } } });
  write(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), { version: 2, plugins: { [CAT.key]: [{ scope: 'user', installPath: at, version: market.version }] } });
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'the copy');
  git(root, 'remote', 'add', 'origin', 'https://github.com/example-owner/example-repo.git');

  const env = { ...process.env, HOME: home, RT_PRODUCT_ROOT: root };
  for (const k of ['DISPATCH_STATE_DIR', 'RT_DEPLOYMENT', 'RT_CLAUDE_ACCOUNTS', 'CLAUDE_CONFIG_DIR']) delete env[k];
  const r = spawnSync(process.execPath, [path.join(root, SYSTEM_FOLDER, 'train/deployment.mjs'), '--check', '--root', root], { cwd: root, env, encoding: 'utf8', timeout: 240_000 });
  assert.match(r.stdout, /^Deployment check:/, r.stderr);
  return r.stdout;
}

/** The check's red or warning lines naming this release of this source. */
const flagged = (out, repo, version) => out.split('\n').filter((l) => /^\s*(?:❌|⚠)/.test(l) && l.includes(repo) && new RegExp(`v?${version.replaceAll('.', '\\.')}(?![.\\d])`).test(l));

test("[2344-6b73f1] the deployment check names a copy's pin at a release its source does not hold", () => {
  const out = checked({ pin: '0.8.3', market: { repo: FACTORY_REPO, version: '0.7.47' } });
  assert.ok(flagged(out, PUBLIC_SOURCE, '0.8.3').length, `no red or warning line says ${PUBLIC_SOURCE} lacks the pinned v0.8.3:\n${out}`);
});

test("[2344-6b73f1] the deployment check names a plugin's marketplace registered at a release its source does not hold", () => {
  const out = checked({ pin: '0.8.1', market: { repo: PUBLIC_SOURCE, version: '0.8.3' } });
  assert.ok(flagged(out, PUBLIC_SOURCE, '0.8.3').length, `no red or warning line says ${PUBLIC_SOURCE} lacks the marketplace's v0.8.3:\n${out}`);
});
