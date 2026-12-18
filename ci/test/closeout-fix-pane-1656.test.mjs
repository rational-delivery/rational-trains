import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';
import { PANE } from '../../hooks/train-pane.mjs';
import { config } from '../../train/dispatch.mjs';
import { alertSelfWaits } from '../../train/self-wait-watch.mjs';
import { adapterOf, cacheFile, check } from '../../train/watch/release-check.mjs';
import { LETS_THROUGH, writeUi } from '../../train/watch/ui-settings.mjs';
import { host, textOf } from '../../cloud-reviewer/test/plugin-ui-smoke-host.mjs';

const ROOT = systemRoot();
const tmp = (/** @type {string} */ name) => fs.mkdtempSync(path.join(os.tmpdir(), `closeout-1656-${name}-`));
const TOKEN = 'stand-in-token-1766';
const HOSTNAME = 'git.example.test';

/** A plugin root at 0.7.37 and a fake `git` marketplace whose URL carries userinfo; its tags answered by `tags`. @param {() => Promise<string>} tags */
function releaseWorld(tags) {
  const dir = tmp('release');
  fs.mkdirSync(path.join(dir, 'plugin/.claude-plugin'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, '.claude-plugin/marketplace.json'), path.join(dir, 'plugin/.claude-plugin/marketplace.json'));
  fs.writeFileSync(path.join(dir, 'plugin/.claude-plugin/plugin.json'), JSON.stringify({ name: 'rational-trains', version: '0.7.37' }));
  const real = /** @type {any} */ (adapterOf({ source: 'git', url: `https://rt-user:${TOKEN}@${HOSTNAME}/acme/rt.git` }));
  const adapter = { ...real, tags, changelog: async () => null };
  const file = cacheFile(path.join(dir, 'home'), adapter);
  return { dir, file, run: () => check({ pluginRoot: path.join(dir, 'plugin'), home: path.join(dir, 'home'), account: path.join(dir, 'account'), adapter }) };
}

/** @param {string} file */
const assertPrivate = (file) => {
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(!text.includes(TOKEN) && !text.includes(HOSTNAME), 'no part of the URL in the cache');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
};

// protects: C11 a marketplace URL with a token written into a world-readable release cache
test('#1766 C11 a git marketplace URL with userinfo never reaches the release cache, written 0600 in a 0700 folder', async () => {
  const ok = releaseWorld(async () => '0000\trefs/tags/v0.7.38\n');
  const failed = releaseWorld(async () => Promise.reject(new Error('offline')));
  try {
    assert.equal((await ok.run()).state, 'newer');
    assertPrivate(ok.file);
    assert.equal(fs.statSync(path.dirname(ok.file)).mode & 0o777, 0o700);
    assert.deepEqual([(await ok.run()).state, (await ok.run()).latest], ['newer', '0.7.38'], 'the hashed source still matches its cache');
    fs.writeFileSync(ok.file, JSON.stringify({ source: `https://rt-user:${TOKEN}@${HOSTNAME}/acme/rt.git`, checkedAt: new Date().toISOString(), latest: '0.7.38' }), { mode: 0o644 });
    await ok.run();
    assertPrivate(ok.file);
    assert.equal((await failed.run()).state, 'unread');
    assertPrivate(failed.file);
  } finally {
    for (const w of [ok, failed]) fs.rmSync(w.dir, { recursive: true, force: true });
  }
});

