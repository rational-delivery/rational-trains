// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { PRODUCT_FILE } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { build, rolesRow } from '../../train/snapshot.mjs';
import { healthOf, snapshotReads } from '../../train/status/health-view.mjs';
import { localFacts, machineOf } from '../../train/status/local-facts.mjs';
import { copySystem } from './fixtures/product.mjs';

const TRAIN = path.join(systemRoot(), 'train');
const CLEAN = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:GATE_|DISPATCH_|CLAUDE_CODE_SUBAGENT_MODEL$)/.test(k)));
const CODEX = '**Developer executor:** codex\n';
const NOT_NAMED = "the lanes' share is Claude's (GATE_LANE_RESERVE_PCT): no train is named, so who runs its lanes is not known";

/** @param {import('node:test').TestContext} t @param {Record<string, string>} [files] */
function folder(t, files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-2597-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
  return dir;
}

/** The gate's settings stand-in: train #39 with `body`, or one that cannot be read. @param {import('node:test').TestContext} t @param {string | null} body */
const standIn = (t, body) => path.join(folder(t, { 'stand-in.json': JSON.stringify({ bodies: { ...(body == null ? {} : { 39: body }), 30: '' }, cars: { 39: [{ number: 30, status: 'Todo' }] }, config: null }) }), 'stand-in.json');

/** @param {string[]} args @param {Record<string, string>} env */
function gate(args, env, file = path.join(TRAIN, 'gate.sh')) {
  const r = spawnSync('bash', [file, ...args], { env: { ...CLEAN, GATE_NO_BOARD: '1', GATE_LOADAVG: '0.10 0.10 0.10', ...env }, encoding: 'utf8', timeout: 60_000 });
  const lines = r.stdout.trim().split('\n');
  return { status: r.status, lines, from: lines.find((l) => l.startsWith('reserves from: ')), last: lines.at(-1), all: r.stdout + r.stderr };
}
const START = ['--train', '39', '--car', '30', '--lanes-running', '1'];

// protects: [2597-50e0c5] a Codex train's car held beside its own running lane in a window its base reserve of 0 allows
test("[2597-50e0c5] Paranoid's readings: a Codex train with one lane running and 3% of the Claude window left goes on", (t) => {
  const r = gate(START, { GATE_RESERVE_PCT: '0', GATE_LEFT_PCT: '3', GATE_SETTINGS_STAND_IN: standIn(t, CODEX) });
  assert.deepEqual([r.status, r.last], [0, 'GATE: GO'], r.all);
  assert.equal(r.from, 'reserves from: GATE_RESERVE_PCT 0 (env) + 2 for each of 1 running Codex lane(s) (GATE_CODEX_LANE_RESERVE_PCT, system), GATE_WEEKLY_RESERVE_PCT 10 (system)');
});

// protects: [2597-9ee65e] a Claude train started into a window its running lane still spends
test('[2597-9ee65e] the same readings on a Claude train wait, in the words of before', (t) => {
  for (const body of ['', '**Developer executor:** claude\n']) {
    const r = gate(START, { GATE_RESERVE_PCT: '0', GATE_LEFT_PCT: '3', GATE_SETTINGS_STAND_IN: standIn(t, body) });
    assert.deepEqual([r.status, r.last], [2, 'GATE: WAIT (<5% of the 5-hour window left, with 1 lane(s) running)'], r.all);
    assert.match(String(r.from), / \+ 5 for each of 1 running Claude lane\(s\) \(GATE_LANE_RESERVE_PCT, system\), /);
  }
});

// protects: [2597-92c058] a Codex lane's Claude work left out of the reserve, or a wait that names no share
test('[2597-92c058] a Codex train with 1% left and one lane running waits, and the reason names the Codex share', (t) => {
  const r = gate(START, { GATE_RESERVE_PCT: '0', GATE_LEFT_PCT: '1', GATE_SETTINGS_STAND_IN: standIn(t, CODEX) });
  assert.deepEqual([r.status, r.last], [2, 'GATE: WAIT (<2% of the 5-hour window left, with 1 lane(s) running on Codex, 2% each (GATE_CODEX_LANE_RESERVE_PCT))'], r.all);
});

