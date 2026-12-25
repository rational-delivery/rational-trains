// Imported first: the made-up names, before the code it tests.
import { NAMES_ENV } from '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { copySystem } from './fixtures/product.mjs';
import { DOCKERFILE, runnerTag } from '../runner-tag.mjs';
import { LEGACY_HOME, moveState, OWN_STATE, STATE_HOME } from '../../lib/files.mjs';
import { tokenHolder, unauthorized } from '../../lib/gcloud.mjs';
import { JS } from '../../lib/seams/product-adapter.mjs';
import { PRODUCT_FILE, REGISTRY } from '../../lib/settings.mjs';
import { SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { backfill } from '../../quality/backfill-test-runs.mjs';
import { stampTrainCars } from '../../quality/prod-verify.mjs';
import { journalTables, tableSchema } from '../../quality/sqlite-schema.mjs';
import { doorbellFile, ownerBellFile } from '../../train/doorbell.mjs';
import { proofStep } from '../../train/setup/steps/95-proof.mjs';
import { main as wizard } from '../../train/setup/wizard.mjs';

const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = (name) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `rt-2339-${name}-`)));
  made.push(dir);
  return dir;
};
const write = (dir, files, mode = 0o644) => {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text, { mode });
  }
};

// protects: a new installation sent to a file with no reviewer list, and to a new session its tools do not need (integration)
test("[2339-68f48f] the finale names RT_CAR_REVIEWERS in the product file, and the session's own trains tools", async () => {
  const root = tmp('finale');
  write(root, { 'rational-trains/train/dispatch.sh': '' });
  const said = [];
  const settings = { get: (key) => ({ repoOwner: 'example-owner', repoName: 'example-repo', project: 'none', boardNumber: 'none' })[key] ?? null, entry: (key) => REGISTRY.find((e) => e.key === key), atLevel: () => null };
  const refuse = () => {
    throw new Error('no GitHub in this test');
  };
  const io = { root, home: root, env: {}, dryRun: false, tty: false, run: () => ({ status: 1, stdout: '', stderr: '' }), gh: refuse, say: (line) => said.push(line), ask: async () => false, settings: () => settings };
  await wizard(['--only', 'proof'], { io, steps: [proofStep({ read: (sql) => (sql.includes('trains_latest') ? [{ train_issue: 42, state: 'arrived', version: '0.5.4' }] : []), check: async () => [] })] });
  const text = said.join('\n');
  const off = said.find((line) => line.includes('Not on yet'));
  assert.ok(off?.includes(`\`RT_CAR_REVIEWERS\` in ${PRODUCT_FILE}`), text);
  assert.doesNotMatch(off, /rational-trains\.env/);
  assert.match(text, /To ask about your trains in chat, .*find the installation at their next call; a new session is needed only when the plugin's server was started on an older release/);
  assert.doesNotMatch(text, /cannot see it/);
});

// protects: an owner's waiting message, and the ids already taken, left in the old state folder by a move (integration)
test("[2339-eae6e5] a state move carries the doorbell's three files", () => {
  const home = tmp('state');
  const from = path.join(home, LEGACY_HOME);
  const names = [doorbellFile({ stateDir: from }, 12), ownerBellFile({ stateDir: from }, 12), path.join(from, 'doorbell-12.read.json')].map((file) => path.basename(file));
  assert.deepEqual(names, ['doorbell-12.json', 'doorbell-12.owner.json', 'doorbell-12.read.json']);
  write(from, { 'release.lock': '', ...Object.fromEntries(names.map((name) => [name, `{"was":"${name}"}`])) });
  const moved = moveState(home, { crontab: '' });
  for (const name of names) {
    assert.match(name, OWN_STATE);
    assert.ok(moved.includes(name), `${name}: ${moved}`);
    assert.equal(fs.readFileSync(path.join(home, STATE_HOME, name), 'utf8'), `{"was":"${name}"}`);
  }
  for (const name of ['doorbell-12.other.json', 'doorbell-x.owner.json']) assert.doesNotMatch(name, OWN_STATE);
});

const RUN = '2026-12-14T09-00-00Z_main_abc1234_0a1b2c';
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const SUMMARY = { commit: 'abc1234', branch: null, verdict: 'PASSED', startedAt: '2026-12-14T09:00:00Z' };
const VITEST = { testResults: [{ name: '/app/a.test.ts', status: 'passed', startTime: 1, endTime: 2, assertionResults: [{ status: 'passed' }] }] };

/** Storage and BigQuery holding one run not loaded yet: from the first request `at` names on, the first token is refused, or with `dead` every one. */
function cloud(at, { dead = false } = {}) {
  const rows = {};
  const refusals = [];
  let expired = false;
  const answer = (url, body) => {
    if (url.includes('/o?')) return { items: [{ name: `${RUN}/summary.json` }, { name: `${RUN}/vitest.json` }] };
    if (url.includes('summary.json')) return SUMMARY;
    if (url.includes('vitest.json')) return VITEST;
    const into = /\/tables\/(\w+)\/insertAll$/.exec(url)?.[1];
    if (into) (rows[into] ??= []).push(...body.rows.map((r) => r.json));
    if (into) return {};
    const table = /\/tables\/(\w+)$/.exec(url)?.[1];
    if (table) return { schema: { fields: journalTables().includes(table) ? tableSchema(table) : [] } };
    return { jobComplete: true, schema: { fields: [{ name: 'run_id' }] }, rows: [] };
  };
  const fetchImpl = async (input, init = {}) => {
    const url = String(input);
    const body = init.body == null ? null : JSON.parse(String(init.body));
    const token = init.headers.Authorization;
    expired ||= at.test(`${url} ${body?.query ?? ''}`);
    if (expired && (dead || token === 'Bearer t1')) {
      refusals.push(token);
      return json({ error: { code: 401, message: 'Invalid Credentials' } }, 401);
    }
    return json(answer(url, body));
  };
  let asked = 0;
  const tokens = tokenHolder({ token: () => `t${(asked += 1)}`, now: () => 0 });
  return { rows, refusals, fetchImpl, tokens, asked: () => asked };
}

const CALLS = { "a table's schema": /\/tables\/test_files $/, 'the run folders': /\/o\?/, 'the runs loaded': /SELECT DISTINCT run_id FROM `[^`]*test_runs`/, 'the files loaded': /SELECT DISTINCT run_id FROM `[^`]*test_files`/, 'a summary': /summary\.json/, "a run's files": /vitest\.json/, 'the file rows': /test_files\/insertAll/, 'the run row': /test_runs\/insertAll/ };

// protects: a long backfill stopped at the first token that expires, whichever call meets it (unit)
test('[2339-8beb4c] a 401 from storage or BigQuery renews the token once and the run is loaded; a second one stops the backfill', async (t) => {
  t.mock.method(console, 'log', () => {});
  for (const [what, at] of Object.entries(CALLS)) {
    const world = cloud(at);
    let priced = 0;
    await backfill({ tokens: world.tokens, fetchImpl: world.fetchImpl, prices: async () => void (priced += 1) });
    assert.ok(world.refusals.length > 0, `${what}: the first token was refused`);
    assert.equal(world.asked(), 2, `${what}: one renewal`);
    assert.deepEqual([world.rows.test_runs?.map((r) => r.run_id), world.rows.test_files?.map((r) => r.run_id), priced], [[RUN], [RUN], 1], what);
  }
  for (const what of ['the run folders', 'the runs loaded', 'the run row']) {
    const world = cloud(CALLS[what], { dead: true });
    await assert.rejects(backfill({ tokens: world.tokens, fetchImpl: world.fetchImpl, prices: async () => assert.fail('priced after a stop') }), /: 401/, what);
    assert.deepEqual(world.refusals, ['Bearer t1', 'Bearer t2'], what);
  }
  assert.ok(unauthorized(new Error('test_runs: its schema could not be read (401 Invalid Credentials), so nothing was written')), "a named deployment's schema read");
});

// protects: one failed token renewal leaving every released car's issue open and the train's status unwritten (unit)
test("[2339-65eac1] a renewal that throws for one car leaves that car unstamped and said; the next is stamped, the issues closed, the status written", async () => {
  const RELEASE = { number: 703, title: 'v0.5.1.0 train: Watchlist (#504)', state: 'MERGED', headRefName: 'train/0.5.1', baseRefName: 'main', createdAt: '2026-10-09T12:44:48Z', mergedAt: '2026-10-09T12:55:54Z', mergeCommit: { oid: 'a'.repeat(40) }, closingIssuesReferences: { nodes: [] }, namedIssue: { number: 504, createdAt: '2026-10-05T10:00:00Z' } };
  const node = (number, closes) => ({ number, title: `car ${number}`, headRefName: `feat/${closes}-x`, createdAt: '2026-10-09T03:17:50Z', closingIssuesReferences: { nodes: [{ number: closes, parent: { number: 504 } }] } });
  const gh = (args) => {
    if (args[1] === 'graphql' && args.join(' ').includes('base=train/0.5.1')) return { data: { repository: { pullRequests: { pageInfo: { hasNextPage: false }, nodes: [node(648, 548), node(650, 500)] } } } };
    if (/check-runs/.test(args[1])) return { check_runs: [] };
    throw new Error(`no answer here to gh ${args[1]}`);
  };
  for (const at of ['fields', 'summary']) {
    let asked = 0;
    const tokens = tokenHolder({ token: () => {
      if ((asked += 1) === 2) throw new Error('gcloud gave no access token\nmore');
      return `t${asked}`;
    }, now: () => 0 });
    const expired = (step, pr) => step === at && pr === 648;
    const [closed, status, lines] = [[], [], []];
    const r = await stampTrainCars(703, {
      post: true,
      gh,
      fetchImpl: () => ({ node: RELEASE }),
      subsImpl: () => ({ issues: [{ number: 548, state: 'OPEN' }, { number: 500, state: 'OPEN' }] }),
      recordImpl: async () => ({ ok: true }),
      fieldsImpl: async (pr) => (expired('fields', pr) ? { ok: false, error: 'query: 401 Invalid Credentials' } : { ok: true, values: {} }),
      summaryImpl: async (pr) => (expired('summary', pr) ? { ok: false, error: 'query: 401 Invalid Credentials' } : { ok: true, issue: pr }),
      sessionsImpl: async () => new Map(),
      statusImpl: async (train) => status.push(train),
      closeImpl: (args) => (closed.push(Number(args[2])), ''),
      tokens,
      fallbackTs: '2026-10-09T13:00:00Z',
      sleep: () => {},
      log: (line) => lines.push(line),
    });
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(r.cars.map((c) => [c.issue, c.ok, c.error]), [[548, false, 'gcloud gave no access token'], [500, true, null]], at);
    assert.ok(lines.includes('!! #548 not stamped: gcloud gave no access token'), lines.join('\n'));
    assert.deepEqual([closed, r.closed, status], [[548, 500], [548, 500], [504]], at);
  }
});

const TEMPLATE = ['FROM node:24', '# runner-tag.mjs: the package manager Node does not bring, at the version the product pins (#1936)', 'COPY manifests/ ./', "# runner-tag.mjs: the product's install, by its adapter and RT_INSTALL_FILTERS (#1936)", ''].join('\n');
const PNPM_LOCK = "lockfileVersion: '9.0'\n";
const PNPM_BLOCK = '# The version the root package.json pins (packageManager).\nRUN npm install -g pnpm@10.33.0 && npm cache clean --force\n';

/** A product whose image installs by a command. */
function commandProduct(files = {}) {
  const dir = tmp('image');
  write(dir, { [DOCKERFILE]: TEMPLATE, 'package.json': JSON.stringify({ name: 'acme', private: true, packageManager: 'pnpm@10.33.0' }), 'pnpm-lock.yaml': PNPM_LOCK, 'package-lock.json': '{"lockfileVersion":3,"packages":{}}\n', ...files });
  execFileSync('git', ['init', '-q', dir]);
  execFileSync('git', ['-C', dir, 'add', '-A']);
  return dir;
}
const imageOf = (dir, command, inputs = 'package.json', env = {}) => runnerTag({ root: dir, env: { RT_INSTALL_COMMAND: command, RT_INSTALL_INPUTS: inputs, ...env } });

// protects: an image without pnpm for a command that sets a variable first, and every product's image rebuilt by the mend (integration)
test("[2339-bc798a] CI=1 pnpm install gets pnpm's block; an unchanged JS product's tag is the one it had", () => {
  const dir = commandProduct();
  for (const command of ['CI=1 pnpm install --frozen-lockfile', "CI=1 NOTE='two words' FLAGS=\"a b\" pnpm install --frozen-lockfile"]) {
    const { dockerfile } = imageOf(dir, command);
    assert.ok(dockerfile.includes(PNPM_BLOCK), dockerfile);
    assert.ok(dockerfile.includes(`\nRUN ${command}\n`), dockerfile);
  }
  assert.ok(!imageOf(dir, 'CI=1 make pnpm').dockerfile.includes(PNPM_BLOCK), 'the word run, never an argument');
  const before = { 'pnpm install --frozen-lockfile': ['package.json pnpm-lock.yaml', 'db8d7fc02eed0850'], 'npm ci --ignore-scripts': ['package.json package-lock.json', 'a28602b6e3a4ee58'], 'make deps': ['package.json', '154e08e9d292042c'] };
  for (const [command, [inputs, tag]] of Object.entries(before)) assert.equal(imageOf(dir, command, inputs).tag, tag, command);
});

// protects: a custom adapter's scripts started by a pnpm its image never installed (integration)
test("[2339-5774f9] a scripts manager of pnpm gets its block under a command that names no manager, once, and none for a manager npm does not install", () => {
  const uv = { install: 'uv sync', run: { command: 'uv', separator: '' }, exec: ['uv', 'run'], filters: false };
  const dir = commandProduct({ 'pnpm.json': JSON.stringify({ ...JS, id: 'mine', scripts: 'pnpm' }), 'uv.json': JSON.stringify({ ...JS, id: 'py', managers: { ...JS.managers, uv }, scripts: 'uv' }) });
  const blocks = (command, adapter) => imageOf(dir, command, 'package.json', { RT_PRODUCT_ADAPTER: adapter }).dockerfile.split(PNPM_BLOCK).length - 1;
  assert.deepEqual([blocks('make deps', 'pnpm.json'), blocks('pnpm install', 'pnpm.json'), blocks('make deps', 'uv.json'), blocks('make deps', 'js')], [1, 1, 0, 0]);
});

/** A product holding the system's copy, its QA folder and a stand-in gcloud; no other tool of the machine's is started. */
function productBox(files) {
  const dir = tmp('product');
  copySystem(path.join(dir, SYSTEM_FOLDER), { tests: false });
  write(dir, {
    'package.json': '{"name":"acme","private":true}',
    'app/package.json': '{}',
    'qa/sweep-lib.mjs': 'export const allowedTarget = () => ({ ok: true });\n',
    'qa/e2e-lib.mjs': 'export const flowsFrom = () => [];\n',
    'qa/flows/index.mjs': 'export const FLOWS = [];\n',
    [`${SYSTEM_FOLDER}/ci/lib.sh`]: 'pack_source() { : > "$1/source.tgz"; }\nensure_runner() { echo runner:stand-in; }\n',
    ...files,
  });
  write(dir, { '.bin/gcloud': `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "${dir}/.gcloud"\nif [ "$1 $2 $3" = "beta builds submit" ]; then while [ $# -gt 0 ]; do [ "$1" = --config ] && cp "$2" "${dir}/.cloudbuild.yaml"; shift; done; exit 0; fi\nexit 1\n`, ...Object.fromEntries(['bq', 'npx', 'npm', 'pnpm', 'wrangler'].map((bin) => [`.bin/${bin}`, '#!/bin/sh\nexit 1\n'])) }, 0o755);
  execFileSync('git', ['init', '-q', dir]);
  execFileSync('git', ['-C', dir, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x']);
  const run = (command, args, vars = {}) => spawnSync(command, args, { cwd: dir, encoding: 'utf8', env: { PATH: `${path.join(dir, '.bin')}:${process.env.PATH}`, HOME: path.join(dir, '.home'), ...NAMES_ENV, RT_QUALITY_OFF: '1', ...vars } });
  const read = (rel) => (fs.existsSync(path.join(dir, rel)) ? fs.readFileSync(path.join(dir, rel), 'utf8') : null);
  return { dir, run, read };
}

// protects: a yarn product's lane told to install with pnpm, and one with a prepare command told it has no lockfile (integration)
test("[2339-d225b8] the brief's install line is the adapter manager's own; pnpm's and npm's stay", () => {
  const installs = (name) => ({ ...JS, id: name, lockfiles: JS.lockfiles.map((l) => ({ ...l, installs: l.manager === name })) });
  const box = productBox({ [PRODUCT_FILE]: 'RT_APP_DIR=app\nRT_QA_DIR=qa\nRT_FLAG_REGISTRY=none\n', 'yarn.json': JSON.stringify(installs('yarn')), 'yarn.lock': '# yarn lockfile v1\n' });
  const ask = `import fs from 'node:fs';
    const { briefText } = await import('./${SYSTEM_FOLDER}/train/brief-check.mjs');
    const template = fs.readFileSync('${SYSTEM_FOLDER}/prompts/lane/brief.txt', 'utf8');
    process.stdout.write(briefText({ car: '7', title: 't', branch: 'b', version: '1.0.0', body: 'b', work: 'w', primary: '/srv/acme', template, autopilot: 'full', testSource: null }));`;
  const install = (vars) => {
    const r = box.run(process.execPath, ['--input-type=module', '-e', ask], vars);
    assert.equal(r.status, 0, r.stderr);
    return /^- the install as (.*?)(?:, with no redirect.*)?$/m.exec(r.stdout)?.[1];
  };
  const yarn = /^yarn install --frozen-lockfile \(run in \/srv\/\S+7\)$/;
  assert.match(install({ RT_PRODUCT_ADAPTER: 'yarn.json' }), yarn);
  assert.match(install({ RT_PRODUCT_ADAPTER: 'yarn.json', RT_PREPARE_COMMAND: 'make gen' }), yarn);
  fs.rmSync(path.join(box.dir, 'yarn.lock'));
  assert.equal(install({ RT_PREPARE_COMMAND: 'make gen' }), 'none (no lockfile: the preparation below installs)');
  write(box.dir, { 'pnpm-lock.yaml': PNPM_LOCK });
  assert.match(install({}), /^pnpm -C \/srv\/\S+7 install$/);
  fs.renameSync(path.join(box.dir, 'pnpm-lock.yaml'), path.join(box.dir, 'package-lock.json'));
  assert.match(install({}), /^npm --prefix \/srv\/\S+7 ci$/);
});

// protects: the flows run on the adapter's default build where the product or the environment names another (integration)
test("[2339-b4210b] cloud-e2e.sh hands the build step the build in force, refuses none with no --url before anything goes up, and sends none with one", () => {
  const box = productBox({ [PRODUCT_FILE]: 'RT_APP_DIR=app\nRT_QA_DIR=qa\nRT_FLAG_REGISTRY=none\nRT_APP_ENV_SECRET=none\n', 'package-lock.json': '{}' });
  const launch = (vars, ...args) => {
    fs.rmSync(path.join(box.dir, '.gcloud'), { force: true });
    const r = box.run('bash', [`${SYSTEM_FOLDER}/ci/cloud-e2e.sh`, ...args], vars);
    return { ...r, sent: /~_SWEEP_BUILD=([^~]*)~/.exec(box.read('.gcloud') ?? '')?.[1] };
  };
  const named = launch({ RT_SWEEP_BUILD: 'dist make site && echo built' });
  assert.equal(named.sent, 'dist make site && echo built', named.stderr);
  const config = box.read('.cloudbuild.yaml') ?? '';
  assert.match(config, /- id: build\n(?: {4}.*\n)*? {6}- 'RUN_SWEEP_BUILD=\$\{_SWEEP_BUILD\}'\n/, "the build step's environment");
  assert.match(config, /^substitutions:\n(?: {2}.*\n)*? {2}_SWEEP_BUILD: ''\n/m);
  assert.equal(launch({}).sent, 'build npm run build', "unset: the adapter's build script");
  const refused = launch({ RT_SWEEP_BUILD: 'none' });
  assert.deepEqual([refused.status, box.read('.gcloud')], [64, null], refused.stderr);
  assert.match(refused.stderr, /RT_SWEEP_BUILD is none: .*--url <preview-url>/);
  const preview = launch({ RT_SWEEP_BUILD: 'none' }, '--url', 'https://preview.example.org/x');
  assert.equal(preview.sent, '', preview.stderr);
});
