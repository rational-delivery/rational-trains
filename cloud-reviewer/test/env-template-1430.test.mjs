import { FAKE } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ConfigError, ENV_FILE, loadSettings, parseEnvLines, PROJECT_SECTION, REGISTRY, TEST_REAL_HOME } from '../../lib/settings.mjs';
import { HOSTS } from '../../lib/code-host/remotes.mjs';
import { checkSettings, EXAMPLE_FILE, groupsFor } from '../../lib/config.mjs';
import { LoginError, NOT_LOGGED_IN, readKey } from '../lib/deepseek.mjs';
import { readToken } from '../../quality/migration-ledger.mjs';
import { productRoot, SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const RT = systemRoot();
const checkoutFile = (rel) => (rel.startsWith(`${SYSTEM_FOLDER}/`) ? path.join(systemRoot(), rel.slice(SYSTEM_FOLDER.length + 1)) : path.join(root, rel));
const root = productRoot();
const NONE = { metadata: () => null, gcloud: () => null, gitRemote: () => null };
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const write = (file, text, mode) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, mode ? { mode } : undefined);
};
const template = fs.readFileSync(path.join(root, EXAMPLE_FILE), 'utf8');
const offered = [...template.matchAll(/^#?[ \t]*([A-Z][A-Z0-9_]*)=$/gm)].map((m) => m[1]);
const byVariable = new Map(REGISTRY.map((e) => [e.variable, e]));
/** A stand-in for a secret: made up, long enough to be one, easy to find in an output, and built at runtime so that no scanner reads a literal key here. */
const SECRET = ['stand', 'in', 'never', 'a', 'key'].join('-');

const MINE = ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'DEEPSEEK_API_KEY', 'GEMINI_API_KEY', 'GH_TOKEN', 'GOOGLE_APPLICATION_CREDENTIALS', 'SUPABASE_ACCESS_TOKEN', 'POSTHOG_HOST', 'POSTHOG_PROJECT_ID', 'POSTHOG_PERSONAL_API_KEY', 'CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN'];

// Credentials the code names that are not settings, each with why; any other key-shaped name must be in the template.
const NOT_SETTINGS = {
  ANTHROPIC_AUTH_TOKEN: "claude-pr.mjs sets it on a DeepSeek review's child from DEEPSEEK_API_KEY: never configured",
  CODEX_API_KEY: "codex-train.mjs sets it on its one retry's child after a ChatGPT plan's limit, from OPENAI_API_KEY: never configured",
  GITHUB_TOKEN: "the Gemini job's, from Secret Manager (deploy.sh --set-secrets): never on a developer's machine",
  GOOGLE_API_KEY: "thinking-probe.mjs's stand-in for a local stand-in server: never a key",
  RT_JOURNAL_TOKEN: "setup.sh sets it on journal-install.mjs's child from the operator's gcloud (#523): never configured",
  RT_RECORD_COMMIT: "train-release.mjs hands the release record's command the head it records (#2116): the seam's contract, never configured",
  RT_RELEASE_FILES: "train-release.mjs hands the release record's command the paths the release writes after it (#2116): the seam's contract, never configured",
  RT_SEAM_INVOCATION: "lib/seams/validate.mjs hands its adapter the invocation's file through it (#454): the seam's contract, never configured",
  RT_SEAM_RESULT: "lib/seams/validate.mjs names the file its adapter writes the result to (#454): the seam's contract, never configured",
  RT_SCOPE: "run-tests.sh hands a cmd: suite its scope, full or affected (#458): the tests seam's contract, never configured",
  RT_CHANGED_FILE: "run-tests.sh names the file of the paths a cmd: suite's change reaches (#458): the tests seam's contract, never configured",
  RT_NOTIFY_URGENT: "commandPush hands the push command what waits for the owner through it, as notify.sh --urgent does (#1545): the push's context, never configured",
  RT_NOTICE_SEVERITY: "notify() hands the push command the notice's severity through it, which notify.sh's level reads (#1651): the push's context, never configured",
  RT_ISSUE_URL: "the push's senders hand notify.sh the issue's address for its link through it (#2914): the push's context, never configured",
  RT_TICKS_HOME: "the rehearsal hands update.mjs, and update.mjs and activate.mjs their machine step, the ticks' HOME through it (#1484): one run's, never configured",
  RT_TICK_MINUTE_READ: "activate.mjs hands its machine step, whose tick-minute step reads it, that the check after it reads a deployment's own minute (#2537): one run's, never configured",
  RT_HUB_SUPERVISED: "the Factory Center hub's unit and LaunchAgent hand the hub they start its supervision through it (#2011): the service's, never configured",
  RT_SERVICES_STAND_IN: "a release check's machine hands update.mjs and its machine step its stand-in services through it (#2062): one run's, never configured",
  RT_GITHUB_ALERTS_TOKEN:"the cloud test builds', from Secret Manager (ci-github-alerts-token, #1756), handed to the static stage alone: on a developer's machine `gh auth token` stands in",
  RT_UPGRADE_SESSION: "upgrade-session.mjs hands the session it starts its own id, which the rt upgrade that session runs reads (#2678): one session's, never configured",
  RT_EXECUTION: 'verify-findings.mjs hands the car report it starts the fresh session it launched (#1574): a launcher sets it on its child, never configured',
  RT_EXECUTION_MODEL: 'verify-findings.mjs hands the car report it starts the model that answered (#1574): a launcher sets it on its child, never configured',
  RT_TEST_REACH: "run-tests.sh names a full run's records folder to the lane it traces (#1511): never configured",
  RT_TEST_REACH_OWNER: 'the trace hands each process it follows the lane test that started it (#1511): never configured',
  RT_TEST_REACH_ALIAS: 'the trace hands each process it follows the copies of the system its test made (#1511): never configured',
  RT_TEST_REACH_QUIET: "the trace hands a fixture's quiet copy's processes their silence (#1511): never configured",
  RT_PIN_RELEASE: "a key of rational-trains.pin, a file of its own that lib/pin.mjs alone reads (#2747): never in rational-trains.env",
  RT_PIN_MANIFEST: "a key of rational-trains.pin, a file of its own that lib/pin.mjs alone reads (#2747): never in rational-trains.env",
  RT_PIN_SOURCE: "a key of rational-trains.pin, a file of its own that lib/pin.mjs alone reads (#2747): never in rational-trains.env",
  RT_RUNNER_MACOS_ARM64: "the forge's repository variable naming macos-smoke's runner, set with gh variable set (#2169, #2476): the settings page names it, never in rational-trains.env",
};
const ENV_ONLY = ['RT_CHROMIUM', 'RT_PRODUCT_ROOT', 'RT_TEST_REAL_TOOLS'];

/** The system's code, tests and fixtures left out: the files a run executes. @param {string} dir @returns {string[]} */
function codeFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return ['test', 'node_modules', 'fixtures'].includes(d.name) ? [] : codeFiles(p);
    return /\.(?:mjs|js|m?ts|sh|yaml)$/.test(d.name) ? [p] : [];
  });
}

