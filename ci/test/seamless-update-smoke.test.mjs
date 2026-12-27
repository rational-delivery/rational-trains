import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { stateDir } from '../../lib/files.mjs';
import { ledgerFile, readLedger } from '../../lib/update-migrations.mjs';
import { readActivation } from '../../train/activate.mjs';
import { PAUSED } from '../../train/dispatch-pause.mjs';
import { catalog, CLAUDE_SETTINGS } from '../../lib/plugin-settings.mjs';
import { healthCheck, VERDICTS } from '../../train/update-health.mjs';
import { migrated, N, N1, SOURCE, world } from './fixtures/seamless/world.mjs';

const w = world();
after(() => fs.rmSync(w.dir, { recursive: true, force: true }));
const MARKETPLACE = catalog().marketplace;
const read = (/** @type {string} */ file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
const json = (/** @type {string} */ file) => JSON.parse(String(read(file)));
const re = (/** @type {string} */ v) => v.replaceAll('.', '\\.');

/** @param {ReturnType<typeof w.product>} d @param {string[]} args */
function update(d, args, folder = 'rational-trains') {
  const r = spawnSync(process.execPath, [path.join(d.checkout, folder, 'train/update.mjs'), ...args], { cwd: d.checkout, env: d.env, encoding: 'utf8', timeout: 300_000 });
  const text = `${r.stdout}${r.stderr}`;
  return { code: r.status, text, left: text.split('What is left for you:\n').at(-1)?.trimEnd().split('\n') };
}
/** @param {ReturnType<typeof w.product>} d */
const standing = (d) => ({
  pin: json(path.join(d.wt, CLAUDE_SETTINGS)).extraKnownMarketplaces[MARKETPLACE].source.ref,
  plugin: json(path.join(d.home, '.claude/plugins/installed.json')).version,
  migrated: readLedger(ledgerFile(d.home, null)).migrated,
  head: d.git(d.wt, 'rev-parse', 'HEAD'),
});

// protects: the update path walked whole, each car's piece green alone while the trial, the merge, the activation, the health check or the rollback between them breaks
test('#960 a product N → N+1 → --to vN: the trial, the PR, the merge, the activation and health ✅ both ways, nothing left, the settings as at the start', () => {
  const p = w.product('shop');
  const dispatchEnv = path.join(p.home, '.config/rt-train/dispatch.env');
  const start = [read(p.envFile), read(dispatchEnv)];
  const up = update(p, ['--to', `v${N1}`, '--yes']);
  assert.equal(up.code, 0, up.text);
  for (const line of [/^the machine step, dry: would rewrite .*rational-trains\.env: 0\.9\.1 POSTHOG_HOST removed$/m, /^copy refresh: .* artifact sha256:[0-9a-f]{64}\)/m, /^ {2}PR #1: merged$/m, new RegExp(`^ {2}the machine: ${re(N1)} \\([0-9a-f]{8}\\) activated, from ${re(N)} `, 'm'), new RegExp(`^ {2}the health check: passed after v${re(N1)}$`, 'm')]) assert.match(up.text, line);
  assert.deepEqual(up.left, ['  nothing'], up.text);
  assert.deepEqual([read(p.envFile), standing(p)], [migrated('shop'), { pin: `v${N1}`, plugin: N1, migrated: N1, head: p.git(p.checkout, 'rev-parse', 'origin/main') }]);

  p.git(p.checkout, 'pull', '-q', '--ff-only', 'origin', 'main');
  const down = update(p, ['--to', `v${N}`, '--yes']);
  assert.equal(down.code, 0, down.text);
  for (const line of [`== Rational Trains update: ${N1} → ${N} (rollback)`, `  the settings newer than ${N}: 1 record(s) restored`, `  the health check: passed after v${N}`]) assert.ok(down.text.includes(line), `${line}\n${down.text}`);
  assert.deepEqual([read(p.envFile), read(dispatchEnv)], start, 'byte for byte, as before the update');
  assert.ok(!String(read(path.join(w.hub, 'calls.log'))).includes('\ngcloud '), 'no call reached the cloud');
  assert.match(down.text, new RegExp(`followed v${re(N1)} → v${re(N)}, 1 installation`));
  assert.deepEqual(standing(p), { pin: `v${N}`, plugin: N, migrated: N, head: p.git(p.checkout, 'rev-parse', 'origin/main') });
  assert.deepEqual(down.left, ['  nothing'], down.text);
});

// protects: #1052 a run on macOS reaching the developer's own launchd, which a fake HOME does not isolate
test("#1052 the world's launchctl is its fake: the call is logged and answered, launchd never reached", () => {
  const m = w.product('mac');
  const r = spawnSync('launchctl', ['print', 'gui/0/rt-seamless-none'], { env: m.env, encoding: 'utf8' });
  assert.equal(r.status, 0, String(r.error ?? r.stderr));
  assert.match(String(read(path.join(w.hub, 'calls.log'))), /^launchctl print gui\/0\/rt-seamless-none$/m);
});

// protects: the factory's own update (#949) checked or activated through a PR, or its check leaving the machine changed
test("#960 the factory's checkout: --check changes nothing, then --to vN+1 activates the tag with no PR, health ✅, nothing left", () => {
  const f = w.factory();
  const was = f.git(f.wt, 'rev-parse', 'HEAD');
  const check = update(f, ['--check'], '');
  assert.equal(check.code, 0, check.text);
  assert.ok(check.text.includes(`installed ${N} (run by ${f.wt}); latest ${N1}; target ${N1} (${SOURCE})`), check.text);
  assert.match(check.text, /^ {2}the trial: passed, then discarded \(--check\): nothing was changed$/m);
  assert.deepEqual([f.git(f.wt, 'rev-parse', 'HEAD'), readActivation(f.home, null)], [was, null]);

  const r = update(f, ['--to', `v${N1}`], '');
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, new RegExp(`^ {2}the machine: ${re(N1)} \\([0-9a-f]{8}\\) activated, from ${re(N)} `, 'm'));
  assert.match(r.text, new RegExp(`^ {2}the health check: passed after v${re(N1)}$`, 'm'));
  assert.deepEqual(r.left, ['  nothing'], r.text);
  assert.deepEqual([f.git(f.wt, 'rev-parse', 'HEAD'), readActivation(f.home, null)?.caller, read(path.join(w.hub, 'pulls.json'))?.includes(SOURCE) ?? false], [f.git(f.checkout, 'rev-parse', `v${N1}^{commit}`), 'update', false]);
});

// protects: a broken release whose health check lets the next tick start trains on it, or pushes on every check
test('#960 an N+1 whose smoke fails twice pauses the dispatcher with one push, through notify.sh', async () => {
  const q = w.product('kiosk');
  const copy = spawnSync(process.execPath, [path.join(q.checkout, 'rational-trains/ci/copy-refresh.mjs'), '--root', q.checkout, '--to', `v${N1}`, '--source', SOURCE], { env: q.env, encoding: 'utf8' });
  assert.equal(copy.status, 0, copy.stderr);
  fs.appendFileSync(path.join(q.checkout, 'rational-trains/train/dispatch.mjs'), "\nthrow new Error('a broken release');\n");
  q.git(q.checkout, 'commit', '-qam', `a broken ${N1}`);
  q.git(q.wt, 'checkout', '-q', '--detach', q.git(q.checkout, 'rev-parse', 'HEAD'));
  const env = { ...q.env, RT_QUALITY_OFF: '1' };
  const runs = [await healthCheck({ wt: q.wt, env, sleep: () => {} }), await healthCheck({ wt: q.wt, env, sleep: () => {} })];
  assert.deepEqual(runs.map((h) => [h.verdict, h.failed, h.paused]), [[VERDICTS.failed, 'smoke', 'held'], [VERDICTS.failed, 'smoke', 'held']], runs.map((h) => h.lines.join('\n')).join('\n'));
  assert.deepEqual(json(path.join(stateDir(q.home, null), PAUSED)).reason, `health: smoke after v${N1}`);
  const pushes = String(read(path.join(w.hub, 'pushes.log'))).split('\n\nnotifications: the train panel\n').filter((p) => p.trim());
  assert.equal(pushes.length, 1, pushes.join('\n'));
  assert.match(pushes[0], new RegExp(`Rational Trains v${re(N1)} failed its health check twice: smoke \\(FAILED .*train/dispatch\\.mjs`));
});
