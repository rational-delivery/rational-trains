// protects: a rename that breaks a CLI, an installed unit or a product's compiler outside this repository (rt#305)
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { BASELINE, compareVersions, main, manifest, PREVIOUS, problems, readBaseline, readRecorded, removableFrom, ROOT, writeBaseline } from '../public-paths.mjs';

/** @param {Record<string, string>} files */
const tree = (files) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'public-paths-'));
  for (const [rel, text] of Object.entries({ VERSION: '0.7.0\n', ...files })) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
};
const RUNS = "import { main } from './impl.mjs';\nprocess.exitCode = await main(process.argv.slice(2));\n";
const IMPL = 'export function main() {\n  return 0;\n}\n';
const SKILL = 'skills/x/SKILL.md';
/** @param {string} cmd */
const named = (cmd) => ({ [SKILL]: `Run \`${cmd}\`.\n` });
/** @param {string[]} found @param {RegExp[]} words */
const hasOne = (found, ...words) => assert.ok(found.some((p) => words.every((w) => w.test(p))), `no problem matches ${words.join(' and ')}: ${JSON.stringify(found)}`);

test("on today's tree the manifest holds every bin, the skills' commands, the product's modules and the watchdog's files, and nothing fails", () => {
  const m = manifest();
  for (const pkg of ['package.json', 'ci/package.json']) {
    for (const bin of Object.values(JSON.parse(fs.readFileSync(path.join(ROOT, pkg), 'utf8')).bin)) assert.ok(m.has(path.posix.join(path.dirname(pkg), String(bin))), `${pkg}: ${bin}`);
  }
  const expected = ['lib/version.mjs', 'cloud-reviewer/claude-pr.mjs', 'train/gate.sh', 'train/setup/wizard.mjs', 'train/setup/bootstrap.mjs', 'train/dispatch.sh', 'quality/telemetry/deploy.sh', 'lib/state-db.mjs', 'ci/run-tests.sh'];
  for (const rel of [...expected, 'ci/flag-context.mjs', 'lib/system-root.mjs', 'train/watchdog.sh', 'train/watchdog.mjs', 'train/notify.sh', 'cloud-reviewer/review.mjs', 'cloud-reviewer/lib/comment.mjs']) assert.ok(m.has(rel), rel);
  assert.deepEqual(problems(), []);
});

test('a package whose bin is one string names its one entry point', () => {
  const root = tree({ 'tools/package.json': '{ "name": "rt-tool", "bin": "./run.sh" }\n', 'tools/run.sh': 'exit 0\n' });
  assert.deepEqual([...manifest(root, [])].map(([rel, e]) => [rel, [...e.callers]]), [['tools/run.sh', ['tools/package.json bin rt-tool']]]);
});

test('an entry point a caller names and the tree lacks fails, naming both', () => {
  const found = problems(tree(named('node rational-trains/train/gone.mjs --x')), { typed: [], baseline: { 'train/gone.mjs': ['command'] } });
  hasOne(found, /^train\/gone\.mjs does not exist/, /skills\/x\/SKILL\.md/);
});

test('renaming an entry point together with its caller fails on the old path', () => {
  const root = tree({ ...named('node train/new.mjs'), 'train/new.mjs': RUNS, 'train/impl.mjs': IMPL });
  const found = problems(root, { typed: [], baseline: { 'train/old.mjs': ['command'], 'train/new.mjs': ['command'] } });
  assert.deepEqual(found.length, 1);
  hasOne(found, /^train\/old\.mjs is in ci\/public-paths\.json and does not exist/, /breaking/);
});

test('a path discovery finds and the baseline lacks fails until --write, which adds paths and kinds and never drops; a list without kinds fails on each path', () => {
  const root = tree({ ...named('rational-trains/train/run.sh'), 'train/run.sh': 'exit 0\n', 'train/kept.sh': 'exit 0\n', [BASELINE]: '{ "paths": ["train/kept.sh", "train/run.sh"] }\n' });
  hasOne(problems(root, { typed: [], baseline: { 'train/kept.sh': ['unit'] } }), /^train\/run\.sh is not in ci\/public-paths\.json/, /skills\/x\/SKILL\.md/, /--write/);
  const legacy = problems(root, { typed: [] });
  hasOne(legacy, /^train\/kept\.sh is in ci\/public-paths\.json with no kind/);
  hasOne(legacy, /^train\/run\.sh is in ci\/public-paths\.json with no kind/);
  assert.deepEqual(writeBaseline(root, manifest(root, [{ path: 'train/kept.sh', kind: 'unit', caller: 'a crontab line' }])), { 'train/kept.sh': ['unit'], 'train/run.sh': ['command'] });
  assert.deepEqual(writeBaseline(root, manifest(root, [{ path: 'train/run.sh', kind: 'spawn', caller: 'a spawn' }])), { 'train/kept.sh': ['unit'], 'train/run.sh': ['command', 'spawn'] });
  assert.deepEqual(readBaseline(root), { 'train/kept.sh': ['unit'], 'train/run.sh': ['command', 'spawn'] });
  assert.deepEqual(problems(root, { typed: [] }), []);
});

