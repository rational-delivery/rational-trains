import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { contextOf, STAGES } from '../macos-check.mjs';
import { labelOf } from '../../lib/launchd.mjs';

const LAUNCHD = fileURLToPath(new URL('../../lib/launchd.mjs', import.meta.url));
const PID = 4343;

/** One stand-in for every Mac tool a stage runs; it keeps its calls, and launchctl's loaded labels, in `state`. */
const STUB = `import fs from 'node:fs';
import path from 'node:path';
const [state, name, ...args] = process.argv.slice(2);
const read = (f, d = '') => (fs.existsSync(path.join(state, f)) ? fs.readFileSync(path.join(state, f), 'utf8') : d);
fs.appendFileSync(path.join(state, 'calls.log'), \`\${name} \${args.join(' ')}\\n\`);
const label = (target) => target.split('/').pop();
const booted = () => read('booted').split('\\n').filter(Boolean);
function find(dir, file) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { const f = find(p, file); if (f) return f; } else if (e.name === file) return p;
  }
  return null;
}
function copy(from, to) {
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const [a, b] = [path.join(from, e.name), path.join(to, e.name)];
    if (e.isDirectory()) { fs.mkdirSync(b, { recursive: true }); copy(a, b); } else fs.copyFileSync(a, b);
  }
}
if (args[0] === '--version' || args[0] === '-V') process.exit(read('missing').split(' ').includes(name) ? 1 : (console.log(name + ' 1.0'), 0));
if (name === 'sw_vers') console.log(read('macos', '14.5'));
if (name === 'claude') console.log('ok');
if (name === 'git' && args[0] === 'status') process.stdout.write(read('dirty'));
if (name === 'git' && args[0] === 'rev-parse') console.log(args.includes('--abbrev-ref') ? 'main' : 'abc1234');
if (name === 'git' && args[2] === 'rev-list') { copy(path.join(state, 'product-files'), args[1]); console.log(read('commits', '1')); }
if (name === 'launchctl' && args[0] === 'bootout') fs.appendFileSync(path.join(state, 'booted'), label(args[1]) + '\\n');
if (name === 'launchctl' && args[0] === 'bootstrap') fs.writeFileSync(path.join(state, 'booted'), booted().filter((l) => l !== path.basename(args[2], '.plist')).join('\\n') + '\\n');
if (name === 'launchctl' && args[0] === 'print') process.exit(booted().includes(label(args[1])) ? 113 : (console.log('state = running'), 0));
if (name === 'launchctl' && args[0] === 'kickstart') {
  const plist = fs.readFileSync(find(read('root'), label(args[1]) + '.plist'), 'utf8');
  fs.appendFileSync(/<key>StandardOutPath<\\/key>\\s*<string>([^<]+)</.exec(plist)[1], 'a tick at the stand-in\\n');
}
`;

