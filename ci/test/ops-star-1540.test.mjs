import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { PUBLIC_SOURCE, systemRoot } from '../../lib/system-root.mjs';
import { allViews } from '../../train/ops/core/model.mjs';
import { STAR_HIDDEN_KEY, starPill, starView } from '../../train/ops/core/star.mjs';
import { readStar, STAR_EVERY_MS, starSource } from '../../train/ops/node/star-source.mjs';
import { sourceAnswer } from './fixtures/gh-answers.mjs';

const ROOT = systemRoot();
const page = fs.readFileSync(path.join(ROOT, 'train/ops/index.html'), 'utf8');
const RAW = JSON.parse(fs.readFileSync(path.join(ROOT, 'ci/test/fixtures/ops/raw.json'), 'utf8'));

/** A stand-in gh: `priv` is whether the repository is private, `starred` the starred call's answer (204, 404 or an error's words). */
function standIn(dir, { priv = 'false', starred = '204', repoFails = '' } = {}) {
  const file = path.join(dir, `gh-${priv}-${starred}-${repoFails ? 'x' : ''}`);
  const asked = path.join(dir, 'asked.log');
  fs.writeFileSync(file, `#!${process.execPath}
const a = process.argv.slice(2);
require('fs').appendFileSync(${JSON.stringify(asked)}, a.join(' ') + '\\n');
if (a[1].startsWith('repos/')) {
  if (${JSON.stringify(repoFails)}) { process.stderr.write(${JSON.stringify(repoFails)}); process.exit(1); }
  console.log(${JSON.stringify(sourceAnswer(priv === 'true' ? 'private' : 'public'))});
} else if (${JSON.stringify(starred)} === '204') process.exit(0);
else if (${JSON.stringify(starred)} === '404') { console.log('{"message":"Not Found"}'); process.stderr.write('gh: Not Found (HTTP 404)'); process.exit(1); }
else { process.stderr.write(${JSON.stringify(starred)}); process.exit(1); }
`, { mode: 0o755 });
  return { gh: file, asked: () => fs.readFileSync(asked, 'utf8').trim().split('\n') };
}

