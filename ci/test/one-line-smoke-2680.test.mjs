// One Line walked whole (#2680): an empty home with no Node on its PATH, the published install line, rt setup in two products, one
// on a pin, whose second clone lays its release, and one on a committed copy (#2831), rt check, rt upgrade --all with one deployment
// allowed to merge and one not, the Factory Center's hub and rt prune, over two releases built from local tags. What it does not run:
// - nodejs.org and GitHub: curl and gh are stand-ins over local folders and repositories, and Node's archive is this test's own Node;
// - a real queue and its cloud run: neither product has a version file, so each update merges its pull request as it is;
// - a service manager, cron and tmux: the schedule is a file, its line is run once by sh, and the hub is started by hand;
// - the wizard's other steps, and the session of a failed stage (#2678), which has never been started live: only its offer is read.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { stateDir } from '../../lib/files.mjs';
import { readPin } from '../../lib/pin.mjs';
import { pollUntil } from '../../lib/supervise.mjs';
import { installationOf, PUBLIC_SOURCE, SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { readRecord } from '../../train/fetched-release.mjs';
import { addressFile, hubAddress, runningHub } from '../../train/ops/hub-address.mjs';
import { prune } from '../../train/release-prune.mjs';
import { readUpgrade } from '../../train/upgrade-record.mjs';
import { NODE, nameNode, nodeArchive, toolsWithoutNode } from './fixtures/node-archive.mjs';
import { N, N1, SOURCE, world } from './fixtures/seamless/world.mjs';
import { stubbedPath } from './fixtures/stubs.mjs';

const LIMIT_MS = 10 * 60_000;
// Never a number a release, a tag or another test has: rt prune keeps a release that any live process names (#2716).
const OLDER = '0.0.2716';
const OLD_NODE = '24.0.1';
const FAKES = fileURLToPath(new URL('fixtures/seamless/fakes.mjs', import.meta.url));
const BLANK = fileURLToPath(new URL('fixtures/blank-product', import.meta.url));
const INSTALL_LINE = `curl -fsSL https://github.com/${PUBLIC_SOURCE}/releases/latest/download/install.sh | sh`;
const read = (/** @type {string} */ file) => fs.readFileSync(file, 'utf8');
const write = (/** @type {string} */ file, /** @type {string} */ text, mode = 0o644) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode });
};

const VERSION = read(path.join(systemRoot(), 'VERSION')).trim();

/** Both releases, built once; the newer one brings a newer launcher. */
let archiveSum = '';
const w = world({
  each: (at, version) => {
    archiveSum ||= nodeArchive(path.join(path.dirname(at), 'hub/nodejs.org/dist'));
    nameNode(at, archiveSum);
    if (version === N1) write(path.join(at, 'bin/rt'), read(path.join(at, 'bin/rt')).replace(/^( *launcher=)\d+$/m, '$1999'), 0o755);
  },
});

const PUBLISHED = path.join(w.hub, `${PUBLIC_SOURCE}.releases`);
fs.mkdirSync(PUBLISHED, { recursive: true });
fs.renameSync(path.join(w.hub, `${SOURCE}.git`), path.join(w.hub, `${PUBLIC_SOURCE}.git`));
/** @param {string} version */
function publish(version) {
  fs.renameSync(path.join(w.hub, `${SOURCE}.releases`, `v${version}`), path.join(PUBLISHED, `v${version}`));
  write(path.join(w.hub, 'newest'), `v${version}`);
}

const home = path.join(w.dir, 'person');
const data = path.join(home, '.local/share/rational-trains');
const bin = path.join(home, '.local/bin');
const tools = path.join(w.dir, 'tools');
const CRONTAB = path.join(home, 'crontab');
const FAILS = path.join(w.hub, 'example-owner/blog.git/hooks/update');
const linked = path.join(data, 'node');
const runtime = path.join(data, `runtimes/node-${NODE}/bin/node`);

