import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { stateDir } from '../../lib/files.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { checkGo, coveredOf, digestOf, grantValue, refreshCommand, stationOf } from '../../train/plan-digest.mjs';
import * as fixture from './fixtures/one-source-smoke.mjs';

const TRAIN = 9595;

function recordedGo() {
  const rows = new Map([
    ['plan:cars', '9584'], ['lanes', '2'], ['plan:9584:depends', 'none'],
    ['plan:9584:touches', 'train/ingest.mjs'], ['go_edit', 'smoke-go'],
  ]);
  const plan = coveredOf(rows);
  rows.set('go_plan:smoke-go', JSON.stringify(Object.fromEntries(plan)));
  rows.set('go_grant:smoke-go', grantValue({ digest: digestOf(plan), at: '2026-12-24T09:00:00Z', by: 'owner' }));
  return rows;
}

// protects: [2336-fd894d] the smoke hiding an incompatible station by stubbing the release refresh (process)
test('[2336-fd894d] [2336-04533b] [2336-7a895c] the smoke checks its recorded go through the previous station command in a temporary HOME', async (t) => {
  const smoke = fs.readFileSync(path.join(systemRoot(), 'ci/test/one-source-smoke-1601.test.mjs'), 'utf8');
  assert.ok(/\brefreshCommand\b/.test(smoke), 'the smoke still substitutes a no-op for the release queue refresh command');
  assert.ok(/\bpreviousStation\b/.test(smoke), 'the smoke must use the previous release rather than its own ingest');
  assert.equal(typeof fixture.previousStation, 'function', 'the smoke supplies an isolated previous-station fixture');

  const qualityBefore = process.env.RT_QUALITY_OFF;
  delete process.env.RT_QUALITY_OFF;
  t.after(() => {
    if (qualityBefore === undefined) delete process.env.RT_QUALITY_OFF;
    else process.env.RT_QUALITY_OFF = qualityBefore;
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'one-source-2336-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const previous = await fixture.previousStation(path.join(dir, 'station'));
  if (previous.why) return t.skip(previous.why);
  const { env, version } = previous;
  const station = stationOf(env);
  const inside = (file) => path.resolve(file).startsWith(dir + path.sep);
  assert.ok(inside(station.dir), 'the station is extracted beneath the test temporary folder');
  assert.ok(inside(env.HOME), 'the station has a temporary HOME');
  assert.equal(station.version, version);
  assert.equal(env.RT_QUALITY_OFF, '1', 'only the station process skips journal access');
  assert.equal(process.env.RT_QUALITY_OFF, undefined, 'the fixture does not switch off the calling process journal');

  const homeBefore = process.env.HOME;
  t.after(() => {
    if (homeBefore === undefined) delete process.env.HOME;
    else process.env.HOME = homeBefore;
  });
  process.env.HOME = env.HOME;
  const state = stateDir();
  assert.ok(inside(state), 'the calling process computes a temporary state folder');
  assert.ok(fs.statSync(state).isDirectory(), 'the fixture creates the state folder before flock opens its file');
  const [cmd, args] = refreshCommand(TRAIN, { env, wait: 0 });
  const lock = args.find((arg) => arg.endsWith('/dispatch-tick.lock'));
  assert.ok(lock && inside(lock), 'the deployment tick lock is never opened');
  assert.equal(lock, path.join(state, 'dispatch-tick.lock'));
  const ingest = path.join(station.dir, 'train/ingest.mjs');
  assert.ok(args.includes(ingest), 'the queue invokes the extracted station ingest');
  assert.deepEqual(args.slice(-3), ['--refresh', '--train', String(TRAIN)]);
  const rows = recordedGo();
  const said = [];
  let refreshed = 0;
  const go = () => checkGo({
    train: TRAIN, off: false, owners: ['owner'], read: async () => rows,
    station: () => stationOf(env), log: (line) => said.push(line),
    refresh: () => {
      refreshed += 1;
      execFileSync(cmd, args, { env, cwd: station.dir, stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 });
    },
  });
  await go();
  assert.equal(refreshed, 1, 'a recorded go requires the real station refresh');
  assert.ok(said.some((line) => /the go:/.test(line)), 'the unchanged recorded go passes');
  assert.ok(fs.existsSync(lock), 'the refresh took only the temporary tick lock');
  assert.deepEqual(fs.readdirSync(state), ['dispatch-tick.lock'], 'quality-off ingest writes no journal or inputs');

  fs.writeFileSync(ingest, "import { parseArgs } from 'node:util';\nparseArgs({ options: { train: { type: 'string' } } });\n");
  await assert.rejects(go(), (error) => {
    assert.match(error.message, /the station's ingest\.mjs .*has no --refresh/);
    assert.ok(error.message.includes(`v${version}`), 'the hold names the refusing station version');
    assert.ok(error.message.includes(`train #${TRAIN}`));
    return true;
  });
  assert.equal(refreshed, 2, 'the same refresh path holds the incompatible station');
});
