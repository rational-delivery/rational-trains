import { NAMES_ENV } from '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { markObsolete } from '../../lib/deployment-obsolete.mjs';
import { TEST_CHECKOUT, TEST_REAL_HOME } from '../../lib/env-names.mjs';
import { stateDir } from '../../lib/files.mjs';
import { agentFile, labelOf } from '../../lib/launchd.mjs';
import { jobEnv, lastingPath, nodeCommand } from '../../lib/platform.mjs';
import { copyDir, entryCommand, hookPlan, hookVerdict, applyHook, promptCommand } from '../../lib/session-hook-install.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { CORE } from '../../train/doctor/core.mjs';
import { hubPlaces, unitAgent, watchdogFiles, watchdogPlaces } from '../../train/machine.mjs';
import { settingsStep } from '../../train/update-trial.mjs';
import { stubbedPath } from './fixtures/stubs.mjs';

const ROOT = systemRoot();
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'node-reaches-2671-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const at = (/** @type {string[]} */ ...rel) => path.join(ROOT, ...rel);
const write = (/** @type {string} */ file, /** @type {string} */ text, mode = 0o644) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode });
};
const read = (/** @type {string} */ file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');

/** The PATH of a machine with no Node: the tools the scripts call, a systemctl and a launchctl that do nothing, and a crontab kept in a file. */
const TOOLS = path.join(dir, 'tools');
const CRONTAB = path.join(dir, 'crontab.txt');
fs.mkdirSync(TOOLS);
for (const tool of ['sh', 'bash', 'cat', 'cut', 'date', 'dirname', 'env', 'getent', 'git', 'id', 'mkdir', 'sed', 'uname']) {
  const found = spawnSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
  if (found) fs.symlinkSync(found, path.join(TOOLS, tool));
}
for (const service of ['systemctl', 'launchctl']) write(path.join(TOOLS, service), '#!/bin/sh\nexit 0\n', 0o755);
write(path.join(TOOLS, 'crontab'), `#!/bin/sh\nif [ "$1" = -l ]; then [ ! -f '${CRONTAB}' ] || cat '${CRONTAB}'; else cat >'${CRONTAB}'; fi\n`, 0o755);

let homes = 0;
/** A home of its own, with what a child started by `env -i` there is given. */
function machine() {
  const home = path.join(dir, `home-${(homes += 1)}`);
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const data = path.join(home, '.local/share/rational-trains');
  const env = { ...NAMES_ENV, HOME: home, [TEST_REAL_HOME]: home, [TEST_CHECKOUT]: ROOT, PATH: TOOLS, RT_DEPLOYMENT: 'shop', DISPATCH_CRONTAB: path.join(TOOLS, 'crontab') };
  const bare = (/** @type {Record<string, string>} */ more = {}) => ['-i', ...Object.entries({ ...env, ...more }).map(([k, v]) => `${k}=${v}`)];
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {Record<string, string>} */ more = {}, /** @type {object} */ o = {}) => spawnSync('env', [...bare(more), cmd, ...args], { encoding: 'utf8', timeout: 60_000, ...o });
  const link = path.join(data, 'node');
  return {
    home, data, env, bare, run, link,
    runtime: (/** @type {string} */ v) => path.join(data, `runtimes/node-${v}/bin/node`),
    point: (/** @type {string} */ v) => {
      fs.symlinkSync(`runtimes/node-${v}`, `${link}.new`);
      fs.renameSync(`${link}.new`, link);
    },
  };
}

/** The link laid to a Node that notes each start, so a test tells it from any other Node of this machine. @param {ReturnType<typeof machine>} m */
function noted(m) {
  const log = path.join(m.home, 'starts.log');
  write(m.runtime('24.1.0'), `#!/bin/sh\nprintf '%s\\n' "$*" >>'${log}'\nexec '${process.execPath}' "$@"\n`, 0o755);
  m.point('24.1.0');
  return (/** @type {RegExp} */ what) => assert.match(read(log), what);
}

/** A repository with one commit. @param {string} name */
function repository(name) {
  const root = path.join(dir, name);
  fs.mkdirSync(root, { recursive: true });
  for (const args of [['init', '-q', '-b', 'main'], ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'one']]) execFileSync('git', args, { cwd: root });
  return root;
}

