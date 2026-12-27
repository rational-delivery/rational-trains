// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { COPY_FILE } from '../copy-integrity.mjs';
import { context, notApplicable, resultOf, SYSTEM_ONLY_REASON } from '../static/run.mjs';
import { formatBaseline, SYSTEM_DIR, update } from '../static/ratchet.mjs';
import { namedFiles, run as rtTsc } from '../static/rt-tsc.mjs';
import { PRODUCT_FILE } from '../../lib/settings.mjs';
import { NAMES_ENV } from '../../lib/test-names.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';
import { copySystem } from './fixtures/product.mjs';

const root = productRoot();
const made = [];
const tmp = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

const CONFIG = fs.readFileSync(path.join(systemRoot(), 'tsconfig.json'), 'utf8');
const STRICT = fs.readFileSync(path.join(systemRoot(), 'tsconfig.strict.json'), 'utf8');
const strictOver = (include) => JSON.stringify({ ...JSON.parse(STRICT), include });
const configOver = (include) => JSON.stringify({ ...JSON.parse(CONFIG), include });

function system(files, { config = CONFIG, strict = strictOver(['lib/c.mjs']), types = true } = {}) {
  const dir = tmp('rt-tsc-');
  if (config !== null) fs.writeFileSync(path.join(dir, 'tsconfig.json'), config);
  if (strict !== null) fs.writeFileSync(path.join(dir, 'tsconfig.strict.json'), strict);
  if (types) fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
}

function ctxIn(dir, { bin = null } = {}) {
  const ctx = context({ tool: 'rt-tsc', root, tmp: tmp('rt-tsc-tmp-') });
  const exec = ctx.exec;
  ctx.exec = (cmd, args, options) => exec(bin ?? cmd, args, { ...options, cwd: dir });
  return ctx;
}

const SOURCES = { 'lib/a.mjs': "export const a = 'x'.nope;\n", 'lib/b.mjs': "export const b = Math.abs('x');\n", 'lib/c.mjs': 'export const c = { a: 1 };\n', 'test/t.mjs': "'x'.alsoNope;\n" };

// protects: the counts the ratchet holds are tsc's own, one rule per code, tests left out
test('rt-tsc: one TS2339 and one TS2345 are exactly two findings of count 1', async () => {
  const got = await rtTsc(ctxIn(system(SOURCES)));
  assert.deepEqual(got.findings.map((f) => [f.rule, path.basename(f.file), f.line]), [['TS2339', 'a.mjs', 1], ['TS2345', 'b.mjs', 1]]);
  assert.deepEqual(got.metrics, { files: 3, 'files-with-errors': 2 });
  assert.equal(got.version, '5.9.3');
});

// protects: a type error hidden by @ts-expect-error, @ts-ignore or a file's @ts-nocheck still raises a count (#298)
test('rt-tsc: each @ts-ignore, @ts-expect-error and @ts-nocheck of a checked file is a suppressed-ts finding', async () => {
  const hidden = {
    'lib/x.mjs': "// @ts-expect-error\nexport const x = Math.abs('x');\n",
    'lib/y.mjs': "export const y = 1;\n/** @ts-ignore */\nexport const w = Math.abs('x');\n",
    'lib/z.mjs': "// @ts-nocheck\nexport const z = Math.abs('x');\n",
    'lib/n.mjs': "// see @ts-ignore in the docs\nexport const n = 1;\n",
    'test/u.mjs': "// @ts-ignore\n'x'.nope;\n",
  };
  const got = await rtTsc(ctxIn(system({ ...SOURCES, ...hidden })));
  assert.deepEqual(got.findings.map((f) => [f.rule, path.basename(f.file), f.line]), [['TS2339', 'a.mjs', 1], ['TS2345', 'b.mjs', 1], ['suppressed-ts', 'x.mjs', 1], ['suppressed-ts', 'y.mjs', 2], ['suppressed-ts', 'z.mjs', 1]]);
});

const BROKEN = {
  'malformed JSON': [{ config: CONFIG.replace(/}\s*$/, '') }, /tsconfig\.json\(\d+,\d+\): error TS1005/],
  'an unknown compiler option': [{ config: CONFIG.replace('"allowJs": true', '"allowJs": true, "noSuchOption": true') }, /error TS5023/],
  'an include that matches nothing': [{ config: JSON.stringify({ ...JSON.parse(CONFIG), include: ['none/**/*.mjs'] }) }, /error TS18003/],
  'no tsconfig.json': [{ config: null }, /error TS5058/],
  'no @types/node': [{ types: false }, /error TS2688/],
  'no tsconfig.strict.json': [{ strict: null }, /error TS5058: .*tsconfig\.strict\.json/],
  'a malformed tsconfig.strict.json': [{ strict: strictOver(['lib/c.mjs']).replace(/}$/, '') },/tsconfig\.strict\.json\(\d+,\d+\): error TS1005/],
  'a strict include that matches nothing': [{ strict: strictOver(['none/**/*.mjs']) }, /error TS18003/],
};

