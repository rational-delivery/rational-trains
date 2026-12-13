// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ConfigError } from '../../lib/settings.mjs';
import { analyserCommands, appCollectors } from '../../train/analysers.mjs';
import { defaultIo } from '../../train/deployment.mjs';
import { journalGo, tripwireItems } from '../../train/plan-lint.mjs';

const CONF = 'rational-trains.product.conf';
const WHERE = { prefix: '', migrations: null, extra: [] };
const GO = '2026-12-10T10:00:00Z';
const SCOPE = `policy:${CONF}`;

/** A go recorded as a grant, its plan approving #11's line alone. @param {Record<string, string>} plan */
const goWith = (plan) => ({ go_edit: 'E1', 'go_grant:E1': `digest 0f3a9c1d2e4b5a69 at ${GO} by example-owner`, 'go_plan:E1': JSON.stringify(plan) });
const APPROVED = goWith({ 'plan:cars': '11', 'plan:11:touches': CONF, 'effective:11:tripwire': 'expected', 'effective:11:tripwire_scope': SCOPE });

/** @param {Record<string, string[]>} touches @param {Record<number, { title?: string, body?: string }>} cars @param {Record<string, any>} [more] */
const facts = (touches, cars, more = {}) => ({ plan: { touches }, cars, ...more });
const texts = (/** @type {{ level: string, text: string }[]} */ items) => items.map((i) => `${i.level} ${i.text}`);

