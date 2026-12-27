import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';

import { foldersOf, NOT_FOLLOWED, read, ruleNames, run } from '../static/depcruise.mjs';
import { inApp } from '../../lib/product.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';
import { notHeld } from './fixtures/product.mjs';

const root = productRoot();
const load = createRequire(import.meta.url);

const scratches = [];
after(() => {
  for (const dir of scratches) fs.rmSync(dir, { recursive: true, force: true });
});

/** the first product's rules, in its config's order, as the core named them until #882. */
const FIRST = ['import-cycle', 'cross-page-import', 'component-in-utils-or-metrics', 'shared-imports-pages', 'domain-imports-ui', 'import-from-test'];
const config = (names) => ({ forbidden: names.map((name) => ({ name, severity: 'error', from: {}, to: {} })) });

const [folder] = foldersOf();
const report = (rules = FIRST, dependencies = [{ module: './b', resolved: `${folder}/b.js`, couldNotResolve: false, rules: [] }], violations = []) => ({
  modules: [
    { source: `${folder}/a.js`, dependencies },
    { source: `${folder}/b.js`, dependencies: [] },
  ],
  summary: {
    violations,
    totalCruised: 2,
    optionsUsed: { parser: 'tsc' },
    environment: { transpilersFound: [{ name: 'typescript', available: true }] },
    ruleSetUsed: config(rules),
  },
});
const counts = (result) => result.findings.reduce((n, f) => ({ ...n, [f.rule]: (n[f.rule] ?? 0) + (f.count ?? 1) }), {});

// protects: the first product's config reads as the six rules the core named before #882, in order
test("the first product's config reads as its six rules", () => {
  assert.deepEqual(ruleNames(config(FIRST)), FIRST);
});

test("the first product's real config is still those six (#1332)", { skip: notHeld('pnpm-lock.yaml', inApp('.dependency-cruiser.cjs')) }, () => {
  assert.deepEqual(ruleNames(load(path.join(root, inApp('.dependency-cruiser.cjs')))), FIRST);
});

const OWN = path.join(systemRoot(), '.dependency-cruiser.cjs');
const noOwn = fs.existsSync(OWN) ? false : 'no root config here';

// protects: the factory's own config losing a rule, or the parser the adapter demands; an entry of one name counted as a rule of its own (unit)
test("the factory's root config: its four rules, each named once, read by TypeScript's parser", { skip: noOwn }, () => {
  const own = load(OWN);
  assert.deepEqual(ruleNames(own), ['import-cycle', 'import-from-test', 'lib-stays-below', 'reviewers-not-queue']);
  assert.equal(own.options.parser, 'tsc');
});

/** The findings of the factory's own config over a scratch tree, as the adapter reads them. @param {Record<string, string[]>} tree each file and what it imports */
async function cruised(tree) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'depcruise-own-'));
  scratches.push(dir);
  for (const rel of new Set([...Object.keys(tree), ...Object.values(tree).flat()])) {
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), (tree[rel] ?? []).map((to) => `import '${path.posix.relative(path.posix.dirname(rel), to).replace(/^(?![.])/, './')}';\n`).join(''));
  }
  const folders = fs.readdirSync(dir);
  const out = path.join(dir, 'report.json');
  await promisify(execFile)(process.execPath, [path.join(systemRoot(), 'node_modules/dependency-cruiser/bin/dependency-cruiser.mjs'), ...folders, '--config', OWN, '--output-type', 'json', '--output-to', out], { cwd: dir, timeout: 300_000 });
  const seen = JSON.parse(fs.readFileSync(out, 'utf8'));
  const rules = ruleNames(load(OWN));
  const found = read(seen, { folders, rules }).findings.filter((f) => f.count === undefined);
  const imports = seen.modules.flatMap((m) => m.dependencies.flatMap((d) => (d.rules ?? []).map((r) => `${r.name}: ${m.source} imports ${d.resolved}`)));
  assert.equal(imports.length, found.length, 'the adapter counts each import once');
  return imports.sort();
}

