// protects: [2988-de1810] [2988-2440cb] [2988-2a00bb] [2988-a435a8] [2988-059a84] App setup and diagnostics accepting unsafe state (integration); a separate file is required by the locked-test author contract.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { chosenHost } from '../../lib/code-host/hosts.mjs';
import { loadSettings, parseEnvFile } from '../../lib/settings.mjs';
import { checkDeployment, labelsFor } from '../../train/deployment.mjs';
import { folderOf, heldOf } from '../../train/setup/github-app/files.mjs';
import { deploymentStep } from '../../train/setup/steps/30-deployment.mjs';
import { githubAppStep } from '../../train/setup/steps/35-github-app.mjs';
import { main } from '../../train/setup/wizard.mjs';
import { ALL } from './fixtures/github-app.mjs';

const ENV = 'rational-trains.env';
const PROBES = { metadata: () => null, gcloud: () => null, gitRemote: () => null };
const [OWNER, NAME] = REPO.split('/');
const MAIN = '/rules/branches/main';
const TRAIN = '/rules/branches/train/0.0.0';
const IDENTITY = fileURLToPath(new URL('../../train/car-identity.mjs', import.meta.url));
const ok = (body) => ({ status: 200, body });
const rule = (type) => ({ type, ruleset_id: 5, parameters: type === 'required_status_checks' ? { required_status_checks: [{ context: 'ci' }], strict_required_status_checks_policy: true } : {} });
const set = (bypass) => ok({ id: 5, name: 'guard', current_user_can_bypass: bypass });
const key = () => crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey;
const PEM = key();

const STAND_IN = `import fs from 'node:fs';
globalThis.fetch = async (url, init = {}) => {
  const w = JSON.parse(fs.readFileSync(process.env.CLOSEOUT_WORLD, 'utf8'));
  const u = new URL(String(url));
  if (u.origin !== 'https://api.github.com') throw new Error('unexpected network request');
  const p = decodeURIComponent(u.pathname);
  const auth = new Headers(init.headers).get('authorization') || '';
  let issuer;
  try { issuer = JSON.parse(Buffer.from(auth.split('.')[1], 'base64url')).iss; } catch {}
  const app = w.apps.find(a => a.client_id === issuer) || w.apps[0];
  const owner = { login: app.owner, type: 'Organization' };
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { date: new Date().toUTCString(), 'content-type': 'application/json' } });
  fs.appendFileSync(process.env.CLOSEOUT_LOG, JSON.stringify({ path: p, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null }) + '\\n');
  if (p === '/app') return reply(200, { slug: app.slug, owner, permissions: w.asks || w.permissions });
  if (/^\\/repos\\/[^/]+\\/[^/]+\\/installation$/.test(p)) return app.repos.includes(p.slice(7, -13)) ? reply(200, { id: 7, account: owner, permissions: w.permissions }) : reply(404, {});
  if (p === '/app/installations/7/access_tokens') return reply(201, { token: 'test-token-of-the-app', expires_at: new Date(Date.now() + 3600000).toISOString() });
  const suffix = p.replace(/^\\/repos\\/[^/]+\\/[^/]+/, '');
  if (w.reads[suffix]) return reply(w.reads[suffix].status, w.reads[suffix].body);
  if (suffix === '/branches') return reply(200, w.branches);
  if (/^\\/rules\\/branches\\//.test(suffix)) return reply(200, []);
  if (/^\\/branches\\/.+\\/protection$/.test(suffix)) return reply(404, { message: 'Branch not protected' });
  if (/^\\/branches\\//.test(suffix)) {
    const b = w.branches.find(b => b.name === suffix.slice(10));
    return b ? reply(200, b) : reply(404, {});
  }
  if (p === '/graphql') {
    const nodes = w.patterns;
    return reply(200, { data: { repository: {
      branchProtectionRules: { nodes, edges: nodes.map(node => ({ node })), pageInfo: { hasNextPage: false, endCursor: null } },
      refs: { nodes: w.branches, edges: w.branches.map(node => ({ node })), pageInfo: { hasNextPage: false, endCursor: null } }
    } } });
  }
  return reply(404, {});
};
`;

