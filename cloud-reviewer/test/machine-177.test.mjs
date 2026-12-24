import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { installWatchdog, main, stateStep, WATCHDOG_FILES, watchdogPlaces } from '../../train/machine.mjs';
import { runner } from '../../train/command-result.mjs';
import { systemPrefix, systemRoot } from '../../lib/system-root.mjs';

const MACHINE = fileURLToPath(new URL('../../train/machine.mjs', import.meta.url));
const NO_FLOCK = spawnSync('flock', ['-V']).error ? 'no flock here' : false;
const NO_CRON = '';
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const put = (file, text = '', mode = 0o644) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode });
};
const modeOf = (file) => fs.statSync(file).mode & 0o777;
const filesUnder = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).filter((f) => fs.statSync(path.join(dir, f)).isFile()) : []);

function box({ fail = '', withSystemctl = true } = {}) {
  const home = tmp('rt-180-');
  const bin = path.join(home, 'bin');
  const log = path.join(home, 'systemctl.log');
  fs.mkdirSync(bin);
  if (withSystemctl) put(path.join(bin, 'systemctl'), `#!/bin/sh\necho "$*" >> '${log}'\n[ -n '${fail}' ] && case "$*" in *'${fail}'*) echo 'Failed to connect to bus' >&2; exit 1;; esac\nexit 0\n`, 0o755);
  const env = { PATH: bin };
  return {
    home,
    env,
    run: (cmd, args) => runner(cmd, args, { env }),
    calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []),
  };
}

test("the first deployment's install lays its copies with their modes and two units, then reloads and enables its timer", () => {
  const b = box();
  const r = installWatchdog({ from: systemRoot(), home: b.home, deployment: null, run: b.run, platform: 'linux' });
  assert.equal(r.ok, true, r.lines.join('\n'));
  const p = watchdogPlaces({ home: b.home, deployment: null });
  assert.equal(p.dir, path.join(b.home, '.local/lib/rt-train'));
  for (const f of WATCHDOG_FILES) {
    assert.equal(modeOf(path.join(p.dir, f.name)), f.mode, f.name);
    assert.ok(fs.readFileSync(path.join(p.dir, f.name)).equals(fs.readFileSync(path.join(systemRoot(), 'train', f.name))), f.name);
  }
  assert.deepEqual(WATCHDOG_FILES.map((f) => [f.name, f.mode.toString(8)]), [['watchdog.sh', '755'], ['watchdog.mjs', '644'], ['notify.sh', '755']]);
  assert.deepEqual(filesUnder(path.join(b.home, '.config/systemd/user')).sort(), ['rt-train-watchdog.service', 'rt-train-watchdog.timer']);
  assert.deepEqual(b.calls(), ['--user show --property=Version', '--user daemon-reload', '--user enable --now rt-train-watchdog.timer']);
  assert.deepEqual(r.lines.filter((l) => l.endsWith(': installed')).length, 7);

  const again = installWatchdog({ from: systemRoot(), home: b.home, deployment: null, run: b.run, platform: 'linux' });
  assert.deepEqual(again.lines.slice(0, 7).map((l) => l.split(': ').pop()), Array(7).fill('unchanged'));

  put(path.join(p.dir, 'watchdog.mjs'), 'an older copy');
  const changed = installWatchdog({ from: systemRoot(), home: b.home, deployment: null, run: b.run, platform: 'linux' });
  assert.deepEqual(changed.lines.filter((l) => /: (updated|installed)$/.test(l)), [`${path.join(p.dir, 'watchdog.mjs')}: updated`]);
});

