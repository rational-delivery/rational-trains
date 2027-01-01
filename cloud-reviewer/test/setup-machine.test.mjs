import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { sqliteProbe } from '../../lib/runtime.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { NO_IDENTITY } from '../../train/setup/bootstrap.mjs';
import { ghLogin } from '../../lib/code-host/github/doctor.mjs';
import { INSTALL, machineStep, suggestLanes } from '../../train/setup/steps/10-machine.mjs';
import { main } from '../../train/setup/wizard.mjs';

const GIB = 1024 ** 3;
const TOKEN = 'fake-oauth-for-tests-only';
const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
const fail = (stdout = '', stderr = '') => ({ status: 1, stdout, stderr });
const GH_STATUS = [
  'github.com',
  '  ✓ Logged in to github.com account octocat (keyring)',
  '  - Active account: true',
  '  - Token: gho_************************************',
  "  - Token scopes: 'gist', 'project', 'read:org', 'repo'",
].join('\n');

function scratch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-machine-'));
  return { home, done: () => fs.rmSync(home, { recursive: true, force: true }) };
}

/** A machine where every probe answers well unless `missing` or `answers` say otherwise. */
function machineIo({ home, platform = 'linux', missing = [], answers = {}, env = {}, root = home }) {
  const asked = [];
  const io = {
    root,
    home,
    env: { HOME: home, RT_PLATFORM_STANDIN: platform, ...env },
    dryRun: false,
    tty: false,
    run: (file, args) => {
      const key = [file, ...args].join(' ');
      asked.push(key);
      if (file === 'sh') return missing.includes(args[3]) ? fail() : ok(`/usr/bin/${args[3]}`);
      if (file === process.execPath) return answers.sqlite ?? ok();
      if (key in answers) return answers[key];
      if (key.endsWith('claude auth status --json')) return answers.claudeStatus ?? ok(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' }));
      if (key === 'gh auth status') return ok(GH_STATUS);
      if (key === 'git config --get-urlmatch credential.helper https://github.com') return ok('store');
      if (['AUTHOR', 'COMMITTER'].some((who) => key === `git ${root ? `-C ${root} ` : ''}-c user.useConfigOnly=true var GIT_${who}_IDENT`)) return typeof answers.identity === 'function' ? answers.identity(args) : (answers.identity ?? ok('t <t@t> 0 +0000'));
      if (key === 'gcloud config get-value project') return ok('example-project\n');
      if (key === 'systemctl --user is-system-running') return ok('running\n');
      if (key.startsWith('launchctl print gui/')) return ok();
      if (key.startsWith('security find-generic-password')) return { status: 44, stdout: '', stderr: '' };
      return fail();
    },
    gh: () => assert.fail('gh was asked'),
    say: () => {},
    ask: async () => false,
    settings: () => loadSettings({ env: io.env, root: home, localDir: null, repoRoot: home }),
  };
  return { io, asked };
}

const logins = ({ claude = true, gcloud = true } = {}) => () => ({ claude: () => (claude ? 'the subscription' : null), gcloud: () => (gcloud ? 'an active account' : null) });

function signIn(home, folder = '.claude') {
  fs.mkdirSync(path.join(home, folder), { recursive: true });
  fs.writeFileSync(path.join(home, folder, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: TOKEN } }));
}

async function detect({ platform = 'linux', missing = [], answers = {}, found, wsl = false, cores = 8, gib = 32, stored = true, env = {}, node = '24.11.0', noRoot = false } = {}) {
  const s = scratch();
  try {
    for (const folder of stored === true ? ['.claude'] : stored || []) signIn(s.home, folder);
    const { io, asked } = machineIo({ home: s.home, platform, missing, answers, env, ...(noRoot && { root: null }) });
    const step = machineStep({ loginsOf: logins(found), wsl: () => wsl, node, cores: () => cores, memory: () => gib * GIB });
    const facts = await step.detect(io, { facts: {}, steps: ['machine'] });
    const out = await step.apply(facts, {}, io, { facts: { machine: facts }, steps: ['machine'] });
    return { facts, out, asked, text: out.lines.map((l) => `${l.mark} ${l.text}`).join('\n') };
  } finally {
    s.done();
  }
}

