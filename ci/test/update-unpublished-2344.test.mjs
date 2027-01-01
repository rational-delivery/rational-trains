// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { main as refreshMain } from '../../lib/plugin-refresh.mjs';
import { COPY_FILE, FACTORY_REPO, OLD_PUBLIC_SOURCES, PUBLIC_SOURCE, systemRoot } from '../../lib/system-root.mjs';
import { offerOf } from '../../train/copy-offer.mjs';
import { catalog } from '../../lib/plugin-settings.mjs';
import { assetNames, MANIFEST, SUMS } from '../../train/release-artifact.mjs';
import { runCommand } from '../../train/update-trial.mjs';
import { update } from '../../train/update.mjs';
import { COMMIT } from './fixtures/gh-answers.mjs';

// 2026-12-10: the factory had released up to 0.8.3, the public source held v0.8.1 alone. Every GitHub URL here is a local
// bare repository, git may use no other protocol, and gh is a stand-in: nothing can reach a real repository.

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2344-update-')));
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
  const log = /^contents\\/CHANGELOG\\.md\\?ref=(.+)$/.exec(rest);
  if (log) out(git(repo, 'show', log[1] + ':CHANGELOG.md') + '\\n');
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

fs.mkdirSync(BIN);
fs.writeFileSync(path.join(BIN, 'gh'), FAKE_GH, { mode: 0o755 });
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

/** A source's bare repository with one tag per version, its CHANGELOG naming each release so far. */
function source(name, versions) {
  const work = path.join(dir, `${name}-work`);
  git(dir, 'init', '-q', '-b', 'main', work);
  const notes = [];
  for (const v of versions) {
    notes.unshift(`## ${v} — 2026-12-01\n\n- **Release ${v}** (#1).\n`);
    fs.writeFileSync(path.join(work, 'VERSION'), `${v}\n`);
    fs.writeFileSync(path.join(work, 'CHANGELOG.md'), `# Changelog\n\n${notes.join('\n')}`);
    git(work, 'add', '-A');
    git(work, 'commit', '-qm', v);
    git(work, 'tag', '-a', `v${v}`, '-m', v);
  }
  const bare = path.join(dir, `${name}.git`);
  git(dir, 'clone', '-q', '--bare', work, bare);
  return bare;
}

const factoryBare = source('factory', FACTORY);
const publicBare = source('public', ['0.8.1']);
const aheadBare = source('public-ahead', ['0.8.1', '0.8.2']);
const PUBLIC_NAMES = [PUBLIC_SOURCE, ...OLD_PUBLIC_SOURCES];

