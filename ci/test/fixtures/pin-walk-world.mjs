// @ts-check
// The machine that the walks of a pinned product share (#2766, #2831): a person's home with stand-ins for what reaches an account, a
// service manager or the network, releases of this very system published in a folder, products deployed from it, the schedule's own
// line, a car's way through the gate and the queue, and what holds of a checkout and of the machine after every stage.
import { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { contentsOf, difference, LAID_MANIFEST, laidCheck, sha256 } from '../../../lib/laid.mjs';
import { PIN_FILE, pinText, readPin } from '../../../lib/pin.mjs';
import { superviseGroup, tiedTo } from '../../../lib/supervise.mjs';
import { PUBLIC_SOURCE, releasesDir, SYSTEM_FOLDER } from '../../../lib/system-root.mjs';
import { buildArtifact } from '../../../train/release-artifact.mjs';
import { nameNode, NODE, nodeArchive, toolsWithoutNode } from './node-archive.mjs';
import { filesOf, put } from './pinned-product.mjs';
import { migrated, SOURCE, world } from './seamless/world.mjs';
import { stubbedPath } from './stubs.mjs';

export const LINUX = { skip: process.platform !== 'linux' && 'the schedule is a crontab stand-in, and macOS installs a LaunchAgent' };
export const OWN_IGNORE = 'node_modules/\n';
const LIMIT_MS = 10 * 60_000;
const OWNER = 'example-owner';
export const [TRAIN, CAR] = [7, 9];
export const TRAIN_BRANCH = 'train/0.1.0';
const FAKES = fileURLToPath(new URL('seamless/fakes.mjs', import.meta.url));
const BLANK = fileURLToPath(new URL('blank-product', import.meta.url));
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

/** @param {string} file */
export const read = (file) => fs.readFileSync(file, 'utf8');

/** @param {string} root @param {string} rel @param {string} what @param {string} by */
export function instead(root, rel, what, by) {
  const text = read(path.join(root, rel));
  assert.ok(text.includes(what), `${rel} has no ${what}`);
  put(root, { [rel]: text.replace(what, by) });
}

/** A release whose gate.sh does not parse, which the smoke alone reads. @param {string} at its tree */
export const failsItsSmoke = (at) => instead(at, 'train/gate.sh', 'set -u\n', 'set -u\nif\n');

/** A release's tree, as `unpack` lays it and no more, tagged as the commit before the first of the repository `at`. @param {string} at @param {{ version: string, unpack: (at: string) => string }} o @returns {string} the Node it names */
function commitBefore(at, { version, unpack }) {
  const own = unpack(path.join(path.dirname(at), `before-${version}`));
  const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'pipe', timeout: LIMIT_MS });
  git(own, 'init', '-q', '-b', 'main');
  git(own, 'add', '-A', '-f');
  git(own, 'commit', '-qm', version);
  git(own, 'tag', '-a', `v${version}`, '-m', version);
  git(at, 'fetch', '-q', own, 'tag', `v${version}`);
  git(at, 'update-ref', 'refs/heads/main', `v${version}^{commit}`);
  return JSON.parse(read(path.join(own, 'lib/node-release.json'))).version;
}

/**
 * @param {{ versions: string[], standIns?: boolean, each?: (at: string, version: string) => void, before?: { version: string, unpack: (at: string) => string }, own?: Record<string, string> }} o
 *   each release's tree is the one before it, changed by `each`; standIns: N1 renames a project setting; before: a release published
 *   ahead of them, unchanged; own: more stand-ins, or others for those here
 */
