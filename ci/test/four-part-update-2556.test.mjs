import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PRODUCT_FACTS_ENV, VERSION_LINE_ENV } from '../../lib/test-names.mjs';
import { FACTORY_REPO, SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { main as telemetry } from '../../quality/telemetry.mjs';
import { trialFolder } from '../../train/update-trial.mjs';
import { copySystem } from './fixtures/product.mjs';
import { update, receiverDeploy, receiverInputs } from '../../train/update.mjs';

const FROM = '0.8.7.1';
const TO = '0.8.7';
const SOURCE = 'example-owner/example-system';

test('[2556-C1] a product rolls back 0.8.7.1 through a legacy 0.8.7 release tool and records both versions and the direction', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rollback-release-2556-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const realGit = process.env.PATH.split(path.delimiter).map((p) => path.join(p, 'git')).find((p) => fs.existsSync(p));
  assert.ok(realGit);
  // The blank product ignores nothing. Its ignore probe is unrelated to release-tool compatibility.
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nif [ "$1" = check-ignore ]; then exit 1; fi\nexec '${realGit.replaceAll("'", "'\\''")}' "$@"\n`, { mode: 0o755 });
  const savedPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${savedPath}`;
  t.after(() => { process.env.PATH = savedPath; });
  const pinned = Object.fromEntries(Object.keys({ ...PRODUCT_FACTS_ENV, ...VERSION_LINE_ENV }).map((k) => [k, process.env[k]]));
  for (const k of Object.keys(pinned)) delete process.env[k];
  t.after(() => { for (const [k, v] of Object.entries(pinned)) if (v !== undefined) process.env[k] = v; });
  // Files preserve child output in sandboxes that cannot poll subprocess pipes.
  let serial = 0;
  const execute = (cmd, args, options = {}) => {
    const output = path.join(dir, `stdout-${++serial}`);
    const error = path.join(dir, `stderr-${serial}`);
    const out = fs.openSync(output, 'w');
    const err = fs.openSync(error, 'w');
    let r;
    try {
      r = spawnSync(cmd, args, { cwd: options.cwd, timeout: 30_000,
        env: { ...process.env, ...options.env, GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.test', GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.test' },
        stdio: ['ignore', out, err] });
    } finally { fs.closeSync(out); fs.closeSync(err); }
    return { status: r.status, stdout: fs.readFileSync(output, 'utf8'), stderr: fs.readFileSync(error, 'utf8') || (r.error?.message ?? '') };
  };
  const git = (cwd, ...args) => {
    const r = execute('git', args, { cwd });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const system = copySystem(path.join(dir, 'system'), { tests: false });
  const tool = path.join(system, 'train/update-release.mjs');
  const modern = fs.readFileSync(tool, 'utf8');
  // Preserve the actual writer, restoring the historical CLI's three-part validation.
  const legacy = modern.replace('isRelease(a.from)', '/^\\d+\\.\\d+\\.\\d+$/.test(a.from ?? "")')
    .replace('isRelease(a.to)', '/^\\d+\\.\\d+\\.\\d+$/.test(a.to ?? "")');
  assert.notEqual(legacy, modern);
  git(system, 'init', '-q', '-b', 'main');
  for (const version of [TO, FROM]) {
    fs.writeFileSync(tool, version === TO ? legacy : modern);
    fs.writeFileSync(path.join(system, 'VERSION'), `${version}\n`);
    fs.writeFileSync(path.join(system, 'CHANGELOG.md'), `# Changelog\n\n## ${version} — 2026-12-19\n\n- **Release** (#2556).\n`);
    git(system, 'add', '.');
    git(system, 'commit', '-qm', version);
    git(system, 'tag', `v${version}`);
  }
  const target = path.join(dir, 'target');
  git(dir, 'clone', '-q', '--branch', `v${TO}`, system, target);
  const refused = execute(process.execPath, [path.join(target, 'train/update-release.mjs'), '--from', FROM, '--to', TO, '--source', SOURCE]);
  assert.equal(refused.status, 2, refused.stderr);
  const repo = path.join(dir, 'product');
  fs.cpSync(fileURLToPath(new URL('fixtures/blank-product', import.meta.url)), repo, { recursive: true });
  fs.appendFileSync(path.join(repo, 'rational-trains.product.conf'), '\nRT_VERSION_FILE=VERSION\nRT_VERSION_LINE=1.0\nRT_VERSION_MANIFEST=none\nRT_NOTES_CHANGELOG=CHANGELOG.md\nRT_NOTES_CLIENT=release-notes.md\nRT_NOTES_GENERATE=none\nRT_RELEASE_TEXT_CHECK=none\nRT_STATIC_BASELINES=none\n');
  fs.writeFileSync(path.join(repo, 'VERSION'), '1.0.0.0\n');
  fs.writeFileSync(path.join(repo, 'CHANGELOG.md'), '# Changelog\n\n<!-- new entries go directly below this line -->\n\n## 1.0.0.0\n\n- First release.\n');
  fs.writeFileSync(path.join(repo, 'release-notes.md'), '<!--\nrelease notes\n-->\n\n## 1.0.0.0\n\nFirst release.\n');
  git(repo, 'init', '-q', '-b', 'main');
  const refreshed = execute(process.execPath, [path.join(systemRoot(), 'ci/copy-refresh.mjs'), '--root', repo, '--to', `v${FROM}`, '--source', SOURCE, '--from', system]);
  assert.equal(refreshed.status, 0, refreshed.stderr);
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'product with hotfix installed');
  const origin = path.join(dir, 'origin.git');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  const productUrl = 'https://github.com/example-owner/example-product.git';
  git(repo, 'remote', 'add', 'origin', productUrl);
  git(repo, 'config', `url.${origin}.insteadOf`, productUrl);
  git(repo, 'push', '-q', 'origin', 'main');
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  const lines = [];
  const releaseRuns = [];
  let pr = null;
  const gh = (args) => {
    const url = args.find((a) => a.startsWith('repos/'));
    if (url === `repos/${SOURCE}/git/matching-refs/tags/v`) return `refs/tags/v${TO}\nrefs/tags/v${FROM}\n`;
    const tag = url && /contents\/CHANGELOG\.md\?ref=(v[\d.]+)$/.exec(url)?.[1];
    if (tag) return git(system, 'show', `${tag}:CHANGELOG.md`);
    if (args[0] === 'pr' && args[1] === 'create') {
      pr = Object.fromEntries(['--head', '--title', '--body'].map((flag) => [flag, args[args.indexOf(flag) + 1]]));
      return 'https://github.com/example-owner/example-product/pull/7\n';
    }
    assert.fail(`unexpected gh: ${args.join(' ')}`);
  };
  const run = (cmd, args, options) => {
    if (args[0]?.endsWith('train/deployment.mjs')) return { status: 0, stdout: '  ✅ settings\n', stderr: '' };
    if (args[0]?.endsWith('ci/system-smoke.mjs')) return { status: 0, stdout: 'system smoke: ok\n', stderr: '' };
    if (args[0]?.endsWith('train/update-release.mjs')) releaseRuns.push(args);
    return execute(cmd, args, options);
  };
  const code = await update({ root: repo, to: `v${TO}`, from: system, home, deployment: null,
    env: { ...process.env, HOME: home }, gh, run, ask: async () => false, log: (s) => lines.push(s) });
  assert.equal(code, 0, lines.join('\n'));
  assert.ok(pr, 'the rollback opens its product PR');
  assert.equal(pr['--title'], `Rational Trains ${FROM} → ${TO} (rollback)`);
  assert.ok(releaseRuns.some((a) => a[a.indexOf('--from') + 1] === FROM && a[a.indexOf('--to') + 1] === TO));
  const trial = path.join(dir, trialFolder(repo));
  assert.equal(fs.readFileSync(path.join(trial, SYSTEM_FOLDER, 'VERSION'), 'utf8').trim(), TO);
  assert.equal(fs.readFileSync(path.join(trial, 'VERSION'), 'utf8').trim(), '1.0.0.1');
  assert.match(fs.readFileSync(path.join(trial, 'CHANGELOG.md'), 'utf8'), /Rational Trains 0\.8\.7\.1 → 0\.8\.7[^\n]*rolled back to the release before 0\.8\.7\.1/);
  assert.match(fs.readFileSync(path.join(trial, 'release-notes.md'), 'utf8'), /## 1\.0\.0\.1/);
  assert.equal(git(origin, 'show', `${pr['--head']}:VERSION`), '1.0.0.1');
});

for (const [before, target] of [['0.8.7', '0.8.7.1'], ['0.8.7.1', '0.8.8']]) {
  test(`[2556-L2] receiver deploy ${before} → ${target} compares and verifies versions through real --health parsing`, async () => {
    const env = { ...process.env, RT_GCP_PROJECT: 'example-project', RT_TELEMETRY_URL: 'https://receiver.example.test/v1/' };
    // Run the same CLI handler as the subprocess. Only the HTTP response is a stand-in.
    const health = async (version) => {
      let stdout = '';
      let stderr = '';
      const status = await telemetry(['--health'], { env,
        fetchImpl: async (url) => {
          assert.equal(url, 'https://receiver.example.test/v1/health');
          return Response.json({ ok: true, version, supported: [1, 2] });
        }, out: (s) => { stdout += s; }, err: (s) => { stderr += s; } });
      assert.equal(status, 0, stderr);
      return { status, stdout, stderr };
    };
    const [initial, after] = await Promise.all([health(before), health(target)]);
    const calls = [];
    let deployed = false;
    const spawn = (cmd, args) => {
      calls.push([cmd, ...args]);
      if (cmd === process.execPath) {
        assert.deepEqual(args, [path.join(systemRoot(), 'quality/telemetry.mjs'), '--health']);
        return deployed ? after : initial;
      }
      if (cmd === 'git') return { status: 1, stdout: '', stderr: '' };
      if (cmd === 'gcloud') return { status: 0, stdout: JSON.stringify([{ metadata: { labels: { 'cloud.googleapis.com/location': 'europe-west4' } }, spec: { template: { spec: { containers: [{ args: ['--front=worker'] }] } } } }]), stderr: '' };
      assert.equal(cmd, 'bash');
      deployed = true;
      return { status: 0, stdout: '', stderr: '' };
    };
    const result = receiverDeploy({ worktree: systemRoot(), repo: FACTORY_REPO, version: target, env }, spawn);
    assert.deepEqual(result, { ok: true, line: `v${target} deployed over v${before} (rt-telemetry in europe-west4 of example-project, behind the worker front)` });
    assert.deepEqual(calls.find((c) => c[0] === 'git'), ['git', '-C', systemRoot(), 'diff', '--quiet', `v${before}`, 'HEAD', '--', ...receiverInputs(systemRoot())]);
    assert.equal(calls.filter((c) => c[0] === 'bash').length, 1);
    assert.equal(calls.filter((c) => c[0] === process.execPath).length, 2);
  });
}
