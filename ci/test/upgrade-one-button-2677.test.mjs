import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { stateDir } from '../../lib/files.mjs';
import { pollUntil } from '../../lib/supervise.mjs';
import { releasesDir, systemRoot } from '../../lib/system-root.mjs';
import { PLATFORMS } from '../../train/node-release.mjs';
import { CATCH_UP, catchUpStep, linesOf, pollsOn, readAfter, screenOf, stepsLeft, upgradeOf } from '../../train/ops/core/upgrade.mjs';
import { upgradeRuns } from '../../train/ops/node/posts.mjs';
import { recordSession, sessionsFolder } from '../../train/status/mcp-sessions.mjs';
import { beginUpgrade, endUpgrade, readUpgrade } from '../../train/upgrade-record.mjs';
import { BUGS, fixtureServer, FIXTURE, TABS } from '../ops-layout.mjs';
import { copySystem } from './fixtures/product.mjs';

const ROOT = systemRoot();
const PAGE = fs.readFileSync(path.join(ROOT, 'train/ops/index.html'), 'utf8');
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'one-button-2677-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const [N, N1, N2] = ['9.0.0', '9.1.0', '9.2.0'];
const PR = 'https://example.test/example/shop/pull/7';

const write = (file, text, mode) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, mode ? { mode } : undefined);
};
const read = (file) => fs.readFileSync(file, 'utf8');
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-C', cwd, ...args], { stdio: 'pipe' });
const lay = (home, version) => write(path.join(releasesDir(home), version, 'manifest.json'), `${JSON.stringify({ name: 'rational-trains', version, node: { version: '24.2.0', archives: Object.fromEntries(PLATFORMS.map((p) => [`node-v24.2.0-${p}.tar.gz`, 'aa'])) } }, null, 2)}\n`);

/** Deployments of the schedule, each a primary checkout and the dispatcher's worktree its schedule line runs. */
function machine(copies) {
  const home = fs.mkdtempSync(path.join(dir, 'home-'));
  for (const [id, version] of Object.entries(copies)) {
    const root = path.join(home, `product-${id}`);
    write(path.join(root, 'rational-trains/VERSION'), `${version}\n`);
    git(home, 'init', '-q', '-b', 'main', root);
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'one');
    git(root, 'worktree', 'add', '-q', '--detach', path.join(home, `dispatcher-${id}`));
    write(path.join(root, 'rational-trains.env'), `RT_DEPLOYMENT=${id}\nRT_GCP_PROJECT=none\n`);
  }
  const cron = Object.keys(copies).map((id) => `4-59/20 * * * * ${home}/dispatcher-${id}/rational-trains/train/dispatch.sh --tick >> /dev/null 2>&1  # #706 train dispatcher, deployment ${id}\n`).join('');
  write(path.join(home, 'bin/crontab'), `#!/bin/sh\ncat <<'EOF'\n${cron}EOF\n`, 0o755);
  return home;
}

/** The release's updater: it opens its pull request, waits for the file `go`, then activates the release. */
const UPDATER = `import fs from 'node:fs';
const home = process.env.HOME;
const root = process.argv[process.argv.indexOf('--root') + 1];
fs.appendFileSync(home + '/updates', root + '\\n');
console.log('stage: trial');
console.log('PR #7: ${PR}');
console.log('stage: checks');
while (!fs.existsSync(home + '/go')) await new Promise((r) => setTimeout(r, 20));
fs.writeFileSync(root.replace('product-', 'dispatcher-') + '/rational-trains/VERSION', '${N1}\\n');
console.log('stage: activation');
console.log(JSON.stringify({ state: 'updated', stage: 'activation', pr: 7, why: null, command: null }));
`;

/** The page's server in a process group of its own, as a service's is, on a free port. */
async function serve(product, env) {
  const child = spawn(process.execPath, [path.join(product, 'rational-trains/train/ops/server.mjs'), '--product', product, '--port', '0'], { env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => (out += d));
  const at = await pollUntil(async () => /Factory Center on (http:\S+)/.exec(out)?.[1] ?? null, { timeoutMs: 60_000, everyMs: 50 });
  assert.ok(at.value, out);
  const origin = new URL(at.value).origin;
  return {
    machine: async () => (await (await fetch(`${at.value}upgrade.json`)).json()).machine,
    press: async () => {
      const r = await fetch(`${at.value}upgrade`, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: '{"id":"all"}' });
      return [r.status, (await r.json()).refused ?? null];
    },
    kill: async () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      process.kill(-child.pid, 'SIGKILL');
      await once(child, 'exit');
    },
  };
}