const settingsOf = (/** @type {string} */ home) => JSON.parse(read(path.join(home, '.claude/settings.json')));
const commandsOf = (/** @type {any} */ json) => ['SessionStart', 'UserPromptSubmit'].map((event) => (json.hooks[event] ?? []).flatMap((/** @type {any} */ g) => g.hooks.map((/** @type {any} */ h) => h.command)));

// protects: a schedule, a watchdog, a session hook or a plugin server that never starts where Node is the installer's alone (process)
test('[2671-59a6c2] with no Node on PATH and the link laid, the tick, the installed watchdog, the installed session hook and the MCP server each start', () => {
  const m = machine();
  const started = noted(m);
  assert.notEqual(m.run('sh', ['-c', 'command -v node']).status, 0, 'no Node on this PATH');

  markObsolete(stateDir(m.home, 'shop'), { to: 'the studio mac', now: new Date('2026-12-23T09:00:00Z'), by: 'andy@laptop' });
  const { PATH } = jobEnv({ home: m.home, platform: 'linux' });
  assert.equal(m.run('sh', ['-c', 'command -v node'], { PATH }).stdout.trim(), path.join(m.link, 'bin/node'), 'before any other of this machine');
  const tick = m.run('bash', [at('train/dispatch.sh'), '--tick'], { PATH: stubbedPath(PATH), RT_PLATFORM_STANDIN: 'linux' });
  assert.match(tick.stdout, /\| tick: skipped, this deployment is obsolete: /, tick.stderr);
  started(/lib\/platform\.mjs --name$/m);

  const node = (/** @type {string[]} */ ...args) => m.run('sh', [at('bin/rt-node'), ...args]);
  assert.equal(node('-p', 'process.env.PATH').stdout.trim(), `${TOOLS}:${m.link}/bin`, "a child's bare node is found, after any of the person's own");
  const laid = node(at('train/machine.mjs'), '--watchdog');
  assert.equal(laid.status, 0, laid.stdout + laid.stderr);
  const watchdog = watchdogPlaces({ home: m.home, deployment: 'shop' }).dir;
  assert.deepEqual([fs.statSync(path.join(watchdog, 'rt-node.sh')).mode & 0o777, watchdogFiles({ home: m.home, deployment: 'shop' }).includes(path.join(watchdog, 'rt-node.sh'))], [0o755, true], 'laid beside it, and kept for a rollback');
  const watch = m.run(path.join(watchdog, 'watchdog.sh'), ['--dry-run']);
  assert.equal(watch.status, 0, watch.stderr);
  started(new RegExp(`^${watchdog}/watchdog\\.mjs --dry-run$`, 'm'));

  const hook = node(at('lib/session-hook-install.mjs'), '--install', '--repo', repository('hooked'), '--follows', 'yes');
  assert.equal(hook.status, 0, hook.stdout + hook.stderr);
  const commands = commandsOf(settingsOf(m.home)).flat();
  assert.deepEqual(commands, [entryCommand(copyDir(m.home)), promptCommand(copyDir(m.home))]);
  for (const [command, what] of [[commands[0], '--session-start'], [commands[1], '--prompt']]) {
    const said = m.run('sh', ['-c', command], {}, { input: '{}' });
    assert.deepEqual([said.status, said.stderr], [0, ''], what);
    started(new RegExp(`^${copyDir(m.home)}/lib/session-hook\\.mjs ${what}$`, 'm'));
  }

  const server = JSON.parse(read(at('.mcp.json'))).mcpServers.trains;
  const args = server.args.map((/** @type {string} */ a) => a.replace('${CLAUDE_PLUGIN_ROOT}', ROOT).replace('${CLAUDE_PROJECT_DIR}', ROOT));
  const hello = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } };
  const mcp = m.run(server.command, args, {}, { input: `${JSON.stringify(hello)}\n` });
  assert.ok(JSON.parse(mcp.stdout.split('\n')[0]).result?.serverInfo, mcp.stderr);
  started(/train\/status\/mcp-server\.mjs --product /);
});

/** A Node of the installer's: the one that runs this test, by a name of its own. @param {string} file */
function layNode(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.linkSync(process.execPath, file);
  } catch {
    fs.copyFileSync(process.execPath, file, fs.constants.COPYFILE_FICLONE);
    fs.chmodSync(file, 0o755);
  }
}

