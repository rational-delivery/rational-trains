// @ts-check
import { NAMES_ENV, REPO } from '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildBrief } from '../../cloud-reviewer/cloud-run.mjs';
import { addressesOf } from '../../cloud-reviewer/lib/job-addresses.mjs';
import { viewOf, withPrCheckout } from '../../cloud-reviewer/lib/pr-checkout.mjs';
import { myReport, postReport } from '../../cloud-reviewer/lib/report-comment.mjs';
import { finishTrain } from '../../cloud-reviewer/lib/train-run.mjs';
import { imageLayout } from '../../cloud-reviewer/test/image-layout.mjs';
import { fakeHost, fakeTracker } from '../../lib/code-host/fake.mjs';
import { ownPr } from '../../lib/code-host/github/own-pr.mjs';
import { productPorts, productRepo, webOf } from '../../lib/code-host/hosts.mjs';
import { compared, listed, placesIn } from '../../lib/code-host/outside.mjs';
import { loadConfig, renderTemplate } from '../../lib/config.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { openPr } from '../car-evidence.mjs';
import { renderBuild } from '../cloud-checkout.mjs';
import { askIn } from '../flag-context.mjs';

const ROOT = systemRoot();
const read = (/** @type {string} */ rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
/** @type {string[]} */
const made = [];
const tmp = (/** @type {string} */ name) => made[made.push(fs.mkdtempSync(path.join(os.tmpdir(), `rt-2919-${name}-`))) - 1];
after(() => made.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
const script = (/** @type {string} */ dir, /** @type {string} */ name, /** @type {string} */ body) => fs.writeFileSync(path.join(dir, name), body, { mode: 0o755 });
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);

// protects: [2919-7438a8] a review that reads its pull request, or posts its report, past the port (unit)
test("[2919-7438a8] a review's pull request, its commits, its report and its train comment go through the fakes", async () => {
  const commit = { sha: B, message: 'x', parents: [A], authors: [], authoredAt: '2026-01-01T00:00:00Z', committedAt: '2026-01-02T00:00:00Z' };
  const foreign = { id: '900', author: 'someone', standing: null, body: '<!-- car-report --> a copy', url: 'u', createdAt: 'c', edited: false };
  const host = fakeHost(/** @type {any} */ ({ prs: [{ number: 7, title: 'a car', branch: 'feat/7-a', base: 'train/1', head: B, state: 'OPEN', commits: [commit], comments: [foreign] }] }));
  assert.deepEqual(viewOf(7, ['headRefOid', 'baseRefName', 'commits'], host), { headRefOid: B, baseRefName: 'train/1', commits: [{ oid: B, authoredDate: commit.authoredAt, committedDate: commit.committedAt }] });
  assert.throws(() => viewOf(404, ['title'], host), /there is no pull request #404/);

  postReport(7, '<!-- car-report --> one', host);
  postReport(7, '<!-- car-report --> two', host);
  assert.equal(myReport(7, host)?.body, '<!-- car-report --> two', 'written over, not posted again');
  assert.deepEqual(host.world.prs?.[0].comments?.map((c) => c.body), [foreign.body, '<!-- car-report --> two'], "another account's stays");
  const own = (/** @type {string} */ state) => /** @type {any} */ ({ runner: () => assert.fail('no gh'), ownPr: (/** @type {unknown} */ _gh, /** @type {string} */ branch) => (branch === 'feat/7-a' ? { number: 7, state, head: B } : assert.fail('no such branch')) });
  assert.deepEqual(openPr('feat/7-a', own('OPEN')), { number: 7, head: B });
  assert.deepEqual([openPr('feat/7-a', own('MERGED')), openPr('feat/none', own('OPEN'))], [null, null]);

  const tracker = fakeTracker(/** @type {any} */ ({ issues: [{ number: 5, url: 'u', state: 'OPEN', body: '' }] }));
  const finish = () => finishTrain({ results: [{ pr: 7, merge: A, title: 'x', gate: 'PASS', kept: [], dropped: [], usage: null, costUsd: 0.1 }], to: B, trainIssue: 5, reviewer: 'claude', source: 'claude-train', model: 'm', effort: 'high', title: 'T', letter: 'L', harnessLine: null, out: tmp('out'), post: '5', started: 0, record: async () => ({ run: null, file: null }), tracker });
  await finish();
  assert.match(String((await finish()).skipped), /comment/, "the second start finds the first one's comment");
  assert.equal(tracker.world.issues[0].comments?.length, 1);
});

// protects: [2919-7438a8] a caller's own runner, or its time limit, lost on the way to the adapter (unit)
test("[2919-7438a8] the product's ports run each call on the caller's runner, with its limits", () => {
  /** @type {unknown[][]} */
  const calls = [];
  const { codeHost } = productPorts({ timeout: 9 }, (args, input, opts) => (calls.push([args.slice(0, 3), input, opts]), 'https://example.test/pull/7#issuecomment-1'));
  assert.equal(codeHost.comment(7, 'said').ok, true);
  assert.deepEqual(calls, [[['pr', 'comment', '7'], 'said', { input: 'said', timeout: 9 }]]);
});

const TOKEN = 'token-2919';
/** The job's script on stand-ins: what it said, each git call and each curl call. @param {Record<string, unknown>} brief */
function job(brief) {
  const bin = tmp('job');
  const log = (/** @type {string} */ name) => path.join(bin, `${name}.log`);
  script(bin, 'git', `#!/usr/bin/env bash\necho "$*" >> '${log('git')}'\n[ "$1" = clone ] && mkdir -p "\${@: -1}"\nexit 0\n`);
  script(bin, 'curl', `#!/usr/bin/env bash\necho "\${@: -3:1}" >> '${log('curl')}'\nprintf 201\n`);
  script(bin, 'sleep', '#!/usr/bin/env bash\nexit 1\n');
  script(bin, 'node', `#!/usr/bin/env bash\ncase "$1" in /opt/reviewer/review.mjs | --input-type=module) echo '{"body":"x"}'; exit 0 ;; esac\nexec '${process.execPath}' "$@"\n`);
  const env = { PATH: `${bin}:${process.env.PATH}`, HOME: bin, TMPDIR: bin, REPO, GITHUB_TOKEN: TOKEN, BRIEF: Buffer.from(JSON.stringify(brief)).toString('base64') };
  const r = spawnSync('bash', [path.join(ROOT, 'cloud-reviewer/entrypoint.sh')], { encoding: 'utf8', env, timeout: 60_000 });
  const lines = (/** @type {string} */ name) => (fs.existsSync(log(name)) ? fs.readFileSync(log(name), 'utf8').trim().split('\n') : []);
  return { status: r.status, said: r.stdout + r.stderr, git: lines('git'), curl: lines('curl') };
}

// protects: [2919-c82879] the job's token sent to an address the brief alone names, or printed; a brief an older starter wrote refused (process)
test("[2919-c82879] the cloud job clones and comments at the addresses it is handed, and its token reaches no log and no other host", () => {
  assert.deepEqual(placesIn([{ file: 'cloud-reviewer/entrypoint.sh', rel: 'cloud-reviewer/entrypoint.sh' }], read), [], 'the script writes no address');
  const web = webOf(productRepo());
  const brief = buildBrief({ pr: 7, title: 'a car', head: B, base: A, focus: undefined, web });
  assert.deepEqual([brief.cloneUrl, brief.commentUrl], [web.clone, web.postComment(7)]);
  const { cloneUrl: _c, commentUrl: _p, ...older } = brief;
  for (const given of [brief, older]) {
    const r = job(given);
    assert.equal(r.status, 0, r.said);
    assert.ok(r.git[0].startsWith(`clone --quiet ${web.clone.replace('https://', `https://x-access-token:${TOKEN}@`)} `), 'the token goes with the clone');
    assert.match(r.git[1], new RegExp(`remote set-url origin ${RegExp.escape(web.clone)}$`), 'and is out of the address git keeps');
    assert.deepEqual(r.curl, [web.postComment(7)]);
    assert.ok(!r.said.includes(TOKEN), 'nothing printed holds it');
  }
  const elsewhere = job({ ...brief, cloneUrl: `https://code.example/${REPO}.git` });
  assert.equal(elsewhere.status, 1);
  assert.match(elsewhere.said, /no known host's .*refused, nothing was cloned/);
  assert.deepEqual([elsewhere.git, elsewhere.curl], [[], []]);
});

// protects: [2919-c82879] a second host's job sent to the first host's addresses, or a pair mixed from two hosts taken (unit)
test("[2919-c82879] the addresses are one registered host's own pair", () => {
  const at = (/** @type {string} */ h) => /** @type {any} */ ({ web: (/** @type {string} */ repo) => ({ clone: `https://${h}/${repo}.git`, postComment: (/** @type {number} */ n) => `https://${h}/api/${repo}/${n}` }) });
  const hosts = [at('one.example'), at('two.example')];
  const two = { clone: 'https://two.example/o/r.git', comment: 'https://two.example/api/o/r/7' };
  assert.deepEqual(addressesOf('o/r', { pr: 7, cloneUrl: two.clone, commentUrl: two.comment }, hosts), two);
  assert.equal(addressesOf('o/r', {}, hosts).clone, 'https://one.example/o/r.git');
  assert.throws(() => addressesOf('o/r', { pr: 7, cloneUrl: two.clone, commentUrl: 'https://one.example/api/o/r/7' }, hosts), /refused/);
  assert.throws(() => addressesOf('o/r', { pr: 7, cloneUrl: 'https://two.example/o/other.git' }, hosts), /refused/);
});

const MINE = ['ci/car-evidence.mjs', 'ci/cloud-checkout.mjs', 'ci/coverage-daily-build.json', 'ci/coverage-daily.sh', 'ci/flag-context.mjs', 'ci/macos-check.mjs', 'ci/needs-preflight.mjs', 'ci/nightly-train-build.json', 'ci/static/deps.mjs',
  ...['Dockerfile', 'car-report.mjs', 'cloud-run.mjs', 'codex-train.mjs', 'deploy.sh', 'entrypoint.sh', 'gemini-agy.mjs', 'lib/job-addresses.mjs', 'lib/pr-checkout.mjs', 'lib/report-comment.mjs', 'lib/train-run.mjs', 'verify-findings.mjs'].map((f) => `cloud-reviewer/${f}`)];

// protects: [2919-cf4198] a place of the reviews or the cloud runs put back on a list instead of behind a port (unit)
test("[2919-cf4198] none of this car's files reaches a host past the ports, but the public release's installer, and its list is gone", () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'lib/code-host/outside/review.txt')), false);
  const places = placesIn(MINE.map((rel) => ({ file: rel, rel })), read);
  assert.deepEqual([...new Set(places.map((p) => p.file))], ['ci/coverage-daily-build.json', 'ci/macos-check.mjs', 'ci/nightly-train-build.json']);
  assert.deepEqual(compared(places, listed().filter((e) => e.list === 'on-purpose.txt')).strays, []);
});

const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

// protects: [2919-c49c11] a review of a head nobody has here, of the wrong base, or of a closed pull request (integration)
test("[2919-c49c11] a reviewer's checkout on the fake: an open and a merged pull request, and a moved head refused", async (t) => {
  const top = tmp('checkout');
  const dir = path.join(top, 'repo');
  const put = (/** @type {string} */ file) => {
    fs.writeFileSync(path.join(dir, file), `${file}\n`);
    git(dir, 'add', file);
    git(dir, 'commit', '-q', '-m', file);
    return git(dir, 'rev-parse', 'HEAD');
  };
  fs.mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  const base = put('a.js');
  git(dir, 'checkout', '-q', '-b', 'feat/7-a');
  const head = put('b.js');
  git(dir, 'checkout', '-q', 'main');
  git(dir, 'merge', '-q', '--no-ff', '-m', 'merge', 'feat/7-a');
  const merge = git(dir, 'rev-parse', 'HEAD');
  git(top, 'init', '-q', '--bare', 'origin.git');
  git(dir, 'remote', 'add', 'origin', path.join(top, 'origin.git'));
  git(dir, 'push', '-q', 'origin', `${base}:refs/heads/main`);
  git(dir, 'checkout', '-q', 'feat/7-a');

  const was = { cwd: process.cwd(), cache: process.env.XDG_CACHE_HOME };
  process.env.XDG_CACHE_HOME = path.join(top, 'cache');
  process.chdir(dir);
  t.after(() => {
    process.chdir(was.cwd);
    if (was.cache === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = was.cache;
  });
  const host = fakeHost({ prs: [{ number: 7, title: 'a car', branch: 'feat/7-a', base: 'main', head, state: 'OPEN' }] });
  const [pr] = /** @type {any[]} */ (host.world.prs);
  const review = (/** @type {boolean} */ merged) => withPrCheckout({ pr: 7, name: 'fake', out: path.join(top, 'out'), merged, host }, async (/** @type {any} */ at) => ({ base: at.base, head: at.view.headRefOid, files: at.allFiles, car: at.car }));

  assert.deepEqual(await review(false), { base, head, files: ['a.js', 'b.js'], car: 7 });
  await assert.rejects(review(true), /PR #7 is open: --merged reviews a merged PR only/);
  pr.head = B;
  await assert.rejects(review(false), /PR #7's head on GitHub is bbbbbbb, but this checkout is at .*push first/);
  Object.assign(pr, { head, state: 'MERGED', mergeCommit: merge });
  assert.deepEqual(await review(true), { base, head: merge, files: ['a.js', 'b.js'], car: 7 });
  await assert.rejects(review(false), /merged/);
});

// protects: [2919-c49c11] a job whose script calls a file its image does not hold (process)
test("[2919-c49c11] the job's addresses are read in the image as the Dockerfile lays it out", (t) => {
  const image = imageLayout();
  t.after(image.done);
  const web = webOf(productRepo());
  const said = execFileSync(process.execPath, [path.join(image.reviewer, 'lib/job-addresses.mjs'), REPO, '{"pr":7}'], { cwd: image.dir, env: { HOME: image.dir }, encoding: 'utf8', timeout: 60_000 });
  assert.equal(said, `${web.clone}\n${web.postComment(7)}\n`);
});

const BUILDS = ['ci/coverage-daily-build.json', 'ci/nightly-train-build.json'];
const cfg = () => loadConfig({ root: null, env: NAMES_ENV });
const REMOTE = `ssh://git@code.example:2222/a$b'c"d\\e/${REPO}.git`;
const TRUST = '[code.example]:2222 ssh-ed25519 AAAAfake1\n[code.example]:2222 ecdsa-sha2-nistp256 AAAAfake2=';
const fake = { host: 'code.example', checkout: { remote: () => REMOTE, knownHosts: TRUST } };

/** The clone step of a rendered build, run on a stand-in git: each git call that reaches the host, with the ssh it was given, and known_hosts. @param {string} rendered */
function cloneStep(rendered) {
  const ws = tmp('clone');
  const log = path.join(ws, 'git.log');
  script(ws, 'git', `#!/usr/bin/env bash
case " $* " in *" clone "* | *" ls-remote "* | *" fetch "*) for a in "$GIT_SSH_COMMAND" "$@"; do printf '%s\\0' "$a"; done >> '${log}'; printf '\\n' >> '${log}' ;; esac
case " $* " in *" ls-remote "*) printf '${B}\\trefs/heads/train/9.9\\n' ;; *" merge-base "*) exit 1 ;; *" rev-parse "* | *" rev-list "*) echo ${A} ;; esac
exit 0\n`);
  const step = JSON.parse(rendered).steps.find((/** @type {{ id: string }} */ s) => s.id === 'clone').args[1];
  assert.ok(!step.replaceAll('$$', '').includes('$'), 'Cloud Build finds no name of its own to fill in');
  const body = step.replaceAll('$$', () => '$').replaceAll('/workspace', () => ws).replaceAll('/tmp/known_hosts', () => `${ws}/known_hosts`);
  const r = spawnSync('bash', ['-c', body], { encoding: 'utf8', env: { PATH: `${ws}:${process.env.PATH}`, HOME: ws, TMPDIR: ws, DEPLOY_KEY: 'stand-in' }, timeout: 60_000 });
  assert.equal(r.status, 0, r.stderr);
  const calls = fs.readFileSync(log, 'utf8').split('\0\n').filter(Boolean).map((l) => l.split('\0'));
  return { calls, trust: fs.readFileSync(path.join(ws, 'known_hosts'), 'utf8') };
}

// protects: [2919-2b46a7] a scheduled build of another host's product cloning from GitHub, trusting its keys, or trusting any host (process)
test("[2919-2b46a7] both scheduled builds clone from the product host's address with its pinned keys, strictly checked", () => {
  const [coverage, nightly] = BUILDS.map((file) => cloneStep(renderBuild(read(file), cfg(), { host: fake })));
  for (const { calls, trust } of [coverage, nightly]) {
    assert.equal(trust, `${TRUST}\n`);
    for (const [ssh] of calls) assert.match(ssh, / -o UserKnownHostsFile=\S+known_hosts -o StrictHostKeyChecking=yes$/);
  }
  const reached = (/** @type {typeof nightly} */ { calls }) => calls.map((c) => [c.find((a) => ['clone', 'ls-remote', 'fetch'].includes(a)), c.includes(REMOTE)]);
  assert.deepEqual(reached(coverage), [['clone', true]]);
  assert.deepEqual(reached(nightly), [['ls-remote', true], ['clone', true], ['clone', true], ['fetch', false]], "the fetch goes to the clone's own origin");
});

// protects: [2919-2b46a7] GitHub's builds changed by the shared renderer, or a build rendered with no host key to check (unit)
test('[2919-2b46a7] on GitHub the text is the one of before, and a host with no address or no key renders nothing', () => {
  const key = 'github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl';
  for (const file of BUILDS) {
    const before = read(file).replace('{{checkout_known_hosts}}', `'${key}'`).replace('{{checkout_remote}}', 'git@github.com:{{repo}}.git');
    assert.equal(renderBuild(read(file), cfg()), renderTemplate(before, cfg()), file);
    for (const checkout of [undefined, {}, { ...fake.checkout, knownHosts: '' }, { ...fake.checkout, knownHosts: `${TRUST}\n` }, { ...fake.checkout, knownHosts: 'code.example' }]) {
      assert.throws(() => renderBuild(read(file), cfg(), { host: /** @type {any} */ ({ host: 'code.example', checkout }) }), /no build is rendered/);
    }
    for (const remote of [undefined, () => '', () => '--upload-pack=x', () => 'a b']) assert.throws(() => renderBuild(read(file), cfg(), { host: /** @type {any} */ ({ host: 'code.example', checkout: { ...fake.checkout, remote } }) }), /gives no address/);
  }
  const none = spawnSync(process.execPath, [path.join(ROOT, 'ci/cloud-checkout.mjs')], { encoding: 'utf8', timeout: 60_000 });
  assert.deepEqual([none.status, none.stdout], [1, ''], 'the script that submits stops there');
});

// protects: [2919-284ce2] a clone or a host key written into a build's JSON that the scan of the tree never sees (unit)
test('[2919-284ce2] an unlisted clone address or host key inside a JSON build file is a place outside the ports', () => {
  const steps = (/** @type {string} */ command) => JSON.stringify({ steps: [{ id: 'clone', args: ['-c', command] }] }, null, 2);
  const found = (/** @type {string} */ command) => compared(placesIn([{ file: 'ci/new-build.json', rel: 'ci/new-build.json' }], () => steps(command)), listed()).strays.map((p) => [p.file, p.kind]);
  for (const command of ['git clone git@github.com:{{repo}}.git /src', 'git clone "https://github.com/$_REPO.git"', "sed -n 's/github\\\\.com//'", "printf '%s\\n' 'code.example ssh-ed25519 AAAAC3NzaC1lZDI1' > known_hosts", 'echo code.example ecdsa-sha2-nistp256 AAAAE2VjZHNh']) {
    assert.deepEqual(found(command), [['ci/new-build.json', 'address']], command);
  }
  assert.deepEqual(found('git clone {{checkout_remote}} /src; echo {{checkout_known_hosts}}'), []);
});

// protects: [2919-7438a8] a flag's removal approved by a fork's pull request of the same branch name, or the flag guard's reads broken, which every stand-in hides (process)
test("[2919-7438a8] the flag context asks the host in a Node of its own, by the read that never answers a fork's pull request", (t) => {
  const bin = tmp('gh');
  const row = JSON.stringify({ number: 3, state: 'OPEN', baseRefName: 'main', headRefOid: A, body: 'b' });
  script(bin, 'gh', `#!/bin/sh\n[ "$1 $2 $3 $4 $5" = 'pr view fix/x --repo ${REPO}' ] || { echo 'HTTP 502: no answer' >&2; exit 1; }\necho '${row}'\n`);
  const was = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${was}`;
  t.after(() => void (process.env.PATH = was));
  assert.deepEqual(askIn()('ownPr', 'fix/x'), { number: 3, state: 'OPEN', base: 'main', head: A, body: 'b' });
  assert.throws(() => askIn()('issue', 5, ['body']), (/** @type {any} */ e) => /HTTP 502/.test(e.stderr));
  /** @type {string[][]} */
  const calls = [];
  ownPr((args) => (calls.push(args), row), 'fix/x');
  assert.deepEqual(calls[0].slice(0, 4), ['pr', 'view', 'fix/x', '--json'], "gh's own reading of a branch, never a list by its name");
});
