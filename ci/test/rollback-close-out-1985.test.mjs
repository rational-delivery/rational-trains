import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { ENV_FILE, localFilesOf, machinePath, PRODUCT_FILE } from '../../lib/settings.mjs';
import { ledgerFile, readLedger, writeLedger } from '../../lib/update-migrations.mjs';
import { catalog, CLAUDE_SETTINGS } from '../../lib/plugin-settings.mjs';
import { leftIn, TEAMMATES } from '../../train/setup/rehearsal-repos.mjs';
import { STAND_IN, world } from './fixtures/seamless/world.mjs';

const [N, N1] = ['0.7.47', '0.8.0'];
const NAME = 'rt-shop';
const w = world({ versions: [N, N1], standIns: true });
after(() => fs.rmSync(w.dir, { recursive: true, force: true }));
const read = (/** @type {string} */ file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);

/** @param {ReturnType<typeof w.product>} p @param {string} to */
function update(p, to) {
  const r = spawnSync(process.execPath, [path.join(p.checkout, 'rational-trains', 'train/update.mjs'), '--to', `v${to}`, '--yes'], { cwd: p.checkout, env: p.env, encoding: 'utf8', timeout: 300_000 });
  return { code: r.status, stdout: r.stdout, text: `${r.stdout}${r.stderr}` };
}
/** The check's ❌ items by label, as the rung runs it: RT_DEPLOYMENT in rational-trains.env alone. @param {ReturnType<typeof w.product>} p */
function marks(p) {
  const r = spawnSync(process.execPath, [path.join(p.checkout, 'rational-trains', 'train/deployment.mjs'), '--check', '--root', p.checkout], { cwd: p.checkout, env: p.env, encoding: 'utf8', timeout: 300_000 });
  const items = r.stdout.split('\n').flatMap((l) => {
    const m = /^ {2}(✅|❌|⚠️) (.+?)(?::|$)/u.exec(l);
    return m ? [{ mark: m[1], label: m[2] }] : [];
  });
  return { red: new Set(items.filter((i) => i.mark === '❌').map((i) => i.label)), product: items.find((i) => i.label.startsWith(PRODUCT_FILE))?.mark, text: r.stdout };
}

// protects: [2073-58641d] the close-out's rollback from 0.8.0 to 0.7.47 stopping at the trial's settings check on a product-file line 0.8.0 wrote and 0.7.47's loader refuses, or leaving a teammate's step as this machine's
test('[2073-58641d] a named deployment rolled back from 0.8.0 to 0.7.47 passes the trial, leaves nothing for a person and its settings files byte for byte', () => {
  const p = w.product(NAME, { named: true, synced: true });
  const conf = path.join(p.checkout, PRODUCT_FILE);
  const files = [path.join(p.checkout, ENV_FILE), path.join(p.checkout, CLAUDE_SETTINGS), ...localFilesOf(NAME).map((f) => machinePath(p.home, f))];
  const [start, product, red] = [files.map(read), read(conf), marks(p).red];

  const up = update(p, N1);
  assert.equal(up.code, 0, up.text);
  p.git(p.checkout, 'pull', '-q', '--ff-only', 'origin', 'main');
  assert.ok(String(read(conf)).endsWith(`\n${STAND_IN.renamed}=${STAND_IN.value}\n${STAND_IN.added}=${STAND_IN.value}\n`), `0.8.0's migration renamed one line and wrote another: ${read(conf)}`);

  const down = update(p, N);
  assert.equal(down.code, 0, down.text);
  for (const line of [`the rollback's product file: ${STAND_IN.renamed} → ${STAND_IN.old}`, `the rollback's product file: ${STAND_IN.added} removed`, 'the settings check: 0 newly ❌']) assert.ok(down.text.includes(line), `${line}\n${down.text}`);
  assert.deepEqual(leftIn(down.stdout), [], 'nothing for a person on this machine');
  assert.deepEqual(leftIn(down.stdout, TEAMMATES), [`each teammate, once they pull main: node rational-trains/lib/plugin-refresh.mjs --refresh --rollback, then a restart of their session (no session hook moves a plugin down, and v${N} waits on v${N1}'s)`]);

  p.git(p.checkout, 'pull', '-q', '--ff-only', 'origin', 'main');
  assert.equal(read(path.join(p.checkout, 'rational-trains', 'VERSION')), `${N}\n`);
  assert.equal(JSON.parse(String(read(path.join(p.checkout, CLAUDE_SETTINGS)))).extraKnownMarketplaces[catalog().marketplace].source.ref, `v${N}`);
  assert.deepEqual(files.map(read), start, 'each settings file the rung reads, byte for byte as before the update');
  assert.equal(read(conf), product, "the product file as 0.7.47's tools wrote it");
  const ledger = readLedger(ledgerFile(p.home, NAME));
  assert.deepEqual([ledger.migrated, ledger.update ?? null], [N, null], 'the ledger closed at 0.7.47');
  const after = marks(p);
  assert.equal(after.product, '✅', after.text);
  assert.deepEqual([...after.red].filter((l) => !red.has(l)), [], after.text);
});

// protects: #2073 C1 a rollback while the update's range is still open, whose trial took the range's start for the copy on main and kept the lines 0.7.47 refuses
test("#2073 C1 the same rollback while the update to 0.8.0 is still open in the ledger: the product file's newer lines still go", () => {
  const name = `${NAME}-open`;
  const p = w.product(name, { named: true, synced: true });
  const conf = path.join(p.checkout, PRODUCT_FILE);
  const product = read(conf);
  const up = update(p, N1);
  assert.equal(up.code, 0, up.text);
  p.git(p.checkout, 'pull', '-q', '--ff-only', 'origin', 'main');
  writeLedger(ledgerFile(p.home, name), (l) => Object.assign(l, { update: { from: N, to: N1 } }));

  const down = update(p, N);
  assert.equal(down.code, 0, down.text);
  assert.ok(down.text.includes(`the rollback's product file: ${STAND_IN.added} removed`), down.text);
  p.git(p.checkout, 'pull', '-q', '--ff-only', 'origin', 'main');
  assert.equal(read(conf), product);
});
