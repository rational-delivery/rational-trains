import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { readActivation } from '../../train/activate.mjs';
import { activationStop } from '../../train/ops/core/components.mjs';
import { activationFile } from '../../lib/files.mjs';
import { ledgerFile, readLedger, writeLedger } from '../../lib/update-migrations.mjs';
import { deployed, edit, git, go, layout, NOW, read, V0, V1 } from './fixtures/activation-world.mjs';

const WHY = 'the machine step stopped half way';
const json = (value, status = 0) => ({ status, stdout: `${JSON.stringify(value)}\n`, stderr: '' });
const product = layout('mark-2800', 'rational-trains');
const recordOf = (m) => readActivation(m.home, m.name);
const mainAt = (m, sha) => git(path.join(path.dirname(m.primary), 'origin.git'), 'update-ref', 'refs/heads/main', sha);

/** The machine step answered `ok`, counted in `ran`; the checkout back to the installed commit refused where `stuck`. */
const step = (m, { ok, stuck = false, ran = [] }) => ({
  ran,
  intercept: (cmd, args) => {
    if (stuck && cmd === 'git' && args.includes('checkout') && args.includes(m.installed)) return { status: 128, stdout: '', stderr: 'the way back is refused\n' };
    if (!args.includes('--machine')) return null;
    ran.push(args.join(' '));
    return ok ? json({ ok: true, did: [], left: [] }) : json({ ok: false, why: WHY }, 1);
  },
});

/** A deployment whose worktree an activation of `at` left there, its machine step and its way back both failed. */
function unfinished(o = {}) {
  const m = deployed(product, o);
  const at = o.at ?? m.c1;
  const r = go(m, step(m, { ok: false, stuck: true }));
  assert.deepEqual([r.state, r.step, m.head(), recordOf(m).unfinished.sha], ['failed', 'install', at, at], r.text);
  return m;
}

// protects: a machine half installed by a release from before the mark, read as current for good (integration)
test('a record with no mark, whose failed commit is the worktree\'s, is an unfinished activation too', () => {
  const m = unfinished();
  edit(activationFile(m.home, m.name), (t) => JSON.stringify({ ...JSON.parse(t), unfinished: undefined }));
  const broken = go(m, { intercept: (cmd, args) => (cmd === 'git' && args.includes('worktree') && args.includes('add') ? { status: 1, stdout: '', stderr: 'no candidate today\n' } : null) });
  assert.deepEqual([broken.state, recordOf(m).unfinished.sha, recordOf(m).unfinished.why], ['failed', m.c1, WHY], broken.text);
  assert.ok(activationStop(recordOf(m)).commands.some((c) => c.includes(`checkout --detach ${m.c0}`)), 'the way back is worked out for it');
  const { ran, intercept } = step(m, { ok: true });
  const r = go(m, { intercept });
  assert.deepEqual([r.state, ran.length, r.from.sha, m.head()], ['activated', 1, m.c0, m.c1], r.text);
});

// protects: a first activation, half installed by a release from before the mark, read as current since no good release is on record (integration)
test('a record that names its failure alone, with no good release and no ledger, starts again from the commit before', () => {
  const m = unfinished({ migrated: null });
  const { failed } = recordOf(m);
  edit(activationFile(m.home, m.name), () => JSON.stringify({ failed }));
  const { ran, intercept } = step(m, { ok: true });
  const r = go(m, { intercept });
  assert.deepEqual([r.state, r.from, ran.length, m.head()], ['activated', { version: V0, sha: m.c0 }, 1, m.c1], r.text);
  assert.match(ran[0], /0\.9\.0/, 'the migrations between the two run too');
  assert.equal(recordOf(m).failed, undefined);
});

// protects: a mark dropped because both commits hold one version, whose ledger says nothing of the machine step (integration)
test('between two commits of one version the ledger is no proof that the machine step ended', () => {
  const m = unfinished({ installed: product.c1, at: product.c2, migrated: V1 });
  const { ran, intercept } = step(m, { ok: true });
  const r = go(m, { intercept });
  assert.deepEqual([r.state, ran.length, recordOf(m).sha, recordOf(m).unfinished], ['activated', 1, m.c2, undefined], r.text);
});

// protects: the activation run again over a machine step that a person has ended by hand (integration)
test('a machine step that ended outside the activation makes the release current, and the record says so', () => {
  const m = unfinished();
  writeLedger(ledgerFile(m.home, m.name), (l) => Object.assign(l, { migrated: V1 }));
  const r = go(m);
  assert.deepEqual([r.state, recordOf(m)], ['current', { version: V1, sha: m.c1, at: NOW().toISOString(), caller: 'check' }], r.text);
});