// protects: [2677-e2dcc8] [2677-fca82a] an update started twice, or cut short or lost from the screen by the page's own server restarting (process)
test('[2677-e2dcc8] [2677-fca82a] the button starts one detached run, a second press starts none, and the run goes on and is read again after the server is killed', { timeout: 240_000 }, async () => {
  const home = machine({ shop: N });
  const copy = path.join(home, 'dispatcher-shop');
  copySystem(path.join(copy, 'rational-trains'), { tests: false });
  write(path.join(copy, 'rational-trains/VERSION'), `${N}\n`);
  lay(home, N1);
  const release = path.join(releasesDir(home), N1, 'rational-trains');
  write(path.join(release, 'VERSION'), `${N1}\n`);
  write(path.join(release, 'package.json'), '{"type":"module"}\n');
  write(path.join(release, 'bin/rt'), read(path.join(ROOT, 'bin/rt')), 0o755);
  write(path.join(release, 'train/rt.mjs'), `import { spawnSync } from 'node:child_process';\nprocess.exitCode = spawnSync(process.execPath, [${JSON.stringify(path.join(ROOT, 'train/rt.mjs'))}, ...process.argv.slice(2)], { stdio: 'inherit' }).status ?? 1;\n`);
  write(path.join(release, 'train/update.mjs'), UPDATER);
  write(path.join(release, 'train/catch-up.mjs'), '');
  write(path.join(releasesDir(home), '../runtimes/node-24.2.0/bin/node'), `#!/bin/sh\nexec '${process.execPath}' "$@"\n`, 0o755);
  write(path.join(home, 'bin/systemd-run'), '#!/bin/sh\nexit 1\n', 0o755);
  const snapshot = path.join(stateDir(home, 'shop'), 'snapshot.json');
  write(snapshot, '{}');
  fs.utimesSync(snapshot, new Date('2100-01-01'), new Date('2100-01-01'));
  const env = { ...process.env, HOME: home, XDG_CACHE_HOME: path.join(home, 'cache'), DISPATCH_CRONTAB: path.join(home, 'bin/crontab'), RT_TODO_LIST: '', PATH: [path.join(home, 'bin'), path.join(ROOT, 'ci/test/fixtures/no-gh'), process.env.PATH].join(path.delimiter) };
  for (const name of ['RT_DEPLOYMENT', 'RT_PRODUCT_ROOT']) delete env[name];
  const until = async (what, probed) => assert.ok(!(await pollUntil(async () => ((await probed()) ? true : null), { timeoutMs: 60_000, everyMs: 50 })).timedOut, what);

  let server = await serve(copy, env);
  try {
    const before = await server.machine();
    assert.deepEqual([before.to, before.laid, before.own, before.deployments, before.run], [N1, true, 'shop', [{ id: 'shop', version: N, behind: true }], null]);
    const refused = [409, `an update to ${N1} runs already: nothing was started`];
    assert.deepEqual([await server.press(), await server.press()], [[202, null], refused], 'pressed again before its run is on record');
    await until('the checks', async () => (await server.machine()).run?.deployments.shop.stage === 'checks');
    assert.deepEqual(await server.press(), refused);

    await server.kill();
    server = await serve(copy, env);
    const { run } = await server.machine();
    assert.deepEqual([run.live, run.by, run.deployments.shop.state, run.deployments.shop.stage], [true, 'person', 'running', 'checks']);
    assert.deepEqual(await server.press(), refused, 'the server that is started again knows of it');

    write(path.join(home, 'go'), '');
    await until('its end', async () => (await server.machine()).run.endedAt);
    const ended = await server.machine();
    assert.deepEqual([ended.run.deployments.shop.state, ended.deployments], ['updated', [{ id: 'shop', version: N1, behind: false }]]);
    assert.equal(read(path.join(home, 'updates')), `${path.join(home, 'product-shop')}\n`, 'one run');
  } finally {
    write(path.join(home, 'go'), '');
    await server.kill();
    if (readUpgrade(home)) await until('no run is left', () => !readUpgrade(home).live);
  }
});

