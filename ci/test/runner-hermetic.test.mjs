// Imported first: the made-up names, before the code it tests.
import { NAMES_ENV } from '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closure, main, profileOf, READERS, stage } from '../runner-hermetic.mjs';
import { DOCKERFILE, runnerTag } from '../runner-tag.mjs';
import { loadFacts } from '../../lib/product.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const ROOT = systemRoot();
const IMAGE = process.env.RT_RUNNER_IMAGE;
const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = (/** @type {string} */ prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
const which = (/** @type {string} */ tool) => (process.env.PATH ?? '').split(path.delimiter).map((d) => path.join(d, tool)).find((f) => fs.existsSync(f));

/** A PATH of node, git and bash alone, and `extra`'s tools as node scripts. @param {Record<string, string>} [extra] */
function bin(extra = {}) {
  const dir = tmp('rt-2219-bin-');
  fs.symlinkSync(process.execPath, path.join(dir, 'node'));
  for (const tool of ['git', 'bash']) fs.symlinkSync(/** @type {string} */ (which(tool)), path.join(dir, tool));
  for (const [tool, body] of Object.entries(extra)) fs.writeFileSync(path.join(dir, tool), `#!${process.execPath}\n${body}\n`, { mode: 0o755 });
  return dir;
}

/** The staged probe, a reader of it broken as before #2205 where asked. @param {'factory' | 'custom'} profile @param {{ walkReadsFolders?: boolean }} [fault] */
function staged(profile, { walkReadsFolders = false } = {}) {
  const dir = tmp('rt-2219-probe-');
  stage(dir, profile);
  if (walkReadsFolders) {
    const file = path.join(dir, 'lib/boundary.mjs');
    const fixed = 'return fs.statSync(path.join(dir, f)).isFile();';
    assert.ok(fs.readFileSync(file, 'utf8').includes(fixed), "#2205's fix is where the fault is put back");
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(fixed, 'return true;'));
  }
  return dir;
}

const check = (/** @type {string} */ dir, /** @type {string} */ pathDir, env = {}) => spawnSync(process.execPath, [path.join(dir, 'ci/runner-hermetic.mjs'), '--check', dir], { cwd: os.tmpdir(), encoding: 'utf8', env: { PATH: pathDir, HOME: tmp('rt-2219-home-'), ...env } });

// The language pack as an image's user meets it: a grammar folder others cannot read is a download, and there is no network.
const PACK = "const fs = require('fs'); const d = process.env.TREE_SITTER_LANGUAGE_PACK_CACHE_DIR; if ((fs.statSync(d).mode & 0o005) !== 0o005) { console.error(`DownloadError: Failed to create cache directory ${d}: Permission denied`); process.exit(1); }";
const grammars = (/** @type {number} */ mode) => {
  const dir = tmp('rt-2219-grammars-');
  fs.chmodSync(dir, mode);
  return { TREE_SITTER_LANGUAGE_PACK_CACHE_DIR: dir };
};

// protects: [2219-8479d1] a custom image held to tools it never installs, or a factory image that lost crapper or mutator passing
test('[2219-8479d1] a custom profile passes on Node, git and bash alone; a factory image without crapper and mutator fails', () => {
  const path_ = bin();
  const custom = check(staged('custom'), path_);
  assert.equal(custom.status, 0, custom.stderr);
  const factory = check(staged('factory'), path_);
  assert.equal(factory.status, 1);
  assert.match(factory.stderr, /^runner-hermetic: crapper fails in a factory image.*ENOENT$/m);
  assert.match(factory.stderr, /^runner-hermetic: mutator fails in a factory image.*ENOENT$/m);
  assert.equal(profileOf(loadFacts({ env: { ...process.env, ...NAMES_ENV } })), 'factory');
  assert.equal(profileOf(loadFacts({ env: { ...process.env, ...NAMES_ENV, RT_INSTALL_COMMAND: 'uv sync', RT_INSTALL_INPUTS: 'uv.lock' } })), 'factory', "the system's Dockerfile with the product's install is still the factory's");
  assert.equal(profileOf(loadFacts({ env: { ...process.env, ...NAMES_ENV, RT_INSTALL_COMMAND: 'uv sync', RT_INSTALL_INPUTS: 'uv.lock', RT_RUNNER_DOCKERFILE: 'ci/runner.Dockerfile' } })), 'custom');
});

