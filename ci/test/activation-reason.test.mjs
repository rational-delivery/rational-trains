// protects: #2210 a failed activation's reason, word for word with its commands, in health, the page, the status line, the band and the pane
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { linksView, trainPane } from '../../hooks/train-pane.mjs';
import { hubView } from '../../hooks/ui-kit.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { activationStop, stripOf } from '../../train/ops/core/components.mjs';
import { allViews } from '../../train/ops/core/model.mjs';
import { build } from '../../train/snapshot.mjs';
import { healthOf, journalUnread, snapshotReads } from '../../train/status/health-view.mjs';
import { bandOf, barOf, linesOf } from '../../train/watch/trains-line.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = systemRoot();
const AT = '2026-12-08T10:00:00.000Z';
const NOW = new Date('2026-12-08T10:05:00.000Z');
const TABLES = "❌ the journal's tables carry repo: not yet on 1 of 36 tables: bash rational-trains/quality/setup.sh --tables (anyone may run it), before this deployment's first write";
const VIEWS = "❌ the views key by repository: not yet on 2 of 64 views: bash rational-trains/quality/setup.sh --views, which a named deployment runs while no table of its dataset holds a row with no repo (example-owner/example-system#201), before this deployment's first write";
const WHY = `${TABLES}; ${VIEWS}`;
const COMMANDS = ['bash rational-trains/quality/setup.sh --tables', 'bash rational-trains/quality/setup.sh --views'];
const FAILED_SHA = 'b'.repeat(40);
const record = (failed = { version: '0.8.1', sha: FAILED_SHA, step: 'check', why: WHY, at: AT }) => ({ version: '0.7.47', sha: 'a'.repeat(40), at: AT, caller: 'tick', ...(failed ? { failed } : {}) });
const versions = (sha = 'aaaaaaaa') => ({ rt: '0.8.1', main: { version: '0.8.1', sha: 'bbbbbbbb' }, dispatcher: { installed: true, version: '0.7.47', behind: 4, sha, movedAt: '2026-12-08T01:38:00.000Z', endedAt: null, minutes: [6, 26, 46] }, train: null });

/** The builder's snapshot of this deployment: these trains, this activation record and these versions. */
function snapshotOf({ trains = /** @type {any[]} */ ([]), activation = record(), v = versions() } = {}) {
  const rows = { trains: trains.map((t) => ({ train_issue: t.train, state: t.state, state_at: AT, kind: 'standard', short_name: 'Next', version: t.version, arrived_at: null })) };
  const status = { rows: { ...rows, cars: [], reviews: [], tests: [], costs: [], steps: [], gates: [], handbacks: [], inputs: [] }, error: null };
  const state = { by: /** @type {const} */ ('reader'), at: AT, repo: 'example-owner/example-product', deployment: 'example', rowsAt: AT, journalError: null, dispatcher: null, beats: {}, lanes: {}, versions: v, closeoutReviewers: null, inputs: null, inputsAt: null, status, inbox: { rows: [], at: AT, error: null }, productLabel: null, systemName: 'Example Trains', telemetry: null, activation: activationStop(activation), previous: null };
  return build(rows, state);
}

const QUIET = { now: NOW, clock: null, health: { from: '/s/health.json', value: null }, beats: { from: '/s', value: [] }, log: { from: '/l/dispatcher.log', value: '' }, paused: { from: '/s/p.json', value: null }, journal: { from: 'the SQLite journal' }, pull: { from: '/s', value: { record: null } }, schedule: { from: 'the crontab', value: { scripts: [], primary: '/p' } }, ...journalUnread('not read in this test') };
const versionFinding = (snap) => healthOf({ ...QUIET, ...snapshotReads(snap, '/s/snapshot.json', null) }).findings.find((f) => f.signal === 'version');

