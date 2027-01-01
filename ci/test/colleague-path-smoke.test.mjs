import { PRODUCT_FACTS_ENV, VERSION_LINE_ENV } from '../../lib/test-names.mjs';
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { systemRoot } from '../../lib/system-root.mjs';
import { NO_INSTALL, NPM_INSTALL } from '../runner-tag.mjs';
import { watchdogPlaces } from '../../train/machine.mjs';
import { whatsNewSection } from '../../train/release-queue.mjs';
import { CHANGELOG_START } from '../../train/setup/bootstrap.mjs';
import { TEMPLATE_DIR, TEMPLATES } from '../../lib/issue-templates.mjs';
import { runCommand } from '../../train/update-trial.mjs';
import { update } from '../../train/update.mjs';
import { compare } from '../../train/versions.mjs';
import { copySystem } from './fixtures/product.mjs';
import { git, localInstall, stubCalls } from './lib/local-install.mjs';
import { branchPr, OWN_PR } from './fixtures/gh-answers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = 'example-owner/example-system';
const REPO = `${process.env.RT_REPO_OWNER}/${process.env.RT_REPO_NAME}`;
const [TRAIN, CAR, PR] = [9409, 9410, 9411];
const LIMIT_MS = 120_000;
// The product's own file is the walk's subject, never the lanes' pinned facts.
for (const k of Object.keys({ ...PRODUCT_FACTS_ENV, ...VERSION_LINE_ENV })) delete process.env[k];

const install = localInstall('rt-409-', { env: { RT_DATASET: null, RT_PREVIEW_PROJECT: 'none', NODE_TEST_CONTEXT: null } });
const { root, home } = install;
// update.mjs runs in this process, and its trial's children take this process's environment.
Object.assign(process.env, { RT_GCP_PROJECT: 'none', RT_BOARD_NUMBER: 'none', RT_STUB_LOG: install.stubLog, GIT_CONFIG_GLOBAL: path.join(home, '.gitconfig') });
delete process.env.RT_DATASET;
const [SYSTEM, CODE, VIA, ORIGIN, HUB, PLAIN, ANSWERS, STUBS] = ['system', 'code', 'via', 'origin.git', 'hub', 'plain', 'answers', 'bin'].map((n) => path.join(root, n));
const PRODUCT = path.join(CODE, 'product');
const BRANCH = 'rational-trains/install-v0.1.0';
const GITHUB = path.join(root, 'github.json');
const GH_LOG = path.join(root, 'gh-calls');
const ENV = { RT_STUB_ANSWERS: ANSWERS, RT_PLATFORM_STANDIN: 'linux' };
const CAR_END = { ...ENV, PATH: `${STUBS}${path.delimiter}${install.env.PATH}`, SMOKE_GITHUB: GITHUB, SMOKE_GH_LOG: GH_LOG };
/** @param {string} cwd @param {string[]} args @param {Record<string, string>} [env] */
const node = (cwd, args, env = ENV) => install.node(cwd, args, env);

const ENTRY = { '0.1.0': '- **First** (#1).', '0.2.0': '- **A fix** (#2).', '0.3.0': '- **Another fix** (#3).' };
const changelog = (/** @type {string[]} */ vs) => `${CHANGELOG_START}\n${vs.map((v) => `## ${v} — 2026-11-04\n\n${ENTRY[/** @type {keyof typeof ENTRY} */ (v)]}\n`).join('\n')}`;

/** A merge on GitHub: a clone of the origin merges and pushes main. @param {string[]} how @param {string} message */
const mergeOnHub = (how, message) => {
  if (!fs.existsSync(HUB)) git(root, 'clone', '-q', ORIGIN, HUB);
  git(HUB, 'fetch', '-q', 'origin');
  git(HUB, 'reset', '-q', '--hard', 'origin/main');
  git(HUB, 'merge', '-q', ...how);
  if (how.includes('--squash')) git(HUB, 'commit', '-q', '-m', message);
  git(HUB, 'push', '-q', 'origin', 'main');
};

