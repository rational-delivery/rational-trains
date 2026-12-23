// #2541: the upgrade screen and the update's summary say only what to do, by the reviewed hop notes a system release is held to.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { formatRecord } from '../copy-integrity.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { activationStop, components, partsBehind } from '../../train/ops/core/components.mjs';
import { CATCH_UP, catchUpStep, pollsOn, readAfter, upgradeOf } from '../../train/ops/core/upgrade.mjs';
import { writeSystemRelease } from '../../train/train-release.mjs';
import { cumulativeChanges, hopOf, notesOn } from '../../train/update-changes.mjs';
import { update } from '../../train/update.mjs';

const SYSTEM = 'example-owner/example-system';
const CHANGELOG = fs.readFileSync(path.join(systemRoot(), 'CHANGELOG.md'), 'utf8');
const PAGE = fs.readFileSync(path.join(systemRoot(), 'train/ops/index.html'), 'utf8');
const ANCHOR = '<!-- new entries go directly below this line -->\n';
const UNNOTED = '- **A line nobody reviewed** (#9999): run `x` by hand.';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upgrade-words-2541-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

/** @param {string} from @param {string} to @param {string} [text] */
const standOf = (from, to, text = CHANGELOG) => /** @type {any} */ ({ copy: { state: 'copy', version: from, source: SYSTEM, commit: 'c' }, source: SYSTEM, from, to, latest: to, current: false, down: false, changes: cumulativeChanges(text, from, to), releases: [from, to] });
/** @param {boolean} cloud */
const ctx = (cloud) => ({ system: 'rational-trains/', cloud });
/** @param {any} hop @param {object} [o] */
const screen = (hop, o = {}) => upgradeOf({ hop, catchUp: catchUpStep('cd /p && node x --to 0.8.7', hop.to, true), dir: '/p', ...o });

// protects: [2541-21e292] a developer's Breaking line shown as a task with nothing to press, waiting for good
test('[2541-21e292] a Breaking line no note classifies is news, marked breaking, never a step', () => {
  const hop = hopOf(standOf('0.8.6', '0.8.7'), ctx(true), { notes: [] });
  assert.deepEqual(hop.you.map((s) => s.id), ['update']);
  assert.deepEqual(hop.new.slice(0, 3).map((n) => [n.breaking, n.text.slice(0, 30)]), [[true, "The conductor's answer to the "], [true, 'A reply has its own file and j'], [true, 'The journal changes']]);
  assert.match(PAGE, /<li>\$\{x\.breaking \? '<b>Breaking:<\/b> ' : ''\}\$\{upText\(x\.text, U\.source\)\}<\/li>/, 'the page marks it');
});

// protects: [2541-b74dfd] the owner's 0.8.6 → 0.8.7 screen listing more than what is left to press
test('[2541-b74dfd] over 0.8.7 the screen asks for the update, the journal\'s two buttons on BigQuery, and the catch-up, nothing else', () => {
  const rows = (/** @type {boolean} */ cloud) => screen(hopOf(standOf('0.8.6', '0.8.7'), ctx(cloud)))?.you ?? [];
  assert.deepEqual(rows(true).map((s) => s.id), ['update', 'journal-tables', 'journal-views', CATCH_UP]);
  assert.ok(rows(true).every((s) => s.button && s.command));
  assert.deepEqual(rows(false).map((s) => s.id), ['update', CATCH_UP], 'SQLite');
});

/** A system release of one breaking note over 0.8.8, in memory. @param {string} note @param {any[]} [hopNotes] */
function released(note, hopNotes) {
  const files = /** @type {Record<string, string>} */ ({ VERSION: '0.8.8\n', 'plugin.json': '{\n  "version": "0.8.8"\n}\n', 'CHANGELOG.md': `# Changelog\n\n${ANCHOR}\n## 0.8.8 — 2026-12-21\n\n- before\n`, '7.md': note });
  const readFile = (/** @type {string} */ f) => {
    if (path.basename(f) in files) return files[path.basename(f)];
    throw new Error(`no ${f}`);
  };
  return writeSystemRelease(/** @type {any} */ ({ dryRun: true, bump: 'hotfix', copy: false, listDir: () => ['7.md'], today: () => '2026-12-22', log: () => {}, readFile }), hopNotes);
}

