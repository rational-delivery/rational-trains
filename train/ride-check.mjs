#!/usr/bin/env node
// @ts-check
// node rational-trains/train/ride-check.mjs --train <N> [--root <checkout>] [--wait <minutes>]
//   a train's ride read back, one ✅/❌/⏳ line per rung; reads only. Exit 0 every rung ✅, 1 a ❌, 2 a rung waits, 64 usage
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { chosenHost, portsAt, valueOf } from '../lib/code-host/hosts.mjs';
import { closeoutReviewerList, isMainModule, loadSettings, REPO_ROOT } from '../lib/settings.mjs';
import { systemRoot } from '../lib/system-root.mjs';
import { querySync } from '../quality/journal-sync.mjs';
import { acksOf, machineFile, outboxDir, RECEIPTS } from '../quality/telemetry.mjs';
import { isRetrospective } from './arrival.mjs';
import { hostRunner, sleepSync } from './gh-bounded.mjs';
import { closeOutTrain } from './render.mjs';
import { evaluate, exitOf, MARK, releaseFacts, rideSql, ridePrSql, versionOf, WAIT } from './ride-rungs.mjs';
import { systemIn } from './setup/steps/60-machine-install.mjs';

export { RIDE, WAIT } from './ride-rungs.mjs';
const EVERY_MS = 5 * 60_000;
const USAGE = 'usage: node rational-trains/train/ride-check.mjs --train <N> [--root <checkout>] [--wait <minutes>]';

/**
 * @typedef {Record<string, any>} Row
 * @typedef {import('./ride-rungs.mjs').Line} Line
 * @typedef {{ read: (sql: string) => Row[], gh: import('../lib/code-host/hosts.mjs').Runner, git: (args: string[]) => { status: number | null, stdout: string },
 *   settings: { get: (key: string) => any }, home: string }} Io
 */

/** @param {string} file */
const readOrNull = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};

/** Its lists over REST whatever the deployment's transport, off GraphQL's hourly points. @param {string} repo @param {Io} io */
const trackerOf = (repo, io) => portsAt(chosenHost(io.settings), repo, { gh: io.gh, env: { ...process.env, RT_CODE_HOST_TRANSPORT: 'rest' } }).tracker;

/** @param {import('../lib/code-host/port.mjs').IssueTracker} tracker @param {number} train */
function closeOutOf(tracker, train) {
  const list = valueOf(tracker.issues({ state: 'all', title: `Close-out: train #${train}`, limit: 50 }, ['number', 'title', 'state']));
  const newest = list.filter((i) => closeOutTrain(i.title) === train).sort((a, b) => b.number - a.number)[0];
  return newest ? { number: newest.number, closed: newest.state === 'CLOSED' } : null;
}

/** @param {Row[]} cars @param {Io} io @param {string | null} deployment */
function acksHere(cars, io, deployment) {
  const outbox = outboxDir({ home: io.home, deployment });
  const rejected = path.join(outbox, 'rejected');
  return acksOf(cars, { salt: readOrNull(machineFile(io.home, deployment, 'salt'))?.trim() || null, receipts: readOrNull(path.join(outbox, RECEIPTS)), rejected: fs.existsSync(rejected) ? fs.readdirSync(rejected) : [] });
}

