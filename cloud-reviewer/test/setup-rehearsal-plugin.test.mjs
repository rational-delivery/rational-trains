import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { created, dir, install, names, onMain, stateOf, viaPlugin, yourMachine } from '../../ci/test/fixtures/rehearsal-world.mjs';
import { pushDeclined } from '../../train/watchdog.mjs';

// protects: #777 #871 the plugin path in isolated profiles, to the machine's wait: the install's settings left for bootstrap (#1099), bootstrap from the plugin's cache, a teammate's trust and one install command, the owner's files untouched, the push's no handed for your HOME (#1147)
test('#777 #871 --via plugin: marketplace, install, bootstrap from the plugin, the wizard registration pushed, a teammate on its trust and one command', async () => {
  const w = await created();
  const [one] = names(1);
  assert.match((await install(w, ['--via', 'elsewhere'])).text, /--via takes checkout or plugin: not elsewhere/);
  const r = await viaPlugin(w);
  assert.equal(r.code, 3, r.text);
  for (const rung of ['clone', 'plugin', 'bootstrap', 'merge', 'wizard', 'conf', 'teammate']) assert.match(r.text, new RegExp(`^✅ ${one} ${rung}: `, 'm'), rung);
  assert.match(r.text, /rational-trains@rational-delivery 0\.1\.0 installed at project scope in an isolated profile, \.claude\/settings\.json left for bootstrap, as the install wrote it/);
  assert.match(r.text, /the labels made, by the installed plugin's bootstrap/);
  assert.match(r.text, /conf: rational-trains\.product\.conf and .*\.claude\/settings\.json committed alone, pushed to main/);
  assert.match(r.text, /teammate: a fresh clone in a second, empty profile, its folder trusted, then the teammate's two commands, claude plugin marketplace add \S+@v0\.1\.0 and claude plugin install rational-trains@rational-delivery --scope project: rational-trains@rational-delivery 0\.1\.0, the copy's, loaded, each of its \d+ skills listed once, the tree left clean$/m);
  const profile = path.join(w.scratch, `${one}.profiles`, 'profile');
  assert.ok(stateOf(w).repos[0].plugin.root.startsWith(path.join(profile, '.claude', 'plugins', 'cache')), "bootstrap's folder is the plugin's cache");
  const touched = onMain(w, one, ['log', '--format=%s', 'main', '--', '.claude/settings.json']);
  assert.match(touched, /^Rational Trains v0\.1\.0: the first copy \(bootstrap\)$/m, "#1099: bootstrap's commit carries the install's settings");
  assert.doesNotMatch(touched, /the plugin, installed at project scope/, '#1099: no commit a person is never told to make');
  const settings = JSON.parse(onMain(w, one, ['show', 'main:.claude/settings.json']));
  assert.equal(settings.enabledPlugins['rational-trains@rational-delivery'], true);
  assert.equal(settings.extraKnownMarketplaces['rational-delivery'].source.source, 'github');
  const claude = w.calls().filter((l) => l.startsWith('claude '));
  assert.deepEqual(claude.map((l) => l.split(' as ')[1]), ['profile', 'profile', 'profile', ...Array(5).fill('teammate')], 'every claude in a scratch profile, the teammate in its own');
  assert.deepEqual(claude.filter((l) => / install /.test(l)).map((l) => l.split(' as ')[1]), ['profile', 'teammate'], "the teammate's install");
  assert.ok(!claude.some((l) => l.includes('--plugin-dir')));
  assert.ok(claude.at(-1)?.includes(` in ${one}.teammate as `), 'the teammate runs in its own clone');
  assert.ok(!fs.existsSync(path.join(w.home, '.claude')) && !fs.existsSync(path.join(w.home, '.claude.json')), "nothing in the owner's home");
  assert.match(r.text, /^✅ the owner's Claude files \(each account's settings, skills, plugin marketplaces and cache, and its trust of the scratch folder\), read at 09:30, byte-identical at its end/m);
  assert.ok(!r.text.includes(`env HOME=${profile}`), '#1098: nothing of the machine install in the profile');
  assert.match(r.text, new RegExp(`^ {4}${w.scratch}/${one}/rational-trains/train/dispatch\\.sh --install$`, 'm'), '#1098: the machine install runs on your own HOME, as cron runs the ticks');
  const conductors = path.join(w.home, '.rational-trains', 'deployments', one, 'conductors');
  assert.ok(r.text.includes(`(to do, in your own account, as cron runs the ticks) Claude Code does not trust the trains' folder yet: open claude in ${conductors} once`), r.text);
  assert.ok(fs.existsSync(conductors), '#1098: the folder to open is there');
  const [theirs, yours] = [profile, w.home].map((h) => path.join(h, '.config', 'rt-train', `dispatch-${one}.env`));
  const copy = r.text.split('\n').find((l) => l.includes(`'${theirs}' >> '${yours}'`))?.trim();
  assert.ok(copy && !pushDeclined(one, w.home), `#1147: the push's no handed for your own HOME:\n${r.text}`);
  execFileSync('sh', ['-c', copy]);
  assert.ok(pushDeclined(one, w.home), "#1147: the watchdog on your own HOME reads the no");
  assert.equal(fs.statSync(yours).mode & 0o777, 0o600);
  const report = w.report();
  assert.match(report, new RegExp(`^## ${one} \\(local, via the plugin\\)$`, 'm'));
  for (const rung of ['plugin', 'teammate']) assert.match(report, new RegExp(`^\\| ${rung} \\| ✅ \\| \\d\\d:\\d\\d \\| `, 'm'), rung);
  assert.match(report, /^✅ the owner's Claude files/m);
  assert.match((await install(w, ['--resume', '--via', 'checkout'])).text, /the install is under way via plugin: --via cannot change it/);
  fs.mkdirSync(path.join(w.home, '.claude', 'skills', 'mine'), { recursive: true });
  const later = await install(w, ['--resume']);
  assert.match(later.text, /^⚠️ the owner's Claude files .*, changed between runs \(yours, or a tick of the rehearsal's dispatcher\): main: skills\/mine$/m);
  assert.match(later.text, /^✅ the owner's Claude files .*, byte-identical at its end/m, "the owner's own edit between runs fails no run");
});

// protects: #1098 #1147 via the plugin the machine rung reads the ticks' items where cron runs them, your own HOME: ✅ with all five there, ❌ naming each one missing, the profile's trust never counted
test("#1098 --via plugin: the machine rung reads back your crontab line, timer, tools and trust on your own HOME", async () => {
  const w = await created();
  const [one] = names(1);
  assert.equal((await viaPlugin(w)).code, 3);
  const missing = {
    crontab: /machine: read back, still ❌: dispatch\.sh --status: not installed; the dispatcher's crontab line: no crontab line$/m,
    tools: /machine: read back, still ❌: the commands the scheduled jobs find \(tmux, git, gh, node, claude, curl\): gh, claude not on their PATH$/m,
    timer: /machine: read back, still ❌: the watchdog's timer, enabled: not enabled$/m,
    trust: /machine: read back, still ❌: the conductors' folder, trusted in every Claude account \(#432\): main does not trust it/m,
    push: /machine: read back, still ❌: your own HOME's settings file of the deployment lacks the lines the wizard wrote in the profile's, which cron's ticks and the watchdog read there \(the push's no\): \(umask 077 /m,
  };
  for (const [skip, said] of Object.entries(missing)) {
    yourMachine(w, one, skip);
    const r = await install(w, ['--resume']);
    assert.equal(r.code, 1, `${skip}: ${r.text}`);
    assert.match(r.text, said, skip);
  }
  yourMachine(w, one);
  const passed = await install(w, ['--resume']);
  assert.equal(passed.code, 3, passed.text);
  assert.match(passed.text, new RegExp(`^✅ ${one} machine: read back: dispatch\\.sh --status installed, 4 items ✅ or ➖$`, 'm'));
  assert.ok(w.calls().includes(`train/deployment.mjs --check --root ${path.join(w.scratch, one)} --ticks-home ${w.home}`));
  assert.ok(w.homes().includes(`train/dispatch.sh ${w.home} ${path.join(w.scratch, `${one}.profiles`, 'profile', '.claude')}`), 'its status read as the ticks run');
});

// protects: #1099 a release check whose N's bootstrap refuses the install's settings still reaches its commit
test('#1099 the plugin rung: a bootstrap from before #1099 gets the settings committed alone first', async () => {
  const w = await created();
  const [one] = names(1);
  w.set({ oldBootstrap: true });
  const r = await viaPlugin(w);
  assert.match(r.text, /^✅ \S+ plugin: .*\.claude\/settings\.json committed alone, which this plugin's bootstrap, from before #1099, needs$/m, r.text);
  assert.match(r.text, new RegExp(`^✅ ${one} bootstrap: `, 'm'));
  assert.match(onMain(w, one, ['log', '--format=%s', 'main']), /^\.claude\/settings\.json: the plugin, installed at project scope$/m);
});

// protects: #1145 a bootstrap from #1099 on that refuses the install's settings again is the bootstrap rung's ❌, never committed around
test('#1145 the plugin rung: a bootstrap from 0.7.28 on that refuses the settings fails its rung', async () => {
  const w = await created();
  const [one] = names(1);
  w.set({ oldBootstrap: true, pluginVersion: '0.7.28' });
  const r = await viaPlugin(w, ['--to', 'v0.7.28']);
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, new RegExp(`^✅ ${one} plugin: .*\\.claude/settings\\.json left for bootstrap, as the install wrote it$`, 'm'), r.text);
  assert.match(r.text, new RegExp(`^❌ ${one} bootstrap: bootstrap\\.mjs exit \\d+: .*uncommitted changes`, 'm'), r.text);
  assert.doesNotMatch(onMain(w, one, ['log', '--format=%s', 'main']), /installed at project scope/);
});

// protects: #777 bootstrap never runs on a plugin of another version, nor into a tree with a change besides the install's settings
test('#777 the plugin rung: another version, or a change besides the settings, is ❌ before bootstrap', async () => {
  const w = await created();
  const [one] = names(1);
  w.set({ pluginVersion: '0.2.0' });
  const skew = await viaPlugin(w);
  assert.equal(skew.code, 1, skew.text);
  assert.match(skew.text, /plugin: the installed plugin is 0\.2\.0, the version under test 0\.1\.0/);
  w.set({ pluginVersion: null });
  fs.writeFileSync(path.join(w.scratch, one, 'notes.txt'), 'mine\n');
  const dirty = await viaPlugin(w, ['--resume']);
  assert.equal(dirty.code, 1, dirty.text);
  assert.match(dirty.text, /plugin: the clone has changes besides \.claude\/settings\.json \(notes\.txt\): bootstrap installs into a clean tree only/);
  assert.deepEqual(Object.keys(stateOf(w).repos[0].rungs), ['create', 'clone', 'plugin']);
  assert.equal(execFileSync('git', ['-C', path.join(w.scratch, one), 'log', '--format=%s'], { encoding: 'utf8' }).trim(), 'rehearsal-product', 'nothing committed');
});

// protects: [1813-4a9671] an installed plugin and a version under test both unread are ❌, never a green "null"
test('[1813-4a9671] the plugin rung: no version read on either side fails it', async () => {
  const w = await created();
  const [one] = names(1);
  const from = fs.mkdtempSync(path.join(dir, 'unread-'));
  fs.mkdirSync(path.join(from, '.claude-plugin'));
  fs.writeFileSync(path.join(from, '.claude-plugin', 'plugin.json'), '{ "version": "unread" }\n');
  w.set({ pluginVersion: 'unread' });
  const r = await w.run(['--install', '--via', 'plugin', '--from', from]);
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, new RegExp(`^❌ ${one} plugin: the installed plugin is of no version, the version under test not read$`, 'm'));
  assert.equal(stateOf(w).repos[0].plugin, undefined);
});