// protects: [2219-cd00d1] a check blind to either of #2205's faults: the walk that lists a linked node_modules, the root-only grammars
test("[2219-cd00d1] the check fails on each of #2205's faults alone, and passes with both fixes", () => {
  const tools = bin({ crapper: PACK, mutator: PACK });
  const fixed = check(staged('factory'), tools, grammars(0o755));
  assert.equal(fixed.status, 0, fixed.stderr);
  const rootOnly = check(staged('factory'), tools, grammars(0o700));
  assert.equal(rootOnly.status, 1);
  assert.deepEqual(rootOnly.stderr.trim().split('\n').map((l) => l.split(':')[1].trim().split(' ')[0]), ['crapper', 'mutator']);
  assert.match(rootOnly.stderr, /Permission denied/);
  const walk = check(staged('factory', { walkReadsFolders: true }), tools, grammars(0o755));
  assert.equal(walk.status, 1);
  assert.deepEqual(walk.stderr.trim().split('\n'), ["runner-hermetic: the tree's walk without .git lists what is no file: node_modules", "runner-hermetic: the tree's walk with .git lists what is no file: node_modules"]);
});

// protects: a probe staged under umask 027 or 077 that the image's user 12345 cannot read, failing a sound image
test('[2475-a52ee4] stage() under umask 077 leaves every staged folder 0755 and every file 0644', () => {
  const dir = tmp('rt-2475-probe-');
  const was = process.umask(0o077);
  try {
    stage(dir, 'factory');
  } finally {
    process.umask(was);
  }
  const modes = (/** @type {boolean} */ folders) => [...new Set(fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isDirectory() === folders).map((e) => (fs.statSync(path.join(e.parentPath, e.name)).mode & 0o777).toString(8)))];
  assert.deepEqual([(fs.statSync(dir).mode & 0o777).toString(8), modes(true), modes(false)], ['755', ['755'], ['644']]);
});

/** @param {import('node:test').TestContext} t @param {string[]} argv @param {string} [PATH] */
function inProcess(t, argv, PATH) {
  const [lines, was, cwd] = [/** @type {string[]} */ ([]), process.env.PATH, process.cwd()];
  t.mock.method(console, 'log', (/** @type {string} */ l) => lines.push(l));
  t.mock.method(console, 'error', (/** @type {string} */ l) => lines.push(l));
  process.chdir(ROOT);
  if (PATH !== undefined) process.env.PATH = PATH;
  try {
    return { status: main(argv), lines };
  } finally {
    process.env.PATH = was;
    process.chdir(cwd);
    t.mock.restoreAll();
  }
}
const heads = (/** @type {string[]} */ lines) => lines.map((l) => l.replace(/^runner-hermetic: /, '').split(':')[0]);

// protects: [2468-e4348a] the probe's own run, read in-process so its coverage counts: staging, each failure named, the usage
test('[2468-e4348a] main stages the probe, passes a sound custom image, names each missing tool and walk, and refuses a bare call', (t) => {
  const dir = tmp('rt-2468-probe-');
  assert.equal(inProcess(t, ['--stage', dir]).status, 0);
  assert.deepEqual(fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name))).sort(), [...closure(READERS), 'profile'].sort());
  assert.equal(fs.readFileSync(path.join(dir, 'profile'), 'utf8'), 'factory\n');

  fs.writeFileSync(path.join(dir, 'profile'), 'custom\n');
  const sound = inProcess(t, ['--check', dir]);
  assert.equal(sound.status, 0, sound.lines.join('\n'));
  assert.match(sound.lines.join('\n'), /^runner-hermetic: the image runs as uid \d+ offline/);

  fs.writeFileSync(path.join(dir, 'profile'), 'factory\n');
  const toolless = inProcess(t, ['--check', dir], bin());
  assert.equal(toolless.status, 1);
  assert.deepEqual(heads(toolless.lines), ['crapper fails in a factory image, as this user with no network', 'mutator fails in a factory image, as this user with no network']);

  const bare = inProcess(t, ['--check', dir], tmp('rt-2468-empty-'));
  assert.equal(bare.status, 1);
  assert.deepEqual(heads(bare.lines), ['git does not run', 'bash does not run', 'crapper fails in a factory image, as this user with no network', 'mutator fails in a factory image, as this user with no network', "the tree's walk without .git", 'git init with .git']);
  assert.ok(bare.lines.every((l) => /ENOENT/.test(l)), bare.lines.join('\n'));

  for (const argv of [[], ['--check'], ['--stage'], ['--probe', dir]]) assert.deepEqual(inProcess(t, argv), { status: 2, lines: ['usage: node ci/runner-hermetic.mjs --stage <dir> | --check <dir>'] });
});

