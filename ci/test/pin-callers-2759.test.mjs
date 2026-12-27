// @ts-check
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { lay } from '../../lib/lay.mjs';
import { laySnippet } from '../../lib/pin-line.mjs';
import { COPY_FILE, SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { CHECKS, defaultIo, runChecks } from '../../train/doctor.mjs';
import { callersOf } from '../pin-callers.mjs';
import { readBaseline } from '../public-paths.mjs';
import { installRelease, pinned, putAll, releaseIn } from './fixtures/laid-release.mjs';

/** @typedef {Record<string, string>} Files */

const RELEASE = '0.9.1';
const CI = '.github/workflows/ci.yml';
const CALL = 'node rational-trains/ci/x.mjs';
const PIN_CALLERS = path.join(systemRoot(), 'ci/pin-callers.mjs');
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pin-callers-2759-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const own = (/** @type {string} */ rel) => fs.readFileSync(path.join(systemRoot(), rel), 'utf8');

/** A product's checkout with `files` tracked. @param {Files} files */
function product(files) {
  const at = fs.mkdtempSync(path.join(dir, 'product-'));
  putAll(at, files);
  execFileSync('git', ['init', '-q'], { cwd: at });
  execFileSync('git', ['add', '-A'], { cwd: at });
  return at;
}

const indented = (/** @type {string} */ text, /** @type {number} */ by) => text.split('\n').map((l) => `${' '.repeat(by)}${l}`).join('\n');
/** The lay step as a block of a list under `steps:`, `more` its other keys. @param {string} [more] @param {string} [script] */
const layStep = (more = '', script = laySnippet()) => `      - name: Lay\n${more}        run: |\n${indented(script, 10)}\n`;
const CHECKOUT = '      - uses: actions/checkout@v4\n';
const call = (/** @type {string} */ run = CALL, /** @type {string} */ more = '') => `      - run: ${run}\n${more}`;
const job = (/** @type {string} */ name, /** @type {string[]} */ ...steps) => `  ${name}:\n    runs-on: ubuntu-latest\n    steps:\n${steps.join('')}`;
const workflow = (/** @type {string[]} */ ...jobs) => `on: push\njobs:\n${jobs.join('')}`;
/** The line `text` is on in `file`, the last one. @param {string} file @param {string} text */
const lineOf = (file, text) => file.slice(0, file.lastIndexOf(text)).split('\n').length;

/** What the check says of one CI file. @param {string} text @param {string} [file] */
function said(text, file = CI) {
  const { blockers, notices, ready } = callersOf(product({ [file]: text }));
  return { blockers: blockers.map((b) => b.line), whys: blockers.map((b) => b.why), notices: notices.map((n) => n.line), ready: ready.map((r) => r.line) };
}
/** @param {string} text @param {RegExp} why @param {string} [file] */
function blocked(text, why, file = CI) {
  const r = said(text, file);
  assert.deepEqual([r.blockers, r.ready], [[lineOf(text, 'rational-trains/ci/x')], []], text);
  assert.match(r.whys[0], why, text);
}
/** @param {string} text @param {string} [file] */
function passes(text, file = CI) {
  const r = said(text, file);
  assert.deepEqual([r.whys, r.ready], [[], [lineOf(text, 'rational-trains/ci/x')]], text);
}
/** @param {string} root @param {...string} args */
const cli = (root, ...args) => spawnSync(process.execPath, [PIN_CALLERS, '--root', root, ...args], { encoding: 'utf8' });

// protects: a product moved to a pin whose CI then finds no folder (process)
test('[2759-178ca6] a workflow that calls the folder is a blocker by file and line until the lay step is before it', () => {
  const bare = workflow(job('test', CHECKOUT, call()));
  blocked(bare, /no lay step comes before it/);
  const r = cli(product({ [CI]: bare }));
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /^blocker {2}\.github\/workflows\/ci\.yml:7 {2}/m);
  assert.ok(r.stdout.endsWith(`${laySnippet()}\n`), r.stdout);

  const ready = workflow(job('test', CHECKOUT, layStep(), call()));
  passes(ready);
  assert.equal(cli(product({ [CI]: ready })).status, 0);
  passes(workflow(job('test', CHECKOUT, `      - run: |\n${indented(`set -euo pipefail\n${laySnippet()}\n${CALL}`, 10)}\n`)));
});