test('the template: every registered key named, only local names offered, none set, a copy reads clean', () => {
  for (const e of REGISTRY) assert.match(template, new RegExp(`\\b${e.variable}\\b`), `${e.variable} (${e.what}) is not named in ${EXAMPLE_FILE}`);
  for (const variable of MINE) assert.equal(byVariable.get(variable)?.levels.join(), 'local', variable);
  assert.ok(offered.length > 40, 'the template offers its names');
  for (const name of offered) {
    const e = byVariable.get(name);
    assert.ok(e, `${EXAMPLE_FILE} offers ${name}, which no tool reads`);
    assert.ok(e.levels.includes('local'), `${EXAMPLE_FILE} offers ${name}, which only the ${e.levels.join(' or ')} level may set`);
  }
  for (const line of parseEnvLines(template, EXAMPLE_FILE)) assert.equal(line.value, '', `${line.name} carries a value`);
  for (const m of template.matchAll(/^#[ \t]*([A-Z][A-Z0-9_]*)=(.*)$/gm)) if (byVariable.has(m[1])) assert.equal(m[2], '', `the commented ${m[1]} carries a value`);
  for (const e of REGISTRY.filter((x) => x.secret)) assert.ok(offered.includes(e.variable), `${e.variable} is a secret the template does not offer`);
  const templateLines = template.split('\n');
  for (const e of REGISTRY.filter((x) => x.fromEnvironment)) {
    const at = templateLines.findIndex((l) => l === `${e.variable}=` || l === `# ${e.variable}=`);
    assert.ok(at > 0, e.variable);
    assert.match(templateLines.slice(Math.max(0, at - 4), at).map((l) => l.replace(/^#\s?/, '')).join(' '), /from the environment/i, `${e.variable}: the template does not say its reader takes it from the environment alone`);
  }
  // The anthropic key stays commented out: in claude's environment it bills the API instead of the subscription.
  assert.match(template, /^# ANTHROPIC_API_KEY=$/m);

  const dir = tmp('rt-template-');
  try {
    fs.mkdirSync(path.join(dir, '.git'));
    write(path.join(dir, ENV_FILE), template);
    const s = loadSettings({ env: {}, root: dir, localDir: null, probes: NONE });
    assert.doesNotThrow(() => s.check());
    assert.equal(s.envFile(), path.join(dir, ENV_FILE));
    for (const variable of MINE) assert.equal(s.get(variable), null, variable);
    const filled = template.replace(/^([A-Z][A-Z0-9_]*)=$/gm, (_, name) => `${name}=${{ GOOGLE_APPLICATION_CREDENTIALS: '~/keys/sa.json', POSTHOG_HOST: 'https://eu.posthog.com', POSTHOG_PROJECT_ID: '100001', CLOUDFLARE_ACCOUNT_ID: '0123456789abcdef0123456789abcdef', RT_GCP_PROJECT: 'example-project', RT_DATASET: 'example_dataset', RT_REPO_OWNER: 'example-owner', RT_REPO_NAME: 'example-repo', RT_BOARD_NUMBER: '2', RT_SUPABASE_DEV: 'a'.repeat(20), RT_SUPABASE_PROD: 'b'.repeat(20), RT_SYSTEM_NAME: 'Example Trains', NTFY_TOPIC: 'a-long-random-topic', WATCHDOG_NOTIFY_CMD: '/usr/local/bin/notify' }[name] ?? SECRET}`);
    write(path.join(dir, ENV_FILE), filled);
    const t = loadSettings({ env: {}, root: dir, localDir: null, probes: NONE });
    assert.doesNotThrow(() => t.check());
    assert.equal(t.get('DEEPSEEK_API_KEY'), SECRET);
    assert.equal(t.sourceOf('SUPABASE_ACCESS_TOKEN')?.level, 'local');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('every credential and RT_ name the code reads is in the template, or written down as not a setting', () => {
  const credential = /\b[A-Z][A-Z0-9_]*_(?:API_KEY|TOKEN|CREDENTIALS)\b/g;
  const rtName = /\bRT_[A-Z0-9_]*[A-Z0-9]\b/g;
  const files = codeFiles(RT);
  assert.ok(files.length > 50, 'the system has code');
  /** @type {Map<string, string>} */
  const seen = new Map();
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    for (const [name] of [...text.matchAll(credential), ...text.matchAll(rtName)]) if (!seen.has(name)) seen.set(name, path.relative(root, file));
  }
  assert.ok(seen.has('DEEPSEEK_API_KEY') && seen.has('RT_DATASET'), 'the scan finds the names it is for');
  const unnamed = [...seen].filter(([name]) => !Object.hasOwn(NOT_SETTINGS, name) && !new RegExp(`\\b${name}\\b`).test(template));
  assert.deepEqual(unnamed.filter(([name]) => name !== 'RT_REVIEW_FACT'), [], 'named in the code, not in the template');
  for (const name of ENV_ONLY) assert.match(template, new RegExp(`environment only[^]*\\b${name}\\b`), name);
  for (const name of Object.keys(NOT_SETTINGS)) assert.ok(seen.has(name), `${name} is written down as not a setting, and no code names it any more`);
});

test("rational-trains.env's project part: the project's names pass, a system name there is refused", () => {
  assert.ok(PROJECT_SECTION.test('# ---- project ----') && PROJECT_SECTION.test('# project'));
  assert.ok(!PROJECT_SECTION.test('# the project id') && !PROJECT_SECTION.test('# ACME: project'));
  assert.match(template, /^# ---- project ----$/m);
  const dir = tmp('rt-project-part-');
  try {
    fs.mkdirSync(path.join(dir, '.git'));
    const localDir = path.join(dir, 'home');
    const load = () => loadSettings({ env: {}, root: dir, localDir, probes: NONE });
    write(path.join(dir, ENV_FILE), 'RT_DATASET=a_dataset\n# ---- project ----\nMY_APP_FLAG=on\nMY_APP_URL=https://x.example\n');
    assert.doesNotThrow(() => load().check());
    assert.equal(load().get('dataset'), 'a_dataset');
    write(path.join(dir, ENV_FILE), 'RT_DATASET=a_dataset\n# ---- project ----\nMY_APP_FLAG=on\nDEEPSEEK_API_KEY=' + SECRET + '\n');
    assert.throws(() => load().check(), (e) => e instanceof ConfigError && /line 4: DEEPSEEK_API_KEY .*below the project's line \(line 2\)/.test(e.message) && !e.message.includes(SECRET));
    write(path.join(dir, ENV_FILE), 'MY_APP_FLAG=on\n# ---- project ----\n');
    assert.throws(() => load().check(), (e) => e instanceof ConfigError && /line 1: MY_APP_FLAG, which no tool reads/.test(e.message));
    write(path.join(dir, ENV_FILE), 'RT_DATASET=a_dataset\n');
    write(path.join(localDir, 'dispatch.env'), '# ---- project ----\nMY_APP_FLAG=on\n');
    assert.throws(() => load().check(), (e) => e instanceof ConfigError && /dispatch\.env, line 2: MY_APP_FLAG/.test(e.message));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** Every login found, or none: --check's logins without a process started. @param {string | null} found */
const logins = (found) => Object.fromEntries(['claude', 'gh', 'gcloud', 'codex', 'wrangler', 'deepseekFile', 'supabaseFile'].map((k) => [k, () => found]));

test('--check: every group, set or missing, required or optional; no value printed; exit 1 on a missing requirement', () => {
  const GROUPS = groupsFor(HOSTS.github.needs);
  const listed = new Set(GROUPS.flatMap((g) => g.items.flatMap((i) => i.variables ?? [])));
  for (const variable of MINE) assert.ok(listed.has(variable), `${variable} is in a named group`);
  assert.deepEqual(GROUPS.filter((g) => g.required).map((g) => g.name), ['Claude', 'GitHub']);

  const dir = tmp('rt-check-');
  try {
    fs.mkdirSync(path.join(dir, '.git'));
    const fileSecret = `${SECRET}-file`;
    write(path.join(dir, ENV_FILE), `RT_REPO_OWNER=example-owner\nRT_REPO_NAME=example-repo\nDEEPSEEK_API_KEY=${fileSecret}\nRT_SUPABASE_DEV=${'a'.repeat(20)}\n`, 0o644);
    fs.chmodSync(path.join(dir, ENV_FILE), 0o644);
    const env = { HOME: dir, OPENAI_API_KEY: SECRET, POSTHOG_PROJECT_ID: '100001' };
    const run = (found, extra = {}) => checkSettings({ env: { ...env, ...extra }, root: dir, localDir: null, probes: NONE, logins: logins(found) });

    const ok = run('a stand-in login');
    const text = ok.lines.join('\n');
    assert.equal(ok.status, 0, text);
    assert.ok(!text.includes(SECRET) && !text.includes(fileSecret) && !text.includes('100001'), `a value was printed:\n${text}`);
    for (const e of REGISTRY) assert.match(text, new RegExp(`\\b${e.variable}\\b`), `${e.variable} is not in --check's report`);
    assert.match(text, /^Claude: set /m);
    assert.match(text, /^GitHub: set /m);
    assert.match(text, /^ {2}set {4} {2}DeepSeek's key \[DEEPSEEK_API_KEY\]: DEEPSEEK_API_KEY \(local: rational-trains\.env\)$/m);
    assert.match(text, /^ {2}set {4} {2}Codex: .*: OPENAI_API_KEY \(env\)$/m);
    assert.match(text, /^PostHog: partly set: 2 required item\(s\) missing /m);
    assert.match(text, /^Supabase: partly set: 1 required item\(s\) missing /m, 'dev in the file, the token by its old place, production missing');
    assert.match(text, /holds a secret and is open to other users \(mode 644\): chmod 600 it/);

    const none = run(null);
    const noneText = none.lines.join('\n');
    assert.equal(none.status, 1, noneText);
    assert.match(noneText, /^Claude: missing, required /m);
    assert.match(noneText, /^ {2}missing {2}the subscription: .* \(required\)$/m);
    assert.match(noneText, /^Google Cloud: missing, optional /m);
    assert.match(run(null, { CLAUDE_CODE_OAUTH_TOKEN: SECRET }).lines.join('\n'), /^ {2}set {4} {2}the subscription: .*: CLAUDE_CODE_OAUTH_TOKEN \(env\)$/m);

    // protects: #363 under RT_CLAUDE_ACCESS=api-key the key is Claude's required item, and no subscription is asked for
    const noClaude = (extra) => checkSettings({ env: { ...env, ...extra }, root: dir, localDir: null, probes: NONE, logins: { ...logins('a stand-in login'), claude: () => null } });
    const onKey = noClaude({ RT_CLAUDE_ACCESS: 'api-key', ANTHROPIC_API_KEY: SECRET });
    const onKeyText = onKey.lines.join('\n');
    assert.equal(onKey.status, 0, onKeyText);
    assert.match(onKeyText, /^Claude: set /m);
    assert.match(onKeyText, /^ {2}missing {2}the subscription: .* \(optional\)$/m);
    assert.match(onKeyText, /^ {2}set {4} {2}an Anthropic API key, .*: ANTHROPIC_API_KEY \(env\)$/m);
    assert.ok(!onKeyText.includes(SECRET), onKeyText);
    const noKey = noClaude({ RT_CLAUDE_ACCESS: 'api-key' });
    assert.equal(noKey.status, 1);
    assert.match(noKey.lines.join('\n'), /^ {2}missing {2}an Anthropic API key, .* \(required\)$/m);
    assert.equal(noClaude({ ANTHROPIC_API_KEY: SECRET }).status, 1, 'beside no RT_CLAUDE_ACCESS=api-key the key is never Claude');

    const refused = run('a stand-in login', { GH_TOKEN: 'has a space' });
    assert.equal(refused.status, 1);
    assert.match(refused.lines.join('\n'), /^ {2}refused {2}gh logged in .*\(a secret, not shown\)/m);
    assert.ok(!refused.lines.join('\n').includes('has a space'));

    write(path.join(dir, ENV_FILE), `OPENAI_API_KEY=${fileSecret}\nGH_TOKEN=${fileSecret}\n`);
    fs.chmodSync(path.join(dir, ENV_FILE), 0o644);
    const unexported = checkSettings({ env: { HOME: dir, GH_TOKEN: 'short' }, root: dir, localDir: null, probes: NONE, logins: logins(null) });
    const unexportedText = unexported.lines.join('\n');
    assert.match(unexportedText, /^ {2}missing {2}Codex: .*\(optional\): OPENAI_API_KEY is only in rational-trains\.env, and its reader takes it from the environment alone: export the file/m);
    assert.match(unexportedText, /^ {2}refused {2}gh logged in /m);
    assert.match(unexportedText, /holds a secret and is open to other users \(mode 644\)/);
    assert.ok(!unexportedText.includes(fileSecret) && !unexportedText.includes('short'), unexportedText);
    assert.equal(unexported.status, 1);
    const { deepseekFile: _ownLookup, ...noCommands } = logins(null);
    const refusedPath = checkSettings({ env: { HOME: dir, RT_DEEPSEEK_KEY_FILE: 'not a path' }, root: dir, localDir: null, probes: NONE, logins: noCommands });
    assert.match(refusedPath.lines.join('\n'), /^ {2}refused {2}the file holding DeepSeek's key/m);
    assert.equal(refusedPath.status, 1);
    assert.match(run(null, { OPENAI_API_KEY: SECRET }).lines.join('\n'), /^ {2}set {4} {2}Codex: .*: OPENAI_API_KEY \(env\)$/m);

    write(path.join(dir, ENV_FILE), 'RT_DATSET=x\n');
    const bad = run('a stand-in login');
    assert.equal(bad.status, 1);
    assert.match(bad.lines[0], /line 1: RT_DATSET, which no tool reads/);
    write(path.join(dir, ENV_FILE), `GH_TOKEN="${fileSecret}\n`);
    const quoted = run('a stand-in login');
    assert.equal(quoted.status, 1);
    assert.match(quoted.lines[0], /line 1: a quoted value must close its quote once.*its text is not shown/);
    assert.ok(!quoted.lines.join('\n').includes(fileSecret), quoted.lines[0]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the CLI: config.mjs --check prints the groups, never a value', () => {
  const dir = tmp('rt-check-cli-');
  try {
    fs.mkdirSync(path.join(dir, '.git'));
    for (const rel of ['rational-trains/lib/release.mjs', 'rational-trains/lib/settings.mjs', 'rational-trains/lib/env-names.mjs', 'rational-trains/lib/pin.mjs', 'rational-trains/lib/config.mjs', 'rational-trains/lib/code-host/remotes.mjs', 'rational-trains/lib/code-host/github/web.mjs', 'rational-trains/lib/code-host/github/gh/calls.mjs', 'rational-trains/lib/system-root.mjs', 'rational-trains/settings.defaults.conf', 'rational-trains.product.conf']) write(path.join(dir, rel), fs.readFileSync(checkoutFile(rel), 'utf8'));
    write(path.join(dir, ENV_FILE), `RT_REPO_OWNER=example-owner\nRT_REPO_NAME=example-repo\nCLOUDFLARE_API_TOKEN=${SECRET}\n`, 0o600);
    const bin = path.join(dir, 'bin');
    write(path.join(bin, 'claude'), '#!/bin/sh\necho \'{"loggedIn":true,"authMethod":"claude.ai","email":"someone@example.com"}\'\n', 0o755);
    write(path.join(bin, 'gh'), '#!/bin/sh\nexit 0\n', 0o755);
    write(path.join(bin, 'gcloud'), '#!/bin/sh\nexit 1\n', 0o755);
    write(path.join(bin, 'git'), '#!/bin/sh\nexit 1\n', 0o755);
    const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, GCE_METADATA_HOST: '127.0.0.1:9' };
    const r = spawnSync(process.execPath, [path.join(dir, 'rational-trains/lib/config.mjs'), '--check'], { encoding: 'utf8', env, timeout: 60_000 });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^Claude: set /m);
    assert.match(r.stdout, /`claude auth status`: the subscription/);
    // wrangler takes its token from the environment alone: in the file, unexported, it does not log wrangler in.
    assert.match(r.stdout, /^ {2}missing {2}wrangler logged in .*\(required\): CLOUDFLARE_API_TOKEN is only in rational-trains\.env/m);
    assert.ok(!r.stdout.includes(SECRET) && !r.stdout.includes('someone@example.com'), r.stdout);
    write(path.join(bin, 'claude'), '#!/bin/sh\necho \'{"loggedIn":true,"authMethod":"api_key"}\'\n', 0o755);
    const api = spawnSync(process.execPath, [path.join(dir, 'rational-trains/lib/config.mjs'), '--check'], { encoding: 'utf8', env, timeout: 60_000 });
    assert.equal(api.status, 1, api.stdout);
    assert.match(api.stdout, /^Claude: missing, required /m);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("DeepSeek's key and the Management API token: the loader first, the old place said once", () => {
  const dir = tmp('rt-old-place-');
  try {
    const keyFile = path.join(dir, 'auth.json');
    write(keyFile, JSON.stringify({ DEEPSEEK_API_KEY: `${SECRET}-old` }), 0o600);
    const tokenFile = path.join(dir, 'supabase-token.env');
    write(tokenFile, `${SECRET}-token-old\n`);
    const loader = (env) => loadSettings({ env, root: null, localDir: null, probes: NONE });

    /** @type {string[]} */
    const said = [];
    const say = (line) => said.push(line);
    assert.equal(readKey({ settings: loader({ DEEPSEEK_API_KEY: SECRET }), oldPlace: () => keyFile, say }), SECRET);
    assert.deepEqual(said, []);
    assert.equal(readKey({ settings: loader({}), oldPlace: () => keyFile, say }), `${SECRET}-old`);
    assert.equal(readKey({ settings: loader({}), oldPlace: () => keyFile, say }), `${SECRET}-old`);
    assert.equal(said.length, 1, 'said once');
    assert.match(said[0], /old place: DEEPSEEK_API_KEY in rational-trains\.env is its home now/);
    assert.ok(!said[0].includes(SECRET));
    assert.throws(() => readKey({ settings: loader({}), oldPlace: () => path.join(dir, 'none.json'), say }), (e) => e instanceof LoginError && e.message === NOT_LOGGED_IN);
    assert.equal(readKey({ file: keyFile }), `${SECRET}-old`);

    said.length = 0;
    assert.equal(readToken({ loaded: loader({ SUPABASE_ACCESS_TOKEN: SECRET }), file: tokenFile, say }), SECRET);
    assert.deepEqual(said, []);
    assert.equal(readToken({ loaded: loader({}), file: tokenFile, say }), `${SECRET}-token-old`);
    assert.equal(readToken({ loaded: loader({}), file: tokenFile, say }), `${SECRET}-token-old`);
    assert.equal(said.length, 1, 'said once');
    assert.match(said[0], /old place: SUPABASE_ACCESS_TOKEN in rational-trains\.env is its home now/);
    assert.ok(!said[0].includes(SECRET));
    assert.throws(() => readToken({ loaded: loader({}), file: path.join(dir, 'none'), say }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("under a test, the repository's own rational-trains.env gives no secret", () => {
  assert.ok(process.env[TEST_REAL_HOME], 'the test lanes import test-names.mjs');
  assert.equal(typeof FAKE.dataset, 'string');
  const dir = tmp('rt-test-secret-');
  try {
    fs.mkdirSync(path.join(dir, '.git'));
    write(path.join(dir, ENV_FILE), `RT_DATASET=a_dataset\nDEEPSEEK_API_KEY=${SECRET}\n`);
    const sandbox = loadSettings({ env: { [TEST_REAL_HOME]: '/nowhere' }, root: dir, localDir: null, probes: NONE });
    assert.equal(sandbox.get('DEEPSEEK_API_KEY'), SECRET, "a sandbox's file is read as a run would");
    const asOwn = (env) => loadSettings({ env, root: dir, repoRoot: dir, localDir: null, probes: NONE });
    assert.equal(asOwn({ [TEST_REAL_HOME]: '/nowhere' }).get('dataset'), 'a_dataset');
    assert.equal(asOwn({ [TEST_REAL_HOME]: '/nowhere' }).get('DEEPSEEK_API_KEY'), null);
    assert.equal(asOwn({}).get('DEEPSEEK_API_KEY'), SECRET);
    const own = loadSettings({ env: { [TEST_REAL_HOME]: '/nowhere' }, localDir: null, probes: NONE });
    for (const e of REGISTRY.filter((x) => x.secret)) {
      const where = own.sourceOf(e.key);
      assert.ok(!where || !where.file?.endsWith(ENV_FILE), `${e.variable} came from ${where?.file}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
