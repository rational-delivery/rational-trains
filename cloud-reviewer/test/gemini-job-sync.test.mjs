import { FAKE } from '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { inputsOf, leaseName, recordName, sync, versionLabel } from '../job-sync.mjs';
import { localStore } from '../../train/lease.mjs';
import { startFakeGcs } from './fake-gcs.mjs';
import { copySystem } from '../../ci/test/fixtures/product.mjs';

const REGION = 'europe-central2';
const T0 = Date.parse('2026-11-12T10:00:00Z');
const MIN = 60_000;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'job-sync-951-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
let n = 0;

/** A committed copy of the system at `version`, its deploy.sh naming the image's inputs. */
function copyAt(version) {
  const rt = path.join(dir, `rt-${++n}`);
  fs.mkdirSync(path.join(rt, 'cloud-reviewer'), { recursive: true });
  fs.writeFileSync(path.join(rt, 'VERSION'), `${version}\n`);
  fs.writeFileSync(path.join(rt, 'cloud-reviewer/deploy.sh'), 'image_paths=("$rt/cloud-reviewer" "$rt/VERSION")\n');
  const git = (...args) => execFileSync('git', ['-C', rt, ...args], { stdio: 'ignore', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', version);
  return { rt, version, inputs: inputsOf(rt) };
}

/** The locks bucket and the job, each deploy counted; a deploy lands its copy's labels unless told otherwise. */
function world() {
  const w = { store: localStore({ file: path.join(dir, `leases-${++n}.db`) }), labels: /** @type {any} */ (null), deploys: [] };
  const run = (copy, over = {}) =>
    sync({
      rt: copy.rt,
      store: w.store,
      describe: () => w.labels,
      deploy: async () => {
        w.deploys.push(copy.version);
        await over.during?.();
        if (over.land !== false) w.labels = { version: copy.version, inputs: copy.inputs };
        return { status: over.land === false || over.exit ? 1 : 0, why: null };
      },
      log: () => {},
      ...over,
    });
  const record = async () => JSON.parse((await w.store.read(recordName(REGION)))?.body ?? 'null');
  return { w, run, record };
}

/** The system as a committed checkout of its own: the cloud run's tree has no .git. */
const SYSTEM = copySystem(path.join(dir, 'system'), { tests: false });
for (const args of [['init', '-q'], ['add', '-A'], ['commit', '-qm', 'system']]) execFileSync('git', ['-C', SYSTEM, ...args], { stdio: 'ignore', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });

const NEW = copyAt('0.7.27');
const OLD = copyAt('0.7.26');

// protects: #951 an older deployment's update moving the shared job back, or an unchanged one rebuilding it
test('the newest version owns the job: an older copy never replaces a newer record, unchanged inputs deploy nothing', async () => {
  const { w, run, record } = world();
  const first = await run(NEW);
  assert.deepEqual([first.code, first.state, w.deploys], [0, 'deployed', ['0.7.27']], first.line);
  assert.deepEqual([(await record()).installed.version, (await record()).installed.inputs, (await record()).pending], ['0.7.27', NEW.inputs, null]);
  assert.equal(await w.store.read(leaseName(REGION)), null, 'the lease is released');

  const again = await run(NEW);
  assert.deepEqual([again.state, w.deploys.length], ['current', 1], again.line);

  const older = await run(OLD);
  assert.deepEqual([older.code, older.state, w.deploys.length], [0, 'older', 1], older.line);
  assert.match(older.line, /the job is v0\.7\.27's, newer than this copy's v0\.7\.26: the newest version owns it/);
  assert.equal((await record()).installed.version, '0.7.27', 'the record untouched');

  assert.deepEqual([(await run(OLD, { downgrade: 'v0.7.25' })).code, w.deploys.length], [2, 1], 'a downgrade names this copy');
  const down = await run(OLD, { downgrade: 'v0.7.26' });
  assert.deepEqual([down.state, (await record()).installed.version], ['deployed', '0.7.26'], down.line);

  w.labels = { version: '0.7.28', inputs: 'by-hand' };
  assert.equal((await run(NEW)).state, 'older', "a job newer than the record is the job's own version");
});

// protects: #951 two updates of one project deploying its one job at once
test('two concurrent runs deploy once, and a run while a deploy is out skips with its holder named', async () => {
  const { w, run } = world();
  const [a, b] = await Promise.all([run(NEW), run(OLD)]);
  assert.deepEqual([a.state, b.state, w.deploys], ['deployed', 'busy', ['0.7.27']], `${a.line}\n${b.line}`);

  const fresh = world();
  let inside;
  const during = () => fresh.run(NEW).then((r) => (inside = r));
  const out = await fresh.run(OLD, { during });
  assert.deepEqual([out.state, inside.state, fresh.w.deploys], ['deployed', 'busy', ['0.7.26']]);
  assert.match(inside.line, /^skipped: the first deployment's update deploys v0\.7\.26 under its lease until /);
});

// protects: #951 G7, a claim left pending by a crashed update counted as installed, or taken over while it may still land
test('a crash leaves a pending claim: skipped until its deadline, then dropped if it never landed or recorded if it did', async () => {
  for (const landed of [false, true]) {
    const { w, run, record } = world();
    const crashed = { operation: 'gone', holder: 'x', deployment: 'other', version: '0.7.27', taken_at: new Date(T0).toISOString(), expires_at: new Date(T0 + 10 * MIN).toISOString() };
    assert.ok((await w.store.create(leaseName(REGION), JSON.stringify(crashed))).ok);
    const pending = { version: '0.7.27', inputs: NEW.inputs, deployment: 'other', at: new Date(T0).toISOString(), operation: 'gone', deadline: new Date(T0 + 60 * MIN).toISOString() };
    assert.ok((await w.store.create(recordName(REGION), JSON.stringify({ installed: null, pending }))).ok);
    if (landed) w.labels = { version: '0.7.27', inputs: NEW.inputs };

    const early = await run(NEW, { now: () => T0 + 30 * MIN });
    assert.deepEqual([early.state, w.deploys.length], ['busy', 0], early.line);
    assert.match(early.line, /other's deployment of v0\.7\.27, started .+, may still land until 2026-11-12T11:00:00\.000Z/);

    const logged = [];
    const late = await run(NEW, { now: () => T0 + 90 * MIN, log: (l) => logged.push(l) });
    assert.equal(late.state, landed ? 'current' : 'deployed', late.line);
    assert.equal(w.deploys.length, landed ? 0 : 1);
    assert.match(logged[0], landed ? /it landed, recorded installed/ : /it never landed, dropped/);
    assert.deepEqual([(await record()).installed.deployment, (await record()).pending], [landed ? 'other' : null, null]);
  }
});

// protects: #951 a deploy whose labels never read back recorded as installed
test('a deploy that does not land fails, keeps the earlier claim and leaves nothing pending', async () => {
  const { w, run, record } = world();
  await run(OLD);
  const r = await run(NEW, { land: false });
  assert.deepEqual([r.code, r.state], [1, 'failed'], r.line);
  assert.match(r.line, /deploy\.sh exited 1, and the job's labels read 0\.7\.26, /);
  assert.deepEqual([(await record()).installed.version, (await record()).pending], ['0.7.26', null]);
  const late = await run(NEW, { exit: true });
  assert.deepEqual([late.code, late.state, (await record()).installed.version], [1, 'failed', '0.7.27'], 'landed, so recorded; deploy.sh failed, so said');
  assert.match(late.line, /its labels read back, but deploy\.sh exited 1/);
  assert.equal((await run(OLD, { env: { ...process.env, RT_GCP_PROJECT: 'none' } })).line, 'no cloud job: Google Cloud is off (RT_GCP_PROJECT=none)');
});

// protects: #951 the tool's own reading of the job through gcloud, and a dry run that writes
test('the CLI reads the labels through gcloud, writes nothing in --dry-run, and refuses a downgrade with no version', async () => {
  const fake = await startFakeGcs({ bucket: `${FAKE.project}-train-locks` });
  try {
    const answers = fs.mkdtempSync(path.join(dir, 'answers-'));
    const cli = (labels, ...args) => {
      fs.writeFileSync(path.join(answers, 'gcloud.out'), JSON.stringify({ metadata: { labels } }));
      const r = spawnSync(process.execPath, [path.join(SYSTEM, 'cloud-reviewer/job-sync.mjs'), ...args], { encoding: 'utf8', env: { ...process.env, GATE_LEASE_URL: fake.url, RT_STUB_ANSWERS: answers } });
      return { status: r.status, out: r.status === 2 ? null : JSON.parse(r.stdout.trim().split('\n').at(-1)), stderr: r.stderr };
    };
    const version = fs.readFileSync(path.join(SYSTEM, 'VERSION'), 'utf8').trim();
    const own = { 'rt-version': versionLabel(version), 'rt-inputs': inputsOf(SYSTEM) };
    assert.deepEqual(cli(own, '--dry-run').out, { code: 0, state: 'current', line: `current: the job runs v${version}, inputs ${own['rt-inputs']}: nothing deployed` });
    assert.match(cli({}, '--dry-run').out.line, new RegExp(`^would deploy v${version.replaceAll('.', '\\.')}, inputs [0-9a-f]{16}: the job runs an unlabelled image$`));
    assert.match(cli({ ...own, 'rt-version': versionLabel('99.0.0.1') }, '--dry-run').out.line, /the job is v99\.0\.0\.1's, newer than this copy's/, "#2548 a hotfix's label");
    assert.match(cli({ ...own, 'rt-version': 'v99-0-0-0' }, '--dry-run').out.line, /^would deploy/);
    assert.deepEqual((await fake.state()).log.filter((l) => !l.startsWith('GET ')), [], 'no write');
    assert.equal(cli({}, '--downgrade').status, 2);
  } finally {
    fake.close();
  }
});

const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };

// protects: #1049 L8, the factory and a product's copy of one release redeploying the shared job over each other
test("the inputs' hash of a release's tree equals its archived copy's, which ships no test/ folder", () => {
  const factory = path.join(dir, `factory-${++n}`);
  const files = {
    '.gitattributes': '**/test export-ignore\n',
    VERSION: '0.7.27\n',
    'cloud-reviewer/deploy.sh': 'image_paths=("$rt/cloud-reviewer" "$rt/lib" "$rt/VERSION")\n',
    'cloud-reviewer/review.mjs': 'export {};\n',
    'cloud-reviewer/test/review.test.mjs': 'export {};\n',
    'cloud-reviewer/test/fixtures/a.json': '{}\n',
    'lib/x.mjs': 'export {};\n',
    'lib/test/x.test.mjs': 'export {};\n',
  };
  for (const [file, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(factory, file)), { recursive: true });
    fs.writeFileSync(path.join(factory, file), body);
  }
  for (const args of [['init', '-q'], ['add', '-A'], ['commit', '-qm', 'release'], ['tag', 'v0.7.27']]) execFileSync('git', ['-C', factory, ...args], { stdio: 'ignore', env: ENV });
  const product = path.join(dir, `product-${++n}`);
  fs.mkdirSync(product);
  const tar = execFileSync('git', ['-C', factory, 'archive', '--format=tar', '--prefix=rational-trains/', 'refs/tags/v0.7.27']);
  execFileSync('tar', ['-x', '-C', product], { input: tar });
  for (const args of [['init', '-q'], ['add', '-A'], ['commit', '-qm', 'copy']]) execFileSync('git', ['-C', product, ...args], { stdio: 'ignore', env: ENV });
  const copy = path.join(product, 'rational-trains');
  assert.equal(fs.existsSync(path.join(copy, 'cloud-reviewer/test')), false, 'the copy ships no tests');
  assert.equal(inputsOf(copy), inputsOf(factory));

  fs.writeFileSync(path.join(factory, 'cloud-reviewer/review.mjs'), 'export const changed = 1;\n');
  execFileSync('git', ['-C', factory, 'commit', '-qam', 'changed'], { stdio: 'ignore', env: ENV });
  assert.notEqual(inputsOf(factory), inputsOf(copy), 'a shipped file still counts');
});

// protects: #1049 C11 = L9, a deploy stopped at its bound releasing its claim while the job deploy it sent may still land
test('a deploy stopped before it ended keeps its claim pending until its deadline, then its labels decide', async () => {
  const { w, run, record } = world();
  await run(OLD);
  const stopped = await run(NEW, { now: () => T0, deploy: async () => ({ status: null, why: 'stopped (SIGTERM) at its 45-minute bound' }) });
  assert.deepEqual([stopped.code, stopped.state], [1, 'failed'], stopped.line);
  assert.match(stopped.line, /deploy\.sh stopped \(SIGTERM\) at its 45-minute bound, .*: a deploy it sent may still land, so its claim stays pending until 2026-11-12T11:00:00\.000Z$/);
  assert.deepEqual([(await record()).installed.version, (await record()).pending?.version, (await record()).pending?.deadline], ['0.7.26', '0.7.27', '2026-11-12T11:00:00.000Z']);
  assert.equal(await w.store.read(leaseName(REGION)), null, 'the lease is released, the claim is not');

  const early = await run(NEW, { now: () => T0 + 50 * MIN });
  assert.deepEqual([early.state, w.deploys], ['busy', ['0.7.26']], early.line);

  w.labels = { version: '0.7.27', inputs: NEW.inputs };
  const late = await run(NEW, { now: () => T0 + 61 * MIN });
  assert.deepEqual([late.state, (await record()).installed.version, (await record()).pending], ['current', '0.7.27', null], late.line);
});

/** Whether `pid` runs, a zombie being gone; throws where `ps` gives no answer. */
function alive(pid, ps = 'ps') {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  const r = spawnSync(ps, ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' });
  if (r.error) throw new Error(`${ps} cannot be started, so whether process ${pid} is gone is unknown: ${r.error.message}`);
  const stat = r.stdout.trim();
  if (r.status === 1 && !stat && !r.stderr.trim()) return false;
  assert.equal(r.status, 0, `${ps} gave no answer on process ${pid}: ${r.stderr}`);
  return !stat.startsWith('Z');
}

// protects: a ps that cannot start read as "the process is gone", so a child left alive passes (process)
test('[2893-e4557f] a ps that cannot be started is a failure, and "no such process" is gone', () => {
  assert.equal(alive(process.pid), true);
  assert.throws(() => alive(process.pid, path.join(dir, 'no-ps')), /no-ps cannot be started/);
  const none = path.join(dir, 'ps-none');
  fs.writeFileSync(none, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  assert.equal(alive(process.pid, none), false);
});

// protects: #1049 C11, the bound stopping bash alone while the gcloud it started goes on deploying
test('the bound stops the whole deploy.sh process group, not bash alone', async (t) => {
  const { runDeploy } = await import('../job-sync.mjs');
  assert.equal(typeof runDeploy, 'function');
  const rt = path.join(dir, `group-${++n}`);
  fs.mkdirSync(path.join(rt, 'cloud-reviewer'), { recursive: true });
  const pidFile = path.join(rt, 'child.pid');
  fs.writeFileSync(path.join(rt, 'cloud-reviewer/deploy.sh'), `sleep 300 &\necho $! > ${JSON.stringify(pidFile)}\nwait\n`);
  const pause = globalThis.setTimeout;
  const until = async (met, what) => {
    for (const end = Date.now() + 60_000; !met(); await new Promise((r) => pause(r, 50))) assert.ok(Date.now() < end, what);
  };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const deploy = runDeploy({ rt, root: rt, env: process.env, timeoutMs: 1500 });
  let pid = 0;
  try {
    await until(() => fs.existsSync(pidFile) && /^\d+\n$/.test(fs.readFileSync(pidFile, 'utf8')), 'deploy.sh never started its child');
    pid = Number(fs.readFileSync(pidFile, 'utf8'));
    assert.equal(alive(pid), true, 'the child runs until the bound');
    t.mock.timers.tick(1500);
    const ran = await deploy;
    assert.equal(ran.status, null);
    assert.match(String(ran.why), /^stopped \(SIGTERM\) at its .*-minute bound$/);
    await until(() => !alive(pid), 'the child deploy.sh started is stopped with it');
  } finally {
    t.mock.timers.tick(1500);
    if (pid) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // already gone
      }
    }
  }
});