// protects: every probe's verdict on Linux, with apt's install line for a required tool that is missing
test('#196 Linux: each probe gives its verdict, a missing tool its apt install line', async () => {
  const all = await detect();
  assert.equal(all.out.status, 0);
  assert.doesNotMatch(all.text, /❌/);
  assert.match(all.text, /^✅ OS: Linux, stood in for a test$/m);
  for (const t of ['git', 'gh', 'claude', 'gcloud', 'bq', 'tmux', 'curl', 'crontab', 'flock']) assert.match(all.text, new RegExp(`^✅ ${t}: found$`, 'm'));
  assert.match(all.text, /^✅ gh: signed in, with the `repo` scope$/m);
  assert.match(all.text, /^✅ claude: signed in \(the subscription\)$/m);
  assert.match(all.text, /^✅ systemctl --user: running$/m);
  assert.ok(!all.asked.some((k) => k.startsWith('launchctl')), 'no launchctl on Linux');

  const { text, out } = await detect({ missing: ['tmux', 'curl', 'crontab', 'flock', 'git'] });
  assert.equal(out.status, 1);
  for (const t of ['tmux', 'curl', 'crontab', 'flock', 'git']) assert.match(text, new RegExp(`^❌ ${t}: missing: ${INSTALL[t][1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}, then run this step again$`, 'm'));
  assert.match(text, /❌ tmux: missing: sudo apt install tmux, then run this step again/);
});

// protects: WSL is Linux, and a WSL without systemd is told to switch it on in wsl.conf
test('#196 WSL: Linux (WSL), and no user manager on a WSL without systemd names wsl.conf', async () => {
  const { text, facts } = await detect({ wsl: true, answers: { 'systemctl --user is-system-running': fail('offline\n') } });
  assert.match(text, /^✅ OS: Linux \(WSL\)/m);
  assert.equal(facts.wsl, true);
  assert.equal(facts.serviceManager, false);
  assert.match(text, /^❌ systemctl --user: offline: put \[boot\] systemd=true in \/etc\/wsl\.conf, then wsl --shutdown, then run this step again$/m);

  const booted = await detect({ wsl: true, answers: { 'systemctl --user is-system-running': fail('', 'Failed to connect to bus'), 'systemctl is-system-running': ok('running\n') } });
  assert.match(booted.text, /^❌ systemctl --user: no user manager: loginctl enable-linger/m);
});

