import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { analyserCommands } from '../../train/analysers.mjs';
import { defaultIo } from '../../train/deployment.mjs';
import { chatEdit } from '../../train/go-record.mjs';
import { withChatGo } from '../../train/head-lines.mjs';
import { scoped, valuesOf } from '../../train/ingest.mjs';
import { immutable, planNow } from '../../train/plan-digest.mjs';
import { tripwireItems } from '../../train/plan-lint.mjs';
import { checkTripwire } from '../../train/tripwire.mjs';
import { pathTrips } from '../../train/tripwire-scope.mjs';

const CONF = 'rational-trains.product.conf';
const TRAIN = 7;
const BREAK_IN = 11;
const FIX = 12;
const OWNER = 'example-owner';
const WHERE = { prefix: '', migrations: null, extra: [] };
const FIRST = '2026-12-10T09:00:00.000Z';
const FRESH = '2026-12-10T10:00:00.000Z';
const NOW = '2026-12-10T11:00:00.000Z';

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'break-in-2304-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function facts(cars) {
  return {
    train: TRAIN,
    planned: cars,
    planTouches: Object.fromEntries(cars.map((car) => [car, [CONF]])),
    cars: cars.map((issue) => ({ issue, lines: { tripwire: 'expected' }, effective: scoped({ tripwire: 'expected' }, [CONF], '**Tripwire:** expected\n') })),
  };
}

const rowsOf = (input) => new Map(valuesOf([input]).map((row) => [row.input, row.value]));

// Use the supported scoped ingestion, including the recorded owner's words for a chat go.
function approved(cars, id, at, words) {
  const input = facts(cars);
  const body = withChatGo("## Before the start: the owner's go\n\n- [ ] **Models** as below.\n- [ ] **Lanes: 1**, one at once.\n", { owner: OWNER, at, words, authority: false });
  const edit = chatEdit({ edit: { id, at, by: 'session-bot' }, body, before: '' });
  return rowsOf({ ...input, grant: { edit, plan: planNow(rowsOf(input)) } });
}