// protects: a broken config never reads as a clean count, which --update would write down as 0
test('rt-tsc: a run that did not check the code throws with tsc first such line, and --update leaves the baseline', async () => {
  const baselineDir = tmp('rt-tsc-baseline-');
  const held = formatBaseline({ tool: 'rt-tsc', mode: 'enforce', note: null, rules: { TS2339: 5, TS2345: 2 }, reportOnly: {} });
  fs.writeFileSync(path.join(baselineDir, 'rt-tsc.json'), held);
  for (const [name, [options, line]] of Object.entries(BROKEN)) {
    const error = await rtTsc(ctxIn(system(SOURCES, options))).then(() => null, (e) => e);
    assert.ok(error, `${name}: it threw nothing`);
    assert.match(error.message, /^tsc did not check the code: /, name);
    assert.match(error.message, line, name);
    const reportDir = tmp('rt-tsc-report-');
    fs.mkdirSync(path.join(reportDir, 'static'));
    fs.writeFileSync(path.join(reportDir, 'static', 'rt-tsc.json'), JSON.stringify(resultOf('rt-tsc', 'enforce', { ok: false, reason: error.message })));
    const done = update({ reportDir, baselineDir, tools: ['rt-tsc'] });
    assert.equal(done.entries[0].state, 'did not run', name);
    assert.equal(fs.readFileSync(path.join(baselineDir, 'rt-tsc.json'), 'utf8'), held, name);
  }
});

test('rt-tsc: a tsc killed by a signal after a source diagnostic did not run', async () => {
  const dir = system(SOURCES);
  const bin = path.join(dir, 'tsc');
  fs.writeFileSync(bin, "#!/bin/sh\necho \"lib/a.mjs(1,24): error TS2339: Property 'nope' does not exist on type '\\\"x\\\"'.\"\nkill -9 $$\n", { mode: 0o755 });
  await assert.rejects(rtTsc(ctxIn(dir, { bin })), /^Error: tsc was killed by SIGKILL$/);
});

const NULLABLE = '/** @param {string | null} s */\nexport const n = (s) => s.length;\n';

// protects: the strict project's codes are rules of their own, and a file both projects check is counted once
test('rt-tsc: the strict project adds strict/TSnnnn findings; files and suppressions count each file once', async () => {
  const both = { 'lib/n.mjs': NULLABLE, 'lib/s.mjs': '// @ts-ignore\nexport const s = 1;\n' };
  const got = await rtTsc(ctxIn(system({ ...SOURCES, ...both }, { strict: strictOver(['lib/a.mjs', 'lib/n.mjs', 'lib/s.mjs']) })));
  const seen = got.findings.map((f) => [f.rule, path.basename(f.file), f.line]);
  assert.deepEqual(seen, [['TS2339', 'a.mjs', 1], ['TS2345', 'b.mjs', 1], ['strict/TS2339', 'a.mjs', 1], ['strict/TS18047', 'n.mjs', 2], ['suppressed-ts', 's.mjs', 1]]);
  assert.deepEqual(got.metrics, { files: 5, 'files-with-errors': 3 });
});

// protects: a file outside the strict list, pulled in by an import, never counts a strict/* finding (#886)
test('rt-tsc: the strict project counts the files its include names, never a file an import pulls in', async () => {
  const importer = { 'lib/n.mjs': NULLABLE, 'lib/uses.mjs': "import { n } from './n.mjs';\nexport const u = n('x');\n" };
  const strictOf = async (include) => (await rtTsc(ctxIn(system({ ...SOURCES, ...importer }, { strict: strictOver(include) })))).findings.filter((f) => f.rule.startsWith('strict/'));
  assert.deepEqual(await strictOf(['lib/uses.mjs']), []);
  assert.deepEqual((await strictOf(['lib/uses.mjs', 'lib/n.mjs'])).map((f) => [f.rule, path.basename(f.file), f.line]), [['strict/TS18047', 'n.mjs', 2]]);
});

const filesUnder = (dir) => fs.readdirSync(path.join(systemRoot(), dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (['test', 'fixtures', 'node_modules'].includes(e.name) ? [] : filesUnder(`${dir}/${e.name}`)) : [`${dir}/${e.name}`]));

