import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { contextOf, loginEnv, main, noOneCommit, onMain, pinnedAgent, pinnedSaid, release, STAGES } from '../macos-check.mjs';
import { boundaryProblems } from '../../lib/boundary.mjs';
import { agentFile, LABEL_PREFIX, labelOf, minutesOf, renderAgent } from '../../lib/launchd.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { usageUrl } from '../../train/usage.mjs';
import { nameNode, nodeArchive, toolsWithoutNode } from './fixtures/node-archive.mjs';
import { putAll } from './fixtures/laid-release.mjs';
import { copySystem } from './fixtures/product.mjs';

const SCRIPT = fileURLToPath(new URL('../macos-check.mjs', import.meta.url));
const PID = 4242;
const TOKEN = `sk-ant-oat01-${'x'.repeat(40)}`;
const DOMAIN = `gui/${process.getuid?.()}`;
const OTHERS = [`${LABEL_PREFIX}.dispatcher`, `${LABEL_PREFIX}.dispatcher.rtcheck-999`, `${LABEL_PREFIX}.smoke-1`, 'com.apple.example'];
const USAGE_LABEL = `${LABEL_PREFIX}.rtcheck-usage-${PID}`;

/** A launchctl that records every call and lists `STUB_LABELS` and the lines of `STUB_LATER` until each is booted out. */
function standIns() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-193-'));
  const [bin, home, tmp, log, later] = ['bin', 'home', 'tmp', 'calls.log', 'later'].map((n) => path.join(dir, n));
  for (const d of [bin, home, tmp]) fs.mkdirSync(d);
  const launchctl = [
    '#!/bin/sh',
    'echo "$*" >> "$STUB_LOG"',
    'if [ "$1" = list ]; then',
    '  printf "PID\\tStatus\\tLabel\\n"',
    '  for l in $STUB_LABELS $(cat "$STUB_LATER" 2>/dev/null); do grep -qxF "bootout gui/$(id -u)/$l" "$STUB_LOG" || printf -- "-\\t0\\t%s\\n" "$l"; done',
    'fi',
  ].join('\n');
  fs.writeFileSync(path.join(bin, 'launchctl'), `${launchctl}\n`, { mode: 0o755 });
  const env = { PATH: `${bin}:${process.env.PATH}`, STUB_LOG: log, STUB_LATER: later, STUB_LABELS: [...OTHERS, USAGE_LABEL].join(' '), DISPATCH_WORKTREE: '/real/worktree', RT_DEPLOYMENT: 'real' };
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []);
  return { dir, bin, home, tmp, later, env, calls };
}

/** @param {string} cwd @param {string[]} args */
const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

/** @param {ReturnType<typeof standIns>} s @param {any[]} stages */
async function check(s, stages) {
  const lines = [];
  const code = await main([], { kernel: 'darwin', env: s.env, home: s.home, tmp: s.tmp, pid: PID, stages, say: (l) => lines.push(l) });
  return { code, report: lines.join('\n') };
}