before(() => {
  fs.mkdirSync(ANSWERS, { recursive: true });
  fs.mkdirSync(STUBS, { recursive: true });
  fs.writeFileSync(path.join(STUBS, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(here, 'fixtures/car-end-gh.mjs')}" "$@"\n`, { mode: 0o755 });
  copySystem(SYSTEM, { tests: false });
  // A checkout of the system's repository holds the templates beside the system; a copy holds none.
  for (const t of TEMPLATES) fs.cpSync(path.join(systemRoot(), TEMPLATE_DIR, t), path.join(SYSTEM, TEMPLATE_DIR, t));
  git(SYSTEM, 'init', '-q', '-b', 'main');
  for (const [i, v] of ['0.1.0', '0.2.0', '0.3.0'].entries()) {
    fs.writeFileSync(path.join(SYSTEM, 'VERSION'), `${v}\n`);
    fs.writeFileSync(path.join(SYSTEM, 'CHANGELOG.md'), changelog(['0.1.0', '0.2.0', '0.3.0'].slice(0, i + 1).reverse()));
    git(SYSTEM, 'add', '-A');
    git(SYSTEM, 'commit', '-qm', v);
    git(SYSTEM, 'tag', '-a', `v${v}`, '-m', v);
  }
  fs.mkdirSync(PRODUCT, { recursive: true });
  fs.symlinkSync(CODE, VIA);
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, '.gitconfig'), '[user]\n\tname = A Colleague\n\temail = colleague@example.com\n[commit]\n\tgpgsign = false\n');
  fs.writeFileSync(path.join(PRODUCT, 'package.json'), JSON.stringify({ name: 'colleague-product', private: true }));
  fs.writeFileSync(path.join(PRODUCT, 'app.test.mjs'), "import { test } from 'node:test';\ntest('the product', () => {});\n");
  git(PRODUCT, 'init', '-q', '-b', 'main');
  git(PRODUCT, 'remote', 'add', 'origin', `https://github.com/${REPO}.git`);
  git(PRODUCT, 'add', '-A');
  git(PRODUCT, 'commit', '-q', '-m', 'the product');
  git(root, 'init', '-q', '--bare', '-b', 'main', ORIGIN);
});