// protects: a rehearsal whose rungs read a committed copy, over a bootstrap that starts on a pin or does not know --copy (#2830)
test('#2830 the bootstrap rung asks for a committed copy, of a bootstrap that knows the word alone', async () => {
  for (const [version, copy] of /** @type {const} */ ([['0.8.13', true], ['0.7.28', false]])) {
    const w = await created();
    w.set({ oldBootstrap: true, pluginVersion: version });
    await viaPlugin(w, ['--to', `v${version}`]);
    const { root } = stateOf(w).repos[0].plugin;
    fs.writeFileSync(path.join(root, 'VERSION'), `${version}\n`);
    fs.writeFileSync(path.join(root, 'train/setup/bootstrap.mjs'), "console.log(`committed on x: ${process.argv.slice(2).join(' ')}`);\n");
    const r = await install(w, ['--resume']);
    assert.equal(/ bootstrap: committed on x: .* --copy /.test(r.text), copy, r.text);
  }
});

// protects: [1813-4ca7ab] a bootstrap that fails keeps its whole output, said and in the report, past a later run that passes
test("[1813-4ca7ab] the bootstrap rung keeps a refusal's whole output, not its last line alone", async () => {
  const w = await created();
  const [one] = names(1);
  w.set({ oldBootstrap: true, pluginVersion: '0.7.28' });
  const refused = await viaPlugin(w, ['--to', 'v0.7.28']);
  assert.equal(refused.code, 1, refused.text);
  assert.match(refused.text, new RegExp(`^❌ ${one} bootstrap: bootstrap\\.mjs exit 2: .*; its whole output below\n {4}bootstrap: `, 'm'));
  const boot = path.join(stateOf(w).repos[0].plugin.root, 'train', 'setup', 'bootstrap.mjs');
  fs.writeFileSync(boot, "console.log('bootstrap: the fetch of v0.7.28 timed out');\nconsole.error('Nothing was kept: the tree and the branch are as they were.');\nprocess.exit(1);\n");
  const failed = await install(w, ['--resume']);
  assert.equal(failed.code, 1, failed.text);
  assert.ok(failed.text.includes(`❌ ${one} bootstrap: bootstrap.mjs exit 1: Nothing was kept: the tree and the branch are as they were.; its whole output below\n    bootstrap: the fetch of v0.7.28 timed out\n    Nothing was kept`), failed.text);
  fs.writeFileSync(boot, "console.log('committed on rational-trains/install-v0.7.28: 0000000');\n");
  const passed = await install(w, ['--resume']);
  assert.match(passed.text, new RegExp(`^✅ ${one} bootstrap: committed on `, 'm'), passed.text);
  const report = w.report();
  assert.match(report, /^bootstrap\.mjs exit 1 at 09:30, its whole output:\n\n```\nbootstrap: the fetch of v0\.7\.28 timed out\nNothing was kept: the tree and the branch are as they were\.\n```$/m);
  assert.match(report, /^bootstrap\.mjs exit 2 at 09:30, its whole output:\n\n```\n(?:.*\n)*?.*uncommitted changes/m);
});
