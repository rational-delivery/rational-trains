import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { claudeCli, conductorClaude, defaultLogins, desktopCliDir } from '../../lib/config.mjs';
import { ENV_FILE, loadSettings, PRODUCT_FILE } from '../../lib/settings.mjs';
import { config as dispatchConfig } from '../../train/dispatch.mjs';
import { conductorRoot } from '../../train/lane-watch.mjs';
import { defaultIo, runChecks } from '../../train/doctor.mjs';
import { CORE } from '../../train/doctor/core.mjs';
import { deploymentStep } from '../../train/setup/steps/30-deployment.mjs';
import { machineStep } from '../../train/setup/steps/10-machine.mjs';
import { main as wizardMain } from '../../train/setup/wizard.mjs';
import { readPlace } from '../../train/todo-list.mjs';

const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-only-2305-')));
test.after(() => fs.rmSync(top, { recursive: true, force: true }));
const git = (/** @type {string} */ dir, /** @type {string[]} */ ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const BARE_PATH = '/usr/bin:/bin';
const checks = (/** @type {string[]} */ ...ids) => CORE.filter((c) => ids.includes(c.id));

/** A home whose only claude is Desktop's, signed in to the subscription for the folders named. @param {string} name @param {string[]} subscribed */
function desktopHome(name, subscribed) {
  const home = path.join(top, name);
  const dir = desktopCliDir(home, 'linux', {});
  fs.mkdirSync(path.join(dir, '2.1.335', 'a1'), { recursive: true });
  fs.mkdirSync(path.join(dir, '2.1.340', 'b2'), { recursive: true });
  fs.writeFileSync(path.join(dir, '2.1.335', 'a1', 'claude'), '#!/bin/sh\necho 2.1.335\n', { mode: 0o755 });
  const cli = path.join(dir, '2.1.340', 'b2', 'claude');
  const signed = subscribed.map((d) => `"${d}"`).join(' | ');
  fs.writeFileSync(cli, `#!/bin/sh\nif [ "$1" = --version ]; then echo '2.1.340 (Claude Code)'; exit 0; fi\ncase "\${CLAUDE_CONFIG_DIR:-$HOME/.claude}" in ${signed}) echo '{"loggedIn":true,"authMethod":"claude.ai"}';; *) echo '{"loggedIn":false}';; esac\n`, { mode: 0o755 });
  return { home, cli };
}

// protects: [2305-77fc9b] a Desktop-only user failed by the doctor on "claude not on the PATH", or an older bundled version picked
test('[2305-77fc9b] with no claude on the PATH and Desktop\'s bundled CLI present, doctor passes and names it', () => {
  const { home, cli } = desktopHome('found', []);
  assert.deepEqual(claudeCli({ env: { HOME: home, PATH: BARE_PATH }, platform: 'linux' }), { path: cli, desktop: true }, 'the newest version Desktop keeps');
  const io = defaultIo({ env: { HOME: home, USER: 'u', PATH: BARE_PATH, RT_PLATFORM_STANDIN: 'linux' }, root: null });
  const [row] = runChecks(io, checks('tool.claude')).checks;
  assert.deepEqual([row.level, row.found], ['ok', "2.1.340, Claude Desktop's own, ~/.config/Claude/claude-code/2.1.340/b2/claude"]);
  const mac = claudeCli({ env: { HOME: '/Users/u' }, platform: 'darwin', onPath: () => '', list: (d) => ({ '/Users/u/Library/Application Support/Claude/claude-code': ['2.1.9', '2.1.10'], '/Users/u/Library/Application Support/Claude/claude-code/2.1.10': [] })[d] ?? [], isFile: (f) => f.endsWith('2.1.10/claude') });
  assert.equal(mac?.path, '/Users/u/Library/Application Support/Claude/claude-code/2.1.10/claude', "macOS: Desktop's folder, 2.1.10 newer than 2.1.9");
  assert.deepEqual(claudeCli({ env: { HOME: home }, onPath: () => '/usr/local/bin/claude' }), { path: '/usr/local/bin/claude', desktop: false }, 'the PATH first');
});

// protects: [2305-cb2c7a] a doctor that fails with no claude at all yet names only the PATH, so the person never learns Desktop's folder was looked in
test('[2305-cb2c7a] with neither, doctor fails and names both places', () => {
  const home = path.join(top, 'none');
  fs.mkdirSync(home);
  const io = defaultIo({ env: { HOME: home, USER: 'u', PATH: BARE_PATH, RT_PLATFORM_STANDIN: 'linux' }, root: null });
  const [row] = runChecks(io, checks('tool.claude')).checks;
  assert.deepEqual([row.level, row.found], ['fail', "not on the PATH, nor in Claude Desktop's folder ~/.config/Claude/claude-code"]);
  assert.match(String(row.fix), /claude\.ai\/install\.sh/);
});

// protects: a Desktop-only user signed in, yet the login checks of the doctor and the wizard run a claude the PATH lacks, for the main account and an alternate one
test('[2305-77fc9b] the doctor\'s and the wizard\'s login checks run Desktop\'s CLI, for ~/.claude and for an alternate account', async () => {
  const alt = path.join(top, 'signed', '.claude-alt');
  const { home, cli } = desktopHome('signed', [path.join(top, 'signed', '.claude'), alt]);
  for (const d of [path.join(home, '.claude'), alt]) {
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, '.credentials.json'), '{}');
  }
  const env = { HOME: home, USER: 'u', PATH: BARE_PATH, RT_PLATFORM_STANDIN: 'linux', RT_CLAUDE_ACCOUNTS: `alt=${alt}` };
  assert.equal(defaultLogins(loadSettings({ env, root: null, localDir: null }), env, null).claude(), '`claude auth status`: the subscription');
  const io = defaultIo({ env, root: null });
  const rows = runChecks(io, checks('tool.claude', 'claude.login')).checks;
  assert.deepEqual(rows.map((r) => r.level), ['ok', 'ok'], JSON.stringify(rows));

  /** @type {string[]} */
  const ran = [];
  const wizardIo = {
    root: null,
    home,
    env,
    dryRun: false,
    tty: false,
    run: (/** @type {string} */ file, /** @type {string[]} */ args) => {
      ran.push([file, ...args].join(' '));
      if (file === 'sh' || file === 'env' || file === cli) return spawnSync(file, args, { encoding: 'utf8', env });
      if (file === 'gh') return { status: 0, stdout: "github.com\n  ✓ Logged in to github.com account octocat (keyring)\n  - Token scopes: 'repo'\n", stderr: '' };
      return { status: 0, stdout: file === 'systemctl' ? 'running\n' : '', stderr: '' };
    },
    gh: () => assert.fail('gh was asked'),
    say: () => {},
    ask: async () => false,
    prompt: async () => '',
    settings: () => loadSettings({ env, root: null, localDir: null }),
  };
  const facts = /** @type {any} */ (await machineStep({ wsl: () => false, node: '24.11.0', cores: () => 8, memory: () => 32 * 1024 ** 3 }).detect(/** @type {any} */ (wizardIo), { facts: {}, steps: [] }));
  assert.deepEqual(facts.claude, { installed: true, signedIn: true });
  assert.ok(ran.includes(`env CLAUDE_CONFIG_DIR=${alt} ${cli} auth status --json`), ran.join('\n'));
});

