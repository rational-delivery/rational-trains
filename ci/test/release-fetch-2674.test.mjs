import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { releaseBox } from '../../hooks/train-pane.mjs';
import { shownAt, TURN_TICKS } from '../../hooks/trains-status.mjs';
import { hubView } from '../../hooks/ui-kit.mjs';
import { markObsolete } from '../../lib/deployment-obsolete.mjs';
import { holdLock, OWN_STATE } from '../../lib/files.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { PLATFORMS } from '../../train/node-release.mjs';
import { fetcher } from '../../train/ops/hub-fetch.mjs';
import { checkoutsOf, hubOf } from '../../train/ops/hub.mjs';
import { check } from '../../train/release-fetch.mjs';
import { readRecord, readyRelease, recordFile } from '../../train/fetched-release.mjs';
import { check as releaseCheck } from '../../train/watch/release-check.mjs';
import { linesAt, readyAt } from '../../train/watch/trains-line.mjs';

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'release-fetch-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const HOUR = 60 * 60_000;
const START = Date.parse('2026-12-24T08:00:00.000Z');
const RELEASES = 'github.com/rational-delivery/rational-trains/releases';
const LAUNCHER = '#!/bin/sh\n# @rt-launcher@\n';
const scratch = (name) => fs.mkdtempSync(path.join(dir, `${name}-`));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const write = (file, text, mode) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, mode ? { mode } : undefined);
};

/** curl as bin/install.sh calls it: an address is a file under $SOURCE, and the newest release a redirect. */
const CURL = `#!/bin/sh
out='' format=''
while [ $# -gt 0 ]; do
  case $1 in
    -o) out=$2; shift 2 ;;
    -w) format=$2; shift 2 ;;
    --proto | --connect-timeout | --retry) shift 2 ;;
    -*) shift ;;
    *) url=$1; shift ;;
  esac
done
printf '%s\\n' "\${url##*/}" >>"$SOURCE/log"
[ -z "$format" ] || exec cat "$SOURCE/newest"
[ -z "$out" ] || exec cp "$SOURCE/\${url#*://}" "$out"
exec cat "$SOURCE/\${url#*://}"
`;

/** Every entry under each root with its kind, content and time. */
const tree = (...roots) =>
  roots.flatMap((root) =>
    fs.readdirSync(root, { recursive: true }).sort().map((rel) => {
      const file = path.join(root, rel);
      const s = fs.lstatSync(file);
      return [file, s.isSymbolicLink() ? fs.readlinkSync(file) : s.isFile() ? `${sha256(fs.readFileSync(file))} ${s.mtimeMs}` : 'folder'].join(' ');
    }),
  );