/** The hub the unit names, started as systemd would, until it says its address. @param {ReturnType<typeof machine>} m @param {string} unit */
async function hubStarts(m, unit) {
  const env = Object.fromEntries([...unit.matchAll(/^Environment=(\w+)=(.*)$/gm)].map(([, k, v]) => [k, v.replaceAll('%h', m.home)]));
  const child = spawn('env', [...m.bare({ ...env, DISPATCH_CRONTAB: 'false' }), ...String(/^ExecStart=(.*)$/m.exec(unit)?.[1]).split(' ')], { stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    await new Promise((resolve, reject) => {
      let said = '';
      for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => /127\.0\.0\.1:\d+\//.test((said += d)) && resolve(null));
      child.on('exit', (code) => reject(new Error(`the hub exited ${code}: ${said}`)));
    });
  } finally {
    child.kill('SIGTERM');
  }
}

// protects: the hub, the push guard, the nightly run or the journal's pull calling a runtime an update has replaced (process)
test('[2671-3b665c] what an installed runtime writes names the link, and the hub, the push guard and the nightly line start after that runtime is replaced', async () => {
  const m = machine();
  layNode(m.runtime('24.1.0'));
  m.point('24.1.0');
  const old = path.dirname(m.runtime('24.1.0'));
  const linked = path.join(m.link, 'bin/node');
  const by = (/** @type {string[]} */ args, more = {}, o = {}) => {
    const r = m.run(m.runtime('24.1.0'), args, { PATH: `${old}:${TOOLS}`, RT_GCP_PROJECT: 'none', ...more }, o);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return r.stdout;
  };

  by(['--input-type=module', '-e', `
    import { installHub } from ${JSON.stringify(at('train/machine.mjs'))};
    const run = () => ({ status: 0, stdout: '', stderr: '', error: null });
    const r = installHub({ from: ${JSON.stringify(ROOT)}, home: process.env.HOME, run, platform: 'linux', keep: { port: 0, products: [] }, standIn: true });
    console.log(r.lines.join('\\n'));
    process.exitCode = r.ok ? 0 : 1;`]);
  const unit = read(hubPlaces(m.home).unit);
  assert.ok(unit.includes(`\nExecStart=${linked} ${at('train/ops/hub.mjs')} --port 0\n`), unit);
  assert.ok(unit.includes(`\nEnvironment=PATH=${m.home}/.local/bin:${m.link}/bin:/usr/local/bin:/usr/bin:/bin\n`), unit);

  const work = repository('guarded');
  by([at('train/push-guard.mjs'), '--install'], {}, { cwd: work });
  const guard = read(path.join(work, '.git/hooks/pre-push'));
  assert.match(guard, new RegExp(`^node='?${linked}'?$`, 'm'));

  by([at('train/journal-pull-schedule.mjs'), '--install'], { RT_GCP_PROJECT: 'example-project' });
  const pull = read(CRONTAB);
  assert.ok(pull.includes(` ${linked} ${at('train/journal-pull-schedule.mjs')} --run `), pull);
  fs.rmSync(CRONTAB);
  by([at('lib/test-executor/schedule.mjs'), '--install']);
  const nightly = read(CRONTAB).trim();
  assert.ok(nightly.includes(` PATH=${m.link}/bin:${TOOLS} RT_DEPLOYMENT=shop ${linked} `), nightly);
  for (const text of [unit, guard, pull, nightly]) assert.doesNotMatch(text, /runtimes\/node-/);

  layNode(m.runtime('24.2.0'));
  m.point('24.2.0');
  fs.rmSync(path.dirname(old), { recursive: true });

  await hubStarts(m, unit);

  const remote = path.join(dir, 'guarded.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  execFileSync('git', ['remote', 'add', 'origin', remote], { cwd: work });
  execFileSync('git', ['push', '-q', '--no-verify', 'origin', 'main'], { cwd: work });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--amend', '--allow-empty', '-m', 'rewritten'], { cwd: work });
  const push = m.run('git', ['push', '--force', 'origin', 'main'], {}, { cwd: work });
  assert.notEqual(push.status, 0);
  assert.match(push.stderr, /push guard: push refused/);

  markObsolete(stateDir(m.home, 'shop'), { to: 'the studio mac', now: new Date('2026-12-23T09:00:00Z'), by: 'andy@laptop' });
  const [, call, log] = /** @type {RegExpExecArray} */ (/^(?:\S+ ){5}(.* >> (\S+) 2>&1)/.exec(nightly));
  // The line names the primary checkout's copy; this one's runs here.
  const night = m.run('sh', ['-c', call.replace(/\S+\/lib\/test-executor\/schedule\.mjs/, at('lib/test-executor/schedule.mjs'))]);
  assert.match(read(log), /obsolete/, night.stderr);
});

// protects: a Node of the person's own, or a runtime with no link beside it, written as a link that leads nowhere (unit)
test('only an installed runtime with its link laid is written by the name of the link', () => {
  const m = machine();
  const own = '/opt/nvm/versions/node/v24.1.0/bin/node';
  write(m.runtime('24.1.0'), '', 0o755);
  assert.deepEqual([own, m.runtime('24.1.0')].map(nodeCommand), [own, m.runtime('24.1.0')]);
  m.point('24.1.0');
  assert.deepEqual([own, m.runtime('24.1.0'), `${m.data}/runtimes/node-24.1.0/lib/x`].map(nodeCommand), [own, path.join(m.link, 'bin/node'), `${m.data}/runtimes/node-24.1.0/lib/x`]);
  assert.equal(lastingPath(`/a:${path.dirname(m.runtime('24.1.0'))}::/b`), `/a:${m.link}/bin::/b`);
});

// protects: a second session hook beside the first, or an update's trial stopped by the older hook's line (integration)
test('[2671-d86c3d] a session hook installed in the old form is replaced once by the line through bin/rt-node, never doubled', () => {
  const m = machine();
  const copy = copyDir(m.home);
  const repo = { checkout: repository('old-hook'), follows: true };
  const plan = () => hookPlan({ env: { HOME: m.home }, home: m.home, schedule: '', repo });
  applyHook(plan());
  const settings = path.join(m.home, '.claude/settings.json');
  const theirs = { matcher: 'startup', hooks: [{ type: 'command', command: 'echo theirs' }] };
  const old = settingsOf(m.home);
  for (const [event, line] of [['SessionStart', entryCommand(copy)], ['UserPromptSubmit', promptCommand(copy)]]) old.hooks[event][0].hooks[0].command = line.replace(/^sh \S+ (?=\S+\/lib\/session-hook\.mjs\S* --)/, 'node ');
  assert.deepEqual(commandsOf(old).flat().map((c) => c.split(' ')[0]), ['node', 'node'], 'the lines a release before this one wrote');
  old.hooks.SessionStart.unshift(theirs);
  write(settings, JSON.stringify(old));
  const verdict = () => hookVerdict({ env: { HOME: m.home, RT_PRIMARY_FOLLOWS_MAIN: 'yes' }, home: m.home, checkout: repo.checkout, git: () => null });
  assert.equal(verdict().ok, true, "an older deployment's tick wrote its own line over this copy: no red that would stop an update's trial");
  fs.rmSync(path.join(copy, 'bin'), { recursive: true });
  assert.match(String(verdict().note), /^not installed as it should be \(no copy in [^;]*\): /);
  const version = read(path.join(copy, 'VERSION'));
  write(path.join(copy, 'VERSION'), '0.8.8\n');
  assert.match(String(verdict().note), /^not installed as it should be \(its copy is 0\.8\.8, older than [\d.]+\): .*, which also lays what the older copy lacks \(no bin\/rt-node in /, "an older copy with its own line is only its version's skew");
  write(path.join(copy, 'VERSION'), version);

  assert.equal(applyHook(plan()).changed, 2, 'the copy and the settings');
  assert.deepEqual(commandsOf(settingsOf(m.home)), [['echo theirs', entryCommand(copy)], [promptCommand(copy)]]);
  assert.ok(fs.existsSync(path.join(copy, 'bin/rt-node')));
  assert.equal(plan().changed, 0, 'a second run changes nothing');
  assert.equal(verdict().ok, true);
});

/** A release's tree as a rollback's check reads it, with bin/rt-node or from before it. @param {string} name @param {boolean} [since] */
function release(name, since = false) {
  const root = path.join(dir, name);
  write(path.join(root, 'rational-trains/VERSION'), '');
  if (since) write(path.join(root, 'rational-trains/bin/rt-node'), '');
  return root;
}

/** Whether one newly red item lets a rollback go on. @param {string} item @param {string} note @param {object} o */
const goesOn = (item, note, o) => settingsStep(new Map(), new Map([[item, note]]), /** @type {any} */ ({ down: true, root: release('older'), deployment: 'shop', ...o })).ok;

// protects: a rollback to the release before this one stopped by that release's own reading of the hook, or one that hides a hook that is missing (integration)
test('a rollback goes on over the session hook lines this release wrote, and stops where a hook is missing', () => {
  const item = 'the session hook (the primary checkout follows main, omicron-soft/rational-trains#428)';
  const m = machine();
  const env = { HOME: m.home };
  const settings = path.join(m.home, '.claude/settings.json');
  const note = (lacks = `no entry in ${settings}`) => `not installed as it should be (${lacks}): node rational-trains/train/setup/wizard.mjs --only machine-install`;
  assert.equal(goesOn(item, note(), { env }), false, 'no hook of ours here');
  applyHook(hookPlan({ env, home: m.home, schedule: '', repo: { checkout: repository('rolled-back'), follows: true } }));
  assert.equal(goesOn(item, note(), { env }), true);
  assert.equal(goesOn(item, note(), { env, down: false }), false, 'an update');
  assert.equal(goesOn(item, note(), { env, root: release('newer', true) }), false, 'a release that has bin/rt-node');
  assert.equal(goesOn(item, note(`no copy in ${copyDir(m.home)}; no entry in ${settings}`), { env }), false, 'another lack beside it');
  assert.equal(goesOn('gh logged in', note(), { env }), false, 'another item');
  fs.mkdirSync(path.join(m.home, '.claude-2'));
  assert.equal(goesOn(item, note(), { env: { ...env, RT_CLAUDE_ACCOUNTS: 'main=~/.claude,second=~/.claude-2' } }), false, 'an account folder with no hook');
  fs.cpSync(path.join(m.home, '.claude'), path.join(m.home, '.claude-2'), { recursive: true });
  assert.equal(goesOn(item, note(), { env: { ...env, RT_CLAUDE_ACCOUNTS: 'main=~/.claude,second=~/.claude-2' } }), true);
  const json = settingsOf(m.home);
  json.hooks.UserPromptSubmit[0].hooks[0].command = promptCommand(copyDir(m.home)).replace(/^sh \S+ /, 'node ');
  write(settings, JSON.stringify(json));
  assert.equal(goesOn(item, note(), { env }), false, 'one of the two lines is not this release\'s');
});

// protects: a rollback on a Mac stopped by the linked Node's folder in the watchdog's PATH, or one that hides an agent changed in any other way (integration)
test('a rollback on macOS goes on over the link in the watchdog agent\'s PATH, and stops on any other difference', () => {
  const item = "the watchdog's installed copies";
  const m = machine();
  const env = { HOME: m.home };
  noted(m);
  const label = labelOf('watchdog', 'shop');
  const file = agentFile(m.home, label);
  const lay = () => unitAgent({ from: ROOT, home: m.home, deployment: 'shop', units: watchdogPlaces({ home: m.home, deployment: 'shop' }).units });
  const agent = lay();
  const differs = `not the dispatcher worktree's: ${label}.plist (its PATH is not this node's, /n/bin: node moved since the install?)`;
  const note = (/** @type {string} */ found = differs) => `${found}: node /w/train/machine.mjs --watchdog`;
  assert.equal(goesOn(item, note(), { env }), false, 'no agent here');
  write(file, agent);
  assert.equal(goesOn(item, note(), { env }), true);
  assert.equal(goesOn(item, note(), { env, down: false }), false, 'an update');
  assert.equal(goesOn(item, note(), { env, root: release('newer-mac', true) }), false, 'a release that has bin/rt-node');
  assert.equal(goesOn(item, note(), { env, deployment: null }), false, "another deployment's agent");
  assert.equal(goesOn(item, note(differs.replace(label, labelOf('watchdog', null))), { env }), false, "words about another deployment's agent");
  assert.equal(goesOn(item, note(`missing: notify.sh; ${differs}`), { env }), false, 'a copy missing beside it');
  assert.equal(goesOn(item, note(`not the dispatcher worktree's: ${label}.plist`), { env }), false, 'its PATH the same, another difference');
  for (const [was, now] of [[`${m.link}/bin:`, `${m.link}/bin:/elsewhere/bin:`], ['<integer>600</integer>', '<integer>60</integer>']]) {
    assert.ok(agent.includes(was), was);
    write(file, agent.replace(was, now));
    assert.equal(goesOn(item, note(), { env }), false, now);
  }
  fs.unlinkSync(m.link);
  write(file, lay());
  assert.equal(goesOn(item, note(), { env }), false, 'no link, so the PATH differs for another reason');
});

// protects: a host's start that fails with no word of what is missing, or a Node of the person's own passed over (process)
test('[2671-f1a95a] with neither the link nor a Node, bin/rt-node exits 127 and names the install line; a Node on PATH alone runs the script', () => {
  const m = machine();
  const none = m.run('sh', [at('bin/rt-node'), '-p', '1']);
  assert.deepEqual([none.status, none.stdout], [127, '']);
  assert.match(none.stderr, /^rt-node: no Node is on this machine\. .*curl -fsSL https:\/\/github\.com\/\S+\/releases\/latest\/download\/install\.sh \| sh\n$/);
  assert.ok(read(at('bin/rt')).includes(/** @type {RegExpExecArray} */ (/curl -fsSL \S+ \| sh/.exec(none.stderr))[0]), "the launcher's own install line");
  const own = path.join(m.home, 'own');
  fs.mkdirSync(own);
  fs.symlinkSync(process.execPath, path.join(own, 'node'));
  const theirs = m.run(at('bin/rt-node'), ['-e', 'console.log(process.argv[1]); process.exit(7)', 'a b'], { PATH: `${own}:${TOOLS}` });
  assert.deepEqual([theirs.status, theirs.stdout], [7, 'a b\n']);
});

// protects: a host's session whose skills find no Node, though the installer's line is in the profile (process)
test("a skill's bare node starts from the installer's own PATH line, with no other Node", () => {
  const m = machine();
  noted(m);
  const line = /** @type {RegExpExecArray} */ (/say " {2}(export PATH=.*)"$/m.exec(read(at('bin/install.sh'))))[1].replace('$last', ':\\$HOME/.local/share/rational-trains/node/bin').replace(/\\(["$])/g, '$1');
  const preamble = /** @type {RegExpExecArray} */ (/`(node '[^`]+\/lib\/plugin-version\.mjs' --plugin-root '[^`]+')`/.exec(read(at('skills/train-depot/SKILL.md'))))[1].replaceAll("<the plugin's root>", ROOT);
  assert.notEqual(m.run('sh', ['-c', preamble]).status, 0, 'without the line it finds none');
  const said = m.run('sh', ['-c', `${line}\n${preamble}`]);
  assert.equal(said.status, 0, said.stderr);
});

// protects: a green Node row on a machine whose plugin server finds no Node, or an older one (unit)
test("the doctor's Node row judges the Node a host starts the plugin's server on, by bin/rt-node", () => {
  const row = (/** @type {any} */ hosts) => {
    const run = (/** @type {string} */ cmd, /** @type {string[]} */ args) => (cmd === 'sh' && args[0] === at('bin/rt-node') ? (args[1] === '-p' ? hosts : { status: 0, stdout: '{"untested":null}\n', stderr: '' }) : { status: 0, stdout: '{"untested":null}\n', stderr: '' });
    return /** @type {any} */ (CORE.find((c) => c.id === 'node')).run({ system: ROOT, node: '24.9.0', platform: 'linux', run });
  };
  const said = (/** @type {string} */ v) => ({ status: 0, stdout: `${v}\n`, stderr: '' });
  assert.deepEqual(row(said('24.9.0')), { level: 'ok', found: '24.9.0' });
  assert.deepEqual(row(said('24.1.0')), { level: 'ok', found: "24.9.0; the plugin's server and the session hook: 24.1.0" });
  const old = row(said('20.1.0'));
  assert.deepEqual([old.level, old.found], ['fail', "the plugin's server and the session hook: this release needs Node ≥ 24; this machine runs 20.1.0"]);
  const none = row({ status: 127, stdout: '', stderr: 'rt-node: no Node is on this machine.\n' });
  assert.deepEqual([none.level, none.fix], ['fail', 'nvm install 24']);
  assert.match(none.found, /get none: rt-node: no Node is on this machine\.$/);
});