const HOP = {
  source: 'example-owner/example-system', from: N, to: N1, latest: N1, current: false, releases: [N1], unpublished: 0, more: 2, changelog: 'https://example.test/CHANGELOG.md',
  you: [
    { id: 'update', text: `Update the copy to v${N1}`, command: 'node x', button: true, argv: ['node', 'x'] },
    { id: 'journal-tables', text: "Add the journal's new tables", command: 'bash y', button: true, argv: ['bash', 'y'] },
  ],
  system: [{ id: 'activation', text: 'The next tick activates it' }],
  new: [{ id: 'changelog:1', text: 'Read the new rule (#13)', breaking: true }, { id: 'changelog:2', text: 'A faster queue (#10)', breaking: false }],
};

/** The upgrade side of a page's server on `home`, its hop HOP's, its other commands noted, never run. */
function page(home, deployment, o = {}) {
  const calls = [];
  const run = async (command, args, opts) => (calls.push({ command, args, env: opts.env }), String(args[0]).endsWith('update-changes.mjs') ? { code: 0, out: JSON.stringify(args.includes('--from') ? (o.owed ?? HOP) : (o.hop ?? HOP)), err: '' } : (o.ran?.() ?? { code: 0, out: '', err: '' }));
  const u = upgradeRuns({ product: home, stateDir: () => stateDir(home, deployment), hub: null, log: () => {}, prefix: () => '', release: () => null, home, run, launch: async () => assert.fail('nothing is started'), ...o });
  const press = async (id) => {
    const r = await u.start(id);
    await r.after();
    return [r.status, r.body.refused ?? null];
  };
  return { calls, press, view: async () => /** @type {any} */ (await u.view(false)) };
}
const onSchedule = async (home, body) => {
  const was = process.env.DISPATCH_CRONTAB;
  process.env.DISPATCH_CRONTAB = path.join(home, 'bin/crontab');
  try {
    await body();
  } finally {
    if (was === undefined) delete process.env.DISPATCH_CRONTAB;
    else process.env.DISPATCH_CRONTAB = was;
  }
};

// protects: [2677-d7039c] a machine from before the installer left with a button that cannot start (integration)
test('[2677-d7039c] with no installed release, or a page whose deployment is not on the schedule, the steps from before are offered', async () => {
  const home = machine({ shop: N });
  await onSchedule(home, async () => {
    const p = page(home, 'shop');
    const read = await p.view();
    assert.equal(read.machine, null);
    assert.deepEqual(upgradeOf({ hop: read.hop, catchUp: read.catch_up, dir: read.dir }).you.map((s) => [s.id, s.button]), [['update', true], ['journal-tables', true], [CATCH_UP, true]]);
    const none = "no release is installed that moves this page's deployment: its steps on this screen update it";
    assert.deepEqual([await p.press('all'), await p.press('fetch')], [[409, none], [409, none]]);
    lay(home, N1);
    assert.equal((await p.view()).machine.to, N1);
    assert.equal((await page(home, 'elsewhere').view()).machine, null);
  });
  assert.match(PAGE, /return machine \? screenOf\(\{ \.\.\.read, machine, partsAt: V\?\.line\.meta\.snapshot_at \?\? null \}\) : upgradeOf\(read\);/);
});

