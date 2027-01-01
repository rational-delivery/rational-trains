import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { pressStar, starAsk, starBox } from '../../hooks/train-pane.mjs';
import { PUBLIC_SOURCE, systemRoot } from '../../lib/system-root.mjs';
import { starPill, starView } from '../../train/ops/core/star.mjs';
import { readStar, STAR_EVERY_MS, STAR_FILE, STAR_RETRY_MS, starFile, starSource } from '../../train/ops/node/star-source.mjs';
import { sourceAnswer } from './fixtures/gh-answers.mjs';

const ROOT = systemRoot();
const REPO = PUBLIC_SOURCE;
const PAGE = `https://github.com/${REPO}`;
const QUIET = { ok: true, findings: [] };
const RED = { ok: true, findings: [{ id: 'f', signal: 's', severity: 'red', what: 'x' }] };
const E = new Proxy({}, { get: (_, type) => (props) => ({ type, props }) });

const withDir = async (fn) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'star-cache-'));
  try {
    await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

/** A gh that logs each ask and answers the repository, then the star with `starred` (204 or 404), or exits `code`. */
function standIn(dir, { starred = '204', code = 0 } = {}) {
  const file = path.join(dir, `gh-${starred}-${code}`);
  const asked = path.join(dir, 'asked.log');
  fs.writeFileSync(file, `#!${process.execPath}
const a = process.argv.slice(2);
require('fs').appendFileSync(${JSON.stringify(asked)}, a.join(' ') + '\\n');
if (${code}) { process.stderr.write('To get started with GitHub CLI, please run:  gh auth login'); process.exit(${code}); }
if (a[1].startsWith('repos/')) console.log(${JSON.stringify(sourceAnswer())});
else if (${JSON.stringify(starred)} === '204') process.exit(0);
else { process.stderr.write('gh: Not Found (HTTP 404)'); process.exit(1); }
`, { mode: 0o755 });
  return { gh: file, asked: () => (fs.existsSync(asked) ? fs.readFileSync(asked, 'utf8').trim().split('\n') : []) };
}

const nodesOf = (n) => (n == null ? [] : [n, ...[n.props?.children ?? []].flat().flatMap((c) => (c && typeof c === 'object' ? nodesOf(c) : []))]);
const kinds = (n) => nodesOf(n).map((x) => x.type);
const star = (data) => ({ data, at: 0, reading: false, pressing: false, thanked: false, gone: false, failed: null });
const answer = (state, more = {}) => ({ state, error: null, repo: REPO, url: PAGE, ms: 1, read_at: new Date().toISOString(), gh: true, ...more });

/** A fake `$`: `gh` the PUT's exit, and the star source's `--now` answer. */
function fake({ gh = 0, now = answer('starred') } = {}) {
  const runs = [];
  const $ = {
    plugin: { root: '/plugin' },
    process: { run: async (argv) => (runs.push(argv), argv[0] === 'gh' ? { exitCode: gh, stdout: '', stderr: gh ? 'gh: Bad credentials (HTTP 401)' : '' } : { exitCode: 0, stdout: JSON.stringify(now), stderr: '' }) },
    clock: { sleep: async () => undefined },
    ui: { invalidate() {} },
  };
  return { $, runs, puts: () => runs.filter((a) => a[0] === 'gh') };
}

// protects: a press runs the one PUT on the system's repository once, thanks, then the block is gone
test('#1654 a press stars once through $.process, says Thank you, and the block is gone', async () => {
  const f = fake();
  const s = star(answer('none'));
  const box = starBox(f.$, E, s, QUIET);
  const button = nodesOf(box).find((n) => n.type === 'Button');
  assert.deepEqual([box.props.alignItems, box.props.borderStyle, button.props.label, button.props.variant], ['center', undefined, '⭐ Star Rational Trains on GitHub', 'secondary'], 'centred, no frame, secondary');
  assert.ok(nodesOf(box).some((n) => n.props.children === 'everything runs without it, though'));
  let thanked = null;
  f.$.clock.sleep = async () => void (thanked = starBox(f.$, E, s, QUIET));
  await Promise.all([pressStar(f.$, s), pressStar(f.$, s)]);
  assert.deepEqual(f.puts(), [['gh', 'api', '-X', 'PUT', `user/starred/${REPO}`]], 'one PUT for two presses');
  assert.ok(f.runs.some((a) => a.includes('--now') && a.some((x) => x.endsWith('star-source.mjs'))), 'the cache is read again right after the press');
  assert.equal(nodesOf(thanked).find((n) => n.type === 'Text').props.children, '⭐ Thank you!');
  assert.equal(starBox(f.$, E, s, QUIET), null, 'gone');
  assert.equal(s.data.state, 'starred');
});

// protects: a PUT that fails keeps the button and says why
test('#1654 a press that gh refuses keeps the button and says why', async () => {
  const f = fake({ gh: 1 });
  const s = star(answer('none'));
  await pressStar(f.$, s);
  const texts = nodesOf(starBox(f.$, E, s, QUIET)).map((n) => n.props.children);
  assert.ok(texts.includes('Not starred: gh: Bad credentials (HTTP 401)'));
  assert.equal(s.gone, false);
});

// protects: no button while private, red, unread or starred; a link where gh is missing or signed out
test('#1654 the button only where the Factory Center shows its Star pill; no gh gives the link', () => {
  for (const [data, health] of [[answer('private'), QUIET], [answer('none'), RED], [answer('unknown', { error: 'HTTP 503' }), QUIET], [answer('starred'), QUIET], [null, QUIET], [answer('unknown', { gh: false }), RED]]) {
    assert.equal(starBox(fake().$, E, star(data), health), null, JSON.stringify([data?.state, health.findings.length]));
  }
  assert.deepEqual(starAsk(answer('none'), QUIET), { press: true, url: `https://github.com/${REPO}` });
  const link = starBox(fake().$, E, star(answer('unknown', { gh: false, error: 'spawn gh ENOENT' })), QUIET);
  assert.deepEqual(kinds(link).filter((k) => k !== 'Text'), ['Box', 'Link']);
  assert.deepEqual(nodesOf(link).find((n) => n.type === 'Link').props, { href: `https://github.com/${REPO}`, label: '⭐ Star Rational Trains on GitHub' });
  assert.equal(starAsk(answer('none'), { ok: false, error: 'unread' })?.press, true, 'health that could not be read is not red, as on the Factory Center');
});

// protects: gh missing or signed out reads unknown with gh false; any other failure keeps gh true
test('#1654 readStar says whether gh is there and signed in', () => withDir(async (dir) => {
  const missing = await readStar({ gh: path.join(dir, 'no-gh') });
  assert.deepEqual([missing.state, missing.gh], ['unknown', false]);
  const out = await readStar({ gh: standIn(dir, { code: 4 }).gh });
  assert.deepEqual([out.state, out.gh], ['unknown', false], 'exit 4 is signed out');
  const broke = await readStar({ gh: standIn(dir, { code: 1 }).gh });
  assert.deepEqual([broke.state, broke.gh], ['unknown', true]);
  assert.deepEqual([(await readStar({ gh: standIn(dir).gh })).gh, (await readStar({ gh: standIn(dir, { starred: '404' }).gh })).state], [true, 'none']);
}));

// protects: one file in ~/.rational-trains for both readers; a 204 cached hides the button in the pane and the Factory Center's source
test('#1654 a 204 cached by one reader is read by the other without asking gh, and hides the button in both', () => withDir(async (dir) => {
  const home = path.join(dir, 'home');
  const file = starFile(home);
  assert.equal(file, path.join(home, '.rational-trains', STAR_FILE));
  const yes = standIn(dir);
  const first = await starSource({ gh: yes.gh, file }).read();
  assert.equal(first.state, 'starred');
  assert.equal(yes.asked().length, 2);
  fs.mkdirSync(path.join(dir, 'other'));
  const silent = standIn(path.join(dir, 'other'), { code: 1 });
  const factory = await starSource({ gh: silent.gh, file }).read();
  assert.equal(factory.state, 'starred', 'the Factory Center reads the cache');
  assert.equal(starPill(starView({ star: factory }), false), 'starred', 'its Star pill is gone');
  const pane = await new Promise((resolve, reject) => {
    execFile(process.execPath, [path.join(ROOT, 'train/ops/node/star-source.mjs'), '--json'], { env: { ...process.env, HOME: home, PATH: `${path.join(ROOT, 'ci/test/fixtures/no-gh')}${path.delimiter}${process.env.PATH}` } }, (err, stdout) => (err ? reject(err) : resolve(JSON.parse(stdout))));
  });
  assert.equal(pane.state, 'starred', "the pane's command reads the same file");
  assert.equal(starBox(fake().$, E, star(pane), QUIET), null, 'no button in the pane');
  assert.deepEqual([yes.asked().length, silent.asked().length], [2, 0], 'gh asked once in all');
}));

// protects: R1C1, a slow read that started before the press's read never writes its older answer over it
test('#1654 a read that started before the press cannot undo the press in the shared file', () => withDir(async (dir) => {
  const file = path.join(dir, 'star.json');
  const open = path.join(dir, 'open');
  const slow = path.join(dir, 'gh-slow');
  fs.writeFileSync(slow, `#!${process.execPath}
const fs = require('fs');
const answer = () => (process.argv[3].startsWith('repos/') ? console.log(${JSON.stringify(sourceAnswer())}) : (process.stderr.write('gh: Not Found (HTTP 404)'), process.exit(1)));
const wait = () => (fs.existsSync(${JSON.stringify(open)}) ? answer() : setTimeout(wait, 20));
wait();
`, { mode: 0o755 });
  const factory = starSource({ gh: slow, file }).read();
  await new Promise((resolve) => setTimeout(resolve, 50));
  fs.mkdirSync(path.join(dir, 'press'));
  const pressed = await starSource({ gh: standIn(path.join(dir, 'press')).gh, file }).read(true);
  assert.equal(pressed.state, 'starred');
  fs.writeFileSync(open, '');
  assert.equal((await factory).state, 'starred', 'the older read hands back the newer answer');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).state, 'starred', 'and leaves the file alone');
}));