// protects: [2541-ff6786] a release that drops a person's step into the news with nobody told
test('[2541-ff6786] a system release whose Breaking lines have no hop note for its version is refused, each line named; with the notes it passes', () => {
  const note = '**Change:** breaking\n\n- **A setting renamed** (#7): add\n  the new one.\n\n- **A table added** (#7).\n';
  const own = (/** @type {string} */ version, /** @type {string} */ match) => ({ version, match, id: match, kind: 'new' });
  assert.throws(() => released(note), (error) => {
    assert.match(String(error), /^Error: 2 Breaking line\(s\) of 0\.8\.8\.1 have no entry in HOP_NOTES \(.*train\/update-changes\.mjs\).*: A setting renamed \(#7\); A table added \(#7\)\. Add \{ version: '0\.8\.8\.1'/);
    assert.doesNotMatch(String(error), /\n/, 'one line: the tool prints the first alone');
    return true;
  });
  assert.throws(() => released(note, [own('0.8.8', 'A setting renamed'), own('0.8.8.1', 'A table added')]), /1 Breaking line\(s\) of 0\.8\.8\.1 .*: A setting renamed \(#7\)\. /, "another version's note is not this one's");
  const passed = released(note, [own('0.8.8.1', 'A setting renamed'), own('0.8.8.1', 'A table added')]);
  assert.deepEqual([passed?.version, cumulativeChanges(String(passed?.entry), '0.8.8', '0.8.8.1').breaking.length], ['0.8.8.1', 2], 'a blank line between two bullets keeps both in the Breaking group');
  assert.equal(released('**Change:** fix\n\n- **A fix** (#7).\n')?.version, '0.8.8.1', 'no Breaking line, nothing asked');
  assert.deepEqual(notesOn({ version: '0.8.8.1', line: '- **A table added**' }, /** @type {any} */ ([own('0.8.8.10', 'A table'), own('0.8.8.1', 'A table')])).map((n) => n.version), ['0.8.8.1']);
});

// protects: [2541-c300de] a row that describes a result and leaves the person to guess what to press
test('[2541-c300de] every row under What you need to do reads as an instruction; the catch-up is Finish update and says this page restarts', () => {
  const activation = activationStop({ failed: { version: '0.8.7', sha: 'b'.repeat(40), step: 'check', why: '❌ the skills: node rational-trains/lib/skills.mjs --sync writes them; ❌ the disk is full' } });
  const R = (/** @type {string} */ name, /** @type {string | null} */ version) => ({ name, label: `the ${name}`, version, applies: true });
  const parts = partsBehind(components([R('copy', '0.8.7'), R('hub', '0.8.6'), R('mcp', '0.8.6'), R('plugin', '0.8.6'), { ...R('checkout', null), why: 'no VERSION' }]).list);
  const rows = screen(hopOf(standOf('0.8.6', '0.8.7'), ctx(true)), { activation, parts })?.you ?? [];
  assert.equal(rows.length, 9);
  for (const { text } of rows) assert.match(text, /^(Update|Run|Do|Bring|Check|Press|Once .*, run this|After .*, press) /, text);
  assert.match(rows[0].text, /^Run the command, then the next tick tries the activation again: the skills: /);
  const finish = rows.find((s) => s.id === CATCH_UP);
  assert.equal(finish?.label, 'Finish update');
  assert.match(String(finish?.text), /^After the pull request merges, press Finish update: .*; this page restarts$/);
  assert.match(catchUpStep('', '0.8.7').text, /^Press Finish update: /, 'no pull request left to merge');
});

// protects: [2541-f0cb02] a refused step reading running… until the page is reloaded, after one slow answer ended the poll
test('[2541-f0cb02] the poll goes on through an answer that failed or timed out while a row reads running, and stops once a read shows the step ended', () => {
  const hop = hopOf(standOf('0.8.6', '0.8.7'), ctx(false));
  const run = (/** @type {'running' | 'refused'} */ state) => ({ update: { to: '0.8.7', state, why: state === 'refused' ? 'something runs' : null, at: 'x' } });
  const shown = (/** @type {any} */ read) => screen(read.hop, { runs: read.runs })?.you[0].state;
  let read = readAfter(null, { hop, unread: null, runs: run('running'), running: 'update' });
  assert.deepEqual([shown(read), pollsOn(read)], ['running', true]);
  for (const unread of ['its server did not answer (timeout)', 'its server answered HTTP 502']) {
    read = readAfter(read, { unread });
    assert.deepEqual([shown(read), pollsOn(read), read.unread], ['running', true, unread]);
  }
  read = readAfter(read, { hop, unread: null, runs: run('refused'), running: null });
  assert.deepEqual([shown(read), pollsOn(read), read.unread], ['refused', false, null]);
  const bare = readAfter(readAfter(null, { hop: null, unread: 'gh: HTTP 503', runs: { [CATCH_UP]: { to: null, state: 'running', why: null, at: 'x' } }, running: CATCH_UP }), { unread: 'x' });
  assert.equal(pollsOn(bare), true, 'the catch-up running with no hop read');
  assert.equal(pollsOn(readAfter(null, { unread: 'x' })), false);
  assert.match(PAGE, /clearTimeout\(UPGRADE\.timer\);\n {2}if \(pollsOn\(UPGRADE\.read\)\) UPGRADE\.timer = setTimeout\(\(\) => void readUpgrade\(\), 5000\);/, 'one timer, every 5 s');
});

/** update.mjs from 0.8.6 over 0.8.7 in a checkout with no origin, so it says where it stands and its summary, and changes nothing. @param {string} project */
async function updated(project) {
  const root = fs.mkdtempSync(path.join(dir, 'product-'));
  fs.mkdirSync(path.join(root, 'rational-trains'));
  fs.writeFileSync(path.join(root, 'rational-trains/VERSION'), '0.8.6\n');
  fs.writeFileSync(path.join(root, 'rational-trains.copy'), formatRecord({ source: SYSTEM, commit: 'c0ffee0', files: new Map([['rational-trains/VERSION', 'a'.repeat(64)]]) }));
  fs.writeFileSync(path.join(root, 'rational-trains.product.conf'), `RT_GCP_PROJECT=${project}\n`);
  const text = CHANGELOG.replace(/(## 0\.8\.7 — .*\n\nBreaking:\n\n)/, `$1${UNNOTED}\n`);
  const gh = (/** @type {string[]} */ args) => (args.some((a) => a.includes('matching-refs')) ? 'refs/tags/v0.8.6\nrefs/tags/v0.8.7' : text);
  /** @type {string[]} */
  const out = [];
  await update({ root, gh, run: () => ({ status: 1, stdout: '', stderr: '' }), env: { PATH: process.env.PATH, HOME: root }, home: root, deployment: null, log: (l) => out.push(...l.split('\n')) });
  /** @param {string} head @param {string} next */
  const under = (head, next) => out.slice(out.lastIndexOf(head) + 1, out.lastIndexOf(next));
  return { out, actions: under('What needs your action:', 'What changed (breaking, oldest first):'), changed: under('What changed (breaking, oldest first):', 'What it did:') };
}

// protects: [2541-0bb239] the terminal asking for three steps where the screen, and the deployment, have none
test('[2541-0bb239] update.mjs over 0.8.7 lists no action on SQLite, the journal\'s steps on BigQuery, and a Breaking line with no note under What changed', async () => {
  const local = await updated('none');
  assert.deepEqual(local.actions, ['  none'], local.out.join('\n'));
  assert.equal(local.changed.length, 4);
  assert.equal(local.changed[0], '  0.8.7 A line nobody reviewed (#9999)');
  assert.equal(local.out[local.out.indexOf('Needs your action first') + 1], '  none', 'where it stands says the same');
  const cloud = await updated('example-project');
  assert.deepEqual(cloud.actions.map((l) => l.split(': ').at(-1)), ['bash rational-trains/quality/setup.sh --tables', 'bash rational-trains/quality/setup.sh --views']);
  assert.ok(cloud.changed.includes('  0.8.7 A line nobody reviewed (#9999)') && !cloud.changed.some((l) => l.includes('The journal changes')));
});
