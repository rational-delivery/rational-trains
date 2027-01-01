// A file of its own (#2922): the whole ride on hosts that are not GitHub, which no one module's test holds. The traps stand
// before the modules under test load.
import '../../lib/test-names.mjs';
import './port-smoke/settings.mjs';
import { asked } from './port-smoke/traps.mjs';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { fakeCi, fakeHost, fakeTracker } from '../../lib/code-host/fake.mjs';
import { chosenHost, productRepo, webOf } from '../../lib/code-host/hosts.mjs';
import { compared, listed, placesIn } from '../../lib/code-host/outside.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { buildsOf, carSays, forgeOver, HOST, REMOTE, scheduledSaid, settingsSaid, TRUST } from './port-smoke/around.mjs';
import { CAR, TRAIN, VIEW } from './port-smoke/world.mjs';
import { walk } from './port-smoke/walk.mjs';
import { BRANCH, git, go, PRODUCT, product } from './fixtures/updated-product.mjs';

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'port-smoke-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
/** @type {Awaited<ReturnType<typeof walk>>} */
let ride;
before(async () => {
  ride = await walk(dir);
});

// protects: a step between a train's forming and its arrival that still needs GitHub's own command, or the network, which no other host can answer (integration)
test('[2922-e832d7] a train formed, given its go, started, merged, released and arrived on three fakes of a poorer host, with no gh on the path and no request sent', () => {
  const { w, plan, started, car, release, waiting, arrived, rows } = ride;
  assert.deepEqual([plan.wrote, plan.errors], [1, []]);
  assert.match(started.line, new RegExp(`the owner's go, given by @ada at .*STARTED #${TRAIN} on 🟢`));
  assert.deepEqual([started.state, started.sessions], ['running', [`train-${TRAIN}`]]);

  assert.deepEqual([car.review.car, car.review.read], [CAR, 'export const car = 1;\n']);
  assert.match(car.report.body, new RegExp(`${car.review.head}: PASS`));
  assert.deepEqual([w.prOf(car.pr).state, car.merged.targetSha, car.merged.head], ['MERGED', w.prOf(car.pr).mergeCommit, car.review.head]);
  const pr = w.prOf(release.pr);
  assert.deepEqual([pr.state, pr.title, release.merged.targetSha, w.tip('main')], ['MERGED', `v0.9.1 train: Ports (#${TRAIN})`, pr.mergeCommit, pr.mergeCommit]);
  assert.equal(w.git('ls-remote', '--tags', 'origin', 'v0.9.1^{}').split('\t')[0], pr.mergeCommit, 'the release is tagged');
  const dry = w.ran.filter((line) => line.includes('quality/check-views.mjs'));
  assert.ok(dry.length === 2 && dry.every((line) => line.endsWith(`--dry-run-only --for ${VIEW}`)), dry.join('\n'));

  const web = webOf(productRepo());
  assert.deepEqual(rows.cars.map((r) => [Number(r.pr), Number(r.car_issue), Number(r.train_issue), r.url]), [[car.pr, CAR, TRAIN, web.pr(car.pr)], [release.pr, TRAIN, 0, web.pr(release.pr)]]);
  assert.deepEqual(rows.links.map((r) => [r.stage, Number(r.pr), r.link]), [['live', car.pr, 'https://app.example/'], ['merged', car.pr, web.pr(car.pr)], ['merged', release.pr, web.pr(release.pr)]]);
  assert.deepEqual([release.stamped.closed, w.issueOf(CAR).state], [[CAR], 'CLOSED']);

  assert.deepEqual([waiting.arrivals, waiting.state], [[], 'running'], 'released, and no retrospective yet');
  assert.deepEqual([arrived.arrivals, arrived.state, rows.trains], [[TRAIN], 'arrived', [{ state: 'arrived', version: '0.9.1' }]]);
  assert.equal(asked(), '', 'nothing was asked of gh, of an account or of the network');
});