const withDir = async (fn) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-star-'));
  try {
    await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

// protects: the star's four states from gh, read-only, on the system's own repository
test('#1540 star-source on a stand-in gh: private, starred on 204, none on 404, unknown with its words', () => withDir(async (dir) => {
  const priv = standIn(dir, { priv: 'true' });
  assert.deepEqual([(await readStar({ gh: priv.gh })).state, priv.asked()], ['private', [`api repos/${PUBLIC_SOURCE}`]], 'a private repository asks nothing more');
  const yes = standIn(dir, { starred: '204' });
  const r = await readStar({ gh: yes.gh });
  assert.deepEqual([r.state, r.error, r.repo], ['starred', null, PUBLIC_SOURCE]);
  assert.ok(yes.asked().includes(`api /user/starred/${PUBLIC_SOURCE}`), 'a GET of the star, never a PUT');
  assert.ok(!yes.asked().some((l) => /-X|--method|PUT|DELETE/.test(l)), 'gh is only asked to read');
  assert.equal((await readStar({ gh: standIn(dir, { starred: '404' }).gh })).state, 'none');
  const broke = await readStar({ gh: standIn(dir, { starred: 'gh: Bad credentials (HTTP 401)' }).gh });
  assert.deepEqual([broke.state, broke.error], ['unknown', 'gh: Bad credentials (HTTP 401)']);
  const gone = await readStar({ gh: standIn(dir, { repoFails: 'gh: Could not resolve to a Repository (HTTP 404)' }).gh });
  assert.deepEqual([gone.state, gone.error], ['unknown', 'gh: Could not resolve to a Repository (HTTP 404)'], "the repository's own 404 is not a missing star");
  assert.equal((await readStar({ gh: path.join(dir, 'no-gh') })).state, 'unknown', 'no gh at all');
}));

// protects: gh is asked at most once a day through the one cache (#1654); Refresh all (force) reads again at once
test('#1540 star-source reads at most once a day, and again on Refresh all', () => withDir(async (dir) => {
  const s = standIn(dir);
  let t = 0;
  const src = starSource({ gh: s.gh, now: () => t, file: path.join(dir, 'star.json') });
  const [a, b] = await Promise.all([src.read(), src.read()]);
  assert.equal(a, b, 'one read at a time');
  t = STAR_EVERY_MS - 1;
  await src.read();
  assert.equal(s.asked().length, 2, 'the repository and the star, once');
  t = STAR_EVERY_MS;
  await src.read();
  assert.equal(s.asked().length, 4, 'a day on');
  await src.read(true);
  assert.equal(s.asked().length, 6, 'Refresh all');
  assert.equal(STAR_EVERY_MS, 86_400_000);
}));

const withHealth = (raw, severity) => ({ ...raw, calls: { ...raw.calls, health: { ok: true, data: { findings: [{ id: 'f', signal: 's', severity, what: 'x' }], checked: [] } } } });

// protects: the record's star reaches the page's views, with red health beside it
test('#1540 the record carries star, and the views hand it to the page', () => {
  assert.deepEqual(allViews(RAW).star, { state: 'none', error: null, read_at: '2026-11-17T11:58:30.000Z', repo: 'omicron-soft/rational-trains', url: 'https://github.com/omicron-soft/rational-trains', red: false });
  assert.equal(allViews(withHealth(RAW, 'red')).star.red, true);
  assert.equal(allViews(withHealth(RAW, 'amber')).star.red, false, 'amber is not red');
  const before = allViews({ ...RAW, star: undefined }).star;
  assert.deepEqual([before.state, before.error, starPill(before, false)], ['unknown', 'not read yet', null], 'a record from before the star: no pill');
});

// protects: hidden while private, unread or red; Star with no Hide on none; Starred with Hide; Hide for good
test('#1540 the pill: hidden on private, unknown and red; Star on GitHub on none; Starred on starred; Hide removes it', () => {
  const v = (state, more = {}) => starView({ ...RAW, star: { ...RAW.star, state }, ...more });
  assert.equal(starPill(v('private'), false), null);
  assert.equal(starPill(v('unknown'), false), null);
  assert.equal(starPill(starView(withHealth({ ...RAW, star: { ...RAW.star, state: 'none' } }, 'red')), false), null, 'never on red');
  assert.equal(starPill(starView(withHealth({ ...RAW, star: { ...RAW.star, state: 'starred' } }, 'red')), false), null);
  assert.equal(starPill(v('none'), false), 'star');
  assert.equal(starPill(v('starred'), false), 'starred');
  assert.equal(starPill(v('starred'), true), null, 'hidden for good');
  assert.equal(starPill(null, false), null);
  assert.equal(STAR_HIDDEN_KEY, 'rt-factory-center-star-hidden', "one key for every project the hub shows, never a project's own");
});

// protects: the page draws the pill before the split Refresh, a link to GitHub, Hide only on Starred, its key the hub's one
test('#1540 the page: the pill before Refresh, a new-tab link, Hide on Starred alone, "⭐ Star" at 900 px', () => {
  assert.match(page, /<span id="tabStar"><\/span><span class="splitbtn">/);
  assert.match(page, /import \{ STAR_HIDDEN_KEY, starPill \} from '\.\/core\/star\.mjs';/);
  const draw = page.slice(page.indexOf('function renderStar()'), page.indexOf("$('#tabStar').addEventListener"));
  const [star, starred] = draw.split(": pill === 'starred'");
  assert.match(star, /<a class="star" href="\$\{url\}" target="_blank" rel="noopener"/);
  assert.match(star, /Star on GitHub<\/span><span class="sl-short">Star<\/span>/);
  assert.doesNotMatch(star, /starhide/, 'no Hide before a star');
  assert.match(starred, /⭐ Starred<button class="starhide" id="starHide"/);
  assert.match(page, /LS\?\.setItem\(STAR_HIDDEN_KEY, '1'\)/);
  assert.match(page, /@media \(max-width:900px\)\{ a\.star \.sl-long\{display:none\} a\.star \.sl-short\{display:inline\} \}/);
  assert.doesNotMatch(page, /user\/starred/, 'the page asks GitHub nothing');
});

/** A product holding its own copy, its snapshot fresh, and a gh that answers the star only once `open` exists. */
function slowStarProduct(dir) {
  const product = path.join(dir, 'product');
  fs.mkdirSync(path.join(product, '.git'), { recursive: true });
  for (const part of ['lib', 'quality', 'train', path.join('cloud-reviewer', 'lib'), 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(ROOT, part), path.join(product, 'rational-trains', part), { recursive: true });
  const state = path.join(dir, 'home', '.rational-trains');
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, 'snapshot.json'), JSON.stringify({ schema: 2, at: new Date().toISOString(), by: 'reader', deployment: null, repo: 'example-org/example-product', status: RAW.calls.status.data.status }));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const open = path.join(dir, 'open');
  fs.writeFileSync(path.join(bin, 'gh'), `#!${process.execPath}
const fs = require('fs');
const t0 = Date.now();
const wait = () => (fs.existsSync(${JSON.stringify(open)}) || Date.now() - t0 > 60000 ? answer() : setTimeout(wait, 100));
const answer = () => (process.argv[3].startsWith('repos/') ? console.log(${JSON.stringify(sourceAnswer('public'))}) : process.exit(0));
wait();
`, { mode: 0o755 });
  return { product, home: path.join(dir, 'home'), bin, open };
}

// protects: a gh that hangs never holds the refresh; its answer is published when it lands (round 1, S1/S2)
test('#1540 the server publishes its views while the star read hangs, then the star when it lands', { timeout: 90_000 }, () => withDir(async (dir) => {
  const p = slowStarProduct(dir);
  const child = spawn(process.execPath, [path.join(p.product, 'rational-trains', 'train', 'ops', 'server.mjs'), '--product', p.product, '--port', '0'], { env: { ...process.env, HOME: p.home, RT_GCP_PROJECT: 'none', RT_TODO_LIST: '', PATH: `${p.bin}${path.delimiter}${process.env.PATH}` }, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const at = await new Promise((resolve, reject) => {
      let out = '';
      child.stdout.on('data', (d) => {
        out += d;
        const m = /Factory Center on (http:\/\/127\.0\.0\.1:\d+\/)/.exec(out);
        if (m) resolve(m[1]);
      });
      child.on('exit', (code) => reject(new Error(`exited ${code}: ${out}`)));
    });
    const viewWhen = async (ok) => {
      for (let i = 0; i < 300; i += 1) {
        const r = await fetch(`${at}view.json`);
        const v = r.status === 200 ? await r.json() : null;
        if (v && ok(v.views)) return v.views;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return assert.fail('the view never came');
    };
    const first = await viewWhen((v) => v.line.running.length > 0);
    assert.deepEqual([first.star.state, first.star.error], ['unknown', 'not read yet'], 'the views are out while gh still hangs');
    fs.writeFileSync(p.open, '');
    assert.equal((await viewWhen((v) => v.star.state !== 'unknown')).star.state, 'starred');
  } finally {
    child.kill();
  }
}));