/** What the two sources hold: the public one's old names redirect to it, as GitHub does. @param {{ open?: string, releases?: string[] }} [o] */
function sources({ open = publicBare, releases = ['v0.8.1'] } = {}) {
  const tags = FACTORY.map((v) => `v${v}`);
  const assets = Object.fromEntries(tags.map((t) => [t, [...assetNames(t.slice(1)), MANIFEST, SUMS]]));
  const repos = Object.fromEntries([[FACTORY_REPO, { bare: factoryBare, releases: tags }], ...PUBLIC_NAMES.map((n) => [n, { bare: open, releases }])]);
  fs.writeFileSync(STATE, JSON.stringify({ repos, assets }));
  fs.writeFileSync(GITCONFIG, [[factoryBare, [FACTORY_REPO]], [open, PUBLIC_NAMES]].map(([at, names]) => `[url "${at}"]\n${names.map((n) => `\tinsteadOf = https://github.com/${n}.git\n`).join('')}`).join(''));
}

/** gh as the updater and the offer are handed it: the same stand-in, its failures thrown with their stderr. */
function ghCalls() {
  const calls = [];
  const gh = (args) => {
    calls.push(args.join(' '));
    const r = spawnSync(path.join(BIN, 'gh'), args, { encoding: 'utf8' });
    if (r.status !== 0) throw Object.assign(new Error(`gh ${args.join(' ')} failed: ${r.stderr}`), { stderr: r.stderr, status: r.status });
    return r.stdout;
  };
  return Object.assign(gh, { calls });
}

let products = 0;
/** A product holding a copy of `version` from `from`. */
function product(version, from = FACTORY_REPO) {
  const root = path.join(dir, `product-${++products}`);
  git(dir, 'init', '-q', '-b', 'main', root);
  fs.mkdirSync(path.join(root, 'rational-trains'));
  fs.writeFileSync(path.join(root, 'rational-trains', 'VERSION'), `${version}\n`);
  fs.writeFileSync(path.join(root, COPY_FILE), `source ${from}\ncommit ${'a'.repeat(40)}\n${'b'.repeat(64)}  rational-trains/VERSION\n`);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', `the copy at ${version}`);
  git(root, 'remote', 'add', 'origin', 'https://github.com/example-owner/example-product.git');
  return root;
}

/** The updater on a copy from before the move, its trial never to be reached where the target is refused. */
async function updated(o) {
  const root = product('0.7.47');
  const home = fs.mkdtempSync(path.join(dir, 'home-'));
  const env = { ...process.env, HOME: home };
  for (const k of ['DISPATCH_STATE_DIR', 'RT_DEPLOYMENT', 'RT_CLAUDE_ACCOUNTS', 'CLAUDE_CONFIG_DIR']) delete env[k];
  const gh = ghCalls();
  const ran = [];
  const run = (cmd, args, options) => (ran.push([cmd, ...args].join(' ')), runCommand(cmd, args, options));
  const lines = [];
  const refused = () => ({ status: 1 });
  const code = await update({ root, home, env, gh, run, log: (l) => lines.push(String(l)), deployment: null, yes: true, tests: refused, queue: refused, sync: () => null, receiver: () => null, activate: () => assert.fail('no activation here'), ask: async () => false, ...o });
  return { code, text: lines.join('\n'), gh, ran };
}

const refusedBeforeAnyPr = (r) => {
  assert.equal(r.code, 2, r.text);
  assert.deepEqual(r.gh.calls.filter((c) => c.startsWith('pr ')), [], 'no PR');
  assert.deepEqual(r.ran.filter((c) => / worktree add | push /.test(c)), [], 'no trial is laid and nothing is pushed');
  assert.ok(r.text.includes(PUBLIC_SOURCE) || OLD_PUBLIC_SOURCES.some((n) => r.text.includes(n)), `the source is not named:\n${r.text}`);
  assert.match(r.text, /v?0\.8\.1\b/, `the newest release the source holds is not named:\n${r.text}`);
  assert.match(r.text, /move\/publish\.mjs/, `how to publish the missing release is not said:\n${r.text}`);
};

test("[2344-aadf7c] update.mjs --to a release the copy's source after the update lacks is refused before any PR, naming the source, its newest release and how to publish", async () => {
  sources();
  refusedBeforeAnyPr(await updated({ to: 'v0.8.3' }));
});

test('[2344-aadf7c] a tag the public source holds without its release artifact is refused the same way', async () => {
  sources({ open: aheadBare, releases: ['v0.8.1'] });
  refusedBeforeAnyPr(await updated({ to: 'v0.8.2' }));
});

test('[2344-aadf7c] without --to the target is the newest release the public source holds, and the newer factory releases are said as not published', async () => {
  sources();
  const r = await updated({ check: true });
  assert.match(r.text, /target v?0\.8\.1\b/, r.text);
  const said = r.text.split('\n').filter((l) => /0\.8\.3\b/.test(l) && /publish|does not (yet )?hold|lacks/i.test(l));
  assert.ok(said.length, `0.8.3 is not said to be unpublished:\n${r.text}`);
});

test('[2344-ef028e] copy-offer.mjs offers a copy crossing the source move only a release the public source holds', () => {
  sources();
  const offer = offerOf({ root: product('0.7.47'), gh: ghCalls(), product: () => 'EXAMPLE' });
  assert.equal(offer.state, 'behind');
  assert.equal(offer.version, '0.8.1');
});

test('[2344-ef028e] copy-offer.mjs offers no release whose tag the public source holds without its artifact', () => {
  sources({ open: aheadBare, releases: ['v0.8.1'] });
  const offer = offerOf({ root: product('0.8.1', PUBLIC_SOURCE), gh: ghCalls(), product: () => 'EXAMPLE' });
  assert.deepEqual(offer, { state: 'current', version: '0.8.1' });
});

test('[2344-ef028e] update-changes.mjs --hop --json selects the same published target as the offer and the updater', () => {
  sources();
  const root = product('0.7.47');
  const r = spawnSync(process.execPath, [path.join(systemRoot(), 'train/update-changes.mjs'), '--hop', '--json', '--root', root], { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).to, '0.8.1');
});

/** Claude's account after the incident's start: the marketplace on the factory's 0.7.47, the product pinned at the public source. */
function pinned(version) {
  const base = fs.mkdtempSync(path.join(dir, 'account-'));
  const home = path.join(base, 'home');
  const account = path.join(home, '.claude');
  const root = path.join(base, 'product');
  const write = (file, value) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value));
  };
  write(path.join(root, '.claude', 'settings.json'), { extraKnownMarketplaces: { [CAT.marketplace]: { source: { source: 'github', repo: PUBLIC_SOURCE, ref: `v${version}` } } }, enabledPlugins: { [CAT.key]: true } });
  let marketplace = { source: 'github', repo: FACTORY_REPO, ref: 'v0.7.47' };
  const known = () => write(path.join(account, 'plugins', 'known_marketplaces.json'), marketplace ? { [CAT.marketplace]: { source: marketplace } } : {});
  known();
  let installed = [{ id: CAT.key, scope: 'user', enabled: true, version: '0.7.47' }];
  const calls = [];
  const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
  const claude = (args) => {
    if (args.join(' ') === 'plugin list --json') return ok(JSON.stringify(installed));
    calls.push(args.join(' '));
    if (args[2] === 'remove') {
      marketplace = null;
      installed = [];
      known();
    } else if (args[2] === 'add') {
      const [repo, ref] = args[3].split('@');
      const bare = repo === FACTORY_REPO ? factoryBare : JSON.parse(fs.readFileSync(STATE, 'utf8')).repos[repo].bare;
      if (!git(bare, 'tag', '-l').split('\n').includes(ref)) return { status: 1, stdout: '', stderr: `Could not find remote branch ${ref}` };
      marketplace = { source: 'github', repo, ref };
      known();
    } else if (args[1] === 'install') installed = [{ id: CAT.key, scope: 'user', enabled: true, version: marketplace.ref.slice(1) }];
    return ok('{}');
  };
  const refresh = () => {
    const said = [];
    const env = { ...process.env, HOME: home, RT_CLAUDE_ACCOUNTS: 'main=~/.claude' };
    delete env.RT_DEPLOYMENT;
    delete env.CLAUDE_CONFIG_DIR;
    const code = refreshMain(['--refresh', '--root', root], { env, claude, say: (l) => said.push(l), waitMs: 5000 });
    return { code, line: said.join('\n') };
  };
  return { refresh, calls };
}

const neverRemoved = (world) => {
  const r = world.refresh();
  assert.deepEqual(world.calls, [], `the marketplace is touched for a tag its repository lacks: ${r.line}`);
  assert.match(r.line, /v0\.8\.3/, r.line);
  assert.ok(r.line.includes(PUBLIC_SOURCE), r.line);
  assert.doesNotMatch(r.line, /put back/i, r.line);
};

test("[2344-ecb6db] plugin-refresh.mjs checks the pinned tag in the marketplace's repository before it removes the marketplace, and says so", () => {
  sources();
  neverRemoved(pinned('0.8.3'));
  const held = pinned('0.8.1');
  const r = held.refresh();
  assert.equal(r.code, 0, r.line);
  assert.ok(held.calls.includes(`plugin marketplace add ${PUBLIC_SOURCE}@v0.8.1`), `a tag the repository holds is still followed: ${r.line}`);
});

test('[2344-021a15] the half-updated case of 2026-12-10: the target in the factory only, the update refuses it and the plugin refresh never runs against the missing tag', async () => {
  sources();
  refusedBeforeAnyPr(await updated({ to: 'v0.8.3' }));
  neverRemoved(pinned('0.8.3'));
});