// protects: [2210-1b1586] health's version finding carries activation.json's `why` whole, each item and each command on its own line
test("[2210-1b1586] a failed activation's why reaches health's version finding word for word, each command on its own line", () => {
  const snap = snapshotOf();
  assert.deepEqual(snap.status.deployment.activation, { key: snap.status.deployment.activation.key, version: '0.8.1', sha: FAILED_SHA, step: 'check', at: AT, why: WHY, lines: [TABLES, VIEWS], commands: COMMANDS, train: null });
  const lines = versionFinding(snap).what.split('\n');
  assert.deepEqual(lines.slice(1), ['its activation of 0.8.1 failed at its step check:', TABLES, VIEWS, 'run:', ...COMMANDS], 'never shortened to FAILED');
  assert.match(lines[0], /^the dispatcher runs 0\.7\.47, 4 behind main's 0\.8\.1 @bbbbbbbb: /);

  for (const [said, snapshot] of [
    ['a successful activation clears it', snapshotOf({ activation: record(null) })],
    ['a failure of the commit the dispatcher now runs is stale', snapshotOf({ v: versions('bbbbbbbb') })],
  ]) {
    assert.equal(snapshot.status.deployment.activation, undefined, said);
    assert.doesNotMatch(versionFinding(snapshot)?.what ?? '', /activation/, said);
  }
  assert.equal(activationStop({ failed: { why: 'git fetch failed (fatal: no route); nothing ran' } })?.commands.length, 0, 'prose names no command');
  const worded = "❌ the journal's pull schedule: not installed: node rational-trains/train/setup/wizard.mjs --only machine-install; ❌ the skills: node rational-trains/lib/skills.mjs --sync writes the overrides";
  assert.deepEqual(activationStop({ failed: { why: worded } })?.commands, ['node rational-trains/train/setup/wizard.mjs --only machine-install', 'node rational-trains/lib/skills.mjs --sync'], "a flag that takes a word keeps it; prose after another flag stays out");
  const current = snapshotOf({ v: { ...versions(), dispatcher: { ...versions().dispatcher, behind: 0 } } });
  assert.equal(current.status.deployment.activation, undefined, 'nothing left to activate: the dispatcher is on main');
});

/** A checkout whose env file names the snapshot's product, so the band reads it as this folder's. */
function checkout() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'activation-2210-'));
  fs.mkdirSync(path.join(dir, '.git'));
  fs.writeFileSync(path.join(dir, 'rational-trains.env'), 'RT_SYSTEM_NAME=Example Trains\n');
  return dir;
}

const E = new Proxy({}, { get: (_, type) => (props) => ({ type, props }) });
const words = (n) => (n == null || typeof n !== 'object' ? (n == null ? [] : [String(n)]) : Array.isArray(n) ? n.flatMap(words) : [...['text', 'label', 'source'].flatMap((k) => (n.props?.[k] != null ? [n.props[k]] : [])), ...words(n.props?.children)]);
const fixture = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/ops/raw.json'), 'utf8'));

/** The pane over the MCP's answer holding this snapshot's status. */
function paneOf(snap) {
  const raw = structuredClone(fixture);
  Object.assign(raw.calls.status.data.status, { deployment: snap.status.deployment, trains: snap.status.trains, waiting: [], dispatch: [], signal: null });
  for (const name of ['board', 'depot']) raw.calls[name] = { ok: false, error: 'not read in this test' };
  return words(trainPane({ plugin: { root: '/plugin' } }, E, { views: allViews(raw), cols: 120, now: Date.parse(raw.fetched_at), error: null, hub: hubView(), links: linksView(), unread: null })).join('\n');
}

// protects: [2210-c20c24] the stop shows in the status line, the band and the pane with no train and with a pending one, never a made-up number
test('[2210-c20c24] the status line, the band and the pane say the failed activation with no train and with a pending one, its train named only when there is one', (t) => {
  const folder = checkout();
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const alone = snapshotOf();
  const pending = snapshotOf({ trains: [{ train: 22, state: 'ready', version: '0.8.5' }] });
  assert.equal(pending.status.deployment.activation.train, 22, 'the pending train it holds back');

  assert.deepEqual(linesOf([alone], NOW).map((r) => [r.line, r.holds]), [['🚅 ❌ activation failed', true]], 'no train: no number');
  const [line] = linesOf([pending], NOW);
  assert.deepEqual([line.line, line.holds], [`🚅 #22 ${barOf(0, 'mark')} ❌ activation`, true], 'the pending train, its phrase cut to the budget');

  const band = bandOf(folder, [{ key: 'example', snap: alone }], NOW);
  assert.deepEqual([band.train, band.title, band.badge, band.where], [null, '🚅 Example Trains', { text: 'ACTIVATION FAILED', color: 'error' }, 'activation of 0.8.1 failed']);
  for (const said of [TABLES, VIEWS, ...COMMANDS.map((c) => `run: ${c}`)]) assert.ok(band.marks[0].tip.includes(said), said);
  const held = bandOf(folder, [{ key: 'example', snap: pending }], NOW);
  assert.deepEqual([held.train, held.title, held.badge.text], [22, '🚅 #22 Next', 'ACTIVATION FAILED']);

  const empty = paneOf(alone);
  assert.match(empty, /ACTIVATION FAILED/);
  assert.doesNotMatch(empty, /\bIDLE\b/);
  for (const said of ['The activation of 0.8.1 failed at its step check', TABLES, VIEWS, ...COMMANDS]) assert.ok(empty.split('\n').includes(said), said);
  const withTrain = paneOf(pending);
  assert.ok(withTrain.split('\n').includes('The activation of 0.8.1 failed at its step check: #22 runs on the release before'), withTrain);
  for (const said of [TABLES, VIEWS, ...COMMANDS]) assert.ok(withTrain.split('\n').includes(said), said);
  assert.doesNotMatch(paneOf(snapshotOf({ activation: record(null) })), /activation/i, 'cleared by a successful activation');
});

