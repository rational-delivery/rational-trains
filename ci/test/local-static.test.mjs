// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { concurrencyOf, localCheck, localLines } from '../static/local.mjs';
import { verdict } from '../static/ratchet.mjs';
import { pool, runStage } from '../static/run.mjs';
import { staticTimes } from '../../cloud-reviewer/car-report.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = productRoot();
const STANDIN = path.join(here, 'fixtures/static-standin.mjs');
const LOCAL = path.join(systemRoot(), 'ci/static/local.mjs');
const WRAPPER = fs.readFileSync(path.join(systemRoot(), 'ci/cloud-test.sh'), 'utf8');

const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

const found = (n) => ({ version: '1.0.0', findings: Array.from({ length: n }, (_, i) => ({ rule: 'unused', file: `src/f${i}.js`, line: i + 1 })) });

/** A scratch tree: `tools` is { name: { mode, allowed, behaviour } }, each run by the stand-in adapter. */
function tree(tools) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-static-'));
  made.push(dir);
  const staticDir = path.join(dir, 'static');
  const baselineDir = path.join(staticDir, 'baseline');
  fs.mkdirSync(baselineDir, { recursive: true });
  const set = (tool, behaviour) => fs.writeFileSync(path.join(staticDir, `${tool}.behaviour.json`), JSON.stringify(behaviour));
  for (const [tool, { mode = 'enforce', allowed = 2, behaviour }] of Object.entries(tools)) {
    fs.copyFileSync(STANDIN, path.join(staticDir, `${tool}.mjs`));
    fs.writeFileSync(path.join(baselineDir, `${tool}.json`), `${JSON.stringify({ tool, mode, rules: { unused: allowed } }, null, 2)}\n`);
    set(tool, behaviour);
  }
  const reportDir = path.join(dir, 'report');
  const cloud = async (changed) => {
    await runStage({ root: dir, staticDir, baselineDir, reportDir, log: () => {} });
    return verdict({ reportDir, baselineDir, changed });
  };
  const local = (options = {}) => localCheck({ root: dir, staticDir, baselineDir, concurrency: 2, ...options });
  return { dir, staticDir, baselineDir, set, cloud, local };
}

const judged = (tools) => tools.filter((t) => t.state === 'ok').map((t) => ({ tool: t.tool, failed: t.failed, increases: t.increases.map((r) => [r.rule, r.count, r.baseline, r.newPlaces ?? null]) }));

test('the local verdict and the cloud stage agree on the same tree', async () => {
  const t = tree({ knipish: { behaviour: found(3) }, lintish: { behaviour: found(2) }, reported: { mode: 'report', allowed: 0, behaviour: found(5) } });
  const changed = { files: ['src/f2.js'] };
  const cloud = await t.cloud(changed);
  const local = await t.local({ changed });
  assert.equal(cloud.verdict, 'FAILED');
  assert.equal(local.verdict, cloud.verdict);
  assert.deepEqual(judged(local.judged.tools), judged(cloud.tools));
  assert.deepEqual(judged(local.judged.tools).find((x) => x.tool === 'knipish').increases, [['unused', 3, 2, ['src/f2.js:3']]]);
  const lines = localLines(local);
  assert.match(lines[0], /^== static here: FAILED in \d+\.\d s: 3 ran$/);
  assert.ok(lines.includes('!! knipish · unused: 3 findings, the baseline allows 2 (+1)'), lines.join('\n'));
  assert.ok(lines.includes('      in the files this branch changed: src/f2.js:3'), lines.join('\n'));

  t.set('knipish', found(2));
  assert.equal((await t.cloud(changed)).verdict, 'PASSED');
  assert.equal((await t.local({ changed })).verdict, 'PASSED');
});

test('a missing binary skips its tool with a line and never fails the check', async () => {
  const t = tree({ semgrepish: { behaviour: { exec: ['rt-no-such-binary-1779', []] } }, lintish: { behaviour: found(1) } });
  const local = await t.local();
  assert.equal(local.verdict, 'PASSED');
  assert.equal(local.ran, 1);
  assert.deepEqual(local.skipped.map((s) => s.tool), ['semgrepish']);
  assert.match(local.skipped[0].reason, /rt-no-such-binary-1779 cannot be started \(ENOENT\)/);
  const text = localLines(local).join('\n');
  assert.match(text, /^== static here: PASSED in \d+\.\d s: 1 ran, 1 skipped here \(the cloud run judges it\)$/m);
  assert.match(text, /^ {3}semgrepish skipped here: rt-no-such-binary-1779 cannot be started/m);
  assert.doesNotMatch(text, /did not run/i);
  assert.equal((await t.cloud(null)).verdict, 'PASSED', 'a car run in the cloud passes too');
});

test('#745 a tool not installed here is skipped and named, and fails no check, even under RT_STATIC_MISSING=fail', async () => {
  const t = tree({ lintish: { behaviour: found(1) } });
  fs.writeFileSync(path.join(t.staticDir, 'scannerish.mjs'), "export const FROM_PATH = ['rt-745-no-such-binary'];\nexport async function run() { throw new Error('never started'); }\n");
  fs.writeFileSync(path.join(t.baselineDir, 'scannerish.json'), `${JSON.stringify({ tool: 'scannerish', mode: 'enforce', rules: {} })}\n`);
  process.env.RT_STATIC_MISSING = 'fail';
  try {
    const local = await t.local();
    assert.deepEqual([local.verdict, local.ran, local.skipped], ['PASSED', 1, [{ tool: 'scannerish', reason: 'not installed on this machine: rt-745-no-such-binary' }]]);
    assert.match(localLines(local).join('\n'), /^ {3}scannerish skipped here: not installed on this machine: rt-745-no-such-binary$/m);
    assert.equal((await t.cloud(null)).verdict, 'FAILED', 'the run on this machine fails it');
  } finally {
    delete process.env.RT_STATIC_MISSING;
  }
});

