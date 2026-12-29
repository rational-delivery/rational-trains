// @ts-check
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { formatRecord, hashes } from '../copy-integrity.mjs';
import { stateDir } from '../../lib/files.mjs';
import { PIN_FILE, pinText } from '../../lib/pin.mjs';
import { COPY_FILE, PUBLIC_SOURCE, releasesDir, SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { beginUpgrade, endUpgrade, readUpgrade, setEntry } from '../../train/upgrade-record.mjs';
import { putAll } from './fixtures/laid-release.mjs';
import { copySystem } from './fixtures/product.mjs';

const [R1, R2, R3] = ['0.9.0', '0.9.1', '0.9.2'];
const COMMAND = 'rt upgrade --deployment first';
const BRANCH = `rational-trains/v${R3}`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'move-after-rollback-2850-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const read = (/** @type {string} */ file) => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
/** @param {string} cwd @param {string[]} args */
function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8', timeout: 120_000 });
  assert.equal(r.status, 0, r.stderr || String(r.error));
  return r.stdout.trim();
}
/** @param {{ repo: string, wt: string, origin: string }} p */
const unmoved = (p) => [git(p.origin, 'for-each-ref'), git(p.repo, 'worktree', 'list'), git(p.repo, 'status', '--porcelain'), git(p.wt, 'rev-parse', 'HEAD'), git(p.wt, 'status', '--porcelain')];
const STAND_IN = `import fs from 'node:fs';
import { isMain } from '../lib/main.mjs';
export const MACHINE_AGAIN = 'node rational-trains/train/update.mjs --machine';
if (isMain(import.meta.url)) {
  fs.appendFileSync(process.env.HOME + '/move-calls', JSON.stringify(process.argv.slice(1)) + '\\n');
  if (process.argv[1].endsWith('update.mjs')) console.log(JSON.stringify({ state: 'updated', stage: 'activation', pr: null, why: null, command: null }));
}
`;
const codeFolders = new Set(['lib', 'train', 'ci', 'quality', 'cloud-reviewer', 'move', 'bin']);
const mover = copySystem(path.join(dir, 'mover'), { tests: false, skip: (rel) => rel.includes('/') ? !codeFolders.has(rel.split('/')[0]) : rel.startsWith('.') });
putAll(mover, { VERSION: `${R3}\n`, 'train/update.mjs': STAND_IN, 'train/catch-up.mjs': STAND_IN });

/** @param {string} root @param {string} version @param {boolean} pin */
function holds(root, version, pin) {
  for (const rel of [PIN_FILE, COPY_FILE, SYSTEM_FOLDER]) fs.rmSync(path.join(root, rel), { recursive: true, force: true });
  putAll(root, { '.gitignore': `rational-trains.env\n${pin ? 'rational-trains/\n' : ''}` });
  if (pin) putAll(root, { [PIN_FILE]: pinText({ release: version, manifest: '0'.repeat(64), source: PUBLIC_SOURCE }) });
  else {
    putAll(root, { [`${SYSTEM_FOLDER}/VERSION`]: `${version}\n`, [`${SYSTEM_FOLDER}/train/dispatch.sh`]: '#!/bin/sh\n' });
    putAll(root, { [COPY_FILE]: formatRecord({ source: PUBLIC_SOURCE, commit: 'c0ffee1', files: hashes(root) }) });
  }
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', version);
}

