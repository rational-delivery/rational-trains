// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ENV_FILE, loadSettings, PRODUCT_FILE, REGISTRY } from '../../lib/settings.mjs';
import { loadFacts, NONE, OLD_DATABASE, placeOf, placesOf } from '../../lib/product.mjs';
import { FACT_PLACEHOLDERS, foldersPattern, OLD_REPORT_PRODUCT_FOLDERS, renderTemplate } from '../../lib/config.mjs';
import { checkLedgers, describe, functionsDir, migrationFiles, migrationsDir } from '../../quality/migration-ledger.mjs';
import { kindOf, kindsWith } from '../../quality/human.mjs';
import { stepPatterns, trainSteps } from '../../quality/project-fields.mjs';
import { importRoots, listImports, OLD_IMPORT_ROOTS } from '../../ci/static/osv.mjs';
import { analyticsLanding, OLD_ANALYTICS_LANDING, OLD_SENT_ELSEWHERE, sentElsewhere } from '../../quality/tile-check.mjs';

const NO_PROBES = { metadata: () => null, gcloud: () => null, gitRemote: () => null };
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const facts = (values) => (key) => values[key] ?? null;

const KEYS = {
  RT_MIGRATIONS_DIR: 'supabase/migrations',
  RT_FUNCTIONS_DIR: 'supabase/functions',
  RT_IMPORT_ROOTS: 'supabase/functions functions',
  RT_ANALYTICS_LANDING: 'apps/site/src',
  RT_ANALYTICS_ELSEWHERE: '.rational/analytics-elsewhere.json',
  RT_REPORT_PRODUCT_FOLDERS: 'tools/qa',
};

function checkout(product, env = {}) {
  const dir = tmp('rt-1596-');
  fs.mkdirSync(path.join(dir, '.git'));
  fs.writeFileSync(path.join(dir, PRODUCT_FILE), product);
  fs.writeFileSync(path.join(dir, ENV_FILE), '');
  const settings = loadSettings({ env, root: dir, repoRoot: dir, localDir: null, probes: NO_PROBES });
  return { dir, settings, facts: loadFacts({ env, settings }) };
}

test('#1596 the keys are registered facts at the project level, and their shapes hold', (t) => {
  for (const variable of Object.keys(KEYS)) {
    const e = REGISTRY.find((r) => r.variable === variable);
    assert.ok(e, variable);
    assert.deepEqual(e.levels, ['project'], variable);
    assert.equal(e.productFact, true, variable);
    assert.ok(e.what.length > 30 && e.readers.length > 1, `${variable} says what it is and who reads it`);
  }
  const set = checkout(Object.entries(KEYS).map(([v, value]) => `${v}=${value}`).join('\n') + '\n');
  t.after(() => fs.rmSync(set.dir, { recursive: true, force: true }));
  for (const [variable, value] of Object.entries(KEYS)) assert.equal(set.facts.get(REGISTRY.find((r) => r.variable === variable).key), value, variable);
  for (const line of ['RT_MIGRATIONS_DIR=../db', 'RT_IMPORT_ROOTS=a  b', 'RT_IMPORT_ROOTS=a none', "RT_REPORT_PRODUCT_FOLDERS=tools/'qa'", 'RT_ANALYTICS_LANDING=/abs/src']) {
    const bad = checkout(`${line}\n`);
    t.after(() => fs.rmSync(bad.dir, { recursive: true, force: true }));
    const key = REGISTRY.find((r) => r.variable === line.slice(0, line.indexOf('='))).key;
    assert.throws(() => bad.settings.get(key), /is not (?:a )?plain path/, line);
  }
});

test('#1596 placeOf and placesOf: unset the old path, none nothing, a value as written', () => {
  assert.equal(placeOf('k', 'old', () => null), 'old');
  assert.equal(placeOf('k', 'old', () => NONE), null);
  assert.equal(placeOf('k', 'old', () => 'db/m'), 'db/m');
  assert.deepEqual(placesOf('k', ['a', 'b'], () => null), ['a', 'b']);
  assert.deepEqual(placesOf('k', ['a', 'b'], () => NONE), []);
  assert.deepEqual(placesOf('k', ['a'], () => 'x y'), ['x', 'y']);
});