const docker = (/** @type {string[]} */ args) => spawnSync('docker', args, { encoding: 'utf8', timeout: 10 * 60_000 });
const inImage = (/** @type {string} */ image, /** @type {string} */ dir) => docker(['run', '--rm', '--user', '12345:12345', '--network', 'none', '--entrypoint', 'node', '-v', `${dir}:/probe:ro`, image, '/probe/ci/runner-hermetic.mjs', '--check', '/probe']);

// protects: [2219-cd00d1] the same proof in the real image: #2205's image passes, its grammars made root-only or its walk broken fails
test('[2219-cd00d1] the built runner image passes as uid 12345 offline, and fails with root-only grammars or the old walk', { skip: IMAGE ? false : 'needs RT_RUNNER_IMAGE, a built runner image, and docker (the runner-image workflow sets it)', timeout: 20 * 60_000 }, () => {
  const image = /** @type {string} */ (IMAGE);
  const ok = inImage(image, staged('factory'));
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(inImage(image, staged('factory', { walkReadsFolders: true })).stderr, /the tree's walk with \.git lists what is no file: node_modules/);
  const [box, broken] = [`rt-2219-${process.pid}`, `rt-2219-root-only:${process.pid}`];
  try {
    assert.equal(docker(['run', '--name', box, '--user', '0', '--entrypoint', 'chmod', image, '-R', 'go-rwx', '/opt/unclebob/grammars']).status, 0);
    assert.equal(docker(['commit', box, broken]).status, 0);
    const rootOnly = inImage(broken, staged('factory'));
    assert.equal(rootOnly.status, 1);
    assert.match(rootOnly.stderr, /^runner-hermetic: crapper fails in a factory image/m);
  } finally {
    docker(['rm', '-f', box]);
    docker(['rmi', '-f', broken]);
  }
});

// protects: [2219-deefa1] the probe built into the image or its tag, or missing from the context the build runs it from
test('[2219-deefa1] ensure_runner submits the probe and the readers beside the manifests, and the tag reads none of it', () => {
  const box = tmp('rt-2219-runner-');
  const put = (/** @type {string} */ rel, /** @type {string} */ text, mode = 0o644) => {
    fs.mkdirSync(path.dirname(path.join(box, rel)), { recursive: true });
    fs.writeFileSync(path.join(box, rel), text, { mode });
  };
  for (const rel of ['ci/lib.sh', 'ci/image-pins.mjs', 'ci/cloudbuild-runner.yaml', 'ci/runner-build.sh']) put(rel, fs.readFileSync(path.join(ROOT, rel), 'utf8'));
  put('lib/settings.mjs', "console.log('none');\n");
  put('ci/runner-tag.mjs', "import fs from 'node:fs';\nconst a = process.argv;\nif (a.includes('--stage')) { fs.mkdirSync(a[a.indexOf('--stage') + 1], { recursive: true }); fs.writeFileSync(a[a.indexOf('--stage') + 1] + '/package.json', '{}'); fs.writeFileSync(a[a.indexOf('--dockerfile') + 1], 'FROM x\\nCOPY manifests/ ./\\n'); }\nconsole.log('0123456789abcdef');\n");
  put('ci/runner-hermetic.mjs', `import { spawnSync } from 'node:child_process';\nprocess.exitCode = spawnSync(process.execPath, [${JSON.stringify(path.join(ROOT, 'ci/runner-hermetic.mjs'))}, ...process.argv.slice(2)], { stdio: 'inherit' }).status;\n`);
  put('lib/config.mjs', "import fs from 'node:fs';\nprocess.stdout.write(fs.readFileSync(process.argv[3]));\n");
  put('lib/gcloud.mjs', '');
  put('bin/gcloud', `#!/usr/bin/env bash\necho "$*" >> "${box}/gcloud.log"\ncase "$*" in *"builds submit"*) cp -R "$4" "${box}/submitted" ;; *describe*) [ -d "${box}/submitted" ] || exit 1; printf 'sha256:%s\\n' "$(printf 'c%.0s' {1..64})" ;; esac\n`, 0o755);
  const run = spawnSync('bash', ['-c', '. ci/lib.sh && ensure_runner "$0"', tmp('rt-2219-tmp-')], { cwd: box, encoding: 'utf8', env: { PATH: `${box}/bin:${process.env.PATH}`, HOME: box, RUNNER: 'eu-docker.pkg.dev/p/r/app-test-runner', PROJECT: 'p', ...NAMES_ENV } });
  assert.equal(run.status, 0, run.stderr);
  assert.match(fs.readFileSync(path.join(box, 'gcloud.log'), 'utf8'), /builds submit .* --substitutions _IMAGE=eu-docker\.pkg\.dev\/p\/r\/app-test-runner:0123456789abcdef /);
  const sent = path.join(box, 'submitted');
  assert.deepEqual(fs.readdirSync(sent).sort(), ['Dockerfile', 'manifests', 'probe', 'runner-build.sh']);
  assert.deepEqual(fs.readdirSync(path.join(sent, 'manifests')), ['package.json']);
  assert.equal(fs.readFileSync(path.join(sent, 'probe/profile'), 'utf8'), 'factory\n');
  const probe = closure(READERS);
  for (const rel of ['ci/runner-hermetic.mjs', 'lib/boundary.mjs']) assert.ok(probe.includes(rel) && fs.existsSync(path.join(sent, 'probe', rel)), rel);

  const tag = runnerTag({ root: ROOT, env: { ...process.env, ...NAMES_ENV } });
  assert.deepEqual([...tag.staged, ...tag.hashed].filter((rel) => probe.includes(rel)), []);
  assert.deepEqual(tag.dockerfile.split('\n').filter((l) => /^(?:COPY|ADD)\b/.test(l)), ['COPY manifests/ ./'], `${DOCKERFILE} builds from the manifests alone`);
});

// protects: [2219-84edc7] an image pushed without the probe's run, or the run as root or with network
test('[2219-84edc7] the Cloud Build config runs the probe after the build, as uid 12345 with no network', () => {
  const config = fs.readFileSync(path.join(ROOT, 'ci/cloudbuild-runner.yaml'), 'utf8');
  assert.match(config, /^ {4}args: \['run', '--privileged', '--rm', 'tonistiigi\/binfmt:[^']+', '--install', 'arm64,amd64'\]\n(?: {2}#.*\n)+ {2}- name: \S+\n {4}entrypoint: bash\n {4}args: \['runner-build\.sh', '\$\{_IMAGE\}', '\.'\]$/m);
  assert.doesNotMatch(config, /^images:/m, '#2231: the script writes the tag, after the probe, never Cloud Build before it');
  const script = fs.readFileSync(path.join(ROOT, 'ci/runner-build.sh'), 'utf8');
  const step = (/** @type {string} */ text) => script.indexOf(text);
  const order = ['docker buildx build', 'docker image rm "$repo@$digest"', 'docker pull -q --platform "$platform" "$repo@$digest"', 'docker create --platform "$platform" --network none --user 12345:12345 --entrypoint node "$local_id" /probe/ci/runner-hermetic.mjs --check /probe', 'docker cp "$context/probe" "$id:/probe"', 'docker start -a "$id"', 'docker buildx imagetools create'];
  assert.ok(order.every((text, i) => step(text) > (i ? step(order[i - 1]) : 0)), order.map(step).join(' '));
});

// protects: [2219-84edc7] the workflow's image pushed without the probe's run, or the run as root or with network
test('[2219-84edc7] the runner-image workflow runs the probe after the build, as uid 12345 with no network', { skip: !fs.existsSync(path.join(ROOT, '.github/workflows')) && 'skip: no .github/workflows, which the published tree leaves out (#2200)' }, () => {
  const flow = fs.readFileSync(path.join(ROOT, '.github/workflows/runner-image.yml'), 'utf8');
  assert.match(flow, /^permissions:\n {2}contents: read$/m);
  assert.match(flow, /^ {6}- ci\/test-runner\.Dockerfile$/m);
  const at = (/** @type {string} */ text) => flow.indexOf(text);
  assert.ok(at('runner-tag.mjs --stage') < at('runner-hermetic.mjs --stage') && at('runner-hermetic.mjs --stage') < at('docker build'));
  assert.ok(at('docker build') < at('docker run --rm --user 12345:12345 --network none --entrypoint node'));
});
