import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { contextOf, loginEnv, main, noOneCommit, onMain, release, STAGES } from '../macos-check.mjs';
import { boundaryProblems } from '../../lib/boundary.mjs';
import { LABEL_PREFIX, labelOf } from '../../lib/launchd.mjs';
import { usageUrl } from '../../train/usage.mjs';
import { nameNode, nodeArchive, toolsWithoutNode } from './fixtures/node-archive.mjs';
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
