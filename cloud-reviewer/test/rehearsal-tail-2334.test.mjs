import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { main, STATE } from '../../train/setup/rehearsal.mjs';
import { argsOf, misused } from '../../train/setup/rehearsal-args.mjs';
import { MACHINE_MARK } from '../../train/setup/rehearsal-machine.mjs';
import { MARK } from '../../train/deployment.mjs';
import { kindOf } from '../../train/step-kind.mjs';
import { manualStepRow } from '../../quality/journal.mjs';

const DATE = '2026-12-24';
const NOW = `${DATE}T09:30:00.000Z`;
const OWNER = 'check-owner';
const TRAIN = 2334;
const nameOf = (n) => `rt-rehearsal-${DATE}-${n}`;
const completed = () => Object.fromEntries([
  'create', 'clone', 'bootstrap', 'merge', 'wizard', 'conf', 'machine', 'check',
  'proof', 'canary', 'telemetry', 'ride-check', 'update', 'health', 'rollback', 'remove',
].map((rung) => [rung, { mark: MARK.ok, at: NOW, text: 'completed before this run' }]));

function check(t, { left = [], failed = false, writeFails = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rehearsal-tail-2334-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scratch = path.join(root, 'scratch');
  const home = path.join(root, 'home');
  const candidate = path.join(root, 'candidate');
  for (const dir of [scratch, home, candidate]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(candidate, 'VERSION'), '0.3.0\n');
  const state = {
    date: DATE, owner: OWNER, check: true, created: true, machine: MACHINE_MARK,
    repos: [{ name: nameOf(1), mode: 'local', via: 'checkout', tasks: [], rungs: completed() }],
    system: { name: nameOf(2), repo: `${OWNER}/${nameOf(2)}`, dir: path.join(scratch, nameOf(2)), initial: '0.2.0', target: '0.3.0', commit: 'fixture-candidate-head' },
    left,
  };
  if (failed) {
    const rungs = completed();
    rungs.bootstrap = { mark: MARK.bad, at: NOW, text: 'bootstrap failed' };
    state.repos.push({ name: nameOf(3), mode: 'local', via: 'checkout', tasks: [], rungs });
  }
  fs.writeFileSync(path.join(scratch, STATE), JSON.stringify(state));
  const said = [];
  const writes = [];
  const calls = [];
  const io = {
    home, env: { HOME: home, PATH: '', RT_QUALITY_OFF: '1' }, platform: 'linux', tty: false,
    copy: () => null,
    now: () => new Date(NOW),
    say: (line) => said.push(line),
    ask: async () => assert.fail('this check needs no terminal input'),
    tool: (_system, rel) => ['stand-in-tool', rel],
    run: (file, args) => {
      calls.push([file, ...args]);
      if (file === 'git' && args.includes('rev-parse')) return { status: 0, stdout: 'fixture-candidate-head\n', stderr: '' };
      if (file === process.execPath && args[0]?.endsWith(path.join('train', 'setup', 'bootstrap.mjs'))) return { status: 1, stdout: 'fixture bootstrap failure\n', stderr: '' };
      assert.ok(['crontab', 'systemctl', 'launchctl'].includes(file), `unexpected stand-in command: ${file} ${args.join(' ')}`);
      return { status: 1, stdout: '', stderr: 'not installed' };
    },
    gh: (args) => {
      calls.push(['gh', ...args]);
      assert.equal(args[0], 'repo');
      if (args[1] === 'delete') throw Object.assign(new Error('deletion refused'), { stderr: 'HTTP 403: this token needs delete_repo' });
      assert.equal(args[1], 'view', 'the resumed check only retries deletions and reads repositories by name');
      return JSON.stringify({ name: path.basename(args[2]) });
    },
    manualStep: async (request) => {
      writes.push(request);
      if (writeFails) return { ok: false, wrote: false, lines: ['== manual steps: fixture journal unavailable'] };
      return { ok: true, wrote: true, lines: [`== ${request.train}:m${writes.length} added, open: ${request.title}`] };
    },
  };
  return {
    writes, calls,
    state: () => JSON.parse(fs.readFileSync(path.join(scratch, STATE), 'utf8')),
    async run(train = String(TRAIN)) {
      const start = said.length;
      const code = await main(['--release-check', '--from', candidate, '--source', 'example/system', '--walk', 'v0.1.0,v0.2.0', '--scratch', scratch, ...(train === null ? [] : ['--train', train])], { io });
      return { code, text: said.slice(start).join('\n') };
    },
  };
}

const titleOf = (text, train) => {
  const prefix = `node train/manual-step.mjs --train ${train} --add "`;
  const line = text.split('\n').map((s) => s.trim()).find((s) => s.startsWith(prefix));
  assert.ok(line, `the exact manual-step command must be printed:\n${text}`);
  assert.ok(line.endsWith('"'), line);
  return line.slice(prefix.length, -1);
};

// protects: [2334-3cd190] a deletion debt becomes an access step of its train once, with its step id persisted across resumes (integration)
test('[2334-3cd190] exit 4 writes one access step of the train and a resume never adds it again', async (t) => {
  const w = check(t);
  const first = await w.run();
  assert.equal(first.code, 4, first.text);
  assert.equal(w.writes.length, 1);
  const request = w.writes[0];
  assert.equal(Number(request.train), TRAIN);
  assert.equal(request.action, 'add');
  assert.equal(kindOf(request.title), 'access');
  assert.ok(request.title.length <= 200, request.title);
  for (const n of [1, 2]) assert.ok(request.title.includes(nameOf(n)), request.title);
  assert.ok(request.title.includes(`${OWNER}/`), request.title);
  assert.doesNotMatch(request.title, /gh repo delete|gh auth refresh/);
  assert.ok(JSON.stringify(w.state()).includes(`${TRAIN}:m1`), 'the returned step id is kept in the check state');
  const resumed = await w.run();
  assert.equal(resumed.code, 4, resumed.text);
  assert.equal(w.writes.length, 1, 'a persisted step id prevents a second addition');
});

test('[2334-3cd190] long inherited debts split into access titles without truncating or confusing owners (integration)', async (t) => {
  const left = Array.from({ length: 8 }, (_, i) => ({ owner: i % 2 ? 'earlier-owner' : 'another-owner', name: nameOf(100 + i) }));
  const w = check(t, { left });
  const first = await w.run();
  assert.equal(first.code, 4, first.text);
  assert.ok(w.writes.length > 1, 'names exceeding 200 characters need further steps');
  const titled = [];
  for (const [index, request] of w.writes.entries()) {
    assert.equal(Number(request.train), TRAIN);
    assert.equal(request.action, 'add');
    assert.equal(kindOf(request.title), 'access');
    assert.ok(request.title.length <= 200, request.title);
    const row = manualStepRow({ train: TRAIN, step: `${TRAIN}:m${index + 1}`, status: 'open', title: request.title, source: 'manual-step', recordedAt: NOW });
    assert.equal(row.title, request.title, 'the journal must not truncate any title');
    let owner;
    for (const token of request.title.split(/[: ,]+/)) {
      if (!token.includes('rt-rehearsal-')) continue;
      if (token.includes('/')) owner = token.slice(0, token.indexOf('/'));
      assert.ok(owner, 'each step supplies the owner before any abbreviated name');
      titled.push(`${owner}/${path.basename(token)}`);
    }
  }
  const expected = [...left, ...[1, 2].map((n) => ({ owner: OWNER, name: nameOf(n) }))].map(({ owner, name }) => `${owner}/${name}`);
  assert.deepEqual(titled.sort(), expected.sort(), 'every owed full name occurs whole, exactly once');
  const count = w.writes.length;
  const resumed = await w.run();
  assert.equal(resumed.code, 4, resumed.text);
  assert.equal(w.writes.length, count, 'resuming a split tail duplicates no step');
});

test('[2334-3cd190] a failed rung with repositories still owed also records the manual step (integration)', async (t) => {
  const w = check(t, { failed: true });
  const result = await w.run();
  assert.equal(result.code, 1, result.text);
  assert.match(result.text, /❌ .* bootstrap:/);
  assert.ok(w.writes.length > 0, 'a functional failure must not hide an existing deletion debt');
  const titles = w.writes.map((request) => request.title).join('\n');
  assert.ok(titles.includes(nameOf(1)), titles);
});

test('[2334-32c4a2] without a train, exit 4 prints the manual-step command with the owed names', async (t) => {
  const w = check(t);
  const result = await w.run(null);
  assert.equal(result.code, 4, result.text);
  assert.equal(w.writes.length, 0);
  const title = titleOf(result.text, '<N>');
  assert.equal(kindOf(title), 'access');
  for (const n of [1, 2]) assert.ok(title.includes(nameOf(n)), title);
});

test('[2334-32c4a2] a failed journal write prints the train-specific command and keeps exit 4', async (t) => {
  const w = check(t, { writeFails: true });
  const result = await w.run();
  assert.equal(result.code, 4, result.text);
  assert.equal(w.writes.length, 1);
  assert.equal(titleOf(result.text, TRAIN), w.writes[0].title);
  assert.ok(!JSON.stringify(w.state()).includes(`${TRAIN}:m1`), 'an unsuccessful write is not marked recorded');
});

test('[2334-73cc5f] --train accepts a train number and refuses a non-number with usage before any IO (unit)', async () => {
  assert.equal(misused(argsOf(['--release-check', '--train', String(TRAIN)]), 2), false, 'a numeric train is a supported release-check option');
  for (const train of ['later', '23x', '2.5', '0', '-1', '']) {
    const said = [];
    const code = await main(['--release-check', '--train', train], { io: { say: (line) => said.push(line) } });
    assert.equal(code, 64, train);
    assert.match(said.join('\n'), /^usage: node train\/setup\/rehearsal\.mjs /);
    assert.match(said.join('\n'), /--train/);
  }
});