/** @param {{ version?: string, pin?: boolean, stage?: import('../../train/upgrade-record.mjs').Stage }} [o] */
function machine({ version = R1, pin = true, stage = 'trial' } = {}) {
  const base = fs.mkdtempSync(path.join(dir, 'case-'));
  const [repo, origin, wt, home, trial] = ['product', 'origin.git', 'dispatcher', 'home', 'rational-trains-update-product'].map((name) => path.join(base, name));
  fs.mkdirSync(repo);
  git(base, 'init', '-q', '-b', 'main', repo);
  putAll(repo, { 'rational-trains.product.conf': 'RT_GCP_PROJECT=none\nRT_APP_DIR=.\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\n' });
  holds(repo, version, pin);
  git(base, 'clone', '-q', '--bare', repo, origin);
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'fetch', '-q', 'origin');
  git(repo, 'worktree', 'add', '-q', '--detach', wt, 'origin/main');
  putAll(wt, { [`${SYSTEM_FOLDER}/VERSION`]: `${version}\n`, [`${SYSTEM_FOLDER}/train/dispatch.sh`]: '#!/bin/sh\n' });
  const release = path.join(releasesDir(home), R3);
  fs.mkdirSync(release, { recursive: true });
  fs.symlinkSync(mover, path.join(release, SYSTEM_FOLDER));
  putAll(release, { 'manifest.json': '{}\n' });
  const p = { base, repo, origin, wt, home, trial, envFile: path.join(repo, 'rational-trains.env') };
  const cron = path.join(p.base, 'crontab');
  fs.writeFileSync(cron, `#!/bin/sh\necho '4-59/20 * * * * ${p.wt}/${SYSTEM_FOLDER}/train/dispatch.sh --tick >> /dev/null 2>&1  # #706 train dispatcher'\n`, { mode: 0o755 });
  fs.appendFileSync(p.envFile, 'RT_GCP_PROJECT=none\n');
  const env = { ...process.env, HOME: home, RT_GCP_PROJECT: 'none', DISPATCH_CRONTAB: cron };
  beginUpgrade(p.home, {
    to: R3, by: 'person', kept: [], queued: {
      first: {
        state: 'failed', stage, from: R2, to: R3, by: 'person', move: null,
        waits: null, pr: null, why: 'the smoke failed', command: COMMAND, note: null,
        log: path.join(stateDir(p.home, null), 'upgrade.log'), tail: null,
        trial: { path: p.trial, branch: BRANCH }, session: null,
      },
    },
  });
  endUpgrade(p.home);
  return {
    ...p,
    run: (/** @type {string[]} */ ...args) => {
      const result = fs.mkdtempSync(path.join(base, 'result-'));
      const files = ['stdout', 'stderr'].map((name) => path.join(result, name));
      const fds = files.map((file) => fs.openSync(file, 'w'));
      try {
        const r = spawnSync(process.execPath, [path.join(systemRoot(), 'train/upgrade.mjs'), '--deployment', 'first', ...args], { cwd: p.home, env, stdio: ['ignore', fds[0], fds[1]], timeout: 120_000 });
        return { status: r.status, stdout: String(read(files[0])), stderr: String(read(files[1])) };
      } finally {
        fds.forEach((fd) => fs.closeSync(fd));
      }
    },
    record: () => readUpgrade(p.home),
    calls: () => (read(path.join(p.home, 'move-calls')) ?? '').split('\n').filter(Boolean).map((line) => /** @type {string[]} */ (JSON.parse(line))),
    env,
  };
}

/** @param {ReturnType<typeof machine>} p */
function unpins(p) {
  const r = p.run('--unpin');
  const text = r.stdout + r.stderr;
  assert.equal(r.status, 0, text);
  assert.doesNotMatch(text, /its update .* is begun and not ended/);
  assert.deepEqual(p.calls(), [
    [path.join(releasesDir(p.home), R3, SYSTEM_FOLDER, 'train/update.mjs'), '--root', p.repo, '--move', 'copy', '--unattended', '--json'],
    [path.join(releasesDir(p.home), R3, SYSTEM_FOLDER, 'train/catch-up.mjs'), '--repo', p.repo, '--to', R1],
  ], text);
  const entry = p.record()?.deployments.first;
  assert.deepEqual([entry?.state, entry?.move, entry?.from, entry?.to], ['updated', 'copy', R1, R1], text);
}

// protects: a stale failed update trapping a rolled-back deployment, while unfinished forward updates must still hold both moves (process)
test('with an ended update, the move fixture runs --unpin through its updater and catch-up', () => {
  const p = machine();
  const entry = p.record()?.deployments.first;
  assert.ok(entry);
  setEntry(p.home, 'first', { ...entry, state: 'updated', stage: null, session: null });
  unpins(p);
});

test('with an ended update, a rolled-back copy still fails the installed mover\'s release-readiness check', () => {
  const p = machine({ pin: false });
  const entry = p.record()?.deployments.first;
  assert.ok(entry);
  setEntry(p.home, 'first', { ...entry, state: 'updated', stage: null, session: null });
  const was = p.record();
  const r = p.run('--pin', '--yes');
  const text = r.stdout + r.stderr;
  assert.equal(r.status, 2, text);
  assert.match(text, new RegExp(`refused  not on ${R3.replaceAll('.', '\\.')}, the release this check is of:`));
  assert.deepEqual([p.record(), p.calls()], [was, []], text);
});