/** A person's own tools, first on every PATH the system builds: none reaches an account, a service manager or the network. */
const OWN = {
  gh: `if [ "$1 $2" = 'auth status' ]; then echo "  ✓ Logged in to github.com account t (keyring)"; echo "  - Token scopes: 'project', 'repo'"; exit; fi\nexec '${process.execPath}' '${FAKES}' gh "$@"`,
  claude: `case "$1 $2" in '--version '*) echo '2.1.333 (Claude Code)'; exit ;; 'auth status') echo '{"loggedIn":true,"authMethod":"claude.ai"}'; exit ;; esac\nexec '${process.execPath}' '${FAKES}' claude "$@"`,
  tmux: `[ "$1" = -V ] && { echo 'tmux 3.4'; exit; }\necho 'no server running' >&2\nexit 1`,
  crontab: `if [ "$1" = - ]; then exec cat >'${CRONTAB}'; fi\n[ -f '${CRONTAB}' ] || { echo 'no crontab for t' >&2; exit 1; }\nexec cat '${CRONTAB}'`,
  curl: `[ "$1" = --version ] && { echo 'curl 8.5.0'; exit; }
out=''
for a; do case $a in https://*) url=\${a#https://} ;; esac; done
while [ $# -gt 0 ]; do case $1 in -o) out=$2; shift ;; esac; shift; done
newest=$(cat '${w.hub}/newest')
case $url in
  github.com/${PUBLIC_SOURCE}/releases/latest) printf 'https://github.com/${PUBLIC_SOURCE}/releases/tag/%s' "$newest"; exit ;;
  github.com/${PUBLIC_SOURCE}/releases/latest/download/*) from='${PUBLISHED}'/$newest/\${url##*/} ;;
  github.com/${PUBLIC_SOURCE}/releases/download/*) from='${PUBLISHED}'/\${url#*/download/} ;;
  nodejs.org/*) from='${w.hub}'/$url ;;
  *) echo "curl: (6) no network here: $url" >&2; exit 6 ;;
esac
[ -f "$from" ] || { echo "curl: (22) 404: $url" >&2; exit 22; }
if [ -n "$out" ]; then exec cp "$from" "$out"; fi
exec cat "$from"`,
  ...Object.fromEntries(['gcloud', 'bq', 'systemctl', 'systemd-run', 'loginctl', 'launchctl', 'codex', 'gemini'].map((tool) => [tool, `echo '${tool}: not here' >&2\nexit 1`])),
};
for (const [tool, text] of Object.entries(OWN)) write(path.join(bin, tool), `#!/bin/sh\n${text}\n`, 0o755);
toolsWithoutNode(tools, Object.keys(OWN));
fs.mkdirSync(path.join(w.dir, 'tmp'));
// Git as a person has it reads a product's origin as GitHub's; the walk's own pushes and fetches go to the local repositories.
const PLAIN_GIT = path.join(home, '.gitconfig');
write(PLAIN_GIT, '[user]\n\tname = t\n\temail = t@t\n');
// NODE_TEST_CONTEXT keeps refuseRealHome's guard on in every child.
const env = { HOME: home, PATH: `${bin}:${tools}`, TMPDIR: path.join(w.dir, 'tmp'), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(w.dir, 'gitconfig'), SEAMLESS_HUB: w.hub, NODE_TEST_CONTEXT: 'child', RT_TEST_HEALTH_RETRY_MS: '0' };

/** `env -i` with the machine's own few names. @param {string[]} words @param {{ cwd?: string, more?: Record<string, string> }} [o] */
const start = (words, { cwd = home, more = {} } = {}) => spawn('/usr/bin/env', ['-i', ...Object.entries({ ...env, ...more }).map(([k, v]) => `${k}=${v}`), ...words], { cwd, stdio: 'pipe' });

/** Never spawnSync: this process must reap the first hub, or the handover sees it alive. @param {string[]} words @param {{ cwd?: string, more?: Record<string, string>, input?: string }} [o] */
async function run(words, { input = '', ...o } = {}) {
  const child = start(words, o);
  let [out, err] = ['', ''];
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (err += d));
  child.stdin.on('error', () => {}).end(input);
  const [code] = await once(child, 'close', { signal: AbortSignal.timeout(LIMIT_MS) });
  return { code, out, text: `${out}${err}` };
}
/** @param {string[]} words @param {Parameters<typeof run>[1]} [o] */
async function passes(words, o) {
  const r = await run(words, o);
  assert.equal(r.code, 0, `${words.join(' ')}\n${r.text}`);
  return r.text;
}
const sh = (/** @type {string} */ line, /** @type {Parameters<typeof run>[1]} */ o) => passes(['sh', '-c', line], o);

