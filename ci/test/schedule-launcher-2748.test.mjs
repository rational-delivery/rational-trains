import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { stateWriters } from '../../lib/files.mjs';
import { agentFile, labelOf, minutesOf, renderAgent } from '../../lib/launchd.mjs';
import { pointerPlan } from '../../lib/skill-pointers.mjs';
import { PUBLIC_SOURCE, releasesDir, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { due } from '../../lib/update-migrations.mjs';
import { runner } from '../../lib/command-result.mjs';
import { lockOf, placesOf, staleLine, taggedLines } from '../../train/dispatch-cron.mjs';
import { readSchedule, scheduleOf } from '../../lib/schedule.mjs';
import { twPlaces, WATCHDOG_FILES, WATCHDOG_READER } from '../../train/machine.mjs';
import { agentVerdict } from '../../train/machine-verdicts.mjs';
import { discover, listed } from '../../train/ops/hub.mjs';
import { prune } from '../../train/release-prune.mjs';
import { healthOf, machineReads } from '../../train/status/health-view.mjs';
import { main as uninstall } from '../../train/uninstall.mjs';
import { MACHINE } from '../../train/update-migrate.mjs';
import { INSTALL_LAUNCHER, lineRunsIn, missingOf, readProgram, readScheduleLine, runsIn, scheduleLine } from '../../train/watch/schedule-line.mjs';

const RT = systemRoot();
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2748-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

/** @param {string} file @param {string} text */
const write = (file, text, mode = 0o644) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode });
};
const git = (/** @type {string[]} */ ...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** `fn` with the environment and lib/platform.mjs's stand-in set. @template T @param {Record<string, string>} vars @param {() => T} fn @returns {T} */
function withEnv(vars, fn) {
  const was = Object.fromEntries(Object.keys(vars).map((name) => [name, process.env[name]]));
  Object.assign(process.env, vars);
  try {
    return fn();
  } finally {
    for (const [name, value] of Object.entries(was)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}
const on = (/** @type {string} */ platform, /** @type {() => any} */ fn) => withEnv({ RT_PLATFORM_STANDIN: platform }, fn);

const scriptOf = (/** @type {string} */ wt) => [`${wt}/rational-trains/train/dispatch.sh`, '--tick'];
const launcherOf = (/** @type {string} */ home, /** @type {string} */ wt) => [`${home}/.local/bin/rt`, 'tick', '--checkout', wt];

/** A deployment whose release is laid in its git-ignored folder, a HOME with the launcher, a crontab of its lines. @param {string} name */
function world(name) {
  const home = path.join(dir, name, 'home');
  const wt = path.join(dir, name, "it's a 100% worktree");
  const system = path.join(wt, 'rational-trains');
  const rt = path.join(home, '.local/bin/rt');
  const cron = path.join(dir, name, 'cron.txt');
  const crontab = path.join(dir, name, 'bin/crontab');
  write(path.join(wt, '.gitignore'), 'rational-trains/\n');
  git('init', '-q', '-b', 'main', wt);
  git('-C', wt, 'add', '-A');
  git('-C', wt, 'commit', '-qm', 'fixture');
  git('-C', wt, 'remote', 'add', 'origin', 'https://github.com/example-owner/shop.git');
  const lay = () => {
    write(path.join(system, 'VERSION'), '0.8.11\n');
    write(path.join(system, 'train/dispatch.sh'), '#!/bin/sh\n', 0o755);
    write(path.join(system, 'train/ops/server.mjs'), 'export {};\n');
    write(path.join(system, 'train/ops/index.html'), '<title>Factory Center</title>');
    write(path.join(system, 'skills/train-review/SKILL.md'), '---\nname: train-review\ndescription: x\n---\n');
  };
  lay();
  write(rt, '#!/bin/sh\n', 0o755);
  write(crontab, `#!/bin/sh\ncat '${cron}'\n`, 0o755);
  const line = (/** @type {string[]} */ program, env = '') => scheduleLine({ schedule: scheduleOf('shop'), env, program, log: '/l/shop.log', deployment: 'shop' });
  const schedule = (/** @type {string[]} */ ...lines) => fs.writeFileSync(cron, `0 5 * * * echo the person own line\n${lines.join('\n')}\n`);
  const env = { PATH: String(process.env.PATH), HOME: home, DISPATCH_CRONTAB: crontab, RT_DEPLOYMENT: 'shop' };
  return { home, wt, system, rt, env, lay, line, schedule, forms: { script: scriptOf(wt), launcher: launcherOf(home, wt) } };
}

/** The watchdog as the machine step installs it, beside its reader and with no repository around it. @param {string} home */
function installedWatchdog(home) {
  const at = path.join(home, '.local/lib/rt-train/shop');
  for (const { name, mode } of [WATCHDOG_READER, ...WATCHDOG_FILES]) write(path.join(at, name), fs.readFileSync(path.join(RT, 'train', name), 'utf8'), mode);
  return path.join(at, 'watchdog.mjs');
}

// protects: [2748-35d4ee] a launcher's line read as another deployment, folder, cadence or log than the line it takes the place of (unit)
test('[2748-35d4ee] both forms, with an environment, quotes, a space, % and a name, read back to the same deployment, cadence, log, checkout and system', () => {
  const wt = "/w/it's 100% my worktree";
  const env = `RT_OWNERS=a X='b c'  P="50\\%"`;
  const parts = (/** @type {string[]} */ program) => {
    const line = scheduleLine({ schedule: '2-59/20 * * * *', env, program, log: '/l o/100%.log', deployment: 'shop' });
    assert.ok(!/(?<!\\)%/.test(line), 'no bare % reaches cron');
    const { launcher, ...same } = /** @type {any} */ (readScheduleLine(line));
    return { launcher, same };
  };
  const [old, now] = [parts(scriptOf(wt)), parts(launcherOf('/home/a b', wt))];
  assert.deepEqual([old.launcher, now.launcher], [null, '/home/a b/.local/bin/rt']);
  assert.deepEqual(now.same, old.same);
  assert.deepEqual([now.same.deployment, now.same.schedule, now.same.log, now.same.checkout, now.same.system, now.same.env], ['shop', '2-59/20 * * * *', '/l o/100%.log', wt, `${wt}/rational-trains`, env]);
  assert.deepEqual(now.same.assignments.map((/** @type {any} */ a) => a.value), ['a', 'b c', '50%']);

  const first = /** @type {any} */ (readScheduleLine(scheduleLine({ schedule: '* * * * *', program: ['/h/.local/bin/rational-trains', 'tick', '--checkout', '/w/first/'], log: '/l', deployment: null })));
  assert.deepEqual([first.deployment, first.launcher, first.checkout], [null, '/h/.local/bin/rational-trains', '/w/first'], "the launcher's second name, where rt was taken");
  for (const [program, why] of /** @type {[string[], RegExp][]} */ ([
    [['/h/.local/bin/rt', 'tick'], /tick --checkout does not follow/],
    [['/h/.local/bin/rt', 'upgrade', '--checkout', '/w'], /tick --checkout does not follow/],
    [['/h/.local/bin/rt', 'tick', '--checkout'], /no whole path/],
    [['/h/.local/bin/rt', 'tick', '--checkout', '$HOME/w'], /no whole path/],
    [['/h/.local/bin/rt', 'tick', '--checkout', '/w', '--more'], /no redirection/],
    [['~/.local/bin/rt', 'tick', '--checkout', '/w'], /is no …\/train\/dispatch\.sh/],
  ])) assert.match(/** @type {any} */ (readScheduleLine(scheduleLine({ schedule: '* * * * *', program, log: '/l', deployment: null }))).unread, why, program.join(' '));
});

// protects: the reader throwing at its import in a process whose first argument is no file (process)
test('#2748 the reader imports in a process whose first argument is no file', () => {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(path.join(RT, 'train/watch/schedule-line.mjs')).href)})`, path.join(dir, 'no-such-file')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});

/** A HOME with one LaunchAgent and a plutil that answers as macOS's does. @param {string} name @param {string[]} program */
function mac(name, program) {
  const home = path.join(dir, name);
  const label = labelOf('dispatcher', 'shop');
  write(agentFile(home, label), renderAgent({ label, program, minutes: minutesOf(scheduleOf('shop')), log: '/l/shop.log' }));
  const read = `import fs from 'node:fs'; const { looseAgent } = await import(${JSON.stringify(pathToFileURL(path.join(RT, 'lib/launchd.mjs')).href)}); console.log(JSON.stringify(looseAgent(fs.readFileSync(process.argv[1], 'utf8')).program));`;
  write(path.join(home, 'plutil.mjs'), read.replace('process.argv[1]', 'process.argv[2]'));
  write(path.join(home, 'bin/plutil'), `#!/bin/sh\n[ "$1 $2 $3" = "-extract ProgramArguments json" ] && exec '${process.execPath}' '${path.join(home, 'plutil.mjs')}' "$6"\nexit 1\n`, 0o755);
  const env = { PATH: `${path.join(home, 'bin')}:${process.env.PATH}`, HOME: home, RT_PLATFORM_STANDIN: 'darwin' };
  const tw = () => spawnSync('bash', [path.join(RT, 'train/watch/tw'), 'schedule'], { encoding: 'utf8', env });
  const io = /** @type {any} */ ({ home, env, run: (/** @type {string} */ cmd, /** @type {string[]} */ args) => (cmd === 'launchctl' && args[0] === 'print' ? 'state = waiting\n' : '') });
  return { home, tw, verdict: (/** @type {string} */ wt) => agentVerdict(io, label, 'FIX', wt).ok };
}

// protects: [2748-bb3ba8] tw or the watchdog taking the launcher's own folder for the deployment's on macOS, with no error (integration)
test('[2748-bb3ba8] an agent of either form reads to the same line in the dispatcher, tw and the installed watchdog; one of neither form is said, never guessed', async () => {
  const wt = '/w/R&D <x> it\'s 100%';
  const under = path.join(wt, systemPrefix());
  const forms = { script: [path.join(under, 'train/dispatch.sh'), '--tick'], launcher: launcherOf('/Users/a b', wt) };
  for (const [form, program] of Object.entries(forms)) {
    const m = mac(`mac-${form}`, program);
    const want = scheduleLine({ schedule: scheduleOf('shop'), program, log: '/l/shop.log', deployment: 'shop' });
    on('darwin', () => assert.equal(readSchedule({ home: m.home, crontab: 'none' }), `${want}\n`));
    const read = /** @type {any} */ (readScheduleLine(want));
    const tw = m.tw();
    assert.deepEqual([tw.status, tw.stdout, tw.stderr], [0, `shop\t${read.system}\n`, ''], form);
    const { scheduledLine } = await import(pathToFileURL(installedWatchdog(m.home)).href);
    const seen = scheduledLine('shop', { home: m.home, env: {} });
    assert.deepEqual([seen.deployment, seen.launcher, seen.checkout, seen.system], ['shop', read.launcher, read.checkout, read.system], form);
    on('darwin', () => assert.deepEqual([m.verdict(wt), m.verdict('/w/another')], [true, false], form));
  }

  const odd = mac('mac-odd', ['/Users/a/.local/bin/rt', 'doctor']);
  const { scheduledLine } = await import(pathToFileURL(installedWatchdog(odd.home)).href);
  assert.equal(scheduledLine('shop', { home: odd.home, env: {} }), null);
  on('darwin', () => assert.match(readSchedule({ home: odd.home, crontab: 'none' }), /^!! the LaunchAgent .* runs no dispatch\.sh --tick or rt tick --checkout with a log /));
  const tw = odd.tw();
  assert.equal(tw.stdout, '');
  assert.match(tw.stderr, /^!! the LaunchAgent .*dispatcher\.shop\.plist is not read: run dispatch\.sh --install/);
  for (const program of [undefined, [], ['A=b', ...scriptOf('/w')], [7]]) assert.equal(readProgram(program), null);
});

const off = { from: 'fixture', why: 'not read in this test' };
const base = { now: new Date('2026-12-05T12:00:00Z'), clock: null, versions: off, lastTick: null, journal: off, lastGood: null, reviewers: off, costs: off, nightly: off, usage: off, trains: off, newest: off, probes: off, rides: off, reserves: null, repo: null };

/** What the three readers of a missing part say: the installed watchdog, its pushes, the health signal, the hub's row. @param {ReturnType<typeof world>} w */
function readers(w) {
  const dog = installedWatchdog(w.home);
  const pushes = path.join(w.home, 'pushes.txt');
  const watchdog = (/** @type {string[]} */ ...args) => {
    const r = spawnSync(process.execPath, [dog, ...args], { encoding: 'utf8', env: { ...w.env, WATCHDOG_NOTIFY_CMD: `cat >> '${pushes}'; echo >> '${pushes}'` } });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const health = () => withEnv({ RT_PLATFORM_STANDIN: 'linux', DISPATCH_CRONTAB: w.env.DISPATCH_CRONTAB }, () => {
    const at = () => path.join(w.home, 'state');
    const settings = () => /** @type {any} */ ({ get: (/** @type {string} */ name) => ({ gcpProject: 'none', deployment: 'shop' })[name] });
    const all = healthOf(/** @type {any} */ ({ ...base, ...machineReads({ stateDir: at, beatDir: at, log: () => path.join(w.home, 'none.log'), home: w.home, settings }) }));
    return { ok: all.checked.find((c) => c.signal === 'dispatcher_schedule')?.ok, what: all.findings.filter((f) => f.signal === 'dispatcher_schedule').map((f) => f.what).join('\n') };
  });
  const hub = () => on('linux', () => listed(discover({ home: w.home, env: w.env }).projects.find((p) => p.id === 'shop') ?? assert.fail('the hub lists it')));
  return { watchdog, health, hub, pushed: () => (fs.existsSync(pushes) ? fs.readFileSync(pushes, 'utf8').trim().split('\n') : []) };
}

// protects: [2748-84d43f] a page every tick for a laid folder the next tick lays, or silence once the launcher or the worktree is gone (process)
test("[2748-84d43f] with a launcher's line a missing laid folder raises no alarm, and a missing worktree or launcher is named by each reader with its cure", () => {
  assert.equal(INSTALL_LAUNCHER, `curl -fsSL https://github.com/${PUBLIC_SOURCE}/releases/latest/download/install.sh | sh`);
  const w = world('gone');
  w.schedule(w.line(w.forms.launcher));
  const r = readers(w);
  const quiet = (/** @type {string} */ when) => {
    assert.equal(r.watchdog('--dry-run'), '', when);
    assert.deepEqual(r.health(), { ok: true, what: '' }, when);
  };
  quiet('all there');
  assert.deepEqual([r.hub().state, r.hub().why], ['ready', null]);

  fs.rmSync(w.system, { recursive: true });
  quiet('the laid folder missing');
  assert.equal(r.hub().checkout, w.wt);
  assert.equal(r.hub().why, `its release is not laid in ${w.system} yet: the next tick lays it`);
  w.lay();

  const named = (/** @type {string} */ missing, /** @type {string} */ cure) => {
    const hub = r.hub();
    for (const [reader, said] of Object.entries({ watchdog: r.watchdog('--dry-run'), health: r.health().what, hub: String(hub.why) })) assert.ok(said.includes(missing) && said.includes(cure) && said.includes('every tick fails'), `${reader}: ${said}`);
    assert.equal(r.health().ok, false);
    return hub.state;
  };
  fs.renameSync(w.rt, `${w.rt}.away`);
  assert.equal(named(w.rt, INSTALL_LAUNCHER), 'ready', 'its page still opens');
  r.watchdog();
  r.watchdog();
  assert.equal(r.pushed().length, 1, 'pushed once');
  assert.ok(r.pushed()[0].includes(w.rt));
  fs.renameSync(`${w.rt}.away`, w.rt);

  fs.renameSync(w.wt, `${w.wt}.away`);
  assert.equal(named(w.wt, 'rational-trains/train/dispatch.sh --install'), 'no-worktree');
  r.watchdog();
  r.watchdog();
  assert.equal(r.pushed().length, 2, 'the worktree gone is another loss');
  const kept = () => JSON.parse(fs.readFileSync(path.join(w.home, '.rational-trains/deployments/shop/dispatcher-schedule.json'), 'utf8'));
  assert.deepEqual([kept().path, kept().gone, Object.keys(kept())], [w.wt, true, ['path', 'gone', 'at']]);
  fs.renameSync(`${w.wt}.away`, w.wt);
  r.watchdog();
  assert.equal(kept().gone, false, 'back, so its next loss is pushed again');

  const old = /** @type {any} */ (readScheduleLine(w.line(w.forms.script)));
  assert.deepEqual([missingOf(old, () => true), missingOf(old, () => false)], [null, `${w.system}/train/dispatch.sh`]);
});

// protects: [2748-ac0724] a deployment on the launcher vanishing from the hub, the upgrade, the prune or the skill pointers (process)
test('[2748-ac0724] the hub, rt upgrade, rt prune and the skill pointers find a deployment scheduled by either form', () => {
  const w = world('found');
  write(path.join(releasesDir(w.home), '0.8.11/manifest.json'), '{}\n');
  for (const [form, program] of Object.entries(w.forms)) {
    w.schedule(w.line(program, 'RT_OWNERS=a'));
    on('linux', () => {
      const [found] = discover({ home: w.home, env: w.env }).projects;
      assert.deepEqual([found.id, found.checkout, found.system, found.from], ['shop', w.wt, w.system, 'schedule'], form);
      const { deployments, unread } = pointerPlan({ env: w.env });
      assert.deepEqual([deployments.map((d) => [d.repo, d.checkout, d.prefix]), unread], [[['example-owner/shop', w.wt, 'rational-trains/']], []], form);
      const pruned = prune({ home: w.home, env: w.env, dry: true, live: () => ({ places: [], args: [] }) });
      assert.deepEqual([pruned.ok, pruned.lines, pruned.kept], [true, [], ['kept release 0.8.11: shop runs it']], form);
      assert.deepEqual(stateWriters(w.home, fs.readFileSync(path.join(dir, 'found/cron.txt'), 'utf8')), [`${w.system}/train/dispatch.sh`], form);
    });
    const up = spawnSync(process.execPath, [path.join(RT, 'train/upgrade.mjs'), '--deployment', 'none', '--dry-run'], { encoding: 'utf8', env: { ...w.env, RT_PLATFORM_STANDIN: 'linux' } });
    assert.match(up.stderr, /name one with --deployment, of shop, or give --all/, form);
  }
});

// protects: [2748-13e029] the dispatcher's worktree left open to removal, or an uninstall keeping everything as another worktree's (integration)
test("[2748-13e029] the worktree's lock, the stale check and the uninstall recognise their own launcher's line and leave another worktree's alone", () => {
  const w = world('own');
  const root = path.join(dir, 'own', 'primary');
  const wt = path.join(dir, 'own', 'rt-dispatcher-shop');
  write(path.join(root, 'rational-trains.product.conf'), 'RT_APP_DIR=.\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\nRT_PRODUCT_LABEL=shop\n');
  write(path.join(root, '.gitignore'), 'rational-trains.env\n');
  write(path.join(root, 'rational-trains.copy'), 'source example-owner/example-system\n');
  write(path.join(root, 'rational-trains/VERSION'), '0.8.11\n');
  git('init', '-q', '-b', 'main', root);
  git('-C', root, 'remote', 'add', 'origin', 'https://github.com/example-owner/shop.git');
  git('-C', root, 'add', '-A');
  git('-C', root, 'commit', '-qm', 'fixture');
  write(path.join(root, 'rational-trains.env'), 'RT_DEPLOYMENT=shop\n');
  git('-C', root, 'worktree', 'add', '-q', '--detach', wt);
  const [own, other] = [wt, `${wt}-2`].map((at) => w.line(launcherOf(w.home, at)));
  const lock = () => on('linux', () => MACHINE['dispatcher-lock']({ home: w.home, deployment: 'shop', env: { ...w.env, RT_PRODUCT_ROOT: root }, run: /** @type {any} */ (runner) }));
  const removal = () => {
    const said = /** @type {string[]} */ ([]);
    const run = /** @type {any} */ ((/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {any} */ o) => (['tmux', 'gh', 'systemctl'].includes(cmd) ? { status: 1, stdout: '', stderr: 'stood in\n', error: null } : runner(cmd, args, o)));
    on('linux', () => uninstall(['--root', root, '--dry-run'], /** @type {any} */ ({ env: { ...w.env, RT_CLAUDE_ACCOUNTS: 'main=~/.claude' }, home: w.home, run, say: (/** @type {string} */ l) => said.push(l) })));
    return said.join('\n');
  };

  w.schedule(other);
  assert.equal(lock(), `no scheduled dispatcher worktree at ${wt}: nothing locked`);
  assert.equal(lockOf(runner, root, wt), null);
  assert.match(removal(), /kept: the schedule's line for this deployment runs another worktree/);

  w.schedule(own);
  assert.match(String(lock()), /^locked the dispatcher's worktree against removal/);
  assert.match(String(lockOf(runner, root, wt)), /shop/);
  const said = removal();
  assert.match(said, /would remove the dispatcher's schedule line/);
  assert.ok(!said.includes('runs another worktree'), said);

  const c = { ...placesOf({ env: { DISPATCH_WORKTREE: wt, DISPATCH_LOG: '/l/dispatcher-shop.log' }, home: w.home, checkout: () => root, deployment: 'shop' }), home: w.home };
  const at = (/** @type {string} */ worktree, log = c.cronLog) => scheduleLine({ schedule: scheduleOf('shop'), program: launcherOf(w.home, worktree), log, deployment: 'shop' });
  on('linux', () => {
    assert.equal(staleLine(c, taggedLines(at(wt), 'shop')), null);
    for (const line of [at(`${wt}-2`), at(wt, '/l/elsewhere')]) assert.match(String(staleLine(c, [line])), /does not run/);
  });

  for (const line of [own, `# ${own}`, own.replace('--checkout', '--chekout'), `# ${w.line(scriptOf(wt))}`]) assert.deepEqual([lineRunsIn(line, wt), lineRunsIn(line, `${wt}-2`), lineRunsIn(line, path.dirname(wt) + '/rt-dispatcher')], [true, false, false], line);
  const old = /** @type {any} */ (readScheduleLine(w.line(scriptOf(wt))));
  assert.deepEqual([runsIn(old, wt), runsIn(old, `${wt}-2`)], [true, false]);
});

// protects: [2748-3b1cbf] an updated machine whose tw and reader stay the old ones, so the tab goes once the line moves (process)
test('[2748-3b1cbf] the update to 0.8.11 refreshes an installed tw and its reader, which then list a launcher\'s line', () => {
  const steps = due('0.8.10', '0.8.11').flatMap((m) => m.machine);
  assert.ok(steps.includes('tw-refresh'), steps.join(', '));
  const w = world('update');
  const p = twPlaces(w.home);
  write(p.copy, '#!/bin/sh\necho the 0.8.10 tw\n', 0o755);
  write(p.reader, 'the 0.8.10 reader\n');
  fs.mkdirSync(path.dirname(p.link), { recursive: true });
  fs.symlinkSync(p.copy, p.link);
  assert.equal(MACHINE['tw-refresh']({ home: w.home, deployment: 'shop', env: {} }), `${p.reader}: updated; ${p.copy}: updated`);
  w.schedule(w.line(w.forms.launcher));
  const r = spawnSync(p.link, ['schedule'], { encoding: 'utf8', env: { ...w.env, RT_PLATFORM_STANDIN: 'linux' } });
  assert.deepEqual([r.status, r.stdout, r.stderr], [0, `shop\t${w.system}\n`, '']);
});