// protects: a move held for ever by a script or an image, which a laid checkout runs as before (process)
test('[2759-75deac] a package.json script and a Dockerfile are notices, exit 0', () => {
  const files = { 'package.json': `{\n  "description": "rational-trains/ here",\n  "scripts": {\n    "test": "vitest",\n    "gate": "${CALL} && echo \\"done\\""\n  }\n}\n`, 'apps/web/Dockerfile.dev': '# rational-trains/\nFROM node:24\nCOPY rational-trains/lib /lib\n' };
  const root = product(files);
  const { blockers, notices, ready } = callersOf(root);
  assert.deepEqual([blockers, ready, notices.map((n) => `${n.file}:${n.line}`)], [[], [], ['apps/web/Dockerfile.dev:3', 'package.json:5']]);
  assert.match(notices[1].why, /a CI job that runs it is not found by reading/);
  const r = cli(root);
  assert.deepEqual([r.status, r.stderr], [0, '']);
  assert.match(r.stdout, /^notice {3}package\.json:5 /m);
});

// protects: a lay step that reads as ready and leaves a call with no folder, or with another checkout's (unit)
test('[2759-423c25] a later lay, a comment that names it, a lay in another job and one of another checkout are each a blocker', () => {
  blocked(workflow(job('test', CHECKOUT, call(), layStep())), /comes after it/);
  blocked(workflow(job('test', CHECKOUT, `      - run: |\n${indented(`${CALL}\n${laySnippet()}`, 10)}\n`)), /no lay step comes before it/);
  blocked(workflow(job('test', CHECKOUT, `      # rational-trains.pin is laid here\n      - run: |\n${indented(laySnippet().replace(/^/gm, '# '), 10)}\n          true\n`, call())), /no lay step/);
  blocked(workflow(job('lay', CHECKOUT, layStep()), job('test', CHECKOUT, call())), /no lay step/);
  blocked(workflow(job('test', CHECKOUT, layStep('        working-directory: other\n'), call())), /another folder/);
  blocked(workflow(job('test', CHECKOUT, layStep(), call('node other/rational-trains/ci/x.mjs'))), /another folder/);
  blocked(workflow(job('test', CHECKOUT, layStep(), call(CALL, '        working-directory: other\n'))), /another folder/);
  blocked(workflow(job('test', layStep(), CHECKOUT, call())), /moved or cleaned/);
});