const checkout = (/** @type {string} */ name) => path.join(home, 'code', name);
/** The release a deployment's dispatcher runs, and the one its checkout holds. @param {string} name */
const holds = (name) => [path.join(home, 'code', `rt-dispatcher-${name}`), checkout(name)].map((at) => read(path.join(at, SYSTEM_FOLDER, 'VERSION')).trim());
const entry = (/** @type {string} */ name) => /** @type {import('../../train/upgrade-record.mjs').Shown} */ (readUpgrade(home)?.deployments[name]);
const installed = () => ['versions', 'runtimes'].flatMap((dir) => fs.readdirSync(path.join(data, dir)).sort());

/** What a person does for one product: its repository, rt setup, the lines that prints, rt setup again, and the schedule. @param {string} name @param {string} conf its own lines of the product's file @param {...string} how rt setup's own words */
async function setUp(name, conf, ...how) {
  const [root, bare] = [checkout(name), path.join(w.hub, 'example-owner', `${name}.git`)];
  const at = { cwd: root };
  await sh(`git init -q --bare -b main '${bare}' && git clone -q 'https://github.com/example-owner/${name}.git' '${root}' 2>&1`);
  fs.cpSync(BLANK, root, { recursive: true });
  fs.appendFileSync(path.join(root, 'rational-trains.product.conf'), `RT_VERSION_FILE=none\nRT_COPY_UPDATE_RELEASE=version\nRT_TEST_ONE=none\n${conf}`);
  await sh('git switch -q -C main && git add -A && git commit -qm "the product" && git push -q -u origin main', at);

  const more = { GIT_CONFIG_GLOBAL: PLAIN_GIT };
  const said = await passes(['rt', 'setup', ...how], { ...at, more });
  const next = said.slice(said.indexOf('\nNext:\n')).split('\n').map((l) => l.trim());
  const steps = [/^git -C \S+ push /, /^gh pr create /, /^git -C \S+ checkout main$/, /^git -C \S+ pull /].map((what) => String(next.find((l) => what.test(l)) ?? assert.fail(said)));
  assert.equal(next.filter(Boolean).at(-1), 'rt setup');
  await sh(steps[0]);
  const pr = /\/pull\/(\d+)$/m.exec(await sh(steps[1]))?.[1];
  await sh(`gh pr merge ${pr} --merge && ${steps[2]} -q && ${steps[3]} -q`);

  const answers = path.join(w.dir, `${name}.json`);
  write(answers, JSON.stringify({ 'deployment.RT_DEPLOYMENT': name }));
  assert.match(await passes(['rt', 'setup', '--only', 'deployment', '--answers', answers], { ...at, more }), /^finished: no ❌ in deployment$/m);
  // The newer release retires POSTHOG_HOST; and the walk's own rt check alone fetches.
  fs.appendFileSync(path.join(root, 'rational-trains.env'), 'POSTHOG_HOST=https://eu.posthog.com\nRT_RELEASE_FETCH=off\n');
  await sh('git commit -qam "the setup" && git push -q origin main', at);
  await passes([path.join(root, SYSTEM_FOLDER, 'train/dispatch.sh'), '--install'], at);
  assert.deepEqual(holds(name), [N, N]);
}

/** A teammate's clone of a pinned product, which rt lay makes whole and leaves clean. @param {string} name */
async function laidInSecondClone(name) {
  const second = checkout(`${name}-second`);
  await sh(`git clone -q 'https://github.com/example-owner/${name}.git' '${second}' 2>&1`);
  assert.ok(!fs.existsSync(path.join(second, SYSTEM_FOLDER)), 'git holds no file of the system');
  await passes(['rt', 'lay'], { cwd: second });
  assert.match(await passes([path.join(linked, 'bin/node'), path.join(second, SYSTEM_FOLDER, 'ci/copy-integrity.mjs'), '--check', '--root', second]), /^copy integrity: ok, /);
  assert.deepEqual([readPin(second), read(path.join(second, SYSTEM_FOLDER, 'VERSION')).trim(), await sh('git status --porcelain', { cwd: second })], [readPin(checkout(name)), N, '']);
}

