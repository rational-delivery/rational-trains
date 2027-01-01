import { PRODUCT_FACTS_ENV, VERSION_LINE_ENV } from '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { loadReleaseFiles } from '../../train/release-files.mjs';
import { changelogSection, whatsNewSection } from '../../train/release-queue.mjs';
import { CLIENT_NOTE, updateRelease } from '../../train/update-release.mjs';
import { compare } from '../../train/versions.mjs';
import { runCommand, trialFolder } from '../../train/update-trial.mjs';
import { cloudTests, MACHINE_AGAIN, releaseQueue, update } from '../../train/update.mjs';
import { copySystem } from './fixtures/product.mjs';
import { branchPr, OWN_PR } from './fixtures/gh-answers.mjs';

const BLANK = fileURLToPath(new URL('fixtures/blank-product', import.meta.url));
const SOURCE = 'example-owner/example-system';
const PRODUCT = 'example-owner/example-product';
const PRODUCT_URL = `https://github.com/${PRODUCT}.git`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-release-412-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
for (const k of ['GIT_AUTHOR', 'GIT_COMMITTER']) Object.assign(process.env, { [`${k}_NAME`]: 't', [`${k}_EMAIL`]: 't@t' });
// The trial's children and its in-process queue read the fixture product's own file, never the lanes' pinned facts.
for (const k of Object.keys({ ...PRODUCT_FACTS_ENV, ...VERSION_LINE_ENV })) delete process.env[k];

