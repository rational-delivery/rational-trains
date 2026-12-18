import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { agentKeyFile, gcloudAccount, gcloudEnv, gcloudToken, RUNTIME_PERMISSIONS, signInFix } from '../../lib/gcloud.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { accessToken } from '../lib/direct.mjs';
import { fetchRun, findRun } from '../../ci/static/ratchet.mjs';
import { readRuns } from '../../quality/gemini-runs.mjs';
import { buildCost } from '../../quality/backfill-test-runs.mjs';
import { accountVerdict, defaultIo, gcloudLoginVerdict, MARK } from '../../train/deployment.mjs';
import { itemsOf, namesOf, questions, settled, step as cloudStep } from '../../train/setup/steps/50-cloud.mjs';
import { checkStep } from '../../train/setup/steps/90-check.mjs';
import { main as wizardMain, wizardIo } from '../../train/setup/wizard.mjs';

const RT = systemRoot();
const P = 'example-project';
const AGENT = namesOf(P, 'example_dataset', 'europe-central2', 'rt-tools').agent;
const B_AGENT = 'claude-agent@other-project-b.iam.gserviceaccount.com';
const PERSON = 'someone@example.com';
const OPERATOR = 'operator@example.com';
const CONFIG_FILE = 'configurations/config_default';
const tmp = (prefix) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
const HOME = tmp('gcp-account-home-');

/** A checkout whose rational-trains.env holds `lines`. @param {string[]} lines */
function checkout(lines = []) {
  const dir = tmp('gcp-account-checkout-');
  fs.mkdirSync(path.join(dir, '.git'));
  fs.writeFileSync(path.join(dir, 'rational-trains.env'), lines.map((l) => `${l}\n`).join(''));
  return dir;
}