// protects: an update offered for a release that is not here, or a fetch of another release than the one the button names (integration)
test('a release that is not installed is fetched first, and the button then updates to it', async () => {
  const home = machine({ shop: N });
  lay(home, N);
  await onSchedule(home, async () => {
    const answers = [{ code: 1, out: '', err: 'install.sh: https://reader:pass@mirror.test/node.tar.gz could not be read' }, { code: 0, out: 'laid', err: '' }];
    const p = page(home, 'shop', { ran: () => (answers.length === 1 && lay(home, N1), answers.shift()) });
    const screen = async () => {
      const r = await p.view();
      return screenOf({ machine: r.machine, hop: r.hop, runs: r.runs }).button;
    };
    assert.deepEqual([(await screen()).id, (await screen()).label], ['fetch', `Fetch ${N1}`]);
    assert.deepEqual(await p.press('all'), [409, `${N1} is not installed yet: fetch it first`]);
    assert.deepEqual(await p.press('fetch'), [202, null]);
    assert.equal((await screen()).why, 'It could not be fetched: install.sh: https://mirror.test/node.tar.gz could not be read', 'and no login of a mirror');
    await p.press('fetch');
    const fetched = p.calls.filter((c) => c.command === 'sh');
    assert.deepEqual(fetched.map((c) => [c.args, c.env]), Array(2).fill([[path.join(ROOT, 'bin/install.sh'), '--release-only'], { RT_VERSION: N1 }]));
    assert.deepEqual([(await screen()).id, (await screen()).label, (await screen()).why], ['all', `Update to ${N1}`, null]);
    assert.deepEqual(await p.press('fetch'), [409, `${N1} is installed already`]);
  });
});

// protects: a start that wrote no record read as an update that runs for ever, or as none at all (integration)
test('a start that ends before its run is on record says its last line, and the button is offered again', async () => {
  const home = machine({ shop: N });
  lay(home, N1);
  const log = path.join(home, 'upgrade-run.log');
  write(log, 'fetching\nrt upgrade: which deployments run here is not known\n');
  await onSchedule(home, async () => {
    const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], { stdio: ['pipe', 'ignore', 'ignore'] });
    const p = page(home, 'shop', { launch: async (o) => (assert.deepEqual([o.to, o.args], [N1, ['--all']]), { pid: child.pid, log }) });
    assert.deepEqual(await p.press('all'), [202, null]);
    const starting = await p.view();
    assert.deepEqual([starting.machine.start.state, pollsOn(starting), pollsOn(readAfter(starting, { unread: 'its server did not answer' }))], ['starting', true, true]);
    assert.deepEqual(screenOf({ machine: starting.machine, hop: starting.hop }).button, { id: 'all', label: `Updating to ${N1}…`, busy: true, why: null, moves: [] });
    assert.deepEqual(await p.press(CATCH_UP), [409, `an update to ${N1} runs already: press this once it has ended`], 'no other button beside it');
    child.stdin.end();
    await once(child, 'exit');
    const { machine: failed, hop } = await p.view();
    const { button } = screenOf({ machine: failed, hop });
    assert.deepEqual([button.label, button.busy, button.why], [`Update to ${N1}`, false, 'The last update did not start: rt upgrade: which deployments run here is not known']);
  });
});

const entry = (state, stage, more = {}) => ({ state, stage, since: '2026-12-24T08:00:00.000Z', from: N, to: N1, by: 'person', waits: null, pr: null, why: null, command: null, note: null, log: '/log', tail: null, ...more });
/** What the server says of a machine whose run left `deployments`; shop is the page's own. */
const recorded = (deployments, { live = false, behind = [], ...more } = {}) => ({
  to: N1, laid: true, own: 'shop', start: null, failure: null, owed: [], sessions: null,
  deployments: live ? [] : ['shop', 'blog'].map((id) => ({ id, version: behind.includes(id) ? N : N1, behind: behind.includes(id) })),
  run: deployments && { to: N1, by: 'person', process: null, startedAt: '2026-12-24T08:00:00.000Z', endedAt: live ? null : '2026-12-24T09:00:00.000Z', live, deployments }, ...more,
});

