import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { productFacts } from '../../lib/product.mjs';
import { JS } from '../../lib/seams/product-adapter.mjs';
import { buildContext } from '../static/ratchet.mjs';
import { branchOf, findingsOf, lockfilePackages, scannedLockfile } from '../static/osv.mjs';

const pnpm = (added = false) => `lockfileVersion: '9.0'\npackages:\n  left-pad@1.3.0:\n    resolution: {integrity: sha512-old}\n${added ? '  is-number@7.0.0:\n    resolution: {integrity: sha512-new}\n' : ''}`;
const npm = (added = false) => JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/left-pad': { version: '1.3.0' }, ...(added ? { 'node_modules/is-number': { version: '7.0.0' } } : {}) } });

function contextOf(t, file, text, { adapter = 'js', extra = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2332-lockfile-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const facts = productFacts();
  const get = facts.get;
  t.mock.method(facts, 'get', (key) => key === 'productAdapter' ? adapter : get(key));
  for (const [name, content] of Object.entries({ [file]: text(true), ...extra })) fs.writeFileSync(path.join(root, name), content);
  const git = (args) => {
    if (args[0] === 'show') {
      if (args[1] === `base:${file}`) return text(false);
      throw new Error('not in the base');
    }
    if (args[0] === 'diff') return args.includes('--diff-filter=ACMRT') ? `${file}\0` : '';
    if (['ls-files', 'ls-tree', 'log'].includes(args[0])) return '';
    assert.fail(`unexpected git read: ${args.join(' ')}`);
  };
  const context = buildContext({ flagContext: { base: { ref: 'origin/main', mergeBase: 'base' } }, git, root, baselineDirs: [], copy: null });
  assert.equal(context.error, undefined);
  assert.deepEqual(context.files, [file]);
  return { root, context };
}

// protects: a valid custom adapter losing the lockfile delta and charging old vulnerabilities to the branch (integration)
test('[2332-63d9e9] deps.lock uses its declared pnpm format and an existing finding is drift', (t) => {
  const adapter = { ...JS, id: 'custom', lockfiles: [{ file: 'deps.lock', manager: 'pnpm', format: 'pnpm-lock', osv: true, installs: true }] };
  const { root, context } = contextOf(t, 'deps.lock', pnpm, { adapter: 'adapter.json', extra: { 'adapter.json': JSON.stringify(adapter) } });
  assert.deepEqual(scannedLockfile(root), { file: 'deps.lock', format: 'pnpm-lock' });
  assert.deepEqual(context.lockfile, ['is-number@7.0.0']);
  const result = findingsOf({
    found: ['left-pad', 'is-number'].map((name, i) => ({ source: 'lockfile', name, version: i ? '7.0.0' : '1.3.0', ids: [`CVE-2026-${i + 1}`], severity: 'high' })),
    imports: [], lock: lockfilePackages(pnpm(true), 'deps.lock', 'pnpm-lock'),
    suppressions: { active: [], expired: [], invalid: [] }, branch: branchOf(context), lockfile: 'deps.lock',
  });
  assert.equal(result.drift, 1);
  assert.deepEqual(result.findings.map((f) => Boolean(f.drift)), [true, false]);
});

// protects: the reference adapter's lockfile deltas changing while custom formats are repaired (integration)
for (const [file, text] of [['pnpm-lock.yaml', pnpm], ['package-lock.json', npm]]) {
  test(`[2332-49f0a7] reference ${file} keeps the same package delta`, (t) => {
    assert.deepEqual(contextOf(t, file, text).context.lockfile, ['is-number@7.0.0'], file);
  });
}

// protects: context claiming package changes for a lockfile the OSV gate does not scan (integration)
test('[2332-63d9e9] an adapter that keeps its lockfile from OSV has an empty lockfile delta', (t) => {
  const adapter = { ...JS, id: 'unscanned', lockfiles: [{ ...JS.lockfiles[0], osv: false }] };
  const { root, context } = contextOf(t, 'pnpm-lock.yaml', pnpm, { adapter: 'adapter.json', extra: { 'adapter.json': JSON.stringify(adapter) } });
  assert.ok('notApplicable' in scannedLockfile(root));
  assert.deepEqual(context.lockfile, []);
});
