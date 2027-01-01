import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { loadConfig } from '../../lib/config.mjs';
import { renderBuild } from '../cloud-checkout.mjs';
import { NAMES_ENV } from '../../lib/test-names.mjs';
import { scopeColumns } from '../../quality/testRuns.mjs';
import { runScope } from '../run-scope.mjs';
import { productSettings } from './fixtures/product.mjs';

const ci = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(ci, 'coverage-daily.sh');
const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' };

const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
/** @param {Record<string, string>} [names] @param {ReturnType<typeof productSettings>} [settings] the fixture product's, where this repository's product file would name the trains */
const build = (names = NAMES_ENV, settings = undefined) => JSON.parse(renderBuild(fs.readFileSync(path.join(ci, 'nightly-train-build.json'), 'utf8'), loadConfig({ root: null, env: names, ...(settings ? { settings } : {}) })));

/**
 * One step of the rendered build as Cloud Build runs it ($$ to $), /workspace in `ws`, `remote` in place of GitHub.
 * @param {string} id @param {{ ws: string, bin?: string, remote?: string, env?: Record<string, string>, names?: Record<string, string>, settings?: ReturnType<typeof productSettings> }} o
 */
const step = (id, { ws, bin, remote = '', env = {}, names, settings }) => {
  const body = build(names, settings)
    .steps.find((s) => s.id === id)
    .args[1].replace(/(?<!\$)\$BUILD_ID/g, 'b-1828')
    .replaceAll('$$', '$')
    .replace(/git@github\.com:\S+?\.git/, remote)
    .replaceAll('/tmp/known_hosts', path.join(ws, 'known_hosts'))
    .replaceAll('/workspace', ws);
  const r = spawnSync('bash', ['-c', body], { env: { ...process.env, ...GIT_ENV, ...env, PATH: bin ? `${bin}:${process.env.PATH}` : process.env.PATH }, encoding: 'utf8' });
  return { status: r.status, log: r.stdout + r.stderr };
};

const origin = (trains) => {
  const d = tmp('nt-1828-git-');
  const work = path.join(d, 'work');
  fs.mkdirSync(path.join(work, 'rational-trains', 'ci'), { recursive: true });
  git(d, 'init', '-q', '-b', 'main', work);
  fs.writeFileSync(path.join(work, 'rational-trains', 'ci', 'x.mjs'), '0\n');
  git(work, 'add', '.');
  git(work, 'commit', '-qm', 'base');
  git(work, 'switch', '-qc', 'train/0.5.38');
  git(work, 'commit', '-q', '--allow-empty', '-m', 'released car');
  git(work, 'switch', '-q', 'main');
  git(work, 'merge', '-q', '--no-ff', '-m', 'release 0.5.38', 'train/0.5.38');
  for (const [name, ahead] of trains) {
    git(work, 'switch', '-qc', name, 'main');
    for (let i = 0; i < ahead; i += 1) git(work, 'commit', '-q', '--allow-empty', '-m', `${name} car ${i}`);
    git(work, 'switch', '-q', 'main');
  }
  const bare = path.join(d, 'origin.git');
  git(d, 'clone', '-q', '--bare', work, bare);
  return { d, bare, head: (b) => git(work, 'rev-parse', '--short=8', b) };
};

