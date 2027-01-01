// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { beatLoad, parseOrder, runOrder } from '../../train/beat-file.mjs';
import { beat, hostWords } from '../../train/heartbeat.mjs';
import { briefLines, carsOf } from '../../train/watch/train-status-brief.mjs';
import { relay, visible, width } from '../../train/watch/train-frame.mjs';
import { updateTrainStatus } from '../../quality/train-status.mjs';
import { stampTrainCars } from '../../quality/prod-verify.mjs';
import { nowState } from '../../quality/summary.mjs';
import { pushEnv } from '../../train/notify.mjs';
import { notifyCommand, pushDeclined, SYSTEM_NAME } from '../../train/watchdog.mjs';
import { notifyCmd, repoEnv } from '../../train/signal.mjs';
import { sendPush } from '../../train/gate-row.mjs';
import { loadConfig } from '../../lib/config.mjs';
import { namesOf, parseEnvLines, SYSTEM_NAME as SETTINGS_NAME, TEST_CHECKOUT } from '../../lib/settings.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';
import { unnamedCopy } from '../../ci/test/fixtures/product.mjs';
import { writeUi } from '../../train/watch/ui-settings.mjs';
import { carsSaid, restCarsSaid } from '../../ci/test/fixtures/issue-gh.mjs';

const summaryNow = (cars, beat) => nowState(cars, { now: '2026-10-14T19:33:00.000Z', beat }).text;

const root = productRoot();
const UNNAMED = fs.mkdtempSync(path.join(os.tmpdir(), 'watchable-984-product-'));
after(() => fs.rmSync(UNNAMED, { recursive: true, force: true }));
const NOTIFY = path.join(unnamedCopy(UNNAMED, ['train/notify.sh']), 'train/notify.sh');
const WATCHDOG = path.join(systemRoot(), 'train/watchdog.mjs');
const UNIT = path.join(systemRoot(), 'train/systemd/rt-train-watchdog.service');
const WATCH = path.join(systemRoot(), 'train/watch/train-watch');