test("#1596 the database's places: the ledger, the hours estimate and the board's steps follow the facts", async () => {
  assert.equal(migrationsDir(() => null, true), OLD_DATABASE.migrationsDir);
  assert.equal(functionsDir(() => null, true), OLD_DATABASE.functionsDir);
  assert.deepEqual(OLD_DATABASE, { migrationsDir: 'supabase/migrations', functionsDir: 'supabase/functions' });
  assert.equal(kindsWith(OLD_DATABASE.migrationsDir)('supabase/migrations/20261010000000_x.sql'), 'migration');
  assert.equal(kindOf('supabase/migrations/20261010000000_x.sql'), 'migration', "this checkout's (unset or the first product's value)");

  const kinds = kindsWith('db/migrate');
  assert.deepEqual(['db/migrate/20261010000000_x.sql', 'supabase/migrations/20261010000000_x.sql', 'db/migrate/.sql', 'db/migrate.sql'].map(kinds), ['migration', 'code', 'code', 'code']);
  assert.deepEqual(['supabase/migrations/20261010000000_x.sql'].map(kindsWith(null)), ['code'], 'none: no file is a migration');
  const files = [
    { mergedAt: '2026-10-24T08:00:00Z', path: 'db/migrate/20261024000000_new.sql', change: 'ADDED' },
    { mergedAt: '2026-10-24T08:00:00Z', path: 'supabase/migrations/20261024000001_old_place.sql', change: 'ADDED' },
    { mergedAt: '2026-10-24T08:00:00Z', path: 'edge/fns/hello/index.ts', change: 'MODIFIED' },
    { mergedAt: '2026-10-24T08:00:00Z', path: 'supabase/functions/old-place/index.ts', change: 'MODIFIED' },
    { mergedAt: '2026-10-24T08:00:00Z', path: 'edge.fns/x/index.ts', change: 'MODIFIED' },
  ];
  assert.deepEqual(trainSteps(files, stepPatterns({ migrations: 'db/migrate', functions: 'edge.fns' })), { migrations: [{ file: '20261024000000_new.sql', version: '20261024000000' }], functions: [{ name: 'x', since: '2026-10-24T08:00:00Z' }] }, "a folder's dot is a dot, not any character");
  assert.deepEqual(trainSteps(files, stepPatterns({ migrations: null, functions: null })), { migrations: [], functions: [] }, 'none: no step');
  assert.deepEqual(trainSteps(files, stepPatterns({ migrations: OLD_DATABASE.migrationsDir, functions: OLD_DATABASE.functionsDir })).functions, [{ name: 'old-place', since: '2026-10-24T08:00:00Z' }]);

  const dir = tmp('rt-1596-db-');
  fs.writeFileSync(path.join(dir, '20261024000000_new.sql'), '');
  fs.writeFileSync(path.join(dir, 'README.md'), '');
  assert.deepEqual(migrationFiles(dir), [{ version: '20261024000000', name: 'new' }]);
  assert.deepEqual(migrationFiles(null), []);
  let asked = 0;
  const none = await checkLedgers({ fact: facts({ migrationsDir: NONE }), token: 't0ken', fetchImpl: async () => (asked++, { ok: false }) });
  assert.equal(none.ok, true, 'a product with no migrations holds no train');
  assert.equal(asked, 0, 'and asks no ledger');
  assert.deepEqual(describe(none), ['== migrations: none to check (RT_MIGRATIONS_DIR is none: the product has no migrations folder)']);
  const elsewhere = await checkLedgers({ fact: facts({ migrationsDir: 'no/such/folder' }), token: 't0ken', fetchImpl: async () => ({ ok: true, json: async () => [] }) });
  assert.equal(elsewhere.ok, false);
  assert.match(elsewhere.envs.dev.error, /no migrations directory \(ENOENT\)/, 'a folder named and not there is said, never read as clean');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('#1596 the OSV import roots: the product names them, none is none, unset the old two', () => {
  assert.deepEqual(importRoots(() => null), ['supabase/functions', 'functions']);
  assert.deepEqual(importRoots(() => null), [...OLD_IMPORT_ROOTS]);
  assert.deepEqual(importRoots(() => NONE), []);
  assert.deepEqual(importRoots(() => 'workers/edge'), ['workers/edge']);
  const root = tmp('rt-1596-osv-');
  fs.mkdirSync(path.join(root, 'workers/edge'), { recursive: true });
  fs.writeFileSync(path.join(root, 'workers/edge/index.ts'), "import { z } from 'npm:zod@3.23.8';\n");
  assert.deepEqual(listImports(root, importRoots(() => 'workers/edge')).map((i) => `${i.file} ${i.name}@${i.spec}`), ['workers/edge/index.ts zod@3.23.8']);
  assert.deepEqual(listImports(root, importRoots(() => NONE)), []);
  assert.throws(() => listImports(root, importRoots(() => null)), /the folder supabase\/functions is not there: RT_IMPORT_ROOTS/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("#1596 the weekly report's product folders render into query 8", () => {
  assert.equal(FACT_PLACEHOLDERS.product_folders(() => null), '^(?:tools/qa)/');
  assert.deepEqual(OLD_REPORT_PRODUCT_FOLDERS, ['tools/qa']);
  const two = new RegExp(FACT_PLACEHOLDERS.product_folders(() => 'tools/e2e ci/product.lane'));
  assert.deepEqual(['tools/e2e/a.mjs', 'ci/product.lane/x', 'ci/productxlane/x', 'tools/qa/a.mjs', 'xtools/e2e/a'].map((p) => two.test(p)), [true, true, false, false, false]);
  const none = new RegExp(FACT_PLACEHOLDERS.product_folders(() => NONE));
  assert.deepEqual(['tools/qa/a.mjs', '', 'a'].map((p) => none.test(p)), [false, false, false], 'none holds no path');
  assert.equal(foldersPattern([]), '[^\\s\\S]');
  const cfg = /** @type {any} */ ({ project: 'p-proj', dataset: 'd' });
  const query = fs.readFileSync(new URL('../../report/queries.sql', import.meta.url), 'utf8');
  assert.match(renderTemplate(query, cfg, { fact: facts({ reportProductFolders: 'tools/e2e' }) }), /CASE WHEN REGEXP_CONTAINS\(path, r'\^\(\?:tools\/e2e\)\/'\) THEN/);
  assert.match(renderTemplate(query, cfg, { fact: () => null }), /CASE WHEN REGEXP_CONTAINS\(path, r'\^\(\?:tools\/qa\)\/'\) THEN/);
  assert.throws(() => renderTemplate('{{product_folder}}', cfg), /unknown placeholder \{\{product_folder\}\}: the names are .*product_folders/);
});

test('#1596 RT_PRODUCT_FACTS=off: every reader of this car takes its old path', (t) => {
  const other = 'RT_MIGRATIONS_DIR=db/m\nRT_FUNCTIONS_DIR=db/f\nRT_IMPORT_ROOTS=db/f\nRT_ANALYTICS_LANDING=site/src\nRT_ANALYTICS_ELSEWHERE=none\nRT_REPORT_PRODUCT_FOLDERS=none\n';
  const on = checkout(other);
  const off = checkout(other, { RT_PRODUCT_FACTS: 'off' });
  t.after(() => [on, off].forEach((c) => fs.rmSync(c.dir, { recursive: true, force: true })));
  const read = (f) => {
    const fact = (k) => f.get(k);
    return [migrationsDir(fact, !f.on), functionsDir(fact, !f.on), importRoots(fact), analyticsLanding(fact), sentElsewhere({ fact }), FACT_PLACEHOLDERS.product_folders(fact)];
  };
  assert.deepEqual(read(on.facts), ['db/m', 'db/f', ['db/f'], 'site/src', {}, '[^\\s\\S]']);
  assert.deepEqual(read(off.facts), [OLD_DATABASE.migrationsDir, OLD_DATABASE.functionsDir, [...OLD_IMPORT_ROOTS], OLD_ANALYTICS_LANDING, OLD_SENT_ELSEWHERE, '^(?:tools/qa)/']);
});
