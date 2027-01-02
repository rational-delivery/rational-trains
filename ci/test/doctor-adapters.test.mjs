// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CHECKS as GITHUB } from '../../lib/code-host/github/doctor.mjs';
import { CHECKS, checksOf, defaultIo, runChecks } from '../../train/doctor.mjs';
import { productChecks } from '../../train/doctor/product.mjs';
import { materialize, productAdapters, TRUSTED_FILE } from '../static/registry.mjs';
import { runStage } from '../static/run.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const FIXTURE = path.join(ROOT, 'ci/test/fixtures/doctor-product');
const STANDIN = path.join(ROOT, 'ci/test/fixtures/seams/adapter.mjs');
const FOLDER = '.rational/adapters';
const made = [];
after(() => made.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
const scratch = (/** @type {string} */ prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => execFileSync('git', ['-c', 'user.name=Doctor Test', '-c', 'user.email=doctor@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString('utf8').trim();

/** @param {Record<string, string>} values @returns {any} */
const settingsOf = (values) => ({ get: (/** @type {string} */ key) => values[key] ?? null });

/**
 * A stand-in machine for the code host's checks: `shell` where `command -v` finds a command, `jobs` the scheduled jobs' PATH's, `said` each gh call's answer.
 * @param {{ shell?: Record<string, string>, jobs?: Record<string, string>, said?: Record<string, string>, platform?: string, env?: Record<string, string>, settings?: Record<string, string>, wsl?: boolean }} [o]
 */
function machine({ shell = { gh: '/usr/bin/gh' }, jobs = shell, said = {}, platform = 'linux', env = {}, settings = {}, wsl = false } = {}) {
  /** @type {string[][]} */
  const ran = [];
  const io = defaultIo({
    env: { HOME: '/home/u', USER: 'u', RT_PLATFORM_STANDIN: platform, ...env },
    root: '/home/u/code/product',
    wsl,
    settings: () => settingsOf(settings),
    run: (cmd, args) => {
      ran.push([cmd, ...args]);
      if (cmd === 'sh') {
        const at = args.length === 5 ? jobs[args[4]] : shell[args[3]];
        return { status: at ? 0 : 1, stdout: at ? `${at}\n` : '', stderr: '' };
      }
      const out = said[[cmd, ...args].join(' ')];
      return { status: out == null ? 1 : 0, stdout: out ?? '', stderr: '' };
    },
  });
  return { io, ran };
}

const LOGGED = (/** @type {string} */ scopes) => `github.com\n  ✓ Logged in to github.com account acme (keyring)\n  - Active account: true\n  - Token scopes: ${scopes}\n`;
const READ = { 'gh --version': 'gh version 2.63.0 (2024-11-27)\n', 'gh api repos/acme/shop --jq .full_name': 'acme/shop\n' };
const NAMED = { repoOwner: 'acme', repoName: 'shop' };
const rows = (/** @type {ReturnType<typeof machine>} */ m) => Object.fromEntries(runChecks(m.io, CHECKS.filter((c) => c.source === 'code-host')).checks.map((r) => [r.id, r]));

test("the code host's checks: gh installed, signed in with the scopes the enabled operations need, the repository read, no account of the factory's own; each FAIL with its fix", () => {
  // protects: the Done-when's first line, the three GitHub checks ok and each FAIL with its fix: line
  assert.deepEqual(CHECKS.filter((c) => c.source === 'code-host').map((c) => c.id), GITHUB.map((c) => c.id));
  const good = rows(machine({ said: { ...READ, 'gh auth status': LOGGED("'repo', 'project'") }, settings: { ...NAMED, boardNumber: '2' } }));
  assert.deepEqual(Object.values(good).map((r) => [r.id, r.level, r.found, r.source]), [['github.gh', 'ok', '2.63.0', 'code-host'], ['github.login', 'ok', 'with repo and project', 'code-host'], ['github.repository', 'ok', 'read', 'code-host'], ['github.account', 'ok', good['github.account'].found, 'code-host']]);
  const none = rows(machine({ shell: {}, settings: NAMED }))['github.gh'];
  assert.deepEqual([none.level, none.found, none.fix], ['fail', 'not on the PATH', 'sudo apt install gh']);
  assert.equal(rows(machine({ shell: {}, platform: 'darwin', settings: NAMED }))['github.gh'].fix, 'brew install gh');
  const out = rows(machine({ said: { ...READ, 'gh auth status': 'You are not logged into any GitHub hosts. To log in, run: gh auth login\n' }, settings: NAMED }))['github.login'];
  assert.deepEqual([out.level, out.found, out.fix], ['fail', 'not signed in to github.com', 'gh auth login']);
  const board = rows(machine({ said: { ...READ, 'gh auth status': LOGGED("'repo', 'workflow'") }, settings: { ...NAMED, boardNumber: '2' } }))['github.login'];
  assert.deepEqual([board.level, board.found, board.fix], ['fail', 'without the project scope', 'gh auth refresh -s project']);
  const bare = rows(machine({ said: { ...READ, 'gh auth status': LOGGED("'gist'") }, settings: NAMED }))['github.login'];
  assert.deepEqual([bare.level, bare.fix], ['fail', 'gh auth refresh -s repo']);
});

test('a boardless installation with a token lacking project passes; GH_TOKEN set counts as signed in, its scopes unread; no repository named yet is a warn', () => {
  // protects: the grill's G6, scope requirements by the enabled operations; a person before the wizard is warned, never failed
  for (const boardNumber of [undefined, 'none']) {
    const m = machine({ said: { ...READ, 'gh auth status': LOGGED("'repo', 'read:org'") }, settings: { ...NAMED, ...(boardNumber ? { boardNumber } : {}) } });
    assert.deepEqual(runChecks(m.io, CHECKS.filter((c) => c.source === 'code-host')).status, 0, String(boardNumber));
    assert.equal(rows(m)['github.login'].found, 'with repo');
  }
  const token = machine({ env: { GH_TOKEN: 'a-stand-in' }, said: READ, settings: { ...NAMED, boardNumber: '2' } });
  assert.deepEqual([rows(token)['github.login'].level, rows(token)['github.login'].found], ['ok', 'GH_TOKEN set, its scopes not read']);
  assert.ok(!token.ran.some((c) => c.join(' ') === 'gh auth status'), 'gh auth status is never asked with GH_TOKEN set');
  const unnamed = rows(machine({ said: { ...READ, 'gh auth status': LOGGED("'repo'") } }))['github.repository'];
  assert.deepEqual([unnamed.level, unnamed.found], ['warn', 'the settings name no repository yet']);
  assert.match(String(unnamed.fix), /train\/setup\/wizard\.mjs --only deployment$/);
  const moved = rows(machine({ said: { ...READ, 'gh auth status': LOGGED("'repo'"), 'gh api repos/acme/shop --jq .full_name': 'acme/other\n' }, settings: NAMED }))['github.repository'];
  assert.deepEqual([moved.level, moved.found], ['fail', 'GitHub answered with another repository (renamed or moved?)']);
  assert.ok(![moved.found, moved.fix, unnamed.found].some((t) => String(t).includes('acme/shop')), "the repository's name is a setting's value, never printed");
});

test("on WSL a gh found under /mnt/ is Windows' own, a FAIL; on macOS one the scheduled jobs' PATH cannot find is a FAIL", () => {
  // protects: the trains' jobs run a gh the person's shell hides from them
  const windows = rows(machine({ shell: { gh: '/mnt/c/Program Files/GitHub CLI/gh.exe' }, wsl: true, settings: NAMED }))['github.gh'];
  assert.deepEqual([windows.level, windows.fix], ['fail', "sudo apt install gh, the distribution's own, never Windows' gh.exe"]);
  const mac = rows(machine({ platform: 'darwin', shell: { gh: '/Users/u/bin/gh' }, jobs: {}, said: READ, settings: NAMED }))['github.gh'];
  assert.deepEqual([mac.level, mac.found, mac.fix], ['fail', "on the shell's PATH only, at /Users/u/bin/gh, not on the scheduled jobs'", 'brew install gh']);
});

/** A copy of the fixture product, committed, `writes` added under its doctor folder; `bin` holds a stand-in pnpm. @param {Record<string, unknown>} [writes] */
function product(writes = {}) {
  const root = scratch('rt-doctor-product-');
  fs.cpSync(FIXTURE, root, { recursive: true });
  for (const [file, value] of Object.entries(writes)) fs.writeFileSync(path.join(root, FOLDER, 'doctor', file), typeof value === 'string' ? value : JSON.stringify(value));
  git(root, 'init', '-q');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'the product');
  const bin = scratch('rt-doctor-bin-');
  fs.writeFileSync(path.join(bin, 'pnpm'), '#!/bin/sh\necho 10.20.0\n', { mode: 0o755 });
  return { root, bin };
}

/** The doctor's io in the product, its own environment and the product's settings. @param {{ root: string, bin: string }} p @param {Record<string, string>} [env] @param {Record<string, string>} [settings] */
const productIo = (p, env = {}, settings = { staticAdapters: FOLDER }) =>
  defaultIo({ env: { PATH: `${p.bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: scratch('rt-doctor-home-'), RT_PLATFORM_STANDIN: 'linux', ...env }, root: p.root, wsl: false, settings: () => settingsOf(settings) });

const result = (/** @type {Record<string, unknown>} */ answer) => ({ contract: 1, kind: 'result', seam: 'doctor', tool: { version: '1', config: null }, ...answer });
/** A doctor declaration run by the seams' stand-in from the result `answer` it writes beside it. @param {string} id @param {Record<string, unknown>} spec @param {string[]} [mode] */
const standIn = (id, spec, mode = [], enforcement = 'enforce') => ({ contract: 1, kind: 'declaration', seam: 'doctor', adapter: { id, version: '1' }, invoke: { profile: 'command', argv: [process.execPath, STANDIN, `./${id}.result`, ...mode] }, enforcement, spec: { label: id, required: true, fix: `the fix of ${id}`, ...spec } });

test("the fixture product's declared checks run: a passing one ok, a failing required one FAIL with its fix, a failing optional one warn, a not-applicable one and another platform's print nothing", () => {
  // protects: the product's seam maps its states as the issue says, each line naming the product as its source
  const p = product({
    'optional.json': standIn('optional', { required: false }),
    'optional.result': result({ state: 'failed', payload: { found: 'too old' } }),
    'reported.json': standIn('reported', {}, [], 'report'),
    'reported.result': result({ state: 'failed', payload: { found: 'too old' } }),
    'elsewhere.json': standIn('elsewhere', {}),
    'elsewhere.result': result({ state: 'not-applicable', reason: 'no app here' }),
    'mac.json': standIn('mac', { platforms: ['darwin'] }),
    'mac.result': result({ state: 'failed', payload: { found: 'never run here' } }),
  });
  const io = productIo(p);
  const ok = runChecks(io, productChecks(io));
  assert.deepEqual(ok.checks.map((r) => [r.id, r.level, r.found, r.fix, r.source]), [
    ['product.node-modules', 'fail', 'missing', 'pnpm install', 'product'],
    ['product.optional', 'warn', 'too old', 'the fix of optional', 'product'],
    ['product.pnpm', 'ok', '10.20.0', null, 'product'],
    ['product.reported', 'warn', 'too old', 'the fix of reported', 'product'],
  ]);
  assert.equal(ok.status, 1);
  fs.mkdirSync(path.join(p.root, 'node_modules'));
  assert.deepEqual(runChecks(io, productChecks(io)).checks.map((r) => [r.label, r.level, r.found]).slice(0, 1), [['node_modules present', 'ok', 'present']]);
  assert.deepEqual(productChecks(productIo(p, {}, {})), [], 'no RT_STATIC_ADAPTERS, no product check');
  assert.deepEqual(productChecks(productIo(p, {}, { staticAdapters: 'none' })), []);
  const unread = defaultIo({ env: { RT_PLATFORM_STANDIN: 'linux' }, root: p.root, wsl: false, settings: () => { throw new Error('a settings file cannot be read'); } });
  assert.deepEqual(runChecks(unread, productChecks(unread)).checks.map((r) => [r.level, r.found]), [['fail', 'they could not be read: a settings file cannot be read']]);
});

test("a product check that times out, writes no result, breaks the table, asks for a secret it was not given or breaks the contract is a FAIL naming it; the doctor goes on", () => {
  // protects: a product's broken check never crashes the doctor or passes quietly, and every other line still prints
  const p = product({
    'slow.json': { ...standIn('slow', { required: false }), invoke: { profile: 'command', argv: [process.execPath, '-e', 'setTimeout(() => {}, 20000)'] } },
    'silent.json': standIn('silent', {}, ['--write-nothing']),
    'silent.result': result({ state: 'passed', payload: { found: 'x' } }),
    'chatty.json': standIn('chatty', {}),
    'chatty.result': result({ state: 'passed', payload: { found: 'line one\nline two' } }),
    'keyed.json': { ...standIn('keyed', {}), invoke: { profile: 'command', argv: [process.execPath, STANDIN, './keyed.result'], secrets: ['RT_DOCTOR_TEST_KEY'] } },
    'keyed.result': result({ state: 'passed', payload: { found: 'x' } }),
    'broken.json': '{ "contract": ',
    'module.json': { ...standIn('module', {}), invoke: { profile: 'module', argv: ['./present.mjs'] } },
    'down.json': standIn('down', {}),
    'down.result': result({ state: 'unavailable', reason: 'the service is down' }),
  });
  const io = productIo(p);
  const before = git(p.root, 'status', '--porcelain', '--untracked-files=all');
  const { checks, status } = runChecks(io, productChecks(io, { limitMs: 1000 }));
  const by = Object.fromEntries(checks.map((r) => [r.id.replace('product.', ''), r]));
  const unrun = (/** @type {string} */ id) => `the product's check ${id} did not run: `;
  assert.equal(status, 1);
  assert.deepEqual(by.slow.level, 'fail', 'a check that did not run fails whatever its required says');
  assert.equal(by.slow.found, `${unrun('slow')}it ran past its limit of 1 s`);
  assert.match(by.silent.found, new RegExp(`^${unrun('silent')}it wrote no result to RT_SEAM_RESULT \\(exit 3: the stand-in wrote nothing\\)$`));
  assert.match(by.chatty.found, /did not run: its result does not hold the contract: \$\.payload\.found: .* does not match/);
  assert.equal(by.keyed.found, `${unrun('keyed')}its secret RT_DOCTOR_TEST_KEY is not set where the factory runs it`);
  assert.match(by.broken.found, /did not run: it cannot be read as JSON/);
  assert.equal(by.module.found, `${unrun('module')}it does not hold the doctor seam's contract: $.invoke.profile: module, which only the static seam runs`);
  assert.equal(by.down.found, `${unrun('down')}it says unavailable: the service is down`);
  for (const id of ['slow', 'silent', 'chatty', 'keyed', 'broken', 'module', 'down']) assert.deepEqual([by[id].level, by[id].fix], ['fail', `${FOLDER}/doctor/${id}.json`], id);
  assert.deepEqual([by.pnpm.level, by['node-modules'].level], ['ok', 'fail'], 'the other lines still print');
  assert.equal(git(p.root, 'status', '--porcelain', '--untracked-files=all'), before, 'the product tree is unchanged');
});

const CANARY = `import fs from 'node:fs';
const i = JSON.parse(fs.readFileSync(process.env.RT_SEAM_INVOCATION, 'utf8'));
const { contract, seam, adapter, source, scope, component, target, environment, channel } = i;
const found = [process.env.RT_DOCTOR_CANARY ?? 'unset', process.env.RT_DOCTOR_GRANTED ?? 'unset'].join(', ');
fs.writeFileSync(process.env.RT_SEAM_RESULT, JSON.stringify({ contract, kind: 'result', seam, adapter, source, scope, component, target, environment, channel, tool: { version: '1', config: null }, state: 'passed', payload: { found } }));
`;

test("a variable set in the doctor's environment and not granted is unreadable by the product's check; a granted one is read", () => {
  // protects: #462 for the doctor seam, a person's token never reaches a product's check it was not declared for
  const p = product({ 'canary.mjs': CANARY, 'canary.json': { ...standIn('canary', {}), invoke: { profile: 'command', argv: ['node', './canary.mjs'], env: ['RT_DOCTOR_GRANTED'] } } });
  const io = productIo(p, { RT_DOCTOR_CANARY: 'leaked', RT_DOCTOR_GRANTED: 'granted' });
  const row = runChecks(io, productChecks(io)).checks.find((r) => r.id === 'product.canary');
  assert.deepEqual([row?.level, row?.found], ['ok', 'unset, granted']);
});

test("R1 C1: the doctor reads RT_STATIC_ADAPTERS from its target's own product file, never from the checkout it runs from", () => {
  // protects: the wizard's --root run dropping the target's required checks and passing on this checkout's settings
  const p = product();
  fs.writeFileSync(path.join(p.root, 'rational-trains.product.conf'), `RT_APP_DIR=.\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\nRT_STATIC_ADAPTERS=${FOLDER}\n`);
  const io = defaultIo({ env: { ...process.env, RT_PLATFORM_STANDIN: 'linux' }, root: p.root, wsl: false });
  assert.deepEqual(productChecks(io).map((c) => c.id), ['product.node-modules', 'product.pnpm']);
});

test('R1 C2: a declaration whose id is any envelope name is found; any other .json in doctor/ is a FAIL naming it, never passed over', () => {
  // protects: a required check silently skipped for an underscore in its file's name
  const p = product({ 'node_modules.json': standIn('node_modules', {}), 'node_modules.result': result({ state: 'passed', payload: { found: 'present' } }), 'Shouty.json': standIn('shouty', {}) });
  const io = productIo(p);
  const by = Object.fromEntries(runChecks(io, productChecks(io)).checks.map((r) => [r.id, r]));
  assert.deepEqual([by['product.node_modules'].level, by['product.node_modules'].found], ['ok', 'present']);
  assert.deepEqual([by['product.Shouty'].level, by['product.Shouty'].fix], ['fail', `${FOLDER}/doctor/Shouty.json`]);
  assert.match(by['product.Shouty'].found, /did not run: its file name is not a name/);
});

test('the three sources in order in one list, and the doctor\'s files name no gh outside the code host\'s adapter', () => {
  // protects: the core list stays vendor-free, and #78's port grows from lib/code-host/
  const io = productIo(product());
  const sources = checksOf(io).map((c) => c.source ?? 'core');
  assert.deepEqual([...new Set(sources)], ['core', 'code-host', 'product']);
  assert.ok(sources.indexOf('code-host') > sources.lastIndexOf('core') && sources.indexOf('product') > sources.lastIndexOf('code-host'));
  const files = ['train/doctor.mjs', ...fs.readdirSync(path.join(ROOT, 'train/doctor')).map((f) => `train/doctor/${f}`)];
  for (const file of files) assert.doesNotMatch(fs.readFileSync(path.join(ROOT, file), 'utf8'), /\bgh\b/, file);
});

test('the static stage ignores a doctor/ sub-folder: its tools are found and run as before, in the working tree and in the merge base copy', async () => {
  // protects: a product's doctor checks never read as static tools, nor shift their names
  const p = product();
  fs.mkdirSync(path.join(p.root, FOLDER, 'lib'));
  fs.writeFileSync(path.join(p.root, FOLDER, 'lib/result.json'), JSON.stringify({ contract: 1, kind: 'result', seam: 'static', tool: { version: 'base', config: null }, state: 'passed', payload: { rules: { F401: { count: 0 } }, total: 0, metrics: {} } }));
  fs.writeFileSync(path.join(p.root, FOLDER, 'lintish.json'), JSON.stringify({ contract: 1, kind: 'declaration', seam: 'static', adapter: { id: 'lintish', version: '1' }, invoke: { profile: 'command', argv: [process.execPath, STANDIN, './lib/result.json'] }, enforcement: 'enforce', spec: { tool: 'lintish', format: 'findings' } }));
  git(p.root, 'add', '-A');
  git(p.root, 'commit', '-q', '-m', 'a static tool beside the doctor checks');
  const tree = productAdapters({ root: p.root, folder: FOLDER, record: null, git: (args) => execFileSync('git', args, { cwd: p.root }) });
  assert.deepEqual([tree.names, tree.shadows], [['lintish'], []]);
  const build = scratch('rt-doctor-build-');
  fs.cpSync(p.root, build, { recursive: true, filter: (from) => path.basename(from) !== '.git' });
  const head = git(p.root, 'rev-parse', 'HEAD');
  materialize({ folder: FOLDER, rev: head, file: path.join(build, TRUSTED_FILE), git: (args) => execFileSync('git', args, { cwd: p.root }), tested: { commit: head, tree: git(p.root, 'rev-parse', 'HEAD^{tree}') } });
  const copy = productAdapters({ root: build });
  assert.deepEqual([copy.names, copy.tampered], [['lintish'], null]);
  const staticDir = scratch('rt-doctor-static-');
  const baselineDir = scratch('rt-doctor-baseline-');
  fs.writeFileSync(path.join(baselineDir, 'lintish.json'), JSON.stringify({ tool: 'lintish', mode: 'enforce', rules: { F401: 0 } }));
  const results = await runStage({ root: build, staticDir, baselineDir: [baselineDir], reportDir: scratch('rt-doctor-report-'), log: () => {}, changed: null, gates: null, adapters: copy });
  assert.deepEqual(results.filter((r) => r.tool === 'lintish').map((r) => [r.status, r.version]), [['ok', 'base']]);
});
