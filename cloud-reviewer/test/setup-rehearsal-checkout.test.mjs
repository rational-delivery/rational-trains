import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { managerOf } from '../../ci/runner-tag.mjs';
import { DATE, dir, install, names, OWNER, PROJECT, stateOf, uninstallOf, world } from '../../ci/test/fixtures/rehearsal-world.mjs';
import { stateDir } from '../../lib/files.mjs';
import { OLD_MACHINE_NAMES, REGISTRY } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { REPO } from '../../lib/test-names.mjs';
import { outboxDir, tokenFile } from '../../quality/telemetry.mjs';
import { planOf } from '../../train/dispatch.mjs';
import { fileCanary, STATE } from '../../train/setup/rehearsal.mjs';
import { FIXTURE, NAME, PREFIX } from '../../train/setup/rehearsal-repos.mjs';
import { headOf, kindRefusal } from '../../train/signal.mjs';

// protects: the whole rehearsal on stand-ins: create, install to each stop and through it, the canary, the report, and a delete that leaves other names
test('#208 --create, --install with its stops and --resume, and --delete, end to end, with the report', async () => {
  const w = world();
  const [one, two] = names(2);
  const created = await w.run(['--create', '--owner', OWNER]);
  assert.equal(created.code, 0, created.text);
  for (const name of [one, two]) {
    assert.equal(execFileSync('git', ['--git-dir', path.join(w.hub, OWNER, `${name}.git`), 'ls-tree', '-r', '--name-only', 'main'], { encoding: 'utf8' }).trim().split('\n').sort().join(' '), 'README.md package-lock.json package.json src/cli.mjs src/pairs.mjs test/pairs.test.mjs');
    assert.equal(fs.readFileSync(path.join(w.hub, OWNER, `${name}.git.issues`), 'utf8'), '3');
  }
  assert.equal((await w.run(['--create', '--owner', OWNER])).code, 2);

  assert.match((await install(w, ['--project', PROJECT])).text, /refused, nothing done: --project makes no repository a cloud one/);
  assert.match((await install(w, ['--mode', 'local,cloud,local'])).text, /--mode names 3 modes for 2 repositories/);
  assert.match((await install(w, ['--mode', 'cloud'])).text, /a cloud repository needs --project/);
  const first = await install(w, ['--mode', 'local,cloud', '--project', PROJECT]);
  assert.equal(first.code, 3, first.text);
  assert.match(first.text, new RegExp(`⏳ ${one} machine: waiting for your terminal`));
  assert.ok(first.text.includes(`${path.join(w.scratch, one)}/rational-trains/train/dispatch.sh --install`), first.text);
  assert.match(first.text, /\(to do\) Claude Code does not trust the checkout yet/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(w.hub, `${one}.answers`), 'utf8')), { 'deployment.RT_DEPLOYMENT': one, 'deployment.journal': 'local', 'telemetry.sync': 'yes', 'machine-install.push': 'no', 'machine-install.follows': 'yes' }, '#1032: the session hook moves the checkout, so update.mjs leaves no pull line');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(w.hub, `${two}.answers`), 'utf8'))['deployment.RT_GCP_PROJECT'], PROJECT);
  for (const name of [one, two]) assert.equal(execFileSync('git', ['--git-dir', path.join(w.hub, OWNER, `${name}.git`), 'ls-tree', '--name-only', 'main'], { encoding: 'utf8' }).includes('rational-trains.copy'), true, name);
  for (const name of [one, two]) assert.match(execFileSync('git', ['--git-dir', path.join(w.hub, OWNER, `${name}.git`), 'show', 'main:rational-trains.product.conf'], { encoding: 'utf8' }), /^RT_VERSION_LINE=0\.1$/m, `${name}: the wizard's conf is on main`);
  assert.match(w.report(), /For your terminal:/);
  assert.ok(first.text.includes(`--project=${PROJECT}`), 'the terminal gets the exact command');
  assert.match(w.report(), /gcloud services enable bigquery\.googleapis\.com --project=<project>$/m, 'a project that holds the owner is redacted whole');
  assert.equal((await install(w)).code, 2, 'an install under way needs --resume');
  assert.match((await install(w, ['--resume', '--mode', 'local'])).text, new RegExp(`${two} is installed as cloud already`));

  w.install([one, two]);
  const asked = await install(w, ['--resume', '--project', PROJECT]);
  assert.equal(asked.code, 3, asked.text);
  assert.match(asked.text, new RegExp(`✅ ${one} machine: read back: dispatch.sh --status installed`));
  assert.match(asked.text, new RegExp(`✅ ${two} check: `));
  assert.match(asked.text, /⏳ .* proof: waiting for your yes: --install --resume --yes proof \(proof\.file\)/);
  assert.equal((await install(w, ['--resume', '--project', PROJECT, '--yes', 'proof'])).code, 3);
  assert.ok(w.calls().some((l) => l.includes('--only proof') && l.includes('--yes proof.file')));

  w.set({ proof: 'arrived' });
  const canary = await install(w, ['--resume', '--project', PROJECT, '--yes', 'proof,canary']);
  assert.equal(canary.code, 3, canary.text);
  assert.match(canary.text, new RegExp(`⏳ ${one} canary: the canary cart #20 is filed, every go box unticked`));
  assert.ok(!canary.text.includes(`${two} canary`), 'the cloud repository rides no canary');
  assert.ok(w.calls().some((l) => /^train\/setup\/rehearsal\.mjs --file-canary 1=src\/pairs\.mjs,2=src\/cli\.mjs --out /.test(l)));
  assert.match((await install(w, ['--resume', '--yes', 'canary'])).text, /#20 is not ready yet \(signal\.mjs: the go boxes are not all ticked\)/);
  w.set({ go: true });
  assert.match((await install(w, ['--resume', '--yes', 'canary'])).text, /the canary #20 rides \(draft → ready, waiting for running\)/);
  w.set({ canary: 'arrived' });
  const done = await install(w, ['--resume']);
  assert.equal(done.code, 0, done.text);
  assert.ok(w.calls().filter((l) => l.startsWith('quality/telemetry.mjs')).map((l) => l.trim()).join() === 'quality/telemetry.mjs --export,quality/telemetry.mjs --send');
  assert.ok(w.calls().some((l) => l.trim() === 'train/ride-check.mjs --train 20 --wait 240'));
  const report = w.report();
  for (const rung of ['clone', 'bootstrap', 'merge', 'wizard', 'conf', 'machine', 'check', 'proof', 'canary', 'telemetry', 'ride-check']) assert.match(report, new RegExp(`^\\| ${rung} \\| ✅ \\| \\d\\d:\\d\\d \\| `, 'm'), rung);
  assert.match(report, /ride-check:\n\n```\n✅ states: draft → ready → running → arrived/);
  assert.ok(!report.includes(OWNER) && !report.includes(PROJECT), 'no value of a setting in the report');

  execFileSync('git', ['init', '-q', '--bare', path.join(w.hub, OWNER, 'rt-rehearsal-notes.git')]);
  fs.mkdirSync(path.join(w.home, '.local', 'lib', OLD_MACHINE_NAMES.dir, one), { recursive: true });
  w.type([one, two, 'my-product', 'rt-rehearsal-notes']);
  w.onAsk = () => {
    for (const name of [one, two]) assert.ok(w.said.includes(`  ${uninstallOf(w, name)}`), name);
    assert.ok(!w.calls().some((l) => l.startsWith('gh repo delete')), 'the machine removal is printed before any delete');
    w.install([]);
    fs.rmSync(path.join(w.home, '.local', 'lib', OLD_MACHINE_NAMES.dir, one), { recursive: true });
  };
  const deleted = await w.run(['--delete', '--owner', OWNER]);
  assert.equal(deleted.code, 0, deleted.text);
  assert.deepEqual(w.calls().filter((l) => l.startsWith('gh repo delete')), [`gh repo delete ${OWNER}/${one} --yes`, `gh repo delete ${OWNER}/${two} --yes`]);
  assert.deepEqual(fs.readdirSync(path.join(w.hub, OWNER)).filter((f) => f.endsWith('.git')).sort(), ['my-product.git', 'rt-rehearsal-notes.git']);
  assert.equal(w.report(), report, 'the delete keeps the report');
  assert.match(deleted.text, /my-product: not a rehearsal repository of example-person, left alone/);
  assert.ok(!NAME.test('rt-rehearsal-notes') && NAME.test(one));
  const again = await w.run(['--create', '--owner', OWNER, '--count', '1']);
  assert.equal(again.code, 0, again.text);
  assert.deepEqual(stateOf(w).repos.map((/** @type {any} */ r) => r.name), [`${PREFIX}${DATE}-3`], '#672: an older clone keeps its number');
  assert.equal(w.report(), report, '#734: a second rehearsal of the day keeps the first one\'s report');
  assert.match(again.text, new RegExp(`the report: .*rehearsal-${DATE}-2\\.md$`, 'm'));
});

async function atTheTerminal() {
  const w = world();
  assert.equal((await w.run(['--create', '--owner', OWNER, '--count', '1'])).code, 0);
  assert.equal((await install(w)).code, 3);
  return w;
}

// protects: #603, the delete names the uninstall, and its leftovers check reads the telemetry folder, the token and the state folder
test('#603 --delete names the uninstall and finds the telemetry and state it left', async () => {
  const w = world();
  const [one] = names(1);
  assert.equal((await w.run(['--create', '--owner', OWNER, '--count', '1'])).code, 0);
  const state = stateDir(w.home, one);
  for (const file of [path.join(outboxDir({ home: w.home, deployment: one }), 'stamp'), tokenFile({ home: w.home, deployment: one }), path.join(state, 'journal.db'), path.join(state, 'reports', 'run-1', 'index.html'), path.join(state, 'heartbeat-3.json')]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'x\n');
  }
  w.type([one]);
  const r = await w.run(['--delete', '--owner', OWNER]);
  assert.equal(r.code, 1, r.text);
  assert.ok(r.text.includes(`  ${uninstallOf(w, one)}`), r.text);
  assert.ok(r.text.includes(`❌ ${one}: still on this machine: its telemetry folder, its telemetry token, in its state folder ${state}: heartbeat-3.json`), r.text);
});

// protects: a stand-in check with one ❌ stops the run at the check, with the check's own line, and nothing after it runs
test('#208 a rung that fails is ❌ with its line, and the run stops at it', async () => {
  const w = await atTheTerminal();
  const [one] = names(1);
  w.install([one]);
  w.set({ checkRed: true });
  const r = await install(w, ['--resume', '--yes', 'proof']);
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, new RegExp(`❌ ${one} check: 1 ❌: the labels: missing: P1`));
  assert.ok(!w.calls().some((l) => l.includes('--only proof')), 'nothing after the failed rung ran');
  assert.match(w.report(), /^\| check \| ❌ \| \d\d:\d\d \| 1 ❌: the labels: missing: P1 \|$/m);
});

// protects: a ready command that failed is ❌ at the proof rung, never a ✅ go that waits for a tick (#557)
test('#557 the proof rung is ❌ when its ready command failed', async () => {
  const w = await atTheTerminal();
  const [one] = names(1);
  w.install([one]);
  w.set({ proof: 'ticked' });
  const r = await install(w, ['--resume', '--yes', 'proof']);
  assert.equal(r.code, 1, r.text);
  assert.ok(w.calls().some((l) => l.includes('--only proof') && l.includes('--yes proof.ready')));
  assert.match(w.report(), /^\| proof \| ❌ \| \d\d:\d\d \| proof\.ready: failed \(no exit: a timeout, or no such program\); its output is not shown \|$/m);
});

// protects: with an empty crontab and no timer the install waits at the machine; a skipped command, or an untrusted conductors' folder (⚠️, #555), is not done at the read-back
test('#208 the machine rung: exit 3 with the commands, then the read-back of the stand-in crontab and systemctl', async () => {
  const w = await atTheTerminal();
  const [one] = names(1);
  const empty = await install(w, ['--resume']);
  assert.equal(empty.code, 1, empty.text);
  assert.match(empty.text, /machine: read back, still ❌: dispatch\.sh --status: not installed; the dispatcher's crontab line: no crontab line; the watchdog's timer, enabled: not enabled/);
  w.install([one], { timers: false });
  const skipped = await install(w, ['--resume']);
  assert.equal(skipped.code, 1, skipped.text);
  assert.match(skipped.text, /machine: read back, still ❌: the watchdog's timer, enabled: not enabled$/m);
  w.install([one]);
  w.set({ untrusted: true });
  const warned = await install(w, ['--resume']);
  assert.equal(warned.code, 1, warned.text);
  assert.match(warned.text, /machine: read back, still ❌: the conductors' folder, trusted in every Claude account \(#432\): main does not trust it/);
  w.set({ untrusted: false });
  const passed = await install(w, ['--resume']);
  assert.equal(passed.code, 3, passed.text);
  assert.match(passed.text, /✅ .* machine: read back/);
  assert.match(passed.text, /✅ .* check: 6 ✅, 0 ⚠️, 0 ❌/);
});

// protects: the canary is a cart of its two tasks, labelled, linked and drafted, on the fourth digit, from the real template
test('#208 --file-canary files a cart of the two tasks from the template', () => {
  /** @type {string[][]} */
  const calls = [];
  let body = '';
  const gh = (/** @type {string[]} */ args, /** @type {string | undefined} */ input) => {
    calls.push(args);
    const line = args.join(' ');
    if (line.startsWith('issue list')) return '[]';
    if (line === 'api user') return JSON.stringify({ id: 7, login: OWNER });
    if (line.includes('/milestones')) return '{"title":"Phase 1","dueOn":null}\n';
    if (line.startsWith('issue view')) return JSON.stringify({ title: `task ${args[2]}` });
    if (line.startsWith('issue edit') || line.startsWith('api -X POST')) return '';
    if (line.startsWith('issue create')) return ((body = String(input)), `https://github.com/${REPO}/issues/20\n`);
    if (/ --jq \.id$/.test(line)) return '9001\n';
    return assert.fail(`gh ${line}`);
  };
  const values = { repoOwner: 'example-owner', repoName: 'example-repo', versionLine: '0.5', productLabel: 'example-repo' };
  const settings = { get: (/** @type {string} */ k) => values[/** @type {keyof typeof values} */ (k)] ?? null, entry: (/** @type {string} */ k) => REGISTRY.find((e) => e.key === k), atLevel: () => null };
  const ran = [];
  const run = (/** @type {string} */ file, /** @type {string[]} */ args) => (ran.push([file, ...args].join(' ')), { status: 0, stdout: '#20 make-up: ready for the go\n' });
  const gitOk = (/** @type {string[]} */ args) => ({ status: 0, stdout: args[0] === 'rev-parse' ? 'c0ffee0123456789abcdef0123456789abcdef01\n' : args[0] === 'show' ? '0.5.3.0\n' : '' });
  const got = fileCanary('3=src/pairs.mjs,4=src/cli.mjs', {}, /** @type {any} */ ({ gh, git: gitOk, run, settings, env: {}, versionFile: 'VERSION' }));
  assert.deepEqual(got, { train: 20, lint: { ok: true, line: '#20 make-up: ready for the go' } });
  assert.equal(headOf(body).kind, 'cart');
  assert.equal(headOf(body).version, '0.5.3.1');
  assert.equal(kindRefusal(body, 20), null);
  assert.deepEqual(planOf(body, 20).order, [3, 4]);
  assert.match(body, /^\| 1 \| #3: task 3 \| — \| `src\/pairs\.mjs` \| medium \(issue\) \| ⏳ \|\n\| 2 \| #4: task 4 \| — \| `src\/cli\.mjs` \|/m);
  assert.match(body, /\*\*Short name:\*\* Canary\. /);
  assert.ok(!body.includes('Proof') && !body.includes('<What the train'));
  for (const n of ['3', '4']) assert.ok(calls.some((c) => c.join(' ') === `issue edit ${n} --repo ${REPO} --add-label example-repo --add-label P1 --milestone Phase 1`), n);
  assert.equal(calls.filter((c) => c[0] === 'api' && c[1] === '-X').length, 2);
  assert.deepEqual(ran.map((r) => r.split(' ').slice(1).join(' ')), ['--set-state 20 draft', '--train 20 --json']);
  assert.equal(calls.filter((c) => c[1] === 'create').length, 1, 'the tasks are the cars: only the cart is filed');
  assert.throws(() => fileCanary('3=src/pairs.mjs', {}, /** @type {any} */ ({ gh, git: gitOk, run, settings })), /takes two <issue>=<touches>/);
});

// protects: the runner's image installs the fixture product by its lockfile (runner-tag.mjs --manager), in step with its package.json; a copy keeps it (#957 G15)
test('#366 #957 the fixture product has a package-lock.json that matches its package.json, at a path a copy keeps', () => {
  const { files } = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  const at = fs.mkdtempSync(path.join(dir, 'product-'));
  for (const f of ['package.json', 'package-lock.json']) fs.writeFileSync(path.join(at, f), files[f]);
  assert.equal(managerOf(at), 'npm');
  const pkg = JSON.parse(files['package.json']);
  const { name, version, bin } = JSON.parse(files['package-lock.json']).packages[''];
  assert.deepEqual({ name, version, bin }, { name: pkg.name, version: pkg.version, bin: pkg.bin });
  assert.ok(!path.relative(systemRoot(), FIXTURE).split(path.sep).includes('test'));
});

// protects: a canary the journal has past ready (running) goes on to the ride, with no yes and no --set-state that would refuse it
test('#366 the canary rung reads its states first: past ready is done', async () => {
  const w = world();
  const [one] = names(1);
  fs.mkdirSync(path.join(w.scratch, one), { recursive: true });
  const rungs = Object.fromEntries(['clone', 'bootstrap', 'merge', 'wizard', 'conf', 'machine', 'check', 'proof'].map((r) => [r, { mark: '✅', at: `${DATE}T09:00:00.000Z`, text: 'done' }]));
  fs.writeFileSync(path.join(w.scratch, STATE), JSON.stringify({ date: DATE, owner: OWNER, repos: [{ name: one, tasks: [], mode: 'local', rungs, canary: 20 }] }));
  w.set({ state: 'running' });
  const r = await install(w, ['--resume']);
  assert.equal(r.code, 3, r.text);
  assert.match(r.text, /the canary #20 rides \(draft → ready → running, waiting for arrived\)/);
  assert.ok(!w.calls().some((l) => l.startsWith('train/signal.mjs')), 'no --set-state');
  assert.equal(stateOf(w).repos[0].ready, true);
});

// protects: a repository GitHub refused, or one gone from GitHub, never stays in the state to refuse the next --create
test('#366 the state holds only the repositories GitHub has', async () => {
  const w = world();
  const [one] = names(1);
  const bare = path.join(w.hub, OWNER, `${one}.git`);
  execFileSync('git', ['init', '-q', '--bare', bare]);
  const taken = await w.run(['--create', '--owner', OWNER, '--count', '1']);
  assert.equal(taken.code, 0, taken.text);
  assert.deepEqual(stateOf(w).repos.map((/** @type {any} */ r) => r.name), [`${PREFIX}${DATE}-2`], '#672: a name GitHub has is skipped');
  fs.rmSync(path.join(w.hub, OWNER, `${PREFIX}${DATE}-2.git`), { recursive: true });
  fs.rmSync(bare, { recursive: true });
  fs.writeFileSync(path.join(w.scratch, STATE), JSON.stringify({ date: DATE, owner: OWNER, repos: [{ name: one, tasks: [], rungs: {} }] }));
  const none = await w.run(['--delete', '--owner', OWNER]);
  assert.equal(none.code, 0, none.text);
  assert.deepEqual(stateOf(w).repos, []);
  const again = await w.run(['--create', '--owner', OWNER, '--count', '1']);
  assert.equal(again.code, 0, again.text);
});

// protects: the refusals that keep a rehearsal from touching anything: no state, no fixture's tasks, no prefix, a --walk out of order or outside the release check (#958)
test('#208 --install before --create and --delete with no rehearsal name are refused or touch nothing', async () => {
  const w = world();
  assert.equal((await install(w)).code, 2);
  const none = await w.run(['--delete', '--owner', OWNER]);
  assert.equal(none.code, 0, none.text);
  assert.match(none.text, /no repository of example-person has the rehearsal's name/);
  assert.ok(!w.calls().some((l) => l.startsWith('gh repo delete')));
  assert.equal((await w.run(['--create'])).code, 64);
  const ran = w.calls().length;
  for (const args of [['--create', '--owner', OWNER, '--walk', 'v0.1.0,v0.2.0'], ['--release-check', '--walk', 'v0.2.0,v0.1.0'], ['--release-check', '--walk', 'v0.1.0']]) assert.match((await w.run(args)).text, /refused, nothing done: --walk v<pre-bridge>,v<bridge>, the bridge the later, goes with --release-check/, args.join(' '));
  assert.equal(w.calls().length, ran, 'nothing ran');
});