// protects: a colleague's first install through a symlinked folder (macOS /var) rolled back instead of committed
test('1. bootstrap through a symlinked root, by a user with a git identity: one commit, the copy laid', { timeout: LIMIT_MS }, async () => {
  fs.writeFileSync(path.join(ANSWERS, 'gh.out'), '[]\n');
  const r = await node(SYSTEM, ['train/setup/bootstrap.mjs', '--root', path.join(VIA, 'product'), '--source', SOURCE, '--from', SYSTEM, '--to', 'v0.1.0']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(git(PRODUCT, 'symbolic-ref', '--short', 'HEAD'), BRANCH);
  assert.equal(git(PRODUCT, 'rev-list', '--count', 'main..HEAD'), '1');
  assert.equal(git(PRODUCT, 'status', '--porcelain'), '');
  const check = await node(PRODUCT, ['rational-trains/ci/copy-integrity.mjs', '--check', '--root', PRODUCT]);
  assert.equal(check.code, 0, check.out + check.err);
});

// protects: a product's bare node --test that runs the copy's own files
test("2. a bare node --test at the product's root collects the product's test and, of the copy, only lib/test-names.mjs", { timeout: LIMIT_MS }, async () => {
  const r = await install.run(process.execPath, PRODUCT, ['--test', '--test-reporter=tap'], ENV);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual([...r.out.matchAll(/^# Subtest: (.*)$/gm)].map((m) => m[1]), ['the product', 'rational-trains/lib/test-names.mjs']);
  assert.match(r.out, /^# tests 2\n# suites 0\n# pass 2\n/m);
});

// protects: a squash-merged install PR read as unmerged, so the checkout stays on its branch or the machine's install never starts (#656)
test("3. the wizard's facts on the install PR, squash-merged: the wizard's preflight takes the checkout back to main on a yes, and the machine-install step reads the copy as merged", { timeout: LIMIT_MS }, async () => {
  const answers = path.join(root, 'answers.json');
  fs.writeFileSync(answers, JSON.stringify({ 'product.RT_INSTALL_COMMAND': 'none' }));
  const facts = await node(PRODUCT, ['rational-trains/train/setup/wizard.mjs', '--only', 'product', '--root', PRODUCT, '--answers', answers]);
  assert.equal(facts.code, 0, facts.out + facts.err);
  git(PRODUCT, 'commit', '-qam', "the product's facts, by the wizard");
  git(PRODUCT, 'config', `url.${ORIGIN}.insteadOf`, `https://github.com/${REPO}.git`);
  git(PRODUCT, 'push', '-q', 'origin', 'main', BRANCH);
  mergeOnHub(['--squash', `origin/${BRANCH}`], 'Rational Trains v0.1.0 (#1)');
  fs.writeFileSync(path.join(ANSWERS, 'gh.out'), `${JSON.stringify([{ number: 1, headRefOid: git(PRODUCT, 'rev-parse', BRANCH).trim() }])}\n`);
  const back = await node(PRODUCT, ['rational-trains/train/setup/wizard.mjs', '--only', 'machine-install', '--plan', '--json', '--root', PRODUCT, '--yes', 'preflight.checkout,preflight.pull']);
  fs.writeFileSync(path.join(ANSWERS, 'gh.out'), '[]\n');
  const { preflight } = JSON.parse(back.out.slice(back.out.indexOf('{')));
  assert.deepEqual(preflight.commands.map((/** @type {{ name: string, result: string }} */ c) => `${c.name} ${c.result}`), ['preflight.checkout ran ✅', 'preflight.pull ran ✅'], back.out + back.err);
  assert.equal(git(PRODUCT, 'symbolic-ref', '--short', 'HEAD'), 'main');
  assert.equal(git(PRODUCT, 'rev-parse', 'HEAD'), git(ORIGIN, 'rev-parse', 'main'));
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ projects: { [PRODUCT]: { hasTrustDialogAccepted: true } } }));
  const r = await node(PRODUCT, ['rational-trains/train/setup/wizard.mjs', '--only', 'machine-install', '--dry-run', '--json', '--root', PRODUCT]);
  const [step] = JSON.parse(r.out.slice(r.out.indexOf('{'))).steps;
  assert.deepEqual(step.lines[0], { mark: '✅', text: 'the copy (rational-trains.copy) is on origin/main' }, r.out + r.err);
  assert.deepEqual(step.commands.map((/** @type {{ name: string }} */ c) => c.name).slice(0, 2), ['machine-install.dispatcher', 'machine-install.watchdog']);
});

/** update.mjs's GitHub (the system's tags and notes, the product's PR) and the product's queue, which records the PR's head. */
const hub = () => {
  const g = { calls: /** @type {string[]} */ ([]), head: '', merged: false, queued: /** @type {string[]} */ ([]) };
  const merge = () => {
    mergeOnHub(['--no-ff', '-m', 'Merge the update', `origin/${g.head}`], '');
    g.merged = true;
  };
  /** @param {string[]} args */
  const gh = (args) => {
    g.calls.push(args.slice(0, 2).join(' '));
    const url = args.find((a) => a.startsWith('repos/'));
    if (url === `repos/${SOURCE}/git/matching-refs/tags/v`) return git(SYSTEM, 'tag', '-l', 'v*').split('\n').map((t) => `refs/tags/${t}`).join('\n');
    const at = url && /contents\/CHANGELOG\.md\?ref=(v[\d.]+)$/.exec(url)?.[1];
    if (at) return git(SYSTEM, 'show', `${at}:CHANGELOG.md`);
    if (args[0] === 'pr' && args[1] === 'create') {
      g.head = args[args.indexOf('--head') + 1];
      return `https://github.com/${REPO}/pull/7\n`;
    }
    if (args[0] === 'pr' && args.includes(OWN_PR)) return branchPr(g);
    if (args[0] === 'pr' && args[1] === 'view') return g.merged ? 'MERGED\n' : 'OPEN\n';
    if (args[0] === 'pr' && args[1] === 'merge') return (merge(), '');
    throw new Error(`gh: no stand-in answer for ${args.join(' ')}`);
  };
  /** @type {import('../../train/update.mjs').Child} */
  const queue = ({ pr }) => {
    g.queued.push(`${pr} ${git(ORIGIN, 'rev-parse', `refs/heads/${g.head}`)}`);
    merge();
    return { status: 0 };
  };
  return { g, gh, queue };
};
const TRIAL_RUN = /** @type {import('../../train/update-trial.mjs').Run} */ ((cmd, args, options) => {
  if (args[0]?.endsWith('train/deployment.mjs')) return { status: 0, stdout: '  ✅ gh logged in\n', stderr: '' };
  return runCommand(cmd, args, options);
});
/** @param {string} to @param {ReturnType<typeof hub>} h */
const updatePlain = async (to, h) => {
  const out = /** @type {string[]} */ ([]);
  const env = { ...process.env, HOME: home };
  delete env.RT_DEPLOYMENT;
  const code = await update({ root: PLAIN, gh: h.gh, run: TRIAL_RUN, env, home, deployment: null, from: SYSTEM, to, yes: true, log: (l) => out.push(l), tests: () => ({ status: 0 }), queue: h.queue });
  return { code, out, text: out.join('\n') };
};

const UNNAMED = watchdogPlaces({ home, deployment: null });
const PLANTED = [...['watchdog.sh', 'watchdog.mjs', 'notify.sh'].map((f) => path.join(UNNAMED.dir, f)), ...UNNAMED.units.map((u) => path.join(UNNAMED.unitDir, u))];

// protects: an update from a clone that is no deployment here overwriting the first deployment's watchdog
test('4. an update from a plain clone leaves a planted unnamed watchdog byte for byte and prints the skip line', { timeout: LIMIT_MS }, async () => {
  git(root, 'clone', '-q', ORIGIN, PLAIN);
  git(PLAIN, 'remote', 'set-url', 'origin', `https://github.com/${REPO}.git`);
  git(PLAIN, 'config', `url.${ORIGIN}.insteadOf`, `https://github.com/${REPO}.git`);
  for (const f of PLANTED) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, `the first deployment's ${path.basename(f)}\n`);
  }
  const before = PLANTED.map((f) => fs.readFileSync(f));
  const r = await updatePlain('v0.2.0', hub());
  assert.equal(r.code, 0, r.text);
  assert.ok(r.out.includes('the machine: skipped, this checkout is not a deployment here (no rational-trains.env)'), r.text);
  assert.deepEqual(PLANTED.map((f) => fs.readFileSync(f)), before);
  assert.equal(git(ORIGIN, 'show', 'main:rational-trains/VERSION'), '0.2.0');
});

