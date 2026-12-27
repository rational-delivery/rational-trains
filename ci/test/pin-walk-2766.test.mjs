// @ts-check
// A pinned product walked whole (#2766): a committed copy, the pin commit a person writes, ticks by the schedule's own line, a car
// through the gate and the release queue, the next release, one whose smoke fails, and the copy again. What it does not run:
// - GitHub and nodejs.org: gh and curl are stand-ins over local folders and repositories, and Node's archive is this test's own Node;
// - Cloud Build: the car's test run is the one of a machine with no Google Cloud project;
// - a service manager, cron and tmux: the schedule is a file, and sh runs its line in cron's environment;
// - a model: the car's review is a rounds file with a pass, and with the journal off the queue asks for no other evidence;
// - 0.8.12's rt upgrade --pin: the pin commit and the way back are written here as a person would write them.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { contentsOf, difference, LAID_MANIFEST, laidCheck, sha256 } from '../../lib/laid.mjs';
import { IGNORE_LINE, PIN_FILE, pinText, readPin } from '../../lib/pin.mjs';
import { COPY_FILE, PUBLIC_SOURCE, releasesDir, SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { nameNode, nodeArchive, toolsWithoutNode } from './fixtures/node-archive.mjs';
import { filesOf, put } from './fixtures/pinned-product.mjs';
import { migrated, N, N1, SOURCE, world } from './fixtures/seamless/world.mjs';

const LIMIT_MS = 10 * 60_000;
const LINUX = { skip: process.platform !== 'linux' && 'the schedule is a crontab stand-in, and macOS installs a LaunchAgent' };
/** Its gate.sh does not parse, which the smoke alone reads. */
const BAD = '0.9.2';
/** It moves a worktree and lays nothing in it, and its test bundle holds no release. */
const HOLLOW = '0.9.3';
const OWNER = 'example-owner';
const [TRAIN, CAR] = [7, 9];
const TRAIN_BRANCH = 'train/0.1.0';
const FAKES = fileURLToPath(new URL('fixtures/seamless/fakes.mjs', import.meta.url));
const BLANK = fileURLToPath(new URL('fixtures/blank-product', import.meta.url));

const read = (/** @type {string} */ file) => fs.readFileSync(file, 'utf8');

/** @param {string} root @param {string} rel @param {string} what @param {string} by */
function instead(root, rel, what, by) {
  const text = read(path.join(root, rel));
  assert.ok(text.includes(what), `${rel} has no ${what}`);
  put(root, { [rel]: text.replace(what, by) });
}

// Each release's tree is the one before it, changed: HOLLOW puts BAD's gate.sh right.
let archiveSum = '';
const w = world({
  versions: [N, N1, BAD, HOLLOW],
  each: (at, version) => {
    archiveSum ||= nodeArchive(path.join(path.dirname(at), 'hub/nodejs.org/dist'));
    nameNode(at, archiveSum);
    if (version === BAD) instead(at, 'train/gate.sh', 'set -u\n', 'set -u\nif\n');
    if (version !== HOLLOW) return;
    instead(at, 'train/gate.sh', 'set -u\nif\n', 'set -u\n');
    instead(at, 'lib/lay-worktree.mjs', '    move(sha, toPin);\n    layWorktree(dir, o);\n', '    move(sha, toPin);\n');
    instead(at, 'ci/pack-release.mjs', "if (here?.kind !== 'pin') return [];", 'return [];');
  },
});
after(() => fs.rmSync(w.dir, { recursive: true, force: true, maxRetries: 5 }));

fs.mkdirSync(path.dirname(path.join(w.hub, PUBLIC_SOURCE)));
for (const what of ['git', 'releases']) fs.renameSync(path.join(w.hub, `${SOURCE}.${what}`), path.join(w.hub, `${PUBLIC_SOURCE}.${what}`));
const PUBLISHED = path.join(w.hub, `${PUBLIC_SOURCE}.releases`);

const home = path.join(w.dir, 'person');
const code = (/** @type {string} */ name) => path.join(home, 'code', name);
const bin = path.join(home, '.local/bin');
const tools = path.join(w.dir, 'tools');
const CRONTAB = path.join(w.dir, 'crontab');
const LAUNCHER = path.join(bin, 'rt');

/** First on every PATH the system builds, dispatch.sh's own included: none reaches an account, a service manager or the network. */
const OWN = {
  gh: `if [ "$1 $2" = 'auth status' ]; then echo "  ✓ Logged in to github.com account t (keyring)"; echo "  - Token scopes: 'project', 'repo'"; exit; fi\nexec '${process.execPath}' '${FAKES}' gh "$@"`,
  claude: `case "$1 $2" in '--version '*) echo '2.1.333 (Claude Code)'; exit ;; 'auth status') echo '{"loggedIn":true,"authMethod":"claude.ai"}'; exit ;; esac\nexec '${process.execPath}' '${FAKES}' claude "$@"`,
  tmux: `[ "$1" = -V ] && { echo 'tmux 3.4'; exit; }\necho 'no server running' >&2\nexit 1`,
  crontab: `if [ "$1" = - ]; then exec cat >'${CRONTAB}'; fi\n[ -f '${CRONTAB}' ] || { echo 'no crontab for t' >&2; exit 1; }\nexec cat '${CRONTAB}'`,
  curl: `out='' url=''
while [ $# -gt 0 ]; do case $1 in -o) out=$2; shift ;; https://*) url=\${1#https://} ;; esac; shift; done
case $url in
  github.com/${PUBLIC_SOURCE}/releases/latest) printf 'https://github.com/${PUBLIC_SOURCE}/releases/tag/v${N}'; exit ;;
  github.com/${PUBLIC_SOURCE}/releases/latest/download/*) from='${PUBLISHED}/v${N}'/\${url##*/} ;;
  github.com/${PUBLIC_SOURCE}/releases/download/*) from='${PUBLISHED}'/\${url#*/download/} ;;
  *) from='${w.hub}'/$url ;;
esac
[ -f "$from" ] || { echo "curl: (22) 404: $url" >&2; exit 22; }
if [ -n "$out" ]; then exec cp "$from" "$out"; fi
exec cat "$from"`,
  ...Object.fromEntries(['gcloud', 'bq', 'systemctl', 'systemd-run', 'loginctl', 'launchctl', 'codex', 'gemini', 'docker', 'podman'].map((tool) => [tool, `echo '${tool}: not here' >&2\nexit 1`])),
};

const env = {
  HOME: home,
  PATH: [bin, path.join(home, '.local/share/rational-trains/node/bin'), tools].join(':'),
  TMPDIR: path.join(w.dir, 'tmp'),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: path.join(w.dir, 'gitconfig'),
  SEAMLESS_HUB: w.hub,
  DISPATCH_CRONTAB: path.join(bin, 'crontab'),
  // refuseRealHome's guard, on in every child.
  NODE_TEST_CONTEXT: 'child',
  RT_TEST_HEALTH_RETRY_MS: '0',
  // A gate that reads a high load stops this machine's Chromium.
  GATE_LOADAVG: '0.5 0.5 0.5',
};

/** `words` in `env` alone, as `env -i` would start them. @param {string[]} words @param {{ cwd?: string, more?: Record<string, string> }} [o] */
async function run(words, { cwd = home, more = {} } = {}) {
  const child = spawn('/usr/bin/env', ['-i', ...Object.entries({ ...env, ...more }).map(([k, v]) => `${k}=${v}`), ...words], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  let text = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => (text += d));
  const [exit] = await once(child, 'close', { signal: AbortSignal.timeout(LIMIT_MS) });
  return { exit, text };
}
/** @param {string[]} words @param {Parameters<typeof run>[1]} [o] */
async function passes(words, o) {
  const r = await run(words, o);
  assert.equal(r.exit, 0, `${words.join(' ')}\n${r.text}`);
  return r.text;
}
const git = async (/** @type {string} */ at, /** @type {string[]} */ ...args) => (await passes(['git', '-C', at, ...args])).trim();
/** @param {string} at @param {string} message @param {string} [branch] */
async function push(at, message, branch = 'main') {
  await git(at, 'add', '-A');
  await git(at, 'commit', '-qm', message);
  await git(at, 'push', '-q', 'origin', `HEAD:${branch}`);
}

put(bin, Object.fromEntries(Object.entries(OWN).map(([tool, text]) => [tool, `#!/bin/sh\n${text}\n`])), 0o755);
toolsWithoutNode(tools, Object.keys(OWN));
fs.mkdirSync(env.TMPDIR);

const dispatcher = (/** @type {string} */ name) => code(`rt-dispatcher-${name}`);
const releaseOf = (/** @type {string} */ at) => read(path.join(at, SYSTEM_FOLDER, 'VERSION')).trim();
/** A deployment's line in the schedule, whole. @param {string} name */
const lineOf = (name) => read(CRONTAB).split('\n').find((l) => l.endsWith(`, deployment ${name}`)) ?? '';
/** Every file under `dirs` but .git's → its sha256. @param {string[]} dirs */
const bytesOf = (...dirs) => Object.fromEntries(dirs.flatMap((at) => filesOf(at).map((rel) => [path.join(at, rel), sha256(fs.readFileSync(path.join(at, rel)))])));

/** A deployment's line as cron starts it, passed, and what it wrote. @param {string} name */
async function tick(name) {
  const log = path.join(home, `.claude/logs/dispatcher-${name}.cron.log`);
  const was = fs.existsSync(log) ? read(log).length : 0;
  const { exit } = await run(['sh', '-c', lineOf(name).replace(/^(?:\S+ ){5}/, '')], { more: { PATH: '/usr/bin:/bin' } });
  const said = read(log).slice(was);
  assert.deepEqual([exit, /\| (?:FAILED|refused|skipped)/.test(said)], [0, false], said);
  return said;
}

const OWN_IGNORE = 'node_modules/\n';
const SEEN = path.join(w.dir, 'bundles.log');
/** The product's suite: the release its bundle holds, file by file against the pin. */
const SUITE = `import fs from 'node:fs';
import { laidCheck } from './rational-trains/lib/laid.mjs';
import { readPin } from './rational-trains/lib/pin.mjs';
const { state, manifest } = laidCheck('.', readPin('.'));
fs.appendFileSync(${JSON.stringify(SEEN)}, \`\${manifest?.version} \${state}\\n\`);
`;
const CONF = `RT_VERSION_FILE=none
RT_NOTES_GENERATE=none
RT_AUTOPILOT_DECIDED=full 2026-12-01
RT_PREVIEW_PROJECT=none
RT_STATIC_BASELINES=none
RT_APP_ENV_SECRET=none
RT_SYSTEM_LANES=skip
RT_TEST_ONE=none
RT_TEST_COMMAND=cmd:node suite.mjs
RT_TEST_REPORT=none
`;

const remote = (/** @type {string} */ name) => `https://github.com/${OWNER}/${name}.git`;
/** @param {string} at @param {string} version */
const copyAt = (at, version) => passes(['node', path.join(releasesDir(home), N, SYSTEM_FOLDER, 'ci/copy-refresh.mjs'), '--root', at, '--to', `v${version}`, '--source', PUBLIC_SOURCE]);

/** A product with a committed copy, as its merged setup leaves it, and its dispatcher on the schedule. @param {string} name @param {string} version */
async function deploy(name, version) {
  const at = code(name);
  await passes(['git', 'init', '-q', '--bare', '-b', 'main', path.join(w.hub, OWNER, `${name}.git`)]);
  await passes(['git', 'clone', '-q', remote(name), at]);
  await git(at, 'switch', '-q', '-C', 'main');
  fs.cpSync(BLANK, at, { recursive: true });
  fs.appendFileSync(path.join(at, 'rational-trains.product.conf'), CONF);
  put(at, { '.gitignore': OWN_IGNORE, 'suite.mjs': SUITE, 'rational-trains.env': `${migrated(name)}RT_DEPLOYMENT=${name}\nRT_RELEASE_FETCH=off\n` });
  await copyAt(at, version);
  await push(at, 'the product');
  await passes([path.join(at, SYSTEM_FOLDER, 'train/dispatch.sh'), '--install'], { cwd: at });
}

const digestOf = (/** @type {string} */ version) => sha256(fs.readFileSync(path.join(PUBLISHED, `v${version}`, 'manifest.json')));
/** @param {string} at @param {string} version */
async function movePin(at, version) {
  put(at, { [PIN_FILE]: pinText({ release: version, manifest: digestOf(version), source: PUBLIC_SOURCE }) });
  await push(at, `the pin: ${version}`);
}
/** The pin commit, by a person in a clone of their own. @param {string} name @param {string} version @param {string} [ignore] */
async function pinned(name, version, ignore = `${IGNORE_LINE}\n`) {
  const desk = code(`${name}-desk`);
  await passes(['git', 'clone', '-q', remote(name), desk]);
  await git(desk, 'rm', '-rq', SYSTEM_FOLDER, COPY_FILE);
  put(desk, { '.gitignore': `${OWN_IGNORE}${ignore}` });
  await movePin(desk, version);
  return desk;
}

const untouched = () => ({ line: lineOf('blog'), files: bytesOf(code('blog'), dispatcher('blog')) });
/** @type {ReturnType<typeof untouched> | undefined} */
let blog;

/** What holds after every stage, of the machine and of these checkouts. @param {string[]} checkouts */
async function sound(...checkouts) {
  for (const at of checkouts) {
    assert.match(await passes(['node', path.join(at, SYSTEM_FOLDER, 'ci/copy-integrity.mjs'), '--check', '--root', at]), /^copy integrity: ok, /);
    assert.equal(await git(at, 'status', '--porcelain'), '', at);
    const pin = readPin(at);
    if (pin) assert.equal(laidCheck(at, pin).state, 'ok', at);
    else assert.ok(!fs.existsSync(path.join(at, LAID_MANIFEST)), `${at} holds a laid file`);
  }
  for (const version of fs.readdirSync(releasesDir(home))) {
    const at = path.join(releasesDir(home), version);
    const manifest = fs.readFileSync(path.join(at, 'manifest.json'));
    assert.equal(sha256(manifest), digestOf(version));
    assert.deepEqual(difference(JSON.parse(String(manifest)).files, contentsOf(at)), { changed: [], added: [], missing: [] }, version);
  }
  if (blog) assert.deepEqual(untouched(), blog);
}

/** One tick takes main's commit: its release, the schedule's command for it, and what holds after every stage. @param {string} name @param {string} release @param {boolean} pin */
async function activates(name, release, pin) {
  const wt = dispatcher(name);
  const said = await tick(name);
  assert.match(said, new RegExp(`^activation: ${release} .* activated, from `, 'm'), said);
  await sound(wt);
  assert.deepEqual([releaseOf(wt), readPin(wt)?.release], [release, pin ? release : undefined]);
  assert.equal(await git(wt, 'rev-parse', 'HEAD'), await git(wt, 'rev-parse', 'origin/main'));
  const command = pin ? `${LAUNCHER} tick --checkout ${wt}` : `${wt}/${SYSTEM_FOLDER}/train/dispatch.sh --tick`;
  assert.ok(lineOf(name).includes(` ${command} >> `), lineOf(name));
  assert.ok(!fs.existsSync(`${wt}.laid`), 'the folder the move set aside');
}

const BODIES = { [TRAIN]: '**Version:** 0.1.0\n\n## Before the start\n\n- [x] **Authority** given\n', [CAR]: '## What\n\nA greeting.\n' };
/** The gate of the lane's own release, its usage, load and issues stood in. @param {string} lane */
async function gate(lane) {
  put(w.dir, { 'gate.json': JSON.stringify({ bodies: BODIES, cars: { [TRAIN]: [{ number: CAR, status: 'Todo' }] }, config: null }) });
  const more = { GATE_NO_BOARD: '1', GATE_LEFT_PCT: '50', GATE_WEEKLY_LEFT_PCT: '50', GATE_SETTINGS_STAND_IN: path.join(w.dir, 'gate.json'), GATE_RUNS_FILE: path.join(w.dir, 'gate.jsonl'), GATE_ADMIT_DIR: path.join(w.dir, 'admitted') };
  const said = await passes(['bash', path.join(lane, SYSTEM_FOLDER, 'train/gate.sh'), '--train', String(TRAIN), '--car', String(CAR)], { cwd: lane, more });
  assert.match(said, /^GATE: GO$/m);
  return said;
}

/** The car's commit, pull request and review, then the release queue. @param {string} lane */
async function throughQueue(lane) {
  const branch = `feat/${CAR}-greeting`;
  put(lane, { 'greeting.txt': 'hello\n', [`changelog.d/${CAR}.md`]: `- **A greeting** (#${CAR}).\n` });
  await push(lane, `A greeting (#${CAR})`, branch);
  const at = { cwd: lane, more: { RT_QUALITY_OFF: '1' } };
  const url = await passes(['gh', 'pr', 'create', '--repo', `${OWNER}/shop`, '--base', TRAIN_BRANCH, '--head', branch, '--title', `A greeting (#${CAR})`, '--body', `Closes #${CAR}`], at);
  const pr = String(/\/pull\/(\d+)$/m.exec(url)?.[1]);
  const reviews = (await passes(['node', '--input-type=module', '-e', "console.log((await import('./rational-trains/lib/reviewers.mjs')).reviewsDir())"], at)).trim();
  put(reviews, { [`rounds-${pr}.json`]: JSON.stringify([{ round: 1, head: await git(lane, 'rev-parse', 'HEAD'), sonnet: { ran: true, gate: 'PASS: no findings' }, findings: [] }]) });
  put(w.hub, { 'issues.json': JSON.stringify(BODIES) });
  return passes(['node', path.join(SYSTEM_FOLDER, 'train/release-queue.mjs'), '--pr', pr, '--train', String(TRAIN), '--target', TRAIN_BRANCH], at);
}

// protects: each part of the pin green alone while a product cannot go from one stage to the next (end to end)
test('[2766-2ece54] from the committed copy to the pin, a tick, a car through the queue, the next release, and back to the copy', LINUX, async (t) => {
  const [shop, wt, lane] = [code('shop'), dispatcher('shop'), code('shop-lane')];
  await passes(['sh', path.join(PUBLISHED, `v${N}`, 'install.sh')], { more: { RT_VERSION: N } });
  for (const name of ['shop', 'blog']) {
    await deploy(name, N);
    await tick(name);
  }
  blog = untouched();
  await sound(wt, shop);

  const desk = await pinned('shop', N);
  await git(shop, 'pull', '-q');
  await activates('shop', N, true);
  await tick('shop');
  await passes([LAUNCHER, 'lay'], { cwd: desk });
  await sound(wt, shop, desk);

  // protects: a dispatcher that stops for good once its laid folder is gone, as git clean takes it (end to end)
  await t.test("[2766-feb6f1] with the laid folder deleted from the dispatcher's worktree, the next tick lays it and runs", async () => {
    fs.rmSync(path.join(wt, SYSTEM_FOLDER), { recursive: true });
    assert.match(await tick('shop'), /\| idle: no ready train \|/);
    await sound(wt);
  });

  await git(desk, 'push', '-q', 'origin', `HEAD:refs/heads/${TRAIN_BRANCH}`);
  await git(shop, 'fetch', '-q', 'origin');
  await git(shop, 'worktree', 'add', '-q', '-b', `feat/${CAR}-greeting`, lane, `origin/${TRAIN_BRANCH}`);
  await passes([LAUNCHER, 'lay', '--root', lane]);
  assert.match(await gate(lane), new RegExp(`admitted on the pin ${N} `));
  const queue = await throughQueue(lane);
  await git(shop, 'fetch', '-q', 'origin');
  assert.equal(await git(shop, 'show', `origin/${TRAIN_BRANCH}:greeting.txt`), 'hello', queue);
  assert.equal(read(SEEN), `${N} ok\n`, queue);
  await sound(wt, shop, lane);

  // protects: a running train moved to another release by the dispatcher's own update (end to end)
  await t.test("[2766-f505ec] a train's worktree keeps its release while the dispatcher runs the next", async () => {
    await movePin(desk, N1);
    await activates('shop', N1, true);
    await sound(lane);
    assert.match(await passes([LAUNCHER, 'version'], { cwd: lane }), new RegExp(`^release +${N} \\(this checkout's pin\\) `, 'm'));
    await gate(lane);
  });

  // protects: a release that does not start taking the dispatcher, its schedule or its machine files with it (end to end)
  await t.test('[2766-adebf0] a pinned release that fails its smoke changes nothing that runs', async () => {
    const running = async () => ({ line: lineOf('shop'), head: await git(wt, 'rev-parse', 'HEAD'), files: bytesOf(wt, path.join(home, '.local/lib/rt-train'), path.join(home, '.rational-trains/session-hook')) });
    const before = await running();
    await movePin(desk, BAD);
    const said = await tick('shop');
    assert.match(said, /^activation: FAILED at the smoke .*gate\.sh parses.* stays installed$/m);
    assert.match(said, /\| idle: no ready train \|/);
    assert.deepEqual(await running(), before);
    await sound(wt, lane);
  });

  fs.rmSync(path.join(desk, SYSTEM_FOLDER), { recursive: true, force: true });
  fs.rmSync(path.join(desk, PIN_FILE));
  put(desk, { '.gitignore': OWN_IGNORE });
  await copyAt(desk, N1);
  await push(desk, `the copy again: ${N1}`);
  await activates('shop', N1, false);
  assert.match(await tick('shop'), /\| idle: no ready train \|/);
  await sound(wt, desk, lane);

  // protects: one product's move to a pin reaching another on the same machine (end to end)
  await t.test('[2766-b86cbc] the product with a committed copy in the same home is byte for byte what it was, its schedule line included', async () => {
    assert.match(await tick('blog'), /\| idle: no ready train \|/);
    assert.deepEqual(untouched(), blog);
  });
});

// protects: the walk green over a release that lays nothing where it moves, a pin beside a folder git would commit, or a bundle with no release (end to end)
test("[2766-48788e] the walk fails without the lay after the activation, the ignore line or the bundle's release", LINUX, async () => {
  await deploy('tram', HOLLOW);
  const desk = await pinned('tram', HOLLOW, '');
  await assert.rejects(activates('tram', HOLLOW, true), /git does not ignore rational-trains\//);

  put(desk, { '.gitignore': `${OWN_IGNORE}${IGNORE_LINE}\n` });
  await push(desk, 'the ignore line');
  await assert.rejects(activates('tram', HOLLOW, true), /^activation: FAILED at the machine step .* stays installed$/m);

  await passes([LAUNCHER, 'lay'], { cwd: desk });
  const bundle = await run(['bash', path.join(SYSTEM_FOLDER, 'ci/cloud-test.sh')], { cwd: desk });
  assert.notEqual(bundle.exit, 0, bundle.text);
  assert.match(bundle.text, /rational-trains\/ci\/run-tests\.sh: No such file or directory/);
});