test('[2850-a80555] below the starting release of a failed trial, --unpin runs the move once that trial is gone', () => {
  const p = machine();
  assert.equal(read(path.join(p.wt, SYSTEM_FOLDER, 'VERSION'))?.trim(), R1);
  assert.equal(fs.existsSync(p.trial), false);
  unpins(p);
});

test('[2850-a80555] below the starting release, a fresh --pin reaches its release-readiness refusal and preserves the upgrade record', () => {
  const p = machine({ pin: false });
  const was = [p.record(), unmoved(p)];
  const r = p.run('--pin', '--yes');
  const text = r.stdout + r.stderr;
  assert.equal(r.status, 2, text);
  assert.match(text, new RegExp(`refused  not on ${R3.replaceAll('.', '\\.')}, the release this check is of:`));
  assert.match(text, /not ready: \d+ refused/);
  assert.doesNotMatch(text, /its update .* is begun and not ended/);
  assert.deepEqual([p.record(), unmoved(p), p.calls()], [...was, []], text);
});

test('[2850-a80555] a remaining failed-update trial names its drop command after rollback, and dropping it permits --unpin', () => {
  const p = machine();
  git(p.repo, 'worktree', 'add', '-q', '-b', BRANCH, p.trial, 'origin/main');
  const was = [p.record(), unmoved(p)];
  const r = p.run('--unpin');
  const text = r.stdout + r.stderr;
  assert.equal(r.status, 3, text);
  assert.deepEqual([p.record(), unmoved(p), p.calls()], [...was, []], text);
  assert.doesNotMatch(text, /its update .* is begun and not ended/);
  assert.ok(text.includes(`an update's trial, ${BRANCH}, is in ${p.trial}`), text);
  assert.ok(text.includes(`${COMMAND} goes on with it, or drop it first:`), text);
  const drop = /drop it first: (.+)/.exec(r.stdout)?.[1];
  assert.ok(drop, text);
  const dropped = spawnSync('sh', ['-c', drop], { cwd: p.home, env: p.env, encoding: 'utf8', timeout: 120_000 });
  assert.equal(dropped.status, 0, dropped.stdout + dropped.stderr);
  assert.equal(fs.existsSync(p.trial), false);
  assert.deepEqual(p.record(), was[0]);
  unpins(p);
});

for (const flag of ['--unpin', '--pin']) {
  test(`[2850-a8569f] ${flag} still holds a tick-activated update whose catch-up is unfinished`, () => {
    const p = machine({ version: R3, pin: flag === '--unpin', stage: 'catch-up' });
    const was = [p.record(), unmoved(p)];
    const r = p.run(flag, ...(flag === '--pin' ? ['--yes'] : []));
    const text = r.stdout + r.stderr;
    assert.equal(r.status, 3, text);
    assert.ok(text.includes(`its update from ${R2} to ${R3} is begun and not ended`), text);
    assert.ok(text.includes(`${COMMAND} ends it first`), text);
    assert.deepEqual([p.record(), unmoved(p), p.calls()], [...was, []], text);
  });

  test(`[2850-a8569f] ${flag} still holds an update when origin/main is ahead of the running release`, () => {
    const p = machine({ version: R2, pin: flag === '--unpin' });
    const other = path.join(p.base, 'other');
    git(p.base, 'clone', '-q', p.origin, other);
    holds(other, R3, flag === '--unpin');
    git(other, 'push', '-q', 'origin', 'main');
    const was = [p.record(), unmoved(p)];
    const r = p.run(flag, ...(flag === '--pin' ? ['--yes'] : []));
    const text = r.stdout + r.stderr;
    assert.equal(r.status, 3, text);
    assert.ok(text.includes(`its update from ${R2} to ${R3} is begun and not ended`), text);
    assert.ok(text.includes(`${COMMAND} ends it first`), text);
    assert.deepEqual([p.record(), unmoved(p), p.calls()], [...was, []], text);
  });
}