/** A gcloud on PATH that logs `<CLOUDSDK_CORE_ACCOUNT or ->|<args>` and a gcloud configuration folder it never writes. */
function fakeGcloud() {
  const dir = tmp('gcp-account-bin-');
  const log = path.join(dir, 'calls.log');
  const config = path.join(dir, 'gcloud-config');
  fs.mkdirSync(path.join(config, 'configurations'), { recursive: true });
  fs.writeFileSync(path.join(config, 'active_config'), 'default');
  fs.writeFileSync(path.join(config, CONFIG_FILE), `[core]\naccount = ${OPERATOR}\nproject = ${P}\n`);
  fs.writeFileSync(
    path.join(dir, 'gcloud'),
    `#!/bin/sh
printf '%s|%s\\n' "\${CLOUDSDK_CORE_ACCOUNT:--}" "$*" >> "$FAKE_GCLOUD_LOG"
case "$*" in
  'auth print-access-token') [ -n "\${FAKE_GCLOUD_NO_TOKEN:-}" ] && exit 1; echo ya29.stand-in-token-0123456789 ;;
  'config config-helper'*) [ -n "\${FAKE_GCLOUD_NO_TOKEN:-}" ] && exit 1; echo '{"credential":{"access_token":"ya29.stand-in-token-0123456789","token_expiry":"2099-01-01T00:00:00Z"},"configuration":{"active_configuration":"'"\${CLOUDSDK_ACTIVE_CONFIG_NAME:-default}"'","properties":{"core":{"account":"'"\${CLOUDSDK_CORE_ACCOUNT:-${OPERATOR}}"'"}}}}' ;;
  'config get-value account') echo ${OPERATOR} ;;
  'run jobs executions describe'*) echo '{}' ;;
  'logging read'*) echo '[]' ;;
  *'value(httpTarget.body)'*) echo '{"steps":[{"id":"journal"}]}' | base64 | tr -d '\\n' ;;
  'scheduler jobs describe'*) exit 1 ;;
esac
exit 0
`,
    { mode: 0o755 },
  );
  fs.writeFileSync(path.join(dir, 'curl'), '#!/bin/sh\necho \'{"metadata":{"build":{"id":"b-523"}}}\'\n', { mode: 0o755 });
  const snapshot = () => fs.readdirSync(config, { recursive: true }).sort().map((f) => [f, fs.statSync(path.join(config, f)).isFile() ? fs.readFileSync(path.join(config, f), 'utf8') : null]);
  const before = snapshot();
  return {
    env: { PATH: `${dir}${path.delimiter}${process.env.PATH}`, FAKE_GCLOUD_LOG: log, CLOUDSDK_CONFIG: config },
    calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => ({ account: l.split('|')[0], args: l.split('|').slice(1).join('|') })) : []),
    untouched: () => {
      assert.deepEqual(snapshot(), before, "the operator's gcloud configuration is never written");
      for (const c of fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n') : []) assert.doesNotMatch(c, /\|(config set|config configurations|auth login|auth activate|auth revoke)/, c);
    },
    done: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

/** Runs `fn` with these variables in this process's environment, CLOUDSDK_CORE_ACCOUNT taken out. @param {Record<string, string>} vars @param {() => unknown} fn */
async function withEnv(vars, fn) {
  const names = [...Object.keys(vars), 'CLOUDSDK_CORE_ACCOUNT'];
  const saved = Object.fromEntries(names.map((n) => [n, process.env[n]]));
  delete process.env.CLOUDSDK_CORE_ACCOUNT;
  Object.assign(process.env, vars);
  try {
    return await fn();
  } finally {
    for (const n of names) {
      if (saved[n] === undefined) delete process.env[n];
      else process.env[n] = saved[n];
    }
  }
}

// protects: the account goes to each gcloud child alone; unset or local mode leaves the environment as it was
test('#523 gcloudEnv: the override when RT_GCP_ACCOUNT is set, nothing when unset or with Google Cloud off', () => {
  const dir = checkout();
  try {
    const settingsOf = (env) => loadSettings({ env, root: dir, repoRoot: dir, localDir: null });
    const set = { RT_GCP_PROJECT: P, RT_GCP_ACCOUNT: AGENT };
    assert.equal(gcloudEnv({ env: set, settings: settingsOf(set) }).CLOUDSDK_CORE_ACCOUNT, AGENT);
    const unset = { RT_GCP_PROJECT: P, CLOUDSDK_CORE_ACCOUNT: OPERATOR, KEEP: 'x' };
    assert.deepEqual(gcloudEnv({ env: unset, settings: settingsOf(unset) }), unset, "the operator's own choice stays");
    const off = { RT_GCP_PROJECT: 'none', RT_GCP_ACCOUNT: 'not an account' };
    assert.equal(gcloudAccount({ env: off, settings: settingsOf(off) }), null, 'unread in local mode');
    assert.equal(gcloudEnv({ env: off, settings: settingsOf(off) }).CLOUDSDK_CORE_ACCOUNT, undefined);
    assert.throws(() => settingsOf({ RT_GCP_PROJECT: P, RT_GCP_ACCOUNT: 'not an account' }).get('gcpAccount'), /is not a Google account/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: a refusal names the account and a fix that keeps the operator's active account
test('#523 no token: the refusal names the account and its sign-in, --no-activate', () => {
  const g = fakeGcloud();
  const dir = checkout();
  try {
    const refusal = (account) => {
      const env = { ...process.env, ...g.env, RT_GCP_PROJECT: P, FAKE_GCLOUD_NO_TOKEN: '1' };
      delete env.RT_GCP_ACCOUNT;
      if (account) env.RT_GCP_ACCOUNT = account;
      try {
        gcloudToken({ env, settings: loadSettings({ env, root: dir, repoRoot: dir, localDir: null }) });
      } catch (error) {
        return error.message;
      }
      return assert.fail('a token came');
    };
    assert.equal(refusal(AGENT), `gcloud gave no access token for ${AGENT}: \`gcloud auth login ${AGENT} --cred-file=${agentKeyFile(P, '~')} --no-activate\``);
    assert.equal(refusal(PERSON), `gcloud gave no access token for ${PERSON}: \`gcloud auth login ${PERSON} --no-activate\``);
    assert.match(refusal(null), /^gcloud gave no access token for the active account \(RT_GCP_ACCOUNT unset\): `gcloud auth login <the account> --no-activate`, then RT_GCP_ACCOUNT=/);
    assert.equal(signInFix('reviewer@another-project.iam.gserviceaccount.com'), '`gcloud auth login reviewer@another-project.iam.gserviceaccount.com --cred-file=<its key file> --no-activate`');
    assert.deepEqual([...new Set(g.calls().map((c) => c.args))], ['config config-helper --format=json --min-expiry=15m', 'auth print-access-token']);
    g.untouched();
  } finally {
    g.done();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: every gcloud the system starts carries the account, and none writes the operator's configuration
test('#523 with RT_GCP_ACCOUNT set, the token and every spawner carry CLOUDSDK_CORE_ACCOUNT', async () => {
  const g = fakeGcloud();
  const reports = tmp('gcp-account-reports-');
  try {
    await withEnv({ ...g.env, RT_GCP_PROJECT: P, RT_GCP_ACCOUNT: AGENT }, async () => {
      assert.equal(gcloudToken(), 'ya29.stand-in-token-0123456789');
      assert.equal(await accessToken({ env: process.env }), 'ya29.stand-in-token-0123456789');
      assert.equal(findRun('0'.repeat(40), { reports: null, bucket: 'example-project-test-reports' }), null);
      fs.rmSync(fetchRun('a-run', { reports: null, tmp: reports }), { recursive: true, force: true });
      assert.deepEqual(readRuns({ since: '2026-11-01T00:00:00Z', cfg: { deployment: null, repo: 'example-owner/example-repo' } }), []);
      buildCost('b-523');
      const wait = spawnSync(process.execPath, [path.join(RT, 'cloud-reviewer', 'cloud-run.mjs'), 'wait', 'exec-523', '--timeout', '0.001'], { env: process.env, encoding: 'utf8', timeout: 60_000 });
      assert.equal(wait.status, 2, wait.stderr);
      const lib = spawnSync('bash', ['-c', `. ${path.join(RT, 'ci', 'lib.sh')} && gcloud storage cat gs://example-project-test-reports/x`], { env: process.env, encoding: 'utf8', timeout: 60_000 });
      assert.equal(lib.status, 0, lib.stderr);
      const run = spawnSync('bash', [path.join(RT, 'ci', 'coverage-daily.sh'), 'run'], { env: process.env, encoding: 'utf8', timeout: 120_000 });
      assert.equal(run.status, 0, run.stderr);
    });
    const calls = g.calls();
    for (const what of ['auth print-access-token', 'storage ls', 'storage cp', 'logging read', 'builds describe', 'run jobs executions describe', 'storage cat', 'secrets describe']) {
      assert.ok(calls.some((c) => c.args.startsWith(what)), `no ${what} call: ${JSON.stringify(calls)}`);
    }
    assert.deepEqual(calls.filter((c) => c.account !== AGENT), [], 'every call carries the account');
    g.untouched();
  } finally {
    g.done();
    fs.rmSync(reports, { recursive: true, force: true });
  }
});

// protects: provisioning (the wizard's commands, the deploy scripts, the nightly's schedule) stays the operator's
test("#523 provisioning runs as the operator: the wizard's commands, deploy.sh, probe.sh, coverage-daily.sh schedule", async () => {
  const g = fakeGcloud();
  try {
    await withEnv({ ...g.env, RT_GCP_PROJECT: P, RT_GCP_ACCOUNT: AGENT }, async () => {
      const io = wizardIo({ root: null });
      for (const item of itemsOf(namesOf(P, 'example_dataset', 'europe-central2', 'rt-tools'), { home: HOME, system: RT })) {
        for (const c of item.commands.filter((x) => x.argv[0] === 'gcloud')) io.run('gcloud', c.argv.slice(1));
      }
      const schedule = spawnSync('bash', [path.join(RT, 'ci', 'coverage-daily.sh'), 'schedule'], { env: process.env, encoding: 'utf8', timeout: 120_000 });
      assert.equal(schedule.status, 0, schedule.stderr);
    });
    const calls = g.calls();
    assert.ok(calls.some((c) => c.args.startsWith('projects create')) && calls.some((c) => c.args.startsWith('scheduler jobs')), JSON.stringify(calls));
    assert.deepEqual(calls.filter((c) => c.account !== '-'), [], 'no provisioning call carries the override');
    for (const file of ['cloud-reviewer/deploy.sh', 'quality/telemetry/deploy.sh', 'quality/probe.sh']) assert.doesNotMatch(fs.readFileSync(path.join(RT, file), 'utf8'), /ci\/lib\.sh|gcloud\.mjs|CLOUDSDK_CORE_ACCOUNT/, file);
  } finally {
    g.done();
  }
});

// protects: cloud-test.sh goes on, saying so, when the account cannot read the app .env secret's value (round 1 S1)
test("#523 cloud-test.sh's .env comparison: an unreadable secret skips it under set -euo pipefail, never the run", () => {
  const dir = tmp('gcp-account-secret-');
  try {
    const text = fs.readFileSync(path.join(RT, 'ci', 'cloud-test.sh'), 'utf8');
    const from = text.indexOf('if [ "$app_env_secret" != none ] && [ -f "$envfile" ]; then');
    const block = text.slice(from, text.indexOf('\nfi\n', from) + 3);
    assert.ok(from > 0 && block.includes('secrets versions access'), 'the comparison is where it was');
    fs.writeFileSync(path.join(dir, 'gcloud'), '#!/bin/sh\necho PERMISSION_DENIED >&2\nexit 1\n', { mode: 0o755 });
    fs.writeFileSync(path.join(dir, '.env'), 'A=1\n');
    const script = `set -euo pipefail\napp_env_secret=ci-app-env PROJECT=${P} envfile=${path.join(dir, '.env')}\n${block}\necho went-on\n`;
    const r = spawnSync('bash', ['-c', script], { env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}` }, encoding: 'utf8', timeout: 30_000 });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /is not compared with the ci-app-env secret: this account cannot read its value\nwent-on\n$/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: ci/lib.sh leaves an operator's own CLOUDSDK_CORE_ACCOUNT as it is where the system names none to use
test("#523 ci/lib.sh in local mode exports nothing, and the operator's own account stays", () => {
  const g = fakeGcloud();
  try {
    const env = { ...process.env, ...g.env, RT_GCP_PROJECT: 'none', RT_GCP_ACCOUNT: AGENT, CLOUDSDK_CORE_ACCOUNT: OPERATOR };
    const r = spawnSync('bash', ['-c', `. ${path.join(RT, 'ci', 'lib.sh')} && gcloud info`], { env, encoding: 'utf8', timeout: 60_000 });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(g.calls(), [{ account: OPERATOR, args: 'info' }]);
  } finally {
    g.done();
  }
});

// protects: --root B's account, from B's own settings, reaches every gcloud the check starts (G4)
test("#523 the deployment check's gcloud children take the target checkout's account, not this process's", async () => {
  const g = fakeGcloud();
  const b = checkout([`RT_GCP_PROJECT=${P}`, `RT_GCP_ACCOUNT=${B_AGENT}`]);
  try {
    const env = { ...process.env, ...g.env };
    delete env.RT_GCP_ACCOUNT;
    delete env.CLOUDSDK_CORE_ACCOUNT;
    assert.notEqual(gcloudAccount(), B_AGENT, "this process's own checkout names another account");
    const io = defaultIo({ env, root: b });
    io.run('gcloud', ['run', 'jobs', 'describe', 'gemini-reviewer']);
    assert.equal(io.token(), 'ya29.stand-in-token-0123456789');
    assert.equal(accountVerdict(B_AGENT, io).ok, true);
    const calls = g.calls();
    assert.equal(calls.length, 2, JSON.stringify(calls));
    assert.deepEqual(calls.filter((c) => c.account !== B_AGENT), []);
    io.secret('github-reviewer-token', P);
    assert.deepEqual(g.calls().at(-1), { account: '-', args: `secrets versions access latest --secret github-reviewer-token --project ${P}` }, "the reviewer token's value is read as the operator (round 1 A1)");

    let seen = null;
    const check = checkStep(async (root, given) => ((seen = { root, given }), { lines: ['Deployment check'], verdicts: [], status: 0 }), () => ({ checks: [], status: 0 }));
    await check.apply({}, {}, /** @type {any} */ ({ dryRun: false, root: b, env }), { facts: {}, steps: [] });
    assert.deepEqual(seen, { root: b, given: env }, "the wizard's check keeps its target's root and environment");
    g.untouched();
  } finally {
    g.done();
    fs.rmSync(b, { recursive: true, force: true });
  }
});

// protects: the check's four readings of the account: ✅ a service account, ⚠️ a person, ❌ unset (#556) or no token
test('#523 #556 the deployment check: service account ✅, person ⚠️, unset ❌ naming the active account, no token ❌ with the fix', () => {
  const io = (token, active = OPERATOR) => ({ token: token ? () => 'ya29.stand-in' : () => { throw new Error(`gcloud gave no access token for ${AGENT}: ${signInFix(AGENT)}`); }, run: () => `${active}\n` });
  assert.deepEqual(accountVerdict(AGENT, io(true)), { ok: true, note: `${AGENT}, a service account, and its token comes` });
  const person = accountVerdict(PERSON, io(true));
  assert.equal(person.warn, true);
  assert.match(person.note, /a person's account: its sign-in expires/);
  const unset = accountVerdict(null, io(true));
  assert.deepEqual([unset.ok, unset.warn], [false, undefined]);
  assert.match(unset.note, new RegExp(`^unset: gcloud's active account, ${OPERATOR}, whichever.*wizard\\.mjs --only cloud`));
  const none = accountVerdict(AGENT, io(false));
  assert.equal(none.ok, false);
  assert.match(none.note, /--cred-file=~\/\.config\/gcloud\/claude-agent-example-project\.json --no-activate/);
  assert.equal(MARK.warn, '⚠️');
});

// protects: [1816-f65965] L9: a VM's default compute service account read as a person and written as the owner
test("[1816-f65965] a default compute service account is a service account, not a person's", () => {
  const vm = '123456789-compute@developer.gserviceaccount.com';
  assert.deepEqual(accountVerdict(vm, { token: () => 'ya29.stand-in', run: () => '' }), { ok: true, note: `${vm}, a service account, and its token comes` });
  assert.equal(signInFix(vm), `\`gcloud auth login ${vm} --cred-file=<its key file> --no-activate\``);
});

// protects: the wizard proposes the agent, writes it unanswered too (#556), and only once the agent signs in and holds its project permissions (#676)
test("#523 #556 the cloud step proposes the agent account and writes it once the agent signs in and holds its permissions", async () => {
  const root = tmp('gcp-account-root-');
  fs.mkdirSync(path.join(root, '.git'));
  fs.symlinkSync(RT, path.join(root, SYSTEM_FOLDER));
  const fetched = globalThis.fetch;
  try {
    const env = { RT_GCP_PROJECT: P, RT_DATASET: 'example_dataset' };
    const settings = () => loadSettings({ env, root, repoRoot: root, localDir: null });
    let token = false;
    const io = /** @type {any} */ ({ root, home: HOME, env, dryRun: false, settings, run: (file, args) => (args.join(' ') === `auth print-access-token ${AGENT}` && token ? { status: 0, stdout: 'ya29.stand-in\n', stderr: '' } : { status: 1, stdout: '', stderr: '' }) });
    const answer = (held) => (globalThis.fetch = /** @type {any} */ (async () => ({ ok: true, json: async () => ({ permissions: held }) })));
    const s = settings();
    const facts = { mode: 'cloud', project: P, dataset: 'example_dataset', region: String(s.get('region')), repository: String(s.get('runnerRepository')), system: path.join(root, SYSTEM_FOLDER), account: null, apis: [] };
    const ids = itemsOf(namesOf(P, 'example_dataset', facts.region, facts.repository), { home: io.home, system: facts.system }).map((i) => i.id);
    const states = (missing = []) => Object.fromEntries(ids.map((id) => [id, missing.includes(id) ? 'missing' : 'there']));

    const [question] = questions(facts);
    assert.deepEqual([question.id, question.default, question.consent], ['gcpAccount', AGENT, undefined]);
    assert.deepEqual(questions({ mode: 'cloud', refused: 'no names yet', account: null }).map((q) => [q.id, q.default]), [['gcpAccount', null]], 'asked before the target is named');
    assert.match(question.why, /a person's sign-in expires/);
    assert.deepEqual(questions({ ...facts, account: AGENT }), [], 'a set account is not asked again');
    assert.deepEqual(settled({ ...facts, account: AGENT }), { gcpAccount: `RT_GCP_ACCOUNT=${AGENT}` });

    const unsigned = await cloudStep.apply({ ...facts, states: states(['agent-login']) }, { gcpAccount: AGENT }, io, { facts: {}, steps: [] });
    assert.equal(unsigned.status, 1);
    assert.equal(unsigned.lines.at(-1).text, `the account the trains run as is not saved yet: ${AGENT} first needs ${AGENT} signed in on this machine, your active account left as it is: the commands this step offers make them, then run this step again`);
    token = true;
    answer(RUNTIME_PERMISSIONS.filter((p) => p !== 'secretmanager.secrets.get'));
    const lacking = await cloudStep.apply({ ...facts, states: states() }, { gcpAccount: AGENT }, io, { facts: {}, steps: [] });
    assert.equal(lacking.lines.at(-1).text, `the account the trains run as is not saved yet: ${AGENT} first needs claude-agent: roles/secretmanager.viewer on the project: the commands this step offers make them, then run this step again`);
    assert.equal(fs.existsSync(path.join(root, 'rational-trains.env')), false);

    answer([...RUNTIME_PERMISSIONS]);
    const written = await cloudStep.apply({ ...facts, states: states() }, {}, io, { facts: {}, steps: [] });
    assert.equal(written.status, 0, JSON.stringify(written.lines));
    assert.deepEqual(written.lines.at(-1), { mark: MARK.ok, text: `read back: the trains run as ${AGENT}` }, 'unanswered, the agent is written');
    assert.equal(settings().get('gcpAccount'), AGENT);
  } finally {
    globalThis.fetch = fetched;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// protects: the owner's active account read the agent's bucket grants as missing and held RT_GCP_ACCOUNT back, which the agent's own reading wrote
test('#676 the same agent grants read missing (the owner active) or not readable (the agent active): RT_GCP_ACCOUNT is written both times, the grants named', async () => {
  const fetched = globalThis.fetch;
  globalThis.fetch = /** @type {any} */ (async () => ({ ok: true, json: async () => ({ permissions: [...RUNTIME_PERMISSIONS] }) }));
  const ride = async (/** @type {'missing' | 'unread'} */ reading) => {
    const root = tmp('gcp-account-active-');
    fs.mkdirSync(path.join(root, '.git'));
    fs.symlinkSync(RT, path.join(root, SYSTEM_FOLDER));
    try {
      const env = { RT_GCP_PROJECT: P, RT_DATASET: 'example_dataset' };
      const settings = () => loadSettings({ env, root, repoRoot: root, localDir: null });
      const asked = [];
      const run = (file, args) => (asked.push([file, ...args].join(' ')), { status: 0, stdout: 'ya29.stand-in\n', stderr: '' });
      const io = /** @type {any} */ ({ root, home: HOME, env, dryRun: false, settings, run });
      const s = settings();
      const facts = { mode: 'cloud', project: P, dataset: 'example_dataset', region: String(s.get('region')), repository: String(s.get('runnerRepository')), system: path.join(root, SYSTEM_FOLDER), account: null, apis: [] };
      const ids = itemsOf(namesOf(P, 'example_dataset', facts.region, facts.repository), { home: io.home, system: facts.system }).map((i) => i.id);
      const states = Object.fromEntries(ids.map((id) => [id, ['agent-locks', 'agent-staging'].includes(id) ? reading : 'there']));
      const out = await cloudStep.apply({ ...facts, states }, {}, io, { facts: {}, steps: [] });
      return { status: out.status, account: settings().get('gcpAccount'), asked: asked.filter((a) => !a.startsWith('gcloud config ')), warn: out.lines.filter((l) => l.mark === MARK.warn).map((l) => l.text) };
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  };
  try {
    const owner = await ride('missing');
    assert.deepEqual(await ride('unread'), owner);
    assert.deepEqual([owner.status, owner.account, owner.asked], [1, AGENT, [`gcloud auth print-access-token ${AGENT}`]]);
    assert.match(owner.warn[0], /storage\.objectUser on gs:\/\/example-project-train-locks; .*legacyBucketWriter on gs:\/\/example-project_cloudbuild: not ✅ above yet, for the project's owner to grant or to read$/);
  } finally {
    globalThis.fetch = fetched;
  }
});

// protects: a first run whose dataset is named mid-run, with no answer, still settles the agent account and is not finished without it (#556)
test('#556 a first run with no dataset yet and no cloud.gcpAccount answer resolves the agent and ends ❌ while the agent waits', async () => {
  const root = tmp('gcp-account-first-');
  fs.mkdirSync(path.join(root, '.git'));
  fs.symlinkSync(RT, path.join(root, SYSTEM_FOLDER));
  try {
    const env = { RT_GCP_PROJECT: P };
    const said = [];
    const names = { id: 'names', title: 'names the dataset', detect: () => ({}), questions: () => [], apply: () => ((env.RT_DATASET = 'example_dataset'), { lines: [], status: 0, commands: [] }) };
    const run = (file, args) => (args.join(' ').startsWith(`projects describe ${P}`) ? { status: 0, stdout: 'ACTIVE\n', stderr: '' } : { status: 1, stdout: '', stderr: 'ERROR: NOT_FOUND: 404' });
    const io = /** @type {any} */ ({ root, home: HOME, env, dryRun: false, tty: false, run, say: (l) => said.push(l), settings: () => loadSettings({ env, root, repoRoot: root, localDir: null }) });
    assert.equal(await wizardMain([], { io, steps: [names, cloudStep] }), 1);
    assert.ok(said.some((l) => l.startsWith(`❌ the account the trains run as is not saved yet: ${AGENT} first needs the service account ${AGENT}`)), said.join('\n'));
    assert.match(said.join('\n'), /\nNext steps:\n {2}1\. cloud:\n(?: {5}- .*\n)* {5}- the account the trains run as is not saved yet/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// protects: an answers file that moves the project, with no account answer, writes and checks the new project's agent; an explicit answer is written as given (#582)
test("#582 the env names project A, the answers file names B and no account: B's agent is checked and written; an explicit answer stays as given", async () => {
  const fetched = globalThis.fetch;
  /** @param {Record<string, string>} given */
  const ride = async (given) => {
    const root = tmp('gcp-account-moved-');
    fs.mkdirSync(path.join(root, '.git'));
    fs.symlinkSync(RT, path.join(root, SYSTEM_FOLDER));
    try {
      const env = { RT_GCP_PROJECT: P, RT_DATASET: 'example_dataset' };
      const asked = [];
      const urls = [];
      globalThis.fetch = /** @type {any} */ (async (url) => (urls.push(String(url)), { ok: true, json: async () => ({ permissions: [...RUNTIME_PERMISSIONS] }) }));
      const deployment = { id: 'deployment', title: 'names the project', detect: () => ({}), questions: () => [{ id: 'RT_GCP_PROJECT', text: 'the project?' }], apply: (f, a) => ((env.RT_GCP_PROJECT = String(a.RT_GCP_PROJECT)), { lines: [], status: 0, commands: [] }) };
      const run = (file, args) => (asked.push([file, ...args].join(' ')), args[1] === 'print-access-token' ? { status: 0, stdout: 'ya29.stand-in\n', stderr: '' } : { status: null, stdout: '', stderr: '' });
      const settings = () => loadSettings({ env, root, repoRoot: root, localDir: null });
      const io = /** @type {any} */ ({ root, home: HOME, env, dryRun: false, tty: false, run, say: () => {}, settings });
      const file = path.join(root, 'answers.json');
      fs.writeFileSync(file, JSON.stringify({ 'deployment.RT_GCP_PROJECT': 'other-project-b', ...given }));
      await wizardMain(['--answers', file], { io, steps: [deployment, cloudStep] });
      return { account: settings().get('gcpAccount'), tokens: asked.filter((a) => a.includes('print-access-token')), urls };
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  };
  try {
    const moved = await ride({});
    assert.equal(moved.account, B_AGENT);
    assert.deepEqual(moved.tokens, [`gcloud auth print-access-token ${B_AGENT}`], "B's agent is checked as itself");
    assert.ok(moved.urls.every((u) => u.includes('/projects/other-project-b:')), moved.urls.join('\n'));
    const explicit = await ride({ 'cloud.gcpAccount': AGENT });
    assert.equal(explicit.account, AGENT, 'an explicit answer is written as given');
  } finally {
    globalThis.fetch = fetched;
  }
});

// protects: grants this account cannot read do not hold the key back once the agent's own permissions read ✅; a gap does (#556)
test('#556 unreadable agent grants: RT_GCP_ACCOUNT is written when testIamPermissions as the agent holds every permission, and not when one lacks', async () => {
  const root = tmp('gcp-account-own-');
  fs.mkdirSync(path.join(root, '.git'));
  fs.symlinkSync(RT, path.join(root, SYSTEM_FOLDER));
  const fetched = globalThis.fetch;
  try {
    const env = { RT_GCP_PROJECT: P, RT_DATASET: 'example_dataset' };
    const settings = () => loadSettings({ env, root, repoRoot: root, localDir: null });
    const asked = [];
    const run = (file, args) => (asked.push([file, ...args].join(' ')), { status: 0, stdout: 'ya29.stand-in\n', stderr: '' });
    const io = /** @type {any} */ ({ root, home: HOME, env, dryRun: false, settings, run });
    const region = String(settings().get('region'));
    const facts = { mode: 'cloud', project: P, dataset: 'example_dataset', region, repository: String(settings().get('runnerRepository')), system: path.join(root, SYSTEM_FOLDER), account: null, apis: [] };
    const ids = itemsOf(namesOf(P, 'example_dataset', region, facts.repository), { home: io.home, system: facts.system }).map((i) => i.id);
    const states = Object.fromEntries(ids.map((id) => [id, ['agent-locks', 'agent-staging'].includes(id) ? 'unread' : 'there']));
    const answer = (held) => (globalThis.fetch = /** @type {any} */ (async () => ({ ok: true, json: async () => ({ permissions: held }) })));

    answer(RUNTIME_PERMISSIONS.slice(1));
    const lacking = await cloudStep.apply({ ...facts, states }, {}, io, { facts: {}, steps: [] });
    assert.match(lacking.lines.at(-1).text, /^the account the trains run as is not saved yet: .*first needs claude-agent: roles\/bigquery\.jobUser on the project: the commands this step offers make them, then run this step again$/);
    assert.equal(fs.existsSync(path.join(root, 'rational-trains.env')), false);

    answer([...RUNTIME_PERMISSIONS]);
    const written = await cloudStep.apply({ ...facts, states }, {}, io, { facts: {}, steps: [] });
    assert.equal(written.status, 1, "the unread grants stay ❌ for the owner's run");
    assert.ok(written.lines.some((l) => l.mark === MARK.warn && l.text.includes("for the project's owner to grant or to read")), JSON.stringify(written.lines));
    assert.equal(settings().get('gcpAccount'), AGENT);
    assert.deepEqual(asked, [`gcloud auth print-access-token ${AGENT}`, `gcloud auth print-access-token ${AGENT}`], "the token is the agent's own");
  } finally {
    globalThis.fetch = fetched;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// protects: a sign-in the check prints never moves the active account, and the operator's own login is not asked of a pinned agent (#758)
test('#758 gcloud logged in: ✅ an active account, ➖ none with RT_GCP_ACCOUNT pinned, ❌ neither, its sign-in --no-activate', () => {
  assert.deepEqual(gcloudLoginVerdict(true, null), { ok: true, note: undefined });
  assert.equal(gcloudLoginVerdict(false, AGENT).ok, null);
  const none = gcloudLoginVerdict(false, null);
  assert.equal(none.ok, false);
  assert.match(none.note, /^`gcloud auth login <the account> --no-activate`, then RT_GCP_ACCOUNT=<that account>/);
});