/** The product's scripts as bootstrap would leave them, standing in for the system's own. */
function productFiles(dir, node) {
  const files = {
    'rational-trains/ci/copy-integrity.mjs': 'process.exit(Number(process.env.STUB_INTEGRITY ?? 0));\n',
    'rational-trains/train/setup/wizard.mjs': `import fs from 'node:fs';
const root = process.argv[process.argv.indexOf('--root') + 1];
if (process.argv.includes('--plan')) console.log(JSON.stringify({ steps: [{ questions: [{ name: 'deployment.RT_DEPLOYMENT' }, { name: 'deployment.journal' }, { name: 'push', default: true }, { name: 'other', default: 'a' }] }] }));
else fs.writeFileSync(root + '/rational-trains.env', process.env.STUB_CLOUD ? 'RT_GCP_PROJECT=p\\n' : 'RT_GCP_PROJECT=none\\n');
`,
    'rational-trains/train/deployment.mjs': "console.log(\"The product's file\\n  ✅ release files\" + (process.env.STUB_ITEM ? '\\n  ' + process.env.STUB_ITEM : '') + \"\\nThis machine\\n  ✅ node 24\\n  ✅ git\");\n",
    'rational-trains/train/dispatch.sh': `#!/bin/bash\nexec ${node} "$(dirname "$0")/fake-dispatch.mjs" "$@"\n`,
    'rational-trains/train/fake-dispatch.mjs': `import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { agentFile, labelOf, renderAgent } from ${JSON.stringify(LAUNCHD)};
const label = labelOf('dispatcher', process.env.RT_DEPLOYMENT);
const flag = process.argv[2];
if (flag === '--install') {
  fs.mkdirSync(path.dirname(agentFile(process.env.HOME, label)), { recursive: true });
  fs.writeFileSync(agentFile(process.env.HOME, label), renderAgent({ label, program: ['/bin/true'], interval: 60, log: path.join(process.env.HOME, 'dispatch.log') }));
}
if (flag === '--status') console.log('== installed: LaunchAgent ' + label + ' (loaded, 60 s)');
if (flag === '--uninstall') spawnSync('launchctl', ['bootout', 'gui/' + process.getuid() + '/' + label]);
`,
    'rational-trains/train/machine.mjs': '',
    'rational-trains/train/dispatch.mjs': "console.log('deployment ' + process.env.RT_DEPLOYMENT);\n",
  };
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
}