async function world(t, more = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'closeout-2988-'));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  const app = { client_id: 'Iv23closeout', slug: 'example-trains', pem: PEM };
  const file = path.join(dir, 'app.json');
  fs.writeFileSync(file, JSON.stringify(app), { mode: 0o600 });
  const data = path.join(dir, 'world.json');
  const log = path.join(dir, 'requests.jsonl');
  const shim = path.join(dir, 'github.mjs');
  fs.writeFileSync(log, '');
  fs.writeFileSync(shim, STAND_IN);
  const state = { apps: [{ ...app, owner: OWNER, repos: [REPO] }], permissions: ALL, reads: {}, branches: [{ name: 'main', protected: false }], patterns: [], ...more };
  const update = (patch) => fs.writeFileSync(data, JSON.stringify(Object.assign(state, patch)));
  update({});
  const env = { PATH: process.env.PATH, HOME: home, XDG_CACHE_HOME: path.join(dir, 'cache'), CLOSEOUT_WORLD: data, CLOSEOUT_LOG: log, NODE_OPTIONS: `--import=${pathToFileURL(shim).href}` };
  const previous = { fetch: globalThis.fetch, world: process.env.CLOSEOUT_WORLD, log: process.env.CLOSEOUT_LOG };
  process.env.CLOSEOUT_WORLD = data;
  process.env.CLOSEOUT_LOG = log;
  await import(pathToFileURL(shim).href);
  t.after(() => {
    globalThis.fetch = previous.fetch;
    for (const [name, value] of [['CLOSEOUT_WORLD', previous.world], ['CLOSEOUT_LOG', previous.log]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, home, file, app, env, state, update };
}

function machine(w, { repo = REPO, origin = repo, app = null, deployment = null } = {}) {
  const root = fs.mkdtempSync(path.join(w.dir, 'checkout-'));
  execFileSync('git', ['init', '-q', '-b', 'main', root], { env: w.env });
  const [owner, name] = repo.split('/');
  fs.writeFileSync(path.join(root, ENV), `RT_REPO_OWNER=${owner}\nRT_REPO_NAME=${name}\nRT_GCP_PROJECT=none\nRT_BOARD_NUMBER=none\nRT_TODO_LIST=none\n${app ? `RT_GITHUB_APP_FILE=${app}\n` : ''}${deployment ? `RT_DEPLOYMENT=${deployment}\n` : ''}`);
  fs.writeFileSync(path.join(root, 'rational-trains.product.conf'), 'RT_OWNERS=ada\n');
  const said = [];
  const run = (cmd, args) => ({ status: 0, stdout: args.join(' ').endsWith('remote get-url origin') ? `https://github.com/${origin}.git\n` : cmd === 'sh' ? `/usr/bin/${args.at(-1)}\n` : '', stderr: '' });
  const settings = (env = w.env) => loadSettings({ env, root, repoRoot: root, localDir: null, probes: PROBES });
  const io = { root, home: w.home, env: w.env, dryRun: false, tty: false, run, gh: () => { throw new Error('no person is signed in'); }, say: l => said.push(l), note: l => said.push(l), ask: async () => false, prompt: async () => null, settings };
  return { root, settings, io, said, read: () => parseEnvFile(fs.readFileSync(path.join(root, ENV), 'utf8'), ENV) };
}

const appStep = (checkouts = []) => githubAppStep({ checkouts: () => checkouts });
const run = (m, steps, answers = {}, argv = []) => main(['--json', ...argv], { io: m.io, steps, answers });
const report = (m) => JSON.parse(m.said.at(-1));
const rows = (w, m = machine(w)) => chosenHost().setup.account({ env: w.env, settings: m.settings(), repo: REPO, file: w.file, owners: 'ada' }).lines;
const rules = (lines, train) => lines.filter(l => l.label === (train ? "the rules of a train's branch" : 'the rules of main'));

test('[2988-de1810] after deployment corrects a copied repository the App is checked on the corrected repository', async (t) => {
  const old = `${OWNER}/old-repo`;
  const w = await world(t, { apps: [{ client_id: 'Iv23closeout', slug: 'example-trains', owner: OWNER, repos: [old] }] });
  const m = machine(w, { repo: old, origin: REPO });
  const pem = path.join(w.home, 'downloaded.pem');
  fs.writeFileSync(pem, PEM, { mode: 0o600 });
  const status = await run(m, [deploymentStep(() => ({ lines: [], status: 0 })), appStep()], {
    'deployment.RT_DEPLOYMENT': 'closeout',
    'github-app.app': 'connect', 'github-app.clientId': w.app.client_id, 'github-app.key': pem,
  });
  assert.equal(`${m.read().RT_REPO_OWNER}/${m.read().RT_REPO_NAME}`, REPO, m.said.join('\n'));
  assert.equal(status, 1, JSON.stringify(report(m)));
  assert.equal(m.read().RT_GITHUB_APP_FILE, undefined, 'the old repository installation grants nothing on the corrected repository');
});

for (const choice of ['reuse', 'kept']) test(`[2988-de1810] ${choice} consent for an old owner cannot select a different App offered after correction`, async (t) => {
  const oldRepo = `previous-owner/${NAME}`;
  const oldApp = { client_id: 'Iv23previous', slug: 'previous-trains', pem: PEM };
  const newApp = { client_id: 'Iv23closeout', slug: 'example-trains', pem: PEM };
  const w = await world(t, { apps: [{ ...oldApp, owner: 'previous-owner', repos: [oldRepo] }, { ...newApp, owner: OWNER, repos: [REPO] }] });
  const folder = folderOf(w.home);
  fs.mkdirSync(folder, { recursive: true });
  const oldFile = path.join(folder, 'previous.json');
  const newFile = path.join(folder, 'current.json');
  fs.writeFileSync(oldFile, JSON.stringify(oldApp), { mode: 0o600 });
  fs.writeFileSync(newFile, JSON.stringify(newApp), { mode: 0o600 });
  const checkouts = choice === 'reuse' ? [machine(w, { repo: oldRepo, app: oldFile }).root, machine(w, { app: newFile }).root] : [];
  const m = machine(w, { repo: oldRepo, origin: REPO });
  const step = appStep(checkouts);
  const steps = [deploymentStep(() => ({ lines: [], status: 0 })), step];
  const before = await step.detect(m.io, { facts: {}, steps: ['github-app'] });
  assert.equal(before[choice].file, oldFile, 'the answer originally selects the old owner’s App');
  await run(m, steps, { 'deployment.RT_DEPLOYMENT': 'closeout', 'github-app.app': choice });
  assert.equal(m.read().RT_GITHUB_APP_FILE, undefined, 'no App is connected using consent for another repository or another offered file');
  const after = await step.detect(m.io, { facts: {}, steps: ['github-app'] });
  assert.equal(after[choice].file, newFile);
  assert.equal(await run(m, steps, { 'github-app.app': choice }, ['--only', 'github-app']), 0, JSON.stringify(report(m)));
  assert.ok(m.read().RT_GITHUB_APP_FILE.endsWith('/current.json'), 'a fresh answer may connect the newly offered App');
});

test('[2988-2440cb] an unfinished run does not carry replacement consent into the next run or its plan', async (t) => {
  const w = await world(t);
  const m = machine(w);
  const folder = folderOf(w.home);
  fs.mkdirSync(folder, { recursive: true });
  const held = path.join(folder, `${w.app.slug}.json`);
  fs.writeFileSync(held, JSON.stringify({ ...w.app, pem: key() }), { mode: 0o600 });
  const brought = path.join(w.home, 'downloaded.pem');
  fs.writeFileSync(brought, PEM, { mode: 0o600 });
  const answers = { 'github-app.app': 'connect', 'github-app.clientId': w.app.client_id, 'github-app.key': brought };
  const unfinished = { id: 'later', title: 'Unfinished step', detect: () => ({}), questions: () => [], apply: () => ({ status: 1, lines: [{ mark: '❌', text: 'not finished yet' }] }) };
  assert.equal(await run(m, [appStep(), unfinished], { ...answers, 'github-app.replace': 'yes' }), 1);
  assert.equal(JSON.parse(fs.readFileSync(held, 'utf8')).pem, PEM, 'the first run replaced the original key with permission');
  const second = fs.readFileSync(held, 'utf8');
  fs.writeFileSync(brought, key(), { mode: 0o600 });
  m.said.length = 0;
  assert.equal(await run(m, [appStep(), unfinished], answers, ['--plan']), 0);
  const replacement = report(m).steps.find(s => s.id === 'github-app').questions.find(q => q.name === 'github-app.replace');
  const status = await run(m, [appStep(), unfinished], answers);
  assert.equal(status, 1);
  assert.equal(fs.readFileSync(held, 'utf8'), second, 'a third key cannot overwrite the second without a fresh yes');
  assert.ok(replacement, 'the plan lists replacement consent anew');
});

test('[2988-2a00bb] account names and links retain the deployment word while other notes mask it', async (t) => {
  const w = await world(t, { apps: [{ client_id: 'Iv23closeout', slug: 'example-trains', owner: OWNER, repos: [] }] });
  const m = machine(w, { app: w.file, deployment: 'example' });
  const io = { env: w.env, root: m.root, home: w.home, codeRoot: m.root, probes: PROBES,
    run: (cmd, args) => { if (cmd === 'git' && args.includes('get-url')) throw new Error('ordinary example note'); return null; }, query: async () => [], secret: () => { throw new Error('no test secret'); }, httpStatus: async () => 0, codexSandbox: () => ({ ok: true }),
    gh: (args) => args[0] === 'label' ? JSON.stringify(labelsFor().map(({ name }) => ({ name }))) : args[1] === `repos/${REPO}` ? JSON.stringify({ owner: { login: OWNER, type: 'Organization' }, name: NAME, html_url: `https://github.com/${REPO}`, visibility: 'private' }) : '{}',
  };
  const checked = await checkDeployment(io);
  const account = checked.lines.find(l => l.includes('the App is installed on the repository:'));
  assert.match(account, /the GitHub App example-trains/);
  assert.ok(account.includes('https://github.com/apps/example-trains/installations/new'), account);
  assert.doesNotMatch(account, /RT_DEPLOYMENT/);
  assert.ok(checked.lines.some(l => l.includes('could not be read (ordinary RT_DEPLOYMENT note)')), 'ordinary deployment notes still mask the name');
  assert.doesNotMatch(checked.lines.join('\n'), /PRIVATE KEY|test-token-of-the-app/);
  const { pull_requests: _, ...permissions } = ALL;
  w.update({ apps: [{ ...w.app, owner: OWNER, repos: [REPO] }], permissions });
  const missing = (await checkDeployment(io)).lines.find(l => l.includes('pull_requests: write is not given'));
  assert.ok(missing.includes(`https://github.com/organizations/${OWNER}/settings/apps/example-trains/permissions`), missing);
  assert.ok(missing.includes(`https://github.com/organizations/${OWNER}/settings/installations/7`), missing);
});

for (const train of [false, true]) test(`[2988-a435a8] rulesets report linear history on ${train ? 'train branches' : 'main'} only when the App cannot bypass it`, async (t) => {
  const branch = train ? TRAIN : MAIN;
  const w = await world(t, { reads: { [branch]: ok([rule('required_linear_history')]), '/rulesets/5': set('never') } });
  const blocked = rules(rows(w), train);
  assert.ok(blocked.some(l => l.level === 'warn' && /linear history/i.test(l.found)), JSON.stringify(blocked));
  for (const bypass of train ? ['always', 'exempt'] : ['always', 'exempt', 'pull_requests_only']) {
    w.update({ reads: { [branch]: ok([rule('required_linear_history')]), '/rulesets/5': set(bypass) } });
    assert.ok(rules(rows(w), train).every(l => l.level === 'ok'), bypass);
  }
});

test('[2988-a435a8] older main protection names required linear history', async (t) => {
  const w = await world(t, { reads: { '/branches/main/protection': ok({ required_linear_history: { enabled: true } }) } });
  assert.ok(rules(rows(w), false).some(l => l.level === 'warn' && /linear history/i.test(l.found)));
  w.update({ reads: { '/branches/main/protection': ok({ required_linear_history: { enabled: false } }) } });
  assert.ok(rules(rows(w), false).every(l => l.level === 'ok'));
});

test('[2988-059a84] required status checks block train pushes but are harmless on main and when bypassed', async (t) => {
  const w = await world(t);
  for (const branch of [MAIN, TRAIN]) {
    w.update({ reads: { [branch]: ok([rule('required_status_checks')]), '/rulesets/5': set('never') } });
    const found = rules(rows(w), branch === TRAIN);
    assert.ok(found.every(l => l.level === 'ok') === (branch === MAIN), JSON.stringify(found));
    if (branch === TRAIN) assert.ok(found.some(l => /check/i.test(l.found) && l.level === 'warn'));
  }
  w.update({ reads: { [TRAIN]: ok([rule('required_status_checks')]), '/rulesets/5': set('always') } });
  assert.ok(rules(rows(w), true).every(l => l.level === 'ok'));
});

test('[2988-059a84] legacy protection on a real train branch is read even when the representative branch is absent', async (t) => {
  const branch = 'train/0.5.99';
  const w = await world(t, { branches: [{ name: 'main', protected: false }, { name: branch, protected: true }], reads: { [`/branches/${branch}/protection`]: ok({ required_status_checks: { strict: true, contexts: ['ci'] }, required_linear_history: { enabled: true } }) } });
  const found = rules(rows(w), true);
  assert.ok(found.some(l => l.level === 'warn' && /check/i.test(l.found)), JSON.stringify(found));
  assert.ok(found.some(l => l.level === 'warn' && /linear history/i.test(l.found)), JSON.stringify(found));
});

test('[2988-059a84] a legacy train pattern is checked even before any matching branch exists', async (t) => {
  const w = await world(t, { patterns: [{ id: 'BPR_train', pattern: 'train/*', requiresStatusChecks: true, requiredStatusCheckContexts: ['ci'], requiresStrictStatusChecks: true, requiresLinearHistory: true, isAdminEnforced: true }] });
  const found = rules(rows(w), true);
  assert.ok(found.some(l => l.level === 'warn' && /check/i.test(l.found)), JSON.stringify(found));
  assert.ok(found.some(l => l.level === 'warn' && /linear history/i.test(l.found)), JSON.stringify(found));
});

test('[2988-059a84] an unread legacy train protection is not reported as none', async (t) => {
  const branch = 'train/0.5.99';
  const w = await world(t, { branches: [{ name: 'main', protected: false }, { name: branch, protected: true }], reads: { [`/branches/${branch}/protection`]: { status: 403, body: {} } } });
  const found = rules(rows(w), true);
  assert.ok(found.some(l => l.level === 'warn' && /not read/i.test(l.found)), JSON.stringify(found));
  assert.ok(!found.some(l => /none that stops/.test(l.found)));
});

test('[2988-059a84] legacy required checks on main alone do not warn about a train’s direct push', async (t) => {
  const w = await world(t, { reads: { '/branches/main/protection': ok({ required_status_checks: { strict: true, contexts: ['ci'] } }) } });
  assert.ok(rules(rows(w), false).every(l => l.level === 'ok'));
});

test('[2988-de1810] an installation without an App keeps using the person’s login', async (t) => {
  const w = await world(t);
  const m = machine(w);
  assert.equal(await run(m, [appStep()], { 'github-app.app': 'skip' }), 0);
  assert.equal(m.read().RT_GITHUB_APP_FILE, undefined);
  assert.match(JSON.stringify(report(m)), /the trains use your own login/);
  const account = chosenHost().setup.account({ env: w.env, settings: m.settings(), repo: REPO });
  assert.equal(account.connected, false);
  assert.match(account.lines[0].found, /a person's login is used/);
});

test('[2988-89d39b] heldOf refuses each missing or invalid field and keeps only the three App fields', () => {
  const app = { client_id: 'Iv23closeout', slug: 'example-trains', pem: PEM };
  for (const invalid of [null, {}, ...Object.keys(app).flatMap(name => [{ ...app, [name]: undefined }, { ...app, [name]: 'not valid' }])]) {
    assert.throws(() => heldOf(invalid), /does not hold the App's client ID, its name and its key/);
  }
  assert.deepEqual(heldOf({ ...app, client_secret: 'discarded', webhook_secret: 'discarded' }), app);
});

function identityMachine(w) {
  const m = machine(w);
  const env = { ...w.env, RT_REPO_OWNER: OWNER, RT_REPO_NAME: NAME, RT_GITHUB_APP_FILE: w.file, RT_GCP_PROJECT: 'none', RT_BOARD_NUMBER: 'none', RT_TEST_CHECKOUT: path.resolve('.'), TMPDIR: w.dir, GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args) => execFileSync('git', args, { cwd: m.root, env, encoding: 'utf8' }).trim();
  git('config', 'user.name', 'Test Author');
  git('config', 'user.email', 'test@example.invalid');
  fs.writeFileSync(path.join(m.root, '.gitignore'), `${ENV}\n`);
  git('add', '.');
  git('commit', '-qm', 'initial');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const cli = (args, { input = '', more = {}, cwd = m.root } = {}) => spawnSync(process.execPath, [IDENTITY, ...args], { cwd, env: { ...env, ...more }, input, encoding: 'utf8', timeout: 60_000 });
  const passed = (...args) => {
    const r = cli(args);
    assert.equal(r.status, 0, r.stderr);
    return r;
  };
  return { ...m, env, git, cli, passed };
}

test('[2988-89d39b] this repository’s credential command answers only its repository and forgets refused App tokens', async (t) => {
  const w = await world(t);
  const m = identityMachine(w);
  const input = `protocol=https\nhost=github.com\npath=${REPO}.git\n\n`;
  const file = path.join(w.dir, 'car-token');
  fs.writeFileSync(file, 'test-file-token\n', { mode: 0o600 });
  const ask = ['credential', '--repo', REPO, '--host', 'github.com', '--token-file', file];
  let r = m.cli([...ask, 'get'], { input });
  assert.deepEqual([r.status, r.stdout, r.stderr], [0, 'username=x-access-token\npassword=test-file-token\n', '']);
  for (const action of ['store', 'erase']) assert.equal(m.cli([...ask, action], { input }).stdout, '');
  r = m.cli([...ask, 'get'], { input: input.replace(REPO, `${OWNER}/other`) });
  assert.equal(r.stdout, 'quit=1\n');
  assert.match(r.stderr, /one repository/);
  r = m.cli(['credential', 'get'], { input });
  assert.equal(r.stdout, 'quit=1\n');
  assert.match(r.stderr, /only inside/);
  const app = ['credential', '--repo', REPO, '--rights', '{"code":"write"}', '--found', JSON.stringify({ RT_GITHUB_APP_FILE: w.file })];
  r = m.cli([...app, 'get'], { input });
  assert.equal(r.stdout, 'username=x-access-token\npassword=test-token-of-the-app\n', r.stderr);
  assert.equal(r.status, 0);
  const cache = path.join(w.env.XDG_CACHE_HOME, 'rt-github-app-tokens');
  const tokens = () => fs.readdirSync(cache, { recursive: true }).filter(f => f.endsWith('.json'));
  assert.ok(tokens().length > 0);
  r = m.cli([...app, 'erase'], { input: `${input}password=test-token-of-the-app\n` });
  assert.deepEqual([r.status, r.stdout, r.stderr, tokens().length], [0, '', '', 0]);
  r = m.cli([...app, 'get'], { input, more: { RT_GITHUB_APP_FILE: 'none' } });
  assert.equal(r.status, 0, 'the explicit found file still wins');
  r = m.cli(['credential', '--repo', REPO, '--rights', '{}', 'get'], { input, more: { RT_GITHUB_APP_FILE: 'none' } });
  assert.equal(r.stdout, 'quit=1\n');
  assert.match(r.stderr, /no account of its own/);
});

test('[2988-89d39b] this repository’s pre-push command refuses protected refs and preserves an executable chained hook’s input and exit', async (t) => {
  const w = await world(t);
  const m = identityMachine(w);
  const sha = m.git('rev-parse', 'HEAD');
  const zero = '0'.repeat(sha.length);
  const input = `refs/heads/feat/5-x ${sha} refs/heads/feat/5-x ${zero}\n`;
  const flags = ['pre-push', '--repo', REPO, '--host', 'github.com'];
  const remote = ['origin', `https://github.com/${REPO}.git`];
  assert.equal(m.cli([...flags, ...remote], { input }).status, 0);
  let r = m.cli(['pre-push', ...remote], { input });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /only inside/);
  r = m.cli([...flags, ...remote], { input: `refs/heads/feat/5-x ${sha} refs/heads/main ${zero}\n` });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /main is the release/);
  const hooks = path.join(w.dir, 'hooks');
  fs.mkdirSync(hooks);
  const hook = path.join(hooks, 'pre-push');
  const output = path.join(w.dir, 'hook-input');
  const chained = [...flags, '--chain', hooks, ...remote];
  assert.equal(m.cli(chained, { input }).status, 0, 'an absent hook is skipped');
  fs.writeFileSync(hook, `#!/bin/sh\ncat > '${output}'\nexit 7\n`, { mode: 0o600 });
  assert.equal(m.cli(chained, { input }).status, 0, 'a non-executable hook is skipped');
  assert.equal(fs.existsSync(output), false);
  fs.chmodSync(hook, 0o700);
  r = m.cli(chained, { input });
  assert.equal(r.status, 7);
  assert.equal(fs.readFileSync(output, 'utf8'), input);
});

test('[2988-89d39b] this repository prepares a restricted command and grants workflows only for a car whose plan names them', async (t) => {
  const w = await world(t);
  const m = identityMachine(w);
  const dump = ['run', '--', process.execPath, '-e', 'process.stdout.write(JSON.stringify(process.env))'];
  const base = { code: 'write', prs: 'write', issues: 'write', checks: 'read', runs: 'read' };
  let r = m.passed(...dump);
  const seen = JSON.parse(r.stdout);
  assert.deepEqual([seen.GH_TOKEN, seen.GH_REPO], ['test-token-of-the-app', REPO]);
  assert.ok(!Object.keys(seen).some(n => n.startsWith('RT_') || n === 'NODE_OPTIONS' || n === 'CLOSEOUT_WORLD'));
  assert.equal(fs.existsSync(seen.GH_CONFIG_DIR), false, 'the temporary identity folder is removed');
  assert.match(m.passed('check', '--worktree', m.root).stdout, /no secret name but/);
  r = m.cli(['run', '--worktree', w.home, '--', 'true']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /not a git worktree/);
  m.git('switch', '-qc', 'feat/5-x');
  m.git('update-ref', 'refs/remotes/origin/feat/5-x', 'HEAD');
  assert.equal(m.passed(...dump).stderr, '', 'no workflow change asks for no plan');
  const bin = path.join(w.dir, 'bin');
  fs.mkdirSync(bin);
  const plan = path.join(w.dir, 'plan.json');
  fs.writeFileSync(path.join(bin, 'gh'), `#!/usr/bin/env node
const fs = require('node:fs');
const p = JSON.parse(fs.readFileSync(${JSON.stringify(plan)}, 'utf8'));
if (p.fail) process.exit(1);
const args = process.argv.slice(2).join(' ');
const repository = { nameWithOwner: ${JSON.stringify(REPO)} };
if (args.includes('parent {')) process.stdout.write(JSON.stringify({ data: { repository: { issue: { repository, parent: p.train ? { number: 9, repository } : null } } } }));
else process.stdout.write(JSON.stringify({ body: '| # | car | depends on | touches | developer effort | status |\\n|---|---|---|---|---|---|\\n| 1 | #5: a car | — | ' + p.touches + ' | high | ⏳ |\\n' }));
`, { mode: 0o700 });
  m.env.PATH = `${bin}${path.delimiter}${m.env.PATH}`;
  fs.mkdirSync(path.join(m.root, '.github/workflows'), { recursive: true });
  fs.writeFileSync(path.join(m.root, '.github/workflows/ci.yml'), 'on: push\n');
  for (const [state, expected, why] of [
    [{ train: false }, base, /in no train/],
    [{ fail: true }, base, /plan could not be read/],
    [{ train: true, touches: '`a.txt`' }, base, /touches in the plan of #9 name none/],
    [{ train: true, touches: '`.github/workflows/ci.yml`' }, { ...base, workflows: 'write' }, /^$/],
  ]) {
    fs.writeFileSync(plan, JSON.stringify(state));
    r = m.passed(...dump);
    assert.match(r.stderr, why);
    const configured = JSON.parse(r.stdout);
    const helper = Object.entries(configured).filter(([n]) => n.startsWith('GIT_CONFIG_VALUE_')).map(([, v]) => v).find(v => v.includes('--rights'));
    for (const [name, level] of Object.entries(expected)) assert.ok(helper.includes(`"${name}":"${level}"`), helper);
    assert.equal(helper.includes('"workflows"'), Boolean(expected.workflows), helper);
  }
  m.git('remote', 'add', 'origin', `https://someone:test-password@github.com/${REPO}.git`);
  r = m.cli(dump);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /carries a password/);
  assert.doesNotMatch(r.stderr, /test-password/);
});