function change(t, autopilot) {
  const dir = folder(t);
  const sh = (cmd, args) => execFileSync(cmd, args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const commit = (text) => {
    fs.writeFileSync(path.join(dir, CONF), text);
    sh('git', ['add', '--', CONF]);
    sh('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'settings']);
    return sh('git', ['rev-parse', 'HEAD']).trim();
  };
  sh('git', ['init', '-q']);
  const base = commit(`RT_AUTOPILOT=${autopilot}\nRT_STATIC_BASELINES=none\nRT_LINT=none\n`);
  const head = commit(`RT_AUTOPILOT=${autopilot}\nRT_STATIC_BASELINES=quality/baselines\nRT_LINT=cmd:npm run lint\n`);
  return { base, head, sh, files: [CONF] };
}

async function trip(change, car, inputs) {
  const rows = [];
  const lines = [];
  await checkTripwire({
    ...change, car, train: TRAIN, pr: car, owners: [OWNER], kindOf: pathTrips(WHERE),
    env: { RT_QUALITY_OFF: '' }, now: NOW,
    steps: async () => [], inputs: async () => inputs,
    write: async (added) => { rows.push(...added); return { ok: true }; },
    log: (line) => lines.push(line),
  });
  return { rows, lines };
}

test('[2304-ceeef2] make-up lint predicts the product settings trip for both the break-in car and its own close-out fix car', () => {
  const f = {
    head: { state: 'running' },
    plan: { touches: { [BREAK_IN]: [CONF], [FIX]: [CONF] } },
    cars: {
      [BREAK_IN]: { body: 'Break-in: activate the checks and accepted survey baselines.' },
      [FIX]: { body: `Close-out fix of #${BREAK_IN}: correct the selected baseline folder.` },
    },
  };
  const items = tripwireItems(f, [BREAK_IN, FIX], WHERE);
  assert.equal(items.length, 2, 'each car gets its own prediction');
  for (const [i, car] of [BREAK_IN, FIX].entries()) {
    assert.equal(items[i].level, 'warn');
    assert.ok(items[i].text.startsWith(`#${car}:`), items[i].text);
    assert.ok(items[i].text.includes(`policy:${CONF}`), items[i].text);
    assert.ok(items[i].text.includes(`propose \`**Tripwire:** expected\` on #${car}`), items[i].text);
  }
  f.cars[BREAK_IN].body += '\n**Tripwire:** expected\n';
  assert.deepEqual(tripwireItems(f, [BREAK_IN, FIX], WHERE).map((i) => i.level), ['ok', 'warn'], 'the original car\'s expected line does not cover the fix car');
});

test('[2304-ceeef2] in soft mode an added fix car cannot inherit the break-in grant and passes with fresh approval of its own predicted scope', async (t) => {
  const diff = change(t, 'soft');
  const original = approved([BREAK_IN], 'original', FIRST, 'Approve the break-in settings change.');
  assert.equal(original.get(`effective:${BREAK_IN}:tripwire_scope`), `policy:${CONF}`);
  assert.deepEqual((await trip(diff, BREAK_IN, original)).rows.map((r) => r.status), ['done']);

  // The added car has its own expected line in today's plan; the immutable go still names only the original car.
  const added = new Map([...rowsOf(facts([BREAK_IN, FIX])), ...[...original].filter(([key]) => key === 'go_edit' || immutable(key))]);
  assert.equal(added.get(`effective:${FIX}:tripwire_scope`), `policy:${CONF}`);
  await assert.rejects(trip(diff, FIX, added), (error) => {
    assert.equal(error.tripwire, true);
    assert.ok(error.message.includes(`#${FIX}`), error.message);
    assert.match(error.message, /no \*\*Tripwire:\*\* expected line.*fresh go/);
    return true;
  });

  const words = `Approve #${FIX}'s expected policy trip on ${CONF}.`;
  const fresh = approved([BREAK_IN, FIX], 'fresh', FRESH, words);
  assert.ok(fresh.get('go_chat:fresh')?.includes(`by ${OWNER} at ${FRESH}, recorded by session-bot`));
  assert.ok(fresh.get('go_chat:fresh')?.includes(words), 'the scoped grant keeps the chat provenance');
  const plan = JSON.parse(fresh.get('go_plan:fresh'));
  assert.equal(plan[`effective:${FIX}:tripwire_scope`], `policy:${CONF}`);
  const passed = await trip(diff, FIX, fresh);
  assert.deepEqual(passed.rows.map((r) => r.status), ['done']);
  assert.ok(passed.lines.some((line) => line.includes(`#${FIX}'s **Tripwire:** expected line`)), passed.lines.join('\n'));
});

test('[2304-ceeef2] a routine added fix car in full mode passes the product settings trip without another approval', async (t) => {
  const original = approved([BREAK_IN], 'original', FIRST, 'Approve the break-in settings change.');
  const added = new Map([...rowsOf(facts([BREAK_IN, FIX])), ...[...original].filter(([key]) => key === 'go_edit' || immutable(key))]);
  const passed = await trip(change(t, 'full'), FIX, added);
  assert.deepEqual(passed.rows.map((r) => [r.status, r.source]), [['done', 'tripwire']]);
  assert.ok(passed.lines.some((line) => line.includes('passed on RT_AUTOPILOT=full (no security change)')), passed.lines.join('\n'));
});

test('[2304-1fbf5a] a clean JavaScript product gets the collectors\' app packages, compatible version selections and required configs printed without installing them', async (t) => {
  const root = folder(t);
  fs.mkdirSync(path.join(root, '.git'));
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src/index.js'), 'export const answer = 42;\n');
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'clean-js-fixture', private: true, type: 'module' }));
  fs.writeFileSync(path.join(root, CONF), 'RT_APP_DIR=.\nRT_STATIC_SOURCE=src\nRT_STATIC_EXTENSIONS=.js\nRT_STATIC_BASELINES=none\nRT_LOCAL_RUNNER=host\n');
  const before = fs.readdirSync(root, { recursive: true }).sort();
  const io = {
    ...defaultIo({ root, env: { RT_GCP_PROJECT: 'none', RT_LOCAL_RUNNER: 'host' } }),
    arch: 'x64', has: () => false,
    run: () => assert.fail('analysers.mjs prints prerequisites; it must not run an install'),
  };
  const { lines, status } = await analyserCommands(io);
  assert.equal(status, 0, lines.join('\n'));
  assert.deepEqual(fs.readdirSync(root, { recursive: true }).sort(), before, 'printing creates no packages, lockfiles or configs');
  const printed = lines.join('\n');
  const packages = ['eslint', 'eslint-plugin-sonarjs', 'knip', 'dependency-cruiser', 'typescript', 'jscpd'];
  const configs = [/eslint\.config\.[cm]?js/, /knip\.config\.mjs/, /\.dependency-cruiser\.cjs/, /\.jscpd\.json/];
  const missingPackages = packages.filter((pkg) => !printed.includes(pkg));
  const unversionedPackages = packages.filter((pkg) => !new RegExp(`${pkg}(?:@|[ \\t:=]+)[~^]?\\d+(?:\\.\\d+){0,2}(?![\\w.-])`).test(printed));
  const missingConfigs = configs.filter((config) => !config.test(printed)).map(String);
  assert.deepEqual({ missingPackages, unversionedPackages, missingConfigs }, { missingPackages: [], unversionedPackages: [], missingConfigs: [] }, `the clean product needs app collectors as well as machine tools:\n${printed}`);
});