// protects: [2597-3fd738] an executor nobody read taken for Codex, or for Claude without a word
test("[2597-3fd738] a check that names no train and a train that cannot be read take Claude's share and say why; a refused executor line stops", (t) => {
  const check = gate(['--check', '--lanes-running', '2'], { GATE_LEFT_PCT: '50' });
  assert.equal(check.last, 'GATE: GO', check.all);
  assert.match(String(check.from), / \+ 5 for each of 2 running Claude lane\(s\) /);
  assert.ok(check.lines.includes(NOT_NAMED), check.all);
  assert.ok(!gate(['--check'], { GATE_LEFT_PCT: '50' }).lines.includes(NOT_NAMED), 'no lane running: no share to explain');

  const unread = gate(START, { GATE_RESERVE_PCT: '0', GATE_LEFT_PCT: '3', GATE_SETTINGS_STAND_IN: standIn(t, null) });
  assert.equal(unread.last, 'GATE: WAIT (<5% of the 5-hour window left, with 1 lane(s) running)', unread.all);
  assert.ok(unread.lines.includes("the lanes' share is Claude's (GATE_LANE_RESERVE_PCT): #39's **Developer executor:** line could not be read (the stand-in has no #39)"), unread.all);

  const refused = gate(START, { GATE_LEFT_PCT: '50', GATE_SETTINGS_STAND_IN: standIn(t, '**Developer executor:** gemini\n') });
  assert.equal(refused.status, 3, refused.all);
  assert.match(refused.lines[0], /^settings: REFUSED #39's \*\*Developer executor:\*\* line says `gemini`/);
});

// protects: [2597-3fd738] the read of a real train, which every other test stands in for, asking the wrong thing or stopping on a GitHub that is down
test("[2597-3fd738] the live read asks GitHub's REST for the train's body, and a failed one is Claude's share", (t) => {
  const reserves = (/** @type {string} */ gh) => {
    const bin = folder(t, { gh: `#!/bin/sh\n${gh}\n` });
    fs.chmodSync(path.join(bin, 'gh'), 0o755);
    return spawnSync(process.execPath, [path.join(TRAIN, 'settings.mjs'), '--reserves', '--train', '39'], { env: { ...CLEAN, PATH: `${bin}:${CLEAN.PATH}` }, encoding: 'utf8', timeout: 60_000 });
  };
  const codex = reserves(`[ "$1 $2" = "api repos/${REPO}/issues/39" ] && echo '{"number":39,"body":"**Developer executor:** codex","html_url":"https://github.com/${REPO}/issues/39"}'`);
  assert.equal(codex.stdout, '10 system 10 system 2 codex system\n', codex.stderr);
  const down = reserves('echo "HTTP 502: the server is down" >&2; exit 1');
  assert.deepEqual([down.status, down.stdout.split('\n')[0]], [0, '10 system 10 system 5 claude system'], down.stderr);
  assert.match(down.stdout, /\n.*#39's \*\*Developer executor:\*\* line could not be read \(.+\)\n$/);
});

// protects: [2597-fd6d04] a refused Codex share read as a default, at any level, whoever runs the train
test('[2597-fd6d04] a refused GATE_CODEX_LANE_RESERVE_PCT is a STOP naming the key at every level', (t) => {
  const root = folder(t, { [PRODUCT_FILE]: '' });
  fs.mkdirSync(path.join(root, '.git'));
  const system = copySystem(path.join(root, 'rational-trains'), { tests: false });
  const home = folder(t, { '.config/rt-train/dispatch.env': '' });
  const run = (/** @type {Record<string, string>} */ env = {}) => gate(['--check'], { GATE_LEFT_PCT: '50', HOME: home, RT_PRODUCT_ROOT: root, ...env }, path.join(system, 'train/gate.sh'));
  assert.equal(run().last, 'GATE: GO', run().all);
  const defaults = path.join(system, 'settings.defaults.conf');
  const files = { local: path.join(home, '.config/rt-train/dispatch.env'), project: path.join(root, PRODUCT_FILE), system: defaults };
  for (const bad of ['-1', 'abc']) {
    const line = `GATE_CODEX_LANE_RESERVE_PCT=${bad}\n`;
    const found = [['env', run({ GATE_CODEX_LANE_RESERVE_PCT: bad })]];
    for (const [level, file] of Object.entries(files)) {
      const was = fs.readFileSync(file, 'utf8');
      fs.writeFileSync(file, `${was.replace(/^GATE_CODEX_LANE_RESERVE_PCT=.*\n/m, '')}${line}`);
      found.push([level, run()]);
      fs.writeFileSync(file, was);
    }
    for (const [level, r] of /** @type {[string, ReturnType<typeof gate>][]} */ (found)) {
      assert.equal(r.status, 3, `${level}: ${r.all}`);
      assert.ok(r.lines.some((l) => l.includes('GATE_CODEX_LANE_RESERVE_PCT') && l.includes(`"${bad}"`)), `${level}: ${r.all}`);
      assert.match(String(r.last), /^GATE: STOP \(settings: the gate's reserves could not be read/, level);
    }
  }
});

// protects: [2597-cfd316] the Factory Center and the gate holding a train's cars on two different reserves
test('[2597-cfd316] the machine facts and the usage signal hold the reserve the gate holds, for a Codex train and a Claude one, read or carried', async (t) => {
  const AT = '2026-12-22T10:00:00.000Z';
  const off = { from: 'off', why: 'off' };
  const machine = await localFacts({ dir: folder(t), env: { HOME: folder(t) }, now: new Date(AT) });
  const usage = { from: 'usage_reads_latest', value: [{ account: 'main', usage_from: 'endpoint', reading_at: AT, recorded_at: AT, five_hour_left_pct: 13, five_hour_resets_at: '2026-12-22T12:00:00.000Z', weekly_left_pct: 60, weekly_resets_at: '2026-12-25T00:00:00.000Z' }] };
  const trains = [{ train_issue: 39, state: 'running', state_at: AT, kind: 'standard', version: '0.8.7.1' }];
  const signalOf = (/** @type {any} */ snap) => {
    const h = healthOf(/** @type {any} */ ({ now: new Date(AT), clock: null, health: off, beats: off, log: off, paused: off, journal: { from: 'journal' }, pull: off, reviewers: off, costs: off, nightly: off, trains: off, newest: off, probes: off, rides: off, repo: null, ...snapshotReads(snap, 'snapshot.json', null), usage, reserves: { fiveHour: 10, weekly: 10 } }));
    return h.findings.find((f) => f.signal === 'usage')?.what ?? h.checked.find((c) => c.signal === 'usage')?.why;
  };
  for (const [executor, body, five, said] of /** @type {[string, string, number, RegExp][]} */ ([['codex', CODEX, 12, /above its reserves \(5-hour 12% with 1 lane\(s\) running,/], ['claude', '', 15, /13\.0% left, under its 15% reserve/]])) {
    const asked = rolesRow(39, { conductorModel: 'claude-opus-5-6', conductorEffort: 'medium', subagentModel: 'claude-opus-5-6', developerEffort: 'high', ...(executor === 'codex' ? { developerExecutor: 'codex', developerModel: 'CODEX_MODEL' } : {}) }, AT);
    const rows = { trains, inputs: [], roles: [asked], cars: [], reviews: [], tests: [], costs: [], steps: [], gates: [], handbacks: [], events: [] };
    const state = /** @type {any} */ ({ by: 'heartbeat', at: AT, repo: REPO, deployment: null, rowsAt: AT, journalError: null, dispatcher: null, beats: {}, lanes: { 39: { 1: 29 } }, versions: null, closeoutReviewers: null, inputsAt: AT, inputsReadAt: AT, status: { rows, error: null }, inbox: { rows: [], at: AT, error: null }, machine, previous: null });
    const snap = build({ trains }, state);
    const carried = build(null, { ...state, rowsAt: null, journalError: 'down', status: { rows: null, error: 'down' }, previous: snap });
    const held = gate(START, { GATE_LEFT_PCT: '50', GATE_SETTINGS_STAND_IN: standIn(t, body) });
    assert.equal(held.lines[0], `reserves: 5-hour ${five}%`, held.all);
    for (const s of [snap, carried]) {
      assert.deepEqual(s.status.machine.reserves, { five_hour: five, weekly: 10, lanes: 1 }, executor);
      assert.match(String(signalOf(s)), said, executor);
    }
  }
  assert.equal(machineOf(machine, ['codex', 'claude', null])?.reserves?.five_hour, 22, "each lane its own train's share, Claude's for a start recorded with no executor");
});

// protects: [2597-68b141] the share typed a second time, which then drifts from the setting
test('[2597-68b141] no 5 per lane is typed under train/: the shares are the settings', () => {
  const typed = fs.readdirSync(TRAIN, { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.(?:mjs|sh)$/.test(f))
    .flatMap((f) => fs.readFileSync(path.join(TRAIN, f), 'utf8').split('\n').filter((l) => /\b5 \* \(?\$?\{?lanes|\+ 5 \*|\blanes(?:\.length)? \* 5\b/.test(l)).map((l) => `${f}: ${l.trim()}`));
  assert.deepEqual(typed, []);
});
