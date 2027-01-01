import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { FACTORY_REPO, PUBLIC_SOURCE } from '../../lib/system-root.mjs';
import { PRODUCT, world } from './fixtures/open-doors.mjs';

const w = await world();
after(() => fs.rmSync(w.dir, { recursive: true, force: true }));
const re = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const read = (/** @type {string} */ file) => fs.readFileSync(file, 'utf8');
const copyAt = (/** @type {string} */ rev) => w.git(w.root, 'show', `${rev}:rational-trains/VERSION`);
const onOrigin = () => w.git(w.root, 'ls-remote', 'origin', 'refs/heads/main');
const pull = () => w.git(w.root, 'pull', '-q', '--ff-only', 'origin', 'main');
const PUBLIC = re(PUBLIC_SOURCE);
let origin = '';
let remedy = '';

// protects: [1984-fef2e5] the opening's path broken between its cars, each car green alone
test('[1984-fef2e5] a factory release is exported to the public source, a fresh product installs from it, and updates and rolls back through its later releases', () => {
  w.release('0.8.0');
  w.fenced('v0.0.1');
  const red = w.publish('v0.0.1', true);
  assert.equal(red.dry, 1, red.text);
  assert.match(red.text, /^!! AGENTS\.md:\d+: taboo fixture$/m);

  const first = w.publish('v0.8.0');
  assert.deepEqual([first.dry, first.code], [0, 0], first.text);
  const overlay = read(path.join(w.factory, 'public/README.md'));
  assert.deepEqual(first.scanned, [overlay, overlay], "the scans read the tree after the overlays, the factory's README replaced");
  assert.match(first.text, /^published \(overlay\)\tREADME\.md\tpublic\/README\.md$/m);
  assert.match(first.text, /^left out\tci\/test\/fixtures\/taboo\/patterns\.json\t/m);
  assert.equal(w.git(w.target, 'show', 'v0.8.0:README.md'), overlay.trimEnd());
  assert.deepEqual(w.git(w.target, 'ls-tree', '-r', '--name-only', 'v0.8.0').split('\n').filter((f) => /^public\/|^ci\/test\//.test(f)), []);

  const laid = w.bootstrap('0.8.0');
  origin = laid.origin;
  assert.equal(laid.code, 0, laid.text);
  const commit = w.git(w.target, 'rev-parse', 'v0.8.0^{commit}');
  assert.match(laid.text, new RegExp(`^copy refresh: rational-trains/ \\(none\\) → 0\\.8\\.0 \\(${PUBLIC} v0\\.8\\.0 at ${commit.slice(0, 12)}, artifact sha256:[0-9a-f]{64}\\)`, 'm'));
  const set = w.setup('rational-trains/install-v0.8.0');
  assert.equal(set.status, 0, JSON.stringify(set.lines));

  for (const v of ['0.8.1', '0.9.0']) {
    w.release(v);
    const r = w.publish(`v${v}`);
    assert.deepEqual([r.dry, r.code], [0, 0], r.text);
  }
  assert.deepEqual(w.git(w.target, 'log', '--format=%s', 'main').split('\n'), ['Rational Trains 0.9.0', 'Rational Trains 0.8.1', 'Rational Trains 0.8.0']);

  const unmoved = onOrigin();
  const far = w.update(['--yes']);
  assert.equal(far.code, 2, far.text);
  assert.match(far.text, /refused: 0\.8\.0 → 0\.9\.0 is outside the releases 0\.9\.0 updates from \(any 0\.9 release, or 0\.8\.1, the last of 0\.8\); nothing was changed/);
  assert.equal(onOrigin(), unmoved);
  remedy = String(far.text.split('\n').find((l) => l.includes('reinstall, keeping the journal: ')));

  const up = w.update(['--to', 'v0.8.1', '--yes']);
  assert.equal(up.code, 0, up.text);
  for (const line of [new RegExp(`copy refresh: rational-trains/ 0\\.8\\.0 → 0\\.8\\.1 \\(${PUBLIC} v0\\.8\\.1 at [0-9a-f]{12}, artifact sha256:[0-9a-f]{64}\\)`), /^ {2}PR #1: merged$/m, /^ {2}the health check: passed after v0\.8\.1$/m, /What is left for you:\n {2}nothing\n/]) assert.match(up.text, line);
  pull();
  assert.equal(copyAt('HEAD'), '0.8.1');

  const check = w.update(['--check']);
  assert.equal(check.code, 0, check.text);
  assert.match(check.text, /^== Rational Trains update: 0\.8\.1 → 0\.9\.0$/m);
  assert.match(check.text, /^ {2}the trial: passed, then discarded \(--check\): nothing was changed$/m);

  const down = w.update(['--to', 'v0.8.0', '--yes']);
  assert.equal(down.code, 0, down.text);
  for (const line of [/^== Rational Trains update: 0\.8\.1 → 0\.8\.0 \(rollback\)$/m, /^ {2}the health check: passed after v0\.8\.0$/m, /What is left for you:\n {2}nothing\n/]) assert.match(down.text, line);
  pull();
  assert.equal(copyAt('HEAD'), '0.8.0');
});

// protects: [1984-611c44] an installation from the public source that reads, records or follows the factory's name
test('[1984-611c44] every source the product recorded or read names the public source, never the factory', () => {
  const factory = new RegExp(`${re(FACTORY_REPO)}(?![\\w.-])`);
  const recorded = {
    "the plugin folder's origin": origin,
    'the copy record on main': w.git(w.root, 'show', 'origin/main:rational-trains.copy').split('\n')[0],
    "the dispatcher's copy record": read(path.join(w.wt, 'rational-trains.copy')).split('\n')[0],
    'the plugin pinned on main': JSON.stringify(JSON.parse(w.git(w.root, 'show', 'origin/main:.claude/settings.json')).extraKnownMarketplaces),
    "the account's marketplaces": read(path.join(w.home, '.claude/plugins/known_marketplaces.json')),
    "the refused update's remedy": remedy,
  };
  for (const [what, text] of Object.entries(recorded)) assert.ok(text.includes(PUBLIC_SOURCE) && !factory.test(text), `${what}: ${text}`);
  const reads = w.calls().split('\n').filter((l) => /^gh release |^gh api .*\/(?:git\/matching-refs|commits\/refs\/tags|contents\/CHANGELOG\.md)\b|^claude plugin marketplace add /.test(l));
  assert.ok(reads.some((l) => l.startsWith('gh release download ')) && reads.some((l) => l.startsWith('claude ')), reads.join('\n'));
  assert.deepEqual([...new Set(reads.map((l) => /(?:--repo |repos\/|marketplace add )([\w.-]+\/[\w.-]+)/.exec(l)?.[1]))], [PUBLIC_SOURCE], 'every read of a release, a tag, a changelog or the marketplace');
  assert.ok(w.calls().includes(`gh pr create --repo ${PRODUCT} `), "the update's PRs are the product's own");
});

// protects: the go, Authority or the tripwire of a public installation not reading its owners from the product's own file
test("the installed copy's gates: an owner's go and Authority pass and another login's hold; a tripped car passes once the owner clears its step", () => {
  const g = w.gates();
  assert.deepEqual([g.owners, g.go, g.authority], [['example-owner'], [true, false], [true, false, false]]);
  assert.match(g.tripwire[0], /^held: the tripwire holds PR #3 of #7 for the owner \(RT_OWNERS: example-owner\): it changes a CI workflow \(\.github\/workflows\/ci\.yml\)\. Its step (\S+) is open/);
  assert.match(g.tripwire[1], /^passed: == tripwire: a CI workflow \(\.github\/workflows\/ci\.yml\); cleared by its step /);
});

// protects: the reinstall a refused update names, which a public installation could not run, or which loses the journal's identity
test('the reinstall a refused update names runs from the public source as printed, and keeps the journal and its identity rows', () => {
  const journal = path.join(w.home, '.rational-trains', 'journal.db');
  const identity = () => {
    const db = new DatabaseSync(journal, { readOnly: true });
    try {
      return db.prepare('SELECT key, value FROM journal_identity ORDER BY key').all();
    } finally {
      db.close();
    }
  };
  const kept = identity();
  assert.ok(kept.length, 'the update recorded its identity rows');
  const steps = w.follow(remedy);
  assert.equal(steps.length, 3, remedy);
  for (const s of steps) assert.equal(s.code, 0, s.text);
  assert.deepEqual(identity(), kept);
  assert.equal(w.git(w.root, 'rev-parse', '--abbrev-ref', 'HEAD'), 'rational-trains/install-v0.9.0');
  assert.deepEqual([copyAt('HEAD'), w.git(w.root, 'show', 'HEAD:rational-trains.copy').split('\n')[0]], ['0.9.0', `source ${PUBLIC_SOURCE}`]);
});