// protects: [1818-931dec] a misspelt kind in the baseline carried as a lost kind and passing the check
test('[1818-931dec] a kind in the baseline that is no known kind fails, naming the path and the kind', () => {
  const root = tree({ ...named('node train/run.mjs'), 'train/run.mjs': RUNS, 'train/impl.mjs': IMPL });
  assert.deepEqual(problems(root, { typed: [], baseline: { 'train/run.mjs': ['command', 'comand'] } }), ['train/run.mjs is in ci/public-paths.json with the kind "comand", which is none of bin, ci, command, product, spawn, unit, watchdog, image']);
  assert.deepEqual(problems(root, { typed: [], baseline: { 'train/run.mjs': ['command'] } }), []);
});

test('an entry point kept only in the baseline, left as a re-export after every caller moved, fails on its recorded kind', () => {
  const root = tree({ ...named('node train/new.mjs'), 'train/new.mjs': RUNS, 'train/impl.mjs': IMPL, 'train/old.mjs': "export * from './new.mjs';\n" });
  const found = problems(root, { typed: [], baseline: { 'train/old.mjs': ['command'], 'train/new.mjs': ['command'] } });
  assert.equal(found.length, 1, JSON.stringify(found));
  hasOne(found, /^train\/old\.mjs runs nothing when ci\/public-paths\.json's recorded caller \(command\) runs it/);
  const product = tree({ 'ci/flag-context.mjs': "export * from './flag-context-impl.ts';\n", 'ci/flag-context-impl.ts': 'export const a: number = 1;\n' });
  hasOne(problems(product, { typed: [], baseline: { 'ci/flag-context.mjs': ['product'] } }), /^ci\/flag-context-impl\.ts is not \.mjs, and the product's type check of ci\/flag-context\.mjs/);
  const notRun = tree({ 'lib/system-root.mjs': "export const x = '/';\n" });
  assert.deepEqual(problems(notRun, { typed: [], baseline: { 'lib/system-root.mjs': ['product'] } }), []);
});

test('an entry point that only re-exports runs nothing and fails; a shim that calls main(argv) passes', () => {
  const shim = tree({ ...named('node train/tool.mjs'), 'train/tool.mjs': "export * from './impl.mjs';\nexport { main } from './impl.mjs';\n", 'train/impl.mjs': IMPL });
  hasOne(problems(shim, { typed: [], baseline: { 'train/tool.mjs': ['command'] } }), /^train\/tool\.mjs runs nothing when skills\/x\/SKILL\.md runs it/, /main\(argv\)/);
  const calls = tree({ ...named('node train/tool.mjs'), 'train/tool.mjs': `export * from './impl.mjs';\n${RUNS}`, 'train/impl.mjs': IMPL });
  assert.deepEqual(problems(calls, { typed: [], baseline: { 'train/tool.mjs': ['command'] } }), []);
});

test('a watchdog file that imports anything but a builtin fails, a dynamic import too', () => {
  const root = tree({ 'train/watchdog.mjs': "import fs from 'node:fs';\nimport { stateDir } from '../lib/files.mjs';\nfs.existsSync(stateDir());\n" });
  const found = problems(root, { typed: [{ path: 'train/watchdog.mjs', kind: 'watchdog', caller: 'the installed timer' }], baseline: { 'train/watchdog.mjs': ['watchdog'] } });
  hasOne(found, /^train\/watchdog\.mjs imports \.\.\/lib\/files\.mjs/, /the installed timer/);
  const dynamic = tree({ 'train/watchdog.mjs': "const { stateDir } = await import('../lib/files.mjs');\nconsole.log(stateDir());\n" });
  hasOne(problems(dynamic, { typed: [{ path: 'train/watchdog.mjs', kind: 'watchdog', caller: 'the installed timer' }], baseline: { 'train/watchdog.mjs': ['watchdog'] } }), /^train\/watchdog\.mjs imports \.\.\/lib\/files\.mjs/);
});

test("the product-compiled closure fails on a .ts behind an unchanged facade, on a file gaining @ts-check, on a package, and on a module renamed away from .mjs", () => {
  const product = /** @param {string} rel */ (rel) => [{ path: rel, kind: /** @type {const} */ ('product'), caller: "the product's flag tests" }];
  const facade = tree({ 'ci/flag-context.mjs': "export * from './flag-context-impl.ts';\n", 'ci/flag-context-impl.ts': 'export const a: number = 1;\n' });
  hasOne(problems(facade, { typed: product('ci/flag-context.mjs'), baseline: { 'ci/flag-context.mjs': ['product'] } }), /^ci\/flag-context-impl\.ts is not \.mjs/, /\(via ci\/flag-context\.mjs\)/);
  const checked = tree({ 'ci/flag-context.mjs': "import { x } from '../lib/system-root.mjs';\nexport const y = x;\n", 'lib/system-root.mjs': "// @ts-check\nimport path from 'node:path';\nexport const x = path.sep;\n" });
  hasOne(problems(checked, { typed: product('ci/flag-context.mjs'), baseline: { 'ci/flag-context.mjs': ['product'] } }), /^lib\/system-root\.mjs carries \/\/ @ts-check/, /\(via ci\/flag-context\.mjs\)/);
  const pkg = tree({ 'ci/flag-context.mjs': "import yaml from 'yaml';\nexport const y = yaml;\n" });
  hasOne(problems(pkg, { typed: product('ci/flag-context.mjs'), baseline: { 'ci/flag-context.mjs': ['product'] } }), /^ci\/flag-context\.mjs imports yaml/);
  const renamed = tree({ 'ci/flag-context.ts': 'export const y = 1;\n' });
  hasOne(problems(renamed, { typed: product('ci/flag-context.ts'), baseline: { 'ci/flag-context.ts': ['product'] } }), /^ci\/flag-context\.ts is not \.mjs/, /via the product's flag tests/);
});

const OLD = 'train/old.mjs';
const NEW = 'train/new.mjs';
const REEXPORT = "export * from './new.mjs';\n";
const NOTE = { 'changelog.d/9.md': `**Change:** feature\n\n- \`${OLD}\` is renamed \`${NEW}\`; a shim keeps the old path running until 0.9.0.\n` };
const RENAME = { kinds: ['command'], to: NEW, since: '0.8.1', until: '0.9.0' };
const BOTH = { paths: { [OLD]: ['command'], [NEW]: ['command'] }, renamed: {} };
const MOVED = { paths: { [NEW]: ['command'] }, renamed: { [OLD]: RENAME } };
/**
 * A tree at `version` whose previous release, `before`, promised `promised`; `files` add to or (null) take from the renamed tree.
 * @param {{ version: string, before: string, promised: object, now: object, files?: Record<string, string | null> }} o
 */
const release = ({ version, before, promised, now, files = {} }) => {
  const all = { ...named(`node ${NEW}`), [NEW]: RUNS, 'train/impl.mjs': IMPL, [OLD]: RUNS, ...NOTE, ...files };
  const kept = Object.fromEntries(Object.entries(all).filter(([, text]) => text !== null));
  return tree({ ...kept, VERSION: `${version}\n`, [BASELINE]: JSON.stringify(now), [PREVIOUS]: JSON.stringify({ version: before, ...promised }) });
};
/** @param {Parameters<typeof release>[0]} o */
const policy = (o) => problems(release(o), { typed: [] });

test('before 0.8.0 a path leaves by hand as before: the previous release is not read', () => {
  const root = release({ version: '0.7.29', before: '0.7.28', promised: BOTH, now: { paths: { [NEW]: ['command'] } }, files: { [OLD]: null } });
  fs.writeFileSync(path.join(root, PREVIOUS), '{ "error": "never read" }');
  assert.deepEqual(problems(root, { typed: [] }), []);
});

test('from 0.8.0 a path removed with its file and every caller fails, a breaking fragment notwithstanding', () => {
  for (const [version, before] of [['0.8.0', '0.7.29'], ['0.8.0', '0.8.0'], ['0.8.1', '0.8.0']]) {
    const found = policy({ version, before, promised: BOTH, now: { paths: { [NEW]: ['command'] } }, files: { [OLD]: null, 'changelog.d/9.md': `**Change:** breaking\n\n- \`${OLD}\` is gone.\n` } });
    assert.equal(found.length, 1, JSON.stringify(found));
    hasOne(found, new RegExp(`^train/old\\.mjs left ci/public-paths\\.json after ${before.replaceAll('.', '\\.')}: from 0\\.8\\.0`), /breaking fragment notwithstanding/);
  }
  hasOne(policy({ version: '0.8.0', before: '0.8.0', promised: BOTH, now: { paths: { [OLD]: ['unit'], [NEW]: ['command'] } } }), /^train\/old\.mjs lost the kinds command it had in 0\.8\.0's/);
});

test('from 0.8.0 a rename read-both passes with a shim that runs, and fails with one that only re-exports', () => {
  assert.deepEqual(policy({ version: '0.8.0', before: '0.8.0', promised: BOTH, now: MOVED }), []);
  assert.deepEqual(policy({ version: '0.8.1', before: '0.8.0', promised: BOTH, now: MOVED }), []);
  const found = policy({ version: '0.8.1', before: '0.8.0', promised: BOTH, now: MOVED, files: { [OLD]: REEXPORT } });
  assert.equal(found.length, 1, JSON.stringify(found));
  hasOne(found, /^train\/old\.mjs runs nothing when ci\/public-paths\.json's recorded caller \(command\) runs it/);
});

test('the rename is carried across releases: an entry removed in 0.8.1 whose shim goes in 0.8.2 fails, until 0.9.0', () => {
  for (const version of ['0.8.1', '0.8.2']) {
    const gone = policy({ version, before: '0.8.1', promised: MOVED, now: MOVED, files: { [OLD]: null } });
    assert.equal(gone.length, 1, JSON.stringify(gone));
    hasOne(gone, /^train\/old\.mjs is renamed to train\/new\.mjs in ci\/public-paths\.json and does not exist/, /until 0\.9\.0/);
    const dropped = policy({ version, before: '0.8.1', promised: MOVED, now: { paths: { [NEW]: ['command'] } }, files: { [OLD]: null } });
    assert.equal(dropped.length, 1, JSON.stringify(dropped));
    hasOne(dropped, /^train\/old\.mjs, renamed to train\/new\.mjs in 0\.8\.1, keeps its shim and its "renamed" entry in ci\/public-paths\.json until 0\.9\.0/);
  }
  for (const weaker of [{ until: '0.8.2' }, { since: '0.8.2', until: '0.9.0' }, { to: 'train/impl.mjs' }]) {
    const now = { paths: { [NEW]: ['command'], 'train/impl.mjs': ['command'] }, renamed: { [OLD]: { ...RENAME, ...weaker } } };
    hasOne(policy({ version: '0.8.2', before: '0.8.1', promised: MOVED, now }), /^train\/old\.mjs's "renamed" entry is weaker than 0\.8\.1's/);
  }
  assert.deepEqual(policy({ version: '0.8.2', before: '0.8.1', promised: MOVED, now: { ...MOVED, renamed: { [OLD]: { ...RENAME, until: '0.10.0' } } } }), []);
  assert.deepEqual(policy({ version: '0.9.0', before: '0.8.4', promised: MOVED, now: { paths: { [NEW]: ['command'] } }, files: { [OLD]: null } }), []);
});

test('a new rename ships in the next release, keeps its shim to the next minor at least, and a fragment names its new path', () => {
  assert.equal(removableFrom('0.8.1'), '0.9.0');
  assert.ok(compareVersions('0.10.0', '0.9.9') > 0 && compareVersions('0.8.1', '0.8.1') === 0);
  /** @param {object} rename @param {string} [version] */
  const renamed = (rename, version = '0.8.0') => policy({ version, before: '0.8.0', promised: BOTH, now: { ...MOVED, renamed: { [OLD]: { ...RENAME, ...rename } } }, files: { 'changelog.d/9.md': '- renamed\n' } });
  hasOne(renamed({ since: '0.8.0', until: '0.9.0' }), /^train\/old\.mjs is renamed in 0\.8\.0, and the rename ships in the release after 0\.8\.0/);
  hasOne(renamed({ since: '0.8.2' }, '0.8.1'), /^train\/old\.mjs is renamed in 0\.8\.2, and the rename ships in 0\.8\.1/);
  hasOne(renamed({ until: '0.8.9' }), /keeps its shim until 0\.8\.9, before 0\.9\.0: a renamed path stays a shim for at least one minor release/);
  hasOne(renamed({}), /^train\/old\.mjs is renamed to train\/new\.mjs, and no changelog fragment names train\/new\.mjs/);
  hasOne(renamed({ to: 'train/elsewhere.mjs' }), /renames to train\/elsewhere\.mjs, which is not in ci\/public-paths\.json's paths/);
  hasOne(renamed({ until: 'soon' }), /^train\/old\.mjs's "renamed" entry in ci\/public-paths\.json needs kinds, to, since and until/);
});

test("from 0.8.0 the previous release's manifest missing or unreadable fails the check", () => {
  for (const text of ['{ "error": "no origin/main here" }', 'not json', '{ "version": "0.8.0" }', null]) {
    const root = release({ version: '0.8.0', before: '0.8.0', promised: BOTH, now: BOTH });
    if (text === null) fs.rmSync(path.join(root, PREVIOUS));
    else fs.writeFileSync(path.join(root, PREVIOUS), text);
    hasOne(problems(root, { typed: [] }), /^the previous release's ci\/public-paths\.json cannot be read/);
  }
  hasOne(problems(tree({ VERSION: 'next\n' }), { typed: [], baseline: {} }), /^VERSION is missing or not x\.y\.z/);
});

test("--previous writes main's manifest where the branch left it, and a failure as one the check reads", () => {
  const repo = tree({ VERSION: '0.8.0\n', [BASELINE]: JSON.stringify(MOVED) });
  /** @param {string[]} args */
  const git = (...args) => assert.equal(spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).status, 0, args.join(' '));
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'release');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  fs.writeFileSync(path.join(repo, BASELINE), JSON.stringify(BOTH));
  fs.writeFileSync(path.join(repo, 'VERSION'), '0.8.1\n');
  git('commit', '-qam', 'a car');
  const out = path.join(repo, 'previous.json');
  assert.equal(main(['--previous', '--out', out], repo), 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), { version: '0.8.0', ...MOVED });
  assert.equal(main(['--previous', '--out', out], tree({})), 1);
  assert.match(JSON.parse(fs.readFileSync(out, 'utf8')).error, /\S/);
  const script = fs.readFileSync(path.join(ROOT, 'ci/cloud-test.sh'), 'utf8');
  const packs = script.indexOf(`public-paths.mjs --previous --out "$tmp/extra/$rt/${PREVIOUS}"`);
  assert.ok(packs > 0 && packs < script.indexOf('pack_source "$tmp"'), 'cloud-test.sh packs the previous manifest before the upload');
});

test('--write keeps the renamed entries and never puts a renamed path back', () => {
  const root = tree({ ...named(`node ${OLD} and node ${NEW}`), [OLD]: RUNS, [NEW]: RUNS, 'train/impl.mjs': IMPL, [BASELINE]: JSON.stringify(MOVED) });
  assert.deepEqual(writeBaseline(root, manifest(root, [])), { [NEW]: ['command'] });
  assert.deepEqual(readRecorded(root), MOVED);
});

test('the command prints the manifest for a person', () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'ci/public-paths.mjs')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^train\/gate\.sh {2}\[command\]/m);
  assert.match(r.stdout, /paths outside the system's own calls; ci\/public-paths\.json holds \d+/);
});

// protects: a product's cloud run warning of a test that no product has, or the system's own run without the file that test reads (integration)
test('[2827-75fde8] cloud-test.sh asks for the previous public paths only where the system has its ci/test/ folder', () => {
  const script = fs.readFileSync(path.join(ROOT, 'ci/cloud-test.sh'), 'utf8');
  const block = script.slice(script.indexOf("# The previous release's public paths"), script.indexOf('# The last release before the public source'));
  assert.match(block, /--previous/);
  /** `node` stands in, and fails as an unreadable merge base does. @param {string} rt @param {Record<string, string>} files */
  const run = (rt, files) => {
    const root = tree(files);
    const r = spawnSync('bash', ['-c', `set -euo pipefail\nrt=${rt}\ntmp=out\nnode() { echo "node $*"; return 1; }\n${block}\necho went on`], { cwd: root, encoding: 'utf8' });
    fs.rmSync(root, { recursive: true, force: true });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim().split('\n');
  };
  for (const record of ['rational-trains.pin', 'rational-trains.copy']) assert.deepEqual(run('rational-trains', { [record]: '', 'rational-trains/ci/public-paths.mjs': '', 'ci/test/own.test.mjs': '' }), ['went on'], record);
  const own = run('.', { 'ci/test/public-paths.test.mjs': '' });
  assert.equal(own[0], `node ./ci/public-paths.mjs --previous --out out/extra/./${PREVIOUS}`);
  assert.match(own[1], /^== WARNING: the previous release's public paths could not be read/);
});