// protects: [2122-7505e1] an upward import of lib/ passing, by a new importer, a new module of a debtor, or a folder the rule leaves out (process)
test('[2122-7866dc] lib-stays-below: a debt is one importer and one module, and any other upward import is a finding', { skip: noOwn }, async () => {
  assert.deepEqual(
    await cruised({
      'lib/stops.mjs': ['quality/gh/limit.mjs', 'quality/gh.mjs', 'lib/new.mjs'],
      'lib/bundle.mjs': ['cloud-reviewer/lib/scrub.mjs', 'quality/journal.mjs', 'quality/gh/limit.mjs'],
      'lib/new.mjs': ['quality/gh/limit.mjs', 'train/a.mjs', 'ci/a.mjs', 'cloud-reviewer/a.mjs', 'move/a.mjs'],
      'train/b.mjs': ['lib/new.mjs', 'quality/gh.mjs'],
    }),
    [
      'lib/bundle.mjs imports quality/gh/limit.mjs',
      'lib/new.mjs imports ci/a.mjs',
      'lib/new.mjs imports cloud-reviewer/a.mjs',
      'lib/new.mjs imports move/a.mjs',
      'lib/new.mjs imports quality/gh/limit.mjs',
      'lib/new.mjs imports train/a.mjs',
      'lib/stops.mjs imports quality/gh.mjs',
    ].map((line) => `lib-stays-below: ${line}`),
  );
});

// protects: a reviewer loading the release queue again, or a queue's test refused for importing it (process)
test('[2122-7866dc] reviewers-not-queue: a production import of the queue is a finding, a test\'s passes', { skip: noOwn }, async () => {
  assert.deepEqual(
    await cruised({
      'cloud-reviewer/report.mjs': ['train/release-queue.mjs', 'train/locked-reports.mjs'],
      'cloud-reviewer/lib/part.mjs': ['train/queue-locked-tests.mjs'],
      'cloud-reviewer/test/queue.test.mjs': ['train/release-queue.mjs', 'train/queue-locked-tests.mjs'],
    }),
    ['reviewers-not-queue: cloud-reviewer/lib/part.mjs imports train/queue-locked-tests.mjs', 'reviewers-not-queue: cloud-reviewer/report.mjs imports train/release-queue.mjs'],
  );
});

test('a config with no rule, or a nameless one, is refused', () => {
  for (const bad of [{}, { forbidden: [] }, null]) assert.throws(() => ruleNames(bad, 'x.cjs'), /^Error: x\.cjs names no rule in its forbidden list$/);
  assert.throws(() => ruleNames({ forbidden: [{ name: 'a' }, { severity: 'error' }] }, 'x.cjs'), /rule 2 of the forbidden list in x\.cjs has no name/);
});

test('every applied rule has a row, 0 when it found nothing, and so has import-not-followed', () => {
  const result = read(report(), { rules: FIRST });
  assert.deepEqual(counts(result), Object.fromEntries([...FIRST, NOT_FOLLOWED].map((rule) => [rule, 0])));
  assert.deepEqual(result.metrics, { modules: 2, imports: 1, unresolved: 0 });
});

// protects: a rule added to the config counts with no change to the core
test('a rule the config adds is counted', () => {
  const added = [...FIRST, 'lib-imports-train'];
  const finding = [{ module: './b', resolved: `${folder}/b.js`, couldNotResolve: false, rules: [{ name: 'lib-imports-train', severity: 'warn' }] }];
  const violations = [{ type: 'dependency', rule: { name: 'lib-imports-train' }, from: `${folder}/a.js`, to: `${folder}/b.js` }];
  const result = read(report(added, finding, violations), { rules: added });
  assert.equal(counts(result)['lib-imports-train'], 1);
  assert.deepEqual(result.findings.filter((f) => f.count === undefined).map((f) => [f.rule, f.severity]), [['lib-imports-train', 'warning']]);
});

for (const lost of FIRST) {
  test(`a report whose config lacks ${lost} is refused, not read as 0 of it`, () => {
    assert.throws(
      () => read(report(FIRST.filter((rule) => rule !== lost)), { rules: FIRST }),
      new RegExp(`^Error: depcruise ran without the rule ${lost}: check `),
    );
  });
}

