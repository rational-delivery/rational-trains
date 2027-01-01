import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { beat, heartbeatFile, lanesFile, writeWhole } from '../../train/heartbeat.mjs';
import { figure, linesOf, readUsage } from '../../train/usage.mjs';
import { movingCars } from '../../train/release-queue.mjs';
import { restCarsSaid } from '../../ci/test/fixtures/issue-gh.mjs';
import { trackerAnswer } from '../../ci/test/fixtures/tracker-gh.mjs';

const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

test('#876 the heartbeat reads 100 sub-issues a page and writes its files whole', async () => {
  const dir = tmp('beat-876-');
  try {
    const asked = [];
    const gh = (args) => {
      asked.push(args.join(' '));
      return restCarsSaid([613]);
    };
    await beat(616, { gh, readStatusImpl: () => ({ status: 'In Progress' }), statusImpl: async () => {}, dir, named: { 1: 613 }, now: new Date('2026-10-16T10:00:00Z'), leasesImpl: async () => [] });
    assert.ok(asked.some((a) => /\/issues\/616\/sub_issues\?per_page=100$/.test(a)), asked.join('\n'));
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith('.')), [], 'no temp file left beside them');
    assert.equal(JSON.parse(fs.readFileSync(heartbeatFile(616, dir), 'utf8')).at, '2026-10-16T10:00:00.000Z');
    const file = path.join(dir, 'x.json');
    writeWhole(file, { a: 1 });
    assert.throws(() => writeWhole(file, { b: 1n }));
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { a: 1 });
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith('.')), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#876 a line rebuilt during an outage keeps "ready" and the lane order', async () => {
  const dir = tmp('beat-876-');
  try {
    const statuses = { 606: 'Ready for Deployment', 613: 'In Progress' };
    const ok = { readStatusImpl: (n) => ({ status: statuses[n] }), statusImpl: async () => {}, dir, leasesImpl: async () => [] };
    await beat(616, { ...ok, gh: () => restCarsSaid([606, 613]), named: { 2: 606, 3: 613 }, now: new Date('2026-10-16T10:00:00Z') });
    const blocked = () => {
      throw new Error('API rate limit exceeded');
    };
    const s = await beat(616, { ...ok, gh: blocked, named: { 1: 700 }, now: new Date('2026-10-16T10:20:00Z') });
    assert.equal(s.line, '0 of 2 done; in progress: #700 (lane 1), #606 (lane 2) ready, #613 (lane 3) (board unreadable)');
    assert.deepEqual(JSON.parse(fs.readFileSync(lanesFile(616, dir), 'utf8')), { 1: 700, 2: 606, 3: 613 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#876 the usage figure is clean, and a null body is no reading with a reason', async () => {
  assert.equal(figure(100 - 85.3), '14.7');
  assert.equal(figure(14.96), '14.96');
  assert.equal(figure(1e-7), '0.0000001');
  assert.equal(figure(45), '45');
  assert.match(figure(100 - 99.9999999), /^0\.0000000\d+$/);
  assert.deepEqual(linesOf({ five_hour: { left: 100 - 85.3, resets_at: 'r' }, seven_day: { left: 1e-7, resets_at: 'w' } }, ''), ['14.7% left, resets r', '0.0000001% left, resets w', '']);

  const home = tmp('usage-876-');
  try {
    fs.mkdirSync(path.join(home, '.claude'));
    fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'stand-in-876' } }));
    const env = { HOME: home, GATE_USAGE_CACHE: path.join(home, 'cache.json'), GATE_USAGE_URL: 'http://127.0.0.1:9/usage' };
    const fetchImpl = async () => ({ ok: true, status: 200, json: async () => null });
    const lines = await readUsage({ env, fetchImpl, sleep: async () => {} });
    assert.deepEqual(lines, ['? HTTP 200 with no reading (null)', '? HTTP 200 with no reading (null)', '']);
    assert.ok(!fs.existsSync(env.GATE_USAGE_CACHE), 'nothing kept');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('#876 every branch of a moving car counts, and a rename by both paths', () => {
  const calls = [];
  let fetched = null;
  const sh = (cmd, args) => {
    const a = args.join(' ');
    calls.push(`${cmd} ${a}`);
    if (cmd === 'gh' && args[1] === 'graphql') return trackerAnswer(args, { cars: [10, 20, 30] });
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'list') return JSON.stringify([{ number: 99, title: 'x (#20)', headRefName: 'feat/20-x' }]);
    if (cmd === 'gh' && /\/pulls\/99\/files/.test(a)) {
      assert.match(a, /previous_filename/);
      return 'docs/new.md\ndocs/old.md\n';
    }
    if (cmd === 'git' && args[0] === 'ls-remote') return ['train/0.5.20', 'fix/30-a', 'feat/30-b', 'fix/31-c'].map((b) => `0\trefs/heads/${b}`).join('\n');
    if (cmd === 'git' && args[0] === 'fetch') {
      fetched = args.at(-1);
      return '';
    }
    if (cmd === 'git' && args[0] === 'diff') {
      assert.ok(args.includes('--no-renames'));
      return { 'fix/30-a': 'a.js\n', 'feat/30-b': 'b.js\na.js\n' }[fetched] ?? '';
    }
    throw new Error(`no answer for ${cmd} ${a}`);
  };
  const statuses = { 20: 'In Progress', 30: 'Ready for Deployment' };
  const moving = movingCars({ issue: 10, train: 884, target: 'train/0.5.20', sh, readStatusImpl: (n) => ({ status: statuses[n] ?? 'Todo' }), body: '' });
  assert.deepEqual(moving.find((m) => m.car === 20).files, ['docs/new.md', 'docs/old.md']);
  const thirty = moving.find((m) => m.car === 30);
  assert.deepEqual(thirty.files.sort(), ['a.js', 'b.js']);
  assert.equal(thirty.source, 'branch fix/30-a, branch feat/30-b');
});