/** A machine with a deployment per entry of `copies`, each with its schedule line, and a release source of its own; no network. */
function machine(copies) {
  const [home, source, bin] = [scratch('home'), scratch('source'), scratch('bin')];
  const data = path.join(home, '.local/share/rational-trains');
  write(path.join(bin, 'curl'), CURL, 0o755);
  const checkouts = {};
  const add = (name, version) => {
    const root = (checkouts[name] = path.join(home, `product-${name}`));
    write(path.join(root, 'rational-trains/VERSION'), `${version}\n`);
    write(path.join(root, 'rational-trains/train/dispatch.sh'), '');
    write(path.join(root, 'rational-trains.env'), `RT_DEPLOYMENT=${name}\n`);
    execFileSync('git', ['init', '-q', root]);
    const cron = Object.entries(checkouts).map(([n, at]) => `4-59/20 * * * * ${at}/rational-trains/train/dispatch.sh --tick >> /dev/null 2>&1  # #706 train dispatcher, deployment ${n}\n`).join('');
    write(path.join(bin, 'crontab'), `#!/bin/sh\ncat <<'EOF'\n${cron}EOF\n`, 0o755);
  };
  for (const [name, version] of Object.entries(copies)) add(name, version);

  const release = (version, { node = '24.1.2', broken = false } = {}) => {
    const made = scratch('made');
    write(path.join(made, 'rational-trains/VERSION'), `${version}\n`);
    write(path.join(made, 'rational-trains/bin/rt'), `${LAUNCHER}echo ${version}\n`);
    const put = (at, name, bytes) => (write(path.join(source, at, name), bytes), [name, sha256(bytes)]);
    const tar = (folder) => execFileSync('tar', ['-czf', '-', '-C', made, folder]);
    const archives = Object.fromEntries(PLATFORMS.map((p) => {
      write(path.join(made, `node-v${node}-${p}/bin/node`), `#!/bin/sh\necho v${node}\n`, 0o755);
      return put(`nodejs.org/dist/v${node}`, `node-v${node}-${p}.tar.gz`, tar(`node-v${node}-${p}`));
    }));
    const at = `${RELEASES}/download/v${version}`;
    const assets = [put(at, `rational-trains-${version}-copy.tar.gz`, tar('rational-trains')), put(at, 'manifest.json', `${JSON.stringify({ name: 'rational-trains', version, node: { version: node, archives } }, null, 2)}\n`)];
    put(at, 'SHA256SUMS', assets.map(([name, sum]) => `${sum}  ${name}\n`).join(''));
    if (broken) fs.appendFileSync(path.join(source, at, assets[0][0]), 'x');
    fs.writeFileSync(path.join(source, 'newest'), `https://${RELEASES}/tag/v${version}`);
  };
  const { RT_RELEASE_FETCH, ...rest } = process.env;
  const env = { ...rest, HOME: home, SOURCE: source, DISPATCH_CRONTAB: path.join(bin, 'crontab'), PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  const asked = () => (fs.existsSync(path.join(source, 'log')) ? fs.readFileSync(path.join(source, 'log'), 'utf8').trim().split('\n') : []);
  return { home, source, data, env, checkouts, add, release, asked, laid: () => (fs.existsSync(path.join(data, 'versions')) ? fs.readdirSync(path.join(data, 'versions')).sort() : []) };
}

/** The hub's look on a fake clock: `starts` the times it started a check. */
function hub(m, { start = async () => ({ ok: true, line: 'checked' }), env = {}, clock = { now: START }, checkouts = () => Object.values(m.checkouts) } = {}) {
  const [starts, logs] = [[], []];
  const look = fetcher({
    home: m.home, env: { ...m.env, ...env }, bare: m.env, checkouts, log: (line) => logs.push(line),
    now: () => clock.now, random: () => 0.5, start: async (o) => (starts.push(clock.now - START), start(o)),
  });
  /** Looks each half a minute up to `until`, as the hub does. */
  const run = async (until) => {
    for (; clock.now <= START + until; clock.now += 30_000) await look();
  };
  return { starts, logs, look, run, clock };
}

// protects: a fetch in the background changing what a running train uses (process)
test('[2674-5c4ba2] rt check lays a newer release and its Node beside the others, and no deployment, launcher or Node link changes', () => {
  const m = machine({ shop: '0.9.1', blog: '0.9.0' });
  write(path.join(m.data, 'versions/0.9.1/manifest.json'), '{}\n');
  write(path.join(m.data, 'versions/0.9.1/rational-trains/VERSION'), '0.9.1\n');
  write(path.join(m.data, 'runtimes/node-24.0.5/bin/node'), '#!/bin/sh\n', 0o755);
  fs.symlinkSync('runtimes/node-24.0.5', path.join(m.data, 'node'));
  for (const name of ['rt', 'rational-trains']) write(path.join(m.home, '.local/bin', name), `${LAUNCHER}echo old\n`, 0o755);
  m.release('0.9.2');
  const kept = () => [...tree(...Object.values(m.checkouts), path.join(m.home, '.local/bin'), path.join(m.data, 'versions/0.9.1'), path.join(m.data, 'runtimes/node-24.0.5')), fs.readlinkSync(path.join(m.data, 'node'))];
  const before = kept();
  const r = spawnSync(process.execPath, [path.join(systemRoot(), 'train/rt.mjs'), `--checkout=${m.checkouts.shop}`, 'check'], { env: m.env, encoding: 'utf8', timeout: 120_000 });
  assert.deepEqual([r.status, r.stderr, r.stdout], [0, '', 'fetching 0.9.2\n0.9.2 is ready: it is installed beside the others, and no deployment changed\n']);
  assert.deepEqual(m.laid(), ['0.9.1', '0.9.2']);
  assert.deepEqual(fs.readdirSync(path.join(m.data, 'runtimes')).sort(), ['node-24.0.5', 'node-24.1.2']);
  assert.deepEqual(kept(), before);
  assert.equal(readyRelease(m.home), '0.9.2');
  const { checkedAt, ...record } = JSON.parse(fs.readFileSync(recordFile(m.home), 'utf8'));
  assert.deepEqual(record, { newest: '0.9.2', installed: true, failure: null });
  assert.ok(Number.isFinite(Date.parse(checkedAt)));
});

// protects: a download every six hours on a machine that needs none (process)
test('[2674-832b2c] a machine whose deployments are all on the newest fetches nothing, and an obsolete one is not asked', () => {
  const m = machine({ shop: '0.9.2', blog: '0.9.2' });
  m.release('0.9.2');
  const at = new Date(START);
  assert.deepEqual(check({ home: m.home, env: m.env, now: () => at }), { ok: true, line: '0.9.2 is the newest release, and a deployment here runs 0.9.2: nothing to fetch' });
  assert.deepEqual([m.asked(), fs.existsSync(m.data)], [['latest'], false]);
  assert.deepEqual(readRecord(m.home), { newest: '0.9.2', checkedAt: at.toISOString(), installed: false, failure: null });

  const moved = machine({ shop: '0.9.1', backup: '0.9.2' });
  moved.release('0.9.2');
  markObsolete(path.join(moved.home, '.rational-trains/deployments/backup'), { to: 'another' });
  assert.equal(check({ home: moved.home, env: moved.env }).ok, true);
  assert.deepEqual(moved.laid(), ['0.9.2']);
});

// protects: #2701 a check that failed read as one that ran, by a person or a script (process)
test('rt check exits 0 only for a check that ended: a failed one and one that cannot be recorded exit 1 with the reason, a word it does not know 2', () => {
  const m = machine({ shop: '0.9.2' });
  m.release('0.9.2');
  const run = (...args) => {
    const r = spawnSync(process.execPath, [path.join(systemRoot(), 'train/release-fetch.mjs'), ...args], { env: m.env, encoding: 'utf8', timeout: 120_000 });
    return [r.status, r.stdout, r.stderr];
  };
  assert.deepEqual(run('--now'), [2, '', 'usage: rt check\n']);
  assert.deepEqual([m.asked(), fs.existsSync(recordFile(m.home))], [[], false]);
  assert.deepEqual(run(), [0, '0.9.2 is the newest release, and a deployment here runs 0.9.2: nothing to fetch\n', '']);

  fs.rmSync(path.join(m.source, 'newest'));
  const [code, out, err] = run();
  assert.deepEqual([code, out], [1, '']);
  assert.equal(err, `rt check: ${readRecord(m.home).failure.why}\n`);
  assert.match(err, /the newest release could not be read/);

  fs.rmSync(recordFile(m.home));
  fs.mkdirSync(path.join(recordFile(m.home), 'in-its-place'), { recursive: true });
  const [stopped, , why] = run();
  assert.equal(stopped, 1);
  assert.match(why, /^rt check: E[A-Z]+: .*\n$/);
});

// protects: #2701 a mirror's password, or the end of one, in the record, the hub's log and the page (process)
test("a failed fetch names the mirror's address without its login, an @ in the password too", () => {
  const m = machine({ shop: '0.9.1' });
  m.release('0.9.2');
  for (const login of ['', 'alice:one@', 'alice:one@two@', 'alice@example.org:one@@two@']) {
    const { ok, line } = check({ home: m.home, env: { ...m.env, RT_NODE_MIRROR: `https://${login}mirror.example/@node/dist` } });
    assert.equal(ok, false, login);
    assert.match(line, /^https:\/\/mirror\.example\/@node\/dist\/v24\.1\.2\/node-v24\.1\.2-[\w-]+\.tar\.gz could not be read/, login);
    assert.equal(readRecord(m.home).failure.why, line);
  }
});

// protects: an offline machine losing the release it has, or asking the network every minute (process)
test("[2674-52db46] a failed fetch keeps the last record's version, is said once, and is due again in an hour", async () => {
  const m = machine({ shop: '0.9.1' });
  m.release('0.9.2');
  const clock = { now: START };
  const start = async () => check({ home: m.home, env: m.env, now: () => new Date(clock.now) });
  const h = hub(m, { start, clock });
  await h.run(60_000);
  assert.deepEqual(h.starts, [60_000]);
  const good = readRecord(m.home);
  assert.deepEqual([good.newest, good.installed, good.failure], ['0.9.2', true, null]);

  m.release('0.9.3', { broken: true });
  const second = 60_000 + 6.25 * HOUR;
  await h.run(second + HOUR / 2);
  assert.deepEqual(h.starts, [60_000, second]);
  const why = 'rational-trains-0.9.3-copy.tar.gz: its sha256 is not the one SHA256SUMS names: nothing is laid';
  assert.deepEqual(readRecord(m.home), { ...good, failure: { at: new Date(START + second).toISOString(), why, version: '0.9.3' } });
  assert.deepEqual(h.logs.slice(1), [`${why}; tried again in an hour`]);
  assert.deepEqual([readyRelease(m.home), m.laid()], ['0.9.2', ['0.9.2']]);

  const restarted = hub(m, { start, clock });
  fs.rmSync(path.join(m.source, 'newest'));
  await restarted.run(second + HOUR);
  assert.deepEqual(restarted.starts, [second + HOUR], 'a hub started again waits the hour out');
  assert.match(readRecord(m.home).failure.why, /^the newest release could not be read/);
  assert.equal(readRecord(m.home).newest, '0.9.2');

  m.release('0.9.4');
  write(path.join(m.data, 'install.lock/pid'), `${process.pid}\n`);
  await restarted.run(second + 2 * HOUR);
  assert.match(readRecord(m.home).failure.why, /^another install is running/);
  fs.rmSync(path.join(m.data, 'install.lock'), { recursive: true });
  await restarted.run(second + 3 * HOUR);
  assert.deepEqual([readyRelease(m.home), readRecord(m.home).failure, restarted.starts.length], ['0.9.4', null, 3]);
});

// protects: a download beside a release, or on a machine whose person turned it off (integration)
test('[2674-78a229] the hub starts no fetch while a release runs here or with RT_RELEASE_FETCH=off, and one once neither holds', async () => {
  const m = machine({ shop: '0.9.1', blog: '0.9.1' });
  assert.equal(loadSettings({ env: {}, root: null, localDir: null }).get('releaseFetch'), 'on');
  const off = hub(m, { env: { RT_RELEASE_FETCH: 'off' } });
  await off.run(HOUR);
  assert.deepEqual([off.starts, off.logs], [[], ['rt check waits: RT_RELEASE_FETCH=off']]);

  const h = hub(m);
  const settings = path.join(m.checkouts.blog, 'rational-trains.env');
  const own = fs.readFileSync(settings, 'utf8');
  fs.appendFileSync(settings, 'RT_RELEASE_FETCH=off\n');
  await h.run(HOUR);
  fs.writeFileSync(settings, `${own}RT_RELEASE_FETCHH=off\n`);
  await h.run(HOUR + 60_000);
  assert.deepEqual(h.starts, [], "one deployment's word, or one that does not read, holds the machine");
  assert.match(h.logs.at(-1), /^rt check waits: whether RT_RELEASE_FETCH is off is not read: .*RT_RELEASE_FETCHH/);

  fs.writeFileSync(settings, own);
  write(path.join(m.home, '.rational-trains/release.lock'), '');
  write(path.join(m.home, '.rational-trains/deployments/shop/dispatch-lock.json'), '{"train":7}');
  const lock = holdLock(path.join(m.home, '.rational-trains/release.lock'));
  await h.run(2 * HOUR);
  assert.deepEqual(h.starts, []);
  assert.match(h.logs.at(-1), /^rt check waits: a release runs/);
  fs.closeSync(lock);
  const freed = h.clock.now - START;
  await h.run(3 * HOUR);
  assert.deepEqual(h.starts, [freed], 'a train that runs holds no fetch');
});

// protects: a deployment scheduled after the hub's start whose off is not heard (integration)
test('the hub finds the deployments again before a check, so one scheduled since keeps the machine from it', async () => {
  const m = machine({ shop: '0.9.1' });
  const clock = { now: START };
  const real = hubOf({ home: m.home, env: m.env, asked: [] });
  assert.deepEqual(checkoutsOf(real, clock.now), [m.checkouts.shop]);
  m.add('blog', '0.9.1');
  fs.appendFileSync(path.join(m.checkouts.blog, 'rational-trains.env'), 'RT_RELEASE_FETCH=off\n');
  const h = hub(m, { clock, checkouts: () => checkoutsOf(real, clock.now) });
  await h.run(HOUR);
  assert.deepEqual([h.starts, h.logs], [[], ['rt check waits: RT_RELEASE_FETCH=off']]);
});

const E = new Proxy({}, { get: (_, type) => (props) => ({ type, props }) });
const nodes = (n) => (n == null || typeof n !== 'object' ? [] : Array.isArray(n) ? n.flatMap(nodes) : [n, ...nodes(n.props?.children)]);
const words = (n) => nodes(n).map((x) => (typeof x.props.children === 'string' ? x.props.children : x.props.label ?? '')).join('\n');

// protects: a release called ready where it is not installed, or to a deployment that runs it (integration)
test("[2674-795b86] the pane and the status line say `<v> ready` only for an installed release newer than this deployment's", async () => {
  const m = machine({ shop: '0.9.1' });
  m.release('0.9.2');
  assert.equal(check({ home: m.home, env: m.env }).ok, true);
  const pluginRoot = path.join(m.home, 'plugin');
  write(path.join(pluginRoot, '.claude-plugin/plugin.json'), '{"name":"rational-trains","version":"0.9.1"}');
  fs.copyFileSync(path.join(systemRoot(), '.claude-plugin/marketplace.json'), path.join(pluginRoot, '.claude-plugin/marketplace.json'));
  const adapter = { name: 'https://example.test/rt.git', repo: 'acme/rt', pinned: null, tags: async () => 'a\trefs/tags/v0.9.2\n', changelog: async () => null };
  const reading = () => releaseCheck({ pluginRoot, home: m.home, adapter });
  const view = Object.assign(hubView(), { link: { state: 'ready', url: 'http://127.0.0.1:8787/d/shop/', why: null } });
  const pane = async (own) => releaseBox(E, { data: await reading(), at: 0, reading: false }, { own, hub: view });

  const box = await pane('0.9.1');
  assert.match(words(box), /^⬆ Rational Trains 0\.9\.2 ready · this deployment runs 0\.9\.1$/m);
  assert.doesNotMatch(words(box), /available|claude plugin/);
  assert.ok(nodes(box).some((n) => n.type === 'Link' && n.props.href === 'http://localhost:8787/d/shop/#upgrade'));
  assert.equal(await pane('0.9.2'), null, 'a deployment on it shows nothing');
  const old = { state: 'newer', running: '0.7.1', latest: '0.9.2', ready: '0.9.2', outside: '0.7.1 → 0.9.2 is outside: reinstall' };
  const warned = (own) => /⚠/.test(words(releaseBox(E, { data: old, at: 0, reading: false }, { own, hub: view })));
  assert.deepEqual(['0.7.1', '0.9.1'].map(warned), [true, false], "the plugin's own range is no word on another release's deployment");

  const snap = (rt, trains = []) => ({ at: new Date(START).toISOString(), status: { deployment: { deployment: 'shop', versions: { rt } }, trains } });
  const rowsOf = (snaps, mode = 'auto') => [...linesAt(m.checkouts.shop, snaps, new Date(START), mode), ...readyAt(m.checkouts.shop, snaps, { now: new Date(START), mode, ready: readyRelease(m.home) })];
  const line = (rt, trains, mode) => rowsOf([snap(rt, trains)], mode).map((r) => r.line);
  assert.deepEqual(['0.9.1', '0.9.2', '0.9.2.1', null].map((rt) => line(rt)), [['⬆ 0.9.2 ready'], [], [], []]);
  assert.deepEqual(line('0.9.1', [], 'off'), []);
  const riding = { train: 16, state: 'running', kind: 'standard', version: '0.1.3', go: 'xx', cars: [{ state: 'merged' }, { state: 'open' }] };
  const rows = (trains) => rowsOf([snap('0.9.1', trains)]);
  assert.deepEqual([0, TURN_TICKS].map((tick) => /ready|#16/.exec(shownAt(rows([riding]), tick))?.[0]), ['#16', 'ready'], 'it turns with the train');
  const waits = rows([{ ...riding, state: 'draft', go: '--' }]);
  assert.deepEqual([0, TURN_TICKS].map((tick) => /ready|your go/.exec(shownAt(waits, tick))?.[0]), ['your go', 'your go'], 'and yields to one that waits for the person');
  const blog = { at: new Date(START).toISOString(), status: { deployment: { deployment: 'blog', versions: { rt: '0.9.2' } }, trains: [{ ...riding, state: 'draft', go: '--' }] } };
  for (const trains of [[riding], []]) {
    const beside = rowsOf([snap('0.9.1', trains), blog]);
    assert.deepEqual([0, TURN_TICKS].map((tick) => /ready|\+1 👉/.exec(shownAt(beside, tick))?.[0]), ['+1 👉', '+1 👉'], "and to another deployment's");
  }
  assert.match(path.basename(recordFile(m.home)), OWN_STATE, '--move-state carries the record');

  fs.rmSync(path.join(m.data, 'versions/0.9.2'), { recursive: true });
  assert.deepEqual([line('0.9.1'), words(await pane('0.9.1')).split('\n')[1]], [[], '⬆ Rational Trains 0.9.2 is available · you run 0.9.1'], 'removed since, it is only available');
});