/** A run's context whose tools are the stand-ins, on this process's PATH as well (lib/launchd.mjs runs launchctl from it). */
function mac() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1172-')));
  const [bin, state, home, tmp] = ['bin', 'state', 'home', 'tmp'].map((n) => path.join(dir, n));
  for (const d of [bin, state, home, tmp]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(dir, 'stub.mjs'), STUB);
  for (const tool of ['sw_vers', 'git', 'gh', 'tmux', 'curl', 'claude', 'security', 'plutil', 'launchctl']) {
    fs.writeFileSync(path.join(bin, tool), `#!/bin/sh\nexec ${process.execPath} ${path.join(dir, 'stub.mjs')} ${state} ${tool} "$@"\n`, { mode: 0o755 });
  }
  fs.writeFileSync(path.join(state, 'root'), tmp);
  productFiles(path.join(state, 'product-files'), process.execPath);
  const was = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${was}`;
  const ctx = contextOf({ env: { ...process.env, HOME: home }, home, pid: PID, tmp });
  ctx.env.GATE_USAGE_URL = 'http://127.0.0.1:9/usage';
  const put = (file, text) => fs.writeFileSync(path.join(state, file), text);
  const calls = () => fs.readFileSync(path.join(state, 'calls.log'), 'utf8');
  const done = () => {
    process.env.PATH = was;
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { ctx, put, calls, done };
}

const stage = (name) => /** @type {(ctx: any) => Promise<{ mark: string, text: string }>} */ (STAGES.find((s) => s.name === name)?.run);

// protects: the machine stage's three refusals (an old macOS, a missing tool, a dirty checkout) and its facts
test('#1172 the machine stage', async () => {
  const m = mac();
  try {
    assert.deepEqual(await stage('machine')(m.ctx), { mark: 'PASS', text: '' });
    assert.equal(m.ctx.facts.macos, '14.5');
    assert.equal(m.ctx.facts.branch, 'main');
    m.put('dirty', ' M a.mjs\n');
    assert.match((await stage('machine')(m.ctx)).text, /local changes/);
    m.put('missing', 'tmux claude');
    assert.deepEqual(await stage('machine')(m.ctx), { mark: 'FAIL', text: 'missing: tmux, claude' });
    m.put('macos', '12.7');
    assert.deepEqual(await stage('machine')(m.ctx), { mark: 'FAIL', text: 'macOS 12.7: 13 or newer is needed' });
  } finally {
    m.done();
  }
});

// protects: the login stage reading the Keychain, the usage agent's tick and claude -p, with the usage read kept local
test('#1172 the login stage', async () => {
  const m = mac();
  try {
    const r = await stage('login')(m.ctx);
    assert.match(r.text, /^default ✓ · named: SKIP no named account · usage: terminal [✓✗], agent ✓ · claude -p ✓$/);
    assert.match(m.calls(), /^security find-generic-password -s /m);
    assert.match(m.calls(), new RegExp(`^launchctl kickstart gui/\\d+/.*rtcheck-usage-${PID}$`, 'm'));
  } finally {
    m.done();
  }
});

// protects: [2815-53ea78] the install stage: a ❌ of "The product's file" unnamed in the FAIL, a bootstrap that made no one commit, a failed integrity check, and the wizard's plan answered
test('#1172 the install stage', async () => {
  const m = mac();
  try {
    m.put('commits', '0');
    assert.match((await stage('install')(m.ctx)).text, /^bootstrap: no one commit on rational-trains\/install-v/);
    fs.rmSync(path.join(m.ctx.scratch, 'product'), { recursive: true });

    m.put('commits', '1');
    m.ctx.env.STUB_INTEGRITY = '1';
    assert.deepEqual(await stage('install')(m.ctx), { mark: 'FAIL', text: 'bootstrap: copy-integrity.mjs --check failed' });
    fs.rmSync(path.join(m.ctx.scratch, 'product'), { recursive: true });

    delete m.ctx.env.STUB_INTEGRITY;
    const r = await stage('install')(m.ctx);
    assert.deepEqual(r, { mark: 'PASS', text: 'bootstrap ✓ · wizard ✓ · local ✓ · "The product\'s file" ✓ · "This machine": ✅ node 24 · ✅ git' });
    const answers = JSON.parse(fs.readFileSync(path.join(m.ctx.scratch, 'answers.json'), 'utf8'));
    assert.deepEqual(answers, { 'deployment.RT_DEPLOYMENT': `rtcheck-${PID}`, 'deployment.journal': 'local', push: 'no' });
    fs.rmSync(path.join(m.ctx.scratch, 'product'), { recursive: true });

    m.ctx.env.STUB_ITEM = '❌ the version line: not given';
    const bad = await stage('install')(m.ctx);
    assert.deepEqual([bad.mark, bad.text.includes(`"The product's file" ✗ (❌ the version line: not given) · "This machine"`)], ['FAIL', true], bad.text);
    delete m.ctx.env.STUB_ITEM;
    fs.rmSync(path.join(m.ctx.scratch, 'product'), { recursive: true });

    m.ctx.env.STUB_CLOUD = '1';
    assert.match((await stage('install')(m.ctx)).text, /^bootstrap ✓ · wizard ✓ · local ✗/);
  } finally {
    m.done();
  }
});

// protects: the agents stage: the dispatcher loaded and ticking, the watchdog loaded, the schedule naming the deployment, the pinned step's verdict, both unloaded
test('#1172 the agents stage', async () => {
  const m = mac();
  try {
    const product = path.join(m.ctx.scratch, 'product');
    productFiles(product, process.execPath);
    const pinned = (tick, why = '') => ({ pinned: async () => ({ moved: tick !== '', tick, why }) });
    const r = await stage('agents')(m.ctx, pinned('a pinned tick'));
    assert.deepEqual(r, { mark: 'PASS', text: 'dispatcher ✓ loaded, one tick logged ("a tick at the stand-in") · watchdog ✓ loaded · schedule ✓ · pinned: rt tick ✓, one tick logged (a pinned tick) · both unloaded ✓' });
    const still = await stage('agents')(m.ctx, pinned('', 'the tick still runs'));
    assert.deepEqual([still.mark, still.text.includes('schedule ✓ · pinned: rt tick ✗, no tick (the tick still runs) · both unloaded ✓')], ['FAIL', true], still.text);
    assert.deepEqual([...m.ctx.labels].sort(), [labelOf('dispatcher', `rtcheck-${PID}`), labelOf('watchdog', `rtcheck-${PID}`)].sort());

    m.put('booted', `${labelOf('watchdog', `rtcheck-${PID}`)}\n`);
    assert.match((await stage('agents')(m.ctx, pinned('a pinned tick'))).text, /watchdog ✗ loaded/);
  } finally {
    m.done();
  }
});
