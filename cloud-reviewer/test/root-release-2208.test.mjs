import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { OWN_PRODUCT_CONF } from '../../move/rehearse.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { checkDeployment, MARK } from '../../train/deployment.mjs';
import { loadReleaseFiles, ORCA_MANIFEST, orcaVersion } from '../../train/release-files.mjs';
import { announcement, releaseCar, retitle, stopHint, PR_HEAD_FIELDS } from '../../train/release-queue.mjs';
import { tagName, tagRelease } from '../../train/release-tag.mjs';
import { publishReleases } from '../../train/queue-artifacts.mjs';
import { releasePlan, rootPlan, trainRelease } from '../../train/train-release.mjs';
import { migrateProductFile } from '../../train/update-migrate.mjs';
import { display, isTrainLine, manifestOf, next, NO_LINE, releaseVersion, SYSTEM_LINE, trainLine, writeVersion, written } from '../../train/versions.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';
import { trackerAnswer } from '../../ci/test/fixtures/tracker-gh.mjs';

// The root's product file says none; set before any version is read, since the line is read once per process.
process.env.RT_VERSION_LINE = 'none';

const VERSIONS = fileURLToPath(new URL('../../train/versions.mjs', import.meta.url));
const PLUGIN = (v) => `{\n  "name": "rational-trains",\n  "version": "${v}",\n  "description": "d"\n}\n`;
const CHANGELOG = '# Rational Trains changelog\n\n<!-- new entries go directly below this line -->\n\n## 0.7.4 — 2026-10-31\n\n- before\n';
const NO_BASELINES = () => ({ run: 'stand-in', lowered: [], files: [], didNotRun: [], above: [], invalid: [] });

const tmp = (prefix) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));

const CONF = tmp('rt-2208-conf-');
after(() => fs.rmSync(CONF, { recursive: true, force: true }));
fs.writeFileSync(path.join(CONF, 'rational-trains.product.conf'), OWN_PRODUCT_CONF);
const OWN = loadSettings({ env: {}, root: null, localDir: null, repoRoot: CONF });
const ROOT_RELEASE = loadReleaseFiles({ fact: (key) => OWN.get(key) ?? null });

/** The system's own repository: its files at the root, main at `main`, a train branch with the cars' notes. */
function rootRepo(notes, branch = 'train/0.7.5', main = '0.7.4', base = {}) {
  const dir = tmp('rt-2208-repo-');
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
  w('VERSION', `${main}\n`);
  w('.claude-plugin/plugin.json', PLUGIN(main));
  w('CHANGELOG.md', CHANGELOG.replace('0.7.4', main));
  w('changelog.d/README.md', 'fragments\n');
  for (const [f, t] of Object.entries(base)) w(f, t);
  g('add', '-A');
  g('commit', '-qm', 'base');
  g('remote', 'add', 'origin', path.join(dir, 'origin.git'));
  g('push', '-q', 'origin', 'main');
  g('checkout', '-qb', branch);
  for (const [f, t] of Object.entries(notes)) w(f, t);
  g('add', '-A');
  g('commit', '-qm', 'cars');
  g('push', '-q', 'origin', branch);
  return { dir, work, g, read: (f) => fs.readFileSync(path.join(work, f), 'utf8') };
}

/** @param {ReturnType<typeof rootRepo>} r @param {string} head the train issue's head lines */
function release(r, head, extra = {}) {
  const calls = [];
  const lines = [];
  const sh = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'gh') return args[1] === 'list' ? '[]' : 'https://github.com/o/r/pull/900\n';
    return execFileSync(cmd, args, { cwd: r.work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  };
  const body = `**Short name:** Root\n${head}\n\n| # | car |\n|---|---|\n| 1 | #613: x |\n| 2 | #614: y |\n`;
  const cwd = process.cwd();
  process.chdir(r.work);
  try {
    const out = trainRelease({ train: 2210, sh, lowerImpl: NO_BASELINES, readTrainImpl: () => ({ title: 'Autopilot train: Root', body, cars: [613, 614] }), today: () => '2026-11-01', log: (l) => lines.push(l), release: ROOT_RELEASE, prefix: '', hopNotes: ['0.7.5', '0.8.7.1'].map((version) => ({ version, match: 'A renamed setting', id: 'x', kind: 'new' })), ...extra });
    return { out, calls, lines };
  } finally {
    process.chdir(cwd);
  }
}