export function pinWalkWorld({ versions, standIns, each, before, own = {} }) {
  const [N] = versions;
  let archiveSum = '';
  let nodeBefore = NODE;
  const w = world({
    versions,
    standIns,
    each: (at, version) => {
      archiveSum ||= nodeArchive(path.join(path.dirname(at), 'hub/nodejs.org/dist'));
      nameNode(at, archiveSum);
      if (before && version === N) nodeBefore = commitBefore(at, before);
      each?.(at, version);
    },
  });
  after(() => fs.rmSync(w.dir, { recursive: true, force: true, maxRetries: 5 }));

  fs.mkdirSync(path.dirname(path.join(w.hub, PUBLIC_SOURCE)));
  for (const what of ['git', 'releases']) fs.renameSync(path.join(w.hub, `${SOURCE}.${what}`), path.join(w.hub, `${PUBLIC_SOURCE}.${what}`));
  const PUBLISHED = path.join(w.hub, `${PUBLIC_SOURCE}.releases`);
  if (before) buildArtifact({ tag: `v${before.version}`, out: path.join(PUBLISHED, `v${before.version}`), from: path.join(w.hub, `${PUBLIC_SOURCE}.git`) });
  /** GitHub's latest release. @param {string} version */
  const newestIs = (version) => put(w.hub, { newest: `v${version}` });
  newestIs(N);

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
newest=$(cat '${w.hub}/newest')
case $url in
  github.com/${PUBLIC_SOURCE}/releases/latest) printf 'https://github.com/${PUBLIC_SOURCE}/releases/tag/%s' "$newest"; exit ;;
  github.com/${PUBLIC_SOURCE}/releases/latest/download/*) from='${PUBLISHED}'/$newest/\${url##*/} ;;
  github.com/${PUBLIC_SOURCE}/releases/download/*) from='${PUBLISHED}'/\${url#*/download/} ;;
  *) from='${w.hub}'/$url ;;
esac
[ -f "$from" ] || { echo "curl: (22) 404: $url" >&2; exit 22; }
if [ -n "$out" ]; then exec cp "$from" "$out"; fi
exec cat "$from"`,
    ...Object.fromEntries(['gcloud', 'bq', 'systemctl', 'systemd-run', 'loginctl', 'launchctl', 'codex', 'gemini', 'docker', 'podman'].map((tool) => [tool, `echo '${tool}: not here' >&2\nexit 1`])),
    ...own,
  };

  const env = {
    HOME: home,
    PATH: [bin, path.join(home, '.local/share/rational-trains/node/bin'), tools].join(':'),
    TMPDIR: path.join(w.dir, 'tmp'),
    // Where it is unset, tmux's sockets are the machine's own, in /tmp.
    TMUX_TMPDIR: path.join(w.dir, 'tmux'),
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

  /** `words` started in `env` alone, as `env -i` would; stopped at its limit, and with this process, whatever it started too. @param {string[]} words @param {{ cwd?: string, more?: Record<string, string> }} [o] */
  function start(words, { cwd = home, more = {} } = {}) {
    const group = superviseGroup('/usr/bin/env', ['-i', ...Object.entries({ ...env, ...more }).map(([k, v]) => `${k}=${v}`), ...words], { cwd, stdio: ['ignore', 'pipe', 'pipe'], limitMs: LIMIT_MS, tree: true });
    group.child.once('close', tiedTo(group.pgid, { tree: true, seen: () => group.state.tree }));
    const said = { text: '' };
    for (const stream of [group.child.stdout, group.child.stderr]) stream?.on('data', (d) => (said.text += d));
    return { ...group, said };
  }
  /** @param {string[]} words @param {Parameters<typeof start>[1]} [o] */
  async function run(words, o) {
    const { child, state, said } = start(words, o);
    const [exit] = await once(child, 'close');
    assert.ok(!state.timedOut, `${words.join(' ')} did not end within ${LIMIT_MS / 1000} s, so it was stopped:\n${said.text}`);
    return { exit, text: said.text };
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
    const { exit } = await run(['sh', '-c', lineOf(name).replace(/^(?:\S+ ){5}/, '')], { more: { PATH: stubbedPath('/usr/bin:/bin') } });
    const said = read(log).slice(was);
    assert.deepEqual([exit, /\| (?:FAILED|refused|skipped)/.test(said)], [0, false], said);
    return said;
  }

  const SEEN = path.join(w.dir, 'bundles.log');
  /** The product's suite: the release its bundle holds, file by file against the pin. */
  const SUITE = `import fs from 'node:fs';
