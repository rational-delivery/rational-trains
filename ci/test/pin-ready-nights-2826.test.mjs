// @ts-check
// The nightly jobs a product's project holds, by the build each has saved. gcloud and crontab are stand-ins, first on the PATH.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { TEST_REAL_HOME } from '../../lib/env-names.mjs';
import { TAG } from '../../lib/test-executor/schedule.mjs';
import { world } from './fixtures/pin-ready-world.mjs';

const JOBS = ['rt-coverage-daily', 'rt-nightly-train'];
const build = (/** @type {string[]} */ ...ids) => JSON.stringify({ steps: ids.map((id) => ({ id })) });
const [LAYS, OLDER] = [build('clone', 'lay', 'tests'), build('clone', 'tests')];

/** A product that runs its own tests, whose project holds `saved`. @param {Record<string, string>} saved each job's build @param {string} [mark] whose the jobs are */
function nights(saved, mark = 'first') {
  const w = world();
  const at = (/** @type {string} */ job) => path.join(w.at, `saved.${job}`);
  for (const [job, text] of Object.entries(saved)) fs.writeFileSync(at(job), text);
  fs.writeFileSync(path.join(w.bin, 'gcloud'), `#!/usr/bin/env bash
held='Daily coverage build of main [rt-deployment: ${mark}]'
case "$*" in 'scheduler jobs describe '*) [ -f '${w.at}/saved.'"$4" ] || { echo 'NOT_FOUND: no job' >&2; exit 1; } ;; esac
case "$*" in
  'scheduler jobs describe '*'json(description,state)'*) printf '{"description":"%s","state":"ENABLED"}\\n' "$held" ;;
  'scheduler jobs describe '*'value(description)'*) echo "$held" ;;
  'scheduler jobs describe '*'value(httpTarget.body)'*) base64 < '${w.at}/saved.'"$4" | tr -d '\\n' ;;
  'scheduler jobs update http '*) prev=; for a in "$@"; do [ "$prev" = --message-body-from-file ] && cp "$a" '${w.at}/saved.'"$5"; prev=$a; done ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  Object.assign(w.env, { RT_GCP_PROJECT: 'example-project', RT_TEST_EXECUTOR: 'local', [TEST_REAL_HOME]: undefined });
  return { ...w, again: `RT_TEST_EXECUTOR=cloud-build bash ${w.root}/rational-trains/ci/coverage-daily.sh` };
}
const both = (/** @type {string} */ text) => Object.fromEntries(JOBS.map((job) => [job, text]));

// protects: every night failing after the move, on a build saved before the lay step (process)
test('[2826-b9a13b] a saved build with no lay step is refused, and the command it names writes it again with one', () => {
  const w = nights(both(OLDER));
  const { refusals } = w.ask();
  assert.deepEqual(refusals.map((r) => [r.why.split(',')[0], r.cure]), JOBS.map((job) => [`the nightly job ${job} has no lay step in its saved build`, `${w.again} schedule`]));
  const r = spawnSync('sh', ['-c', String(refusals[0].cure)], { env: w.env, encoding: 'utf8', timeout: 120_000 });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(w.ask().refusals, []);
});

// protects: one good job hiding the other's old build (integration)
test('[2826-b9a13b] a build with the step passes, beside one without it that is refused alone', () => {
  assert.deepEqual(nights(both(LAYS)).ask().refusals, []);
  const one = nights({ [JOBS[0]]: LAYS, [JOBS[1]]: OLDER });
  assert.deepEqual(one.ask().refusals.map((r) => r.why.includes(JOBS[1])), [true]);
});

// protects: an unread build taken for a good one (integration)
test('[2826-b9a13b] a build that cannot be read is refused, and so is a project that does not answer', () => {
  for (const text of ['no JSON', '{}', '']) {
    const { refusals } = nights({ [JOBS[0]]: text }).ask();
    assert.deepEqual(refusals.map((r) => /has a saved build that cannot be read$/.test(r.why)), [true], text);
  }
  const silent = nights(both(LAYS));
  fs.writeFileSync(path.join(silent.bin, 'gcloud'), '#!/bin/sh\necho "no credentials" >&2\nexit 1\n');
  const [{ why, cure }] = silent.ask().refusals;
  assert.match(why, /is not known: the job rt-coverage-daily could not be read \(no credentials\)/);
  assert.match(String(cure), /^gcloud auth login, then /);
});

// protects: a night taken from this machine, or stopped, by a command that does not say so (integration)
test("[2826-b9a13b] the command names the nights it writes, and says what it does to this machine's own line", () => {
  const w = nights({ [JOBS[1]]: OLDER });
  assert.equal(w.ask().refusals[0].cure, `${w.again} schedule-train`);
  const tab = path.join(w.at, 'crontab');
  const ticks = fs.readFileSync(tab, 'utf8');
  const line = `0 3 * * * PATH=/usr/bin node /x/lib/test-executor/schedule.mjs --run coverage >> /x.log 2>&1  ${TAG}\n`;
  fs.writeFileSync(tab, ticks + line);
  const out = `${w.again} schedule, which takes this machine's crontab line out`;
  assert.equal(w.ask().refusals[0].cure, out);
  fs.writeFileSync(tab, `${ticks}# ${line}`);
  assert.equal(w.ask().refusals[0].cure, `${out} and, as that line is off, pauses the coverage job`);
});

// protects: a product with no cloud nights held back over them (integration)
test('[2826-b9a13b] no job, another deployment\'s jobs and no Google Cloud are no refusal', () => {
  assert.deepEqual(nights({}).ask().refusals, []);
  assert.deepEqual(nights(both(OLDER), 'shop').ask().refusals, []);
  const none = nights(both(OLDER));
  none.env.RT_GCP_PROJECT = 'none';
  assert.deepEqual(none.ask().refusals, []);
});