function box({ curlExit = 0, topic = 'rt-trains-abc123' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notify-984-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.mkdirSync(path.join(dir, '.config/rt-train'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.rational-trains'));
  if (topic != null) fs.writeFileSync(path.join(dir, '.config/rt-train/notify.env'), `# the phone's topic\nNTFY_TOPIC=${topic}\n`);
  const sent = path.join(dir, 'sent.json');
  fs.writeFileSync(
    path.join(bin, 'curl'),
    `#!/usr/bin/env node
const fs = require('fs');
const body = fs.readFileSync(0, 'utf8');
const args = process.argv.slice(2);
// The -K config (#1258): what notify.sh keeps off the command line, read as curl reads it.
const k = args.indexOf('-K');
const conf = k < 0 ? [] : fs.readFileSync(args[k + 1], 'utf8').split('\\n').filter(Boolean).map((l) => {
  const m = /^(\\w+) = "((?:[^"\\\\]|\\\\.)*)"$/.exec(l);
  if (!m) throw new Error('an unreadable config line: ' + l);
  return [m[1], m[2].replace(/\\\\(.)/g, '$1')];
});
const url = conf.find(([n]) => n === 'url')?.[1] ?? null;
const secretHeaders = conf.filter(([n]) => n === 'header').map(([, v]) => v);
fs.appendFileSync(${JSON.stringify(sent)}, JSON.stringify({ args, url, secretHeaders, body }) + '\\n');
process.exit(${curlExit});
`,
    { mode: 0o755 },
  );
  fs.writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  writeUi({ notifications: 'all' }, dir);
  const env = { ...pushEnv(process.env), HOME: dir, PATH: `${bin}:${process.env.PATH}` };
  delete env.NTFY_TOPIC;
  delete env.NTFY_SERVER;
  delete env.NTFY_TOKEN;
  delete env.RT_NOTIFY_ENV;
  delete env.RT_DEPLOYMENT;
  delete env.RT_SYSTEM_NAME;
  return {
    dir,
    env,
    sent: () => (fs.existsSync(sent) ? fs.readFileSync(sent, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []),
    notify: (input, ...args) => spawnSync('bash', [NOTIFY, ...args], { input, env, encoding: 'utf8', timeout: 30_000 }),
    done: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

test('#984: notify.sh sends to the configured topic, and says when it could not', () => {
  const b = box();
  try {
    const r = b.notify("Watchdog: no heartbeat from train #972's conductor for 41 min, while #984 is in progress.");
    assert.equal(r.status, 0, r.stderr);
    const [call] = b.sent();
    assert.equal(call.url, 'https://ntfy.sh/rt-trains-abc123');
    assert.ok(!call.args.some((a) => a.includes('rt-trains-abc123')), 'the topic is on no command line (#1258)');
    assert.equal(call.body, "Watchdog: no heartbeat from train #972's conductor for 41 min, while #984 is in progress.\n\nnotifications: the train panel");
    const headers = call.args.filter((_, i) => call.args[i - 1] === '-H');
    assert.ok(headers.includes('Title: example-repo trains'), 'no product named in the fallback (#596)');
    assert.ok(headers.includes('Click: https://github.com/example-owner/example-repo/issues/972'), 'the first issue named: the train');
    assert.ok(call.args.some((a) => /^-[a-zA-Z]*f[a-zA-Z]*$/.test(a)), 'an HTTP error is a failure, not a delivery (curl -f)');
    assert.equal(b.notify('', '--test').status, 0);
    assert.match(b.sent()[1].body, /^Test of the trains' push channel \(#984\) from \S+ at /);
    const own = spawnSync('bash', [NOTIFY], { input: 'x #1', env: { ...b.env, NTFY_SERVER: 'https://ntfy.example/', NTFY_TOPIC: 'other' }, encoding: 'utf8' });
    assert.equal(own.status, 0);
    assert.equal(b.sent()[2].url, 'https://ntfy.example/other');
    const bare = { ...b.env };
    delete bare.RT_REPO_OWNER;
    delete bare.RT_REPO_NAME;
    delete bare.RT_ISSUE_URL;
    assert.equal(spawnSync('bash', [NOTIFY], { input: 'x #5', env: bare, encoding: 'utf8' }).status, 0);
    assert.ok(!b.sent()[3].args.some((x) => x.startsWith('Click:')), 'no link without a repository');
    assert.ok(b.sent()[3].args.includes('Title: trains'), 'no repository: a bare title (#596)');
    assert.equal(spawnSync('bash', [NOTIFY], { input: 'x #5', env: { ...b.env, RT_DEPLOYMENT: 'rt-rehearsal-2' }, encoding: 'utf8' }).status, 0);
    assert.ok(b.sent()[4].args.includes('Title: rt-rehearsal-2 trains'), "a named deployment's push carries its name (#596)");
    assert.equal(b.notify('', '--nope').status, 64);
    assert.equal(b.notify('   \n').status, 64, 'an empty message is not sent');
  } finally {
    b.done();
  }
  const down = box({ curlExit: 22 });
  try {
    const r = down.notify('x');
    assert.equal(r.status, 1);
    assert.doesNotMatch(r.stderr, /rt-trains-abc123/, 'the topic is never printed');
  } finally {
    down.done();
  }
  const none = box({ topic: null });
  try {
    const r = none.notify('x');
    assert.equal(r.status, 2);
    assert.match(r.stderr, /no NTFY_TOPIC/);
    assert.deepEqual(none.sent(), [], 'nothing is sent without a topic');
  } finally {
    none.done();
  }
  const odd = box({ topic: 'a/b?c' });
  try {
    assert.equal(odd.notify('x').status, 2, 'a topic that is not a plain name is refused');
  } finally {
    odd.done();
  }
});

test('#1441: notify.sh and the watchdog read through the loader from a checkout, their installed copies as before', () => {
  const b = box();
  try {
    fs.writeFileSync(path.join(b.dir, '.config/rt-train/notify.env'), 'NTFY_TOPIC=rt-trains-abc123\nNTFY_TOPC=rt-trains-abc123\n');
    const r = b.notify('x #1');
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /^notify\.sh: the settings could not be read \(settings: .*notify\.env, line 2: NTFY_TOPC, which no tool reads.*NTFY_TOPIC/);
    assert.doesNotMatch(r.stderr, /rt-trains-abc123/, 'the topic is never printed');
    assert.deepEqual(b.sent(), []);
    const copy = path.join(b.dir, '.local/lib/rt-train/notify.sh');
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    fs.copyFileSync(NOTIFY, copy);
    assert.equal(spawnSync('bash', [copy], { input: 'x #1', env: b.env, encoding: 'utf8' }).status, 0);
    assert.equal(b.sent()[0].url, 'https://ntfy.sh/rt-trains-abc123');

    fs.writeFileSync(path.join(b.dir, '.config/rt-train/notify.env'), 'NTFY_TOPIC=rt-trains-abc123\n');
    fs.writeFileSync(path.join(b.dir, '.config/rt-train/dispatch.env'), 'WATCHDOG_NOTIFY_CMD=/x/notify.sh\n');
    assert.equal(notifyCommand({ HOME: b.dir, PATH: process.env.PATH, WATCHDOG_NOTIFY_CMD: '/env/notify.sh' }), '/env/notify.sh');
    assert.equal(notifyCommand({ HOME: b.dir, PATH: process.env.PATH, [TEST_CHECKOUT]: process.env[TEST_CHECKOUT] }), '/x/notify.sh');
    assert.equal(notifyCommand({ HOME: b.dir, PATH: process.env.PATH }, path.join(b.dir, 'no-loader.mjs')), null, 'the installed copy: the environment alone');
    assert.equal(notifyCommand({ HOME: b.dir, PATH: process.env.PATH, RT_TEST_REAL_HOME: b.dir }), null, "a test's real home is never read");
  } finally {
    b.done();
  }
});

test('#1258: the token and the topic stay off the command line', () => {
  const b = box();
  try {
    const token = 'tk_a"b\\c-0123456789';
    const r = spawnSync('bash', [NOTIFY], { input: 'x #7', env: { ...b.env, NTFY_TOKEN: token }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const [call] = b.sent();
    assert.deepEqual(call.secretHeaders, [`Authorization: Bearer ${token}`]);
    assert.equal(call.url, 'https://ntfy.sh/rt-trains-abc123');
    for (const secret of ['tk_a', 'rt-trains-abc123', 'Bearer']) assert.ok(!call.args.some((a) => a.includes(secret)), `${secret} is on no command line`);
    assert.equal(b.notify('y').status, 0);
    assert.deepEqual(b.sent()[1].secretHeaders, []);
  } finally {
    b.done();
  }
});

test('#984: the watchdog fired on purpose reaches the push channel the unit names', () => {
  const unit = fs.readFileSync(UNIT, 'utf8');
  const cmd = unit.match(/^Environment=WATCHDOG_NOTIFY_CMD=(.*)$/m)?.[1];
  assert.equal(cmd, '%h/.local/lib/rt-train/notify.sh');
  assert.match(unit, /install -D -m 755 rational-trains\/train\/notify\.sh ~\/\.local\/lib\/rt-train\/notify\.sh/, 'the copy the unit runs is installed with the watchdog');
  for (const curlExit of [0, 7]) {
    const b = box({ curlExit });
    try {
      const file = path.join(b.dir, '.rational-trains/heartbeat-984.json');
      fs.writeFileSync(file, JSON.stringify({ train: 984, at: '2026-10-14T18:00:00.000Z', repo: 'beat-owner/beat-repo', host: hostWords('beat-owner/beat-repo', 984), inProgress: [{ car: 984, status: 'In Progress', lane: '1' }], line: '4 of 5 done; in progress: #984 (lane 1)', notifiedAt: null }));
      // The unit's %h is the home directory; here, the stand-in one.
      const r = spawnSync(process.execPath, [WATCHDOG, '--stale-min', '30'], { env: { ...b.env, WATCHDOG_NOTIFY_CMD: cmd.replace('%h/.local/lib/rt-train', path.dirname(NOTIFY)) }, encoding: 'utf8', timeout: 60_000 });
      assert.equal(r.status, 0, r.stderr);
      const sent = b.sent();
      assert.equal(sent.length, 1, 'curl is asked once; its own --retry is inside that one call');
      assert.match(sent[0].body, /^Watchdog: no heartbeat from train #984's conductor for \d+ min, while #984 is in progress/);
      const headers = sent[0].args.filter((_, i) => sent[0].args[i - 1] === '-H');
      assert.ok(headers.includes('Click: https://github.com/beat-owner/beat-repo/issues/984'), "the tap opens the heartbeat's repository, not the environment's");
      const hb = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (curlExit) {
        assert.equal(hb.notifiedAt, null, 'not delivered: tried again on the next run');
        assert.match(r.stdout, /NOT delivered, tried again next run/);
      } else {
        assert.ok(hb.notifiedAt, 'delivered by the push alone (the comment failed): the silence is reported');
        assert.doesNotMatch(r.stdout, /NOT delivered/);
      }
    } finally {
      b.done();
    }
  }
});

// protects: a deployment that said no to the push paged through another deployment's shared topic by its installed watchdog
test("#726 C2 the installed watchdog honours its deployment's no: the issue comment goes, the phone push does not", () => {
  const b = box();
  try {
    const lib = path.join(b.dir, '.local/lib/rt-train/shop');
    fs.mkdirSync(lib, { recursive: true });
    for (const f of ['notify.sh', 'watchdog.sh', 'watchdog.mjs']) fs.copyFileSync(path.join(systemRoot(), 'train', f), path.join(lib, f));
    const asked = path.join(b.dir, 'gh.txt');
    fs.writeFileSync(path.join(b.dir, 'bin/gh'), `#!/bin/sh\necho "$@" >> ${JSON.stringify(asked)}\n`, { mode: 0o755 });
    const beats = path.join(b.dir, '.rational-trains/deployments/shop');
    fs.mkdirSync(beats, { recursive: true });
    const fire = (/** @type {number} */ train) => {
      fs.writeFileSync(path.join(beats, `heartbeat-${train}.json`), JSON.stringify({ train, at: '2026-10-14T18:00:00.000Z', repo: 'acme/shop-app', host: hostWords('acme/shop-app', train), inProgress: [{ car: train, status: 'In Progress', lane: '1' }], line: 'in progress', notifiedAt: null }));
      const r = spawnSync(path.join(lib, 'watchdog.sh'), ['--stale-min', '30'], { cwd: os.tmpdir(), env: { ...b.env, RT_DEPLOYMENT: 'shop', WATCHDOG_NOTIFY_CMD: path.join(lib, 'notify.sh') }, encoding: 'utf8', timeout: 60_000 });
      assert.equal(r.status, 0, r.stderr);
      return r;
    };
    const own = path.join(b.dir, '.config/rt-train/dispatch-shop.env');
    fs.writeFileSync(own, "WATCHDOG_NOTIFY_CMD=~/.local/lib/rt-train/shop/notify.sh\nWATCHDOG_NOTIFY_CMD=''\n");
    const declined = fire(726);
    assert.equal(b.sent().length, 0, 'no phone push after a no');
    assert.match(fs.readFileSync(asked, 'utf8'), /^issue comment 726 --repo acme\/shop-app /m, 'the issue comment still goes');
    assert.doesNotMatch(declined.stdout, /NOT delivered/);

    fs.writeFileSync(own, `WATCHDOG_NOTIFY_CMD=${path.join(lib, 'notify.sh')}\n`);
    fire(727);
    assert.equal(b.sent().length, 1, 'a yes pushes');
    fs.rmSync(own);
    fire(728);
    assert.equal(b.sent().length, 2, "no answer in the deployment's file: the unit's command, as before");

    const was = path.join(b.dir, '.local/lib/old-train/shop');
    fs.mkdirSync(was, { recursive: true });
    for (const f of ['notify.sh', 'watchdog.sh', 'watchdog.mjs']) fs.copyFileSync(path.join(systemRoot(), 'train', f), path.join(was, f));
    fs.mkdirSync(path.join(b.dir, '.config/old-train'));
    fs.writeFileSync(path.join(b.dir, '.config/old-train/dispatch-shop.env'), "WATCHDOG_NOTIFY_CMD=''\n");
    fs.writeFileSync(path.join(beats, 'heartbeat-729.json'), JSON.stringify({ train: 729, at: '2026-10-14T18:00:00.000Z', inProgress: [{ car: 729, status: 'In Progress', lane: '1' }], line: 'in progress', notifiedAt: null }));
    const before = spawnSync(path.join(was, 'watchdog.sh'), ['--stale-min', '30'], { cwd: os.tmpdir(), env: { ...b.env, RT_DEPLOYMENT: 'shop', WATCHDOG_NOTIFY_CMD: path.join(was, 'notify.sh') }, encoding: 'utf8', timeout: 60_000 });
    assert.equal(before.status, 0, before.stderr);
    assert.equal(b.sent().length, 2, "a copy installed before the folders' move reads the no in its own folder's name, while the new one is absent");
    for (const value of ['', "''", '""', ' ""', '   # off', "'' # off", '#x', 'x', '"x"']) {
      const text = `WATCHDOG_NOTIFY_CMD=${value}\n`;
      fs.writeFileSync(own, text);
      assert.equal(pushDeclined('shop', b.dir), parseEnvLines(text).at(-1)?.value === '', `the loader's reading, copied: ${JSON.stringify(value)}`);
    }
  } finally {
    b.done();
  }
});

// protects: the display name set in a local settings file alone titles the dispatcher's, the gate's and the installed watchdog's pushes
test('#470: every sender carries the display name of the local settings file, the installed watchdog outside the checkout too', async () => {
  assert.equal(SYSTEM_NAME.source, SETTINGS_NAME.source, "the watchdog's copy of the rule");
  const b = box();
  try {
    const product = path.join(b.dir, 'product');
    fs.mkdirSync(product);
    fs.writeFileSync(path.join(product, 'rational-trains.env'), 'RT_REPO_OWNER=acme\nRT_REPO_NAME=shop-app\nRT_DEPLOYMENT=shop\nRT_SYSTEM_NAME="Acme Shop"\n');
    const cfg = () => loadConfig({ env: {}, root: product });
    const lib = path.join(b.dir, '.local/lib/rt-train/shop');
    fs.mkdirSync(lib, { recursive: true });
    for (const f of ['notify.sh', 'watchdog.sh', 'watchdog.mjs']) fs.copyFileSync(path.join(systemRoot(), 'train', f), path.join(lib, f));
    const env = { ...b.env, WATCHDOG_NOTIFY_CMD: path.join(lib, 'notify.sh') };
    const title = (i) => b.sent()[i].args.find((a) => a.startsWith('Title: '));

    assert.equal(notifyCmd('train #611: the dispatcher', { env, repo: repoEnv(cfg) }), true);
    assert.equal(title(0), 'Title: Acme Shop trains', 'the dispatcher');
    assert.deepEqual(sendPush('train #611: the gate', { env, repo: repoEnv(cfg) }), { sent: true });
    assert.equal(title(1), 'Title: Acme Shop trains', 'the gate');

    const dir = path.join(b.dir, '.rational-trains/deployments/shop');
    const statuses = { 611: 'In Progress' };
    await beat(611, { gh: () => restCarsSaid([611]), readStatusImpl: (n) => ({ status: statuses[n] }), primeImpl: () => {}, statusImpl: async () => {}, leasesImpl: async () => [], account: null, clock: null, load: null, dir, named: { 1: 611 }, now: () => new Date('2026-11-07T00:00:00Z'), systemName: () => namesOf(cfg).name });
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'heartbeat-611.json'), 'utf8')).systemName, 'Acme Shop');
    const r = spawnSync(path.join(lib, 'watchdog.sh'), ['--stale-min', '30'], { cwd: os.tmpdir(), env: { ...env, RT_DEPLOYMENT: 'shop' }, encoding: 'utf8', timeout: 60_000 });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(b.sent().length, 3, r.stdout);
    assert.equal(title(2), 'Title: Acme Shop trains', 'the installed watchdog, from the heartbeat');
  } finally {
    b.done();
  }
});

const REPO = 'https://github.com/example-owner/example-repo';
const NOW = '2026-10-14T19:33:00.000Z';
// Cart #972 as it stood: the board's order 964, 971, 974, 982, 984; the run order 964, 971, 982, 984, 974.
const ISSUES = [964, 971, 974, 982, 984].map((number) => ({ number, title: `car ${number}`, state: 'OPEN' }));
const MERGED = [
  [964, 985, '2026-10-14T16:01:22Z'],
  [971, 992, '2026-10-14T17:37:49Z'],
  [982, 993, '2026-10-14T19:21:14Z'],
];
const rows = (sql) => {
  if (sql.includes('cars_latest')) return MERGED.map(([car_issue, pr, opened_at]) => ({ pr, car_issue, version: null, state: 'MERGED', branch: `fix/${car_issue}-x`, merge_commit: 'a'.repeat(40), opened_at }));
  if (sql.includes('car_events')) return MERGED.flatMap(([, pr, opened]) => [
    { event_id: `${pr}:pr_opened`, stage: 'pr_opened', pr, ts: opened },
    { event_id: `${pr}:merged`, stage: 'merged', pr, ts: '2026-10-14T19:46:58Z' },
    { event_id: `${pr}:preview`, stage: 'preview_verified', pr, ts: '2026-10-14T19:49:47Z' },
  ]);
  return [];
};
const ghOf = (issues) => () => carsSaid(issues);
const ghRaw = () => '';
const status = (beat, issues = ISSUES) => updateTrainStatus(972, { gh: ghOf(issues), ghRaw, token: 't', queryImpl: async (sql) => rows(sql), now: NOW, beat });
const BEAT = (at, extra = {}) => ({ train: 972, at, done: 3, total: 5, inProgress: [{ car: 984, status: 'In Progress', lane: '1', since: '2026-10-14T19:52:00.000Z' }], line: '3 of 5 done; in progress: #984 (lane 1)', load: { l1: 0.82, l5: 0.9, l15: 1.1, cores: 8, lanes: 1, workers: 4, overCoresMs: 0 }, order: [964, 971, 982, 984, 974], ...extra });
const nowOfBody = (body) => body.split('\n').find((l) => l.startsWith('**Now:**'));
const rowOf = (body, issue) => body.split('\n').find((l) => l.startsWith('| ') && l.includes(`[#${issue}]`));

test('#984: the status comment names the car the heartbeat holds, in the run order', async () => {
  const fresh = await status(BEAT('2026-10-14T19:24:00.000Z'));
  assert.equal(fresh.ok, true, fresh.error);
  assert.equal(nowOfBody(fresh.body), "**Now:** car 4, #984: in development (the conductor's heartbeat, 21:24; no events recorded yet) · load 0.82/8, 1 lane, 4 test workers. Next: car 5, #974, not started.");
  assert.match(fresh.body, /\n<!-- now-since 2026-10-14T19:52:00\.000Z -->\n/, 'the state began when a beat first saw the car in progress');
  assert.match(rowOf(fresh.body, 984), /^\| 4 \| .* \| 🔧 running \|/);
  assert.match(rowOf(fresh.body, 974), /^\| 5 \| .* \| ⏳ \|/);
  assert.match(rowOf(fresh.body, 982), /^\| 3 \| .* \| merged \|/, 'a merged car is never running');

  const stale = await status(BEAT('2026-10-14T18:53:00.000Z'));
  assert.equal(nowOfBody(stale.body), "**Now:** car 4, #984: in development (the conductor's heartbeat, 20:53, 40 min old: not current; no events recorded yet) · load 0.82/8, 1 lane, 4 test workers. Next: car 5, #974, not started.");
  assert.match(rowOf(stale.body, 984), /\| 🔧 running\? \|/);

  const none = await status(null);
  assert.equal(nowOfBody(none.body), '**Now:** between cars. Next: car 4, #974, not started.');
  assert.match(rowOf(none.body, 984), /^\| 5 \| .* \| ⏳ \|/);

  const lanes = await status(BEAT('2026-10-14T19:24:00.000Z', { inProgress: [{ car: 984, status: 'In Progress', lane: '2' }, { car: 974, status: 'In Progress', lane: '1' }] }));
  const mixed = summaryNow([{ issue: 984, pr: 996, state: 'OPEN', events: [{ stage: 'pr_opened', ts: '2026-10-14T19:30:00.000Z' }] }, { issue: 974, pr: null, state: null, events: [] }], BEAT('2026-10-14T19:24:00.000Z', { inProgress: [{ car: 984, status: 'In Progress', lane: '1' }, { car: 974, status: 'In Progress', lane: '2' }] }));
  assert.match(mixed, /Also car 2, #974 \(lane 2\): in development/);
  assert.match(nowOfBody(lanes.body), /^\*\*Now:\*\* car 4, #984 \(lane 2\); car 5, #974 \(lane 1\): in development \(the conductor's heartbeat, 21:24; no events recorded yet\) · load 0\.82\/8, 1 lane, 4 test workers\.$/);

  const garbled = await status(BEAT('garbage'));
  assert.equal(garbled.ok, true, garbled.error);
  assert.equal(nowOfBody(garbled.body), '**Now:** between cars. Next: car 4, #984, not started.');

  const mergedCar = (issue) => ({ issue, pr: issue + 1, state: 'MERGED', events: [{ stage: 'merged', ts: '2026-10-14T19:00:00.000Z' }, { stage: 'preview_verified', ts: '2026-10-14T19:05:00.000Z' }] });
  assert.equal(summaryNow([mergedCar(964), mergedCar(971), { issue: 975, pr: null, state: null, closed: true, events: [] }], null), '**Now:** done. All 2 cars have merged.');

  const closed = await status(BEAT('2026-10-14T19:24:00.000Z'), ISSUES.map((i) => (i.number === 984 ? { ...i, state: 'CLOSED' } : i)));
  assert.equal(nowOfBody(closed.body), '**Now:** between cars. Next: car 5, #974, not started.');
  assert.match(rowOf(closed.body, 984), /\| ⏳ \|/);
});

test('#984: the beat passes its summary and the run order to the status', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beat-984-'));
  try {
    const seen = [];
    const ok = { gh: () => restCarsSaid([964, 984, 974]), readStatusImpl: (n) => ({ status: n === 964 ? 'Done' : n === 984 ? 'In Progress' : 'Todo' }), statusImpl: async (train, opts) => seen.push(opts.beat), dir, post: true, load: { avg: [0.82, 0.9, 1.1], cores: 8 } };
    await beat(972, { ...ok, named: { 1: 984 }, order: [964, 984, 974], now: new Date('2026-10-14T19:00:00Z') });
    await beat(972, { ...ok, now: new Date('2026-10-14T19:20:00Z') });
    assert.equal(seen.length, 2);
    assert.deepEqual(seen.map((b) => b.order), [[964, 984, 974], [964, 984, 974]], 'given once, kept');
    assert.deepEqual(seen[1].inProgress, [{ car: 984, status: 'In Progress', lane: '1', since: '2026-10-14T19:00:00.000Z' }]);
    assert.equal(seen[1].at, '2026-10-14T19:20:00.000Z');
    assert.equal(beatLoad(seen[1]), 'load 0.82/8, 1 lane, 4 test workers');
    assert.deepEqual(runOrder(seen[1]), [964, 984, 974]);
    assert.deepEqual(parseOrder('964, #971 982'), [964, 971, 982]);
    assert.equal(parseOrder('964,x'), null);
    assert.equal(parseOrder('964,964'), null, 'a car twice is no order');
    const cli = spawnSync(process.execPath, [path.join(systemRoot(), 'train/heartbeat.mjs'), '--train', '972', '--order', '964,abc'], { encoding: 'utf8', env: { ...process.env, HOME: dir } });
    assert.equal(cli.status, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const STATUS = [
  '<!-- train-status -->',
  '### Train status: #972 · 3 of 5 cars merged',
  '',
  '**Now:** between cars. Next: car 4, #974, not started.',
  '<!-- now-since 2026-10-14T19:49:47.046Z -->',
  '',
  '| # | car | PR | version | state | last tests | Sonnet k/r/f | Gemini k/r/f | rounds | PR → live |',
  '|---|---|---|---|---|---|---|---|---|---|',
  '| 3 | [#982](https://x/issues/982) A deploy | [#993](https://x/pull/993) | – | merged | PASSED | 0 / 0 / 0 | 0 / 0 / 0 | 1 | – |',
  '| 4 | [#974](https://x/issues/974) Cloud reviewer | – | – | ⏳ | – | – | – | – | – |',
  '| 5 | [#984](https://x/issues/984) The process can be watched | – | – | ⏳ | – | – | – | – | – |',
].join('\n');
const SUBS = [982, 974, 984].map((number) => ({ number, title: `car ${number}`, state: 'OPEN' }));
const READ = '2026-10-14T19:33:00.000Z';
const carState = (lines, issue) => lines.find((l) => l.startsWith('CAR\t') && l.includes(`#${issue}`))?.split('\t')[1];

test('#984: the brief shows the car the heartbeat holds as running', () => {
  const beat = (at) => BEAT(at, { inProgress: [{ car: 984, status: 'In Progress', lane: '1' }, { car: 982, status: 'Ready for Deployment', lane: '2' }] });
  const fresh = briefLines({ status: STATUS, subs: SUBS, readAt: READ, beat: beat('2026-10-14T19:24:00.000Z') });
  assert.equal(carState(fresh, 984), 'running');
  assert.equal(carState(fresh, 974), 'todo');
  assert.equal(carState(fresh, 982), 'merged', 'past development: never running');
  assert.equal(fresh.find((l) => l.startsWith('NOW\t')), 'NOW\tNow: in development: #984 (lane 1) · load 0.82/8, 1 lane, 4 test workers · heartbeat 9m ago — reported: between cars. Next: car 4, #974, not started.');
  const finished = STATUS.replace('**Now:** between cars. Next: car 4, #974, not started.', '**Now:** done. All 3 cars have merged.');
  const merged = BEAT('2026-10-14T16:00:00.000Z', { inProgress: [{ car: 982, status: 'Ready for Deployment', lane: '1' }] });
  assert.equal(briefLines({ status: finished, subs: SUBS, readAt: READ, beat: merged }).find((l) => l.startsWith('NOW\t')), 'NOW\tNow: done. All 3 cars have merged.');
  const closedSubs = SUBS.map((s) => (s.number === 984 ? { ...s, state: 'CLOSED' } : s));
  const closedLines = briefLines({ status: STATUS, subs: closedSubs, readAt: READ, beat: BEAT('2026-10-14T19:24:00.000Z') });
  assert.equal(carState(closedLines, 984), 'todo');
  assert.equal(closedLines.find((l) => l.startsWith('NOW\t')), 'NOW\tNow: between cars. Next: car 4, #974, not started.');
  const stale = briefLines({ status: STATUS, subs: SUBS, readAt: READ, beat: beat('2026-10-14T18:53:00.000Z') });
  assert.equal(carState(stale, 984), 'running?');
  assert.match(stale.find((l) => l.startsWith('NOW\t')), / · heartbeat 40m ago · STALE: no beat for 40m — reported: between cars\./);
  const at = (l) => l.indexOf('│');
  assert.equal(new Set(stale.filter((l) => /^(HEADER|CAR)\t/.test(l)).map((l) => at(l.replace(/^CAR\t[^\t]*\t/, '').replace(/^HEADER\t/, '').replace(/\t/g, '')))).size, 1);
  const named = STATUS.replace('**Now:** between cars. Next: car 4, #974, not started.', "**Now:** car 5, #984: in development (the conductor's heartbeat, 21:24; no events recorded yet).");
  const two = BEAT('2026-10-14T19:24:00.000Z', { inProgress: [{ car: 984, status: 'In Progress', lane: '1' }, { car: 974, status: 'In Progress', lane: '2' }] });
  assert.match(briefLines({ status: named, subs: SUBS, readAt: READ, beat: two }).find((l) => l.startsWith('NOW\t')), /^NOW\tNow: in development: #984 \(lane 1\), #974 \(lane 2\) /, 'one car of two named is not all of them');
  const one = BEAT('2026-10-14T19:24:00.000Z');
  assert.equal(briefLines({ status: named, subs: SUBS, readAt: READ, beat: one }).find((l) => l.startsWith('NOW\t')), "NOW\tNow: car 5, #984: in development (the conductor's heartbeat, 21:24; no events recorded yet).");
  assert.equal(briefLines({ status: STATUS, subs: SUBS, readAt: READ }).find((l) => l.startsWith('NOW\t')), 'NOW\tNow: between cars. Next: car 4, #974, not started.');
  const asNext = STATUS.replace('Next: car 4, #974, not started.', 'Next: car 5, #984, not started.');
  assert.match(briefLines({ status: asNext, subs: SUBS, readAt: READ, beat: one }).find((l) => l.startsWith('NOW\t')), /^NOW\tNow: in development: #984 \(lane 1\) · .* — reported: between cars\. Next: car 5, #984, not started\.$/);
  assert.equal(carState(briefLines({ status: STATUS, subs: SUBS, readAt: READ, beat: { ...one, at: 'garbage' } }), 984), 'todo');
  assert.equal(carsOf(STATUS.replace('| 5 | [#984](https://x/issues/984) The process can be watched | – | – | ⏳ |', '| 5 | [#984](https://x/issues/984) The process can be watched | – | – | 🔧 running? |')).at(-1).state, 'running?');
});

function watchFn(name, call, input = '') {
  const src = fs.readFileSync(WATCH, 'utf8');
  const start = src.indexOf(`${name}() {`);
  assert.ok(start >= 0, `train-watch has no ${name}()`);
  const fns = ['span() {', `${name}() {`].map((head) => {
    const at = src.indexOf(head);
    // A one-line function ends with its line; reflow_pane's awk program ends with `'; }`; the others with `}`.
    const ends = head.startsWith('span') ? [src.indexOf('\n', at) + 1] : [src.indexOf('\n}\n', at) + 3, src.indexOf("'; }\n", at) + 5].filter((n) => n > at + 4);
    const end = Math.min(...ends);
    return src.slice(at, end);
  });
  const script = `E=$'\\e'; RST='<0>'; DIM='<dim>'; GRN='<g>'; YEL='<y>'; RED='<r>'\n${fns.join('\n')}\n${call}`;
  return spawnSync('bash', ['-c', script], { input, encoding: 'utf8' }).stdout;
}

test("#984: train-watch's quiet state is a state in short words, and a coloured continuation is joined", () => {
  assert.equal(watchFn('quiet_state', 'quiet_state 0'), '<g>live<0>');
  assert.equal(watchFn('quiet_state', 'quiet_state 120'), '<g>updated 2m ago<0>');
  assert.equal(watchFn('quiet_state', 'quiet_state 420'), '<y>quiet 7m<0>');
  assert.equal(watchFn('quiet_state', 'quiet_state 840'), '<r>no updates 14m<0>');
  const pane = ['● The car report is posted and the', '\x1b[2mtests are green on the cloud\x1b[0m', '\x1b[1m● Next step', 'Capitalised rows stand alone', '● and a row', '\x1b[32m    indented after its colour'].join('\n');
  assert.equal(watchFn('reflow_pane', 'reflow_pane', pane), ['● The car report is posted and the \x1b[2mtests are green on the cloud\x1b[0m', '\x1b[1m● Next step', 'Capitalised rows stand alone', '● and a row \x1b[32mindented after its colour', ''].join('\n'));
  assert.match(fs.readFileSync(WATCH, 'utf8'), /open\|running\) SC=\$YEL ;; "running\?"\) SC=\$RED/, 'running is yellow, running? red');
});

test("#984: a train's release gives its cars its version", async () => {
  const MERGE = 'b'.repeat(40);
  const RELEASE = { number: 981, title: 'v0.5.17.0 release: train #702, Ambulance #1', state: 'MERGED', headRefName: 'train/0.5.17', baseRefName: 'main', createdAt: '2026-10-14T14:00:00Z', mergedAt: '2026-10-14T14:20:00Z', mergeCommit: { oid: MERGE }, closingIssuesReferences: { nodes: [] }, namedIssue: { number: 702, createdAt: '2026-10-13T10:00:00Z' } };
  const PR = (number, issue) => ({ number, title: `car ${number}`, headRefName: `fix/${issue}-x`, createdAt: '2026-10-14T03:00:00Z', closingIssuesReferences: { nodes: [{ number: issue, parent: { number: 702 } }] } });
  const ghRelease = (args) => {
    if (args[1] === 'graphql' && args.includes('base=train/0.5.17')) return { data: { repository: { pullRequests: { pageInfo: { hasNextPage: false }, nodes: [PR(970, 963), PR(975, 881)] } } } };
    if (/\/commits\/b+\/check-runs/.test(args[1])) return { check_runs: [{ app: { slug: 'cloudflare-workers-and-pages' }, name: 'Cloudflare Pages: acme-app', status: 'completed', conclusion: 'success', completed_at: '2026-10-14T14:23:00Z', details_url: 'https://dash.cloudflare.com/x' }] };
    throw new Error(`unexpected gh ${args.join(' ')}`);
  };
  const versions = [];
  const r = await stampTrainCars(981, {
    post: false,
    gh: ghRelease,
    fetchImpl: () => ({ node: RELEASE }),
    subsImpl: () => ({ issues: [{ number: 963 }, { number: 881 }] }),
    recordImpl: async () => ({ ok: true }),
    readCarImpl: async (n) => ({ car: { pr: n, car_issue: n === 970 ? 963 : 881, version: n === 975 ? '0.1.99' : null, opened_at: '2026-10-14T03:00:00Z' }, events: [], reviews: [], tests: [] }),
    fieldsImpl: async (pr, opts) => {
      const d = await opts.readCarImpl(pr, {});
      versions.push([pr, d.car.version]);
      return { ok: true, values: { Version: d.car.version } };
    },
    sessionsImpl: async () => new Map(),
    statusImpl: async () => {},
    token: 't',
    sleep: () => {},
    log: () => {},
  });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(versions, [[970, '0.5.17.0'], [975, '0.1.99']]);
});

const FRAME = path.join(systemRoot(), 'train/watch/train-frame.mjs');
const TITLE = (n) => `the layout of car ${n} reads well`;
const comment = (cars) => ['<!-- train-status -->', '**Now:** car 2 in review.', '', '| # | car | PR | version | state | last tests | Sonnet k/r/f | rounds | PR → live |', '|---|---|---|---|---|---|---|---|---|', ...cars.map(([n, state], i) => `| ${i + 1} | [#${n}](https://x/issues/${n}) ${TITLE(n)} | [#${n + 1000}](https://x/pull/${n + 1000}) | – | ${state} | PASSED | 1 / 1 / 0 | 1 | – |`)].join('\n');
const brief = (cars, { closed = [], head = { state: 'running', version: '0.7.19' } } = {}) => briefLines({ status: comment(cars), subs: cars.map(([n]) => ({ number: n, title: TITLE(n), state: closed.includes(n) ? 'CLOSED' : 'OPEN' })), readAt: READ, head, cols: 59, carReviewers: ['sonnet'] });

/** One frame of the live view, drawn by its own compose() and train-frame.mjs from a stand-in status: no tmux, no train. */
function render(lines, { cols = 80, rows = 60, page = 0, ...vars } = {}) {
  const src = fs.readFileSync(WATCH, 'utf8');
  const region = (from, to) => src.slice(src.indexOf(from), src.indexOf(to, src.indexOf(from)));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'frame-730-'));
  try {
    fs.writeFileSync(path.join(dir, 'status'), `${lines.join('\n')}\n`);
    const env = { ...process.env, STATUSOUT: path.join(dir, 'status'), COST: 'opus 1.2M in (900k cached), 85k out · ~$4.10 over 12 sessions', N: '691', WHOSE: '', LIVE: '1', QUIET: '0', UPS: '7380', CPU: '12.4', RSS: '307200', LABEL: 'on time', WHY: '', VERSIONS: 'system 0.7.19 · main 0.7.18 · dispatcher ✓', LP: '20', L1: '1.60', L5: '1.20', L15: '0.90', CORES: '8', MP: '40', MU: '6553', MT: '16384', W5V: '62', W5R: '2026-11-08T15:00:00Z', W5N: '', WKV: '48', WKR: '2026-11-12T00:00:00Z', WKN: '', NOW: '1762600000', HB_AT: '', HB_LINE: '', READS: 'status read 12:00:00 (1m ago)', INSTATE: ' · in this state for 5m', PANE: '', PANEW: '200', ...vars };
    const script = `E=$'\\e'; RST="$E[0m"; DIM="$E[2m"; BOLD="$E[1m"; GRN="$E[32m"; YEL="$E[33m"; RED="$E[31m"; CYN="$E[36m"; LC=$YEL; LB="$E[30;43m"\n${region('epoch_of() {', '\n# -l:')}\n${region('col() {', '\nLAST_SUM=')}\nread_status\ncompose | node ${JSON.stringify(FRAME)} --cols ${cols} --rows ${rows} --page ${page}`;
    const r = spawnSync('bash', ['-c', script], { env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const raw = r.stdout;
    assert.ok(raw.startsWith('\x1b[H') && raw.endsWith('\x1b[J'), 'drawn from the top, the rest of the screen cleared');
    const body = raw.slice(3, -4).split('\n');
    for (const l of body) assert.ok(l.endsWith('\x1b[K'), `every row clears its old text: ${JSON.stringify(l)}`);
    const shown = body.map((l) => l.slice(0, -3));
    for (const l of shown) assert.ok(width(l) <= cols, `${cols}: "${visible(l)}" is ${width(l)} wide`);
    assert.ok(shown.length <= rows, `${shown.length} rows in ${rows}`);
    return { rows: shown.map(visible), raw: shown, said: shown.map(visible).join(' ').replace(/\s+/g, ' ') };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const SIX = [[701, 'merged'], [702, '🚃 open'], [703, '⏳'], [704, '⏳'], [705, 'live'], [706, '⏳']];

// protects: the live state at the first line's right end, the bar right under the tokens, nothing wider than the phone
test('#730: the first line ends with the live state and the bar sits under the tokens, at 60, 80 and 200 columns', () => {
  for (const cols of [60, 80, 200]) {
    const f = render(brief(SIX), { cols, WHOSE: 'Acme Shop (shop) · ', LABEL: 'delayed', WHY: '5-hour 8% < 10% reserve: the next car waits for the reset' });
    assert.match(f.rows[0], /^ 🚅 Acme Shop \(shop\) · train #691 +delayed .* live$/u, `${cols}: ${f.rows[0]}`);
    assert.match(f.raw[0], /\x1b\[32mlive\x1b\[0m$/, 'live, green, alone');
    const tokens = f.rows.findIndex((l) => l.startsWith(' tokens '));
    const bar = f.rows.findIndex((l) => /^ go ● /.test(l));
    assert.ok(bar > tokens && f.rows.slice(tokens + 1, bar).every((l) => l.startsWith('   ')), `${cols}: the bar is the line under the tokens (and their wrapped rows)\n${f.rows.join('\n')}`);
    assert.equal(f.rows.filter((l) => /^ go ● /.test(l)).length, 1, 'drawn once');
    assert.ok(f.rows.slice(tokens + 1).some((l) => / \d+% · [\d.]+ of \d+ steps$/.test(l)), 'its fill line with it');
    for (const said of ['5-hour 8% < 10% reserve: the next car waits for the reset', '~$4.10 over 12 sessions', 'on 8 cores', 'week ', 'system 0.7.19 · main 0.7.18', 'conductor 12% cpu, 300 MB', ...SIX.map(([n]) => (cols > 60 ? TITLE(n) : `#${n}`))]) assert.ok(f.said.includes(said), `${cols}: "${said}" is shown`);
    if (cols === 60) for (const [n] of SIX) assert.ok(f.rows.some((l) => l.startsWith(` #${n} `) && l.endsWith('…') && l.includes('the layout of car')), `60: #${n}'s title cut, never wrapped`);
  }
  const narrow = render(brief(SIX), { cols: 60 });
  assert.ok(!narrow.rows[0].includes('system 0.7.19'), 'the versions leave a narrow first line first');
  assert.ok(render(brief(SIX), { cols: 200 }).rows[0].includes('system 0.7.19 · main 0.7.18 · dispatcher ✓  live'), 'a wide one keeps them beside the state');
  for (const [quiet, said] of [[120, 'updated 2m ago'], [420, 'quiet 7m'], [840, 'no updates 14m']]) assert.ok(render(brief(SIX), { cols: 60, QUIET: String(quiet) }).rows[0].endsWith(said), said);
});

// protects: one car, one row: a long title is ellipsized, never wrapped, and the header is one row (#774)
test('#774: every car is one row no wider than the pane, its number and state kept, at 60, 100 and 160 columns', () => {
  const LONG = (n) => `A product with one Cloudflare Pages project never passes the copy update's production check: car ${n}`;
  const cars = [[755, '🚃 open'], [756, 'merged'], [757, '⏳'], [758, '🔧 running']];
  const lines = (cols, carReviewers) => briefLines({ status: comment(cars), subs: cars.map(([n]) => ({ number: n, title: LONG(n), state: 'OPEN' })), readAt: READ, head: { state: 'running', version: '0.7.19' }, cols: cols - 1, ...(carReviewers ? { carReviewers } : {}) });
  for (const carReviewers of [null, ['sonnet', 'gemini', 'deepseek_agentic', 'kimi_agentic']]) {
    for (const cols of [60, 100, 160]) {
      const brief = lines(cols, carReviewers);
      const f = render(brief, { cols });
      const header = f.rows.filter((l) => /^ car +│/.test(l));
      assert.equal(header.length, 1, `${cols}: the header is one row\n${f.rows.join('\n')}`);
      assert.ok(!f.rows.some((l) => /^ +(title|\(a reviewer)/.test(l)), `${cols}: no header continuation`);
      for (const [n] of cars) {
        const state = brief.find((l) => l.startsWith('CAR\t') && l.includes(`#${n}`)).split('\t')[1];
        const rows = f.rows.filter((l) => l.includes(`#${n}`));
        assert.equal(rows.length, 1, `${cols}: #${n} is one row\n${f.rows.join('\n')}`);
        assert.ok(rows[0].includes(state) && rows[0].includes('A product with'), `${cols}: #${n}'s state and a title prefix: ${rows[0]}`);
        assert.ok(rows[0].endsWith('…') || cols === 160, `${cols}: a cut title ends with an ellipsis`);
      }
      assert.ok(!f.rows.some((l) => /^ {6}\S/.test(l) && l.includes('production check')), `${cols}: no car continuation row`);
    }
  }
  const many = Array.from({ length: 40 }, (_, i) => [900 + i, '⏳']);
  const paged = render(briefLines({ status: comment(many), subs: many.map(([n]) => ({ number: n, title: LONG(n), state: 'OPEN' })), readAt: READ, head: { state: 'running', version: '0.7.19' }, cols: 59, carReviewers: ['sonnet'] }), { cols: 60, rows: 39 });
  const shown = paged.rows.filter((l) => /^ #9\d\d /.test(l)).length;
  const [from, to] = paged.rows.find((l) => l.includes('unfinished cars')).match(/cars (\d+)–(\d+)/).slice(1).map(Number);
  assert.equal(shown, to - from + 1, 'a page holds one car per row');
  assert.equal(paged.rows.length, 39, 'the page fills the pane');
});

// protects: a train with no conductor says so, without a live state, its last heartbeat (or its absence) under the bar
test('#730: with no conductor, the heartbeat or its absence is drawn under the bar, and no live state', () => {
  for (const hb of [{ HB_AT: '2026-11-08T11:50:00Z', HB_LINE: '4 of 6 done; in progress: #702 (lane 1)' }, {}]) {
    const f = render(brief(SIX), { cols: 60, LIVE: '0', LABEL: 'no conductor', WHY: "no window runs train #691: GitHub's record only", ...hb });
    assert.match(f.rows[0], /no conductor/);
    assert.ok(!/\blive$/.test(f.rows[0]));
    const fill = f.rows.findIndex((l) => / \d+% · [\d.]+ of \d+ steps$/.test(l));
    assert.match(f.rows[fill + 1], hb.HB_AT ? /^ last heartbeat \d\d:\d\d:\d\d, .* ago: 4 of 6 done;/ : /^ no heartbeat recorded for train #691$/);
    assert.ok(f.said.includes('no conductor window: start one with the dispatcher'));
  }
});

// protects: a phone's 40 rows keep the header on top, fold the merged cars, and page every unfinished car
test('#730: at 40 rows the header stays, the merged cars fold, and 33 unfinished cars are paged', () => {
  const many = Array.from({ length: 33 }, (_, i) => [800 + i, i === 3 ? '🔧 running' : '⏳']);
  const merged = [[790, 'merged'], [791, 'live'], [792, 'merged']];
  const lines = brief([...merged, ...many]);
  const seen = new Set();
  let pages = 0;
  for (let page = 0; page < 40 && !pages; page++) {
    const f = render(lines, { cols: 60, rows: 39, page });
    assert.match(f.rows[0], /^ 🚅 train #691 /, 'the header on top');
    const said = f.rows.find((l) => /unfinished cars \d+–\d+ of 33 · page \d+\/\d+ · n next, p previous/.test(l));
    assert.ok(said, f.rows.join('\n'));
    if (page === 0) assert.ok(f.rows.findIndex((l) => l.startsWith(' #803 ')) > f.rows.indexOf(said), 'the car in progress first');
    for (const l of f.rows) for (const m of l.matchAll(/^ #(\d+) /g)) seen.add(Number(m[1]));
    assert.ok(f.rows.some((l) => l.trim() === '3 merged ✓ (#790 … #792)'), 'the merged cars as one line');
    const [at, of] = said.match(/page (\d+)\/(\d+)/).slice(1).map(Number);
    if (at === of) pages = of;
  }
  assert.ok(pages > 1);
  for (const [n] of many) assert.ok(seen.has(n), `#${n} is on a page`);
  const pageLine = (page) => render(lines, { cols: 60, rows: 39, page }).rows.find((l) => l.includes('unfinished cars'));
  assert.equal(pageLine(-1), pageLine(pages - 1), 'p from the first page is the last');
  const tall = render(lines, { cols: 200, rows: 120 });
  assert.deepEqual(tall.rows.filter((l) => /^ #\d+ /.test(l)).map((l) => Number(l.match(/#(\d+)/)[1])), [...merged, ...many].map(([n]) => n), 'a tall screen: every car, in the table order');
  assert.ok(!tall.said.includes('unfinished cars') && !tall.said.includes('merged ✓'));
});

// protects: closed sub-issues whose cached state is stale fold apart from the merged ones, every car still represented
test('#730: merged and live cars fold together; closed cars cached as todo or open are summed apart, on an arrived train too', () => {
  const cars = [...Array.from({ length: 27 }, (_, i) => [600 + i, i % 3 ? 'merged' : 'live']), [630, '⏳'], [631, '🚃 open'], [632, '⏳'], [633, '🚃 open'], [634, '⏳'], [635, '⏳']];
  for (const head of [{ state: 'running', version: '0.7.19' }, { state: 'arrived', version: '0.7.19' }]) {
    const lines = brief(cars, { closed: [630, 631, ...cars.slice(0, 27).map(([n]) => n)], head });
    assert.equal(lines.find((l) => l.startsWith('CLOSED\t')), `CLOSED\t${[...cars.slice(0, 27).map(([n]) => n), 630, 631].join(' ')}`, 'the closed sub-issues, apart from the cached states');
    assert.equal(lines.find((l) => l.startsWith('CAR\t') && l.includes('#630')).split('\t')[1], 'todo', 'the table still says todo');
    const f = render(lines, { cols: 60, rows: 40 });
    const fold = f.rows.find((l) => /^ \d+ merged ✓ \(#600 … #\d+\)$/.test(l));
    assert.ok(fold, f.rows.join('\n'));
    const shownMerged = f.rows.filter((l) => /^ #6[0-2]\d /.test(l)).length;
    assert.equal(Number(fold.match(/(\d+) merged/)[1]) + shownMerged, 27, 'every merged or live car folded or shown');
    assert.ok(f.rows.some((l) => l.trim() === '2 closed, not merged: #630, #631'), 'closed apart, never counted as merged');
    for (const n of [632, 633, 634, 635]) assert.ok(f.rows.some((l) => l.startsWith(` #${n} `)), `#${n} unfinished, shown`);
    assert.ok(!f.rows.some((l) => /^ #63[01] /.test(l)), 'a closed car is not drawn as unfinished');
  }
});

// protects: the conductor's right-aligned items and rules follow the viewer's width, never the pane's 200 columns
test("#730: the conductor's pane tail is re-laid to the viewer's width", () => {
  const right = `${'● Running the review'.padEnd(178)}37m 0s · ↓ 143.4k tokens`;
  const rule = `${'─'.repeat(150)} #691 … conductor ${'─'.repeat(32)}`;
  for (const cols of [80, 120, 300]) {
    const [line] = relay(right, cols);
    assert.equal(width(line), cols, `${cols}: ends at the right edge`);
    assert.ok(line.startsWith('● Running the review ') && line.endsWith('37m 0s · ↓ 143.4k tokens'));
    const [r] = relay(`\x1b[2m${rule}\x1b[0m`, cols);
    assert.equal(width(r), cols, `${cols}: the rule spans the view`);
    assert.match(visible(r), /^─+ #691 … conductor ─+$/);
  }
  assert.deepEqual(relay(right, 30).map(visible), ['● Running the review', '      37m 0s · ↓ 143.4k tokens'], 'too narrow: under the left part');
  assert.deepEqual(relay('  ⎿  Done (3 tool uses)', 80), ['  ⎿  Done (3 tool uses)'], 'any other row as captured');
  const icons = `${'📁📁📁 repo'.padEnd(197)}5%`;
  assert.deepEqual(relay(icons, 40).map(visible), [`📁📁📁 repo${' '.repeat(40 - 13)}5%`], 'emoji before the gap: split where the gap is (Sonnet S1 on #735)');
  const [iconRule] = relay(`${'─'.repeat(150)} 🔧 #691 conductor ${'─'.repeat(30)}`, 60);
  assert.equal(width(iconRule), 60);
  assert.match(visible(iconRule), /^─+ 🔧 #691 conductor ─{30}$/u);
  const f = render(brief(SIX), { cols: 80, rows: 60, PANE: `${right}\n${rule}\n● The last line` });
  assert.equal(f.rows.at(-1), '● The last line');
  assert.match(f.rows.at(-3), /^● Running the review +37m 0s · ↓ 143\.4k tokens$/);
  assert.equal(width(f.raw.at(-3)), 80);
  const pane = Array.from({ length: 80 }, (_, i) => `row ${i}`).join('\n');
  const short = render(brief(SIX), { cols: 80, rows: 50, PANE: pane });
  assert.equal(short.rows.length, 50, 'the tail fills what is left, and only that');
  assert.equal(short.rows.at(-1), 'row 79');
  const none = render(brief(SIX), { cols: 80, rows: 24, PANE: pane });
  assert.ok(!none.rows.includes('row 79') && none.rows.length <= 24, 'a short screen cuts the tail first, to none');
  assert.match(none.rows[0], /^ 🚅 train #691 /u);
});