// protects: [2210-c20c24] the Factory Center's strip shows the reason whole and a Copy per command, and stays while the stop stands
test("[2210-c20c24] the page's strip shows the reason whole, a Copy per command, shown before any other strip and never dismissed for good", () => {
  const stop = activationStop(record());
  const s = stripOf({ gap: { running: '0.7.47', copy: '0.8.1', version: '0.8.1' }, since: 0, now: 1e9, hub: true, list: [], reference: '0.8.1', seen: () => true, activation: stop, dir: '/srv/p' });
  assert.deepEqual([s.key, s.lines, s.commands, s.stays, s.button], [`activation:${stop.key}`, [TABLES, VIEWS], COMMANDS.map((c) => `cd /srv/p && ${c}`), true, null], 'each command in the primary checkout (#2417)');
  const early = stripOf({ gap: null, since: null, now: 0, hub: true, list: [], reference: null, seen: () => false, activation: stop });
  assert.deepEqual([early?.key, early?.commands], [`activation:${stop.key}:no-folder`, []], 'no command to copy before the folder is read, and its own key, so the strip is drawn again once it is');
  assert.equal(stripOf({ gap: null, since: null, now: 0, hub: false, list: [], reference: null, seen: () => false, activation: null }), null);

  const page = fs.readFileSync(path.join(ROOT, 'train/ops/index.html'), 'utf8');
  const source = /const stopHtml = (\(s\) => `[^\n]+`);\n/.exec(page)?.[1];
  assert.ok(source, "the page's renderer of the stop");
  const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const html = new Function('esc', `return ${source}`)(esc)(s);
  for (const line of [TABLES, VIEWS]) assert.ok(html.includes(`<div>${esc(line)}</div>`), line);
  for (const c of s.commands) assert.ok(html.includes(`<code>${esc(c)}</code><button class="copy" data-copy="${esc(c)}"`), c);
  assert.equal(html.split('class="copy"').length - 1, COMMANDS.length, 'a Copy per command');
  assert.match(page, /renderStrip\(C, m\.activation\)/, 'the header hands the stop to the strip');
});

/** setup.sh in a copy, its config and bq made up: this deployment named, and the dataset holding rows with no repo. */
function setupRun(held) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-2210-'));
  fs.mkdirSync(path.join(dir, 'quality/schema'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'lib'));
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.copyFileSync(path.join(ROOT, 'quality/setup.sh'), path.join(dir, 'quality/setup.sh'));
  fs.writeFileSync(path.join(dir, 'quality/schema/probe_runs.json'), '[]\n');
  fs.writeFileSync(path.join(dir, 'lib/config.mjs'), "export const config = () => ({ deployment: 'second' });\nif (process.argv[2]) process.stdout.write(process.argv[2] === 'project' ? 'example-project' : 'example_dataset');\n");
  fs.writeFileSync(path.join(dir, 'bin/bq'), `#!/bin/sh\ncase "$*" in *query*) cat >/dev/null; echo '${held}';; esac\nexit 0\n`, { mode: 0o755 });
  const r = spawnSync('bash', [path.join(dir, 'quality/setup.sh'), '--views'], { encoding: 'utf8', env: { ...process.env, PATH: `${path.join(dir, 'bin')}:${process.env.PATH}` } });
  fs.rmSync(dir, { recursive: true, force: true });
  return r;
}

// protects: [2210-dcadf4] setup.sh --views, refusing on rows with no repo, names the backfill and where it runs
test("[2210-dcadf4] setup.sh --views's refusal on rows with no repo names the legacy repo backfill and that it runs from the first deployment", () => {
  const r = setupRun('held:probe_runs');
  assert.equal(r.status, 2, r.stdout + r.stderr);
  const out = r.stdout.split('\n');
  assert.match(out[0], /^FAIL {2}this deployment names itself \(RT_DEPLOYMENT=second\), and example-project:example_dataset holds rows with no repo \(in probe_runs\)/);
  assert.deepEqual(out.slice(1, 4).map((l) => l.trim()), [
    'the way out: give those rows their repo with the legacy repo backfill, run from the first deployment, whose rows they are (its checkout, RT_DEPLOYMENT unset):',
    'node rational-trains/quality/journal-install.mjs --tables',
    'then run bash rational-trains/quality/setup.sh --views here again',
  ]);
  const uncounted = setupRun('no answer');
  assert.equal(uncounted.status, 2);
  assert.doesNotMatch(uncounted.stdout, /journal-install/, 'a count that failed names --tables, not the backfill');
});