// protects: a train started or released on a go that nothing shows any more (integration)
test("[2922-235c64] with the go's evidence taken away after it was once given, the same train does not start, nor is it released", () => {
  const { blind, started, release } = ride;
  assert.match(blind.line, new RegExp(`train #${TRAIN}'s go cannot be checked: the issue tracker keeps no history of a body's edits`));
  assert.deepEqual([blind.state, blind.sessions, started.state], ['ready', [], 'running'], 'and it starts once the evidence is back');
  assert.match(release.holds.noGo.why, /^the go: train #7's go cannot be checked: the issue tracker keeps no history/);
  assert.deepEqual([release.holds.noGo.state, release.holds.noGo.moved], ['OPEN', false]);
});

// protects: a release let into main over a check that failed, has not come or cannot be read on a host with commit statuses alone (integration)
test('[2922-4c494c] a red check, one still to come and one the host cannot name each hold the release into main', () => {
  const { red, pending, absent, unknown } = ride.release.holds;
  for (const [held, why] of [[red, /test failed: failure\./], [pending, /lint still in_progress after 30 min\./], [absent, /not registered yet: ci \/ lint\./], [unknown, /their registration could not be read in 30 min \(unsupported\)\./]]) {
    assert.match(String(held.why), /^the checks on the merge candidate [0-9a-f]{12} hold its merge into main: /);
    assert.match(held.why, why);
    assert.deepEqual([held.state, held.moved], ['OPEN', false], held.why);
  }
});

// protects: a car that takes a job out of another host's workflow merged by the train with nobody asked (integration)
test("a car whose workflow loses a job is held for the owner, and merges once the job is back", () => {
  const { jobLost, merged } = ride.car;
  assert.match(jobLost.why, /^the tripwire holds PR #1 of #9 for the owner .*\.forge\/workflows\/ci\.yml removes a job \(job lint\)/);
  assert.deepEqual([jobLost.state, merged.train], ['OPEN', TRAIN]);
});

test('[2922-20f2ff] the list of outside places has only the file of those that stay on purpose, and holds what this car left', () => {
  const root = systemRoot();
  assert.deepEqual(fs.readdirSync(path.join(root, 'lib/code-host/outside')), ['on-purpose.txt']);
  assert.equal(fs.existsSync(path.join(root, 'quality/gh.mjs')), false, "the wrapper's facade is gone");
  const files = ['move/sides.mjs', 'move/refs.mjs', 'move/issues-plan.mjs', 'move/transfer.mjs', 'train/setup/rehearsal.mjs'].map((rel) => ({ file: path.join(root, rel), rel }));
  assert.deepEqual(compared(placesIn(files, (file) => fs.readFileSync(file, 'utf8')), listed()).strays, []);
});

// protects: a deployment told to use GitHub's tool, address or key, or an agent let past its car, where the product is on another host (integration)
test("around the ride, the checks, the scheduled builds and the neutral command are the forge's", async () => {
  const forge = forgeOver(ride.w.ports);
  const root = path.join(dir, 'deployment');
  const settings = settingsSaid(root, forge);
  assert.equal(settings.status, 0, settings.lines.join('\n'));
  assert.ok(settings.lines.includes('Code Example: set (the issues, the pull requests and the board)') && !settings.lines.some((l) => /gh logged in/.test(l)));
  const scheduled = await scheduledSaid(root, forge, ['ce']);
  assert.ok(scheduled.looked.includes('ce') && !scheduled.looked.includes('gh'), scheduled.looked.join(' '));
  assert.match(scheduled.lines.join('\n'), /the commands the scheduled jobs find \(.*\): ce not on their PATH/);

  for (const clone of buildsOf(forge)) assert.deepEqual([clone.includes(REMOTE), clone.includes(TRUST), /github/.test(clone)], [true, true, false]);

  assert.deepEqual(carSays(forge, ['issue', 'view', String(CAR)]), { code: 0, out: 'A car\n', err: '' });
  assert.match(carSays(forge, ['pr', 'merge', '2']).refused, /the merge is the conductor's/);
  assert.equal(asked(), '');
});

// protects: an update that reads the system's release from the product's host, or opens its pull request at the source's (integration)
test("an update takes the release from the system's source on one host and opens its pull request at the product's on another", async () => {
  const ports = { codeHost: fakeHost(), ci: fakeCi(), tracker: fakeTracker() };
  const forge = forgeOver(ports);
  const p = product(['RT_COPY_UPDATE_RELEASE=none']);
  const address = `https://${HOST}/${PRODUCT}.git`;
  git(p.repo, 'remote', 'set-url', 'origin', address);
  git(p.repo, 'config', `url.${p.origin}.insteadOf`, address);
  const source = 'repos/example-owner/example-system/';
  const gh = (args) => {
    const url = args.find((a) => a.startsWith(source)) ?? assert.fail(`not of the source: ${args.join(' ')}`);
    return url.includes('/git/matching-refs/') ? 'refs/tags/v0.1.0\nrefs/tags/v0.3.0' : '# Changelog\n\n## 0.3.0 — 2026-11-03\n\n- **Release 0.3.0** (#1).\n';
  };
  const r = await go(p, { gh, merge: () => assert.fail('nothing merges it') }, { hosts: [chosenHost(), forge] });
  assert.deepEqual([r.code, r.outcome.state], [0, 'waiting'], r.text);
  const opened = ports.codeHost.prs({ state: 'open' }, ['number', 'branch', 'body']).value;
  assert.deepEqual(opened.map((x) => [x.number, x.branch, /Release 0\.3\.0/.test(x.body)]), [[r.outcome.pr, BRANCH, true]]);
  assert.equal(asked(), '');
});
