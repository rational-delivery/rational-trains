// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { fakeHost, fakeTracker } from '../../lib/code-host/fake.mjs';
import { placesIn } from '../../lib/code-host/outside.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { REPO } from '../../lib/test-names.mjs';
import { beat, heartbeatFile } from '../../train/heartbeat.mjs';
import { prOf } from '../../train/lane-exec.mjs';
import { activityOf, machineIo } from '../../train/lane-watch.mjs';
import { commandPush, notificationRow } from '../../train/notify.mjs';
import { webOf } from '../../train/todo-list.mjs';

// No board: a board is an extra of one host.
process.env.RT_BOARD_NUMBER = 'none';

const [TRAIN, CAR] = [9001, 9002];
const NOW = new Date('2026-12-31T09:00:00.000Z');
const BRANCH = `feat/${CAR}-a`;
const FILES = ['hooks/train-pane.mjs', ...['car-result', 'conductor-start', 'lane-exec', 'lane-watch', 'notify', 'ride-check', 'say', 'status/health-view', 'todo-list', 'watchdog', 'worktree-reaper'].map((f) => `train/${f}.mjs`), 'train/notify.sh'];

const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'port-lanes-2914-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

// protects: a lane, a beat or a message that asks GitHub by its own command, or a link that changed on the way to the host (integration)
test("[2914-5861ec] a lane's pull request, a beat and a message run on the fakes with no gh, and each link is today's", async (t) => {
  const home = tmp(t);
  const [asked, sent] = ['gh-asked', 'curl-asked'].map((f) => path.join(home, f));
  fs.writeFileSync(path.join(home, 'gh'), `#!/bin/sh\necho "$*" >> '${asked}'\nexit 1\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(home, 'curl'), `#!/bin/sh\nprintf '%s\\n' "$@" >> '${sent}'\n`, { mode: 0o755 });
  const PATH = process.env.PATH;
  t.after(() => (process.env.PATH = PATH));
  process.env.PATH = `${home}${path.delimiter}${PATH}`;

  const codeHost = fakeHost({ prs: [{ number: 7, head: 'a'.repeat(40), state: 'OPEN', title: 'theirs', branch: BRANCH, fork: true, updatedAt: '2026-12-31T08:00:00Z' }] });
  const open = () => prOf({ codeHost, branch: BRANCH, target: 'train/0.9.1', title: 'A car', car: CAR, summary: 'It works.' });
  const pr = open();
  assert.notEqual(pr, 7, "a stranger's fork with the branch's name is not the car's");
  assert.equal(open(), pr, 'the second turn finds the first one open');
  const made = codeHost.world.prs.find((p) => p.number === pr);
  assert.deepEqual([made.title, made.base, made.branch], [`A car (#${CAR})`, 'train/0.9.1', BRANCH]);
  made.updatedAt = '2026-12-31T08:30:00Z';
  const run = (_git, args) => ({ status: 0, stdout: args.includes('--abbrev-ref') ? `${BRANCH}\n` : args.includes('log') ? '1\n' : '' });
  assert.deepEqual(activityOf(home, { codeHost, run, tests: () => home }), { at: Date.parse(made.updatedAt), unread: [] });
  assert.equal(machineIo({ prefix: 'wt-', primary: home, codeHost }).prUpdated(pr), Date.parse(made.updatedAt));

  const tracker = fakeTracker({ issues: [TRAIN, CAR].map((number) => ({ number, title: `Issue ${number}`, state: 'OPEN', body: '' })), cars: { [TRAIN]: [CAR] } });
  await beat(TRAIN, { tracker, dir: home, readStatusImpl: () => ({ status: 'In Progress' }), named: { 1: CAR }, now: NOW, clock: null, load: null, account: null, systemName: () => null, leasesImpl: async () => [], loops: () => [], laneWatch: null });
  const issue = `https://github.com/${REPO}/issues`;
  assert.deepEqual(JSON.parse(fs.readFileSync(heartbeatFile(TRAIN, home), 'utf8')).host, { issue: `${issue}/{n}`, comment: ['gh', 'issue', 'comment', String(TRAIN), '--repo', REPO, '--body'] });

  assert.equal(notificationRow({ kind: 'stall', severity: 'action', text: 'x', train: TRAIN }).link, `${issue}/${TRAIN}`);
  const env = { HOME: home, PATH: process.env.PATH, NTFY_TOPIC: 'a-topic', WATCHDOG_NOTIFY_CMD: path.join(systemRoot(), 'train/notify.sh') };
  assert.deepEqual(commandPush(`train #${TRAIN}: #${CAR} waits`, { env })?.(), { pushed: true });
  assert.ok(fs.readFileSync(sent, 'utf8').split('\n').includes(`Click: ${issue}/${TRAIN}`));
  assert.equal(fs.existsSync(asked), false, 'no gh of this machine was run');
});

// protects: the to-do list's link lost or written for a host whose pages have another address (unit)
test("the to-do list's link is its host's: a file at its branch, a wiki's page, and none on a host not known", (t) => {
  const repo = tmp(t);
  assert.equal(spawnSync('git', ['init', '-q', repo]).status, 0);
  const at = (remote) => webOf(repo, { remote, branch: 'rt/todo', file: 'TODO.md' });
  assert.deepEqual(['git@github.com:acme/shop.git', 'https://github.com/acme/shop.wiki.git', 'https://code.example/acme/shop.git'].map((r) => at(r)), ['https://github.com/acme/shop/blob/rt/todo/TODO.md', 'https://github.com/acme/shop/wiki/TODO', null]);
});

test("[2914-a9b10f] none of this car's places is left outside the ports, and its file of the list is gone", () => {
  const files = FILES.map((rel) => ({ rel, file: path.join(systemRoot(), rel) }));
  const places = placesIn(files, (file) => fs.readFileSync(file, 'utf8')).map((p) => `${p.file} ${p.text}`);
  assert.deepEqual(places.filter((p) => !p.startsWith('train/watchdog.mjs const beforeHosts = ')), [], 'but the one kept on purpose, for a beat written before hosts were named');
  assert.equal(places.length, 1);
  assert.equal(fs.existsSync(path.join(systemRoot(), 'lib/code-host/outside/lanes.txt')), false);
});
