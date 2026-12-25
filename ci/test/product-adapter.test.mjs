// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { adapterProblems } from '../../lib/seams/validate.mjs';
import { JS, managerOf as adapterManager, selection, wordsOf } from '../../lib/seams/product-adapter.mjs';
import { ConfigError, loadSettings, PRODUCT_FILE } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { productFiles } from '../../train/setup/bootstrap.mjs';
import { questions, step } from '../../train/setup/steps/40-product.mjs';
import { main } from '../../train/setup/wizard.mjs';
import { installVerdict } from '../../train/deployment.mjs';
import { DOCKERFILE, managerOf, runnerTag } from '../runner-tag.mjs';
import { copySystem } from './fixtures/product.mjs';
import { lockfileAt, lockfilePackages, lockfilesNamed, run as osv, scannedLockfile } from '../static/osv.mjs';

const RT = systemRoot();
const read = (rel) => fs.readFileSync(path.join(RT, rel), 'utf8');
const RUN_TESTS = read('ci/run-tests.sh').split('\n');
const CLOUD_TEST = read('ci/cloud-test.sh');
const BUILD = read('ci/cloudbuild-tests.yaml');
const LOCAL_RUN = read('ci/local-run.sh');
const BLANK = path.join(RT, 'ci/test/fixtures/blank-product');
const PNPM_LOCK = "lockfileVersion: '9.0'\n\npackages:\n\n  left-pad@1.3.0:\n    resolution: {integrity: sha512-x}\n";
const NPM_LOCK = JSON.stringify({ name: 'rd-site', lockfileVersion: 3, packages: { '': { name: 'rd-site' }, 'node_modules/left-pad': { version: '1.3.0' } } }, null, 2);
const BOTH = "the repository's root has both pnpm-lock.yaml and package-lock.json: the runner's image installs by one lockfile, and stops rather than pick one. Remove the one the product does not use";
const NEITHER = `the repository's root has no product adapter: RT_PRODUCT_ADAPTER is unset and no adapter's lockfile is at the root, so none tells how the product installs. Set RT_INSTALL_COMMAND in ${PRODUCT_FILE} (or none: the product installs nothing)`;

const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
/** @param {Record<string, string>} files @param {{ blank?: boolean }} [o] */
function root(files, { blank = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1935-'));
  made.push(dir);
  if (blank) {
    fs.cpSync(BLANK, dir, { recursive: true });
    for (const rel of ['VERSION', 'CHANGELOG.md']) fs.writeFileSync(path.join(dir, rel), /** @type {string} */ (productFiles(dir).add[rel]));
  }
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

/** @param {string} dir @param {Record<string, string>} [env] */
function wizardIo(dir, env = {}) {
  const said = [];
  return {
    text: () => said.join('\n'),
    io: {
      root: dir,
      home: '/nonexistent',
      env,
      dryRun: false,
      tty: false,
      run: () => ({ status: 0, stdout: '', stderr: '' }),
      gh: () => assert.fail('gh was asked'),
      say: (/** @type {string} */ line) => said.push(line),
      ask: async () => false,
      settings: () => loadSettings({ env: {}, root: null, localDir: null, repoRoot: dir }),
    },
  };
}
/** @param {string} dir @param {Record<string, string>} [env] */
async function wizard(dir, env = {}) {
  const facts = /** @type {any} */ (await step.detect(wizardIo(dir, env).io, { facts: {}, steps: [] }));
  const w = wizardIo(dir, env);
  const status = await main(['--only', 'product'], { io: /** @type {any} */ (w.io), steps: [step] });
  return { facts, asked: questions(facts).some((q) => q.id === 'RT_INSTALL_COMMAND'), status, text: w.text() };
}

/** run-tests.sh's words: from `pm=` to the `fi` that closes their question. @returns {string} */
function wordsBlock() {
  const from = RUN_TESTS.indexOf('pm=');
  const to = RUN_TESTS.findIndex((l, i) => i > from && l === 'fi');
  assert.ok(from >= 0 && to > from, "run-tests.sh asks the adapter's words");
  return RUN_TESTS.slice(from, to + 1).join('\n');
}
/** @param {string} dir @param {Record<string, string>} env @param {string} code @param {string} [rt] the system, a copy inside `dir` where RT_PRODUCT_ROOT names it */
const bash = (dir, env, code, rt = RT) =>
  spawnSync('bash', ['-c', `set -uo pipefail\nrt=${rt}\napp=.\nlane_scripts=1\nsuite_command=\nsuite_report=\n${code}`], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, ...env } });
