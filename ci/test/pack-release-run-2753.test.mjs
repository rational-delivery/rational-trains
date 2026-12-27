// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { check } from '../copy-integrity.mjs';
import { LAUNCHER_FILES } from '../../lib/laid.mjs';
import { SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { machine, pinned, put, RELEASE, run, stale } from './fixtures/pinned-product.mjs';

/** @typedef {import('./fixtures/pinned-product.mjs').Ran} Ran */

const on = machine();
const TIMEOUT = { timeout: 900_000 };

/** `script` called from a folder of a product whose laid folder is another release's and edited. @param {string} script @param {string[]} args @param {string} project */
function launched(script, args, project) {
  const root = pinned(on.pin);
  stale(root, on);
  put(root, { 'rational-trains.env': `RT_GCP_PROJECT=${project}\n` });
  // A marker another process left is no second start.
  return run(on, path.join(root, 'src'), ['bash', `../${SYSTEM_FOLDER}/ci/${script}`, ...args], { RT_GCP_PROJECT: project, LAID_FOR: '1' });
}
const LABEL = 'a label of two  words';
/** @type {Record<string, () => Promise<Ran>>} */
const LAUNCHES = {
  local: () => launched('cloud-test.sh', ['--full', LABEL], 'none'),
  cloud: () => launched('cloud-test.sh', ['--full', '--no-local-static', LABEL], 'example-project'),
  e2e: () => launched('cloud-e2e.sh', ['--flows', 'one,two', LABEL], 'example-project'),
  sweep: () => launched('cloud-sweep.sh', ['--pages', '/app/x', LABEL], 'example-project'),
};
/** Each launcher runs once for the file, one after another. @type {Promise<Record<string, Ran>> | undefined} */
let all;
async function launchAll() {
  /** @type {Record<string, Ran>} */
  const ran = {};
  for (const [name, launch] of Object.entries(LAUNCHES)) ran[name] = await launch();
  return ran;
}
const runs = () => (all ??= launchAll());

// protects: a pinned product's run that ends before its tests, or whose tree fails the check of its own system (process)
test('[2753-70f1e9] from a pinned product, a run here and a run in the cloud reach run-tests.sh, pass its copy check and are green', TIMEOUT, async () => {
  const { local, cloud } = await runs();
  for (const [name, r] of Object.entries({ local, cloud })) {
    assert.ok(r.names, `${name}: ${r.out}`);
    assert.match(r.out, new RegExp(`^== copy integrity: ok, \\d+ files of ${RELEASE.replaceAll('.', '\\.')} from .*, as rational-trains\\.pin names$`, 'm'), name);
    assert.match(r.out, /^== system smoke: ok/m, name);
  }
  assert.equal(local.status, 0, local.out);
  assert.deepEqual(local.calls, []);
  assert.equal(cloud.calls.filter((c) => c.startsWith('beta builds submit ')).length, 1);
});

// protects: a flow or a sweep built from a tree with no system in it, or with an edited one (process)
test('[2753-c5bfb2] the e2e and the sweep bundles hold the release', TIMEOUT, async () => {
  const { e2e, sweep } = await runs();
  for (const [name, r] of Object.entries({ e2e, sweep })) {
    assert.ok(fs.existsSync(r.seen), `${name}: ${r.out}`);
    const { state, release, files } = check(r.seen);
    assert.deepEqual([state, release, files], ['ok', RELEASE, Object.keys(on.files).length], name);
  }
});

// protects: a setting, a run's metadata or a helper of the folder that is there, read before the pinned release is laid over it (process)
test('[2753-f75285] over a stale and edited folder each launcher starts once more from the pinned release before it reads anything, with its arguments', TIMEOUT, async () => {
  const ran = await runs();
  for (const [name, r] of Object.entries(ran)) {
    assert.equal(r.edited, null, `${name} ran an edited file`);
    assert.match(r.out, /^ {3}changed rational-trains\/ci\/flag-context\.mjs$/m, name);
    assert.equal(r.out.match(/rational-trains is release 0\.9\.1 (?:now|already)/g)?.length, 1, `${name}: laid once`);
    assert.equal(check(r.seen).state, 'ok', name);
  }
  for (const name of ['local', 'cloud']) {
    assert.deepEqual([ran[name].names?.RUN_LABEL, ran[name].names?.LAID_FOR], [LABEL, undefined], name);
    for (const rel of LAUNCHER_FILES.filter((f) => /flag-context|test-selection|static-context/.test(f))) assert.ok(JSON.parse(fs.readFileSync(path.join(ran[name].seen, rel), 'utf8')), rel);
  }
  assert.match(ran.e2e.calls.join('\n'), /~_FLOWS=one,two~/);
  assert.match(ran.sweep.calls.join('\n'), /~_PAGES=\/app\/x~/);
});