test('#1828 the clone step takes the newest train branch ahead of main, and the lay step gives it a full selection', () => {
  const repo = origin([['train/0.5.9', 1], ['train/0.5.39', 2], ['train/0.5.40', 0]]);
  try {
    const ws = path.join(repo.d, 'ws');
    fs.mkdirSync(ws);
    const r = step('clone', { ws, remote: repo.bare, env: { DEPLOY_KEY: 'k' } });
    assert.equal(r.status, 0, r.log);
    assert.equal(fs.readFileSync(path.join(ws, 'branch'), 'utf8'), 'train/0.5.39\n');
    assert.equal(fs.readFileSync(path.join(ws, 'commit'), 'utf8').trim(), repo.head('train/0.5.39'));
    assert.equal(git(path.join(ws, 'src'), 'branch', '--show-current'), 'train/0.5.39');
    assert.equal(git(path.join(ws, 'src'), 'rev-parse', '--short=8', 'origin/main'), repo.head('main'));
    assert.equal(git(path.join(ws, 'src'), 'rev-parse', '--short=8', git(path.join(ws, 'src'), 'merge-base', 'HEAD', 'origin/main')), repo.head('main'));
    assert.equal(git(path.join(ws, 'src'), 'rev-parse', '--is-shallow-repository'), 'false');
    assert.match(r.log, /== train\/0\.5\.39 at [0-9a-f]{8}, the newest train branch ahead of main \(train\/0\.5\.9 train\/0\.5\.39\)/);
    const laid = step('lay', { ws });
    assert.equal(laid.status, 0, laid.log);
    const { selection, related } = runScope({ text: fs.readFileSync(path.join(ws, 'src', 'rational-trains', 'ci', 'test-selection.json'), 'utf8'), root: ws });
    assert.deepEqual([selection.scope, selection.reason, related], ['full', 'the nightly runs the whole suite on the train branch', []]);
    assert.equal(scopeColumns(selection, 120).scope, 'full', "the journal's row reads scope=full");
  } finally {
    fs.rmSync(repo.d, { recursive: true, force: true });
  }

  const idle = origin([['train/0.5.40', 0]]);
  try {
    const ws = path.join(idle.d, 'ws');
    fs.mkdirSync(ws);
    const r = step('clone', { ws, remote: idle.bare, env: { DEPLOY_KEY: 'k' } });
    assert.equal(r.status, 0, r.log);
    assert.equal(fs.readFileSync(path.join(ws, 'branch'), 'utf8'), '\n');
    assert.match(r.log, /== no train branch is ahead of main: no train is running, nothing to test/);
    assert.ok(!fs.existsSync(path.join(ws, 'src')), 'nothing is cloned to test');
    for (const id of ['lay', 'runner']) assert.equal(step(id, { ws }).status, 0, `the ${id} step skips`);
    const unread = step('clone', { ws: path.join(idle.d, 'ws2'), remote: path.join(idle.d, 'missing.git'), env: { DEPLOY_KEY: 'k' } });
    assert.notEqual(unread.status, 0, 'a remote that cannot be read fails the build');
  } finally {
    fs.rmSync(idle.d, { recursive: true, force: true });
  }
});

/**
 * The rendered tests step with `branch` in /workspace/branch, with stand-in docker and curl.
 * @param {{ branch: string, rc?: number, names?: Record<string, string>, settings?: ReturnType<typeof productSettings> }} o
 */
const testsStep = ({ branch, rc = 0, names, settings }) => {
  const d = tmp('nt-1828-tests-');
  const ws = path.join(d, 'ws');
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'branch'), `${branch}\n`);
  fs.writeFileSync(path.join(ws, 'commit'), 'abc12345\n');
  fs.writeFileSync(path.join(ws, 'tag'), 't1\n');
  fs.writeFileSync(path.join(d, 'summary.json'), JSON.stringify({ verdict: rc ? 'FAILED' : 'PASSED', tests: { total: 10, passed: 7, failed: 3, skipped: 0 } }, null, 2));
  fs.writeFileSync(path.join(d, 'docker'), `#!/usr/bin/env bash\n[ "$1" = run ] || exit 0\nprintf '%s\\n' "$@" > "${d}/docker.args"\nmkdir -p "${ws}/src/report" && cp "${d}/summary.json" "${ws}/src/report/summary.json"\nexit ${rc}\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(d, 'curl'), `#!/usr/bin/env node\nconst fs = require('fs');\nconst a = process.argv.slice(2);\nfs.writeFileSync(${JSON.stringify(path.join(d, 'curl.json'))}, JSON.stringify({ args: a, config: fs.readFileSync(a[a.indexOf('-K') + 1], 'utf8'), body: fs.readFileSync(0, 'utf8') }));\n`, { mode: 0o755 });
  const topic = 'secret-topic-1828';
  const r = step('tests', { ws, bin: d, env: { NTFY_TOPIC: topic, APP_ENV: 'x' }, names, settings });
  const read = (f) => (fs.existsSync(path.join(d, f)) ? fs.readFileSync(path.join(d, f), 'utf8') : null);
  const out = { ...r, args: read('docker.args')?.trim().split('\n') ?? null, curl: read('curl.json') && JSON.parse(read('curl.json')), topic };
  fs.rmSync(d, { recursive: true, force: true });
  return out;
};

test("#1828 the tests step runs the train branch whole, and a red night is pushed", () => {
  const b = build();
  assert.deepEqual(b.steps.find((s) => s.id === 'tests').secretEnv, ['APP_ENV', 'NTFY_TOPIC']);
  assert.deepEqual(b.tags, ['app-tests', 'nightly-train']);

  const green = testsStep({ branch: 'train/0.5.39' });
  assert.equal(green.status, 0, green.log);
  assert.equal(green.curl, null);
  for (const arg of ['RUN_LABEL=nightly-train', 'RUN_BRANCH=train/0.5.39', 'RUN_COMMIT=abc12345']) assert.ok(green.args.includes(arg), arg);
  assert.match(green.args.find((a) => a.startsWith('RUN_DIR=')), /^RUN_DIR=\S+_train-0\.5\.39_abc12345_nightly$/);
  assert.ok(!green.args.some((a) => a.startsWith('VITEST_COVERAGE')), 'uninstrumented');

  const red = testsStep({ branch: 'train/0.5.39', rc: 1 });
  assert.equal(red.status, 1, 'the build fails with the tests');
  assert.match(red.curl.body, /^nightly-train red on train\/0\.5\.39 abc12345: 3 failed tests, report https:\/\/storage\.cloud\.google\.com\/\S+_train-0\.5\.39_abc12345_nightly\/report\.html\n$/);
  assert.equal(red.curl.config, `url = "https://ntfy.sh/${red.topic}"\n`);
  assert.ok(!red.curl.args.some((a) => a.includes(red.topic)) && !red.log.includes(red.topic), 'the topic is on no command line and in no log');

  const idle = testsStep({ branch: '', rc: 1 });
  assert.equal(idle.status, 0);
  assert.equal(idle.args, null, 'no train: nothing runs');
});