/** The tracker, git and the outbox read here; the rungs are ride-rungs.mjs's. @param {number} train @param {Io} io @returns {{ lines: Line[], keys: string[] }} */
function check(train, io) {
  const s = io.settings;
  const repo = `${s.get('repoOwner')}/${s.get('repoName')}`;
  const tracker = trackerOf(repo, io);
  const plan = valueOf(tracker.carsOf(train, ['number'])).map((c) => c.number);
  const comments = valueOf(tracker.comments(train));
  const sql = rideSql(train);
  const trains = io.read(sql.trains);
  const cars = io.read(sql.cars);
  const prs = cars.map((c) => Number(c.pr)).filter(Number.isInteger);
  const more = ridePrSql(train, prs);
  const some = (/** @type {string} */ q) => (prs.length ? io.read(q) : []);
  const files = { version: s.get('versionFile'), changelog: s.get('notesChangelog') };
  io.git(['fetch', '-q', 'origin', 'main']);
  const shown = (/** @type {string | null} */ file) => {
    const r = file == null || file === 'none' ? null : io.git(['show', `origin/main:${file}`]);
    return r?.status === 0 ? r.stdout : null;
  };
  return evaluate({
    train,
    trains,
    plan,
    cars,
    events: some(more.events),
    tests: some(more.tests),
    reviews: io.read(more.reviews),
    closeoutReviewers: closeoutReviewerList(s.get('closeoutReviewers') ?? 'claude') ?? ['claude'],
    release: releaseFacts(versionOf(trains), shown(files.version), shown(files.changelog)),
    files,
    closeOut: closeOutOf(tracker, train),
    retrospective: comments.some((c) => isRetrospective(c.body)),
    telemetry: { consent: s.get('telemetry'), acks: acksHere(cars, io, s.get('deployment') ?? null) },
  });
}

/** The journal, GitHub and git of `root`, read through its own copy of the system. @param {string} root @returns {Io} */
function rootIo(root) {
  const settings = loadSettings({ root, repoRoot: root });
  const sync = path.join(systemIn(root) ?? systemRoot(), 'quality', 'journal-sync.mjs');
  return {
    read: (sql) => querySync(sql, { spawn: /** @type {any} */ ((/** @type {string} */ node, /** @type {string[]} */ args, /** @type {any} */ o) => spawnSync(node, [sync, ...args.slice(1)], { ...o, cwd: root })) }),
    gh: hostRunner,
    git: (args) => {
      const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', timeout: 60_000 });
      return { status: r.status, stdout: r.stdout ?? '' };
    },
    settings,
    home: os.homedir(),
  };
}

/** @param {string[]} argv @param {{ io?: Io, out?: (line: string) => void, now?: () => number, sleep?: (ms: number) => void }} [o] @returns {number} */
export function main(argv, { io, out = (l) => console.log(l), now = Date.now, sleep = sleepSync } = {}) {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options: { train: { type: 'string' }, root: { type: 'string' }, wait: { type: 'string' } } }));
  } catch {
    values = {};
  }
  const train = Number(values.train);
  const minutes = values.wait == null ? 0 : Number(values.wait);
  if (!Number.isInteger(train) || train <= 0 || !Number.isFinite(minutes) || minutes < 0) {
    out(USAGE);
    return 64;
  }
  const reader = io ?? rootIo(path.resolve(values.root ?? REPO_ROOT));
  const deadline = now() + minutes * 60_000;
  for (;;) {
    let got;
    let unread = false;
    try {
      got = check(train, reader);
    } catch (error) {
      unread = true;
      got = { lines: [{ mark: MARK.bad, rung: 'read', text: `could not be read: ${String(/** @type {Error} */ (error).message).split('\n')[0]}` }], keys: [] };
    }
    const code = exitOf(got.lines);
    const left = deadline - now();
    if ((code !== 2 && !(unread && minutes > 0)) || left <= 0) {
      out(`ride check of #${train}:`);
      for (const l of got.lines) out(`${l.mark} ${l.rung}: ${l.text}`);
      for (const k of got.keys) out(`   ${k}`);
      const waiting = [...new Set(got.lines.filter((l) => l.mark === WAIT).map((l) => l.rung))];
      if (code === 2 && minutes > 0) out(`${MARK.bad} the deadline (${minutes} min) passed, still waiting: ${waiting.join(', ')}`);
      else out(code === 0 ? 'every rung ✅' : code === 1 ? `${MARK.bad} in ${[...new Set(got.lines.filter((l) => l.mark === MARK.bad).map((l) => l.rung))].join(', ')}` : `${WAIT} waiting: ${waiting.join(', ')}`);
      return code === 2 && minutes > 0 ? 1 : code;
    }
    sleep(Math.min(EVERY_MS, left));
  }
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