// protects: the cache lasts a day, an unread star an hour, and another repository's answer is never taken
test('#1654 the cache lasts a day, an unknown an hour, and only for its repository', () => withDir(async (dir) => {
  const file = path.join(dir, 'star.json');
  const write = (state, at, repo = REPO) => fs.writeFileSync(file, JSON.stringify({ ...answer(state), repo, read_at: new Date(at).toISOString() }));
  const s = standIn(dir, { starred: '404' });
  const read = (at) => starSource({ gh: s.gh, file, now: () => at }).read();
  write('starred', 0);
  assert.equal((await read(STAR_EVERY_MS - 1)).state, 'starred');
  assert.equal((await read(STAR_EVERY_MS)).state, 'none', 'a day on, GitHub again');
  write('unknown', 0);
  assert.equal((await read(STAR_RETRY_MS - 1)).state, 'unknown');
  assert.equal((await read(STAR_RETRY_MS)).state, 'none', 'an unread star is tried again an hour on');
  write('starred', 0, 'someone/else');
  assert.equal((await read(1)).state, 'none');
  write('starred', 10);
  assert.equal((await read(5)).state, 'none', 'a reading from the future is not kept');
  fs.writeFileSync(file, 'not json');
  assert.equal((await read(0)).state, 'none');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).state, 'none', 'and written back');
}));