// protects: [2677-bf3c67] a stage drawn as done, or as waiting for the wrong thing, or a merge asked for with no link to it (unit)
test('[2677-bf3c67] each stage is drawn from the record: what is done, where it stands and what for, with the link of a merge and the train', () => {
  const pr = { number: 7, url: PR };
  const line = (e) => linesOf(recorded({ shop: e }))[0];
  const drawn = (e) => line(e).stages.map((s) => (s.state === 'ahead' ? '-' : s.said));
  const owner = { for: 'owner', what: 'your merge of PR #7', train: null };
  const merge = entry('waiting', 'merge', { pr, waits: owner, command: 'rt upgrade --deployment shop' });
  assert.deepEqual(drawn(merge), ['done', 'done', 'waiting for your merge', '-', '-']);
  assert.deepEqual(line(merge).stages.map((s) => s.url), [PR, null, PR, null, null]);
  assert.deepEqual([line(merge).next, line(merge).command], ['Merge the pull request, then press the button to go on', null]);
  const train = { for: 'run', what: 'train #12', train: 12 };
  assert.deepEqual(drawn(entry('waiting', null, { waits: train })), ['waiting for train #12', '-', '-', '-', '-']);
  assert.deepEqual(drawn(entry('waiting', 'activation', { waits: train })), ['done', 'done', 'done', 'waiting for train #12', '-']);
  assert.deepEqual(['person', 'hub'].map((by) => line(entry('waiting', null, { waits: train, by })).next), ['It goes on by itself once that has ended', 'Press the button to go on once that has ended']);
  const closed = line(entry('waiting', 'merge', { pr, waits: { ...owner, what: 'PR #7 is closed' }, why: 'PR #7 is closed', command: 'git branch -D x' }));
  assert.deepEqual([closed.stages[2].said, closed.why, closed.command], ['waiting for you', 'PR #7 is closed', 'git branch -D x'], 'no merge is asked for where none can be made');

  assert.deepEqual([drawn(entry('queued', null)), drawn(entry('running', 'trial')), drawn(entry('running', 'checks'))], [['its turn comes next', '-', '-', '-', '-'], ['running', '-', '-', '-', '-'], ['done', 'running', '-', '-', '-']]);
  for (const stage of ['node-link', 'journal-tables', 'journal-views', 'catch-up']) assert.deepEqual(drawn(entry('running', stage)), ['done', 'done', 'done', 'done', 'running'], stage);
  assert.deepEqual(drawn(entry('updated', null)), Array(5).fill('done'));
  const failed = line(entry('failed', 'checks', { why: 'the tests failed', command: 'gh pr merge 7' }));
  assert.deepEqual([failed.stages[1].state, failed.why, failed.command, failed.log], ['failed', 'the tests failed', 'gh pr merge 7', '/log']);
  const stopped = line(entry('stopped', 'checks'));
  assert.deepEqual([stopped.stages[1].said, stopped.command], ['stopped', 'rt upgrade --deployment shop'], 'the record holds no command for a run that was killed');

  const esc = (v) => String(v ?? '');
  const source = (name) => new RegExp(`^const ${name} = (.*);$`, 'm').exec(PAGE)?.[1];
  const outLink = new Function('esc', `return ${source('outLink')}`)(esc);
  const stageHtml = new Function('esc', 'outLink', 'STAGE_MARK', `return ${source('stageHtml')}`)(esc, outLink, new Function(`return ${source('STAGE_MARK')}`)());
  assert.ok(stageHtml(line(merge).stages[2]).includes(`Merge <b><a href="${PR}" target="_blank" rel="noopener">waiting for your merge</a></b>`));
  assert.ok(stageHtml(line(entry('waiting', null, { waits: train })).stages[0]).includes('<b>waiting for train #12</b>'));

  const old = recorded({ shop: entry('updated', null), blog: entry('failed', 'checks') }, { behind: ['shop'], to: N2 });
  assert.deepEqual(linesOf(old).map((l) => l.id), ['blog'], "the last release's update, done, is no progress of the next one");
});