// protects: a retry that starts from the half installed release, and so goes back to that one when it fails (integration)
test('a retry that fails with its way back free ends at the release before, its installers run and the mark gone', () => {
  const m = unfinished();
  const r = go(m, step(m, { ok: false }));
  assert.deepEqual([r.state, r.from.sha, m.head(), readLedger(ledgerFile(m.home, m.name)).migrated], ['failed', m.c0, m.c0, V0], r.text);
  assert.match(r.text, /^the dispatcher's worktree is back at [0-9a-f]{8}$/m);
  assert.match(r.text, /laid again by rational-trains\/lib\//);
  assert.match(r.text, /0\.9\.0 \([0-9a-f]{8}\) stays installed$/);
  assert.deepEqual([recordOf(m).failed.sha, recordOf(m).unfinished, activationStop(recordOf(m)).unfinished], [m.c1, undefined, undefined]);
});

// protects: a revert of main read as current while the machine is still half of the release it reverts (integration)
test('main back at the release before is activated over the unfinished one', () => {
  const m = unfinished();
  mainAt(m, m.c0);
  const { ran, intercept } = step(m, { ok: true });
  const r = go(m, { caller: 'tick', inTick: true, intercept });
  assert.deepEqual([r.state, ran.length, m.head(), recordOf(m).sha, recordOf(m).failed, recordOf(m).unfinished], ['activated', 1, m.c0, m.c0, undefined, undefined], r.text);
});

// protects: the release before read as current at its own commit after its own activation ended half way (integration)
test('an activation of the commit it began from is unfinished too where its way back finds a local change', () => {
  const m = unfinished();
  mainAt(m, m.c0);
  const file = path.join(m.wt, 'rational-trains.product.conf');
  const text = read(file);
  const { intercept } = step(m, { ok: false });
  const r = go(m, { intercept: (cmd, args) => {
    if (args.includes('--machine')) edit(file, (t) => `${t}# an edit\n`);
    return intercept(cmd, args);
  } });
  assert.deepEqual([r.state, m.head(), recordOf(m).unfinished.sha], ['failed', m.c0, m.c0], r.text);
  assert.match(recordOf(m).unfinished.commands[0], /stash push/);
  edit(file, () => text);
  const next = step(m, { ok: true });
  const again = go(m, { intercept: next.intercept });
  assert.deepEqual([again.state, next.ran.length, recordOf(m).unfinished], ['activated', 1, undefined], again.text);
});

// protects: the installers of the release before never run again where a person ran the first command of the way back alone (integration)
test('a worktree a person took back has the rest of the way back run by the next activation, held or current', () => {
  for (const [target, state, hold] of [['c2', 'none', { rolledBack: V1 }], ['c0', 'current', {}]]) {
    const m = unfinished();
    git(m.wt, 'checkout', '-q', '--detach', m.c0);
    edit(activationFile(m.home, m.name), (t) => JSON.stringify({ ...JSON.parse(t), ...hold }));
    mainAt(m, m[target]);
    const { ran, intercept } = step(m, { ok: true });
    const r = go(m, { caller: 'tick', inTick: true, intercept });
    assert.deepEqual([r.state, ran.length, m.head(), recordOf(m).sha, recordOf(m).unfinished, recordOf(m).failed?.sha], [state, 0, m.c0, m.c0, undefined, state === 'none' ? m.c1 : undefined], r.text);
    assert.match(r.text, /^the dispatcher's worktree is back at [0-9a-f]{8}$/m);
    assert.match(r.text, /^laid again by rational-trains\/train\/machine\.mjs --watchdog/m);
  }
});

// protects: a rollback that a person began and nobody ends, since the tick starts none (integration)
test('a tick ends an unfinished rollback where the worktree stands at its target', () => {
  const m = unfinished({ installed: product.c1, at: product.c0, migrated: V1 });
  const { ran, intercept } = step(m, { ok: true });
  const r = go(m, { caller: 'tick', inTick: true, intercept });
  assert.deepEqual([r.state, ran.length, recordOf(m).sha, recordOf(m).unfinished], ['activated', 1, m.c0, undefined], r.text);
});

// protects: the unfinished release forgotten because a newer one failed before the switch, or is held (integration)
test('a newer commit that fails before the switch, or is held, leaves the older one unfinished with its way back', () => {
  const m = unfinished();
  const { commands } = recordOf(m).unfinished;
  mainAt(m, m.c2);
  const red = go(m, { red: 'a check of the newer commit' });
  const stop = activationStop(recordOf(m));
  assert.deepEqual([red.step, m.head(), stop.sha, recordOf(m).unfinished.sha, recordOf(m).unfinished.commands], ['check', m.c1, m.c2, m.c1, commands], red.text);
  assert.match(red.text, /still unfinished: the activation of 0\.9\.1 \([0-9a-f]{8}\), failed at .*\(the machine step stopped half way\)/);
  assert.match(red.text, /the dispatcher's worktree is NOT back at 0\.9\.0 \([0-9a-f]{8}\)$/);
  assert.ok(stop.lines.at(-1).includes(WHY), 'both failures are told');

  edit(activationFile(m.home, m.name), (t) => JSON.stringify({ ...JSON.parse(t), rolledBack: V1 }));
  const held = go(m, { caller: 'install', inTick: true });
  assert.deepEqual([held.code, held.state, recordOf(m).unfinished.sha], [1, 'failed', m.c1], held.text);
  assert.match(held.text, /is held, rolled back from v0\.9\.1/);

  edit(activationFile(m.home, m.name), (t) => JSON.stringify({ ...JSON.parse(t), rolledBack: undefined }));
  const { intercept } = step(m, { ok: true });
  const r = go(m, { intercept });
  assert.deepEqual([r.state, r.from.sha, m.head(), recordOf(m).unfinished], ['activated', m.c0, m.c2, undefined], r.text);
});