// protects: the first strict .ts leaf joins the strict project, and no file the project checked before leaves it (#1167)
test('rt-tsc: tsconfig.strict.json names lib/maintainability.ts beside every file it named before', async () => {
  const ctx = context({ tool: 'rt-tsc', root, tmp: tmp('rt-tsc-tmp-') });
  const named = namedFiles(await ctx.exec(ctx.appBin('tsc'), ['-p', 'tsconfig.strict.json', '--showConfig'], { cwd: systemRoot() }), 'tsconfig.strict.json').map((f) => path.posix.normalize(f));
  const before = [...filesUnder('types').filter((f) => f.endsWith('.d.ts')), 'quality/journal.mjs', ...filesUnder('lib').filter((f) => f.endsWith('.mjs'))];
  assert.deepEqual(before.filter((f) => !named.includes(f)), []);
  assert.ok(named.includes('lib/maintainability.ts'));
});

const LEAF = fs.readFileSync(path.join(systemRoot(), 'lib/maintainability.ts'), 'utf8');
const PACKAGE = fs.readFileSync(path.join(systemRoot(), 'package.json'), 'utf8');
const STRICT_ONLY = {
  'an implicit any': { from: 'const quoted = (text: string) =>', to: 'const quoted = (text) =>', rule: 'strict/TS7006', line: 9 },
  'a possibly undefined use': { from: '(map.get(key) ?? 0) + 1', to: 'map.get(key) + 1', rule: 'strict/TS2532', line: 31 },
};

// protects: a strict error in the .ts leaf raises a strict/ count by one, never hides behind a file that left the scope (#1167)
test('rt-tsc: one strict-only error in a copy of lib/maintainability.ts is one strict/TSnnnn more, under the real configs', async () => {
  const cases = Object.entries(STRICT_ONLY);
  for (const [name, { from }] of cases) assert.ok(LEAF.includes(from), name);
  const findingsOf = async (leaf) => (await rtTsc(ctxIn(system({ 'package.json': PACKAGE, 'lib/maintainability.ts': leaf }, { strict: STRICT })))).findings.map((f) => [f.rule, path.basename(f.file), f.line]);
  const [clean, ...broken] = await Promise.all([LEAF, ...cases.map(([, { from, to }]) => LEAF.replace(from, to))].map(findingsOf));
  assert.deepEqual(clean, [], 'the leaf as shipped');
  cases.forEach(([name, { rule, line }], i) => assert.deepEqual(broken[i], [[rule, 'maintainability.ts', line]], name));
});

// protects: a strict list tsc cannot print throws, never reads as a project with no files and no findings
test('rt-tsc: namedFiles throws on a failed or empty --showConfig, and returns its files', () => {
  assert.deepEqual(namedFiles({ code: 0, stdout: '{ "files": ["./lib/a.mjs"] }', stderr: '' }, 'tsconfig.strict.json'), ['./lib/a.mjs']);
  assert.throws(() => namedFiles({ code: 1, stdout: "error TS18003: No inputs were found in config file 'tsconfig.strict.json'.", stderr: '' }, 'tsconfig.strict.json'), /^Error: tsc did not list the files tsconfig\.strict\.json names: error TS18003/);
  assert.throws(() => namedFiles({ code: 0, stdout: '{}', stderr: '' }, 'tsconfig.strict.json'), /did not list the files/);
  assert.throws(() => namedFiles({ code: 0, stdout: 'not json', stderr: '' }, 'tsconfig.strict.json'), /did not list the files tsconfig\.strict\.json names: not json/);
});

const JOURNAL_TYPES =fs.readFileSync(path.join(systemRoot(), 'types', 'journal.generated.d.ts'), 'utf8');
const IMPORT = "/** @import { Input, RawRow, Stored } from '../types/journal.generated.d.ts' */\n";
const CONTRACTS = {
  'required-null': [`${IMPORT}/** @type {Input<'train_inputs'>} */\nexport const row = { event_id: null, train_issue: 1, input: 'go', value: 'yes', said_at: '2026-11-04T00:00:00Z' };\n`, [['strict/TS2322', 3]]],
  'nullable-read': [`${IMPORT}/** @param {Stored<'train_events'>} row */\nexport const lane = (row) => row.lane.toString();\n`, [['strict/TS18047', 3]]],
  'repeated-null': [`${IMPORT}/** @type {Input<'findings'>} */\nexport const row = { head: 'abc', finding_id: 'F1', recorded_at: 0, source: 'x', overlap_ids: null };\n`, [['strict/TS2322', 3]]],
  written: [
    `${IMPORT}/** @type {Input<'findings'>} */\nexport const row = { head: 'abc', finding_id: 'F1', recorded_at: '2026-11-04T00:00:00Z', source: 'x', pr: null };\n` +
      "/** @param {Stored<'train_events'>} row */\nexport const lane = (row) => row.lane?.toString() ?? 'none';\n" +
      "/** @param {RawRow} row */\nexport const pr = (row) => (typeof row.pr === 'string' ? Number(row.pr) : null);\n",
    [],
  ],
};

