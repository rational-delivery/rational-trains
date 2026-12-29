// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { agentFile, agentState, agentsOf, LABEL_PREFIX, labelOf, loadAgent, minutesOf, NOT_OURS, readAgent, renderAgent, unloadAgent } from '../../lib/launchd.mjs';
import { ConfigError, RESERVED_DEPLOYMENTS } from '../../lib/settings.mjs';
import { SCHEDULE } from '../../lib/schedule.mjs';
import { unlessReal } from './fixtures/stubs.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rt-189-'));
const ODD = "/Users/a b/it's & <co>";
const DOMAIN = `gui/${process.getuid?.()}`;
const DARWIN = { skip: process.platform !== 'darwin' && 'launchd runs on macOS only' };

const dispatcher = () => ({
  label: labelOf('dispatcher'),
  program: ['/bin/bash', `${ODD}/train/dispatch.sh`, '--tick'],
  env: { PATH: '/opt/homebrew/bin:/usr/bin:/bin', LANG: 'en_US.UTF-8', HOME: ODD },
  minutes: minutesOf(SCHEDULE),
  log: `${ODD}/Library/Logs/dispatcher.log`,
  abandonProcessGroup: true,
  processType: 'Background',
});
const watchdog = () => ({ label: labelOf('watchdog', 'rational-delivery'), program: ['/opt/homebrew/bin/node', `${ODD}/watchdog.mjs`], interval: 600, log: `${ODD}/watchdog.log` });

/** A launchctl that answers from `answers` by its first argument and records every call. */
function recorder(answers = {}) {
  const calls = [];
  const run = (command, args) => {
    calls.push([command, ...args]);
    const a = answers[args[0]];
    return { stdout: '', stderr: '', ...(typeof a === 'function' ? a() : (a ?? { status: 0 })) };
  };
  return { run, calls };
}

