// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { BEFORE_TESTS, BEFORE_TESTS_MAX_AGE_MS, beforeTests, run } from '../static/deps.mjs';
import { copySystem } from './fixtures/product.mjs';

const MARK = 'standin-1420-';
const TOKEN = `${MARK}${randomBytes(8).toString('hex')}`;
const NOT_LINUX = fs.existsSync('/proc/self/environ') ? false : "no /proc here: a process cannot read another's environment";
const made = [];
const tmp = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const sha = (text) => createHash('sha256').update(text).digest('hex');
const alert = (severity) => ({ security_advisory: { severity }, dependency: { package: { name: `pkg-${severity}` }, manifest_path: 'package-lock.json' } });

const readProc = (pid, file) => fs.readFileSync(`/proc/${pid}/${file}`, 'utf8').split('\0');
function parentOf(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    return Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
  } catch {
    return 0;
  }
}
function isRun(pid) {
  try {
    return readProc(pid, 'cmdline').some((a) => a.endsWith('run-tests.sh'));
  } catch {
    return false;
  }
}
// A subshell keeps the script's command line: the root is the topmost of this run's, never an outer run's.
function runTree() {
  const chain = [process.pid];
  while (chain.at(-1) > 1) chain.push(parentOf(chain.at(-1)));
  let top = chain.findIndex(isRun);
  while (top >= 0 && top + 1 < chain.length && isRun(chain[top + 1])) top += 1;
  const tree = new Set(top >= 0 ? chain.slice(0, top + 1) : []);
  const parents = fs.readdirSync('/proc').filter((p) => /^\d+$/.test(p)).map((p) => [Number(p), parentOf(p)]);
  for (let size = -1; size !== tree.size; ) {
    size = tree.size;
    for (const [pid, ppid] of parents) if (tree.has(ppid)) tree.add(pid);
  }
  return { root: top >= 0 ? chain[top] : null, ancestors: top, tree };
}
function stateOf(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat[stat.lastIndexOf(')') + 2];
  } catch {
    return 'gone';
  }
}
// An ended process (gone, or a zombie its parent has not reaped, which reads EACCES) holds nothing; one caught mid-exec is read again.
function readable(pid, file) {
  for (const end = Date.now() + 5000; ; ) {
    try {
      return readProc(pid, file);
    } catch (error) {
      if (['ENOENT', 'ESRCH'].includes(error.code) || ['Z', 'gone'].includes(stateOf(pid))) return [];
      if (Date.now() > end) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
}
function heldIn(tree, mark) {
  const holds = (entries) => entries.some((e) => e.startsWith('RT_GITHUB_ALERTS_TOKEN=') || e.includes(mark));
  const out = { held: [], unread: [], stage: false };
  for (const pid of tree) {
    try {
      if (holds(readable(pid, 'environ')) || holds(readable(pid, 'cmdline'))) out.held.push(pid);
      out.stage ||= readable(pid, 'cmdline').join(' ').includes('static/run.mjs --child');
    } catch {
      out.unread.push(pid);
    }
  }
  return { ...out, self: holds(Object.entries(process.env).map(([k, v]) => `${k}=${v}`)) };
}
/** @param {string} mark */
async function probe(mark) {
  const [where, wait] = process.argv.slice(2);
  const dir = String(process.env.PROBE_DIR);
  for (const end = Date.now() + Number(process.env.PROBE_MS); wait && Date.now() < end && !fs.existsSync(path.join(dir, 'npm-started')); ) await new Promise((r) => setTimeout(r, 100));
  const { root, ancestors, tree } = runTree();
  fs.writeFileSync(path.join(dir, `${where}.json`), JSON.stringify({ root, ancestors, tree: tree.size, ...heldIn(tree, mark) }));
  if (wait) fs.writeFileSync(path.join(dir, `${where}.done`), '');
}
const PROBE = ["import fs from 'node:fs';", "import path from 'node:path';", `const readProc = ${readProc};`, parentOf, isRun, runTree, stateOf, readable, heldIn, `await (${probe})(${JSON.stringify(MARK)});`, ''].join('\n');

const NPM = `#!/usr/bin/env bash
[ "$1" = outdated ] || exit 2
: > "$PROBE_DIR/npm-started"
end=$(( $(date +%s) + PROBE_MS / 1000 ))
until { [ -e "$PROBE_DIR/lane.done" ] && [ -e "$PROBE_DIR/suite.done" ]; } || [ "$(date +%s)" -gt "$end" ]; do sleep 0.1; done
echo '{}'
`;
const GITHUB = `import { createHash } from 'node:crypto';
import fs from 'node:fs';
const real = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  if (!String(url).startsWith('https://api.github.com/')) return real(url, init);
  fs.appendFileSync(process.env.PROBE_DIR + '/github.txt', createHash('sha256').update(String(init.headers?.authorization)).digest('hex') + '\\n');
  return new Response(${JSON.stringify(JSON.stringify([alert('high'), alert('critical')]))}, { status: 200 });
};
`;

function scratchProduct() {
  const src = path.join(tmp('rt-1420-src-'), 'product');
  copySystem(path.join(src, 'rational-trains'), { tests: false, skip: (rel) => rel === 'quality/write-test-run.mjs' });
  fs.cpSync(path.join(import.meta.dirname, 'fixtures/blank-product'), src, { recursive: true });
  for (const lane of ['ci', 'cloud-reviewer']) {
    fs.mkdirSync(path.join(src, `rational-trains/${lane}/test`), { recursive: true });
    fs.writeFileSync(path.join(src, `rational-trains/${lane}/test/a.test.mjs`), "import { test } from 'node:test';\ntest('a', () => {});\n");
  }
  fs.appendFileSync(path.join(src, 'rational-trains.product.conf'), 'RT_STATIC_BASELINES=.rational/baseline\n');
  fs.mkdirSync(path.join(src, '.rational/baseline'), { recursive: true });
  fs.writeFileSync(path.join(src, '.rational/baseline/deps.json'), JSON.stringify({ tool: 'deps', mode: 'report', rules: {}, reportOnly: {} }));
  fs.writeFileSync(path.join(src, 'package-lock.json'), JSON.stringify({ name: 'blank-product', lockfileVersion: 3, requires: true, packages: { '': { name: 'blank-product' } } }));
  fs.writeFileSync(path.join(src, 'lanes.json'), JSON.stringify([{ name: 'probe', command: 'node probe.mjs lane wait' }]));
  fs.writeFileSync(path.join(src, 'probe.mjs'), PROBE);
  return src;
}

// The run's one failure bound: the probes and the npm stand-in wait on each other's files up to it, never on a count of tries.
const RUN_MS = 300_000;
/** @returns {Promise<{ status: number | null, out: string, ws: string }>} */
function runTests(src, env, ms = RUN_MS) {
  const ws = tmp('rt-1420-ws-');
  const child = spawn('bash', ['rational-trains/ci/run-tests.sh', '--workspace', ws], { cwd: src, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const limit = setTimeout(() => process.kill(-child.pid, 'SIGKILL'), ms);
  return new Promise((resolve) => {
    child.on('close', (status) => {
      clearTimeout(limit);
      resolve({ status, out, ws });
    });
  });
}

const filesUnder = (dir) => fs.readdirSync(dir, { withFileTypes: true, recursive: true }).filter((d) => d.isFile()).map((d) => path.join(d.parentPath, d.name));

// protects: no process of the cloud run but the read before the tests ever holds the token, and Dependabot is still counted
test("#1420 run-tests.sh: the product's install, prepare, lane and suite find the token in no ancestor, no sibling and no file", { skip: NOT_LINUX }, async () => {
  const src = scratchProduct();
  const probes = tmp('rt-1420-probes-');
  const bin = tmp('rt-1420-bin-');
  fs.writeFileSync(path.join(bin, 'npm'), NPM, { mode: 0o755 });
  const stub = path.join(tmp('rt-1420-github-'), 'github.mjs');
  fs.writeFileSync(stub, GITHUB);
  const reports = tmp('rt-1420-reports-');
  const rest = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(RUN_|VITEST_|NODE_TEST_CONTEXT$|NODE_OPTIONS$|REPORTS_BUCKET$|BUILD_ID$|RT_GITHUB_ALERTS_TOKEN$|RT_PRODUCT_ROOT$)/.test(k)));
  const env = {
    ...rest,
    HOME: tmp('rt-1420-home-'),
    TMPDIR: tmp('rt-1420-tmp-'),
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    NODE_OPTIONS: `--import=${pathToFileURL(stub).href}`,
    PROBE_DIR: probes,
    PROBE_MS: String(RUN_MS),
    RT_GITHUB_ALERTS_TOKEN: TOKEN,
    RUN_DIR: 'run-1420',
    REPORTS_BUCKET: `folder:${reports}`,
    RUN_APP_ENV_SECRET: 'none',
    RUN_SYSTEM_LANES: 'run',
    RUN_TEST_COMMAND: 'cmd:node probe.mjs suite wait',
    RUN_TEST_REPORT: 'none',
    RUN_TEST_LANES: 'lanes.json',
    RUN_INSTALL_HERE: 'node probe.mjs install',
    RUN_PREPARE_COMMAND: 'node probe.mjs prepare',
  };
  const { status, out, ws } = await runTests(src, env);
  assert.ok(status !== null, out);
  const seen = (where) => JSON.parse(fs.readFileSync(path.join(probes, `${where}.json`), 'utf8'));
  for (const where of ['install', 'prepare', 'lane', 'suite']) {
    const p = seen(where);
    assert.ok(p.root && p.ancestors >= 1, `${where} ran under run-tests.sh: ${JSON.stringify(p)}\n${out}`);
    assert.deepEqual({ self: p.self, held: p.held, unread: p.unread }, { self: false, held: [], unread: [] }, where);
  }
  for (const where of ['lane', 'suite']) assert.ok(seen(where).stage, `${where} looked while the deps adapter ran beside it`);
  assert.deepEqual(fs.readFileSync(path.join(probes, 'github.txt'), 'utf8').trim().split('\n'), [sha(`Bearer ${TOKEN}`)], 'GitHub asked once, with the token, before the tests');
  const deps = JSON.parse(fs.readFileSync(path.join(src, 'report/static/deps.json'), 'utf8'));
  assert.deepEqual([deps.status, deps.reason, deps.rules['dependabot-high'].count, deps.rules['dependabot-critical'].count], ['ok', null, 1, 1], JSON.stringify(deps));
  for (const file of [src, ws, reports, probes].flatMap(filesUnder)) assert.ok(!fs.readFileSync(file, 'latin1').includes(TOKEN), file);
  assert.ok(!out.includes(TOKEN));
});

// protects: the probe above is no empty check: it sees what an unset leaves behind, and a sibling that holds the token
test('#1420 the probe: an ancestor that unset the token and a sibling given it are both found', { skip: NOT_LINUX }, () => {
  const dir = tmp('rt-1420-control-');
  fs.writeFileSync(path.join(dir, 'probe.mjs'), PROBE);
  fs.writeFileSync(path.join(dir, 'run-tests.sh'), `unset RT_GITHUB_ALERTS_TOKEN\nRT_GITHUB_ALERTS_TOKEN=${MARK}sibling sleep 30 &\necho $! > sleep.pid\nnode probe.mjs control\nkill $!\n`);
  const shell = spawnSync('bash', ['run-tests.sh'], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, PROBE_DIR: dir, RT_GITHUB_ALERTS_TOKEN: TOKEN } });
  assert.equal(shell.status, 0, shell.stderr);
  const p = JSON.parse(fs.readFileSync(path.join(dir, 'control.json'), 'utf8'));
  assert.equal(p.self, false, 'the unset took it out of what the probe inherited');
  assert.deepEqual(p.held.sort(), [shell.pid, Number(fs.readFileSync(path.join(dir, 'sleep.pid'), 'utf8'))].sort());
});

