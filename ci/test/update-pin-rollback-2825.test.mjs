import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

import { SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { deployment, envText, forge, git, go, mergedElsewhere, OLD, pulled, R1, R2, read, releasesWhole, standing, unmoved } from './fixtures/pinned-updates.mjs';

/** @param {ReturnType<typeof deployment>} p @param {string} to */
async function updated(p, to) {
  const r = await go(p, forge(p), { to: `v${to}` });
  assert.equal(r.code, 0, r.text);
  pulled(p);
}

// protects: a rollback that leaves the newer pin, a mix of the two releases or the newer settings (integration)
test('[2825-68ac11] a rollback between two pinned releases ends with the older pin, its release laid and its check green', async () => {
  const p = deployment();
  await updated(p, R2);
  const g = forge(p);
  const r = await go(p, g, { to: `v${R1}` });
  assert.equal(r.code, 0, r.text);
  assert.equal(g.title, `Rational Trains ${R2} → ${R1} (rollback)`);
  assert.deepEqual(standing(p), { main: R1, runs: R1, laid: 'ok' });
  assert.ok(g.files.includes('rational-trains.pin') && !g.files.some((f) => f.startsWith(`${SYSTEM_FOLDER}/`)), g.files.join());
  const check = spawnSync(process.execPath, [path.join(p.wt, SYSTEM_FOLDER, 'ci/copy-integrity.mjs'), '--check', '--root', p.wt], { env: p.env, encoding: 'utf8' });
  assert.equal(check.status, 0, check.stdout + check.stderr);
  assert.deepEqual([git(p.wt, 'status', '--porcelain'), read(p.envFile)], ['', envText(R1)]);
});

/** @param {Awaited<ReturnType<typeof go>>} r */
function refusedBelowPins(r) {
  assert.equal(r.code, 2, r.text);
  const { state, command } = JSON.parse(String(r.out.at(-1)));
  assert.deepEqual([state, command], ['failed', 'rt upgrade --unpin --deployment first'], r.text);
  assert.match(r.text, /refused: v0\.8\.10 is older than v0\.8\.11, the first release that reads rational-trains\.pin, .*; nothing was changed/);
}

// protects: a rollback to a release that reads no pin, whose machine then finds no system on main (integration)
test('[2825-aa5b26] a rollback below 0.8.11 exits 2, names 0.8.11 as the first release that reads a pin and changes nothing', async () => {
  const p = deployment();
  const g = forge(p);
  const before = unmoved(p);
  refusedBelowPins(await go(p, g, { to: `v${OLD}`, json: true }));
  assert.deepEqual([unmoved(p), standing(p), g.head], [before, { main: R1, runs: R1, laid: 'ok' }, '']);
});

for (const [said, follows] of /** @type {[string, boolean][]} */ ([['behind main', false], ['already on main', true]])) {
  // protects: a machine left for good on a release whose tick reads no system in a pin commit (integration)
  test(`[2825-de08fd] a dispatcher on ${OLD}, main pinned at the target by another machine, its checkout ${said}: the machine step runs`, async () => {
    const p = deployment({ version: OLD, pin: false });
    mergedElsewhere(p, { version: R2, pin: true });
    if (follows) pulled(p);
    const g = forge(p);
    const check = await go(p, g, { to: `v${R2}`, check: true });
    assert.deepEqual([check.code, standing(p).runs], [0, OLD], check.text);
    const r = await go(p, g, { to: `v${R2}`, json: true });
    assert.equal(r.code, 0, r.text);
    assert.deepEqual([standing(p), read(p.envFile), g.head], [{ main: R2, runs: R2, laid: 'ok' }, envText(R2), ''], r.text);
    assert.equal(JSON.parse(String(r.out.at(-1))).state, 'updated', r.text);
    assert.doesNotMatch(r.text, /on origin\/main: pull main/);
    assert.equal(/pull main into your checkout|Finish update/.test(r.text), !follows, r.text);
  });
}

// protects: a machine moved to a release older than the one asked for, by a main that went back (integration)
test('[2825-de08fd] a checkout on the target over a main pinned below it: nothing is activated', async () => {
  const p = deployment({ version: OLD, pin: false });
  mergedElsewhere(p, { version: R2, pin: true });
  pulled(p);
  mergedElsewhere(p, { version: R1, pin: true });
  const r = await go(p, forge(p), { to: `v${R2}` });
  assert.equal(r.code, 0, r.text);
  assert.deepEqual([standing(p).main, standing(p).runs], [R1, OLD], r.text);
});

// protects: the update that takes a machine step its own tick makes (integration)
test('[2825-de08fd] a dispatcher from 0.8.11 on is left to its tick and told to pull main', async () => {
  const p = deployment();
  mergedElsewhere(p, { version: R2, pin: true });
  const r = await go(p, forge(p), { to: `v${R2}` });
  assert.equal(r.code, 0, r.text);
  assert.ok(r.out.includes(`already on ${R2} on origin/main: pull main`), r.text);
  assert.deepEqual(standing(p), { main: R2, runs: R1, laid: 'ok' });
});

// protects: a tool that writes in an installed release, which every other product on the machine runs too (integration)
test('[2825-3ff19b] a failed update, an update, a rollback and a refused one leave every installed release as its manifest has it', async () => {
  const p = deployment();
  const failed = await go(p, forge(p), { to: `v${R2}`, broken: () => true });
  assert.deepEqual([failed.code, releasesWhole(p)], [1, [R1, R2]], failed.text);
  await updated(p, R2);
  assert.deepEqual(releasesWhole(p), [R1, R2]);
  const back = await go(p, forge(p), { to: `v${R1}` });
  assert.deepEqual([back.code, releasesWhole(p)], [0, [R1, R2]], back.text);
  pulled(p);
  refusedBelowPins(await go(p, forge(p), { to: `v${OLD}`, json: true }));
  assert.deepEqual(releasesWhole(p), [R1, R2]);
});
