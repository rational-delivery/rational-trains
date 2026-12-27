import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { FAKE } from '../../lib/test-names.mjs';
import { whatRuns } from '../../lib/files.mjs';
import { admit, admitTrain, copyRevision, gateVersions, main, MANIFEST, readAdmission } from '../../lib/plugin-version.mjs';
import { COPY_FILE, SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { unlock } from '../../train/dispatch.mjs';
import { gcsStore, leases } from '../../train/lease.mjs';
import { catalog } from '../../lib/plugin-settings.mjs';
import { startFakeGcs } from './fake-gcs.mjs';

const GATE = path.join(systemRoot(), 'train/gate.sh');
const BUCKET = `${FAKE.project}-train-locks`;
const KEY = catalog().key;
const dirs = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const scratch = () => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-780-')));
  dirs.push(d);
  return d;
};

/** A product holding a recorded copy at `copy`, the plugin enabled in its settings, its admissions in a folder of its own. */
function world({ copy = '0.7.20', plugin = '0.7.20' } = {}) {
  const root = scratch();
  fs.mkdirSync(path.join(root, SYSTEM_FOLDER, 'skills', 'train-review'), { recursive: true });
  fs.mkdirSync(path.join(root, '.claude'));
  fs.writeFileSync(path.join(root, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { [KEY]: true } }));
  const pluginRoot = path.join(root, '.plugin');
  fs.mkdirSync(path.join(pluginRoot, '.claude-plugin'), { recursive: true });
  const w = {
    root,
    pluginRoot,
    admitted: path.join(root, '.state', 'admitted'),
    bin: path.join(root, '.bin'),
    setCopy: (v) => {
      fs.writeFileSync(path.join(root, SYSTEM_FOLDER, 'VERSION'), `${v}\n`);
      fs.writeFileSync(path.join(root, COPY_FILE), `source omicron-soft/rational-trains\ncommit ${v}\n`);
    },
    setPlugin: (v) => fs.writeFileSync(path.join(pluginRoot, MANIFEST), JSON.stringify({ name: 'rational-trains', version: v })),
  };
  w.setCopy(copy);
  w.setPlugin(plugin);
  fs.mkdirSync(w.bin);
  const listing = JSON.stringify([{ id: KEY, scope: 'user', enabled: true, installPath: pluginRoot }]);
  for (const [name, body] of [['nproc', 'echo 8'], ['pgrep', 'exit 1'], ['sleep', 'exit 0'], ['claude', `[ "$1 $2" = "plugin list" ] && printf '%s\\n' '${listing}' || exit 9`]]) fs.writeFileSync(path.join(w.bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GATE_') && !k.startsWith('BQ_TRAP')));
  w.env = { ...base, PATH: `${w.bin}:${process.env.PATH}`, GATE_VERSIONS_ROOT: root, CLAUDE_CONFIG_DIR: path.join(root, '.account'), GATE_ADMIT_DIR: w.admitted, GATE_NO_BOARD: '1', GATE_LEFT_PCT: '50', GATE_WEEKLY_LEFT_PCT: '50', GATE_LOADAVG: '0.5 0.5 0.5', GATE_RUNS_FILE: path.join(root, '.runs.jsonl') };
  w.list = () => ({ status: 0, stdout: listing, stderr: '' });
  return w;
}

const gate = (args, env) => spawnSync('bash', [GATE, ...args], { env, encoding: 'utf8' });
const gateAsync = (args, env) =>
  new Promise((resolve) => {
    const c = spawn('bash', [GATE, ...args], { env });
    let stdout = '';
    c.stdout.on('data', (d) => (stdout += d));
    c.on('close', (status) => resolve({ status, stdout }));
  });
const last = (r) => r.stdout.trim().split('\n').at(-1);
const rows = (w) => fs.readFileSync(w.env.GATE_RUNS_FILE, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const record = (w, train) => readAdmission(w.admitted, train);
const skill = (w, argv) => {
  const said = [];
  return { code: main(argv, { say: (l) => said.push(l), env: w.env, list: w.list, cwd: w.root }), said };
};

// protects: a first car waits on a skew, with the sentence, its command and the recovery, and nothing is admitted
test('#780 the gate holds a train that has started no car on a plugin ahead of the copy, past its window', () => {
  const w = world({ plugin: '0.8.0' });
  const r = gate(['--train', '940', '--car', '947'], w.env);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  const reason = "versions: the plugin is 0.8.0 and this product's copy 0.7.20: 0.8.0 is past the 0.7 line this copy admits: update the copy (`node rational-trains/train/update.mjs --to v0.8.0`); train #940 has started no car, so none starts on a skew, and the updater refuses while it runs: dispatch.sh --pause, end its conductor, signal.mjs --set-state 940 ready --force, dispatch.sh --unlock, the update, then dispatch.sh --resume (docs/designs/updating.md#a-train-keeps-its-versions-780)";
  assert.equal(last(r), `GATE: WAIT (${reason})`);
  assert.match(r.stdout, /2\. end #940's conductor \(its tmux session train-940\), then node rational-trains\/train\/signal\.mjs --set-state 940 ready --force/);
  assert.match(r.stdout, /4\. pull the updated main into this checkout, then rational-trains\/train\/dispatch\.sh --resume/);
  assert.doesNotMatch(r.stdout, /^WAIT: /m, 'the reason is said once, on the GATE line');
  assert.equal(rows(w).at(-1).reason, reason, 'the journal row carries the sentence and the command whole');
  assert.equal(record(w, 940).state, 'none');
  const check = gate(['--check'], w.env);
  assert.equal(last(check), 'GATE: GO', "the dispatcher's --check reads no versions");
  assert.equal(fs.existsSync(w.admitted), false, 'a WAIT and a --check admit nothing');
});

// protects: each reading that is not confirmed equal or not applicable holds a first car, with its own cause and repair
test('#780 a copy ahead, a version not read and a failed listing each hold a first car; absence does not', () => {
  const w = world();
  const said = (o) => gateVersions({ root: w.root, train: 940, env: w.env, list: w.list, ...o });
  assert.deepEqual(said({}), { pass: true, lines: ["versions: the plugin and this product's copy are both 0.7.20"] });
  w.setPlugin('0.7.9');
  assert.match(said({}).reason, /^versions: the plugin is 0\.7\.9 and this product's copy 0\.7\.20: update the plugin to the pin: the next session start that moves this checkout to origin\/main does it, then restart the session; without the session hook, `node rational-trains\/lib\/plugin-refresh\.mjs --refresh`; train #940 has started no car, so none starts on a skew: run the gate again once it is mended$/);
  w.setPlugin('0.7');
  assert.match(said({}).reason, /^versions: the plugin's version is not read \(.*names no <major>\.<minor>\.<patch> version.*\): reinstall the plugin \(`\/plugin`\); train #940 has started no car, so none starts on versions not read/);
  w.setPlugin('0.7.20');
  fs.rmSync(path.join(w.root, SYSTEM_FOLDER, 'VERSION'));
  assert.match(said({}).reason, /^versions: the plugin is 0\.7\.20 and this product's copy names no version \(.*VERSION is missing\)/);
  w.setCopy('0.7.20');
  const failed = said({ list: () => ({ status: 1, stdout: '', stderr: 'boom' }) });
  assert.match(failed.reason, /^versions: the plugin's installation could not be read \(claude plugin list failed: boom\): run `claude plugin list` from .*; train #940 has started no car, so none starts on versions not read/);
  const timedOut = said({ list: () => ({ status: null, stdout: '', error: 'spawnSync claude ETIMEDOUT' }) });
  assert.match(timedOut.reason, /claude plugin list failed: spawnSync claude ETIMEDOUT/);
  assert.match(said({ list: () => ({ status: 0, stdout: 'not json' }) }).reason, /printed no JSON list/);
  assert.equal(said({ list: () => ({ status: 0, stdout: '[]' }) }).pass, true, 'a plugin verified absent is not applicable, and passes');
  assert.equal(said({ list: () => { throw new Error('no claude'); } }).pass, false, 'a reading that throws is never a pass');
  fs.mkdirSync(w.admitted, { recursive: true });
  fs.writeFileSync(path.join(w.admitted, '940.json'), '{');
  assert.match(said({}).reason, /940\.json is no admission of train #940, so whether train #940 was admitted is not known: restore it, or remove it/);
  assert.equal(record(w, 940).state, 'unreadable');
});

// protects: a retry after the copy is updated goes, and the admission is written with the copy it started on
test('#780 a retry after the WAIT goes once the copy matches, and admits the train', () => {
  const w = world({ plugin: '0.8.0' });
  assert.equal(gate(['--train', '940', '--car', '947'], w.env).status, 2);
  w.setCopy('0.8.0');
  const r = gate(['--train', '940', '--car', '947'], w.env);
  assert.equal(last(r), 'GATE: GO', r.stdout + r.stderr);
  assert.match(r.stdout, /^versions: the plugin and this product's copy are both 0\.8\.0$/m);
  assert.match(r.stdout, /^admission: train #940 admitted on the copy 0\.8\.0 by car #947: it finishes on it$/m);
  const held = record(w, 940);
  assert.deepEqual([held.state, held.admission.car, held.admission.copy], ['admitted', 947, copyRevision(w.root)]);
});

// protects: an admitted train resumed with no lane running, after the plugin moved, goes on and still says the skew
test('#780 an admitted train is never held by a later skew, and says it', () => {
  const w = world();
  assert.equal(last(gate(['--train', '940', '--car', '947'], w.env)), 'GATE: GO');
  w.setPlugin('0.7.21');
  const r = gate(['--train', '940', '--car', '948', '--lanes-running', '0'], w.env);
  assert.equal(last(r), 'GATE: GO', r.stdout);
  assert.match(r.stdout, /^versions: train #940 was admitted on the copy 0\.7\.20 at .+ \(car #947\), and finishes on it; still said: the plugin is 0\.7\.21 and this product's copy 0\.7\.20/m);
  assert.match(r.stdout, /^admission: train #940 was admitted by car #947 at .+: car #948 goes on the same copy$/m);
  const failed = gateVersions({ root: w.root, train: 940, env: w.env, list: () => ({ status: 1, stdout: '', stderr: 'boom' }) });
  assert.equal(failed.pass, true, 'a failed listing is reported and the train goes on');
  assert.match(failed.lines[0], /still said: the plugin's installation could not be read/);
  w.setCopy('0.7.21');
  const moved = gate(['--train', '940', '--car', '949'], w.env);
  assert.match(last(moved), /^GATE: WAIT \(versions: train #940 was admitted on the copy 0\.7\.20 and this checkout holds the copy 0\.7\.21: an admitted train finishes on the copy it started on; restore it, or remove .*940\.json while no lane of #940 runs/);
  assert.equal(gate(['--train', '941', '--car', '950'], w.env).status, 0, 'another train is admitted on its own');
});

// protects: two first cars at one moment: one admission, the second verified against it before its GO
test('#780 concurrent first cars keep the first admission and both go on it', async () => {
  const w = world();
  const fake = await startFakeGcs({ bucket: BUCKET });
  try {
    const env = { ...w.env, GATE_LEASE_URL: fake.url };
    const both = await Promise.all([gateAsync(['--train', '940', '--car', '947', '--lane', '1'], env), gateAsync(['--train', '940', '--car', '948', '--lane', '2'], env)]);
    assert.deepEqual(both.map(last), ['GATE: GO', 'GATE: GO'], both.map((r) => r.stdout).join('\n---\n'));
    const out = both.map((r) => r.stdout).join('\n');
    assert.equal(out.match(/^admission: train #940 admitted on/gm)?.length, 1, out);
    assert.equal(out.match(/^admission: train #940 was admitted by car #94[78] at .+: car #94[78] goes on the same copy$/gm)?.length, 1, out);
    assert.deepEqual(fs.readdirSync(w.admitted), ['940.json'], 'no temporary file is left');
    const held = record(w, 940).admission;
    fs.writeFileSync(path.join(w.admitted, '940.json'), JSON.stringify({ ...held, copy: { version: '0.7.19', record: 'x' } }));
    const other = admitTrain({ root: w.root, train: 940, car: 949, env: w.env });
    assert.equal(other.pass, false);
    assert.match(other.reason, /^admission: train #940 was admitted by car #94[78] on the copy 0\.7\.19, and this gate read the copy 0\.7\.20/);
  } finally {
    fake.close();
  }
});

// protects: a persistence failure gives no GO, records nothing, and frees only the lane this attempt took
test('#780 an admission that cannot be written: no GO, no record, the attempt\'s own lease released', async () => {
  const w = world();
  const fake = await startFakeGcs({ bucket: BUCKET });
  try {
    const env = { ...w.env, GATE_LEASE_URL: fake.url };
    assert.equal(last(gate(['--train', '941', '--car', '990', '--lane', '1'], env)), 'GATE: GO');
    fs.symlinkSync(path.join(w.root, '.nowhere'), path.join(w.root, '.dangling'));
    const blocked = path.join(w.root, '.dangling', 'admitted');
    const r = gate(['--train', '940', '--car', '947', '--lane', '2'], { ...env, GATE_ADMIT_DIR: blocked });
    assert.equal(r.status, 2, r.stdout);
    assert.match(last(r), /^GATE: WAIT \(admission: train #940's admission was not written \(.+\): no car starts unadmitted; free the deployment's state folder, then run the gate again\)$/);
    assert.doesNotMatch(r.stdout, /GATE: GO/);
    assert.match(r.stdout, /^lease: lane 2: released \(car #947\)$/m);
    const held = (await leases({ store: gcsStore({ bucket: BUCKET, base: fake.url }) })).map((l) => [l.lane, l.lease.car]);
    assert.deepEqual(held, [['1', 990]], "another holder's lane stands");
    assert.equal(rows(w).at(-1).lease_outcome, 'released');
    assert.equal(fs.existsSync(path.join(w.root, '.nowhere')), false, 'nothing was written');
    assert.throws(() => admit({ dir: blocked, train: 940, car: 947, revision: copyRevision(w.root) }));
  } finally {
    fake.close();
  }
});

// protects: the admission stands on its own: a journal that cannot be written changes neither it nor the GO
test('#780 a journal failure: the GO and the admission stand', () => {
  const w = world();
  const runs = path.join(w.root, '.runs-dir');
  fs.mkdirSync(runs);
  const r = gate(['--train', '940', '--car', '947'], { ...w.env, GATE_RUNS_FILE: runs });
  assert.equal(last(r), 'GATE: GO', r.stdout + r.stderr);
  assert.match(r.stderr, /gate_runs: not written/);
  assert.equal(record(w, 940).state, 'admitted');
});

// protects: a gate killed around the commit: before the link nothing is admitted, after it the next gate goes on it
test('#780 an interruption before or after the commit', () => {
  const w = world();
  fs.mkdirSync(w.admitted, { recursive: true });
  fs.writeFileSync(path.join(w.admitted, '.940.123.abcd.tmp'), '{"train":940');
  assert.equal(record(w, 940).state, 'none', 'a temporary file left by a kill is no admission');
  assert.equal(last(gate(['--train', '940', '--car', '947'], w.env)), 'GATE: GO');
  assert.equal(record(w, 940).admission.car, 947);
  const r = gate(['--train', '940', '--car', '947'], w.env);
  assert.equal(last(r), 'GATE: GO', 'its admission written and no GO said, the same car goes on it');
  assert.match(r.stdout, /^admission: train #940 was admitted by car #947/m);
});

// protects: a train the dispatcher set running is not admitted by it; the updater's refusal and the documented recovery
test('#780 a running train held on a skew: the updater refuses, the recovery updates the copy and the train goes', () => {
  const w = world({ plugin: '0.8.0' });
  const home = scratch();
  const state = path.join(home, 'state');
  fs.mkdirSync(state);
  fs.writeFileSync(path.join(state, 'dispatch-lock.json'), JSON.stringify({ train: 940, startedAt: '2026-11-09T10:00:00Z' }));
  const env = { DISPATCH_STATE_DIR: state };
  assert.match(whatRuns({ home, env, deployment: null }).join('\n'), /train #940 runs, since 2026-11-09T10:00:00Z/, "the updater's refusal");
  assert.match(last(gate(['--train', '940', '--car', '947'], w.env)), /^GATE: WAIT \(versions: the plugin is 0\.8\.0 .*signal\.mjs --set-state 940 ready --force, dispatch\.sh --unlock/);
  assert.equal(record(w, 940).state, 'none', "the State line and the lock are never the admission");
  const c = { stateDir: state, log: path.join(home, 'dispatch.log'), tmux: 'tmux', deployment: null };
  assert.match(unlock(c, () => ({ status: 1 })).text, /lock removed by hand/, 'its conductor ended, the lock is cleared');
  assert.deepEqual(whatRuns({ home, env, deployment: null }), [], 'nothing runs: the update may go');
  w.setCopy('0.8.0');
  assert.equal(last(gate(['--train', '940', '--car', '947'], w.env)), 'GATE: GO');
  assert.equal(record(w, 940).admission.copy.version, '0.8.0');
});

// protects: an admitted train interrupted, the plugin updated, resumed: review follows the copy's text, the close-out's gate goes
test('#780 an admitted train resumed after a plugin update finishes on its copy through review and close-out', () => {
  const w = world();
  assert.equal(last(gate(['--train', '940', '--car', '947'], w.env)), 'GATE: GO');
  w.setPlugin('0.8.0');
  const review = skill(w, ['--plugin-root', w.pluginRoot, '--train', '940']);
  assert.equal(review.code, 3);
  assert.deepEqual(review.said, ["the plugin is 0.8.0 and this product's copy 0.7.20: 0.8.0 is past the 0.7 line this copy admits: update the copy (`node rational-trains/train/update.mjs --to v0.8.0`)", "train #940 was admitted on the copy 0.7.20 and finishes on it: follow this skill's text in the copy, rational-trains/skills/<this skill>/SKILL.md, from its step after **Versions**"]);
  assert.equal(skill(w, ['--plugin-root', w.pluginRoot]).code, 1, 'with no train, a skew stops as before');
  assert.equal(skill(w, ['--plugin-root', w.pluginRoot, '--train', '941']).code, 1, 'a train not admitted stops');
  assert.equal(last(gate(['--train', '940', '--car', '960'], w.env)), 'GATE: GO', "a close-out's fix car goes on the admitted copy");
  assert.equal(skill(w, ['--plugin-root', w.pluginRoot, '--train', '940']).code, 3, 'and its review too');
  w.setPlugin('0.7.20');
  assert.equal(skill(w, ['--plugin-root', w.pluginRoot, '--train', '940']).code, 0, 'no skew: nothing more said');
  w.setPlugin('0.7.21');
  w.setCopy('0.7.21');
  assert.equal(skill(w, ['--plugin-root', w.pluginRoot, '--train', '940']).code, 0);
  w.setPlugin('0.8.1');
  assert.equal(skill(w, ['--plugin-root', w.pluginRoot, '--train', '940']).code, 1, 'a copy moved since the admission is no matching continuation');
  for (const bad of [['--train', 'x'], ['--gate'], ['--admit', '--train', '940'], ['--gate', '--admit', '--train', '940']]) assert.equal(skill(w, bad).code, 64, bad.join(' '));
});

// protects: #950 G6 one version per account, the newest pin winning, holding every untouched product's next train
test('#950 an untouched 0.7.20 product starts a new train after another product on the account installs 0.7.21; past the 0.7 line it waits', () => {
  const w = world({ plugin: '0.7.21' });
  const r = gate(['--train', '940', '--car', '947'], w.env);
  assert.equal(last(r), 'GATE: GO', r.stdout + r.stderr);
  assert.match(r.stdout, /^versions: the plugin is 0\.7\.21 and this product's copy 0\.7\.20: a newer product on this account holds 0\.7\.21, inside the 0\.7 line this copy admits/m);
  assert.equal(record(w, 940).admission.copy.version, '0.7.20');
  const review = skill(w, ['--plugin-root', w.pluginRoot, '--train', '940']);
  assert.deepEqual([review.code, review.said.length], [3, 1], "the copy's own skill text, said once");
  assert.equal(skill(w, ['--plugin-root', w.pluginRoot]).code, 3, 'with no train too');
  w.setPlugin('0.8.0');
  assert.match(last(gate(['--train', '941', '--car', '950'], w.env)), /^GATE: WAIT \(versions: the plugin is 0\.8\.0 and this product's copy 0\.7\.20: 0\.8\.0 is past the 0\.7 line/);
});

// protects: the review skill passes the train and reads exit 3 as the copy's own text
test('#780 the review skill names its train and follows the copy on exit 3', () => {
  const text = fs.readFileSync(path.join(systemRoot(), 'skills', 'train-review', 'SKILL.md'), 'utf8');
  const line = text.split('\n').find((l) => l.startsWith('**Versions** (#778): '));
  assert.match(line, /On a car of a moving train, add `--train <the train issue>` \(#780\)\. Exit 3: that train was admitted on this copy and finishes on it: say the line, then follow `rational-trains\/skills\/train-review\/SKILL\.md`, the copy's own text of this skill, from its step after \*\*Versions\*\*, in place of this one\./);
});