// protects: a lay step that may be skipped or may fail read as one that always succeeds (unit)
test('#2759 a lay that is not sure to succeed first, and an order that cannot be read, are blockers', () => {
  const cases = /** @type {[string, RegExp][]} */ ([
    [workflow(job('test', layStep('        if: github.ref == 0\n'), call())), /skipped/],
    [workflow(job('test', layStep('        continue-on-error: true\n'), call())), /skipped/],
    [workflow(job('test', layStep('        shell: pwsh\n'), call())), /no lay step/],
    [workflow(job('test', layStep('', `cd other\n${laySnippet()}`), call())), /no lay step/],
    [workflow(job('test', layStep('', laySnippet().replace('exit 1', 'true')), call())), /no lay step/],
    [workflow(job('test', layStep().replace('run: |', 'run: >'), call())), /no lay step/],
    [workflow(job('test', layStep(), call(CALL, '        if: always()\n'))), /after a failure/],
    [workflow(job('test', layStep(), '      - run: git -C . clean -fdx\n', call())), /moved or cleaned/],
    [workflow(job('test', layStep(), call(`cd apps && ${CALL}`))), /changes folder/],
    [workflow(job('test', layStep(), '      - { run: node rational-trains/ci/x.mjs, working-directory: other }\n')), /form this check/],
    [workflow(job('test', layStep(), call('*call'), call())), /reuses/],
    [`env:\n  TOOL: rational-trains/ci/x.mjs\n${workflow(job('test', layStep(), call('node $TOOL')))}`, /outside a job's steps/],
    [`defaults:\n  run:\n    working-directory: apps\n${workflow(job('test', layStep('        working-directory: .\n'), call()))}`, /another folder/],
  ]);
  for (const [text, why] of cases) blocked(text, why);
  blocked(workflow(job('test', layStep(), `      - uses: acme/retry@v3\n        with:\n          command: ${CALL}\n          working-directory: other\n`)), /form this check/);
  blocked(`test:\n  script:\n    - |\n${indented(laySnippet(), 6)}\n    - &call ${CALL}\n`, /reuses/, '.gitlab-ci.yml');
  for (const moved of ['cd "apps" && ', "cd '../other'; ", 'cd "$RUNNER_TEMP/app" && ', 'bash -c "cd apps" && ', 'pushd "apps" && ', 'cd; ']) blocked(workflow(job('test', layStep(), call(`${moved}${CALL}`))), /changes folder/);
  blocked(workflow(job('test', layStep(), call(`"cd apps && ${CALL}"`))), /changes folder/);
  blocked(workflow(job('test', layStep(), call(`"set -e\\ncd apps\\n${CALL}"`))), /changes folder/);
  blocked(`on:\n  workflow_call:\n    inputs:\n      script:\n        default: rational-trains/ci/x.mjs\n        type: string\njobs:\n${job('test', layStep(), call('node ${{ inputs.script }}'))}`, /outside a job's steps/);
  for (const moved of ['git -C . pull', 'git merge origin/main', 'git clone "$URL" .', 'gh repo clone a/b .', 'gh pr checkout 5', 'rm -rf rational-trains']) blocked(workflow(job('test', layStep(), call(moved), call())), /moved or cleaned/);
  const before = (/** @type {string} */ first) => `test:\n  before_script:${first}\n  script:\n    - |\n${indented(laySnippet(), 6)}\n    - node "$CI_PROJECT_DIR/rational-trains/ci/x.mjs"\n`;
  passes(before("\n    - 'npm ci'"), '.gitlab-ci.yml');
  for (const first of ["\n    - 'cd apps'", " ['cd apps']", ' [cd apps]']) blocked(before(first), /before the lay step/, '.gitlab-ci.yml');
  blocked(`test:\n  rules:\n    - if: $CI\n      variables:\n        TOOL: rational-trains/ci/x.mjs\n  script:\n    - node $TOOL\n`, /outside a job's steps/, '.gitlab-ci.yml');
});

// protects: a blocker nobody can clear, on a call that does find the folder (unit)
test('#2759 a call by another way to the same folder passes, and an address or a trigger\'s filter is no call', () => {
  passes(workflow(job('test', CHECKOUT, layStep(), call('node "$GITHUB_WORKSPACE/rational-trains/ci/x.mjs" # it\'s fine'))));
  passes(workflow(job('test', CHECKOUT, layStep(), call('node ../../rational-trains/ci/x.mjs', '        working-directory: apps/web\n'))));
  passes(workflow(job('test', CHECKOUT, layStep('        working-directory: ./other\n'), call('node ${{ github.workspace }}/other/rational-trains/ci/x.mjs'))));
  passes(workflow(job('test', CHECKOUT, layStep(), '      - uses: ./rational-trains/ci/x\n')));
  passes(workflow(job('test', CHECKOUT, layStep(), call(`BASE=$(git merge-base origin/main HEAD) ${CALL}`))));
  passes(`test:unit:\n  script:\n    - |\n${indented(laySnippet(), 6)}\n    - ${CALL}\n`, '.gitlab-ci.yml');
  const other = `on:\n  push:\n    paths-ignore:\n      - 'rational-trains/**'\njobs:\n${job('test', '      - uses: acme/rational-trains/lint@v1\n', call('curl -fsSLO https://github.com/acme/rational-trains/releases/latest/download/install.sh'))}`;
  assert.deepEqual(said(other), { blockers: [], whys: [], notices: [4], ready: [] });
  assert.deepEqual(said(workflow(job('test', CHECKOUT, call('cd rational-trains && node ci/y.mjs')))).blockers, [7]);
});

/** @param {Files} files @param {RegExp[]} whys */
function hosts(files, whys) {
  const { blockers, ready } = callersOf(product(files));
  for (const b of blockers) assert.ok(whys.some((w) => w.test(b.why)), `${b.file}:${b.line} ${b.why}`);
  return { blockers: blockers.map((b) => b.file), ready: ready.map((r) => r.file) };
}

// protects: a CI other than GitHub's never read, or read as ready with no proof (unit)
test('#2759 GitLab, CircleCI, Cloud Build in YAML and in JSON, a composite action and its shell script are each read', () => {
  const block = (/** @type {number} */ by, text = laySnippet()) => indented(text, by);
  const doubled = laySnippet().replaceAll('$', () => '$$');
  const gitlab = (/** @type {string} */ before) => `test:\n  rules:\n    - changes: [rational-trains/**]\n      when: on_success\n  before_script:\n${before}  script:\n    - ${CALL}\n`;
  const circle = (/** @type {string} */ first) => `jobs:\n  test:\n    docker:\n      - image: cimg/node:24.0\n    steps:\n      - checkout\n${first}      - run:\n          name: Gate\n          command: ${CALL}\n`;
  const build = (/** @type {string} */ snippet, more = '') => `steps:\n  - name: node:24\n    entrypoint: bash\n    args:\n      - -c\n      - |\n${block(8, snippet)}\n  - name: node:24\n${more}    entrypoint: bash\n    args: ['-c', '${CALL}']\n`;
  const cloned = (/** @type {string} */ args) => build(doubled).replace(/( {2}- name: node:24\n)(?! {4}entrypoint: bash\n {4}args:\n)/, (m) => `  - name: gcr.io/cloud-builders/git\n    args: ${args}\n${m}`);
  const json = (/** @type {string} */ snippet) => `${JSON.stringify({ steps: [{ name: 'node:24', entrypoint: 'bash', args: ['-c', snippet] }, { name: 'node:24', entrypoint: 'bash', args: ['-c', `${CALL} &&\ntrue`] }] }, null, 2)}\n`;
  const action = (/** @type {string} */ first) => `name: Gate\nruns:\n  using: composite\n  steps:\n${first}    - run: ${CALL}\n      shell: bash\n`;
  const ready = {
    '.circleci/config.yml': circle(`      - run: |\n${block(10)}\n`),
    '.github/actions/gate/action.yml': action(`    - shell: bash\n      run: |\n${block(8)}\n`),
    '.github/actions/gate/run.sh': `#!/bin/sh\nset -eu\n${laySnippet()}\n${CALL}\n`,
    '.gitlab-ci.yml': gitlab(`    - |\n${block(6)}\n`),
    'cloudbuild.yaml': build(doubled),
    'ops/cloudbuild-gate.json': json(doubled),
  };
  assert.deepEqual(hosts(ready, []), { blockers: [], ready: Object.keys(ready) });
  assert.deepEqual(callersOf(product(ready)).ready.find((r) => r.file.endsWith('.json'))?.line, lineOf(ready['ops/cloudbuild-gate.json'], CALL));

  const not = {
    '.circleci/config.yml': circle(`      - run:\n          when: on_fail\n          command: |\n${block(12)}\n`),
    '.github/actions/gate/action.yml': action(''),
    '.github/actions/gate/run.sh': `#!/bin/sh\n${CALL}\n`,
    '.gitlab-ci.yml': gitlab(`    - |\n${block(6)}\n    - cd apps\n`),
    'cloudbuild.yaml': build(laySnippet()),
    'cloudbuild-clone.yaml': cloned("['clone', 'https://example.com/a.git', '.']"),
    'cloudbuild-clone-list.yaml': cloned('\n      - clone\n      - https://example.com/a.git'),
    'cloudbuild-wait.yml': build(doubled, "    waitFor: ['-']\n"),
    'ops/cloudbuild-gate.json': json(laySnippet()),
    'ops/cloudbuild-broken.json': `{ "steps": [ ${CALL}`,
  };
  const whys = [/skipped/, /moved or cleaned/, /no lay step/, /changes folder/, /waitFor/, /outside a job's steps/];
  assert.deepEqual(hosts(not, whys), { blockers: Object.keys(not).toSorted(), ready: [] });
});

// protects: the system's own builds in the committed copy, or a file nobody committed, read as the product's (process)
test('#2759 the folder\'s own files and an untracked one are not read, and a folder git does not read is exit 2', () => {
  const root = product({ 'rational-trains/ci/cloudbuild.yaml': `steps:\n  - args: ['${CALL}']\n`, 'README.md': CALL });
  putAll(root, { [CI]: workflow(job('test', call())) });
  assert.deepEqual(callersOf(root), { blockers: [], notices: [], ready: [] });
  const none = fs.mkdtempSync(path.join(dir, 'none-'));
  const r = cli(none);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /is not read: fatal: not a git repository/);
  assert.equal(cli(root, '--what').status, 2);
  assert.match(cli(systemRoot()).stdout, /^\S+ is the system's own checkout, .*nothing is laid there\n$/);
});

// protects: the step harming a product that still holds its copy, or laying nothing beside a pin (process)
test('[2759-663a54] the step run by sh does nothing beside a committed copy, and lays beside a pin', () => {
  const home = fs.mkdtempSync(path.join(dir, 'home-'));
  const lib = fs.readdirSync(path.join(systemRoot(), 'lib')).filter((f) => f.endsWith('.mjs')).map((f) => `lib/${f}`);
  const pin = installRelease(home, RELEASE, Object.fromEntries(['train/rt.mjs', 'cloud-reviewer/lib/main.mjs', 'settings.defaults.conf', ...lib].map((rel) => [rel, own(rel)])));
  const bin = fs.mkdtempSync(path.join(dir, 'bin-'));
  const asked = path.join(bin, 'asked');
  // The release is installed already: the installer curl brings only says how it was called.
  fs.writeFileSync(path.join(bin, 'curl'), `#!/bin/sh\nwhile [ "$1" != -o ]; do shift; done\necho 'echo "$RT_VERSION $*" >> "${asked}"' > "$2"\n`, { mode: 0o755 });
  const step = (/** @type {string} */ cwd) => spawnSync('sh', ['-c', laySnippet()], { cwd, env: { ...process.env, HOME: home, PATH: `${bin}${path.delimiter}${process.env.PATH}` }, encoding: 'utf8' });

  const copy = product({ 'rational-trains/VERSION': '0.8.10\n', [COPY_FILE]: 'source a/b\n' });
  const still = step(copy);
  assert.deepEqual([still.status, still.stdout, still.stderr, fs.existsSync(asked), releaseIn(copy)], [0, '', '', false, '0.8.10']);

  const root = product(pinned(pin));
  const laid = step(root);
  assert.equal(laid.status, 0, laid.stderr);
  assert.deepEqual([fs.readFileSync(asked, 'utf8'), releaseIn(root)], [`${RELEASE} --release-only\n`, RELEASE]);
});

// protects: a kind of outside caller with no route on the page a product's people read (unit)
test('[2759-8390f3] every kind in ci/public-paths.json has a row in the page\'s table', () => {
  const section = own('docs/designs/binary-install.md').split(/^### /m).find((s) => s.startsWith('Who calls the folder from outside')) ?? '';
  const cells = section.split('\n').filter((l) => l.startsWith('| ')).map((l) => l.split('|')[2]);
  const rows = new Set(cells.flatMap((c) => [...c.matchAll(/`(\w+)`/g)].map((m) => m[1])));
  const kinds = new Set(Object.values(readBaseline()).flat());
  assert.deepEqual([...kinds].filter((k) => !rows.has(k)), []);
  assert.ok(kinds.has('ci') && kinds.has('product'));
});

// protects: a product's type check failing on the folder a pin lays (process)
test("[2759-b89cae] a product's tsc over ci/flag-context.mjs passes on a laid folder", () => {
  const home = fs.mkdtempSync(path.join(dir, 'home-'));
  const compiled = new Set(['ci/flag-context.mjs']);
  for (const rel of compiled) for (const [, spec] of own(rel).matchAll(/^(?:import|export)\b[^;]*? from '(\.[^']+)'/gm)) compiled.add(path.posix.join(path.posix.dirname(rel), spec));
  const pin = installRelease(home, RELEASE, Object.fromEntries([...compiled].map((rel) => [rel, own(rel)])));
  const options = { allowJs: true, checkJs: false, strict: true, noEmit: true, target: 'es2023', module: 'esnext', moduleResolution: 'bundler', types: [] };
  const root = product({ ...pinned(pin), 'tsconfig.json': JSON.stringify({ compilerOptions: options, include: ['src'] }), 'src/flags.test.js': "// @ts-check\nimport { deploymentRepo } from '../rational-trains/ci/flag-context.mjs';\n\nexport const seen = deploymentRepo;\n" });
  const check = () => spawnSync(process.execPath, [path.join(systemRoot(), 'node_modules/typescript/bin/tsc'), '-p', root, '--pretty', 'false', '--listFiles'], { cwd: root, encoding: 'utf8' });
  assert.match(check().stdout, /error TS2307/, 'with nothing laid the check fails');
  assert.equal(lay(root, pin, { home }).state, 'laid');
  const r = check();
  assert.equal(r.status, 0, r.stdout);
  for (const rel of compiled) assert.ok(r.stdout.includes(`/${SYSTEM_FOLDER}/${rel}\n`), rel);
});

// protects: a product told of its CI only once the move refuses, or nagged where there is nothing to do (unit)
test('#2759 the doctor names the blockers of a product with a committed copy, as a warning alone', () => {
  const check = CHECKS.filter((c) => c.id === 'pin.ci-lays');
  const row = (/** @type {Files} */ files) => runChecks({ ...defaultIo({ root: product(files) }), platform: 'linux' }, check);
  const copy = { [COPY_FILE]: 'source a/b\n', 'rational-trains/VERSION': '0.8.10\n' };
  const calls = workflow(job('test', ...Array.from({ length: 7 }, () => call())));
  const warned = row({ ...copy, [CI]: calls });
  assert.deepEqual([warned.status, warned.checks.map((c) => c.level)], [0, ['warn']]);
  assert.match(warned.checks[0].found, /ci\.yml:6, .*ci\.yml:10 and 2 more; nothing breaks/);
  assert.match(String(warned.checks[0].fix), /^node rational-trains\/ci\/pin-callers\.mjs /);
  assert.deepEqual(row({ ...copy, [CI]: workflow(job('test', layStep(), call())) }).checks.map((c) => [c.level, c.found]), [['ok', '1 calls']]);
  assert.deepEqual(row(copy).checks, []);
  assert.deepEqual(row({ ...pinned({ release: RELEASE, manifest: '0'.repeat(64), source: 'a/b' }), [CI]: calls }).checks, []);
});