const NOTED = path.join(w.dir, 'noted.mjs');
const RAN = path.join(w.dir, 'nodes.log');
write(NOTED, `import fs from 'node:fs';\nif (process.argv[1] !== ${JSON.stringify(FAKES)}) fs.appendFileSync(${JSON.stringify(RAN)}, process.execPath + '\\n');\n`);
/** A command's end, with each Node that ran in it. @param {string[]} words @param {{ PATH: string, input?: string }} o */
async function onNodes(words, { PATH, input }) {
  write(RAN, '');
  const r = await run(words, { more: { PATH, NODE_OPTIONS: `--import=${NOTED}` }, input });
  return { ...r, nodes: [...new Set(read(RAN).split('\n').filter(Boolean))] };
}
/** The schedule's own line, as cron starts it. @param {string} name */
function tick(name) {
  const line = String(read(CRONTAB).split('\n').find((l) => l.endsWith(`, deployment ${name}`)));
  return onNodes(['sh', '-c', line.replace(/^(?:\S+ ){5}/, '')], { PATH: stubbedPath('/usr/bin:/bin') });
}
/** The plugin's server, as a host with no Node on its PATH starts it. @param {string} version @param {string} name */
function mcp(version, name) {
  const plugin = path.join(data, 'versions', version, SYSTEM_FOLDER);
  const { command, args } = JSON.parse(read(path.join(plugin, '.mcp.json'))).mcpServers.trains;
  const words = args.map((/** @type {string} */ a) => a.replace('${CLAUDE_PLUGIN_ROOT}', plugin).replace('${CLAUDE_PROJECT_DIR}', checkout(name)));
  const hello = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } };
  return onNodes([command, ...words], { PATH: tools, input: `${JSON.stringify(hello)}\n` });
}
/** @param {Awaited<ReturnType<typeof tick>>} ran */
function tickReached(ran) {
  assert.deepEqual([ran.code, ran.nodes], [0, [runtime]], `the tick\n${ran.text}`);
}
/** @param {Awaited<ReturnType<typeof mcp>>} ran */
function mcpReached(ran) {
  assert.deepEqual([ran.code, ran.nodes], [0, [runtime]], `the MCP server\n${ran.text}`);
  assert.ok(JSON.parse(ran.out.split('\n')[0]).result?.serverInfo, ran.text);
}

/** A machine whose Claude is signed in and trusts `root`, while `act` reads it: no longer, so nothing here asks for its usage. @template T @param {string} root @param {() => Promise<T>} act */
async function signedIn(root, act) {
  const login = path.join(home, '.claude/.credentials.json');
  write(login, '{}');
  write(path.join(home, '.claude.json'), JSON.stringify({ projects: { [root]: { hasTrustDialogAccepted: true } } }));
  try {
    return await act();
  } finally {
    fs.rmSync(login);
  }
}