/** @param {string} dir @param {Record<string, string>} [env] @param {string} [rt] */
function testRun(dir, env = {}, rt = RT) {
  const out = bash(dir, env, `${wordsBlock()}\nprintf '%s|%s|%s\\n' "$pm" "$run_sep" "\${vitest_bin[*]}"`, rt);
  return out.status === 0 ? out.stdout.trim() : { refused: out.stderr.trim() };
}

/** The manager as runner-tag.mjs decided it before #1935, kept verbatim. @param {string} dir @param {string | null} [install] */
function managerBefore(dir, install = null) {
  if (install != null) return 'npm';
  const [pnpm, npm] = ['pnpm-lock.yaml', 'package-lock.json'].map((rel) => fs.existsSync(path.join(dir, rel)));
  if (pnpm && npm) throw new ConfigError(BOTH);
  if (!pnpm && !npm) throw new ConfigError(NEITHER);
  return npm ? 'npm' : 'pnpm';
}
/** run-tests.sh's words before #1935, by the manager. @param {string} pm */
const wordsBefore = (pm) => (pm === 'npm' ? 'npm|--|npx vitest' : 'pnpm||pnpm exec vitest');

test('[1935-724ddb] four roots: the wizard, the deployment check, OSV and the test run agree on each', async () => {
  const cases = [
    { name: 'pnpm only', files: { 'pnpm-lock.yaml': PNPM_LOCK }, adapter: 'js', wizard: { asked: false, lockfile: 'pnpm', filters: true, status: 0 }, deployment: { ok: true, note: "unset: by the root's lockfile (pnpm)" }, osv: { file: 'pnpm-lock.yaml', format: 'pnpm-lock' }, run: 'pnpm||pnpm exec vitest' },
    { name: 'package-lock only', files: { 'package-lock.json': NPM_LOCK }, adapter: 'js', wizard: { asked: false, lockfile: 'npm', filters: false, status: 0 }, deployment: { ok: true, note: "unset: by the root's lockfile (npm)" }, osv: { file: 'package-lock.json', format: 'npm-lock' }, run: 'npm|--|npx vitest' },
    { name: 'both', files: { 'pnpm-lock.yaml': PNPM_LOCK, 'package-lock.json': NPM_LOCK }, adapter: 'js', wizard: { asked: false, lockfile: 'pnpm', filters: true, status: 1, says: BOTH }, deployment: { ok: false, note: BOTH }, osv: BOTH, run: { refused: `runner-tag: ${BOTH}` } },
    { name: 'neither', files: {}, adapter: null, wizard: { asked: true, lockfile: null, filters: false, status: 1, says: "no product adapter at your product's root, so how it installs is not known" }, deployment: { ok: false, note: null }, osv: { notApplicable: 'no product adapter: the root holds none of pnpm-lock.yaml, package-lock.json, npm-shrinkwrap.json, yarn.lock' }, run: { refused: `runner-tag: ${NEITHER}` } },
  ];
  for (const c of cases) {
    const dir = root(c.files, { blank: true });
    assert.equal(selection(dir, null).adapter?.id ?? null, c.adapter, `${c.name}: the adapter`);
    const verdict = installVerdict(dir, null);
    assert.equal(verdict.ok, c.deployment.ok, `${c.name}: the deployment check`);
    if (c.name === 'neither') assert.match(String(verdict.note), new RegExp(`^${NEITHER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}; node \\S*train/setup/wizard\\.mjs --only product asks it$`), c.name);
    else assert.equal(verdict.note, c.deployment.note, c.name);
    if (typeof c.osv === 'string') assert.throws(() => scannedLockfile(dir, null), (error) => error instanceof ConfigError && error.message === c.osv, c.name);
    else assert.deepEqual(scannedLockfile(dir, null), c.osv, `${c.name}: OSV`);
    assert.deepEqual(testRun(dir), c.run, `${c.name}: the test run`);
    if (c.name !== 'neither' && c.name !== 'both') assert.equal(c.run, wordsBefore(managerBefore(dir)), `${c.name}: the test run's words, as before`);
    const said = await wizard(dir);
    assert.deepEqual([said.asked, said.facts.lockfile, said.facts.filters, said.status], [c.wizard.asked, c.wizard.lockfile, c.wizard.filters, c.wizard.status], `${c.name}: the wizard\n${said.text}`);
    if (c.wizard.says) assert.ok(said.text.includes(`❌ ${c.wizard.says}`), `${c.name}: the wizard says it\n${said.text}`);
  }
});