// protects: [2677-a2ef3b] the changelog read as a list of tasks, all waiting, before anybody pressed anything (unit)
test('[2677-a2ef3b] before a run there is the one button and no step, and the changelog stands apart in its fold', () => {
  const screen = screenOf({ machine: recorded(null, { behind: ['shop', 'blog'] }), hop: HOP, catchUp: catchUpStep('c', N1), parts: [{ name: 'plugin', label: 'the plugin', version: N, by: 'you', text: 'x', command: null }], dir: '/p' });
  const { news, ...rest } = screen;
  assert.deepEqual([rest.title, rest.button.id, rest.button.moves.map((d) => d.id)], [`Update to ${N1}`, 'all', ['shop', 'blog']]);
  assert.deepEqual([rest.lines, rest.finish, rest.left, rest.itself], [[], null, [], []]);
  assert.doesNotMatch(JSON.stringify(rest), /waiting|new rule|faster queue/);
  assert.deepEqual([news.version, news.rows.map((r) => r.id), news.more], [N1, ['changelog:1', 'changelog:2'], 2]);
  assert.match(PAGE, /const newsHtml = \(n, source\) => `<details class="unews" data-key="u:news"><summary>What's new in \$\{esc\(n\.version\)\}<\/summary>/);
  const asked = { ...HOP, you: [...HOP.you, { id: 'checks-off', text: 'Run the deployment check', command: 'node z', button: false }] };
  assert.deepEqual(screenOf({ machine: recorded(null, { behind: ['shop'] }), hop: asked, dir: '/p' }).left, [{ id: 'checks-off', text: 'Run the deployment check', command: 'cd /p && node z' }], 'a reviewed step no run takes is not lost');
});

// protects: [2677-338b5d] a second button beside the first, one offered on a snapshot from before the run, or one that cannot do what it says (unit)
test('[2677-338b5d] Finish update shows only while a part it moves is behind after the run; the hub and a session are instructions with their command', () => {
  const part = (name, by = 'you') => ({ name, label: `the ${name}`, version: N, by, text: 'x', command: null });
  const parts = [part('checkout'), part('plugin'), part('hub'), part('mcp'), part('watchdog', 'system')];
  const current = { ...HOP, current: true, you: [], new: [] };
  const on = (machine, o = {}) => screenOf({ machine, hop: current, parts, partsAt: '2026-12-24T09:01:00.000Z', catchUp: catchUpStep('cd /p && node catch-up.mjs', N1), dir: '/p', ...o });
  const done = recorded({ shop: entry('updated', null) });
  const shown = on(done);
  assert.deepEqual([shown.button, shown.finish.id, shown.finish.label], [null, CATCH_UP, 'Finish update']);
  assert.deepEqual(shown.left.map((l) => [l.id, l.command]), [[`part:hub:${N}`, 'cd /p && node catch-up.mjs'], [`part:mcp:${N}`, '/mcp']]);
  assert.match(shown.left[0].text, /run this in a terminal$/);
  assert.deepEqual(shown.itself, ['the watchdog']);

  const hidden = {
    'before the run': on(recorded(null, { behind: ['shop'] })),
    'while it runs': on(recorded({ shop: entry('running', 'catch-up') }, { live: true })),
    'once this deployment is done and another still runs': on(recorded({ shop: entry('updated', null), blog: entry('running', 'checks') }, { live: true })),
    'while this deployment waits': on(recorded({ shop: entry('failed', 'catch-up') })),
    'on a snapshot from before its end': on(done, { partsAt: '2026-12-24T08:59:00.000Z' }),
    'with only what it cannot move behind': on(done, { parts: [part('hub'), part('mcp')] }),
  };
  for (const [when, screen] of Object.entries(hidden)) assert.equal(screen.finish, null, when);
  assert.equal(hidden['on a snapshot from before its end'].reading, true);
  assert.equal(on(done, { parts: [] }), null, 'nothing is behind, so nothing is asked');
  const elsewhere = on(recorded({ shop: entry('updated', null), blog: entry('waiting', 'merge', { waits: { for: 'owner', what: 'your merge of PR #7', train: null } }) }));
  assert.deepEqual([elsewhere.button.label, elsewhere.finish.id], [`Update to ${N1}`, CATCH_UP], 'another deployment that waits holds neither');
  const ran = on(done, { runs: { [CATCH_UP]: { to: N1, state: 'refused', why: 'not moved', at: 'x' } } });
  assert.deepEqual([ran.finish.state, ran.finish.why], ['refused', 'not moved']);
});

// protects: a reviewed step told only before the update that makes it due, or a reconnect asked of a session whose checkout holds the old copy (integration)
test('after the run the screen still asks for the steps of the hop it made, and tells each session behind by what it needs', async () => {
  const home = machine({ shop: N1 });
  lay(home, N1);
  beginUpgrade(home, { to: N1, by: 'person', queued: { shop: entry('updated', null) }, kept: [] });
  endUpgrade(home);
  recordSession(sessionsFolder(home), { pid: process.pid, version: N, client: 'claude-code', state: stateDir(home, 'shop') });
  const current = { ...HOP, from: N1, current: true, you: [], new: [] };
  const owed = { ...HOP, you: [...HOP.you, { id: 'checks-off', text: 'Run the deployment check', command: 'node z', button: false }] };
  await onSchedule(home, async () => {
    const p = page(home, 'shop', { hop: current, owed, release: () => N1 });
    const { machine: m, hop } = await p.view();
    const check = { id: 'checks-off', text: 'Run the deployment check', command: 'cd /p && node z' };
    assert.equal(screenOf({ machine: m, hop, dir: '/p' }), null, 'the header asks for nothing');
    assert.deepEqual(stepsLeft({ steps: m.owed, dir: '/p' }), [check]);
    const mcp = { name: 'mcp', label: 'the status MCP of 1 open session', version: N, by: 'you', text: 'reconnect it', command: null };
    const { left } = screenOf({ machine: m, hop, parts: [mcp], partsAt: '2100-01-01T00:00:00.000Z', dir: '/p' });
    assert.deepEqual([left[0], left.length, left[1].command], [check, 2, null]);
    assert.match(left[1].text, new RegExp(`^The session pid ${process.pid}, on ${N}: its checkout .* so a reconnect loads .*: that checkout reaches ${N1} by its own merge of main$`));
    await p.view();
    assert.equal(p.calls.filter((c) => c.args.includes('--from')).length, 1, 'read once for a run');
  });
  assert.match(PAGE, /linesHtml\(linesOf\(r\.machine\)\) \+ leftHtml\(stepsLeft\(\{ steps: r\.machine\.owed, dir: r\.dir \}\), r\.hop\?\.source\)/);
});

// protects: a part shown as behind until the next snapshot once a run has moved it (integration)
test('once a run has ended the snapshot is written again, once', async () => {
  const home = machine({ shop: N1 });
  lay(home, N1);
  beginUpgrade(home, { to: N1, by: 'person', queued: { shop: entry('updated', null) }, kept: [] });
  await onSchedule(home, async () => {
    const p = page(home, 'shop');
    const writes = () => p.calls.filter((c) => String(c.args[0]).endsWith('snapshot.mjs')).length;
    await p.view();
    assert.equal(writes(), 0, 'the run is live');
    endUpgrade(home);
    await p.view();
    await p.view();
    assert.equal(writes(), 1);
  });
});

// protects: [2677-d35314] the screen left out of the layout check, or measured with nothing on it (integration)
test('[2677-d35314] the layout check opens the upgrade screen at each of its widths, a line in every state on it, and fails one that does not wrap', async () => {
  assert.ok(TABS.includes('upgrade'));
  const server = await fixtureServer(JSON.parse(read(FIXTURE)));
  try {
    const { machine: m, hop } = await (await fetch(`${server.hub}upgrade.json`)).json();
    const { lines, left, news } = screenOf({ machine: m, hop, dir: '/p' });
    assert.deepEqual([lines.map((l) => l.state), left.length, news.rows.length], [['updated', 'waiting', 'waiting', 'failed', 'stopped'], 1, 2]);
  } finally {
    server.close();
  }
  const bug = BUGS["the upgrade screen's stages in one row that never wraps"];
  for (const name of ['ustages', 'ustage']) assert.ok(bug.includes(`.${name} {`) && PAGE.includes(`.${name}{`), name);
});

// protects: room for the update on a phone taken from the usage reading's age, or from "unread" and "not read yet"
test('on a phone a stale usage reading gives up its bars, never its age or why there is none', () => {
  assert.doesNotMatch(PAGE, /#usage[^{},]*\.faint\)?\{[^}]*display:none/);
  assert.match(PAGE, /@media \(max-width:520px\)\{[^\n]*#usage:has\(> \.gauge\):has\(> \.faint\) \.g\{display:none\}/);
});