/** A product checkout whose to-do list lives in a repository of its own, named only in the team's product file. */
function product() {
  const dir = path.join(top, 'product');
  const root = path.join(dir, 'checkout');
  const lists = path.join(dir, 'lists.git');
  const origin = path.join(dir, 'origin.git');
  fs.mkdirSync(root, { recursive: true });
  for (const bare of [lists, origin]) execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  git(root, 'init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', 'product'], ['user.email', 'product@example.invalid'], ['commit.gpgsign', 'false']]) git(root, 'config', k, v);
  git(root, 'remote', 'add', 'origin', 'https://github.com/acme/shop.git');
  const place = `git ${lists} rt/todo TODO.md`;
  fs.writeFileSync(path.join(root, '.gitignore'), `${ENV_FILE}\n`);
  fs.writeFileSync(path.join(root, PRODUCT_FILE), `RT_TODO_LIST=${place}\n`);
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'start');
  git(root, 'push', '-q', origin, 'main');
  return { root, home: dir, lists, origin, place };
}

// protects: [2305-e0fdde] the To-do source left red until a hand-run init, or the init run in the runner's repository instead of the product's
test('[2305-e0fdde] the wizard offers and runs the list\'s init when the list is missing, and the To-do source then reads green', async () => {
  const p = product();
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('RT_')));
  const said = [];
  /** @type {string[][]} */
  const ran = [];
  const io = {
    root: p.root,
    home: p.home,
    env: {},
    dryRun: false,
    tty: false,
    run: (/** @type {string} */ file, /** @type {string[]} */ args) => {
      if (file === process.execPath) ran.push(args);
      const github = file === process.execPath ? { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${p.origin}.insteadOf`, GIT_CONFIG_VALUE_0: 'https://github.com/acme/shop.git' } : {};
      return file === 'git' || file === process.execPath ? spawnSync(file, args, { encoding: 'utf8', env: { ...env, ...github, HOME: p.home, RT_GCP_PROJECT: 'none', GIT_TERMINAL_PROMPT: '0' } }) : { status: 0, stdout: '', stderr: '' };
    },
    gh: () => assert.fail('gh was asked'),
    say: (/** @type {string} */ line) => said.push(line),
    ask: async () => false,
    prompt: async () => '',
    settings: () => loadSettings({ env: {}, root: p.root, localDir: null, repoRoot: p.root }),
  };
  const facts = (/** @type {string} */ id, /** @type {unknown} */ value) => ({ id, title: id, detect: () => value, questions: () => [], apply: () => ({ lines: [], status: 0, commands: [] }) });
  const machine = { cloud: false, gcloud: { installed: false, account: false, project: null }, gh: { project: false } };
  const steps = [facts('machine', machine), facts('keys', { claude: 'found' }), deploymentStep(() => ({ lines: [], status: 0 }))];
  const answers = path.join(p.home, 'answers.json');
  fs.writeFileSync(answers, '{}');

  assert.equal((await readPlace(p.root, p.place)).state, 'missing');
  assert.equal(await wizardMain(['--answers', answers, '--dry-run'], { io: { ...io, dryRun: true }, steps }), 0, said.join('\n'));
  assert.match(said.join('\n'), /todo-list\.mjs --init --repo \S+ --place 'git \S+lists\.git rt\/todo TODO\.md'.*on your yes, --yes deployment\.todo-init[\s\S]*not run: a dry run/);
  assert.deepEqual([ran.length, (await readPlace(p.root, p.place)).state], [0, 'missing'], 'a dry run offers it and runs nothing');

  said.length = 0;
  assert.equal(await wizardMain(['--answers', answers], { io, steps }), 0, said.join('\n'));
  assert.match(said.join('\n'), /not run: it waits for your yes \(--yes deployment\.todo-init\)/, 'no yes, no init');
  assert.match(said.join('\n'), /Next steps:[\s\S]*its init waits for your yes[\s\S]*wizard\.mjs --only deployment --yes deployment\.todo-init/, 'an init left unrun is a next step, never "nothing is left"');
  assert.equal(ran.length, 0);

  said.length = 0;
  assert.equal(await wizardMain(['--answers', answers, '--yes', 'deployment.todo-init'], { io, steps }), 0, said.join('\n'));
  assert.deepEqual(ran.map((a) => a.slice(1)), [['--init', '--repo', p.root, '--place', p.place]], 'the target repository and its effective list, the team\'s');
  assert.match(said.join('\n'), /ran ✅[\s\S]*✅ the to-do list: git \S+ rt\/todo TODO\.md holds it now/);
  assert.doesNotMatch(said.join('\n'), /its init waits for your yes/, 'the init ran: no next step for it');
  assert.equal(fs.existsSync(path.join(p.root, ENV_FILE)) && /RT_TODO_LIST/.test(fs.readFileSync(path.join(p.root, ENV_FILE), 'utf8')), false, "the team's fact stays out of the env file");
  assert.equal((await readPlace(p.root, p.place)).state, 'empty', 'the To-do source reads the list: green');
  assert.match(git(p.lists, 'show', 'rt/todo:TODO.md'), /^# To-do list$/m, 'the product\'s list repository holds it');

  said.length = 0;
  assert.equal(await wizardMain(['--answers', answers], { io, steps }), 0, said.join('\n'));
  assert.doesNotMatch(said.join('\n'), /todo-init/, 'a list that is there is not offered again');
});

// protects: a Desktop-only machine whose doctor passes while its conductors start a ~/.local/bin/claude that is not there
test('[2305-77fc9b] the conductor starts Desktop\'s CLI where ~/.local/bin/claude is not, read at each start; DISPATCH_CLAUDE and ~/.local/bin win', () => {
  const { home, cli } = desktopHome('conductor', []);
  assert.equal(conductorClaude({ home }), cli);
  assert.equal(dispatchConfig({ HOME: home, RT_CLAUDE_ACCOUNTS: undefined }).claude, cli);
  assert.equal(conductorClaude({ home, list: () => [], isFile: () => false }), null);
  const own = path.join(home, '.local', 'bin', 'claude');
  fs.mkdirSync(path.dirname(own), { recursive: true });
  fs.writeFileSync(own, '#!/bin/sh\n', { mode: 0o755 });
  assert.equal(conductorClaude({ home }), own);
  assert.equal(conductorClaude({ home: '/Users/u', platform: 'darwin', list: (d) => (d.endsWith('claude-code') ? ['2.1.9'] : []), isFile: (f) => f === '/Users/u/Library/Application Support/Claude/claude-code/2.1.9/claude' }), '/Users/u/Library/Application Support/Claude/claude-code/2.1.9/claude');
});

// protects: a step's own next steps (a board's manual view) lost when a command it offered ran and its reading again took the verdict
test('the wizard keeps a step\'s next steps through its reading again, and drops one whose command ran', async () => {
  /** @type {string[]} */
  const said = [];
  const step = {
    id: 'demo',
    title: 'demo',
    detect: () => ({}),
    questions: () => [],
    apply: () => ({ lines: [], status: 0, commands: [{ id: 'go', kind: 'yes', argv: ['true'] }], next: [{ what: 'the board view, by hand', step: null, argv: ['gh', 'project', 'view'] }, { what: 'go waits', step: 'demo', unless: 'go' }] }),
    after: () => ({ lines: [{ mark: '✅', text: 'read again' }], status: 0 }),
  };
  const io = { root: null, home: top, env: {}, dryRun: false, tty: false, run: () => ({ status: 0, stdout: '', stderr: '' }), gh: () => '', say: (/** @type {string} */ l) => said.push(l), ask: async () => false, prompt: async () => '', settings: () => loadSettings({ env: {}, root: null, localDir: null }) };
  const answers = path.join(top, 'demo-answers.json');
  fs.writeFileSync(answers, '{}');
  assert.equal(await wizardMain(['--answers', answers, '--yes', 'demo.go'], { io: /** @type {any} */ (io), steps: [/** @type {any} */ (step)] }), 0, said.join('\n'));
  assert.match(said.join('\n'), /the board view, by hand/);
  assert.doesNotMatch(said.join('\n'), /go waits/);
});

// protects: a lane watch that finds no conductor above it once the conductor is Desktop's CLI, in a folder with a space
test('[2305-77fc9b] the lane watch finds a conductor started from Desktop\'s folder, on macOS and Linux', () => {
  for (const cli of ['/Users/u/Library/Application Support/Claude/claude-code/2.1.9/claude', '/home/u/.config/Claude/claude-code/2.1.340/b2/claude']) {
    const procs = [{ pid: 10, ppid: 1, args: `${cli} --model claude-opus-5-5 --permission-mode auto` }, { pid: 11, ppid: 10, args: 'bash -c node train/lane-run.mjs' }];
    assert.equal(conductorRoot(/** @type {any} */ (procs), 11), 10, cli);
  }
  assert.equal(conductorRoot(/** @type {any} */ ([{ pid: 12, ppid: 1, args: 'bash /home/u/notes/claude stuff' }]), 12), null, 'any other path is not a conductor');
});