/** A live process that names this repository's own release, as another test's may. @param {import('node:test').TestContext} t */
async function namesOwnRelease(t) {
  const child = spawn(process.execPath, ['-e', "process.stdin.resume(); console.log('up')", `v${VERSION}`], { stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => child.kill('SIGKILL'));
  await once(child.stdout, 'data', { signal: AbortSignal.timeout(LIMIT_MS) });
  return child;
}

/** @type {import('node:child_process').ChildProcess | null} */
let firstHub = null;
after(async () => {
  const hub = await hubAddress({ home });
  if (hub) process.kill(hub.pid, 'SIGTERM');
  if (hub) await pollUntil(() => (fs.existsSync(addressFile(home)) ? null : true), { timeoutMs: 60_000, everyMs: 50 });
  if (firstHub?.exitCode === null && firstHub.signalCode === null) firstHub.kill('SIGKILL');
  fs.rmSync(w.dir, { recursive: true, force: true, maxRetries: 5 });
});

// protects: [2680-a2b15b] [2831-03fd78] a step of the path that passes alone and breaks where the one before it ends (end to end)
test('[2680-a2b15b] an empty home to two updated deployments: the install, rt setup, rt check, rt upgrade, the hub and rt prune', async (t) => {
  publish(N);
  assert.notEqual((await run(['sh', '-c', 'command -v node'])).code, 0, 'no Node on this PATH');
  assert.match(await sh(INSTALL_LINE), /^installed$/m);
  assert.equal(fs.realpathSync(path.join(linked, 'bin/node')), runtime);
  const version = await passes(['rt', 'version']);
  for (const line of [new RegExp(`^release {3}${N} \\(the newest installed release\\) `, 'm'), new RegExp(`^node {6}${NODE} {2}${runtime}$`, 'm')]) assert.match(version, line);
  assert.doesNotMatch(await signedIn(home, () => passes(['rt', 'doctor'])), /^FAIL/m);

  await setUp('shop', 'RT_AUTOPILOT_DECIDED=full 2026-12-01\n');
  await setUp('blog', 'RT_AUTOPILOT=soft\n', '--copy');
  assert.deepEqual(['shop', 'blog'].map((name) => installationOf(checkout(name))?.kind), ['pin', 'copy']);
  tickReached(await tick('shop'));
  await laidInSecondClone('shop');
  mcpReached(await mcp(N, 'shop'));

  // What an earlier upgrade of this machine would have left.
  const older = path.join(data, 'versions', OLDER);
  fs.cpSync(path.join(data, 'versions', N), older, { recursive: true });
  const manifest = JSON.parse(read(path.join(older, 'manifest.json')));
  write(path.join(older, 'manifest.json'), JSON.stringify({ ...manifest, version: OLDER, node: { ...manifest.node, version: OLD_NODE } }));
  write(path.join(data, `runtimes/node-${OLD_NODE}/bin/node`), '', 0o755);
  const all = [OLDER, N, N1, `node-${OLD_NODE}`, `node-${NODE}`];

  const hub = (firstHub = start([path.join(linked, 'bin/node'), path.join(checkout('shop'), SYSTEM_FOLDER, 'train/ops/hub.mjs'), '--port', '0']));
  let said = '';
  await new Promise((resolve, reject) => {
    for (const stream of [hub.stdout, hub.stderr]) stream?.on('data', (d) => /Factory Center hub on http:/.test((said += d)) && resolve(null));
    hub.once('exit', (code) => reject(new Error(`the hub exited ${code}: ${said}`)));
  });
  const was = await runningHub({ home });
  assert.deepEqual([was?.version, was?.pid], [N, hub.pid], said);

  publish(N1);
  assert.match(await passes(['rt', 'check']), new RegExp(`^${N1} is ready: `, 'm'));
  assert.deepEqual([readRecord(home).newest, readRecord(home).installed, installed(), holds('shop'), holds('blog')], [N1, true, all, [N, N], [N, N]], 'fetched, and nothing moved');

  write(FAILS, '#!/bin/sh\necho "the repository takes no push" >&2\nexit 1\n', 0o755);
  const first = await run(['rt', 'upgrade', '--all']);
  assert.equal(first.code, 1, first.text);
  assert.match(first.text, new RegExp(`^shop: updated, on ${N1}$`, 'm'));
  assert.match(first.text, /^blog: failed at pull-request: git push failed: .*; run: rt upgrade --deployment blog$/m);
  assert.deepEqual([holds('shop'), holds('blog'), entry('shop').state, entry('blog').trial?.branch, installed()], [[N1, N1], [N, N], 'updated', `rational-trains/v${N1}`, all], first.text);
  const moved = await runningHub({ home });
  assert.deepEqual([moved?.version, moved?.port, moved?.script], [N1, was?.port, path.join(data, 'versions', N1, SYSTEM_FOLDER, 'train/ops/hub.mjs')], first.text);
  const page = await signedIn(checkout('blog'), async () => (await fetch(`http://127.0.0.1:${moved?.port}/d/shop/upgrade.json`, { signal: AbortSignal.timeout(LIMIT_MS) })).json());
  assert.deepEqual(page.machine.offered, ['blog'], JSON.stringify(page.machine));

  fs.rmSync(FAILS);
  const second = await passes(['rt', 'upgrade', '--deployment', 'blog']);
  assert.deepEqual([entry('blog').state, entry('blog').waits?.for, holds('blog'), installed()], ['waiting', 'owner', [N, N], all], second);
  assert.match(second, new RegExp(`^${path.join(bin, 'rt')}: launcher \\d+ → 999$`, 'm'));

  await sh(String(entry('blog').command));
  const other = await namesOwnRelease(t);
  const third = await passes(['rt', 'upgrade', '--all']);
  assert.equal(other.exitCode ?? other.signalCode, null, 'alive all through the prune');
  for (const line of [`shop: updated, on ${N1}`, `blog: updated, on ${N1}`]) assert.ok(third.includes(`${line}\n`), third);
  if (!third.includes(`rt prune: removed release ${OLDER} (${older})\n`)) assert.fail(`${third}release ${OLDER} stayed; rt prune --dry-run says:\n${(await run(['rt', 'prune', '--dry-run'])).text}`);
  assert.deepEqual([holds('shop'), holds('blog')], [[N1, N1], [N1, N1]]);
  for (const name of ['shop', 'blog']) assert.doesNotMatch(read(path.join(checkout(name), 'rational-trains.env')), /POSTHOG_HOST/, `${name}'s own migration`);
  assert.equal((await runningHub({ home }))?.pid, moved?.pid, 'on the release already');

  assert.match(await passes(['rt', 'prune']), new RegExp(`^kept release ${N}: before shop's ${N1}$[^]*^nothing to remove$`, 'm'));
  assert.deepEqual(installed(), [N, N1, `node-${NODE}`]);
  const now = await passes(['rt', 'version'], { cwd: checkout('blog') });
  for (const line of [/^launcher {2}999$/m, new RegExp(`^release {3}${N1} \\(this checkout's copy\\) `, 'm')]) assert.match(now, line);
  for (const name of ['shop', 'blog']) assert.ok(!fs.existsSync(path.join(stateDir(home, name), 'dispatch-paused.json')), `${name}'s health check holds nothing`);
  tickReached(await tick('blog'));
  mcpReached(await mcp(N1, 'blog'));
});

// protects: [2680-0af55c] the walk green over a schedule or a plugin that only another Node of the machine starts (process)
test('[2680-0af55c] with the installed Node\'s link gone neither the tick nor the MCP server is reached, and the walk\'s own check says so', async () => {
  const kept = fs.readlinkSync(linked);
  fs.unlinkSync(linked);
  try {
    const [ticked, served] = [await tick('blog'), await mcp(N1, 'blog')];
    assert.throws(() => tickReached(ticked), /the tick/);
    assert.throws(() => mcpReached(served), /the MCP server/);
    assert.ok(![...ticked.nodes, ...served.nodes].includes(runtime));
  } finally {
    fs.symlinkSync(kept, linked);
  }
  for (const name of ['shop', 'blog']) tickReached(await tick(name));
});

// protects: [2716-c12adc] the walk's old release held by any process that names this repository's own release (process)
test("[2716-c12adc] a live process that names this repository's own release holds that number, and never the walk's old one", async (t) => {
  const own = path.join(w.dir, 'numbers');
  const versions = path.join(own, '.local/share/rational-trains/versions');
  const newest = '999.0.0';
  for (const version of [VERSION, OLDER, newest]) write(path.join(versions, version, 'manifest.json'), JSON.stringify({ version }));
  write(path.join(own, 'crontab'), '#!/bin/sh\nexit 0\n', 0o755);
  await namesOwnRelease(t);
  const { lines, kept } = prune({ home: own, env: { ...process.env, HOME: own, DISPATCH_CRONTAB: path.join(own, 'crontab') } });
  assert.deepEqual(lines, [`removed release ${OLDER} (${path.join(versions, OLDER)})`]);
  assert.match(kept.join('\n'), new RegExp(`^kept release ${VERSION}: process \\d+ runs from it$`, 'm'));
  assert.deepEqual(fs.readdirSync(versions).sort(), [VERSION, newest].sort());
});