test('a config that lost several rules names them all', () => {
  assert.throws(
    () => read(report(['import-cycle', 'cross-page-import', 'component-in-utils-or-metrics', 'import-from-test']), { rules: FIRST }),
    /depcruise ran without the rules shared-imports-pages, domain-imports-ui: check /,
  );
});

test('a renamed rule is a lost one', () => {
  assert.throws(
    () => read(report(FIRST.map((rule) => (rule === 'domain-imports-ui' ? 'domain-imports-screen' : rule))), { rules: FIRST }),
    /depcruise ran without the rule domain-imports-ui: /,
  );
});

// protects: a rule taken out of the config while the baseline holds it is said, never read as 0 and lowered
test('a rule the baseline holds and the config no longer names is refused', () => {
  const left = FIRST.filter((rule) => rule !== 'cross-page-import');
  assert.throws(
    () => read(report(left), { rules: left, held: ['cross-page-import', 'import-cycle'] }),
    /^Error: depcruise's baseline holds the rule cross-page-import, which \S+ no longer names: /,
  );
  assert.doesNotThrow(() => read(report(left), { rules: left, held: [NOT_FOLLOWED, 'import-cycle'] }), 'import-not-followed is the adapter\'s own');
});

// protects: a baseline holding an allowed list's or a required rule's count is read, not refused as a lost rule (#973 L3)
test("the allowed list's not-in-allowed and a required rule are applied rules, each with its row", () => {
  const withMore = (r) => ({ ...r, summary: { ...r.summary, ruleSetUsed: { ...r.summary.ruleSetUsed, allowed: [{ from: {}, to: {} }], allowedSeverity: 'warn', required: [{ name: 'needs-index', severity: 'error', module: {}, to: {} }] } } });
  const result = read(withMore(report()), { rules: FIRST, held: ['not-in-allowed', 'needs-index'] });
  assert.deepEqual(counts(result), Object.fromEntries([...FIRST, 'needs-index', 'not-in-allowed', NOT_FOLLOWED].map((rule) => [rule, 0])));
  assert.equal(result.findings.find((f) => f.rule === 'not-in-allowed').severity, 'warning');
  assert.throws(() => read(report(), { rules: FIRST, held: ['not-in-allowed'] }), /baseline holds the rule not-in-allowed, which \S+ no longer names/);
});

// protects: a bare import naming another source folder that does not resolve stops the cruise, never counted external (#973 C1)
test('an unresolved bare import of another source folder is refused', () => {
  const two = {
    ...report(),
    modules: [
      { source: 'lib/a.mjs', dependencies: [{ module: 'train/b', resolved: 'train/b', couldNotResolve: true, rules: [] }] },
      { source: 'train/b.mjs', dependencies: [] },
    ],
  };
  assert.throws(() => read(two, { rules: FIRST, folders: ['lib', 'train'] }), /could not follow 1 import of the app's own files \(the first: lib\/a\.mjs imports train\/b\)/);
});

test('run() reads the rules from the config it starts the tool with', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'depcruise-test-'));
  scratches.push(tmp);
  const at = path.join(tmp, inApp('.dependency-cruiser.cjs'));
  fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.writeFileSync(at, `module.exports = ${JSON.stringify(config(FIRST))};\n`);
  const ctx = (rules) => ({
    root: tmp,
    tmp,
    npmVersion: () => '0.0.0',
    appBin: (name) => name,
    exec: async (cmd, args) => {
      fs.writeFileSync(args[args.indexOf('--output-to') + 1], JSON.stringify(report(rules)));
      return { code: 0, signal: null, stdout: '', stderr: '' };
    },
  });
  assert.deepEqual(Object.keys(counts(await run(ctx(FIRST)))), [...FIRST, NOT_FOLLOWED]);
  await assert.rejects(run(ctx(FIRST.filter((rule) => rule !== 'shared-imports-pages'))), /depcruise ran without the rule shared-imports-pages: /);
});