const PULL = { number: PR, title: 'A car of the colleague', state: 'OPEN', createdAt: '2026-11-04T09:00:00Z', mergedAt: null, headRefName: `feat/${CAR}-colleague`, headRefOid: 'a'.repeat(40), baseRefName: 'train/0.0.1', mergeCommit: null, closes: [CAR] };
const ISSUES = {
  [TRAIN]: { number: TRAIN, title: 'Autopilot train: Colleague 0.0.1', body: '**Kind:** standard\n**Version:** 0.0.1\n**State:** running', cars: [CAR], labels: ['P2'] },
  [CAR]: { number: CAR, title: 'a car of the colleague', body: '**Developer effort:** medium\n**Size:** about 10 code lines', parent: TRAIN, labels: ['P2'] },
};
/** @returns {{ issues: Record<string, any>, prs: Record<string, any>, comments: { id: number, issue: number, body: string }[] }} */
const github = () => JSON.parse(fs.readFileSync(GITHUB, 'utf8'));
/** @param {number} issue @param {string} mark */
const posted = (issue, mark) => github().comments.filter((c) => c.issue === issue && c.body.startsWith(mark)).at(-1)?.body ?? null;

// protects: a local installation's car end that never reaches the journal, the car summary, the train status or the Quality history
test("5. a car's end in local mode: car-report.mjs --post, then preview-verify.mjs with no preview, into the SQLite journal and the stand-in GitHub", { timeout: LIMIT_MS }, async () => {
  fs.writeFileSync(GITHUB, JSON.stringify({ issues: ISSUES, prs: { [PR]: PULL }, comments: [] }));
  const report = await node(PRODUCT, ['rational-trains/cloud-reviewer/car-report.mjs', '--pr', String(PR), '--post'], CAR_END);
  assert.equal(report.code, 0, report.out + report.err);
  assert.ok(posted(PR, '<!-- car-report -->'), report.out + report.err);
  const status = posted(TRAIN, '<!-- train-status -->');
  assert.ok(status, report.out + report.err);
  const state = github();
  state.prs[PR] = { ...PULL, state: 'MERGED', mergedAt: '2026-11-04T10:00:00Z', mergeCommit: { oid: 'b'.repeat(40) } };
  fs.writeFileSync(GITHUB, JSON.stringify(state));
  const end = await node(PRODUCT, ['rational-trains/train/preview-verify.mjs', '--branch', 'train/0.0.1', '--sha', 'b'.repeat(40), '--pr', String(PR)], CAR_END);
  const said = end.out + end.err;
  assert.match(end.out, /^NO PREVIEW train\/0\.0\.1 at bbbbbbbb/m, said);
  assert.doesNotMatch(report.out + report.err + said, /RT_DATASET/);
  assert.deepEqual(install.rows(`SELECT stage FROM car_events WHERE pr = ${PR} AND stage = 'preview_verified'`), [{ stage: 'preview_verified' }]);
  assert.deepEqual(install.rows(`SELECT stage FROM car_events WHERE stage = 'status_done' AND detail = '#${CAR}'`), [{ stage: 'status_done' }]);
  assert.match(posted(CAR, '<!-- car-summary -->') ?? said, /from the SQLite journal/);
  assert.notEqual(posted(TRAIN, '<!-- train-status -->'), status, said);
  assert.ok(Object.values(github().issues).some((i) => (i.labels ?? []).includes('quality-history')), said);
  const calls = stubCalls(GH_LOG);
  assert.deepEqual(calls.filter((c) => c.startsWith('{"unanswered"') || /projectItems|projectv2|addProjectV2ItemById/i.test(c)), []);
});