const COMMENT = { '.mjs': { line: /^\s*(?:\/\/|\/\*|\*)/, tail: /\s\/\/\s.*$/ }, '.sh': { line: /^\s*#/, tail: /\s#\s.*$/ } };
/** @param {string} text @param {'.mjs' | '.sh'} ext @returns {string[]} its lines, each comment taken out */
const stripped = (text, ext) => text.split('\n').map((line) => (COMMENT[ext].line.test(line) ? '' : line.replace(COMMENT[ext].tail, '')));
const NAMED = /pnpm-lock\.yaml|package-lock\.json|pnpm exec|\bnpx\b/;

test('[1935-c46303] the readers name no lockfile and no JavaScript runner of their own, outside a comment', () => {
  const readers = ['train/setup/steps/40-product.mjs', 'train/deployment.mjs', 'ci/static/osv.mjs', 'ci/run-tests.sh', 'ci/local-run.sh', 'lib/settings.mjs'];
  const found = readers.flatMap((rel) => stripped(read(rel), /** @type {'.mjs' | '.sh'} */ (path.extname(rel))).flatMap((line, i) => (NAMED.test(line) ? [`${rel}:${i + 1}: ${line.trim().slice(0, 120)}`] : [])));
  assert.deepEqual(found, []);
  assert.deepEqual(stripped('# pnpm exec vitest\nnpx vitest # npx\n', '.sh').filter((l) => NAMED.test(l)), ['npx vitest'], 'a comment is taken out, the code kept');
  assert.deepEqual(stripped(" * pnpm-lock.yaml\nconst a = 'package-lock.json'; // package-lock.json\n", '.mjs').filter((l) => NAMED.test(l)), ["const a = 'package-lock.json';"]);
  const reference = JSON.stringify(JS);
  for (const words of ['"pnpm-lock.yaml"', '"package-lock.json"', '["pnpm","exec"]', '["npx"]']) assert.ok(reference.includes(words), `${words} is the reference adapter's`);
});

/** @param {string} dir @param {string} value */
const declaring = (dir, value) => fs.appendFileSync(path.join(dir, PRODUCT_FILE), `\nRT_PRODUCT_ADAPTER=${value}\n`);
const BROKEN = { kind: 'product-adapter', id: 'mine', lockfiles: [{ file: 'pnpm-lock.yaml', manager: 'pnpm', format: 'pnpm-lock', osv: 'yes', installs: true }], managers: { pnpm: JS.managers.pnpm }, scripts: 'pnpm' };

test('[1935-0cf62a] a declared adapter that breaks adapter.schema.json is refused by the wizard and the deployment check, naming the file and the field, never read as JS', async () => {
  const dir = root({ 'pnpm-lock.yaml': PNPM_LOCK, 'adapters/mine.json': JSON.stringify(BROKEN) }, { blank: true });
  declaring(dir, 'adapters/mine.json');
  const why = 'adapters/mine.json (RT_PRODUCT_ADAPTER) breaks adapter.schema.json: $.lockfiles[0].osv: string, not boolean';
  const said = await wizard(dir);
  assert.equal(said.status, 1, said.text);
  assert.ok(said.text.includes(why), said.text);
  for (const install of [null, 'none', 'make deps']) assert.deepEqual(installVerdict(dir, install, undefined, { inputs: 'Makefile', adapter: 'adapters/mine.json' }), { ok: false, note: why }, String(install));
  for (const reader of [() => adapterManager(dir, null, 'adapters/mine.json'), () => scannedLockfile(dir, 'adapters/mine.json'), () => wordsOf(dir, { value: 'adapters/mine.json' }), () => lockfileAt(dir, 'adapters/mine.json')]) assert.throws(reader, (error) => error instanceof ConfigError && error.message === why);
  assert.deepEqual(testRun(dir), { refused: `runner-tag: ${why}` }, 'the test run refuses it too');
  const undeclared = { ...BROKEN, lockfiles: [{ ...BROKEN.lockfiles[0], osv: true, manager: 'bun' }] };
  assert.deepEqual(adapterProblems(undeclared), ['$.lockfiles[0].manager: "bun", not a manager the adapter declares']);
  assert.deepEqual(adapterProblems({ ...undeclared, lockfiles: [BROKEN.lockfiles[0], BROKEN.lockfiles[0]].map((l) => ({ ...l, osv: true })) }), ['$.lockfiles[1].file: "pnpm-lock.yaml" is declared twice']);
  fs.writeFileSync(path.join(dir, 'adapters/missing.json'), '{');
  assert.throws(() => selection(dir, 'adapters/missing.json'), /^ConfigError: adapters\/missing\.json \(RT_PRODUCT_ADAPTER\) cannot be read: /);
  const cli = spawnSync(process.execPath, [path.join(RT, 'lib/seams/validate.mjs'), path.join(dir, 'adapters/mine.json')], { encoding: 'utf8' });
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, /mine\.json: \$\.lockfiles\[0\]\.osv: string, not boolean/);
  const reference = spawnSync(process.execPath, [path.join(RT, 'lib/seams/validate.mjs'), path.join(RT, 'lib/seams/js.adapter.json')], { encoding: 'utf8' });
  assert.equal(reference.status, 0, reference.stderr);
});

test("[1935-8add1b] each lockfile declares its format and OSV's reading of it; OSV picks its parser by format, an unread format is not applicable with its reason, a malformed one still fails", async () => {
  assert.deepEqual(JS.lockfiles.map((l) => [l.file, l.format, l.osv]), [['pnpm-lock.yaml', 'pnpm-lock', true], ['package-lock.json', 'npm-lock', true], ['npm-shrinkwrap.json', 'npm-lock', true], ['yarn.lock', 'yarn-lock', false]]);
  const ctx = (dir) => ({ root: dir, tmp: dir, rel: (f) => f, exec: async () => assert.fail('OSV-Scanner is started for a lockfile it does not scan') });
  const texts = { 'pnpm-lock.yaml': PNPM_LOCK, 'package-lock.json': NPM_LOCK, 'npm-shrinkwrap.json': NPM_LOCK };
  for (const [file, text] of Object.entries(texts)) {
    const dir = root({ [file]: text });
    const scanned = /** @type {{ file: string, format: string }} */ (scannedLockfile(dir, null));
    assert.equal(scanned.file, file);
    assert.deepEqual([...lockfilePackages(text, file, scanned.format).lines.keys()], ['left-pad@1.3.0'], file);
    const broken = root({ [file]: file.endsWith('.json') ? '{"packages": {}}' : 'lockfileVersion: 9\n' });
    await assert.rejects(osv(ctx(broken)), /has no "packages/, `${file}: a malformed lockfile fails`);
  }
  const yarn = root({ 'yarn.lock': '# yarn lockfile v1\n' });
  assert.deepEqual(await osv(ctx(yarn)), { notApplicable: 'yarn.lock is a yarn-lock lockfile, which the adapter js keeps from OSV (osv: false)' });
  const custom = { ...JS, id: 'custom', lockfiles: [{ file: 'deps.lock', manager: 'npm', format: 'npm-lock', osv: true, installs: true }, { file: 'poetry.lock', manager: 'npm', format: 'poetry-lock', osv: true, installs: false }] };
  const declared = root({ 'deps.lock': NPM_LOCK, 'adapter.json': JSON.stringify(custom) });
  assert.deepEqual(scannedLockfile(declared, 'adapter.json'), { file: 'deps.lock', format: 'npm-lock' }, 'by its format, whatever its name');
  const poetry = root({ 'poetry.lock': '[[package]]\n', 'adapter.json': JSON.stringify(custom) });
  assert.deepEqual(scannedLockfile(poetry, 'adapter.json'), { notApplicable: 'poetry.lock is a poetry-lock lockfile, which the OSV gate has no parser for' });
  assert.deepEqual(scannedLockfile(root({ 'package-lock.json': NPM_LOCK }), 'none'), { notApplicable: 'RT_PRODUCT_ADAPTER is none: no adapter declares a lockfile to scan' });
  assert.throws(() => lockfilePackages('', 'poetry.lock', 'poetry-lock'), /poetry\.lock is a poetry-lock lockfile, which the OSV gate has no parser for/);
  assert.deepEqual(lockfilesNamed(declared, 'adapter.json'), ['deps.lock', 'poetry.lock'], "the stage's FROM_ROOT: the declared adapter's lockfiles");
  assert.deepEqual([lockfilesNamed(declared, null), lockfilesNamed(declared, 'none'), lockfilesNamed(declared, 'missing.json')], [JS.lockfiles.map((l) => l.file), JS.lockfiles.map((l) => l.file), []], "the reference's where none is declared; none where the declaration cannot be read");
});

// protects: an adapter declaration nobody can read switching the vulnerability gate off on a root with no JS lockfile (integration)
test('[2339-ad1d32] an unreadable declaration keeps the OSV gate applicable, in this tree and another, and the gate refuses with its error', () => {
  const dir = root({ 'adapters/broken.json': '{', 'poetry.lock': '' });
  copySystem(path.join(dir, 'rational-trains'), { tests: false });
  const probe = `node --input-type=module -e "Promise.all([import('./rational-trains/ci/static/osv.mjs'), import('./rational-trains/ci/static/run.mjs')]).then(async ([o, r]) => {
    const at = { root: process.cwd(), appDir: '.' };
    const other = { ...at, fact: (key) => (key === 'productAdapter' ? 'adapters/gone.json' : null) };
    const refusal = await o.run({ root: process.cwd(), tmp: process.cwd(), rel: (f) => f, exec: () => { throw new Error('scanned'); } }).catch((e) => e.message);
    process.stdout.write(JSON.stringify([o.FROM_ROOT, await r.notApplicable('osv', at), o.fromRootOf(other), await r.notApplicable('osv', other), refusal]));
  })"`;
  const out = bash(dir, { RT_PRODUCT_ROOT: dir, RT_PRODUCT_ADAPTER: 'adapters/broken.json' }, probe, 'rational-trains');
  assert.equal(out.status, 0, out.stderr);
  const [files, here, theirs, there, refusal] = JSON.parse(out.stdout);
  assert.deepEqual([files, here, theirs, there], [[], null, [], null]);
  assert.match(refusal, /^adapters\/broken\.json \(RT_PRODUCT_ADAPTER\) cannot be read: /);
});

// protects: a declared adapter's lockfile outside the reference's names skipped by the static stage, so OSV scans nothing (#1935 R1 C1)
test("#1935 the static stage's OSV applicability reads the declared adapter's lockfiles, wherever they sit", () => {
  const dir = root({ 'frontend/package-lock.json': NPM_LOCK, 'adapters/front.json': JSON.stringify({ ...JS, id: 'front', lockfiles: [{ file: 'frontend/package-lock.json', manager: 'npm', format: 'npm-lock', osv: true, installs: true }] }) });
  copySystem(path.join(dir, 'rational-trains'), { tests: false });
  const probe = `node --input-type=module -e "Promise.all([import('./rational-trains/ci/static/osv.mjs'), import('./rational-trains/ci/static/run.mjs')]).then(async ([o, r]) => process.stdout.write(JSON.stringify([o.FROM_ROOT, await r.notApplicable('osv', { root: process.cwd(), appDir: '.' }), o.scannedLockfile(process.cwd())])))"`;
  const out = bash(dir, { RT_PRODUCT_ROOT: dir, RT_PRODUCT_ADAPTER: 'adapters/front.json' }, probe, 'rational-trains');
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(JSON.parse(out.stdout), [[['frontend/package-lock.json']], null, { file: 'frontend/package-lock.json', format: 'npm-lock' }]);
});

// protects: a product with no adapter whose package.json keeps a script no check runs refused before its tests (#1935 R1 C2)
test('#1935 the words are asked where a lane, a check or the suite runs a package script, not for a script no check runs', () => {
  const dir = root({ 'package.json': JSON.stringify({ scripts: { lint: 'eslint .', typecheck: 'tsc', 'format:check': 'prettier -c .' } }) });
  const none = { RUN_PRODUCT_ADAPTER: 'none', RUN_INSTALL_COMMAND: 'none' };
  const words = (lanes) => bash(dir, none, `lane_scripts=${lanes}\nsuite_command=cmd:pytest -q\nsuite_report=none\n${wordsBlock()}\nprintf '%s' "$pm"`);
  const unasked = words('');
  assert.deepEqual([unasked.status, unasked.stdout], [0, ''], unasked.stderr);
  const asked = words('1');
  assert.equal(asked.status, 1);
  assert.match(asked.stderr, /RT_PRODUCT_ADAPTER is none: no package manager runs the product's package scripts/);
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { 'test:services': 'node --test services' } }));
  const services = words('');
  assert.deepEqual([services.status, services.stdout], [0, ''], 'a test:services script alone runs nothing since #493: unasked');
});