test('#193 off macOS the script refuses before any stage, a platform stand-in included', { skip: process.platform === 'darwin' && 'on a Mac it would run' }, () => {
  const s = standIns();
  try {
    const r = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8', env: { ...process.env, ...s.env, TMPDIR: s.tmp, HOME: s.home, RT_PLATFORM_STANDIN: 'darwin' } });
    assert.equal(r.status, 3);
    assert.match(r.stderr, /runs on macOS only, and this is linux: nothing was run/);
    assert.deepEqual(s.calls(), []);
    assert.deepEqual(fs.readdirSync(s.tmp), [], 'no scratch folder was made');
    assert.equal(spawnSync(process.execPath, [SCRIPT, '--force'], { encoding: 'utf8' }).status, 64, 'it reads no flag but --help');
  } finally {
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test("#193 after a stage throws, the cleanup boots out exactly this run's labels, and a stage cannot claim another's", async () => {
  const s = standIns();
  try {
    const stages = [
      { name: 'install', run: async (ctx) => ctx.claim(`${LABEL_PREFIX}.dispatcher`) },
      { name: 'agents', run: async (ctx) => (ctx.claim(labelOf('dispatcher', ctx.dep)), Promise.reject(new Error('planted'))) },
    ];
    const { code, report } = await check(s, stages);
    assert.equal(code, 1);
    assert.match(report, /^FAIL {2}install {3}software\.omicron\.rational-trains\.dispatcher is not this run's label$/m);
    assert.match(report, /^FAIL {2}agents {4}planted$/m);
    const bootouts = s.calls().filter((c) => c.startsWith('bootout '));
    assert.deepEqual(bootouts, [`bootout ${DOMAIN}/${labelOf('dispatcher', `rtcheck-${PID}`)}`, `bootout ${DOMAIN}/${USAGE_LABEL}`]);
    assert.match(report, /^cleanup: PASS \(2 agents booted out, 0 loaded; scratch removed; guard: 5 folders unchanged\)$/m);
  } finally {
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test("#193 a child never gets the shell's DISPATCH_* or RT_* names, which would point it at the real checkout or state", async () => {
  const s = standIns();
  try {
    let env = {};
    await check(s, [{ name: 'agents', run: async (ctx) => ((env = ctx.env), { mark: 'PASS', text: '' }) }]);
    assert.equal(env.DISPATCH_WORKTREE, undefined);
    assert.equal(env.RT_DEPLOYMENT, undefined);
    assert.equal(env.RT_GCP_PROJECT, 'none');
    assert.match(String(env.PATH), /rt-193-/);
  } finally {
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test('#193 a planted change in a guarded folder is a cleanup FAIL naming the path, an untouched one is not named', async () => {
  const s = standIns();
  try {
    fs.mkdirSync(path.join(s.home, '.gstack'));
    fs.writeFileSync(path.join(s.home, '.gstack', 'kept'), 'x');
    const plant = async (ctx) => {
      fs.mkdirSync(path.join(ctx.home, '.rational-trains'));
      fs.writeFileSync(path.join(ctx.home, '.rational-trains', 'planted.json'), '{}');
      return { mark: 'PASS', text: '' };
    };
    const { code, report } = await check(s, [{ name: 'login', run: plant }]);
    assert.equal(code, 2);
    assert.match(report, /^cleanup: FAIL .*guard: ~\/\.rational-trains\/planted\.json changed/m);
    assert.doesNotMatch(report, /\.gstack/);
  } finally {
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test("#193 the stand-ins' fake token and the scratch HOME's path never appear in the report", async () => {
  const s = standIns();
  let scratchHome = '';
  try {
    const stages = [
      { name: 'login', run: async (ctx) => ((scratchHome = ctx.scratchHome), { mark: 'FAIL', text: `token ${TOKEN} in ${ctx.scratchHome}/.claude, home ${ctx.home}` }) },
      { name: 'install', run: async () => Promise.reject(new Error(`refused CLAUDE_CODE_OAUTH_TOKEN=${TOKEN}`)) },
    ];
    const { report } = await check(s, stages);
    assert.ok(scratchHome && !fs.existsSync(scratchHome), 'the scratch folder is gone');
    assert.ok(!report.includes(TOKEN) && !report.includes(scratchHome) && !report.includes(s.home), report);
    assert.match(report, /^FAIL {2}login {5}token \[redacted\] in <scratch>\/home\/\.claude, home ~$/m);
  } finally {
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

// protects: the agents stage cloning a main that bootstrap never moved, which has no dispatcher
test('#339 bootstrap left the product on its install branch: it is switched to main and fast-forwarded, and a bare clone of it carries the dispatcher', async () => {
  const s = standIns();
  try {
    const ctx = contextOf({ env: s.env, home: s.home, pid: PID, tmp: s.tmp });
    const [product, bare, branch] = [path.join(ctx.scratch, 'product'), path.join(ctx.scratch, 'origin.git'), 'rational-trains/install-v0.0.1'];
    fs.mkdirSync(product);
    fs.writeFileSync(path.join(product, 'one'), '1');
    git(product, 'init', '-q', '-b', 'main');
    git(product, 'add', '-A');
    git(product, 'commit', '-qm', 'first');
    git(product, 'switch', '-q', '-c', branch);
    fs.mkdirSync(path.join(product, 'rational-trains', 'train'), { recursive: true });
    fs.writeFileSync(path.join(product, 'rational-trains', 'train', 'dispatch.sh'), '#!/bin/sh\n');
    git(product, 'add', '-A');
    git(product, 'commit', '-qm', 'install');
    await onMain(ctx, product, branch);
    assert.equal(git(product, 'symbolic-ref', '--short', 'HEAD'), 'main');
    assert.equal(git(product, 'rev-parse', 'refs/remotes/origin/main'), git(product, 'rev-parse', branch));
    git(ctx.scratch, 'clone', '-q', '--bare', product, bare);
    assert.equal(git(bare, 'cat-file', '-t', 'main:rational-trains/train/dispatch.sh'), 'blob');
  } finally {
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

// protects: the first product's boundary check failing after a copy refresh, which never carries .github
test("#339 the system's own workflow is not a file a product's tree must hold", () => {
  const problems = boundaryProblems(['.github/ISSUE_TEMPLATE/autopilot-train.md'], () => '');
  assert.deepEqual(problems.filter((p) => p.startsWith('.github/workflows/')), []);
});

// protects: the terminal usage check passing against the localhost stand-in a shell's GATE_USAGE_URL names
test("#314 the login stage runs on the filtered environment: a shell's GATE_USAGE_URL, RT_* and DISPATCH_* never reach it", () => {
  const s = standIns();
  try {
    const ctx = contextOf({ env: { ...s.env, GATE_USAGE_URL: 'http://localhost:9/api/oauth/usage', GATE_USAGE_CACHE: '/real/cache.json' }, home: s.home, pid: PID, tmp: s.tmp });
    const env = loginEnv(ctx);
    assert.equal(env.GATE_USAGE_URL, undefined);
    assert.doesNotMatch(usageUrl(env), /localhost/);
    assert.equal(env.DISPATCH_WORKTREE, undefined);
    assert.equal(env.RT_DEPLOYMENT, undefined);
    assert.equal(env.RT_GCP_PROJECT, 'none');
    assert.equal(env.GATE_USAGE_CACHE, path.join(ctx.scratch, 'usage-cache.json'));
  } finally {
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

// protects: launchd-macos.test.mjs's throwaway agent left loaded after a Ctrl+C
test('#339 the cleanup boots out the smoke label the tests stage loaded, never one loaded before it', async () => {
  const s = standIns();
  try {
    const planted = path.join(s.dir, 'plant-macos.test.mjs');
    const body = `fs.appendFileSync(${JSON.stringify(s.later)}, \`${LABEL_PREFIX}.smoke-\${process.pid}\\n\`);`;
    fs.writeFileSync(planted, `import { test } from 'node:test';\nimport fs from 'node:fs';\ntest('plant', () => { ${body} });\n`);
    fs.writeFileSync(path.join(s.bin, 'git'), `#!/bin/sh\necho '${planted}'\n`, { mode: 0o755 });
    const { code, report } = await check(s, STAGES.filter((stage) => stage.name === 'tests'));
    assert.equal(code, 0, report);
    const smoke = fs.readFileSync(s.later, 'utf8').trim();
    const bootouts = s.calls().filter((c) => c.startsWith('bootout '));
    assert.deepEqual(bootouts, [`bootout ${DOMAIN}/${smoke}`, `bootout ${DOMAIN}/${USAGE_LABEL}`].sort());
  } finally {
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

// protects: an install FAIL that named only its effect, bootstrap's own reason swallowed with its output
test("#380 no one commit: the FAIL line carries bootstrap's last line, scrubbed like the rest", async () => {
  const s = standIns();
  try {
    const said = (ctx) => [`bootstrap: o/p (${ctx.scratch}/product), one commit on x`, '  + a plan line', `bootstrap: the skills were not synced: ${ctx.home}/x`, 'Nothing was kept.', ''].join('\n');
    const install = async (ctx) => ({ mark: 'FAIL', text: noOneCommit('rational-trains/install-v0.0.1', said(ctx)) });
    const { report } = await check(s, [{ name: 'install', run: install }]);
    assert.match(report, /^FAIL {2}install {3}bootstrap: no one commit on rational-trains\/install-v0\.0\.1; bootstrap: the skills were not synced: ~\/x$/m);
    assert.equal(noOneCommit('b', ''), 'bootstrap: no one commit on b');
  } finally {
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

// protects: a Mac acceptance run that says PASS where the installed Node reaches neither the tick nor the plugin's server (process)
test('#2680 the release stage builds this tree\'s release, installs it into a home of its own, and passes only where the installed Node alone runs', async () => {
  const s = standIns();
  try {
    const [root, mirror, tools] = ['system', 'nodejs', 'tools'].map((n) => path.join(s.dir, n));
    toolsWithoutNode(tools);
    copySystem(root, { tests: false });
    nameNode(root, nodeArchive(mirror));
    const commit = (/** @type {string} */ what) => (git(root, 'add', '-A'), git(root, 'commit', '-qm', what));
    git(root, 'init', '-q', '-b', 'main');
    commit('the system');
    const more = { RT_NODE_MIRROR: `file://${mirror}` };
    const stage = { name: 'release', run: (/** @type {any} */ ctx) => release(ctx, { root, tools, more }) };
    const good = await check(s, [stage]);
    assert.match(good.report, /^PASS {2}release {3}v\S+ installed ✓ · Node node-\S+ · rt version ✓ · on it alone: the tick ✓, the MCP server ✓$/m);
    assert.deepEqual([good.code, fs.readdirSync(s.home)], [0, []], "the person's home holds nothing of it");

    fs.writeFileSync(path.join(root, 'bin/rt-node'), "#!/bin/sh\necho '{\"serverInfo\":1}'\n", { mode: 0o755 });
    fs.writeFileSync(path.join(root, 'lib/platform.mjs'), 'process.exit(3);\n');
    commit('no Node is reached');
    const bad = await check(s, [stage]);
    assert.deepEqual([bad.code, /the tick ✗, the MCP server ✗$/m.test(bad.report)], [1, true], bad.report);
    assert.deepEqual(STAGES.find((x) => x.name === 'release')?.needs, ['machine']);
  } finally {
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

/** launchd's part of one loaded agent: its state, and a kick that runs the program with the agent's own environment and log. @param {string} dir @param {string} file the agent's plist */
const launchdOf = (dir, file) => `#!${process.execPath}
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { readAgent } from '${systemRoot()}/lib/launchd.mjs';
const [loaded, pid] = ['${dir}/loaded', '${dir}/pid'];
const verb = process.argv[2];
fs.appendFileSync('${dir}/calls', process.argv.slice(2).join(' ') + '\\n');
const running = () => { try { return process.kill(Number(fs.readFileSync(pid, 'utf8')), 0); } catch { return false; } };
if (verb === 'print' && !fs.existsSync(loaded)) { console.error('Could not find service'); process.exitCode = 113; }
if (verb === 'print' && fs.existsSync(loaded)) console.log('\\tstate = ' + (running() ? 'running' : 'not running'));
if (verb === 'bootout') fs.rmSync(loaded, { force: true });
if (verb === 'bootstrap') fs.writeFileSync(loaded, '');
if (verb === 'kickstart') {
  const agent = readAgent(fs.readFileSync('${file}', 'utf8'));
  const log = fs.openSync(agent.log, 'a');
  const child = spawn(agent.program[0], agent.program.slice(1), { detached: true, stdio: ['ignore', log, log], env: agent.env, cwd: '/' });
  fs.writeFileSync(pid, String(child.pid));
  child.unref();
}
`;

// protects: a Mac acceptance run that says PASS where the launcher's agent never ticks, or lost its minutes or environment (process)
test("the agents stage's pinned step moves the scratch agent to the launcher, kicks it once and reads one tick back; a tick that fails is no tick", async () => {
  const s = standIns();
  const was = process.env.RT_PLATFORM_STANDIN;
  try {
    const ctx = contextOf({ env: s.env, home: s.home, pid: PID, tmp: s.tmp });
    const [product, wt] = [path.join(ctx.scratch, 'product'), path.join(ctx.scratch, 'rt-dispatcher')];
    copySystem(path.join(product, 'rational-trains'), { tests: false });
    const tick = `#!/bin/sh\necho 'a line of the tick'\necho "2026-12-26T00:00:00Z | - | - | - | ticked in \$(cat "\${0%/train/dispatch.sh}/VERSION")"\n`;
    putAll(product, { 'rational-trains/train/dispatch.sh': tick, 'rational-trains.product.conf': 'RT_APP_DIR=.\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\nRT_PRODUCT_LABEL=rtcheck\n', '.gitignore': 'rational-trains.env' });
    git(product, 'init', '-q', '-b', 'main');
    git(product, 'add', '-A');
    git(product, 'commit', '-qm', 'install');
    git(product, 'worktree', 'add', '-q', '--detach', wt);

    const label = labelOf('dispatcher', ctx.dep);
    const file = agentFile(ctx.scratchHome, label);
    const agent = { label, program: [path.join(wt, 'rational-trains/train/dispatch.sh'), '--tick'], env: { HOME: ctx.scratchHome, PATH: `${s.bin}:${process.env.PATH}`, RT_OWNERS: 'a & b' }, minutes: minutesOf('4-59/20 * * * *'), log: path.join(ctx.scratch, 'cron.log'), abandonProcessGroup: true, processType: 'Interactive' };
    putAll(path.dirname(file), { [path.basename(file)]: renderAgent(agent) });
    putAll(s.dir, { loaded: '', 'bin/launchctl': launchdOf(s.dir, file) });
    fs.chmodSync(path.join(s.bin, 'launchctl'), 0o755);
    process.env.RT_PLATFORM_STANDIN = 'darwin';

    const good = await pinnedAgent(ctx, product);
    assert.deepEqual([good.moved, good.tick], [true, '2026-12-26T00:00:00Z | - | - | - | ticked in 999.0.0'], `${JSON.stringify(good)}\n${fs.readFileSync(agent.log, 'utf8')}`);
    const calls = fs.readFileSync(path.join(s.dir, 'calls'), 'utf8').split('\n');
    assert.equal(calls.filter((c) => c.startsWith('kickstart ')).length, 1);
    assert.equal(fs.readFileSync(path.join(product, 'rational-trains/VERSION'), 'utf8'), '999.0.0\n', 'its job had ended: the primary checkout is laid');

    const none = ['FAILED: rt tick: release 999.0.0 is not laid', "refused: --tick runs only from the dispatcher's own worktree", 'skipped: the previous tick still runs', 'tick: skipped, this deployment is obsolete'].map((said) => `2026-12-26T00:00:00Z | - | - | - | ${said}`);
    assert.deepEqual([good, ...none.map((tick) => ({ moved: true, tick, why: '' })), { moved: true, tick: '', why: '' }, { moved: false, tick: '', why: 'the launcher is not here' }].map(pinnedSaid), [
      { ok: true, text: 'pinned: rt tick ✓, one tick logged (2026-12-26T00:00:00Z | - | - | - | ticked in 999.0.0)' },
      ...none.map((tick) => ({ ok: false, text: `pinned: rt tick ✓, no tick (${tick})` })),
      { ok: false, text: 'pinned: rt tick ✓, no tick (none in 60 s)' },
      { ok: false, text: 'pinned: rt tick ✗, no tick (the launcher is not here)' },
    ]);
  } finally {
    if (was === undefined) delete process.env.RT_PLATFORM_STANDIN;
    else process.env.RT_PLATFORM_STANDIN = was;
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});