// protects: macOS takes brew's install lines, launchctl for the service manager, and no flock as ➖ rather than ❌
test('#196 macOS: brew install lines, launchctl print, and flock absent is not ❌', async () => {
  const all = await detect({ platform: 'darwin', missing: ['flock'] });
  assert.equal(all.out.status, 0);
  assert.match(all.text, /^✅ OS: macOS/m);
  assert.match(all.text, /^➖ flock: not on macOS, and not needed there$/m);
  assert.match(all.text, /^✅ launchctl: your login session$/m);
  assert.ok(!all.asked.some((k) => k.startsWith('systemctl') || k === 'sh -c command -v "$1" sh flock'), 'neither systemctl nor flock on macOS');

  const { text } = await detect({ platform: 'darwin', missing: ['tmux', 'claude', 'gh'] });
  assert.match(text, /^❌ tmux: missing: brew install tmux, then run this step again$/m);
  assert.match(text, /^❌ claude: missing from the PATH and from Claude Desktop's folder \/\S+\/Library\/Application Support\/Claude\/claude-code: brew install --cask claude-code, then run this step again$/m);
  assert.match(text, /^❌ gh: missing: brew install gh, then run this step again$/m);
});

// protects: on macOS the login is the Keychain item's presence, asked without -w, never its value
test("#196 macOS: claude's login read from the Keychain item's presence, never with -w", async () => {
  const keychain = await detect({ platform: 'darwin', stored: false, answers: { 'security find-generic-password -s Claude Code-credentials': ok() } });
  assert.match(keychain.text, /^✅ claude: signed in \(the subscription\)$/m);
  assert.ok(keychain.asked.includes('security find-generic-password -s Claude Code-credentials'));
  assert.ok(!keychain.asked.some((k) => k.includes(' -w')), 'the secret is never asked for');

  const none = await detect({ platform: 'darwin', stored: false });
  assert.match(none.text, /^❌ claude: signed in, but with no saved sign-in the trains can read \(no Keychain item\): run claude and type \/login in it, then run this step again$/m);
  assert.equal(none.facts.claude.signedIn, false);
});

// protects: the login check reads the accounts the gate reads, RT_CLAUDE_ACCOUNTS, signed in when any of them is (#337)
test('#337 claude: signed in when any RT_CLAUDE_ACCOUNTS account is, whatever ~/.claude holds', async () => {
  const env = { RT_CLAUDE_ACCOUNTS: 'main=~/.claude,family=~/.claude-family', ANTHROPIC_API_KEY: 'stand-in' };
  const family = await detect({ stored: ['.claude-family'], found: { claude: false }, env });
  assert.equal(family.out.status, 0);
  assert.match(family.text, /^✅ claude: signed in \(the subscription; the accounts the trains use, signed in: family\)$/m);
  assert.equal(family.facts.claude.signedIn, true);
  assert.ok(family.asked.some((k) => /^env -u ANTHROPIC_API_KEY CLAUDE_CONFIG_DIR=\/.*\/\.claude-family \/usr\/bin\/claude auth status --json$/.test(k)), "family's own subscription, without the provider key");

  const answers = { claudeStatus: ok(JSON.stringify({ loggedIn: true, authMethod: 'api-key' })) };
  const apiKey = await detect({ stored: ['.claude-family'], found: { claude: false }, env: { RT_CLAUDE_ACCOUNTS: env.RT_CLAUDE_ACCOUNTS }, answers });
  assert.equal(apiKey.out.status, 1);
  assert.match(apiKey.text, /^❌ claude: not signed in to the subscription in your list of Claude accounts \(main, family\): claude auth login, then run this step again$/m);
  const keyOnly = await detect({ stored: ['.claude-family'], found: { claude: false }, env, answers });
  assert.equal(keyOnly.out.status, 0, 'no subscription, and the key runs Claude (#206)');
  assert.match(keyOnly.text, /^➖ claude: not signed in to the subscription in your list of Claude accounts \(main, family\): Claude runs on your API key, billed per token$/m);

  const listedOut = await detect({ env: { RT_CLAUDE_ACCOUNTS: 'family=~/.claude-family' } });
  assert.equal(listedOut.out.status, 1);
  assert.match(listedOut.text, /^❌ claude: signed in, but with no saved sign-in the trains can read in your list of Claude accounts \(family\): run claude and type \/login in it, then run this step again$/m);

  const refused = await detect({ env: { RT_CLAUDE_ACCOUNTS: 'family' } });
  assert.equal(refused.out.status, 1);
  assert.match(refused.text, /^❌ claude: .*\(RT_CLAUDE_ACCOUNTS\) is not name=<config dir> pairs/m);
  assert.equal(refused.facts.claude.signedIn, false);
});

// protects: Windows is refused in platformOf's words and nothing else is probed
test('#196 win32 is ❌ in platformOf\'s words, and nothing is probed', async () => {
  const { text, out, asked, facts } = await detect({ platform: 'win32' });
  assert.equal(out.status, 1);
  assert.match(text, /^❌ OS: Rational Trains runs on Linux \(WSL counts\) and macOS, not on win32; on Windows, use WSL, then run this step again there$/m);
  assert.deepEqual(asked, []);
  assert.deepEqual(facts, { platform: null });
});

// protects: tmux is required, gcloud is optional and its absence turns the cloud off
test('#196 a missing tmux is ❌; a missing gcloud is ➖ and cloud: false', async () => {
  const tmux = await detect({ missing: ['tmux'] });
  assert.match(tmux.text, /^❌ tmux: missing: sudo apt install tmux, then run this step again$/m);
  assert.equal(tmux.facts.tmux, false);

  const gcloud = await detect({ missing: ['gcloud'] });
  assert.equal(gcloud.out.status, 0);
  assert.match(gcloud.text, /^➖ gcloud: missing: install it from https:\/\/cloud\.google\.com\/sdk\/docs\/install, then run this step again$/m);
  assert.match(gcloud.text, /^➖ Google Cloud: not used; the trains' records stay in a file on this machine/m);
  assert.equal(gcloud.facts.cloud, false);
  assert.ok(!gcloud.asked.includes('gcloud config get-value project'));

  const signedOut = await detect({ found: { gcloud: false } });
  assert.equal(signedOut.facts.cloud, false);
  assert.ok(!signedOut.asked.includes('gcloud config get-value project'), 'no project read without an account');
  const unset = await detect({ answers: { 'gcloud config get-value project': { status: 0, stdout: '', stderr: '(unset)' } } });
  assert.deepEqual([unset.facts.cloud, unset.facts.gcloud.project], [false, null]);
  assert.deepEqual([(await detect()).facts.cloud, (await detect()).facts.gcloud.project], [true, 'example-project']);
});

// protects: the step's one runtime line is lib/runtime.mjs's verdict on the system's own tree, never a bare import
test("#304 runtime: a Node below package.json's floor, or a node:sqlite short of a capability, is ❌ with its reason", async () => {
  const probe = [process.execPath, '--input-type=module', '-e', sqliteProbe(path.join(systemRoot(), 'lib/sqlite.mjs'))].join(' ');
  const fine = await detect();
  assert.match(fine.text, /^✅ Node 24\.11\.0: ok$/m);
  assert.ok(fine.asked.includes(probe), 'the SQLite check in a child process');
  assert.equal(fine.facts.runtime, true);

  const old = await detect({ node: '22.19.0' });
  assert.equal(old.out.status, 1);
  assert.match(old.text, /^❌ Node 22\.19\.0 cannot run this release \(this release needs Node ≥ 24; this machine runs 22\.19\.0\): nvm install 24, then run this step again$/m);
  assert.deepEqual([old.facts.runtime, old.asked.includes(probe)], [false, false]);

  const sqlite = await detect({ answers: { sqlite: fail('the SQLite journal needs Node 24 LTS: its node:sqlite has no DatabaseSync.aggregate()\n') } });
  assert.equal(sqlite.out.status, 1);
  assert.match(sqlite.text, /^❌ Node 24\.11\.0 cannot run this release \(the SQLite journal needs Node 24 LTS: its node:sqlite has no DatabaseSync\.aggregate\(\)\): nvm install 24, then run this step again$/m);
});

// protects: the gh token's scopes come from the active github.com account, in both gh output formats
test('#196 gh: repo required, project optional, read from the active github.com account only', async () => {
  const older = '  ✓ Logged in to github.com as octocat (oauth_token)\n  ✓ Token: gho_****\n  ✓ Token scopes: gist, read:org, repo, workflow';
  assert.deepEqual(ghLogin(older), { signedIn: true, scopes: ['gist', 'read:org', 'repo', 'workflow'] });
  const two = `${GH_STATUS.replace('true', 'false')}\n\n  ✓ Logged in to github.com account other (keyring)\n  - Active account: true\n  - Token scopes: 'gist'`;
  assert.deepEqual(ghLogin(two), { signedIn: true, scopes: ['gist'] });
  assert.deepEqual(ghLogin('  X Failed to log in to github.com account octocat (keyring)\n  - Active account: true'), { signedIn: false, scopes: null });
  assert.deepEqual(ghLogin('You are not logged into any GitHub hosts. To log in, run: gh auth login'), { signedIn: false, scopes: null });

  const noRepo = await detect({ answers: { 'gh auth status': fail('', two) } });
  assert.match(noRepo.text, /^❌ gh: signed in, without the `repo` scope: gh auth refresh -s repo, then run this step again$/m);
  assert.match(noRepo.text, /^➖ gh: no `project` scope, which a board needs: gh auth refresh -s project, then run this step again$/m);
  const out = await detect({ answers: { 'gh auth status': fail('', 'You are not logged into any GitHub hosts.') } });
  assert.match(out.text, /^❌ gh: not signed in to github\.com: gh auth login, then run this step again$/m);
  const helper = await detect({ answers: { 'git config --get-urlmatch credential.helper https://github.com': fail() } });
  assert.match(helper.text, /^❌ git: no credential helper for https:\/\/github\.com, which the first copy of Rational Trains needs: gh auth setup-git, then run this step again$/m);
});

// protects: a machine whose git cannot sign bootstrap's commit told so, with the two git config commands
test('#380 git: no name and email for commits is ❌, naming git config user.name and user.email', async () => {
  assert.match((await detect()).text, /^✅ git: a name and email for commits$/m);
  const outside = await detect({ noRoot: true });
  assert.match(outside.text, /^✅ git: a name and email for commits$/m, 'no checkout: asked without -C');
  for (const who of ['AUTHOR', 'COMMITTER']) assert.ok(outside.asked.includes(`git -c user.useConfigOnly=true var GIT_${who}_IDENT`), who);
  const none = await detect({ answers: { identity: fail('', 'fatal: empty ident name not allowed') } });
  assert.equal(none.out.status, 1);
  assert.ok(none.text.includes(`❌ git: ${NO_IDENTITY}`), none.text);
  assert.match(NO_IDENTITY, /git config --global user\.name .*git config --global user\.email /);
});

const IDENT_NAMES = ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL', 'GIT_CONFIG_COUNT'];
const realGit = (vars) => (args) => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !IDENT_NAMES.includes(k)));
  return spawnSync('git', args, { encoding: 'utf8', env: { ...env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', ...vars } });
};

const AUTHOR = { GIT_AUTHOR_NAME: 'rtcheck', GIT_AUTHOR_EMAIL: 'rtcheck@localhost' };

// protects: an identity git guesses (a Mac's account name and dotted host name) is ❌, the committer's too, while ci/macos-check.mjs's GIT_AUTHOR_* and GIT_COMMITTER_* pass
test('#505 git: a guessed identity is ❌, author or committer; GIT_AUTHOR_* and GIT_COMMITTER_* are a name and email', async () => {
  const guessed = realGit({ GIT_AUTHOR_NAME: 'Newcomer', EMAIL: 'newcomer@macbook.example' });
  assert.equal(guessed(['var', 'GIT_AUTHOR_IDENT']).status, 0, 'the guess the old check took');
  for (const identity of [guessed, realGit({ ...AUTHOR, EMAIL: 'newcomer@macbook.example' })]) {
    const refused = await detect({ answers: { identity } });
    assert.equal(refused.out.status, 1);
    assert.ok(refused.text.includes(`❌ git: ${NO_IDENTITY}`), refused.text);
  }
  const named = await detect({ answers: { identity: realGit({ ...AUTHOR, GIT_COMMITTER_NAME: 'rtcheck', GIT_COMMITTER_EMAIL: 'rtcheck@localhost' }) } });
  assert.match(named.text, /^✅ git: a name and email for commits$/m);
});

// protects: #67's lanes, min(3, cores/4, GiB/8) at least 1, and cores ÷ lanes workers at least 2
test('#196 the lanes: 1 for 2 cores, 3 for 16 cores and 32 GiB, never above 3', async () => {
  assert.deepEqual(suggestLanes(2, 4 * GIB), { lanes: 1, workers: 2 });
  assert.deepEqual(suggestLanes(16, 32 * GIB), { lanes: 3, workers: 5 });
  assert.deepEqual(suggestLanes(128, 512 * GIB), { lanes: 3, workers: 42 });
  assert.deepEqual(suggestLanes(16, 8 * GIB), { lanes: 1, workers: 16 });
  const { text, facts } = await detect({ cores: 16, gib: 32 });
  assert.match(text, /^ suggested: 3 lanes, 5 test workers each \(16 cores, 32 GiB\)$/m);
  assert.deepEqual([facts.cores, facts.memoryGiB, facts.lanes, facts.workers], [16, 32, 3, 5]);
});

// protects: the plan shows the machine's facts and holds no path in a login's folder nor any value read from it
test("#196 wizard --plan --json shows the machine's facts and nothing from a login's file", async () => {
  const s = scratch();
  try {
    signIn(s.home);
    const said = [];
    const { io } = machineIo({ home: s.home });
    const step = machineStep({ loginsOf: logins(), wsl: () => false, node: '24.11.0', cores: () => 8, memory: () => 32 * GIB });
    assert.equal(await main(['--plan', '--json'], { io: { ...io, say: (l) => said.push(l) }, steps: [step] }), 0);
    const [machine] = JSON.parse(said.join('\n')).steps;
    assert.deepEqual(machine.facts, {
      platform: 'linux', wsl: false, node: '24.11.0', runtime: true, git: true,
      gh: { installed: true, signedIn: true, repo: true, project: true, gitCredential: true },
      claude: { installed: true, signedIn: true },
      gcloud: { installed: true, account: true, project: 'example-project', bq: true },
      cloud: true, tmux: true, curl: true, crontab: true, flock: true, serviceManager: true,
      cores: 8, memoryGiB: 32, lanes: 2, workers: 4,
    });
    assert.deepEqual(machine.questions, []);
    for (const leak of [TOKEN, '.credentials', s.home, 'gho_', 'octocat']) assert.ok(!said.join('\n').includes(leak), `no ${leak} in the plan`);
  } finally {
    s.done();
  }
});