/** ACME's root as the fixture product holds it: a pnpm workspace, its install filtered (RT_INSTALL_FILTERS). @returns {string} */
const ACME = () =>
  root({
    [PRODUCT_FILE]: read('ci/test/fixtures/product/rational-trains.product.conf'),
    'package.json': JSON.stringify({ name: 'acme', private: true, packageManager: 'pnpm@10.33.0', scripts: { 'format:check': 'prettier --check .' } }),
    'pnpm-workspace.yaml': "packages:\n  - 'apps/*'\n",
    'pnpm-lock.yaml': PNPM_LOCK,
    'apps/web/package.json': JSON.stringify({ name: '@acme/app', scripts: { test: 'vitest run', pretest: 'node gen.mjs' } }),
    'apps/agent/package.json': JSON.stringify({ name: '@acme/mcp' }),
    [DOCKERFILE]: read(DOCKERFILE),
  });
/** rational-delivery's: an npm root. @returns {string} */
const RD = () => root({ [PRODUCT_FILE]: 'RT_APP_DIR=.\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\n', 'package.json': JSON.stringify({ name: 'rd-site', private: true, scripts: { test: 'vitest run' } }), 'package-lock.json': NPM_LOCK, [DOCKERFILE]: read(DOCKERFILE) });

test('[1935-83d68d] ACME (a pnpm workspace with filters) and rd (an npm root) run the same commands, with the same pm, run_sep and vitest_bin as before', () => {
  for (const [name, dir, words] of /** @type {const} */ ([['ACME', ACME(), 'pnpm||pnpm exec vitest'], ['rd', RD(), 'npm|--|npx vitest']])) {
    const before = managerBefore(dir);
    assert.equal(testRun(dir), wordsBefore(before), `${name}: the test run's words`);
    assert.equal(testRun(dir), words, name);
    for (const install of [null, 'none']) assert.equal(managerOf(dir, install, null), managerBefore(dir, install), `${name}: the manager, RT_INSTALL_COMMAND ${install}`);
    assert.equal(lockfileAt(dir, null), { pnpm: 'pnpm-lock.yaml', npm: 'package-lock.json' }[before], `${name}: OSV's lockfile`);
    const settings = loadSettings({ env: {}, root: dir, repoRoot: dir, localDir: null });
    const image = runnerTag({ root: dir, env: {}, settings });
    assert.equal(image.manager, before, `${name}: the image's install`);
    if (name === 'ACME') assert.deepEqual(image.filters, ['@acme/app...', '@acme/mcp...'], "ACME's filters, the adapter's pnpm taking them");
    assert.deepEqual(wordsOf(dir, { install: 'none', value: null }), { pm: 'npm', separator: '--', exec: ['npx'] }, `${name}: a declared install runs scripts by npm, as before`);
  }
  const prepared = root({ 'package.json': '{}' });
  const standIn = bash(prepared, { RUN_PREPARE_COMMAND: 'uv sync' }, `${wordsBlock()}\nprintf '%s' "$pm"`);
  assert.equal(standIn.stdout, 'npm', "a local run's prepare command stands in for the lockfile, as before (#456)");
});

