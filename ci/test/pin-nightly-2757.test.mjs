// @ts-check
// The two nightly bodies, each step run by the shell its build names, over a clone of a product with a pin and of one with a committed copy.
// Stand-ins: GitHub, its repository a local one and its release a folder that curl reads; docker, which runs the tests' command here.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadConfig } from '../../lib/config.mjs';
import { renderBuild } from '../cloud-checkout.mjs';
import { sha256 } from '../../lib/laid.mjs';
import { laySnippet } from '../../lib/pin-line.mjs';
import { PUBLIC_SOURCE, SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { NAMES_ENV } from '../../lib/test-names.mjs';
import { SOURCE_LINE } from '../../train/release-artifact.mjs';
import { pinned, putAll } from './fixtures/laid-release.mjs';
import { copySystem } from './fixtures/product.mjs';

/** @typedef {{ id: string, dir?: string, entrypoint: string, args: string[] }} Step */
/** @typedef {{ steps: Step[] }} Build */

const RELEASE = '0.9.1';
const BODIES = { coverage: 'coverage-daily-build.json', train: 'nightly-train-build.json' };
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pin-nightly-2757-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const scratch = (/** @type {string} */ name) => fs.mkdtempSync(path.join(dir, `${name}-`));
const own = (/** @type {string} */ rel) => fs.readFileSync(path.join(systemRoot(), rel), 'utf8');
const read = (/** @type {string} */ file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
const GIT = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
/** @param {string} cwd @param {string[]} args */
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: { ...process.env, ...GIT }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** Each script a body calls says so in SEEN; the suite's, what selection it was given too. @param {string} what */
const says = (what) => `import fs from 'node:fs';\nfs.appendFileSync(process.env.SEEN, '${what}\\n');\n`;
/** The release's real installer and lay, with stand-ins for what the nights run of it. @type {Record<string, string>} */
const FILES = {
  ...Object.fromEntries(['bin/install.sh', 'lib/code-host/github/release-source.sh', 'settings.defaults.conf', 'train/rt.mjs', ...fs.readdirSync(path.join(systemRoot(), 'lib')).filter((f) => f.endsWith('.mjs')).map((f) => `lib/${f}`)].map((rel) => [rel, own(rel)])),
  VERSION: `${RELEASE}\n`,
  'quality/backfill-railgun.mjs': says('journal'),
  'ci/runner-tag.mjs': `${says('runner')}console.log('t1');\n`,
  'ci/changed-lines.mjs': '',
  'ci/run-tests.sh': `{ echo "tests of $(cat ${SYSTEM_FOLDER}/VERSION)"; cat ${SYSTEM_FOLDER}/ci/test-selection.json 2>/dev/null || :; } >> "$SEEN"\n`,
};

/** The release's four assets, as release-artifact.mjs names them; its manifest names no Node, so the machine's own runs it. */
const assets = scratch('assets');
const manifest = `${JSON.stringify({ name: SYSTEM_FOLDER, version: RELEASE, commit: 'c0ffee1', files: Object.fromEntries(Object.entries(FILES).map(([rel, text]) => [`${SYSTEM_FOLDER}/${rel}`, sha256(text)])) }, null, 2)}\n`;
{
  const tree = scratch('tree');
  const tarball = `rational-trains-${RELEASE}-copy.tar.gz`;
  putAll(path.join(tree, SYSTEM_FOLDER), FILES);
  execFileSync('tar', ['-czf', path.join(assets, tarball), '-C', tree, SYSTEM_FOLDER]);
  putAll(assets, { 'manifest.json': manifest, 'install.sh': FILES['bin/install.sh'].replace(SOURCE_LINE, () => FILES['lib/code-host/github/release-source.sh']) });
  putAll(assets, { SHA256SUMS: [tarball, 'manifest.json', 'install.sh'].map((name) => `${sha256(fs.readFileSync(path.join(assets, name)))}  ${name}\n`).join('') });
}
const PIN = { release: RELEASE, manifest: sha256(manifest), source: PUBLIC_SOURCE };
const COPY = Object.fromEntries(Object.entries(FILES).map(([rel, text]) => [`${SYSTEM_FOLDER}/${rel}`, text]));

/** A product's repository, `files` on main and on a train branch one commit ahead. @param {Record<string, string>} files */
function origin(files) {
  const at = scratch('origin');
  putAll(at, { 'README.md': 'a product\n', ...files });
  git(at, 'init', '-q', '-b', 'main');
  git(at, 'add', '-A');
  git(at, 'commit', '-qm', 'the product');
  git(at, 'branch', 'train/1.2.3');
  git(at, 'switch', '-q', 'train/1.2.3');
  git(at, 'commit', '-q', '--allow-empty', '-m', 'a car');
  git(at, 'switch', '-q', 'main');
  return at;
}

/** @param {'coverage' | 'train'} kind @returns {Build} */
const body = (kind) => JSON.parse(renderBuild(own(`ci/${BODIES[kind]}`), loadConfig({ root: null, env: NAMES_ENV })));

/** The build as Cloud Build runs it: each step's $$ a $, /workspace the test's own, and nothing after a step that fails. @param {Build} build @param {string} remote */
function night(build, remote) {
  const ws = scratch('ws');
  const [bin, seen, fetched] = ['bin', 'seen', 'fetched'].map((name) => path.join(scratch('machine'), name));
  putAll(bin, {
    'curl.sh': `#!/bin/sh\nwhile [ $# -gt 0 ]; do case $1 in -o) out=$2; shift ;; https://*) url=$1 ;; esac; shift; done
echo "$url" >> '${fetched}'
case $url in https://github.com/${PUBLIC_SOURCE}/releases/download/v${RELEASE}/*) from='${assets}'/\${url##*/} ;; *) echo "curl: (22) 404: $url" >&2; exit 22 ;; esac
if [ -n "\${out:-}" ]; then exec cp "$from" "$out"; fi
exec cat "$from"\n`,
    'docker.sh': `#!/usr/bin/env bash\n[ "$1" = run ] || exit 0\nwhile [[ $1 != */app-test-runner:t1 ]]; do shift; done\nshift\ncd '${ws}/src' && exec "$@"\n`,
  });
  for (const tool of ['curl', 'docker']) fs.renameSync(path.join(bin, `${tool}.sh`), path.join(bin, tool));
  const env = { ...process.env, ...GIT, PATH: `${bin}${path.delimiter}${process.env.PATH}`, SEEN: seen, DEPLOY_KEY: 'k', APP_ENV: 'x', NTFY_TOPIC: 'x', RT_GITHUB_ALERTS_TOKEN: 'x' };
  /** @type {string[]} */
  const passed = [];
  let log = '';
  for (const step of build.steps) {
    const here = (/** @type {string} */ text) => text.replace(/(?<!\$)\$BUILD_ID/g, 'b-2757').replaceAll('$$', () => '$').replace(/git@github\.com:\S+?\.git/, remote).replaceAll('/tmp/known_hosts', path.join(ws, 'known_hosts')).replaceAll('/workspace', ws);
    const r = spawnSync(step.entrypoint, step.args.map(here), { cwd: here(step.dir ?? '/workspace'), env, encoding: 'utf8' });
    log = r.stdout + r.stderr;
    if (r.status !== 0) return { passed, failed: step.id, log, seen: read(seen), fetched: read(fetched), ws };
    passed.push(step.id);
  }
  return { passed, failed: null, log, seen: read(seen), fetched: read(fetched), ws };
}
const ids = (/** @type {Build} */ build) => build.steps.map((s) => s.id);
const FULL = '{"version":1,"scope":"full","reason":"the nightly runs the whole suite on the train branch","base":null,"changed":[],"always":[]}\n';

// protects: a night that ends at its first call into a folder the clone of a pinned product does not hold (process)
test('[2757-c129be] each body reaches run-tests.sh over a pin and over a committed copy, which fetches nothing', () => {
  const layouts = { pin: origin(pinned(PIN)), copy: origin(COPY) };
  for (const [layout, remote] of Object.entries(layouts)) {
    for (const [kind, before] of /** @type {const} */ ([['coverage', 'journal\nrunner\nrunner\n'], ['train', 'runner\nrunner\n']])) {
      const build = body(kind);
      const r = night(build, remote);
      assert.deepEqual([r.failed, r.passed], [null, ids(build)], `${kind} over a ${layout}: ${r.log}`);
      assert.ok(r.seen.startsWith(`${before}tests of ${RELEASE}\n`), `${kind} over a ${layout}: ${r.seen}`);
      assert.equal(r.fetched !== '', layout === 'pin', r.fetched);
    }
  }
});

// protects: a train's night that runs the affected tests alone, or none, as its selection went into a folder laid later (process)
test('[2757-b6f4ca] the train\'s selection is in the laid folder when the tests start', () => {
  assert.equal(night(body('train'), origin(pinned(PIN))).seen, `runner\nrunner\ntests of ${RELEASE}\n${FULL}`);
});

// protects: a night on files that are not the pinned release's, or a red one that does not say which release (process)
test('[2757-a5fdc2] a digest that differs, and a release nobody published, stop either build at the lay step, by the release\'s name', () => {
  const other = origin(pinned({ ...PIN, manifest: '0'.repeat(64) }));
  const absent = origin(pinned({ ...PIN, release: '0.9.7' }));
  for (const kind of /** @type {const} */ (['coverage', 'train'])) {
    for (const [remote, release, why] of /** @type {const} */ ([[other, RELEASE, `the pin's is sha256:${'0'.repeat(64)}`], [absent, '0.9.7', 'curl: (22) 404']])) {
      const r = night(body(kind), remote);
      assert.deepEqual([r.failed, r.passed, r.seen], ['lay', ['clone'], ''], r.log);
      assert.ok(r.log.includes(why), r.log);
      assert.ok(r.log.endsWith(`release ${release}, which rational-trains.pin names, is not laid: nothing else runs\n`), r.log);
      assert.equal(fs.existsSync(path.join(r.ws, 'src', SYSTEM_FOLDER)), false);
    }
  }
});

/** The body coverage-daily.sh sends for a product with no tests. */
function journalOnly() {
  const [product, bin] = [scratch('product'), scratch('bin')];
  const sent = path.join(bin, 'sent.json');
  const system = copySystem(path.join(product, SYSTEM_FOLDER), { tests: false, skip: (rel) => rel === 'docs' });
  fs.writeFileSync(path.join(bin, 'gcloud'), '#!/bin/sh\n[ "$1 $2" = "auth print-access-token" ] && echo t\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'curl'), `#!/usr/bin/env bash\nwhile [ "$1" != --data-binary ]; do shift; done\ncp "\${2#@}" '${sent}'\necho '{"metadata":{"build":{"id":"b-2757"}}}'\n`, { mode: 0o755 });
  const r = spawnSync('bash', [path.join(system, 'ci/coverage-daily.sh'), 'run'], { cwd: product, env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, RT_TEST_COMMAND: 'none', RT_SYSTEM_LANES: 'skip' }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(read(sent));
}

// protects: main's commits never collected for a pinned product with no tests (process)
test('[2757-1f53ed] the journal-only body lays before its collector', () => {
  const build = journalOnly();
  assert.deepEqual(ids(build), ['clone', 'lay', 'journal', 'journal-verdict']);
  const r = night(build, origin(pinned(PIN)));
  assert.deepEqual([r.failed, r.seen], [null, 'journal\n'], r.log);
});

// protects: the bodies' lay and the one a product's CI is given drifting apart (unit)
test('#2757 both bodies hold laySnippet(), and only the shell names their home', () => {
  for (const file of Object.values(BODIES)) {
    const step = JSON.parse(own(`ci/${file}`)).steps.find((/** @type {Step} */ s) => s.id === 'lay');
    assert.ok(step.args[1].includes(`export HOME=/workspace/home; cd /workspace/src\n${laySnippet().replaceAll('$', () => '$$')}`), file);
  }
});
