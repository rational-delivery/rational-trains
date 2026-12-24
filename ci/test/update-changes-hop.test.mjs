import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { changesBetween, compareVersions } from '../copy-refresh.mjs';
import { formatRecord } from '../copy-integrity.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { fragmentOrder, systemEntry } from '../../train/train-release.mjs';
import { cloudOf, cumulativeChanges, HOP_HANDLERS, HOP_NOTES, hopLines, hopOf, NEW_CAP, notesOn, shortOf, whereItStands } from '../../train/update-changes.mjs';

const TOOL = path.join(systemRoot(), 'train/update-changes.mjs');
const SYSTEM = 'example-owner/example-system';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-changes-hop-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const CHANGELOG = [
  '# Changelog',
  '',
  '## 0.4.0 — 2026-11-04',
  '',
  'Breaking:',
  '',
  '- **The tables step runs itself now** (#14): the activation adds them.',
  '- **The old flag is gone again** (#15): `--old` is refused.',
  '',
  '- **A new report** (#16).',
  '',
  '## 0.3.0 — 2026-11-03',
  '',
  'Breaking:',
  '',
  '- **A new table** (#11): run `setup.sh --tables` by hand.',
  '- **An old flag** (#12): pass `--old` to keep the old order.',
  '- **Read the new rule** (#13): it changes how a lane waits.',
  '',
  '- **A faster queue** (#10).',
  '',
  '## 0.2.0 — 2026-11-02',
  '',
  '- **A hidden fix in a release never published** (#9).',
  '',
  '## 0.1.0 — 2026-11-01',
  '',
  '- **First** (#1).',
  '',
].join('\n');

/** @type {import('../../train/update-changes.mjs').HopNote[]} */
const NOTES = [
  { version: '0.3.0', match: 'A new table', id: 'tables', kind: 'you', handler: 'journal-tables', text: 'Add the new table' },
  { version: '0.3.0', match: 'An old flag', id: 'old-flag', kind: 'you', text: 'Pass --old' },
  { version: '0.4.0', match: 'The tables step runs itself', id: 'tables', kind: 'system', text: 'The activation adds the new table' },
  { version: '0.4.0', match: 'The old flag is gone again', id: 'old-flag-gone', kind: 'new', removes: ['old-flag'] },
];

let products = 0;
const product = (version) => {
  const root = path.join(dir, `product-${++products}`);
  fs.mkdirSync(path.join(root, 'rational-trains/lib'), { recursive: true });
  fs.writeFileSync(path.join(root, 'rational-trains/lib/a.mjs'), 'export {};\n');
  fs.writeFileSync(path.join(root, 'rational-trains/VERSION'), `${version}\n`);
  fs.writeFileSync(path.join(root, 'rational-trains.copy'), formatRecord({ source: SYSTEM, commit: 'c0ffee0', files: new Map([['rational-trains/lib/a.mjs', 'a'.repeat(64)]]) }));
  return root;
};

const TAGS = ['v0.1.0', 'v0.3.0', 'v0.4.0'];
const gh = (args) => {
  const url = args.find((a) => a.startsWith('repos/'));
  if (url === `repos/${SYSTEM}/git/matching-refs/tags/v`) return TAGS.map((t) => `refs/tags/${t}`).join('\n');
  if (url === `repos/${SYSTEM}/contents/CHANGELOG.md?ref=v0.4.0`) return CHANGELOG;
  throw new Error(`gh api: HTTP 404 (${url})`);
};

const fakeGh = () => {
  const bin = fs.mkdtempSync(path.join(dir, 'bin-'));
  const answers = path.join(bin, 'changelog.md');
  fs.writeFileSync(answers, CHANGELOG);
  fs.writeFileSync(
    path.join(bin, 'gh'),
    `#!/usr/bin/env node\nconst a = process.argv.slice(2).join(' ');\nif (a.includes('matching-refs')) console.log(${JSON.stringify(TAGS.map((t) => `refs/tags/${t}`).join('\n'))});\nelse if (a.includes('contents/CHANGELOG.md?ref=v0.4.0')) process.stdout.write(require('fs').readFileSync(${JSON.stringify(answers)}, 'utf8'));\nelse { console.error('HTTP 404 ' + a); process.exit(1); }\n`,
    { mode: 0o755 },
  );
  return { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, RT_GCP_PROJECT: 'none' };
};

const run = (args) => spawnSync(process.execPath, [TOOL, ...args], { encoding: 'utf8', env: fakeGh() });