// protects: the stage counts the half read before the tests and never asks GitHub; a slow GitHub or a broken file is "did not run"
test('#1420 deps: the half read before the tests, bounded, and the stage reading it', async () => {
  const dir = tmp('rt-1420-deps-');
  fs.writeFileSync(path.join(dir, 'package-lock.json'), '{}');
  const asked = [];
  const github = async (url, { headers }) => (asked.push(headers.authorization), { status: 200, ok: true, json: async () => [alert('low')], headers: { get: () => null } });
  await beforeTests(path.join(dir, BEFORE_TESTS), { env: { RT_GITHUB_ALERTS_TOKEN: TOKEN }, fetch: github });
  assert.deepEqual(asked, [`Bearer ${TOKEN}`]);
  assert.ok(!fs.readFileSync(path.join(dir, BEFORE_TESTS), 'utf8').includes(TOKEN));
  const ctx = { root: dir, reportDir: dir, exec: async (cmd) => (cmd === 'npm' ? { code: 0, stdout: '{}', stderr: '' } : assert.fail(`${cmd} was asked`)) };
  const never = () => assert.fail('the stage asked GitHub');
  const counted = await run(ctx, { env: { RT_GITHUB_ALERTS_TOKEN: TOKEN }, fetch: never, repo: 'o/r' });
  assert.deepEqual([counted.reason, counted.findings.filter((f) => f.rule === 'dependabot-low' && f.count === undefined).length], [null, 1]);

  const slow = await beforeTests(path.join(dir, 'slow.json'), { env: { RT_GITHUB_ALERTS_TOKEN: TOKEN }, fetch: () => new Promise(() => {}), ms: 20 });
  assert.equal(slow.skipped, 'did not run: GitHub did not answer within 0.02 s');
  assert.match((await beforeTests(path.join(dir, 'none.json'), { env: {}, fetch: never })).skipped, /^not applicable: no token/, 'no token: gh is never asked');
  fs.writeFileSync(path.join(dir, BEFORE_TESTS), 'not json');
  assert.match((await run(ctx, { fetch: never })).reason, /^dependabot did not run: dependabot\.json cannot be read \(not JSON\)$/);
  fs.writeFileSync(path.join(dir, BEFORE_TESTS), '{"findings":"x"}');
  assert.match((await run(ctx, { fetch: never })).reason, /^dependabot did not run: dependabot\.json holds no half$/);
});