test('the check writes nothing, prints no lowering and leaves the raise check to the cloud', async () => {
  const t = tree({ lintish: { allowed: 5, behaviour: found(1) } });
  const baseline = fs.readFileSync(path.join(t.baselineDir, 'lintish.json'), 'utf8');
  await t.local();
  const before = fs.readdirSync(t.dir, { recursive: true }).sort();
  const changed = { files: ['static/baseline/lintish.json'], raises: [{ file: 'static/baseline/lintish.json', tool: 'lintish', rule: 'unused', before: 1, after: 5, approved: false, approval: null, why: 'no trailer' }] };
  assert.equal(verdict({ reportDir: path.join(t.dir, 'none'), baselineDir: t.baselineDir, changed }).verdict, 'FAILED', 'the cloud fails the raise');
  const local = await t.local({ changed });
  assert.equal(local.verdict, 'PASSED');
  assert.doesNotMatch(localLines(local).join('\n'), /--update|lowered/);
  assert.equal(fs.readFileSync(path.join(t.baselineDir, 'lintish.json'), 'utf8'), baseline);
  assert.deepEqual(fs.readdirSync(t.dir, { recursive: true }).sort(), before);
});

test('the tools run at most half the free cores at once', async () => {
  assert.equal(concurrencyOf(8, 0), 4);
  assert.equal(concurrencyOf(8, 3.2), 2);
  assert.equal(concurrencyOf(8, 12), 1);
  assert.equal(concurrencyOf(1, 0), 1);
  assert.equal(concurrencyOf(8, Number.NaN), 4);
  let now = 0;
  let most = 0;
  const out = await pool([5, 1, 3, 2, 4], 2, async (n) => {
    most = Math.max(most, (now += 1));
    await new Promise((resolve) => setTimeout(resolve, n));
    now -= 1;
    return n * 10;
  });
  assert.equal(most, 2);
  assert.deepEqual(out, [50, 10, 30, 20, 40], 'in the order given');
  assert.deepEqual(await pool([1, 2], Infinity, async (n) => n), [1, 2]);
});

test('the wrapper runs the check before the upload and the car report shows its time', () => {
  const at = (text) => {
    const i = WRAPPER.indexOf(text);
    assert.ok(i >= 0, `cloud-test.sh has no ${text}`);
    return i;
  };
  assert.match(WRAPPER, /--no-local-static\) local_static=0; shift ;;/);
  const check = at('node $rt/ci/static/local.mjs --context "$tmp/extra/$rt/ci/static-context.json" --out "$tmp/local-static.json"');
  assert.ok(at('ratchet.mjs --changed') < check && at('--mark-release') < check, 'after the context');
  assert.ok(check < at('pack_source "$tmp"') && check < at('select.mjs --launch cloud-build'), 'before the upload');
  assert.match(WRAPPER, /if \[ "\$coverage" = 0 \] && \[ "\$release" = 0 \] && \[ "\$local_static" = 1 \]; then\n {2}set \+e\n.*\n {2}local_rc=\$\?\n {2}set -e\n {2}if \[ "\$local_rc" = 1 \] && \[ -s "\$tmp\/local-static\.json" \]; then\n.*\n {4}exit 1\n/);
  const start = at('if [ "$coverage" = 0 ] && [ "$release" = 0 ]');
  const block = WRAPPER.slice(start, WRAPPER.indexOf('\nfi\n', start) + 4);
  const wrapped = (rc, wrote) =>
    spawnSync('bash', ['-c', `set -euo pipefail\ntmp=$(mktemp -d)\ntrap 'rm -rf "$tmp"' EXIT\nrt=rational-trains; coverage=0; release=0; local_static=1\nnode() { ${wrote ? 'echo "{}" > "$tmp/local-static.json"; ' : ''}return ${rc}; }\n${block}echo went-up`], { encoding: 'utf8' });
  for (const [rc, wrote, status, up] of [[0, true, 0, true], [1, true, 1, false], [1, false, 0, true], [2, false, 0, true], [143, false, 143, false], [130, false, 130, false]]) {
    const r = wrapped(rc, wrote);
    assert.equal(r.status, status, `exit ${rc}: ${r.stderr}`);
    assert.equal(r.stdout.includes('went-up'), up, `exit ${rc}${wrote ? ' with a verdict' : ''}`);
  }
  assert.match(WRAPPER, /"\$provision_seconds" "\$tmp\/local-static\.json" "\$tmp\/outcome\.json"\n/);
  assert.match(WRAPPER, /, localStatic, \.\.\.notRun \}, null, 2\)\);/);

  const usage = spawnSync(process.execPath, [LOCAL, '--bogus'], { encoding: 'utf8' });
  assert.equal(usage.status, 2, 'a usage error is not the ratchet failing');

  assert.equal(staticTimes({ localStatic: { seconds: 31.4 }, staticAnalysis: { tools: [{ seconds: 12 }, { seconds: 88.6 }, { seconds: null }] } }), ' · static 31.4 s here, 88.6 s in the cloud');
  assert.equal(staticTimes({ localStatic: { seconds: 2 } }), ' · static 2 s here, – in the cloud');
  assert.equal(staticTimes({ localStatic: null }), '');
  assert.equal(staticTimes({}), '');
});
