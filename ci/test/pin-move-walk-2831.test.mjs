// @ts-check
// A product with a committed copy moved to a pin and back by the commands a person runs (#2831): rt upgrade --pin, a car through the
// queue with the journal on, rt upgrade, a next release whose smoke fails, the rollback and rt upgrade --unpin. A tick of the schedule's
// own line follows each but the car. What it does not run:
// - GitHub, nodejs.org and Claude Code: gh, curl and claude are stand-ins over local folders and repositories;
// - Cloud Build and BigQuery: the machine has no Google Cloud project, so the car's test run is its own and the journal is SQLite;
// - a service manager, cron and tmux: the schedule is a file, and sh runs its line in cron's environment;
// - a model and the station's read of GitHub: the car's review, and its train's Done-when list and Authority, are written as rows;
// - a release into main, which stays with the rehearsal by hand, and the pull request's checks: each is merged as it is;
// - the pin's own commits, a deleted laid folder and a second product, which pin-walk-2766.test.mjs walks.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { readPin } from '../../lib/pin.mjs';
import { COPY_FILE, SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { CAR, failsItsSmoke, LINUX, pinWalkWorld, read, TRAIN, TRAIN_BRANCH } from './fixtures/pin-walk-world.mjs';
import { put } from './fixtures/pinned-product.mjs';
import { N, N1, STAND_IN } from './fixtures/seamless/world.mjs';

/** Its gate.sh does not parse, which the smoke alone reads. */
const BAD = '0.9.2';
const { w, newestIs, code, SEEN, run, passes, git, dispatcher, tick, install, deploy, sound, runsOn, activates, laneOf, openCar, queueWords } = pinWalkWorld({
  versions: [N, N1, BAD],
  standIns: true,
  each: (at, version) => version === BAD && failsItsSmoke(at),
});
const [shop, wt, lane] = [code('shop'), dispatcher('shop'), code('shop-lane')];
const UPGRADE = ['rt', 'upgrade', '--deployment', 'shop'];

/** The pull request a run stopped at, merged by the command its last line names, and the command that line names next. @param {string} said */
async function mergedAsTold(said) {
  const [, merge, then] = /; run: (gh pr merge .*), then (rt upgrade .*)$/m.exec(said) ?? [];
  assert.ok(merge, said);
  await passes(merge.split(' '));
  await git(shop, 'fetch', '-q', 'origin');
  return { then: then.split(' '), files: (await git(shop, 'diff', '--name-only', 'origin/main^1', 'origin/main')).split('\n') };
}

/** `words` up to the pull request, a person's merge, the tick that takes it, and the same command to its end. @param {string[]} words @param {string} release @param {boolean} pin */
async function moved(words, release, pin) {
  const { then, files } = await mergedAsTold(await passes(words));
  await activates('shop', release, pin);
  await passes(then);
  assert.match(await tick('shop'), /\| idle: no ready train \|/);
  await runsOn('shop', release, pin);
  await sound(shop);
  assert.equal(await git(shop, 'rev-parse', 'HEAD'), await git(wt, 'rev-parse', 'HEAD'), 'the primary checkout is brought along');
  return files;
}

// protects: a move that leaves the dispatcher on the committed copy, or git holding both the copy and the pin (end to end)
test('[2831-9ff257] rt upgrade --pin takes a product from its committed copy to a pin, and the next tick activates it', LINUX, async () => {
  await install();
  await deploy('shop', N, { conf: `RT_AUTOPILOT=soft\n${STAND_IN.old}=${STAND_IN.value}\n`, ignore: 'rational-trains.env\n' });
  await tick('shop');
  await runsOn('shop', N, false);

  const files = await moved([...UPGRADE, '--pin', '--yes'], N, true);
  assert.ok(files.includes(COPY_FILE), files.join('\n'));
  assert.equal(await git(shop, 'ls-files', SYSTEM_FOLDER, COPY_FILE), '');
});

const EDITED = '2026-12-02T10:00:00Z';
const CAR_BODY = `## What\n\nA greeting.\n\n## Done when\n\n- [ ] [${CAR}-0a1b2c] The greeting is there\n`;
/** What the station's tick and the car's report leave in the journal, by the lane's own release; `lost`: the findings' write failed. */
const REPORTED = `import { buildCar, recordCar } from './${SYSTEM_FOLDER}/cloud-reviewer/car-report.mjs';
import { saveCache } from './${SYSTEM_FOLDER}/cloud-reviewer/lib/round-loader.mjs';
import { execution, recordAuthor } from './${SYSTEM_FOLDER}/lib/execution-identity.mjs';
import { record } from './${SYSTEM_FOLDER}/quality/record.mjs';
import { doneValues } from './${SYSTEM_FOLDER}/train/done-ids.mjs';
import { ingestInputs } from './${SYSTEM_FOLDER}/train/ingest.mjs';
const { pr, head, branch, review, none, lost } = JSON.parse(process.argv[1]);
const authority = { edit: { id: 'UCE_1', at: '${EDITED}', by: 'owner' }, known: false };
await ingestInputs({ read: async () => [{ train: ${TRAIN}, cars: [{ issue: ${CAR}, lines: doneValues(${JSON.stringify(CAR_BODY)}, ${CAR}, '${EDITED}') }], authority }] });
recordAuthor(${CAR}, execution('claude-code', '28310000-0000-4000-8000-00000000d0e1'));
const by = execution('claude-code', '28310000-0000-4000-8000-0000000000f1', null, 'claude-sonnet-5-6');
const view = { headRefName: branch, headRefOid: head, title: 'A greeting (#${CAR})', commits: [{ oid: head }] };
const car = buildCar({ pr, view, a: { sonnet: review, codex: none, gemini: none, tests: none, verdict: ['S1=false:the greeting is one word'], by } });
saveCache(car.files.rounds, car.rounds);
const recordImpl = lost ? async () => ({ ok: false, error: 'the write is lost' }) : record;
console.log(JSON.stringify(await recordCar(pr, car, { recordImpl, syncImpl: async () => null })));
`;

// protects: a pinned product's car merged into its train on evidence the journal does not hold, or never merged once it does (end to end)
test('[2831-f3ac22] with the journal on, the queue refuses a car whose finding has no row, and takes it once the row is there', LINUX, async () => {
  await laneOf(shop, shop, lane);
  const pr = await openCar(lane, { 'greeting.test.mjs': `import { test } from 'node:test';\n\ntest('[${CAR}-0a1b2c] the greeting', () => {});\n` });
  put(w.hub, { 'issues.json': JSON.stringify({ [TRAIN]: '**Version:** 0.1.0\n', [CAR]: { body: CAR_BODY, updatedAt: EDITED } }) });
  const [head, branch] = [await git(lane, 'rev-parse', 'HEAD'), await git(lane, 'branch', '--show-current')];
  const at = { cwd: lane };
  await passes(['node', path.join(SYSTEM_FOLDER, 'train/car-result.mjs'), '--car', String(CAR), '--pr', pr, '--status', 'ready'], at);
  const kept = [{ severity: 'P1', title: 'The greeting is not a sentence', where: 'greeting.txt:1', text: 'greeting.txt:1 is one word' }];
  put(w.dir, { 'review.json': JSON.stringify({ kind: 'claude-review', model: 'claude-sonnet-5-6', head, gate: 'FAIL (1 critical finding)', kept, dropped: [], stray: [], changedRead: 1, readable: 1, seconds: 60 }) });
  const report = (/** @type {boolean} */ lost) => passes(['node', '--input-type=module', '-e', REPORTED, JSON.stringify({ pr: Number(pr), head, branch, review: path.join(w.dir, 'review.json'), none: path.join(w.dir, 'none.json'), lost })], at);
  const onTrain = async () => {
    await git(shop, 'fetch', '-q', 'origin');
    return git(shop, 'ls-tree', '--name-only', `origin/${TRAIN_BRANCH}`, 'greeting.txt');
  };

  const lost = await report(true);
  const refused = await run(queueWords(pr), at);
  assert.notEqual(refused.exit, 0, refused.text);
  assert.match(refused.text, /the journal lacks R1S1 \(its write failed or has not landed\)/, lost);
  assert.equal(await onTrain(), '');

  const written = await report(false);
  const taken = await run(queueWords(pr), at);
  assert.equal(taken.exit, 0, `${written}\n${taken.text}`);
  assert.match(taken.text, /^== done-when IDs: 1 of 1 held/m);
  assert.equal(await onTrain(), 'greeting.txt', taken.text);
  assert.equal(read(SEEN), `${N} ok\n`, taken.text);
  await sound(wt, shop, lane);
});

// protects: an update that commits the release's files again, or leaves the machine on the release before (end to end)
test("[2831-6ae25b] rt upgrade moves the pinned product to the next release, and its pull request holds the pin and its settings' files alone", LINUX, async () => {
  newestIs(N1);
  assert.deepEqual(await moved(UPGRADE, N1, true), ['.claude/settings.json', 'rational-trains.pin', 'rational-trains.product.conf']);
  assert.match(read(path.join(shop, 'rational-trains.product.conf')), new RegExp(`^${STAND_IN.renamed}=${STAND_IN.value}$`, 'm'));
});

// protects: a release that does not start taking the installed one with it (end to end)
test('[2831-697ce0] a next release that fails its smoke leaves the installed one ticking', LINUX, async () => {
  newestIs(BAD);
  const failed = await run(UPGRADE);
  assert.equal(failed.exit, 1, failed.text);
  assert.match(failed.text, /^shop: failed at trial: the trial failed at the smoke /m);
  assert.match(await tick('shop'), /\| idle: no ready train \|/);
  await runsOn('shop', N1, true);
  await sound(shop);
});

// protects: a pinned product with no way back, to the release before or to its committed copy, while the newest release is broken (end to end)
test('[2831-cf9a77] the rollback to the release before, then rt upgrade --unpin, each end in a tick and a clean checkout', LINUX, async () => {
  await passes(['node', path.join(SYSTEM_FOLDER, 'train/update.mjs'), '--to', `v${N}`, '--yes'], { cwd: shop });
  assert.match(await tick('shop'), /\| idle: no ready train \|/);
  await runsOn('shop', N, true);
  await sound(shop);

  await moved([...UPGRADE, '--unpin'], N, false);
  assert.deepEqual([readPin(shop), fs.existsSync(path.join(shop, COPY_FILE))], [null, true]);
  assert.ok(!fs.existsSync(`${shop}.laid`));
});