// protects: #651 the nightly report's heading carries the display name, whatever its characters, and an unset one stays unset
test('#651 the tests step hands the display name to the run as one argument, empty when unset', () => {
  assert.ok(testsStep({ branch: 'train/0.5.39' }).args.includes(`RUN_SYSTEM_NAME=${NAMES_ENV.RT_SYSTEM_NAME}`));
  const odd = `Bob's "$HOME" \\ $(id) trains`;
  assert.ok(testsStep({ branch: 'train/0.5.39', names: { ...NAMES_ENV, RT_SYSTEM_NAME: odd } }).args.includes(`RUN_SYSTEM_NAME=${odd}`));
  const { RT_SYSTEM_NAME: _, ...unnamed } = NAMES_ENV;
  assert.ok(testsStep({ branch: 'train/0.5.39', names: unnamed, settings: productSettings(unnamed) }).args.includes('RUN_SYSTEM_NAME='));
});

const daily = (verb, env = {}) => {
  const d = tmp('nt-1828-sh-');
  const log = path.join(d, 'gcloud.log');
  fs.writeFileSync(path.join(d, 'gcloud'), `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "${log}"\nfor a in "$@"; do case "$a" in /*.json) cp "$a" "${d}/$(basename "$a")";; esac; done\n[ "$1 $2" = "auth print-access-token" ] && echo t\ncase "$*" in *'value(httpTarget.body)'*) base64 < "${d}/coverage-daily-build.json" | tr -d '\\n'; exit 0 ;; esac\n[ "$3" = describe ] && exit 1\nexit 0\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(d, 'curl'), `#!/usr/bin/env node\nconst fs = require('fs');\nconst a = process.argv.slice(2);\nfs.copyFileSync(a[a.indexOf('--data-binary') + 1].slice(1), ${JSON.stringify(path.join(d, 'sent.json'))});\nprocess.stdout.write(JSON.stringify({ metadata: { build: { id: 'b-1828' } } }));\n`, { mode: 0o755 });
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !['RT_DEPLOYMENT', 'RT_APP_ENV_SECRET', 'RT_PRODUCT_FACTS', 'RT_NIGHTLY_CRON', 'RT_TIME_ZONE'].includes(k)));
  try {
    const r = spawnSync('bash', [script, verb], { env: { ...base, ...env, PATH: `${d}:${process.env.PATH}` }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const read = (f) => (fs.existsSync(path.join(d, f)) ? JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')) : null);
    const writes = fs.readFileSync(log, 'utf8').split('\n').filter((c) => / create http /.test(c));
    return { out: r.stdout, writes, sent: read('sent.json'), train: read('nightly-train-build.json') };
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
};

test("#1828 schedule writes the train run's job beside the coverage one, per deployment", () => {
  const zone = productSettings().get('timeZone');
  const first = daily('schedule', { RT_TIME_ZONE: zone });
  assert.deepEqual(first.writes.map((c) => c.split(' ')[4]), ['rt-coverage-daily', 'rt-nightly-train']);
  assert.match(first.writes[1], new RegExp(` --schedule 0 3 \\* \\* \\* --time-zone ${zone.replace('/', '\\/')} .*--message-body-from-file \\S+nightly-train-build\\.json `));
  assert.match(first.out, /== rt-nightly-train: created/);

  const named = daily('schedule', { RT_DEPLOYMENT: 'rational-delivery' });
  assert.deepEqual(named.writes.map((c) => c.split(' ')[4]), ['rt-rational-delivery-coverage-daily', 'rt-rational-delivery-nightly-train']);
  assert.match(named.train.availableSecrets.secretManager.find((s) => s.env === 'DEPLOY_KEY').versionName, /\/secrets\/rational-delivery-repo-deploy-key\//);

  const run = daily('run-train');
  assert.match(run.out, /== nightly-train build started: b-1828/);
  assert.deepEqual(run.sent.tags, ['app-tests', 'nightly-train']);
});