import { laidCheck } from './rational-trains/lib/laid.mjs';
import { readPin } from './rational-trains/lib/pin.mjs';
const { state, manifest } = laidCheck('.', readPin('.'));
fs.appendFileSync(${JSON.stringify(SEEN)}, \`\${manifest?.version} \${state}\\n\`);
`;

  const remote = (/** @type {string} */ name) => `https://github.com/${OWNER}/${name}.git`;
  /** @param {string} at @param {string} version */
  const copyAt = (at, version) => passes(['node', path.join(releasesDir(home), N, SYSTEM_FOLDER, 'ci/copy-refresh.mjs'), '--root', at, '--to', `v${version}`, '--source', PUBLIC_SOURCE]);

  /** Release N on the machine, by its published installer; the Node that the release before names is this test's own too. */
  async function install() {
    await passes(['sh', path.join(PUBLISHED, `v${N}`, 'install.sh')], { more: { RT_VERSION: N } });
    if (nodeBefore !== NODE) fs.symlinkSync(`node-${NODE}`, path.join(home, '.local/share/rational-trains/runtimes', `node-${nodeBefore}`));
  }

  /** A product with a committed copy, or on a pin, as its merged setup leaves it, and its dispatcher on the schedule. @param {string} name @param {string} version @param {{ conf?: string, ignore?: string, pin?: boolean }} [o] more lines of its product file, and of its .gitignore */
  async function deploy(name, version, { conf = '', ignore = '', pin = false } = {}) {
    const at = code(name);
    await passes(['git', 'init', '-q', '--bare', '-b', 'main', path.join(w.hub, OWNER, `${name}.git`)]);
    await passes(['git', 'clone', '-q', remote(name), at]);
    await git(at, 'switch', '-q', '-C', 'main');
    fs.cpSync(BLANK, at, { recursive: true });
    fs.appendFileSync(path.join(at, 'rational-trains.product.conf'), `${CONF}${conf}`);
    put(at, { '.gitignore': `${OWN_IGNORE}${ignore}`, 'suite.mjs': SUITE, 'rational-trains.env': `${migrated(name)}RT_DEPLOYMENT=${name}\nRT_RELEASE_FETCH=off\n` });
    if (pin) put(at, { [PIN_FILE]: pinText({ release: version, manifest: digestOf(version), source: PUBLIC_SOURCE }) });
    else await copyAt(at, version);
    await push(at, 'the product');
    if (pin) await passes([LAUNCHER, 'lay'], { cwd: at });
    await passes([path.join(at, SYSTEM_FOLDER, 'train/dispatch.sh'), '--install'], { cwd: at });
  }

  const digestOf = (/** @type {string} */ version) => sha256(fs.readFileSync(path.join(PUBLISHED, `v${version}`, 'manifest.json')));

  /** The neighbour's schedule line and every byte of its two checkouts. */
  const untouched = () => ({ line: lineOf('blog'), files: bytesOf(code('blog'), dispatcher('blog')) });
  /** @type {ReturnType<typeof untouched> | undefined} */
  let blog;
  /** From here on, sound() holds the neighbour to what it is now. */
  const keepNeighbour = () => (blog = untouched());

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

  /** The dispatcher's worktree and its schedule are on `release`, at main's commit. @param {string} name @param {string} release @param {boolean} pin */
  async function runsOn(name, release, pin) {
    const wt = dispatcher(name);
    await sound(wt);
    assert.deepEqual([releaseOf(wt), readPin(wt)?.release], [release, pin ? release : undefined]);
    assert.equal(await git(wt, 'rev-parse', 'HEAD'), await git(wt, 'rev-parse', 'origin/main'));
    const command = pin ? `${LAUNCHER} tick --checkout ${wt}` : `${wt}/${SYSTEM_FOLDER}/train/dispatch.sh --tick`;
    assert.ok(lineOf(name).includes(` ${command} >> `), lineOf(name));
    assert.ok(!fs.existsSync(`${wt}.laid`), 'the folder the move set aside');
  }

  /** One tick takes main's commit: its release, the schedule's command for it, and what holds after every stage. @param {string} name @param {string} release @param {boolean} pin */
  async function activates(name, release, pin) {
    const said = await tick(name);
    assert.match(said, new RegExp(`^activation: ${release} .* activated, from `, 'm'), said);
    await runsOn(name, release, pin);
  }

  const BODIES = { [TRAIN]: '**Version:** 0.1.0\n\n## Before the start\n\n- [x] **Authority** given\n', [CAR]: '## What\n\nA greeting.\n' };
  /** The gate of the lane's own release, its usage, load and issues stood in. @param {string} lane @param {string} [admitted] the folder its train's admission is kept in */
  async function gate(lane, admitted = 'admitted') {
    put(w.dir, { 'gate.json': JSON.stringify({ bodies: BODIES, cars: { [TRAIN]: [{ number: CAR, status: 'Todo' }] }, config: null }) });
    const more = { GATE_NO_BOARD: '1', GATE_LEFT_PCT: '50', GATE_WEEKLY_LEFT_PCT: '50', GATE_SETTINGS_STAND_IN: path.join(w.dir, 'gate.json'), GATE_RUNS_FILE: path.join(w.dir, 'gate.jsonl'), GATE_ADMIT_DIR: path.join(w.dir, admitted) };
    const said = await passes(['bash', path.join(lane, SYSTEM_FOLDER, 'train/gate.sh'), '--train', String(TRAIN), '--car', String(CAR)], { cwd: lane, more });
    assert.match(said, /^GATE: GO$/m);
    return said;
  }

  /** The train's branch from `desk`'s commit, and the car's lane cut from it in the checkout `at`, its release laid. @param {string} at @param {string} desk @param {string} lane */
  async function laneOf(at, desk, lane) {
    await git(desk, 'push', '-q', 'origin', `HEAD:refs/heads/${TRAIN_BRANCH}`);
    await git(at, 'fetch', '-q', 'origin');
    await git(at, 'worktree', 'add', '-q', '-b', `feat/${CAR}-greeting`, lane, `origin/${TRAIN_BRANCH}`);
    await passes([LAUNCHER, 'lay', '--root', lane]);
  }

  /** The car's commit and its pull request. @param {string} lane @param {Record<string, string>} [files] the car's own, beside its greeting and its note */
  async function openCar(lane, files = {}) {
    const branch = `feat/${CAR}-greeting`;
    put(lane, { 'greeting.txt': 'hello\n', [`changelog.d/${CAR}.md`]: `- **A greeting** (#${CAR}).\n`, ...files });
    await push(lane, `A greeting (#${CAR})`, branch);
    const url = await passes(['gh', 'pr', 'create', '--repo', `${OWNER}/shop`, '--base', TRAIN_BRANCH, '--head', branch, '--title', `A greeting (#${CAR})`, '--body', `Closes #${CAR}`], { cwd: lane });
    return String(/\/pull\/(\d+)$/m.exec(url)?.[1]);
  }

  /** @param {string} pr */
  const queueWords = (pr) => ['node', path.join(SYSTEM_FOLDER, 'train/release-queue.mjs'), '--pr', pr, '--train', String(TRAIN), '--target', TRAIN_BRANCH];

  /** The car's commit, pull request and review, then the release queue. @param {string} lane */
  async function throughQueue(lane) {
    const pr = await openCar(lane);
    const at = { cwd: lane, more: { RT_QUALITY_OFF: '1' } };
    const reviews = (await passes(['node', '--input-type=module', '-e', "console.log((await import('./rational-trains/lib/reviewers.mjs')).reviewsDir())"], at)).trim();
    put(reviews, { [`rounds-${pr}.json`]: JSON.stringify([{ round: 1, head: await git(lane, 'rev-parse', 'HEAD'), sonnet: { ran: true, gate: 'PASS: no findings' }, findings: [] }]) });
    put(w.hub, { 'issues.json': JSON.stringify(BODIES) });
    return passes(queueWords(pr), at);
  }

  return { w, newestIs, home, code, LAUNCHER, SEEN, start, run, passes, git, push, dispatcher, lineOf, bytesOf, tick, remote, copyAt, install, deploy, digestOf, untouched, keepNeighbour, sound, runsOn, activates, gate, laneOf, openCar, queueWords, throughQueue };
}