// protects: [2304-ceeef2] a break-in car whose touches leave out the product file read as tripping nothing the go approves
test('[2304-ceeef2] a break-in car is predicted to change the product file even where its touches leave it out, and told to add it', () => {
  const f = facts({ 11: ['package.json', '.rational/baseline/'], 12: ['train/analysers.mjs'] }, { 11: { title: 'Break-in: switch the checks on', body: '**Tripwire:** expected\n' }, 12: { title: 'A break-in car can run on a clean product', body: '' } });
  const [item, ...rest] = tripwireItems(f, [11, 12], WHERE);
  assert.deepEqual(rest, [], 'a car that only names a break-in car in its title is no break-in car');
  assert.equal(item.level, 'warn');
  assert.match(item.text, new RegExp(`^#11: its plan predicts trips \\(\`${SCOPE.replace(/\./g, '\\.')}\`\\); it is a break-in car`));
  assert.match(item.text, /add it to its touches, the scope the go approves: its `\*\*Tripwire:\*\* expected` on #11/);
  f.plan.touches[11].push(CONF);
  assert.deepEqual(tripwireItems(f, [11], WHERE).map((i) => i.level), ['ok'], 'its touches hold the file now');
});

// protects: [2304-ceeef2] a fix car added after the go read as covered by the break-in car's approval, or asked for one under full mode
test('[2304-ceeef2] after the go, a car its grant does not approve asks the owner for its own approval in soft mode and nothing in full mode', () => {
  const cars = { 11: { title: 'Break-in: switch the checks on', body: '**Tripwire:** expected\n' }, 12: { title: 'Fix: the baseline folder', body: '**Tripwire:** expected\n' } };
  const soft = tripwireItems(facts({ 11: [CONF], 12: [CONF] }, cars, { go: { inputs: APPROVED }, autopilot: 'soft', owners: ['example-owner'] }), [11, 12], WHERE);
  assert.deepEqual(soft.map((i) => i.level), ['ok', 'ok', 'warn'], texts(soft).join('\n'));
  assert.match(soft[2].text, /^#12: added after the go: the go of 2026-12-10T10:00:00Z carries no \*\*Tripwire:\*\* expected line on #12/);
  assert.match(soft[2].text, /Ask the owner for an approval of #12 and its predicted trips \(`policy:rational-trains\.product\.conf`\) alone: a fresh go .*go-record\.mjs.*manual-step\.mjs --done <step> --key <key> --by <owner> --said/);

  const full = tripwireItems(facts({ 11: [CONF], 12: [CONF] }, cars, { go: { inputs: APPROVED }, autopilot: 'full', owners: null }), [11, 12], WHERE);
  assert.deepEqual(full.map((i) => i.level), ['ok', 'ok', 'info'], texts(full).join('\n'));
  assert.match(full[2].text, /Under RT_AUTOPILOT=full the queue passes its trips with no security change and journals them, so no approval is asked/);

  const unestablished = { go_edit: 'E2', 'go_grant:E2': `unestablished at ${GO} by example-owner: the plan moved` };
  for (const inputs of [{}, { go_edit: 'none' }, { go_edit: 'unread' }, unestablished]) {
    const draft = tripwireItems(facts({ 12: [CONF] }, cars, { go: { inputs }, autopilot: 'soft' }), [12], WHERE);
    assert.deepEqual(draft.map((i) => i.level), ['ok'], `before a go is established (${JSON.stringify(inputs)}), the line is all there is to propose`);
  }
  const unread = tripwireItems(facts({ 12: [CONF] }, cars, { go: { unread: 'the journal timed out' } }), [12], WHERE);
  assert.match(unread.at(-1)?.text ?? '', /^the go's grant could not be read \(the journal timed out\)/);
});

// protects: the lint reading a go it could not read as one that approved nothing, or a mode of its own
test("#2304 the lint reads the go from the journal with the queue's mode and owners, and says a read that failed", async () => {
  const get = (/** @type {string} */ key) => ({ autopilot: 'full', owners: 'example-owner' })[key] ?? null;
  const read = async () => new Map(Object.entries(APPROVED));
  assert.deepEqual(await journalGo(7, { read, get }), { go: { inputs: APPROVED }, autopilot: 'full', owners: ['example-owner'] });
  const failed = await journalGo(7, { read: async () => Promise.reject(new Error('no journal\nmore')), get });
  assert.deepEqual(failed.go, { unread: 'no journal' });
});

/** A product whose app is `apps/web`, with `files` written from its root. @param {import('node:test').TestContext} t @param {Record<string, string>} files */
function workspace(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'break-in-ws-2304-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [file, text] of Object.entries({ 'apps/web/package.json': '{"name":"web","private":true}', ...files })) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  return root;
}

const installOf = async (/** @type {string} */ root, /** @type {any} */ more = {}) => (await appCollectors({ root, appDir: 'apps/web', pins: { knip: '6.38.0' }, ...more })).find((l) => !l.startsWith('#')) ?? '';

// protects: [2304-1fbf5a] a workspace app told to install by npm in its folder, which leaves the root's lockfile behind
test('[2304-1fbf5a] a workspace app installs by the lockfile its root keeps: pnpm and yarn in its folder, npm by its workspace flag', async (t) => {
  assert.match(await installOf(workspace(t, { 'pnpm-lock.yaml': 'lockfileVersion: 9\n' })), /^cd apps\/web && pnpm add -D .*"knip@6\.38\.0"/);
  assert.match(await installOf(workspace(t, { 'yarn.lock': '' })), /^cd apps\/web && yarn add -D /);
  assert.match(await installOf(workspace(t, { 'package-lock.json': '{}' })), /^npm install --save-dev --workspace apps\/web /);
  assert.match(await installOf(workspace(t, { 'package-lock.json': '{}', 'apps/web/pnpm-lock.yaml': '' })), /^cd apps\/web && pnpm add -D /, "the app's own lockfile first");
  assert.match(await installOf(workspace(t, {})), /^cd apps\/web && npm install --save-dev /);
});

// protects: an adapter that cannot load against this checkout's product crashing the printer instead of being named
test("#2304 a collector whose adapter cannot load here is named with its cure, and the others' needs still print", async (t) => {
  const importer = async (/** @type {string} */ tool) => {
    if (tool === 'eslint') throw new ConfigError('RT_APP_DIR is unset\nmore');
    return import(`../static/${tool}.mjs`);
  };
  const lines = await appCollectors({ root: workspace(t, {}), appDir: 'apps/web', pins: {}, importer });
  assert.ok(lines.includes("# eslint's needs could not be read here (RT_APP_DIR is unset): run the system's copy inside the product's checkout, rational-trains/train/analysers.mjs there"), lines.join('\n'));
  assert.ok(lines.some((l) => l.includes('knip') && !l.startsWith('#')), lines.join('\n'));
  await assert.rejects(appCollectors({ root: workspace(t, {}), appDir: 'apps/web', importer: async () => Promise.reject(new TypeError('a bug')) }), /a bug/, 'any other error is a bug, never a line');
});

// protects: a refused RT_LOCAL_RUNNER crashing the printer and the check's item instead of its one "not read" line
test('#2304 a refused RT_LOCAL_RUNNER is still a "not read" line with status 1, never a crash', async (t) => {
  const root = workspace(t, { [CONF]: 'RT_APP_DIR=apps/web\n' });
  const { lines, status } = await analyserCommands(defaultIo({ root, env: { RT_GCP_PROJECT: 'none', RT_LOCAL_RUNNER: 'podman' } }));
  assert.equal(status, 1);
  assert.match(lines[0], /^not read: .*RT_LOCAL_RUNNER/);
});