test('renderAgent then readAgent gives back a dispatcher (minutes) and a watchdog (interval), a space, an apostrophe and & included', () => {
  for (const agent of [dispatcher(), watchdog()]) {
    const text = renderAgent(agent);
    assert.deepEqual(readAgent(text), agent);
    assert.equal(renderAgent({ ...agent, env: agent.env && Object.fromEntries(Object.entries(agent.env).reverse()) }), text, 'the bytes do not depend on env order');
    assert.match(text, /\t<key>RunAtLoad<\/key>\n\t<false\/>\n/);
    assert.doesNotMatch(text.replace(/&(amp|lt|gt|quot|apos);/g, ''), /[&']|<co>/);
  }
  const text = renderAgent(dispatcher());
  assert.match(text, /<key>StartCalendarInterval<\/key>\n\t<array>\n\t\t<dict>\n\t\t\t<key>Minute<\/key>\n\t\t\t<integer>4<\/integer>\n\t\t<\/dict>/);
  assert.equal(text.match(/<string>\/Users\/a b\/it&apos;s &amp; &lt;co&gt;\/Library\/Logs\/dispatcher.log<\/string>/g)?.length, 2, 'the log is both StandardOutPath and StandardErrorPath');
  assert.match(renderAgent(watchdog()), /<key>StartInterval<\/key>\n\t<integer>600<\/integer>/);
});

test('renderAgent refuses what launchd or its reader could not take back', () => {
  for (const [patch, why] of [
    [{ minutes: [60] }, /minutes are 0 to 59/],
    [{ interval: 0 }, /whole seconds/],
    [{ program: [] }, /list of words/],
    [{ label: 'a/b' }, /label/],
    [{ log: 'a\rb' }, /control character/],
    [{ processType: 'Daemon' }, /process type/],
    [{ startOnMount: true }, /startOnMount is not a LaunchAgent field/],
    [{ keepAlive: true }, /a kept-alive service runs on no schedule/],
    [{ runAtLoad: true }, /only a kept-alive service runs at its load/],
    [{ keepAlive: 1 }, /keepAlive is true or false/],
  ]) {
    assert.throws(() => renderAgent({ ...watchdog(), ...patch }), why);
  }
});

test('readAgent gives null for a plist outside its own subset', () => {
  const text = renderAgent(watchdog());
  const tail = '\t<key>RunAtLoad</key>\n\t<false/>\n';
  for (const other of [
    'bplist00Ñ\u0001\u0002',
    '',
    text.replace(tail, `${tail}\t<key>KeepAlive</key>\n\t<true/>\n`),
    text.replace('<false/>', '<true/>'),
    text.replace('&apos;', "'").replace('&amp;', '&'),
    text.replace('</dict>\n</plist>', '</array>\n</plist>'),
    text.replace(/(<key>StandardErrorPath<\/key>\n\t<string>)/, '$1x'),
    text.replace('\t<key>Label</key>', '\t<key>Label</key>\n\t<key>Label</key>'),
    text.replace('\n', '\n\n'),
  ]) {
    assert.equal(readAgent(other), null, other.slice(0, 200));
  }
});

test("minutesOf reads the dispatcher's SCHEDULE shapes and refuses any other by name", () => {
  assert.deepEqual(minutesOf('4-59/20 * * * *'), [4, 24, 44]);
  assert.deepEqual(minutesOf(SCHEDULE), [4, 24, 44]);
  assert.deepEqual(minutesOf('30,0,15 * * * *'), [0, 15, 30]);
  assert.deepEqual(minutesOf('7 * * * *'), [7]);
  for (const cron of ['*/7 2 * * 1', '*/20 * * * *', '60 * * * *', '4-59/0 * * * *', '50-40/5 * * * *', '4-59/20 * * *', '']) {
    assert.throws(() => minutesOf(cron), new RegExp(`not ${JSON.stringify(cron).replace(/[*/]/g, '\\$&')}`));
  }
});

test("labelOf names the first deployment's agent and a named one's, and refuses a bad name or kind", () => {
  assert.equal(labelOf('dispatcher'), 'software.omicron.rational-trains.dispatcher');
  assert.equal(labelOf('watchdog', 'rational-delivery'), 'software.omicron.rational-trains.watchdog.rational-delivery');
  for (const bad of ['Bad Name', RESERVED_DEPLOYMENTS[0], 'a.b', '-x']) assert.throws(() => labelOf('dispatcher', bad), ConfigError);
  assert.throws(() => labelOf('tick'), /a dispatcher or a watchdog or a hub, not "tick"/);
  assert.equal(agentFile('/Users/a', labelOf('dispatcher')), '/Users/a/Library/LaunchAgents/software.omicron.rational-trains.dispatcher.plist');
});

test("agentsOf lists a kind's agents of every deployment, one that does not read back with its reason", () => {
  const home = tmp();
  assert.deepEqual(agentsOf(home, 'dispatcher'), []);
  const dir = path.dirname(agentFile(home, 'x'));
  fs.mkdirSync(dir, { recursive: true });
  const put = (label, text) => fs.writeFileSync(agentFile(home, label), text);
  const first = { ...dispatcher(), label: labelOf('dispatcher') };
  const named = { ...dispatcher(), label: labelOf('dispatcher', 'rational-delivery') };
  put(first.label, renderAgent(first));
  put(named.label, renderAgent(named));
  put(labelOf('dispatcher', 'other'), 'bplist00');
  put(labelOf('dispatcher', 'moved'), renderAgent(first));
  put(labelOf('watchdog'), renderAgent({ ...watchdog(), label: labelOf('watchdog') }));
  put(`${LABEL_PREFIX}.dispatcher.Bad`, renderAgent(first));
  put(`${LABEL_PREFIX}.smoke-1`, renderAgent(first));
  fs.writeFileSync(path.join(dir, `${first.label}.plist.tmp-1`), '');
  assert.deepEqual(agentsOf(home, 'dispatcher'), [
    { label: first.label, deployment: null, file: agentFile(home, first.label), agent: first },
    { label: labelOf('dispatcher', 'moved'), deployment: 'moved', file: agentFile(home, labelOf('dispatcher', 'moved')), agent: null, reason: NOT_OURS },
    { label: labelOf('dispatcher', 'other'), deployment: 'other', file: agentFile(home, labelOf('dispatcher', 'other')), agent: null, reason: NOT_OURS },
    { label: named.label, deployment: 'rational-delivery', file: agentFile(home, named.label), agent: named },
  ]);
  assert.deepEqual(agentsOf(home, 'watchdog').map((a) => a.deployment), [null]);
});

test('loadAgent boots out, writes 0644 atomically, enables, then bootstraps in gui/<uid>; the same bytes load nothing; dry writes nothing', () => {
  const home = tmp();
  const agent = watchdog();
  const text = renderAgent(agent);
  const file = agentFile(home, agent.label);
  const target = `${DOMAIN}/${agent.label}`;
  const { run, calls } = recorder({ bootout: { status: 113, stderr: 'Boot-out failed: 113: Could not find specified service' } });

  const dry = loadAgent({ home, label: agent.label, text, run, dry: true });
  assert.equal(dry.length, 5);
  assert.deepEqual([fs.existsSync(path.join(home, 'Library')), calls], [false, []]);

  const umask = process.umask(0o077);
  try {
    assert.deepEqual(loadAgent({ home, label: agent.label, text, run }), [`launchctl bootout ${target}: nothing to unload`, ...dry.slice(1)]);
  } finally {
    process.umask(umask);
  }
  assert.deepEqual(calls, [
    ['launchctl', 'bootout', target],
    ['launchctl', 'enable', target],
    ['launchctl', 'bootstrap', DOMAIN, file],
  ]);
  assert.equal(fs.statSync(file).mode & 0o777, 0o644);
  assert.equal(fs.readFileSync(file, 'utf8'), text);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [path.basename(file)]);

  assert.deepEqual(loadAgent({ home, label: agent.label, text, run }), [`already there: ${file}`]);
  assert.deepEqual(calls.slice(3), [['launchctl', 'print', target]]);
  fs.chmodSync(file, 0o664);
  loadAgent({ home, label: agent.label, text, run });
  assert.deepEqual(calls.slice(4).map((c) => c[1]), ['bootout', 'enable', 'bootstrap'], 'a plist launchd would refuse for its mode is written and loaded again');
  assert.equal(fs.statSync(file).mode & 0o777, 0o644);

  const gone = recorder({ print: { status: 113 } });
  loadAgent({ home, label: agent.label, text, run: gone.run });
  assert.deepEqual(gone.calls.map((c) => c[1]), ['print', 'bootout', 'enable', 'bootstrap'], 'the same bytes with the job not loaded, as after a failed bootstrap, load again');
});

// protects: a rerun reading "already there" over new bytes on disk while launchd still runs the job from the old ones
test('#269 a bootout that fails leaves the old bytes, and the rerun loads the new ones', () => {
  const home = tmp();
  const agent = watchdog();
  const file = agentFile(home, agent.label);
  loadAgent({ home, label: agent.label, text: renderAgent(agent), run: recorder().run });
  const text = renderAgent({ ...agent, interval: agent.interval + 60 });
  const refused = recorder({ bootout: { status: 1, stderr: 'Boot-out failed: 1: Operation not permitted' } });
  assert.throws(() => loadAgent({ home, label: agent.label, text, run: refused.run }), /bootout .* exited 1/);
  assert.equal(fs.readFileSync(file, 'utf8'), renderAgent(agent));
  const rerun = recorder();
  assert.notDeepEqual(loadAgent({ home, label: agent.label, text, run: rerun.run }), [`already there: ${file}`]);
  assert.deepEqual(rerun.calls.map((c) => c[1]), ['bootout', 'enable', 'bootstrap']);
  assert.equal(fs.readFileSync(file, 'utf8'), text);
});

test("loadAgent tries bootstrap three times while the old job leaves, and stops on any other launchctl failure", () => {
  const home = tmp();
  const agent = watchdog();
  const load = (answers, text = renderAgent(agent)) => {
    fs.rmSync(path.join(home, 'Library'), { recursive: true, force: true });
    const r = recorder(answers);
    return { lines: () => loadAgent({ home, label: agent.label, text, run: r.run, pause: 0 }), calls: r.calls };
  };
  const busy = [{ status: 5, stderr: 'Bootstrap failed: 5: Input/output error' }, { status: 0 }];
  const once = load({ bootstrap: () => busy.shift() });
  once.lines();
  assert.equal(once.calls.filter((c) => c[1] === 'bootstrap').length, 2);
  const never = load({ bootstrap: { status: 5, stderr: 'Bootstrap failed: 5: Input/output error' } });
  assert.throws(never.lines, /bootstrap .* exited 5: Bootstrap failed: 5: Input\/output error/);
  assert.equal(never.calls.filter((c) => c[1] === 'bootstrap').length, 3);
  assert.throws(load({ bootout: { status: 1, stderr: 'Boot-out failed: 1: Operation not permitted' } }).lines, /bootout .* exited 1: .*not permitted/);
  assert.throws(load({ enable: { status: 1, stderr: 'nope' } }).lines, /enable .* exited 1: nope/);
  assert.throws(load({ bootstrap: { status: 119, stderr: 'Bootstrap failed: 119: Service is disabled' } }).lines, /exited 119/);
  assert.throws(load({ bootout: { status: null, error: new Error('spawnSync launchctl ENOENT') } }).lines, /launchctl bootout could not run: spawnSync launchctl ENOENT/);
  assert.throws(load({}, renderAgent(dispatcher())).lines, /not .*watchdog.rational-delivery's agent/);
});

test('unloadAgent boots the job out, a job not loaded included, and removes its file', () => {
  const home = tmp();
  const agent = watchdog();
  const file = agentFile(home, agent.label);
  for (const bootout of [{ status: 0 }, { status: 3, stderr: 'Boot-out failed: 3: No such process' }]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, renderAgent(agent));
    const { run, calls } = recorder({ bootout });
    assert.equal(unloadAgent({ home, label: agent.label, run }).at(-1), `removed ${file}`);
    assert.deepEqual(calls, [['launchctl', 'bootout', `${DOMAIN}/${agent.label}`]]);
    assert.equal(fs.existsSync(file), false);
  }
});

const printed = (state, exit) =>
  `${DOMAIN}/x = {\n\tactive count = 0\n\tpath = /Users/a/Library/LaunchAgents/x.plist\n\ttype = LaunchAgent\n\tstate = ${state}\n\n\tprogram = /usr/bin/true\n\targuments = {\n\t\t/usr/bin/true\n\t}\n\n\truns = 2\n\tlast exit code = ${exit}\n\n\tspawn type = daemon (3)\n}\n`;
const disabledList = (lines) => `disabled services = {\n${lines.map((l) => `\t${l}\n`).join('')}}\n`;

test('agentState reads launchctl print (waiting, exit 0, exit 78, not loaded) and both print-disabled formats', () => {
  const label = labelOf('dispatcher');
  const state = (print, disabled = disabledList([])) => {
    const { run, calls } = recorder({ print, 'print-disabled': { status: 0, stdout: disabled } });
    const s = agentState({ label, run });
    assert.deepEqual(calls, [['launchctl', 'print', `${DOMAIN}/${label}`], ['launchctl', 'print-disabled', DOMAIN]]);
    return s;
  };
  assert.deepEqual(state({ status: 0, stdout: printed('waiting', '(never exited)') }), { loaded: true, state: 'waiting', lastExit: null, disabled: false });
  assert.deepEqual(state({ status: 0, stdout: printed('not running', '0') }), { loaded: true, state: 'not running', lastExit: 0, disabled: false });
  assert.deepEqual(state({ status: 0, stdout: printed('not running', '78: EX_CONFIG') }), { loaded: true, state: 'not running', lastExit: 78, disabled: false });
  const gone = { status: 113, stderr: `Bad request.\nCould not find service "${label}" in domain for user gui: 501\n` };
  assert.deepEqual(state(gone), { loaded: false, state: null, lastExit: null, disabled: false });
  for (const [line, disabled] of [
    [`"${label}" => disabled`, true],
    [`"${label}" => true`, true],
    [`"${label}" => enabled`, false],
    [`"${label}" => false`, false],
    [`"${label}.rational-delivery" => disabled`, false],
    [`"${label.replaceAll('.', 'x')}" => true`, false],
  ]) {
    assert.equal(state(gone, disabledList(['"com.apple.ScriptMenuApp" => true', line])).disabled, disabled, line);
  }
});

test('plutil -lint passes both rendered agents', DARWIN, () => {
  const dir = tmp();
  for (const agent of [dispatcher(), watchdog()]) {
    const file = path.join(dir, `${agent.label}.plist`);
    fs.writeFileSync(file, renderAgent(agent));
    const r = spawnSync('plutil', ['-lint', file], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  }
});

test('a throwaway agent loads, reads as loaded, unloads and leaves no file', { skip: DARWIN.skip || unlessReal('launchctl') }, () => {
  const label = `${LABEL_PREFIX}.smoke-${process.pid}`;
  const home = os.homedir();
  const text = renderAgent({ label, program: ['/usr/bin/true'], interval: 3600 });
  try {
    loadAgent({ home, label, text });
    assert.equal(agentState({ label }).loaded, true);
  } finally {
    unloadAgent({ home, label });
  }
  assert.equal(fs.existsSync(agentFile(home, label)), false);
  assert.equal(agentState({ label }).loaded, false);
});