test('[2208-9f82b3] --hop --json over a hop of 3 releases returns one merged list with you, system and new', () => {
  const r = run(['--root', product('0.1.0'), '--hop', '--json']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const hop = JSON.parse(r.stdout);
  assert.deepEqual([hop.from, hop.to, hop.source, hop.current], ['0.1.0', '0.4.0', SYSTEM, false]);
  assert.deepEqual(Object.keys(hop).filter((k) => ['you', 'system', 'new'].includes(k)), ['you', 'system', 'new']);
  assert.deepEqual(hop.you[0], { id: 'update', text: 'Update the copy to v0.4.0: run this first; it opens one pull request, which your queue releases', command: 'node rational-trains/train/update.mjs --to v0.4.0', button: true, argv: ['node', 'rational-trains/train/update.mjs', '--to', 'v0.4.0'] });
  assert.equal(hop.you.length, 1, 'a breaking line no note classifies is never a step');
  assert.match(hop.system[0].text, /activates v0\.4\.0/);
  assert.deepEqual(
    hop.new.map((n) => `${n.breaking ? 'breaking: ' : ''}${n.text}`),
    ['breaking: A new table (#11)', 'breaking: An old flag (#12)', 'breaking: Read the new rule (#13)', 'breaking: The tables step runs itself now (#14)', 'breaking: The old flag is gone again (#15)', 'A hidden fix in a release never published (#9)', 'A faster queue (#10)', 'A new report (#16)'],
    'one list, no section per release',
  );
  assert.equal(r.stdout.match(/"new": \[/g)?.length, 1);
  const text = run(['--root', product('0.1.0'), '--hop']);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /^ {2}- Breaking: Read the new rule \(#13\)$/m);
  assert.deepEqual(text.stdout.split('\n').filter((l) => !l.startsWith(' ')), ['0.1.0 → 0.4.0 (example-owner/example-system)', 'What you need to do', 'What the system does itself', "What's new", '']);
  assert.equal(run(['--json']).status, 2, '--json reads only with --hop');
});

test('[2208-4d5ba5] a change added and then removed inside the hop is left out, and a step a later release automates moves to system', () => {
  const stand = whereItStands({ root: product('0.1.0'), gh, back: false });
  const hop = hopOf(stand, { system: 'rational-trains/', cloud: true }, { notes: NOTES });
  const all = JSON.stringify(hop);
  assert.doesNotMatch(all, /old-flag|Pass --old|The old flag is gone again/, 'added in 0.3.0, removed in 0.4.0: neither shows');
  assert.ok(!hop.you.some((s) => s.id === 'tables'), 'no longer a step for you');
  assert.deepEqual(hop.system.find((s) => s.id === 'tables'), { id: 'tables', text: 'The activation adds the new table' });
  assert.ok(hop.new.some((n) => n.breaking && /Read the new rule/.test(n.text)), 'an unclassified breaking line stays visible, as news');
  const before = hopOf(whereItStands({ root: product('0.3.0'), gh, back: false }), { system: 'rational-trains/', cloud: true }, { notes: NOTES });
  assert.ok(
    before.new.some((n) => n.id === 'old-flag-gone'),
    'from 0.3.0 the removal is news: the flag it removes is outside the hop',
  );
  const manual = hopOf({ ...stand, to: '0.3.0', changes: cumulativeChanges(CHANGELOG, '0.1.0', '0.3.0') }, { system: '', cloud: true }, { notes: NOTES });
  assert.deepEqual(manual.you.find((s) => s.id === 'tables'), { id: 'tables', text: 'Add the new table', command: 'bash quality/setup.sh --tables', button: true, argv: ['bash', 'quality/setup.sh', '--tables'] });
  assert.ok(!hopOf({ ...stand, to: '0.3.0', changes: cumulativeChanges(CHANGELOG, '0.1.0', '0.3.0') }, { system: '', cloud: false }, { notes: NOTES.map((n) => ({ ...n, applies: ['cloud'] })) }).you.some((s) => s.id === 'tables'), 'a BigQuery step leaves a SQLite deployment out');
  const replaced = hopOf(stand, { system: '', cloud: true }, { notes: [NOTES[1], { version: '0.4.0', match: 'The old flag is gone', id: 'new-flag', kind: 'you', text: 'Pass --new', replaces: ['old-flag'] }] });
  assert.deepEqual(
    replaced.you.filter((s) => !s.id.startsWith('changelog:') && s.id !== 'update').map((s) => s.text),
    ['Pass --new'],
    'a replaced step gives way to its replacement',
  );
});

test('[2208-f8be81] a release the source did not publish is never named as a target, while its changes count', () => {
  const r = run(['--root', product('0.1.0'), '--hop', '--json']);
  const hop = JSON.parse(r.stdout);
  assert.deepEqual([hop.releases, hop.unpublished], [['0.3.0', '0.4.0'], 1]);
  assert.doesNotMatch(r.stdout, /0\.2\.0/, 'v0.2.0 named nowhere');
  assert.ok(hop.new.some((n) => /never published/.test(n.text)), 'its change still counts');
  const refused = run(['--root', product('0.1.0'), '--hop', '--json', '--to', 'v0.2.0']);
  assert.equal(refused.status, 2, refused.stdout + refused.stderr);
  assert.match(refused.stderr, /^update-changes: v0\.2\.0 is no release example-owner\/example-system published, so nothing installs it: its releases after 0\.1\.0 are v0\.3\.0, v0\.4\.0$/m);
  const from = JSON.parse(run(['--root', product('0.1.0'), '--hop', '--json', '--from', 'v0.3.0']).stdout);
  assert.deepEqual([from.from, from.releases, from.unpublished], ['0.3.0', ['0.4.0'], 0], '--from stands in for what is installed');
});

test('[2208-f7f379] a hop of many releases keeps new to about 15 lines plus "and N smaller changes"', () => {
  const versions = Array.from({ length: 30 }, (_, i) => `0.5.${i + 1}`);
  const many = ['# Changelog', '', ...versions.toReversed().flatMap((v, i) => [`## ${v} — 2026-11-05`, '', ...Array.from({ length: 12 }, (_, j) => `- **Change ${30 - i}.${j}** (#${1000 + j}).`), ''])].join('\n');
  const stand = { copy: { state: 'own', version: '0.5.0', read: 'x' }, source: SYSTEM, from: '0.5.0', to: '0.5.30', latest: '0.5.30', current: false, down: false, changes: cumulativeChanges(many, '0.5.0', '0.5.30'), releases: ['0.5.0', '0.5.30'] };
  const hop = hopOf(/** @type {any} */ (stand), { system: '', cloud: null });
  assert.equal(hop.new.length, NEW_CAP);
  assert.equal(hop.more, 30 * 12 - NEW_CAP);
  assert.deepEqual(hop.new.slice(0, 2).map((n) => n.text), ['Change 1.0 (#1000)', 'Change 2.0 (#1000)'], "each release's lead line first, oldest first");
  assert.deepEqual([hop.releases, hop.unpublished], [['0.5.30'], 29]);
  assert.deepEqual(hopLines(hop).at(-1), `  and ${hop.more} smaller changes: https://github.com/${SYSTEM}/blob/v0.5.30/CHANGELOG.md`);
  assert.equal(hopLines(hop).filter((l) => l.startsWith('  - ')).length, NEW_CAP + 1, 'the activation, then the capped news');
});

/** CHANGELOG.md with the entry its fragments would make at the version the newest notes name; null where no release is to come. @param {string} text */
function withPendingEntry(text) {
  const newest = String(changesBetween(text, '0.0.0', '9.9.9').at(-1)?.version);
  const next = String(HOP_NOTES.map((n) => n.version).toSorted(compareVersions).at(-1));
  const folder = path.join(systemRoot(), 'changelog.d');
  const notes = fragmentOrder(fs.readdirSync(folder), []).map((f) => fs.readFileSync(path.join(folder, f), 'utf8'));
  return notes.length && compareVersions(next, newest) > 0 ? text.replace(/^## /m, () => `${systemEntry(next, '2026-12-23', notes)}\n## `) : null;
}

// protects: [2655-f7d988] [2541-fac496] #2208 a breaking line since 0.8.0 with no reviewed note, a note that no longer meets its line, or one naming a step no handler runs
test('every hop note meets one line of its release in CHANGELOG.md, every breaking line since 0.8.0 has its notes, and the hop from 0.7.47 needs nothing unclassified', () => {
  const released = fs.readFileSync(path.join(systemRoot(), 'CHANGELOG.md'), 'utf8');
  for (const text of [released, withPendingEntry(released)]) if (text) hopNotesHold(text);
});

/** @param {string} text */
function hopNotesHold(text) {
  const entries = changesBetween(text, '0.0.0', '9.9.9');
  const newest = String(entries.at(-1)?.version);
  // A note of the release still to come meets its line at that release: its check, then this test over the entry it wrote.
  for (const n of HOP_NOTES.filter((x) => compareVersions(x.version, newest) <= 0)) {
    const lines = entries.filter((e) => e.version === n.version).flatMap((e) => [...e.breaking, ...e.rest]);
    assert.equal(lines.filter((l) => l.includes(n.match)).length, 1, `${n.version} ${n.match}`);
    assert.ok(!n.handler || n.handler in HOP_HANDLERS, n.handler);
  }
  for (const line of cumulativeChanges(text, '0.7.47', newest).breaking) {
    const on = notesOn(line);
    assert.ok(on.length, `${line.version} ${line.line}`);
    assert.equal(new Set(on.map((n) => n.id)).size, on.length, `one note per action: ${line.line}`);
  }
  for (const [version, match] of [['0.8.6', "The run's record names where it ran"], ['0.8.7', 'The journal changes']]) {
    assert.deepEqual(HOP_NOTES.filter((n) => n.version === version && n.match === match).map((n) => n.handler), ['journal-tables', 'journal-views'], `${version}: both steps of one line`);
  }
  // A released end: the next entry may add an action of its own.
  const to = '0.8.8';
  const changes = cumulativeChanges(text, '0.7.47', to);
  const stand = { copy: { state: 'copy', version: '0.7.47', source: SYSTEM, commit: 'c' }, source: SYSTEM, from: '0.7.47', to, latest: to, current: false, down: false, changes, releases: ['0.7.47', '0.8.1', to] };
  const hop = hopOf(/** @type {any} */ (stand), { system: 'rational-trains/', cloud: true });
  assert.deepEqual(
    hop.you.map((s) => s.id),
    ['update', 'journal-tables', 'journal-views'],
    "0.8.0's breaking lines and later all reviewed, the journal's steps once each",
  );
  assert.ok(hop.you.every((s) => s.button));
  const news = new Set(changes.breaking.flatMap((c) => notesOn(c)).filter((n) => n.kind === 'new').map((n) => n.id));
  assert.ok(news.size > NEW_CAP && news.has('autopilot-full-2373') && news.has('image-host-2168'));
  assert.deepEqual(new Set(hop.new.map((n) => n.id)), news, 'a breaking line is never cut into the rest, whatever the cap: its words may hold a step');
  assert.ok(hop.more > 0);
  const local = hopOf(/** @type {any} */ (stand), { system: 'rational-trains/', cloud: false });
  assert.deepEqual(local.you.map((s) => s.id), ['update'], 'a SQLite journal makes its tables and views itself');
  assert.equal(shortOf('- plain words: and more'), 'plain words:');
}

// protects: #2208 C1 an update command that drops the --source the hop was read from
test('the update step carries the --source the hop was read from, and only that one', () => {
  const given = JSON.parse(run(['--root', product('0.1.0'), '--hop', '--json', '--source', SYSTEM]).stdout);
  assert.equal(given.you[0].command, `node rational-trains/train/update.mjs --to v0.4.0 --source ${SYSTEM}`);
  assert.equal(JSON.parse(run(['--root', product('0.1.0'), '--hop', '--json']).stdout).you[0].command, 'node rational-trains/train/update.mjs --to v0.4.0');
});

// protects: #2208 C2 a hop for the system's own deployment that names a release its tick never activates; #2675 its journal's steps refused once a newer release is out
test("the system's own deployment hops only to what its tick activates, origin/main's release", () => {
  const changes = cumulativeChanges(CHANGELOG, '0.1.0', '0.3.0');
  const stand = { copy: { state: 'own', version: '0.1.0', read: 'x' }, source: SYSTEM, from: '0.1.0', to: '0.3.0', latest: '0.4.0', current: false, down: false, changes, releases: ['0.1.0', '0.3.0', '0.4.0'] };
  assert.throws(() => hopOf(/** @type {any} */ (stand), { system: '', cloud: null }), /activates origin\/main, v0\.4\.0, never another release: its hop ends there, not at v0\.3\.0/);
  const latest = hopOf(/** @type {any} */ ({ ...stand, to: '0.4.0', changes: cumulativeChanges(CHANGELOG, '0.1.0', '0.4.0') }), { system: '', cloud: null });
  assert.match(latest.system[0].text, /activates origin\/main, v0\.4\.0/);
  const there = hopOf(/** @type {any} */ ({ ...stand, copy: { ...stand.copy, version: '0.3.0' } }), { system: '', cloud: null });
  assert.deepEqual([there.from, there.to], ['0.1.0', '0.3.0'], 'one it runs already is read, whatever is newest');
});

// protects: #2208 C3 the journal's kind read from the runner's product file instead of the one under --root
test("the journal's kind is read from the product file under the root it is given", () => {
  const at = (value) => {
    const root = product('0.1.0');
    fs.writeFileSync(path.join(root, 'rational-trains.product.conf'), `RT_GCP_PROJECT=${value}\n`);
    return root;
  };
  const env = { PATH: process.env.PATH, HOME: fs.mkdtempSync(path.join(dir, 'home-')) };
  assert.equal(cloudOf(at('none'), env), false);
  assert.equal(cloudOf(at('example-project'), env), true);
});