// protects: an update of a product with a release line that merges itself, or carries no version and no notes
test('6. a later update of a product with a release line: its PR carries the next version and both notes, and only the queue merges it', { timeout: LIMIT_MS }, async () => {
  git(HUB, 'fetch', '-q', 'origin');
  git(HUB, 'reset', '-q', '--hard', 'origin/main');
  const conf = path.join(HUB, 'rational-trains.product.conf');
  const facts = fs.readFileSync(conf, 'utf8');
  assert.match(facts, /^RT_VERSION_FILE=VERSION$/m);
  assert.match(facts, /^RT_COPY_UPDATE_RELEASE=none$/m, "the wizard's default (#599)");
  fs.writeFileSync(conf, facts.replace(/^RT_NOTES_CLIENT=none$/m, 'RT_NOTES_CLIENT=release-notes.md').replace(/^RT_COPY_UPDATE_RELEASE=none$/m, 'RT_COPY_UPDATE_RELEASE=version'));
  fs.writeFileSync(path.join(HUB, 'release-notes.md'), '<!--\n  what the clients read\n-->\n');
  git(HUB, 'add', '-A');
  git(HUB, 'commit', '-q', '-m', 'the client notes');
  git(HUB, 'push', '-q', 'origin', 'main');
  git(PLAIN, 'pull', '-q', 'origin', 'main');
  const before = git(ORIGIN, 'show', 'main:VERSION');
  const h = hub();
  const r = await updatePlain('v0.3.0', h);
  assert.equal(r.code, 0, r.text);
  assert.ok(!h.g.calls.includes('pr merge'), h.g.calls.join('\n'));
  assert.equal(h.g.queued.length, 1);
  const [pr, head] = h.g.queued[0].split(' ');
  assert.equal(pr, '7');
  const at = (/** @type {string} */ f) => git(ORIGIN, 'show', `${head}:${f}`);
  assert.ok(compare(at('VERSION'), before) > 0, `${before} → ${at('VERSION')}`);
  const shown = /^## (\S+) — /m.exec(at('CHANGELOG.md'))?.[1];
  assert.ok(at('CHANGELOG.md').includes(`- **Rational Trains 0.2.0 → 0.3.0** (\`${SOURCE}\`): the system's copy, updated.`), at('CHANGELOG.md'));
  const told = whatsNewSection(at('release-notes.md'), String(shown)) ?? '';
  assert.ok(told.startsWith(`## ${shown}\n\n`) && told.length > `## ${shown}\n\n`.length, at('release-notes.md'));
  assert.equal(at('rational-trains/VERSION'), '0.3.0');
  assert.equal(git(ORIGIN, 'rev-parse', 'main^2'), head);
});

// protects: a lockfile-free product whose cloud runner asks for a lockfile, or installs into its image anyway (#604)
test("7. the lockfile-free product's runner: runner-tag.mjs --manager reads npm, and the image it renders installs nothing", { timeout: LIMIT_MS }, async () => {
  const manager = await node(PRODUCT, ['rational-trains/ci/runner-tag.mjs', '--manager']);
  assert.equal(manager.code, 0, manager.out + manager.err);
  assert.equal(manager.out, 'npm\n');
  const dockerfile = path.join(root, 'runner.Dockerfile');
  const tag = await node(PRODUCT, ['rational-trains/ci/runner-tag.mjs', '--dockerfile', dockerfile]);
  assert.equal(tag.code, 0, tag.out + tag.err);
  const image = fs.readFileSync(dockerfile, 'utf8');
  assert.ok(image.includes(NO_INSTALL) && !image.includes(NPM_INSTALL), image);
  assert.deepEqual(['package-lock.json', 'pnpm-lock.yaml', 'node_modules'].filter((f) => fs.existsSync(path.join(PRODUCT, f))), []);
});

// protects: a local path that reached Google Cloud
test('across the walk: no gcloud and no bq call', () => {
  assert.deepEqual(stubCalls(install.stubLog).filter((c) => /^(gcloud|bq) /.test(c)), []);
});