const BIN = path.join(dir, 'bin');
fs.mkdirSync(BIN);
fs.writeFileSync(path.join(BIN, 'systemctl'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
fs.writeFileSync(path.join(BIN, 'crontab'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
process.env.PATH = `${BIN}${path.delimiter}${process.env.PATH}`;

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const BREAKING = '- **A setting renamed** (#3): add RT_NEW=1 by hand.';
const ENTRY = { '0.1.0': ['- **First** (#1).'], '0.3.0': ['Breaking:', '', BREAKING, '', '- **A fix** (#5), see acme#9.'], '0.4.0': ['- **Older again** (#6).'] };
const CHANGELOG = (versions) => `# Changelog\n\n${versions.map((v) => `## ${v} — 2026-11-03\n\n${ENTRY[v].join('\n')}\n`).join('\n')}`;

const SYSTEM = copySystem(path.join(dir, 'system'), { tests: false });
git(SYSTEM, 'init', '-q', '-b', 'main');
for (const [i, v] of ['0.1.0', '0.3.0', '0.4.0'].entries()) {
  if (v === '0.4.0') fs.rmSync(path.join(SYSTEM, 'train/update-release.mjs'));
  fs.writeFileSync(path.join(SYSTEM, 'VERSION'), `${v}\n`);
  fs.writeFileSync(path.join(SYSTEM, 'CHANGELOG.md'), CHANGELOG(['0.1.0', '0.3.0', '0.4.0'].slice(0, i + 1).reverse()));
  git(SYSTEM, 'add', '-A');
  git(SYSTEM, 'commit', '-qm', v);
  git(SYSTEM, 'tag', '-a', `v${v}`, '-m', v);
}

const PRODUCT_LINES = ['RT_VERSION_FILE=VERSION', 'RT_VERSION_LINE=1.0', 'RT_VERSION_MANIFEST=none', 'RT_NOTES_CHANGELOG=CHANGELOG.md', 'RT_NOTES_CLIENT=release-notes.md', 'RT_NOTES_GENERATE=none', 'RT_RELEASE_TEXT_CHECK=text-check.mjs', 'RT_STATIC_BASELINES=.rational/baseline'];
const NOTES = '# Changelog\n\n<!-- new entries go directly below this line -->\n\n## 1.0.0.0 — 2026-11-01\n\n- The first release.\n';
const TOLD = '<!--\n  the client notes\n-->\n\n## 1.0.0.0\n\nThe first release.\n';
const TEXT_CHECK = "export const check = (text) => (text.includes('advice') ? [{ term: 'advice', sentence: text, why: 'the fixture forbids it' }] : []);\n";

const ORIGIN = path.join(dir, 'origin.git');
const seed = path.join(dir, 'seed');
fs.cpSync(BLANK, seed, { recursive: true });
fs.appendFileSync(path.join(seed, 'rational-trains.product.conf'), `${PRODUCT_LINES.join('\n')}\n`);
for (const [f, t] of [['VERSION', '1.0.0.0\n'], ['CHANGELOG.md', NOTES], ['release-notes.md', TOLD], ['text-check.mjs', TEXT_CHECK]]) fs.writeFileSync(path.join(seed, f), t);
git(seed, 'init', '-q', '-b', 'main');
const first = spawnSync(process.execPath, [path.join(systemRoot(), 'ci/copy-refresh.mjs'), '--root', seed, '--to', 'v0.1.0', '--source', SOURCE, '--from', SYSTEM], { encoding: 'utf8' });
assert.equal(first.status, 0, first.stderr);
git(seed, 'add', '-A');
git(seed, 'commit', '-qm', 'the product at 1.0.0.0, its copy at 0.1.0');
git(dir, 'init', '-q', '--bare', '-b', 'main', ORIGIN);
git(seed, 'push', '-q', ORIGIN, 'main');

let cases = 0;
const product = ({ conf = [] } = {}) => {
  const base = path.join(dir, `case-${++cases}`);
  const [origin, repo, home, wt] = ['origin.git', 'product', 'home', 'dispatcher'].map((n) => path.join(base, n));
  git(dir, 'clone', '-q', '--bare', ORIGIN, origin);
  git(dir, 'clone', '-q', origin, repo);
  if (conf.length) {
    fs.appendFileSync(path.join(repo, 'rational-trains.product.conf'), `${conf.join('\n')}\n`);
    git(repo, 'commit', '-qam', 'the product file says more');
    git(repo, 'push', '-q', 'origin', 'main');
  }
  git(repo, 'remote', 'set-url', 'origin', PRODUCT_URL);
  git(repo, 'config', `url.${origin}.insteadOf`, PRODUCT_URL);
  fs.writeFileSync(path.join(repo, 'rational-trains.env'), '# this machine runs this deployment\n');
  fs.appendFileSync(path.join(repo, '.git', 'info', 'exclude'), 'rational-trains.env\n');
  fs.mkdirSync(home);
  git(repo, 'worktree', 'add', '-q', '--detach', wt, 'origin/main');
  const env = { ...process.env, HOME: home, DISPATCH_CHECKOUT: repo, DISPATCH_WORKTREE: wt, DISPATCH_CRONTAB: path.join(BIN, 'crontab') };
  for (const k of ['DISPATCH_STATE_DIR', 'RT_DEPLOYMENT']) delete env[k];
  return { base, origin, repo, home, wt, env, trial: path.join(base, trialFolder(repo)) };
};

const github = (p) => {
  const g = { calls: [], merged: false, head: null, title: null, stateFails: false };
  g.merge = () => {
    const tmp = path.join(p.base, `merge-${g.calls.length}`);
    git(dir, 'clone', '-q', p.origin, tmp);
    git(tmp, 'merge', '-q', '--no-ff', '-m', 'Merge', `origin/${g.head}`);
    git(tmp, 'push', '-q', 'origin', 'main');
    g.merged = true;
  };
  const view = (args) => {
    if (args.includes('title')) return `${g.title}\n`;
    if (g.stateFails) throw new Error('HTTP 502: Bad Gateway');
    return g.merged ? 'MERGED\n' : 'OPEN\n';
  };
  g.gh = (args) => {
    g.calls.push(args.slice(0, 2).join(' '));
    const url = args.find((a) => a.startsWith('repos/'));
    if (url === `repos/${SOURCE}/git/matching-refs/tags/v`) return git(SYSTEM, 'tag', '-l', 'v*').split('\n').map((t) => `refs/tags/${t}`).join('\n');
    const at = url && /contents\/CHANGELOG\.md\?ref=(v[\d.]+)$/.exec(url)?.[1];
    if (at) return git(SYSTEM, 'show', `${at}:CHANGELOG.md`);
    if (args[0] === 'pr' && args[1] === 'create') {
      [g.head, g.title, g.body] = ['--head', '--title', '--body'].map((f) => args[args.indexOf(f) + 1]);
      return 'https://github.com/example-owner/example-product/pull/7\n';
    }
    if (args[0] === 'pr' && args[1] === 'merge') return (g.merge(), '');
    if (args[0] === 'pr' && args.includes(OWN_PR)) return branchPr(g);
    if (args[0] === 'pr' && args[1] === 'view') return view(args);
    throw new Error(`gh: unexpected ${args.join(' ')}`);
  };
  return g;
};

const LOWERED = { status: 0, stdout: `${JSON.stringify({ files: [], lines: ['== static baselines, from the cloud run r1: nothing to lower'] })}\n`, stderr: '' };
const stub = (ran) => (cmd, args, options) => {
  ran.push([cmd, ...args].join(' '));
  if (args[0]?.endsWith('train/deployment.mjs')) return { status: 0, stdout: '  ✅ gh logged in\n', stderr: '' };
  if (args[0]?.endsWith('ci/system-smoke.mjs')) return { status: 0, stdout: 'system smoke: ok, 7 checks\n', stderr: '' };
  if (args[0]?.endsWith('train/update-release.mjs') && args.includes('--lower')) return LOWERED;
  return runCommand(cmd, args, options);
};

/** The trial copy's own queue, run in-process: its release files, prefix and version line are the trial's. */
const realQueue = (p, g, { verifyFails = false } = {}) => async ({ worktree, pr }) => {
  assert.equal(git(worktree, 'status', '--porcelain'), '', 'the queue starts on a clean worktree');
  const before = process.env.RT_PRODUCT_ROOT;
  process.env.RT_PRODUCT_ROOT = worktree;
  let stopHint;
  try {
    let releaseCar;
    let PR_HEAD_FIELDS;
    ({ releaseCar, stopHint, PR_HEAD_FIELDS } = await import(pathToFileURL(path.join(worktree, SYSTEM_FOLDER, 'train/release-queue.mjs')).href));
    const sh = (cmd, args) => {
      g.queueCalls.push([cmd, ...args].join(' '));
      if (verifyFails && cmd === 'node' && /prod-verify\.mjs$/.test(args[0])) throw new Error('node exited 1');
      if (cmd === `${SYSTEM_FOLDER}/ci/cloud-test.sh` || (cmd === 'node' && /prod-verify\.mjs$/.test(args[0]))) return '';
      if (cmd !== 'gh') return execFileSync(cmd, args, { cwd: worktree, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      if (args.includes(PR_HEAD_FIELDS)) return JSON.stringify({ headRefName: g.head, headRefOid: git(p.origin, 'rev-parse', `refs/heads/${g.head}`), title: g.title });
      if (args[1] === 'view' && args.includes('headRefName')) return `${g.head}\n`;
      if (args[1] === 'view' && args.includes('headRefOid')) return `${git(p.origin, 'rev-parse', `refs/heads/${g.head}`)}\n`;
      if (args[1] === 'view' && args.includes('mergeCommit')) return `${git(p.origin, 'rev-parse', 'main')}\n`;
      if (args[1] === 'edit') return ((g.title = args[args.indexOf('--title') + 1]), '');
      if (args[1] === 'merge') return (g.merge(), '');
      return g.gh(args);
    };
    const at = (f) => path.resolve(worktree, f);
    await releaseCar({ pr: Number(pr), sh, log: (l) => g.queueLog.push(l), releaseDate: () => '2026-11-04', readFile: (f) => fs.readFileSync(at(f), 'utf8'), writeFile: (f, t) => fs.writeFileSync(at(f), t) });
    return { status: 0 };
  } catch (error) {
    g.queueLog.push(String(error?.message ?? error), ...(stopHint ? [stopHint({ error, pr, target: 'main' })] : []));
    return { status: 1 };
  } finally {
    if (before === undefined) delete process.env.RT_PRODUCT_ROOT;
    else process.env.RT_PRODUCT_ROOT = before;
  }
};

const go = async (p, g, over = {}) => {
  const out = [];
  const ran = [];
  const tested = [];
  g.queueCalls = [];
  g.queueLog = [];
  const tests = ({ worktree }) => (tested.push(worktree), { status: 0 });
  const code = await update({ root: p.repo, gh: g.gh, run: stub(ran), env: p.env, home: p.home, deployment: null, from: SYSTEM, to: 'v0.3.0', log: (l) => out.push(l), tests, queue: realQueue(p, g), ...over });
  return { code, text: out.join('\n'), out, ran, tested };
};

test('#412 --yes releases the update through the trial copy\'s own queue: the next version, both notes, the release run, never a merge of its own', async () => {
  const p = product();
  const g = github(p);
  const r = await go(p, g, { yes: true });
  assert.equal(r.code, 0, `${r.text}\n${g.queueLog.join('\n')}`);
  assert.equal(git(p.origin, 'show', 'main:VERSION'), '1.0.0.1');
  assert.ok(compare('1.0.0.1', git(p.origin, 'show', 'main^1:VERSION')) > 0);
  const entry = changelogSection(git(p.origin, 'show', 'main:CHANGELOG.md'), '1.0.0.1');
  assert.match(entry ?? '', /^## 1\.0\.0\.1 — 2026-11-04\n/);
  assert.ok(entry.includes(`- **0.3.0, breaking** **A setting renamed** (${SOURCE}#3): add RT_NEW=1 by hand.`), entry);
  assert.ok(entry.includes(`- **0.3.0** **A fix** (${SOURCE}#5), see acme#9.`), entry);
  assert.equal(whatsNewSection(git(p.origin, 'show', 'main:release-notes.md'), '1.0.0.1'), `## 1.0.0.1\n\n${CLIENT_NOTE}\n`);
  assert.ok(g.queueCalls.includes(`${SYSTEM_FOLDER}/ci/cloud-test.sh --release release-queue`), g.queueCalls.join('\n'));
  assert.ok(g.queueCalls.some((c) => c.startsWith(`node ${SYSTEM_FOLDER}/quality/prod-verify.mjs --version 1.0.0.1 --pr 7`)), g.queueCalls.join('\n'));
  assert.ok(!g.calls.includes('pr merge'), g.calls.join('\n'));
  assert.equal(r.tested.length, 1);
  assert.ok(!r.ran.some((c) => /cloud-test\.sh|release-queue\.mjs/.test(c)), r.ran.join('\n'));
  assert.ok(g.body.includes("Released as v1.0.0.1 through the product's own queue"), g.body);
  assert.ok(r.out.includes('  PR #7: released through the queue'), r.text);
  assert.equal(git(p.wt, 'rev-parse', 'HEAD'), git(p.origin, 'rev-parse', 'main'));
  assert.equal(fs.existsSync(p.trial), false);
});

// protects: #599 under none the update is no release of the app: main's version and notes stay, and the copy is verified at the merge
test('#599 RT_COPY_UPDATE_RELEASE=none: the update merges through the queue with no version and no notes, every path the copy\'s', async () => {
  const p = product({ conf: ['RT_COPY_UPDATE_RELEASE=none'] });
  const g = github(p);
  const before = git(p.origin, 'rev-parse', 'main');
  const r = await go(p, g, { yes: true });
  assert.equal(r.code, 0, `${r.text}\n${g.queueLog.join('\n')}`);
  for (const f of ['VERSION', 'CHANGELOG.md', 'release-notes.md']) assert.equal(git(p.origin, 'show', `main:${f}`), git(p.origin, 'show', `${before}:${f}`), f);
  const changed = git(p.origin, 'diff', '--name-only', `${before}..main`).split('\n');
  assert.deepEqual(changed.filter((f) => !f.startsWith(`${SYSTEM_FOLDER}/`) && f !== 'rational-trains.copy' && !f.startsWith('.claude/skills/')), []);
  const skills = changed.filter((f) => f.startsWith('.claude/skills/'));
  assert.ok(skills.includes('.claude/skills/rt-setup/SKILL.md'), `#755 the skills ride the copy update: ${changed.join(', ')}`);
  for (const f of skills) assert.equal(git(p.origin, 'show', `main:${f}`), git(p.origin, 'show', `main:${SYSTEM_FOLDER}/skills/${f.slice('.claude/skills/'.length)}`), f);
  assert.equal(git(p.origin, 'show', `main:${SYSTEM_FOLDER}/VERSION`), '0.3.0');
  const sha = git(p.origin, 'rev-parse', 'main');
  assert.ok(g.queueCalls.includes(`node ${SYSTEM_FOLDER}/quality/prod-verify.mjs --copy-update 0.3.0 --sha ${sha} --pr 7`), g.queueCalls.join('\n'));
  assert.ok(!g.queueCalls.some((c) => c.includes('--version') || c.startsWith('gh pr edit')), g.queueCalls.join('\n'));
  assert.ok(g.queueCalls.includes(`${SYSTEM_FOLDER}/ci/cloud-test.sh --release release-queue`), g.queueCalls.join('\n'));
  assert.ok(!g.calls.includes('pr merge'), g.calls.join('\n'));
  assert.ok(g.body.includes("Merged through the product's own queue"), g.body);
  assert.ok(r.out.includes('  the release: none, a copy update, not a release of the app (RT_COPY_UPDATE_RELEASE=none): no version and no notes'), r.text);
  assert.equal(fs.existsSync(p.trial), false);
});

// protects: #599 a version-less merge into main is exactly a copy update: one product file and the queue refuses it, naming the file
test('#599 the same PR with one product file added is refused by the queue, naming the file; nothing merged', async () => {
  const p = product({ conf: ['RT_COPY_UPDATE_RELEASE=none'] });
  const g = github(p);
  const queue = async (o) => {
    fs.writeFileSync(path.join(o.worktree, 'feature.js'), 'export const sneaked = true;\n');
    git(o.worktree, 'add', 'feature.js');
    git(o.worktree, 'commit', '-qm', 'a product file');
    git(o.worktree, 'push', '-q', 'origin', g.head);
    return realQueue(p, g)(o);
  };
  const r = await go(p, g, { yes: true, queue });
  assert.equal(r.code, 1, r.text);
  assert.equal(g.merged, false);
  assert.ok(g.queueLog.some((l) => /only a copy update \(RT_COPY_UPDATE_RELEASE=none\), and this PR changes 1 file\(s\) outside the copy: feature\.js/.test(l)), g.queueLog.join('\n'));
  assert.equal(git(p.origin, 'show', `main:${SYSTEM_FOLDER}/VERSION`), '0.1.0');
});

// protects: #599 a merged copy update whose verify failed leaves the copy's own command, never prod-verify --version
test('#599 a copy update the queue merged, then failed, leaves the copy verification at its merge commit', async () => {
  const p = product({ conf: ['RT_COPY_UPDATE_RELEASE=none'] });
  const g = github(p);
  const merged = { ...g, gh: (args) => (args[1] === 'view' && args.includes('mergeCommit') ? `${git(p.origin, 'rev-parse', 'main')}\n` : g.gh(args)) };
  const r = await go(p, merged, { yes: true, queue: () => (g.merge(), { status: 1 }) });
  assert.equal(r.code, 1, r.text);
  assert.ok(r.out.includes(`  GH_REPO=${PRODUCT} node ${SYSTEM_FOLDER}/quality/prod-verify.mjs --copy-update 0.3.0 --sha ${git(p.origin, 'rev-parse', 'main')} --pr 7`), r.text);
});

// protects: #599 the queue's own stop line after a merged copy update names the copy's verification, never --version <v>
test('#599 a copy verification that fails after the merge: the queue names prod-verify --copy-update at the merge commit', async () => {
  const p = product({ conf: ['RT_COPY_UPDATE_RELEASE=none'] });
  const g = github(p);
  const r = await go(p, g, { yes: true, queue: realQueue(p, g, { verifyFails: true }) });
  assert.equal(r.code, 1, r.text);
  assert.equal(g.merged, true);
  const hint = g.queueLog.find((l) => l.startsWith('The PR **is merged**')) ?? g.queueLog.join('\n');
  assert.ok(hint.includes(`--copy-update 0.3.0 --sha ${git(p.origin, 'rev-parse', 'main')} --pr 7`), hint);
  assert.ok(!hint.includes('--version'), hint);
});

test('#412 a queue that stops leaves the PR open and the trial kept, exit 1, with the queue\'s command left', async () => {
  const p = product();
  const g = github(p);
  const r = await go(p, g, { yes: true, queue: () => ({ status: 1 }) });
  assert.equal(r.code, 1, r.text);
  assert.equal(g.merged, false);
  assert.ok(fs.existsSync(p.trial));
  const fix = r.text.indexOf(`  fix what the queue's "release stopped at" line names on rational-trains/v`);
  assert.ok(fix >= 0 && fix < r.text.lastIndexOf('release-queue.mjs --pr 7'), r.text);
  assert.ok(r.out.includes(`  cd ${p.trial} && GH_REPO=${PRODUCT} node ${SYSTEM_FOLDER}/train/release-queue.mjs --pr 7`), r.text);
  assert.ok(r.out.includes(`  after it merges: cd ${p.repo} && ${MACHINE_AGAIN}`), r.text);
});

test('#412 a queue that merges, then fails, still runs the machine step and leaves prod-verify, never the queue; an unreadable state names the PR', async () => {
  const p = product();
  const g = github(p);
  const r = await go(p, g, { yes: true, queue: () => (g.merge(), { status: 1 }) });
  assert.equal(r.code, 1, r.text);
  assert.ok(r.out.includes(`  GH_REPO=${PRODUCT} node ${SYSTEM_FOLDER}/quality/prod-verify.mjs --version 1.0.0.1 --pr 7`), r.text);
  assert.ok(r.out.includes('  do not run the queue again: the PR is merged'), r.text);
  assert.ok(!r.text.includes('release-queue.mjs --pr'), r.text);
  assert.equal(git(p.wt, 'rev-parse', 'HEAD'), git(p.origin, 'rev-parse', 'main'));
  assert.equal(fs.existsSync(p.trial), false);

  const re = product();
  const f = github(re);
  const renumbered = await go(re, f, { yes: true, queue: () => (f.merge(), (f.title = `v1.0.0.2 ${f.title}`), { status: 1 }) });
  assert.ok(renumbered.out.includes(`  GH_REPO=${PRODUCT} node ${SYSTEM_FOLDER}/quality/prod-verify.mjs --version 1.0.0.2 --pr 7`), renumbered.text);

  const q = product();
  const h = github(q);
  const lost = await go(q, h, { yes: true, queue: () => ((h.stateFails = true), { status: 1 }) });
  assert.equal(lost.code, 1, lost.text);
  assert.match(lost.text, /look at PR #7 before anything else \(https:\/\/github\.com\/example-owner\/example-product\/pull\/7\): do not run the queue again/);
  assert.ok(!lost.text.includes('release-queue.mjs --pr'), lost.text);
  assert.ok(fs.existsSync(q.trial));
});

test('#412 --check names the version the update would take and changes nothing; no --yes asks, then leaves the queue\'s command', async () => {
  const p = product();
  const g = github(p);
  const check = await go(p, g, { check: true });
  assert.equal(check.code, 0, check.text);
  assert.ok(check.out.includes('  the release: v1.0.0.1 (VERSION, CHANGELOG.md, release-notes.md), through your queue'), check.text);
  assert.equal(fs.existsSync(p.trial), false);
  const asked = [];
  const r = await go(p, g, { ask: async (q) => (asked.push(q), false) });
  assert.equal(r.code, 0, r.text);
  assert.deepEqual(asked, ['Release PR #7 through the queue now? [y/N] ']);
  assert.ok(r.out.includes(`  cd ${p.trial} && GH_REPO=${PRODUCT} node ${SYSTEM_FOLDER}/train/release-queue.mjs --pr 7`), r.text);
  assert.equal(git(p.trial, 'status', '--porcelain'), '');
  assert.equal(g.queueCalls.length, 0);
});

test('#412 a target copy with no release step (a downgrade) leaves its PR open, never merged', async () => {
  const p = product();
  const g = github(p);
  const r = await go(p, g, { yes: true, to: 'v0.4.0' });
  assert.equal(r.code, 0, r.text);
  assert.ok(!g.calls.includes('pr merge'), g.calls.join('\n'));
  assert.equal(g.merged, false);
  assert.match(r.text, /PR #7: left open: the new copy has no train\/update-release\.mjs/);
});

test("#500 the update's cloud run and queue take the product's repository as GH_REPO, whatever the session's; its title read names it", async () => {
  const FOREIGN = 'someone-else/another-repo';
  const before = process.env.GH_REPO;
  process.env.GH_REPO = FOREIGN;
  try {
    const p = product();
    const g = github(p);
    const seen = [];
    const children = [];
    const tests = (o) => (children.push(['tests', o.repo]), { status: 0 });
    const queue = (o) => (children.push(['queue', o.repo]), g.merge(), (g.title = `v1.0.0.2 ${g.title}`), { status: 1 });
    const r = await go(p, { ...g, gh: (args) => (seen.push(args), g.gh(args)) }, { yes: true, env: { ...p.env, GH_REPO: FOREIGN }, tests, queue });
    assert.equal(r.code, 1, r.text);
    assert.deepEqual(children, [['tests', PRODUCT], ['queue', PRODUCT]]);
    assert.ok(r.out.includes(`  GH_REPO=${PRODUCT} node ${SYSTEM_FOLDER}/quality/prod-verify.mjs --version 1.0.0.2 --pr 7`), r.text);
    const pr = seen.filter((a) => a[0] === 'pr');
    assert.ok(pr.some((a) => a.includes('title')), pr.join('\n'));
    for (const a of pr) assert.deepEqual(a.flatMap((x, i) => (['-R', '--repo'].includes(x) ? [a[i + 1]] : [])), [PRODUCT], a.join(' '));
    const spawned = [];
    const spawn = (cmd, args, options) => (spawned.push([options.env.GH_REPO, options.env.RT_PRODUCT_ROOT]), { status: 0 });
    releaseQueue({ worktree: p.trial, pr: '7', repo: PRODUCT }, spawn);
    cloudTests({ worktree: p.trial, pr: '7', repo: PRODUCT }, spawn);
    assert.deepEqual(spawned, [[PRODUCT, p.trial], [PRODUCT, p.trial]]);
  } finally {
    if (before === undefined) delete process.env.GH_REPO;
    else process.env.GH_REPO = before;
  }
});

// protects: an update merged on GitHub but not pulled here is never released a second time
test('#508 a checkout on 0.1.0 whose origin/main is already on the target 0.3.0 releases nothing: no release step, no PR, the trial gone', async () => {
  const p = product();
  const ahead = path.join(p.base, 'ahead');
  git(dir, 'clone', '-q', p.origin, ahead);
  const laid = spawnSync(process.execPath, [path.join(systemRoot(), 'ci/copy-refresh.mjs'), '--root', ahead, '--to', 'v0.3.0', '--source', SOURCE, '--from', SYSTEM], { encoding: 'utf8' });
  assert.equal(laid.status, 0, laid.stderr);
  git(ahead, 'add', '-A');
  git(ahead, 'commit', '-qm', 'the copy at 0.3.0');
  git(ahead, 'push', '-q', 'origin', 'main');
  const mainBefore = git(p.origin, 'rev-parse', 'main');
  const g = github(p);
  const r = await go(p, g, { yes: true });
  assert.equal(r.code, 0, r.text);
  assert.ok(r.out.includes('already on 0.3.0 on origin/main: pull main'), r.text);
  assert.ok(!r.ran.some((c) => c.includes('train/update-release.mjs')), r.ran.join('\n'));
  assert.ok(!g.calls.includes('pr create'), g.calls.join('\n'));
  assert.deepEqual(r.tested, []);
  assert.equal(fs.existsSync(p.trial), false);
  assert.equal(git(p.repo, 'branch', '--list', `${SYSTEM_FOLDER}/v0.3.0`), '');
  assert.equal(git(p.origin, 'rev-parse', 'main'), mainBefore);
  assert.equal(git(p.origin, 'branch', '--list', `${SYSTEM_FOLDER}/*`), '');
});

test('#412 a word the product forbids in the client note refuses before any write', async () => {
  const release = loadReleaseFiles({ fact: (key) => ({ versionFile: 'VERSION', versionManifest: 'none', notesChangelog: 'CHANGELOG.md', notesClient: 'release-notes.md', notesGenerate: 'none' })[key] ?? null });
  const writes = [];
  const bans = (text) => (text.includes('tools') ? [{ term: 'tools', sentence: text, why: 'the fixture forbids it' }] : []);
  const o = { from: '0.1.0', to: '0.3.0', source: SOURCE, root: seed, release, line: [1, 0], changelog: path.join(SYSTEM, 'CHANGELOG.md'), writeFile: (f) => writes.push(f) };
  await assert.rejects(updateRelease({ ...o, textCheck: { check: bans, by: 'text-check.mjs' } }), /the client note uses words text-check\.mjs forbids \("tools": the fixture forbids it\): nothing was written/);
  assert.deepEqual(writes, []);
  const r = await updateRelease({ ...o, textCheck: { check: () => [], by: 'text-check.mjs' } });
  assert.deepEqual([r.version, writes.map((f) => path.relative(seed, f))], ['1.0.0.1', ['VERSION', 'CHANGELOG.md', 'release-notes.md']]);
});