/** The invocations `tw`'s usage synopsis lists, their placeholders cut. */
const twAccepts = () => fs.readFileSync(path.join(ROOT, 'train/watch/tw'), 'utf8').split('\n').flatMap((l) => /^#\s+(tw(?: [^\s<]+)?)(?:\s{2,}| <)/.exec(l)?.[1] ?? []);

// protects: C6 the pane and the start card advertising `tw N`, which tw refuses with exit 64
test('#1766 C6 the pane and the start card show a command tw accepts', async (t) => {
  const s = host();
  const was = globalThis.fetch;
  globalThis.fetch = s.world.fetch;
  t.after(() => {
    globalThis.fetch = was;
    s.world.done();
  });
  s.world.snap({ trains: [{ train: 16, kind: 'standard', version: '0.1.3', short_name: 'Analysers On', state: 'running', go: 'xxx', cars: [{ car: 1, state: 'working' }], lanes: [{ lane: '1', car: 1 }], gate: { verdict: 'GO' }, manual: { open: [] } }] });
  await s.start();
  await s.world.settle();
  await s.card(16);
  await s.command(PANE);
  for (let i = 0; i < 3; i++) {
    await s.pane();
    await s.world.settle();
  }
  const card = textOf(await s.card(16)).split('\n').find((l) => l.includes('·   tmux'));
  const drawn = textOf(await s.pane());
  const pane = /or run: (.+)$/m.exec(drawn)?.[1];
  const accepted = twAccepts();
  assert.ok(accepted.includes('tw') && accepted.includes('tw start'), accepted.join(', '));
  for (const shown of [card?.split('·')[0].trim(), pane?.trim()]) assert.ok(shown && accepted.includes(shown), `${shown} is not in tw's usage: ${drawn.slice(0, 400)}`);
});

// protects: SK1 the self-wait ⛔ BLOCK push sent as a warn that the default level holds
test('#1766 SK1 the self-wait block push passes the default level, important', () => {
  const home = tmp('self-wait');
  try {
    const c = config({ HOME: home, DISPATCH_CHECKOUT: '/repo/primary', DISPATCH_GH: 'GH', DISPATCH_TMUX: 'TMUX', DISPATCH_PS: 'PS', DISPATCH_CRONTAB: 'CRONTAB', DISPATCH_TICK_LOCKED: '1' });
    const loop = "/bin/bash -c -l source /home/x/s.sh && eval 'until ! pgrep -f \"x.mjs --pr 1\" >/dev/null; do sleep 15; done' < /dev/null";
    const ps = ['      1       0  1-01:00:00 /sbin/init', '   4242       1    02:30:00 /home/x/.local/bin/claude', '   4500    4242       40:00 /bin/bash', `   4600    4500       00:30 ${loop}`].join('\n');
    const run = (/** @type {string} */ cmd, /** @type {string[]} */ args) => ({ status: 0, stdout: cmd === 'PS' ? `${ps}\n` : cmd === 'TMUX' && args[2] === 'list-panes' ? '4242\n' : '', stderr: '', error: null });
    const pushes = /** @type {any[]} */ ([]);
    const notify = (/** @type {string} */ m, /** @type {any} */ o) => (pushes.push(o), true);
    alertSelfWaits(c, 1485, { run, notify, say: () => true, now: new Date('2026-11-22T19:00:00Z') });
    assert.deepEqual(pushes, [{ kind: 'stall', severity: 'action' }]);
    assert.ok(LETS_THROUGH.important.includes(pushes[0].severity));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

/** The installed watchdog under `off`, a 41-minute-old beat naming a repository, `gh` stood in to exit `ghExit`. @param {number} ghExit */
function watchdogOff(ghExit) {
  const home = tmp(`watchdog-${ghExit}`);
  writeUi({ notifications: 'off' }, home);
  const lib = path.join(home, '.local/lib/rt-train');
  const bin = path.join(home, 'bin');
  fs.mkdirSync(lib, { recursive: true });
  fs.mkdirSync(bin);
  fs.copyFileSync(path.join(ROOT, 'train/watchdog.mjs'), path.join(lib, 'watchdog.mjs'));
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\nexit ${ghExit}\n`, { mode: 0o755 });
  const beat = path.join(home, '.rational-trains', 'heartbeat-972.json');
  fs.writeFileSync(beat, JSON.stringify({ train: 972, repo: 'acme/shop', at: new Date(Date.now() - 41 * 60_000).toISOString(), inProgress: [{ car: 1766 }], line: 'in review' }));
  const r = spawnSync(process.execPath, [path.join(lib, 'watchdog.mjs'), '--stale-min', '30'], { env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, WATCHDOG_NOTIFY_CMD: path.join(bin, 'gh') }, encoding: 'utf8', timeout: 60_000 });
  const notified = JSON.parse(fs.readFileSync(beat, 'utf8')).notifiedAt != null;
  fs.rmSync(home, { recursive: true, force: true });
  return { status: r.status, notified, out: r.stdout };
}

// protects: L10 a failed watchdog comment under `off` counted as said, because its push was held, and never retried
test('#1766 L10 under off a failed watchdog comment is retried; a delivered one is said', () => {
  const failed = watchdogOff(1);
  assert.deepEqual([failed.status, failed.notified], [0, false], failed.out);
  assert.match(failed.out, /NOT delivered/);
  const said = watchdogOff(0);
  assert.deepEqual([said.status, said.notified], [0, true], said.out);
});