// protects: the declarations hold their contract under strict null checks, a REQUIRED, a NULLABLE and a REPEATED column alike
test('rt-tsc: journal contracts give exactly their strict codes, and a row written to its schema gives none', async () => {
  const files = Object.fromEntries(Object.entries(CONTRACTS).map(([name, [text]]) => [`lib/${name}.mjs`, text]));
  const got = await rtTsc(ctxIn(system({ ...files, 'types/journal.generated.d.ts': JOURNAL_TYPES }, { config: configOver(['lib/*.mjs']), strict: strictOver(['types/*.d.ts', 'lib/*.mjs']) })));
  for (const [name, [, expected]] of Object.entries(CONTRACTS)) {
    assert.deepEqual(got.findings.filter((f) => path.basename(f.file) === `${name}.mjs`).map((f) => [f.rule, f.line]), expected, name);
  }
  assert.equal(got.findings.filter((f) => !Object.keys(files).some((file) => f.file.endsWith(file))).length, 0);
});

// protects: the dozen readers of import('./settings.mjs').Entry keep a real type, never an any
test('rt-tsc: lib/settings.mjs still exports Entry as a type, held by its declaration', async () => {
  const copied = Object.fromEntries(['lib/release.mjs', 'lib/settings.mjs', 'lib/env-names.mjs', 'lib/pin.mjs', 'lib/system-root.mjs', 'types/settings.d.ts'].map((f) => [f, fs.readFileSync(path.join(systemRoot(), f), 'utf8')]));
  const reader = "/** @type {import('../lib/settings.mjs').Entry} */\nexport const entry = { key: 'k', variable: 'RT_K', scope: 'machine', levels: ['local'], valid: /x/, what: 'w', readers: [] };\n/** @type {import('../lib/settings.mjs').Entry} */\nexport const wrong = { key: 'k' };\n";
  const got = await rtTsc(ctxIn(system({ ...copied, 'check/entry.mjs': reader }, { config: configOver(['check/*.mjs']), strict: strictOver(['check/*.mjs']) })));
  assert.deepEqual(got.findings.map((f) => [f.rule, f.file.split('/').slice(-2).join('/'), f.line]), [['TS2740', 'check/entry.mjs', 4], ['strict/TS2740', 'check/entry.mjs', 4]]);
});

function product({ copy }) {
  const dir = tmp('rt-tsc-product-');
  copySystem(path.join(dir, 'rational-trains'), { tests: false });
  fs.mkdirSync(path.join(dir, 'app'));
  const declares = ['typescript', '@types/node', 'eslint', 'jscpd'];
  fs.writeFileSync(path.join(dir, 'app/package.json'), JSON.stringify({ name: 'site', devDependencies: Object.fromEntries(declares.map((p) => [p, '1.0.0'])) }));
  fs.writeFileSync(path.join(dir, PRODUCT_FILE), 'RT_APP_DIR=app\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\nRT_TEST_COMMAND=none\nRT_STATIC_BASELINES=none\n');
  if (copy) fs.writeFileSync(path.join(dir, COPY_FILE), 'source example-owner/example-repo\ncommit abc1234\n');
  const probe = "const r = await import('./rational-trains/ci/static/run.mjs'); const out = {}; for (const t of ['rt-tsc', 'rt-max-lines', 'rt-jscpd']) out[t] = await r.notApplicable(t); console.log(JSON.stringify(out));";
  const said = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, ...NAMES_ENV } });
  assert.equal(said.status, 0, said.stderr);
  return JSON.parse(said.stdout);
}

// protects: a product, recorded copy or archive install, never measures the system's own code as its own
test('rt-tsc, rt-max-lines and rt-jscpd: not applicable wherever the system is not the root; rt-tsc runs here', async () => {
  const expected = { 'rt-tsc': SYSTEM_ONLY_REASON, 'rt-max-lines': SYSTEM_ONLY_REASON, 'rt-jscpd': SYSTEM_ONLY_REASON };
  assert.deepEqual(product({ copy: true }), expected, 'a recorded copy');
  assert.deepEqual(product({ copy: false }), expected, 'an archive install, no record');
  assert.equal(SYSTEM_DIR, '.');
  assert.equal(await notApplicable('rt-tsc'), null);
  assert.equal(await notApplicable('rt-tsc', { systemDir: 'rational-trains' }), SYSTEM_ONLY_REASON);
});

// protects: a checkout without its dev dependencies never passes as zero findings
test('rt-tsc: with no node_modules/typescript here it did not run, never not applicable', async () => {
  const bare = tmp('rt-tsc-bare-');
  fs.writeFileSync(path.join(bare, 'package.json'), '{}');
  assert.equal(await notApplicable('rt-tsc', { root: bare, appDir: '.' }), null);
  await assert.rejects(rtTsc(context({ tool: 'rt-tsc', root: bare, tmp: tmp('rt-tsc-tmp-') })), /^Error: tsc is not installed \(.*node_modules\/\.bin\/tsc\): run npm install/);
});