// protects: a selection resolved at launch lost on its way to a reader, or unset read as none (#1935 G5)
test('#1935 an environment value that disagrees with the product file: image rendering, OSV and the test run read the one the launcher resolved; unset stays apart from none', () => {
  const launcher = CLOUD_TEST.split('\n').filter((l) => /^product_adapter=\$\(node \$rt\/lib\/product\.mjs --fact productAdapter\) \|\| exit 1$/.test(l));
  assert.equal(launcher.length, 1, 'cloud-test.sh resolves RT_PRODUCT_ADAPTER');
  assert.match(CLOUD_TEST, /~_PRODUCT_ADAPTER=\$product_adapter[~"]/);
  assert.match(CLOUD_TEST, / RUN_PRODUCT_ADAPTER=\$product_adapter /, 'the run on this machine too');
  assert.match(BUILD, /- 'RUN_PRODUCT_ADAPTER=\$\{_PRODUCT_ADAPTER\}'/);
  assert.match(BUILD, /^ {2}_PRODUCT_ADAPTER: ''$/m);
  assert.doesNotMatch(BUILD, /- 'RT_PRODUCT_ADAPTER/, 'the lanes never see RT_PRODUCT_ADAPTER from the step');
  const handed = [...RUN_TESTS, ...LOCAL_RUN.split('\n')].filter((l) => !l.trimStart().startsWith('#') && l.includes('RT_PRODUCT_ADAPTER'));
  assert.equal(handed.length, 5, 'the words, both static stages, the held lockfiles and the image');
  for (const line of handed) assert.match(line, /(?:^|[\s(])RT_PRODUCT_ADAPTER=\$\{RUN_PRODUCT_ADAPTER:-\} /, line);
  const stage = /^\s*((?:[A-Z_]+=\S* )*)timeout -k \d+ \S+ node \$rt\/ci\/static\/run\.mjs /m.exec(RUN_TESTS.join('\n'));
  assert.ok(stage?.[1].includes('RT_PRODUCT_ADAPTER=${RUN_PRODUCT_ADAPTER:-} '), 'the static stage reads it');

  const dir = RD();
  copySystem(path.join(dir, 'rational-trains'), { tests: false });
  const own = fs.readFileSync(path.join(dir, PRODUCT_FILE), 'utf8');
  const reader = `node --input-type=module -e "import('./rational-trains/ci/static/osv.mjs').then((m) => process.stdout.write(JSON.stringify(m.scannedLockfile(process.cwd()))))"`;
  /** @param {string | null} declared the product file's RT_PRODUCT_ADAPTER @param {Record<string, string>} env where the run is launched */
  const across = (declared, env) => {
    fs.writeFileSync(path.join(dir, PRODUCT_FILE), declared == null ? own : `${own}RT_PRODUCT_ADAPTER=${declared}\n`);
    const at = { RT_PRODUCT_ROOT: dir };
    const resolved = bash(dir, { ...at, ...env }, `${launcher[0]}\nprintf '%s' "$product_adapter"`, 'rational-trains');
    assert.equal(resolved.status, 0, resolved.stderr);
    const step = { ...at, RUN_PRODUCT_ADAPTER: resolved.stdout };
    const osvRead = bash(dir, step, `${stage?.[1]}${reader}`, 'rational-trains');
    const settings = loadSettings({ env: { RT_PRODUCT_ADAPTER: resolved.stdout }, root: dir, repoRoot: dir, localDir: null });
    let image;
    try {
      image = runnerTag({ root: dir, env: { RT_PRODUCT_ADAPTER: resolved.stdout }, settings }).manager;
    } catch (error) {
      image = { refused: error.message };
    }
    return { launched: resolved.stdout, image, osv: osvRead.status === 0 ? JSON.parse(osvRead.stdout) : { refused: osvRead.stderr }, run: testRun(dir, step, 'rational-trains') };
  };
  const NONE_OPEN = `RT_PRODUCT_ADAPTER is none: no lockfile installs the product's dependencies. Set RT_INSTALL_COMMAND in ${PRODUCT_FILE} (or none: the product installs nothing)`;
  const none = { launched: 'none', image: { refused: NONE_OPEN }, osv: { notApplicable: 'RT_PRODUCT_ADAPTER is none: no adapter declares a lockfile to scan' }, run: { refused: "runner-tag: RT_PRODUCT_ADAPTER is none: no package manager runs the product's package scripts. Name each script the run asks for as cmd:<command>, or name an adapter" } };
  const js = { image: 'npm', osv: { file: 'package-lock.json', format: 'npm-lock' }, run: 'npm|--|npx vitest' };
  assert.deepEqual(across('none', {}), none);
  assert.deepEqual(across('none', { RT_PRODUCT_ADAPTER: 'js' }), { launched: 'js', ...js }, 'the environment over the file, everywhere');
  assert.deepEqual(across('js', { RT_PRODUCT_ADAPTER: 'none' }), none, 'and the other way round');
  assert.deepEqual(across(null, {}), { launched: '', ...js }, 'unset crosses as empty, and JS is detected');
  assert.deepEqual(across(null, { RT_PRODUCT_FACTS: 'off', RT_PRODUCT_ADAPTER: 'none' }).launched, '', 'the switch off: unset, the old path');
});