test('a named deployment, through the command, gets its own folder and its instance of the template units, leaving the first one’s copies', () => {
  const b = box();
  installWatchdog({ from: systemRoot(), home: b.home, deployment: null, run: b.run, platform: 'linux' });
  const first = path.join(b.home, '.local/lib/rt-train/watchdog.mjs');
  put(first, 'the first deployment’s copy');
  const r = spawnSync(process.execPath, [MACHINE, '--watchdog'], { env: { ...process.env, ...b.env, HOME: b.home, RT_DEPLOYMENT: 'acme' }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(filesUnder(path.join(b.home, '.local/lib/rt-train/acme')).sort(), ['notify.sh', 'rt-node.sh', 'watch/schedule-line.mjs', 'watchdog.mjs', 'watchdog.sh']);
  assert.equal(fs.readFileSync(first, 'utf8'), 'the first deployment’s copy');
  assert.ok(fs.existsSync(path.join(b.home, '.config/systemd/user/rt-train-watchdog@.timer')));
  assert.equal(b.calls().at(-1), '--user enable --now rt-train-watchdog@acme.timer');
});

test('--dry-run writes nothing and runs no systemctl, naming each step', () => {
  const b = box();
  const said = [];
  const log = console.log;
  console.log = (line) => said.push(line);
  try {
    assert.equal(main(['--watchdog', '--dry-run'], { home: b.home, deployment: null, run: b.run, platform: 'linux' }), 0);
  } finally {
    console.log = log;
  }
  assert.deepEqual(filesUnder(path.join(b.home, '.local')), []);
  assert.deepEqual(filesUnder(path.join(b.home, '.config')), []);
  assert.deepEqual(b.calls(), []);
  assert.equal(said.filter((l) => l.includes('would be installed (mode ')).length, 7);
  assert.deepEqual(said.slice(-2), ['would run: systemctl --user daemon-reload', 'would run: systemctl --user enable --now rt-train-watchdog.timer']);
});

test("where systemctl --user cannot run, the copies are laid and the line says the timer's state could not be read, and what is left", () => {
  for (const [b, platform, why] of [
    [box({ withSystemctl: false }), 'linux', /systemctl --user cannot run: .*ENOENT/],
    [box({ fail: 'show' }), 'linux', /systemctl --user cannot run: Failed to connect to bus/],
  ]) {
    const r = installWatchdog({ from: systemRoot(), home: b.home, deployment: null, run: b.run, platform });
    assert.equal(r.ok, true);
    assert.deepEqual(filesUnder(path.join(b.home, '.local/lib/rt-train')).sort(), ['notify.sh', 'rt-node.sh', 'watch/schedule-line.mjs', 'watchdog.mjs', 'watchdog.sh']);
    const last = r.lines.at(-1);
    assert.match(last, /^the timer rt-train-watchdog\.timer's state could not be read here \(/);
    assert.match(last, why);
    assert.ok(last.endsWith('what is left is: systemctl --user daemon-reload && systemctl --user enable --now rt-train-watchdog.timer'), last);
    assert.ok(!b.calls().some((c) => c.includes('daemon-reload')), platform);
  }
});

test('a systemctl step that fails is the exit 1, naming what is left; a wrong folder installs nothing; usage is 2', () => {
  const b = box({ fail: 'enable' });
  const r = installWatchdog({ from: systemRoot(), home: b.home, deployment: null, run: b.run, platform: 'linux' });
  assert.equal(r.ok, false);
  assert.equal(r.lines.at(-1), 'systemctl --user enable --now rt-train-watchdog.timer failed (Failed to connect to bus); left: systemctl --user enable --now rt-train-watchdog.timer');

  const empty = box();
  const wrong = installWatchdog({ from: empty.home, home: empty.home, deployment: null, run: empty.run, platform: 'linux' });
  assert.equal(wrong.ok, false);
  assert.match(wrong.lines[0], /^not a system folder, nothing installed: /);
  assert.deepEqual(filesUnder(path.join(empty.home, '.local')), []);

  const error = console.error;
  console.error = () => {};
  try {
    for (const argv of [[], ['--state', '--dry-run'], ['--watchdog', '--state'], ['--dry-run']]) assert.equal(main(argv, { home: empty.home }), 2, argv.join(' '));
  } finally {
    console.error = error;
  }
  assert.throws(() => watchdogPlaces({ home: empty.home, deployment: '../x' }), /a deployment is a short name/);
});

const olderMachine = () => {
  const b = box();
  for (const name of ['release.lock', 'dispatch-tick.lock']) put(path.join(b.home, '.gstack', name));
  put(path.join(b.home, '.gstack', 'heartbeat-708.json'), '{"train":708}');
  return b;
};

test('stateStep reports the refusal and the command while an older watchdog copy is installed, and moves once every writer is new', { skip: NO_FLOCK }, () => {
  const b = olderMachine();
  const older = path.join(b.home, '.local/lib/rt-train/acme/watchdog.mjs');
  put(older, "path.join(os.homedir(), '.gstack')\n");
  installWatchdog({ from: systemRoot(), home: b.home, deployment: null, run: b.run, platform: 'linux' });

  const refused = stateStep({ home: b.home, crontab: NO_CRON });
  assert.equal(refused.ok, false);
  const [line] = refused.lines;
  assert.ok(line.startsWith(`the state stays in ${path.join(b.home, '.gstack')}: older than the move`), line);
  assert.ok(line.includes(older), line);
  assert.ok(line.endsWith(`; once every deployment on this machine runs this release: node ${systemPrefix()}lib/files.mjs --move-state`), line);
  assert.equal(fs.existsSync(path.join(b.home, '.rational-trains')), false);

  installWatchdog({ from: systemRoot(), home: b.home, deployment: 'acme', run: b.run, platform: 'linux' });
  const moved = stateStep({ home: b.home, crontab: NO_CRON });
  assert.deepEqual(moved, { ok: true, moved: true, lines: [`moved to ${path.join(b.home, '.rational-trains')}, a link left at each old name: dispatch-tick.lock, heartbeat-708.json, release.lock`] });
  assert.equal(fs.readFileSync(path.join(b.home, '.rational-trains/heartbeat-708.json'), 'utf8'), '{"train":708}');
  assert.deepEqual(stateStep({ home: b.home, crontab: NO_CRON }), { ok: true, moved: false, lines: [`nothing to move: the state is in ${path.join(b.home, '.rational-trains')}`] });
});