const NOTES = {
  'changelog.d/613.md': '**Change:** feature\n\n- **Statuses** (#613).\n',
  'changelog.d/614.md': '**Change:** breaking\n\n- **A renamed setting** (#614).\n',
};

test("the new repository's own product file: the root's release files, and every product-file check of the deployment passes", async () => {
  const conf = `${OWN_PRODUCT_CONF}RT_AUTOPILOT_DECIDED=full 2026-12-01\nRT_TEST_ONE=none\n`;
  assert.equal(trainLine((k) => OWN.get(k)), SYSTEM_LINE);
  assert.deepEqual({ ...ROOT_RELEASE }, { version: 'VERSION', manifest: '.claude-plugin/plugin.json', changelog: 'CHANGELOG.md', client: null, generate: null, generated: null, list: ['VERSION', '.claude-plugin/plugin.json', 'CHANGELOG.md'] });
  for (const deployment of [null, 'rt']) {
    const dir = tmp('rt-2208-deploy-');
    try {
      const checkout = path.join(dir, 'checkout');
      fs.mkdirSync(path.join(checkout, '.git'), { recursive: true });
      fs.writeFileSync(path.join(checkout, 'rational-trains.product.conf'), conf);
      if (deployment) fs.writeFileSync(path.join(checkout, 'rational-trains.env'), `RT_DEPLOYMENT=${deployment}\n`);
      const refuse = () => {
        throw new Error('not asked here');
      };
      const io = { env: { HOME: dir }, root: checkout, home: dir, codeRoot: checkout, probes: { metadata: () => null, gcloud: () => null, gitRemote: () => null }, logins: { gh: () => null, gcloud: () => null }, gh: refuse, run: (/** @type {string} */ file, /** @type {string[]} */ args) => (file !== 'git' ? null : args[2] === 'show' ? conf : args[2] === 'rev-parse' ? 'c0ffee\n' : ''), query: async () => refuse(), secret: refuse, httpStatus: async () => 0 };
      const { lines } = await checkDeployment(io);
      const at = lines.indexOf("The product's file");
      assert.ok(at > 0, lines.join('\n'));
      const rest = lines.slice(at + 1);
      const group = rest.slice(0, rest.findIndex((l) => !l.startsWith('  ')));
      assert.equal(group.length, 11, group.join('\n'));
      // The made-up checkout holds no analyser and no script, so its classes are unmapped (#2589) and its checks off (#2602).
      for (const line of group) assert.ok(line.startsWith(`  ${/the analysis classes|the checks off/.test(line) ? MARK.warn : MARK.ok} `), `${deployment ?? 'first'}: ${line}`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('no train line: three parts, a train the next third, the minor on its own word', () => {
  assert.equal(trainLine(), SYSTEM_LINE);
  assert.equal(isTrainLine('0.7.5'), false);
  assert.equal(display('0.7.5'), '0.7.5');
  assert.deepEqual(next('0.7.4', { kind: 'train' }), [0, 7, 5, 0]);
  assert.deepEqual(next('0.7.4', { kind: 'manual' }), [0, 7, 4, 1]);
  assert.deepEqual(next('0.7.4', { kind: 'train', phase: 8 }), [0, 8, 0, 0]);
  assert.throws(() => next('0.7.4', { kind: 'train', phase: 6 }), /phase 6 is behind/);
  assert.equal(written('0.7.5.0'), '0.7.5');
  assert.equal(written('0.5.42.0', [0, 5]), '0.5.42.0', "a train line's version keeps its four parts");
  for (const [car, main, want] of [['0.7.5', '0.7.4', '0.7.5'], ['0.7.5', '0.7.5', '0.7.6'], ['0.8.0', '0.7.4', '0.8.0'], ['0.7.5', '0.8.0', '0.8.1']]) assert.equal(written(releaseVersion(car, main)), want, `${car} onto ${main}`);
  assert.equal(retitle('v0.7.5 train: Root (#2210)', '0.7.6.0'), 'v0.7.6 train: Root (#2210)');
  assert.match(announcement({ pr: 900, version: '0.7.5.0', targetBranch: 'main', targetSha: 'a'.repeat(40), files: [] }), /as v0\.7\.5; main is now a{40}\. Next free version: 0\.7\.5\.1 \(a manual release\), 0\.7\.6 \(the next train\)\./);
  assert.match(stopHint({ error: { merged: true, version: '0.7.5.0' }, pr: 900, target: 'main' }), /is merged\*\* as v0\.7\.5; .*--version 0\.7\.5 --pr 900/);
  const cli = (...args) => execFileSync(process.execPath, [VERSIONS, 'next', ...args], { encoding: 'utf8', env: { ...process.env, RT_VERSION_LINE: 'none' } });
  assert.deepEqual([cli('--train', '--from', '0.7.4'), cli('--manual', '--from', '0.7.4'), cli('--train', '--phase', '8', '--from', '0.7.4')], ['0.7.5\n', '0.7.4.1\n', '0.8.0\n']);
});

test("at the root: one version, the next patch, one entry, the manifest's version, no client notes, the tag v<version>", () => {
  const r = rootRepo(NOTES);
  try {
    const { out, calls, lines } = release(r, '**Version:** 0.7.5');
    assert.equal(out.version, '0.7.5');
    assert.equal(r.read('VERSION'), '0.7.5\n');
    assert.equal(r.read('.claude-plugin/plugin.json'), PLUGIN('0.7.5'));
    assert.equal(r.read('CHANGELOG.md'), CHANGELOG.replace('-->\n', '-->\n\n## 0.7.5 — 2026-11-01\n\nBreaking:\n\n- **A renamed setting** (#614).\n\n- **Statuses** (#613).\n'));
    assert.deepEqual(fs.readdirSync(path.join(r.work, 'changelog.d')), ['README.md']);
    assert.deepEqual(r.g('ls-files').trim().split('\n').sort(), ['.claude-plugin/plugin.json', 'CHANGELOG.md', 'VERSION', 'changelog.d/README.md']);
    assert.equal(r.g('status', '--porcelain'), '');
    assert.equal(r.g('log', '-1', '--format=%s').trim(), 'v0.7.5 release: train #2210, Root');
    assert.equal(r.g('rev-parse', 'HEAD').trim(), r.g('rev-parse', 'origin/train/0.7.5').trim());
    assert.ok(lines.some((l) => /^== v0\.7\.5: 2 fragment\(s\) \(613\.md, 614\.md\), then removed; one side: the system is the repository; no client notes/.test(l)), lines.join('\n'));
    const pr = calls.find((c) => c[0] === 'gh');
    assert.equal(pr[pr.indexOf('--title') + 1], 'v0.7.5 train: Root (#2210)');
    assert.match(pr.at(-1), /The release queue tags the merge `v0\.7\.5`\./);
    assert.doesNotMatch(pr.at(-1), /Rational Trains is released with it|What's new/);
    assert.equal(calls.some((c) => c[0] === 'git' && c[1] === 'tag'), false, 'the queue tags, at the merge');
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

// protects: [2075-31a6bb] the system's own product file never takes an update's settings from its release, dry or not
test("[2075-31a6bb] a root release leaves the branch's own product file as it is and says so, the update's migration never asked", () => {
  const CONF = 'rational-trains.product.conf';
  const r = rootRepo({ ...NOTES, [CONF]: 'RT_VERSION_LINE=none\n' });
  const entry = (version, name) => ({ version, settings: { renamed: [], removed: [], kept: [[name, 'what-unset-read']] }, machine: [] });
  const asked = [];
  const productMigration = (o) => (asked.push(o), migrateProductFile({ ...o, root: r.work, env: { HOME: r.dir }, list: [entry('0.7.4', 'RT_EXAMPLE_PAST'), entry('0.7.5', 'RT_EXAMPLE_KEPT')] }));
  const said = (lines) => assert.ok(lines.includes(`== ${CONF}: left as it is: the system's own repository, whose deployment sets an update's settings itself (#2075)`), lines.join('\n'));
  try {
    const dry = release(r, '**Version:** 0.7.5', { dryRun: true, productMigration });
    said(dry.lines);
    assert.equal(r.g('status', '--porcelain'), '', 'a dry run writes nothing');
    said(release(r, '**Version:** 0.7.5', { productMigration }).lines);
    assert.equal(r.g('show', `HEAD:${CONF}`), 'RT_VERSION_LINE=none\n');
    assert.doesNotMatch(r.g('show', '--name-only', '--format=', 'HEAD'), /rational-trains\.product\.conf/);
    assert.deepEqual(asked, []);
    assert.equal(r.g('log', '-1', '--format=%s').trim(), 'v0.7.5 release: train #2210, Root');
    assert.equal(r.g('status', '--porcelain'), '');
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

test('at the root the Version line must name the next patch, and the product numbering flags are refused', () => {
  const plan = (body, o = {}) => rootPlan({ train: 2210, body, mainVersion: '0.7.4', ...o });
  assert.deepEqual(plan('**Version:** 0.7.5'), { version: '0.7.5', kind: 'train', note: null });
  assert.equal(plan('**Kind:** cart\n**Version:** 0.7.5').version, '0.7.5', 'a cart takes the next patch too');
  assert.equal(plan('**Version:** 0.8.0', { bump: 'minor' }).version, '0.8.0');
  assert.equal(plan('', { bump: 'major' }).version, '1.0.0');
  assert.match(plan('').note, /released as 0\.7\.5, the system's next after main's 0\.7\.4/);
  assert.throws(() => plan('**Version:** 0.7.6'), /says 0\.7\.6, but the system's next release after main's 0\.7\.4 is 0\.7\.5: fix the Version line/);
  assert.throws(() => plan('**Version:** 0.7.5', { bump: 'minor' }), /is 0\.8\.0 \(--system-bump minor\)/);
  assert.throws(() => plan('**Version:** 0.7.5.1'), /fourth digit is never bumped/);
  for (const o of [{ manual: true }, { phase: 8 }]) assert.throws(() => plan('', o), /numbers a product beside the system: .*the minor or major moves with --system-bump/);
  const kindless = rootRepo({ 'changelog.d/613.md': '- **No kind** (#613).\n' });
  try {
    for (const dryRun of [true, false]) assert.throws(() => release(kindless, '**Version:** 0.7.5', { dryRun }), /changelog\.d\/613\.md opens with no kind/);
    assert.equal(kindless.g('status', '--porcelain'), '');
    assert.equal(kindless.read('VERSION'), '0.7.4\n');
  } finally {
    fs.rmSync(kindless.dir, { recursive: true, force: true });
  }
});

function rootQueue(r, extra = {}, { branch = 'train/0.7.5', title = 'v0.7.5 train: Root (#2210)' } = {}) {
  const calls = [];
  const lines = [];
  const pushes = [];
  let merged = '';
  const g = (...a) => execFileSync('git', a, { cwd: r.work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const sh = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === `${systemPrefix()}ci/cloud-test.sh` || cmd === 'node') return '';
    if (cmd === 'gh') {
      if (args.includes(PR_HEAD_FIELDS)) return JSON.stringify({ headRefName: branch, headRefOid: g('rev-parse', 'HEAD').trim(), title });
      if (args[1] === 'merge') {
        merged = g('rev-parse', 'HEAD').trim();
        g('push', '-q', 'origin', `${merged}:refs/heads/main`);
        return '';
      }
      if (args[1] === 'view' && args.includes('title')) return `${title}\n`;
      if (args[1] === 'view' && args.includes('state')) return 'MERGED\n';
      if (args[1] === 'view' && args.includes('headRefName')) return `${branch}\n`;
      if (args[1] === 'view' && args.includes('headRefOid')) return `${g('rev-parse', 'HEAD').trim()}\n`;
      if (args[1] === 'view' && args.includes('mergeCommit')) return `${merged}\n`;
      return trackerAnswer(args) ?? '';
    }
    if (cmd === 'git' && args[0] === 'push') return '';
    return g(...args);
  };
  const git = (a) => (a[0] === 'push' ? (pushes.push(a), '') : g(...a));
  const run = async (dryRun) => {
    const cwd = process.cwd();
    process.chdir(r.work);
    try {
      return await releaseCar({ pr: 900, target: 'main', train: 2210, dryRun, releaseDate: () => '2026-11-01', sh, log: (l) => lines.push(l), release: ROOT_RELEASE, tag: (o) => tagRelease({ ...o, git, prefix: '' }), ...extra });
    } finally {
      process.chdir(cwd);
    }
  };
  return { calls, lines, pushes, g, run, merged: () => merged };
}

const MARKETPLACE = `${JSON.stringify({ name: 'rational-trains', plugins: [{ name: 'rational-trains', source: './' }] })}\n`;
const RELEASED = { 'VERSION': '0.7.5\n', '.claude-plugin/plugin.json': PLUGIN('0.7.5'), 'CHANGELOG.md': CHANGELOG.replace('-->\n', '-->\n\n## 0.7.5 — 2026-11-01\n\n- **Statuses** (#613).\n') };

/** Tags v0.7.2 to v0.7.4, each on a commit of its own whose tree is a release of that VERSION. @param {ReturnType<typeof rootRepo>} r */
function earlierTags(r) {
  r.g('checkout', '-qb', 'earlier', 'main');
  for (const v of ['0.7.2', '0.7.3', '0.7.4']) {
    fs.writeFileSync(path.join(r.work, 'VERSION'), `${v}\n`);
    fs.mkdirSync(path.join(r.work, '.claude-plugin'), { recursive: true });
    fs.writeFileSync(path.join(r.work, '.claude-plugin/marketplace.json'), MARKETPLACE);
    r.g('add', '-A');
    r.g('commit', '-qm', v);
    r.g('tag', '-a', `v${v}`, '-m', v);
  }
  r.g('checkout', '-q', 'train/0.7.5');
  r.g('branch', '-qD', 'earlier');
}

/** @param {string} store one folder per release @param {{ fails?: string[] }} [o] the verbs that answer an error */
function fakeReleases(store, { fails = [] } = {}) {
  fs.mkdirSync(store, { recursive: true });
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    const [, verb, tag] = args;
    if (args[0] === 'api') return { status: 0, stdout: 'o/r', stderr: '' };
    if (fails.includes(verb)) return { status: 1, stdout: '', stderr: `HTTP 502: ${verb} is down\n` };
    const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
    const at = path.join(store, tag ?? '');
    if (verb === 'list') return ok(JSON.stringify(fs.readdirSync(store).map((tagName) => ({ tagName, isDraft: false }))));
    if (verb === 'create') {
      fs.mkdirSync(at);
      for (const file of args.filter((a) => path.isAbsolute(a))) fs.copyFileSync(file, path.join(at, path.basename(file)));
      return ok();
    }
    if (!fs.existsSync(at)) return { status: 1, stdout: '', stderr: 'release not found\n' };
    if (verb === 'view') return ok(JSON.stringify({ isDraft: false, isImmutable: true, assets: fs.readdirSync(at).map((name) => ({ name })) }));
    for (const name of fs.readdirSync(at)) fs.copyFileSync(path.join(at, name), path.join(args[args.indexOf('--dir') + 1], name));
    return ok();
  };
  return Object.assign(gh, { calls, created: () => calls.filter((c) => c[1] === 'create').map((c) => c[2]) });
}

test('the queue takes the root release into main with its three parts and tags it v<version>', async () => {
  const r = rootRepo(RELEASED);
  try {
    const { calls, lines, pushes, g, run, merged } = rootQueue(r);
    await run(true);
    assert.ok(lines.some((l) => /^== dry run: would push \w{8}, merge PR #900 into main as v0\.7\.5$/.test(l)), lines.join('\n'));
    await run(false);
    assert.equal(g('show', 'HEAD:VERSION'), '0.7.5\n');
    assert.equal(g('show', 'HEAD:.claude-plugin/plugin.json'), PLUGIN('0.7.5'));
    assert.equal(g('show', 'HEAD:CHANGELOG.md').match(/^## 0\.7\.5 — /gm)?.length, 1);
    assert.deepEqual(calls.find((c) => c[0] === 'gh' && c[2] === 'edit').slice(-2), ['--title', 'v0.7.5 train: Root (#2210)']);
    assert.deepEqual(calls.find((c) => c[0] === 'node').slice(2, 4), ['--version', '0.7.5']);
    assert.equal(g('rev-parse', 'v0.7.5^{commit}').trim(), merged());
    assert.deepEqual(pushes, [['push', 'origin', 'refs/tags/v0.7.5']]);
    assert.ok(lines.some((l) => /^Release announcement: PR #900 merged into main as v0\.7\.5; .*Next free version: 0\.7\.5\.1 \(a manual release\), 0\.7\.6 \(the next train\)\./.test(l)), lines.join('\n'));
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

// protects: [2548-76935e] the cart's number cut to three parts at any step of its release, in a file, the branch, the tag or the next train's number
test('a cart on 0.8.7.1 is released as 0.8.7.1 from train/0.8.7.1, through the train release and the queue; the train after it is 0.8.8', async () => {
  const r = rootRepo(NOTES, 'train/0.8.7.1', '0.8.7');
  try {
    const head = '**Kind:** cart\n**Version:** 0.8.7.1. The number first.';
    assert.equal(release(r, head, { dryRun: true }).out.version, '0.8.7.1');
    const { out, calls } = release(r, head);
    assert.deepEqual([out.version, out.kind, out.branch, out.title], ['0.8.7.1', 'manual', 'train/0.8.7.1', 'v0.8.7.1 cart: Root (#2210)']);
    assert.match(calls.find((c) => c[0] === 'gh').at(-1), /The release queue tags the merge `v0\.8\.7\.1`\./);
    const again = release(r, head);
    assert.ok(again.lines.some((l) => /release commit \w{8} is on train\/0\.8\.7\.1, and no note was merged since/.test(l)), again.lines.join('\n'));
    const q = rootQueue(r, {}, { branch: 'train/0.8.7.1', title: out.title });
    await q.run(false);
    const at = (f) => q.g('show', `v0.8.7.1:${f}`);
    assert.deepEqual([at('VERSION'), at('.claude-plugin/plugin.json')], ['0.8.7.1\n', PLUGIN('0.8.7.1')]);
    assert.match(at('CHANGELOG.md'), /directly below this line -->\n\n## 0\.8\.7\.1 — 2026-11-01\n[\s\S]*\n## 0\.8\.7 — /);
    assert.deepEqual([q.g('rev-parse', 'v0.8.7.1^{commit}').trim(), q.pushes], [q.merged(), [['push', 'origin', 'refs/tags/v0.8.7.1']]]);
    assert.deepEqual(q.calls.find((c) => c[0] === 'node').slice(2, 4), ['--version', '0.8.7.1']);
    assert.ok(q.lines.some((l) => /into main as v0\.8\.7\.1; .*Next free version: 0\.8\.7\.2 \(a manual release\), 0\.8\.8 \(the next train\)\./.test(l)), q.lines.join('\n'));

    const plan = (kind, version, mainVersion, o = {}) => rootPlan({ train: 2426, body: `**Kind:** ${kind}\n**Version:** ${version}\n`, mainVersion, ...o });
    assert.equal(plan('standard', '0.8.8', '0.8.7.1').version, '0.8.8');
    assert.deepEqual([plan('cart', '0.8.9', '0.8.8').version, plan('cart', '0.8.9', '0.8.8').kind], ['0.8.9', 'train'], 'a cart formed with three parts keeps them');
    assert.throws(() => plan('standard', '0.8.8.1', '0.8.8'), /the fourth digit is never bumped/);
    assert.throws(() => rootPlan({ train: 2426, body: '**Kind:** standard\n', mainVersion: '0.8.8', bump: 'hotfix' }), /--system-bump hotfix takes a fourth digit, and #2426's \*\*Kind:\*\* is standard/);
    assert.throws(() => plan('cart', '0.8.8.2', '0.8.8'), /is 0\.8\.8\.1 \(--system-bump hotfix\): fix the Version line/);
    assert.throws(() => plan('cart', '0.8.8.1', '0.8.7'), /says 0\.8\.8\.1, but the system's next release after main's 0\.8\.7 is 0\.8\.7\.1/);
    assert.throws(() => release(r, '**Version:** 0.8.8', {}), /this is train\/0\.8\.7\.1, but v0\.8\.8 is a train release, released from train\/0\.8\.8/);
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

/** One version's release files, the Orca plugin's manifest among them. @param {string} v @param {string} note */
const releasedAs = (v, note) => ({ VERSION: `${v}\n`, '.claude-plugin/plugin.json': PLUGIN(v), [ORCA_MANIFEST]: PLUGIN(orcaVersion(v)), 'CHANGELOG.md': CHANGELOG.replace('-->\n', `-->\n\n## ${v} — 2026-11-01\n\n- ${note}\n`) });

// protects: [2872-b85511] a release stopped by, or merged with, the Orca manifest's version of a hotfix main took first (integration)
test('the queue moves the Orca manifest with the version, past a hotfix on main, and so does the version command', async () => {
  const held = { [ORCA_MANIFEST]: PLUGIN('0.7.4') };
  const without = ({ [ORCA_MANIFEST]: _, ...files }) => files;
  for (const [mine, hotfix, want, files, base] of [['0.7.5', '0.7.4.1', '0.7.5', releasedAs('0.7.5', 'x'), held], ['0.7.4.1', '0.7.4.1', '0.7.4.2', releasedAs('0.7.4.1', 'x'), held], ['0.7.4.1', '0.7.5', '0.7.5.1', without(releasedAs('0.7.4.1', 'x')), {}]]) {
    const branch = `train/${mine}`;
    const r = rootRepo(files, branch, '0.7.4', base);
    try {
      r.g('checkout', '-q', 'main');
      for (const [f, t] of Object.entries(releasedAs(hotfix, 'a hotfix'))) (fs.mkdirSync(path.dirname(path.join(r.work, f)), { recursive: true }), fs.writeFileSync(path.join(r.work, f), t));
      r.g('add', '-A');
      r.g('commit', '-qm', 'hotfix');
      r.g('push', '-q', 'origin', 'main');
      r.g('checkout', '-q', branch);
      const q = rootQueue(r, {}, { branch, title: `v${mine} train: Root (#2210)` });
      await q.run(false);
      assert.deepEqual(['VERSION', '.claude-plugin/plugin.json', ORCA_MANIFEST].map((f) => q.g('show', `HEAD:${f}`)), [`${want}\n`, PLUGIN(want), PLUGIN(orcaVersion(want))], `${mine} onto ${hotfix}`);
      assert.deepEqual(writeVersion('0.7.9.3', { release: ROOT_RELEASE, root: r.work }), ['VERSION', '.claude-plugin/plugin.json', ORCA_MANIFEST]);
      assert.equal(r.read(ORCA_MANIFEST), PLUGIN('0.7.9+3'));
    } finally {
      fs.rmSync(r.dir, { recursive: true, force: true });
    }
  }
});

// protects: [2548-76935e] the queue keeping a hotfix's number main has passed
test('the queue keeps a hotfix\'s number while it is the next after main, else takes the next', () => {
  const onto = (car, main) => written(releaseVersion(car, main));
  for (const [car, main, want] of [['0.8.7.1', '0.8.7', '0.8.7.1'], ['0.8.7.1', '0.8.7.1', '0.8.7.2'], ['0.8.7.3', '0.8.7.1', '0.8.7.2'], ['0.8.7.1', '0.8.8', '0.8.8.1'], ['0.8.9.1', '0.9.0', '0.9.0.1'], ['0.8.8', '0.8.7.1', '0.8.8'], ['0.8.8', '0.8.8.2', '0.8.9']]) assert.equal(onto(car, main), want, `${car} onto ${main}`);
  assert.deepEqual([written('0.8.8.0'), display('0.8.7.1'), manifestOf('0.8.7.1'), manifestOf('0.8.8.0')], ['0.8.8', '0.8.7.1', '0.8.7.1', '0.8.8']);
});

// protects: [2548-2fd0cd] a product renumbered by the system's own fourth digit
test('a product is numbered as before: on a train line, and with RT_VERSION_LINE=none three parts throughout', () => {
  const by = (line) => ({
    manual: written(next('0.7.4', { kind: 'manual', line }), line),
    train: written(next('0.7.4', { kind: 'train', line }), line),
    queue: [['0.7.5', '0.7.4'], ['0.7.5.1', '0.7.5'], ['0.7.5', '0.8.0']].map(([car, main]) => releaseVersion(car, main, line)),
    shown: [written('0.7.4.1', line), display('0.7.4.1', line), manifestOf('0.7.4.1', line)],
  });
  assert.deepEqual(by(NO_LINE), { manual: '0.7.5', train: '0.7.5', queue: ['0.7.5.0', '0.7.6.0', '0.8.1.0'], shown: ['0.7.4', '0.7.4', '0.7.4'] });
  assert.deepEqual(by([0, 5]), { manual: '0.7.4.1', train: '0.7.5.0', queue: ['0.7.5.0', '0.7.5.1', '0.8.0.1'], shown: ['0.7.4.1', '0.7.4.1', '0.7.4'] });
  const copied = (body) => releasePlan({ train: 590, body, mainVersion: '0.7.4', line: NO_LINE });
  assert.equal(copied('**Kind:** cart\n**Version:** 0.7.5\n').kind, 'train');
  assert.throws(() => copied('**Kind:** cart\n**Version:** 0.7.4.1\n'), /the fourth digit is never bumped/);
});

// protects: every release from the floor on carries a verified artifact, the new one first, none made twice
test('#943 the queue publishes and verifies the new release, then each earlier one from the floor with none, and none twice', async () => {
  const r = rootRepo({ ...RELEASED, '.claude-plugin/marketplace.json': MARKETPLACE });
  const store = tmp('rt-943-releases-');
  try {
    earlierTags(r);
    const gh = fakeReleases(store);
    fs.mkdirSync(path.join(store, 'v0.7.3'));
    const published = [];
    const q = rootQueue(r, { publish: (o) => published.push(...publishReleases({ ...o, repo: 'o/r', from: r.work, gh, first: '0.7.3' })) });
    await q.run(false);
    assert.deepEqual(gh.created(), ['v0.7.5', 'v0.7.4'], 'the new release, then 0.7.4; 0.7.3 has its release, 0.7.2 is below the floor');
    assert.deepEqual(published, ['v0.7.5', 'v0.7.4']);
    assert.deepEqual(gh.calls.filter((c) => c[1] === 'create').map((c) => c.find((a) => a.startsWith('--latest='))), ['--latest=true', '--latest=false']);
    assert.equal(q.lines.filter((l) => /^== the release v0\.7\.[45] of o\/r is verified, byte-identical/.test(l)).length, 2, q.lines.join('\n'));
    assert.ok(q.lines.findIndex((l) => /is verified/.test(l)) < q.lines.indexOf('== production serves the release'), 'published before the production check');
    assert.equal(q.lines.some((l) => l.startsWith('!!')), false, q.lines.join('\n'));

    const again = [];
    assert.deepEqual(publishReleases({ tag: 'v0.7.5', sh: (cmd, args) => q.g(...args), log: (l) => again.push(l), repo: 'o/r', from: r.work, gh, first: '0.7.3' }), ['v0.7.5']);
    assert.deepEqual(gh.created(), ['v0.7.5', 'v0.7.4'], 'a second run creates nothing');
    assert.match(again[0], /^== the release v0\.7\.5 of o\/r already holds this artifact: nothing to do/);
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

// protects: a release whose artifact fails to publish still stands, said in one line with the command that finishes it
test('#943 a failed publish is one !! line, and the queue ends as a released run', async () => {
  const r = rootRepo({ ...RELEASED, '.claude-plugin/marketplace.json': MARKETPLACE });
  const store = tmp('rt-943-down-');
  try {
    const gh = fakeReleases(store, { fails: ['create'] });
    const q = rootQueue(r, { publish: (o) => publishReleases({ ...o, repo: 'o/r', from: r.work, gh, first: '0.7.3' }) });
    const out = await q.run(false);
    assert.equal(written(out.version), '0.7.5');
    assert.deepEqual(q.lines.filter((l) => l.startsWith('!!')), ['!! the artifact of v0.7.5 was not published (gh release create failed: HTTP 502: create is down); the release stands: node train/release-artifact.mjs --publish --tag v0.7.5, then --verify --tag v0.7.5']);
    assert.ok(q.calls.some((c) => c[0] === 'node' && c[1].endsWith('quality/prod-verify.mjs')), 'the production check still runs');
    assert.ok(q.lines.some((l) => /^Release announcement: PR #900 merged into main as v0\.7\.5/.test(l)), q.lines.join('\n'));

    const said = [];
    assert.deepEqual(publishReleases({ tag: 'rt-v0.7.5', sh: () => assert.fail('nothing is asked'), log: (l) => said.push(l), gh }), []);
    assert.match(said[0], /^== rt-v0\.7\.5 is the system's tag beside a product: an artifact is published only where the system is the repository's root$/);
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test('the tag: v<version> at the root, rt-v<version> beside a product, the hand line too', () => {
  assert.deepEqual([tagName('0.7.5', ''), tagName('0.7.5', 'rational-trains/')], ['v0.7.5', 'rt-v0.7.5']);
  const said = [];
  assert.equal(tagRelease({ sh: () => '', sha: 'a'.repeat(40), log: (l) => said.push(l), exact: false, prefix: '' }), null);
  assert.match(said[0], /if it moves VERSION, tag that commit by hand, git tag -a vX\.Y\.Z -m "Rational Trains X\.Y\.Z" MERGE_COMMIT, then git push origin refs\/tags\/vX\.Y\.Z$/);
});

// protects: the queue's own run publishes each release's artifact; a test's run publishes nothing unless handed a stub
test('#943 the command hands the queue the artifact publisher, after the tag and before the production check', () => {
  const cli = fs.readFileSync(fileURLToPath(new URL('../../train/release-queue.mjs', import.meta.url)), 'utf8');
  assert.match(cli, /releaseCar\(\{[^\n]*publish: publishReleases,[^\n]*\}\)/);
  assert.match(cli, /const tagged = tag\(\{[^\n]*\}\);\n\s+if \(tagged\) publish\?\.\(\{ tag: tagged, sh, log, train \}\);\n\s+await step\('production serves the release'/, "#2344: the train's own manual tail takes a public publish that stopped");
});