// protects: [1818-445d0f] a past run's dependabot.json, left in a reused report folder, counted as this run's alerts
test("[1818-445d0f] deps: a half older than BEFORE_TESTS_MAX_AGE_MS is a past run's, read afresh or skipped with the reason", async () => {
  const dir = tmp('rt-1462-deps-');
  fs.writeFileSync(path.join(dir, 'package-lock.json'), '{}');
  const file = path.join(dir, BEFORE_TESTS);
  fs.writeFileSync(file, JSON.stringify({ findings: [{ rule: 'dependabot-critical', severity: 'critical', file: 'pkg-past' }] }));
  const aged = (/** @type {number} */ ms) => fs.utimesSync(file, (Date.now() - ms) / 1000, (Date.now() - ms) / 1000);
  aged(BEFORE_TESTS_MAX_AGE_MS + 60_000);
  const ctx = { root: dir, reportDir: dir, exec: async (cmd) => (cmd === 'npm' ? { code: 0, stdout: '{}', stderr: '' } : { code: 1, stdout: '', stderr: '' }) };
  const named = (r) => r.findings.filter((f) => f.file).map((f) => f.file);
  const github = async () => ({ status: 200, ok: true, json: async () => [alert('low')], headers: { get: () => null } });
  const afresh = await run(ctx, { env: { RT_GITHUB_ALERTS_TOKEN: TOKEN }, fetch: github, repo: 'o/r' });
  assert.deepEqual([afresh.reason, named(afresh)], [null, ['pkg-low']]);
  const never = () => assert.fail('GitHub was asked with no token');
  assert.match((await run(ctx, { env: {}, fetch: never, repo: 'o/r' })).reason, /^dependabot not applicable: no token/);
  aged(BEFORE_TESTS_MAX_AGE_MS - 60_000);
  assert.deepEqual(named(await run(ctx, { env: {}, fetch: never, repo: 'o/r' })), ['pkg-past'], "within the age it is this run's half");
});
