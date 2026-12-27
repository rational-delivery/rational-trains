// protects: #2214 the operator's whole upgrade over skipped releases, each car of train 0.8.5 as built, on one fixture deployment
import { REPO } from '../../lib/test-names.mjs';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { formatRecord } from '../copy-integrity.mjs';
import { artifactFiles } from '../../lib/release-names.mjs';
import { config } from '../../lib/config.mjs';
import { activationFile, readJson, stateDir } from '../../lib/files.mjs';
import { folderTransport, inbox } from '../../lib/inbox.mjs';
import { loadSettings, PRODUCT_FILE } from '../../lib/settings.mjs';
import { PUBLIC_SOURCE } from '../../lib/system-root.mjs';
import { ledgerFile, readLedger, readLeft, writeLedger } from '../../lib/update-migrations.mjs';
import { ingestInbox } from '../../quality/ingest-inbox.mjs';
import { activate } from '../../train/activate.mjs';
import { closuresOf } from '../../train/finding-closes.mjs';
import { tellHealth } from '../../train/health-told.mjs';
import { HUB_UNIT, hubPlaces, hubRecord } from '../../train/machine.mjs';
import { messagesOf } from '../../train/notify-decisions.mjs';
import { activationStop } from '../../train/ops/core/components.mjs';
import { actOnFinding } from '../../train/ops/core/messages.mjs';
import { upgradeOf } from '../../train/ops/core/upgrade.mjs';
import { autopilotNow } from '../../train/plan-digest.mjs';
import { publishPublic } from '../../train/queue-artifacts.mjs';
import { profileFile } from '../../train/say.mjs';
import { build } from '../../train/snapshot.mjs';
import { healthOf, journalUnread, snapshotReads } from '../../train/status/health-view.mjs';
import { sessionsFolder } from '../../train/status/mcp-sessions.mjs';
import { autopilotAt } from '../../train/tripwire.mjs';
import { runCommand } from '../../train/update-trial.mjs';
import { linesOf } from '../../train/watch/trains-line.mjs';
import { copySystem } from './fixtures/product.mjs';

const DIR = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'upgrade-hop-2214-')));
const HOME = path.join(DIR, 'home');
const BIN = path.join(DIR, 'bin');
const BOX = path.join(DIR, 'inbox');
const GH_STATE = path.join(DIR, 'gh-state.json');
const GITCONFIG = path.join(DIR, 'gitconfig');
const BUS_DOWN = path.join(DIR, 'bus-down');
const COLUMN_MISSING = path.join(DIR, 'column-missing');
for (const d of [HOME, BIN, BOX]) fs.mkdirSync(d, { recursive: true });

const [FROM, SKIPPED, OUT, NEXT] = ['0.8.4', '0.8.5', '0.8.6', '0.8.7'];
const OWNER = 'made-owner';
const REPAIR = '0.8.5 machine factory-hub-repair';
const READY = 41;
const RED = "the journal's new column: not yet on 1 of 36 tables: bash rational-trains/quality/setup.sh --tables (anyone may run it), before this deployment's first write";
const CHANGELOG = [
  '# Changelog', '',
  `## ${NEXT} — 2026-12-14`, '', 'Breaking:', '', '- **The column adds itself** (#3): the activation adds it.', '', '- **A faster upgrade screen** (#4).', '',
  `## ${OUT} — 2026-12-13`, '', 'Breaking:', '', '- **The old flag is gone** (#5): `--old` is refused.', '', '- **A clearer notice** (#6).', '',
  `## ${SKIPPED} — 2026-12-12`, '', 'Breaking:', '', '- **A new journal column** (#1): add it by hand.', '- **An old flag** (#2): pass `--old` to keep the old order.', '', '- **A fix in a release never published** (#7).', '',
  `## ${FROM} — 2026-12-11`, '', '- **Installed** (#8).', '',
].join('\n');
// #2208: the reviewed notes these releases bring, laid in the fixture's copy as a release lays its own.
const NOTES = [
  { version: SKIPPED, match: 'A new journal column', id: 'fixture-column', kind: 'you', text: 'Add the new journal column' },
  { version: NEXT, match: 'The column adds itself', id: 'fixture-column', kind: 'system', text: 'The activation adds the new journal column' },
  { version: SKIPPED, match: 'An old flag', id: 'fixture-flag', kind: 'you', text: 'Pass --old' },
  { version: OUT, match: 'The old flag is gone', id: 'fixture-flag-gone', kind: 'new', removes: ['fixture-flag'] },
];

fs.writeFileSync(path.join(BIN, 'gh'), `#!${process.execPath}
const fs = require('node:fs');
const state = JSON.parse(fs.readFileSync(${JSON.stringify(GH_STATE)}, 'utf8'));
const argv = process.argv.slice(2);
const fail = (m) => { process.stderr.write(m + '\\n'); process.exit(1); };
const out = (v) => { process.stdout.write(typeof v === 'string' ? v : JSON.stringify(v)); process.exit(0); };
const source = (r) => state.sources[r] || fail('gh: Not Found (HTTP 404)');
if (argv[0] === 'api') {
  const at = argv.slice(1).find((a) => a === 'user' || a.startsWith('repos/'));
  if (at === 'user') out(state.user);
  const m = /^repos\\/([^/]+\\/[^/?]+)\\/(.*)$/.exec(at || '') || fail('gh: Not Found (HTTP 404)');
  const s = source(m[1]);
  if (m[2].startsWith('git/matching-refs/tags/')) out(s.tags.map((t) => 'refs/tags/' + t + '\\n').join(''));
  const log = /^contents\\/CHANGELOG\\.md\\?ref=(.+)$/.exec(m[2]);
  if (log && s.tags.includes(log[1])) out(fs.readFileSync(state.changelog, 'utf8'));
  fail('gh: Not Found (HTTP 404)');
}
if (argv[0] === 'release' && argv[1] === 'view') {
  const s = source(argv[argv.indexOf('--repo') + 1]);
  if (!s.releases.includes(argv[2])) fail('release not found');
  out({ isDraft: false, isImmutable: true, assets: state.assets[argv[2]].map((name) => ({ name })) });
}
fail('the stand-in gh has no ' + argv.join(' '));
`, { mode: 0o755 });
fs.writeFileSync(path.join(BIN, 'systemctl'), `#!/bin/sh\ncase "$*" in *show*) if [ -e '${BUS_DOWN}' ]; then echo 'Failed to connect to bus: No medium found' >&2; exit 1; fi ;; esac\nexit 0\n`, { mode: 0o755 });
fs.writeFileSync(path.join(BIN, 'crontab'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });

const ORIGIN = path.join(DIR, 'origin.git');
const FACTORY = path.join(DIR, 'factory.git');
const TODO = path.join(DIR, 'todo.git');
fs.writeFileSync(GITCONFIG, `[url "${ORIGIN}"]\n\tinsteadOf = https://github.com/${REPO}.git\n`);
Object.assign(process.env, {
  HOME,
  PATH: `${BIN}${path.delimiter}${process.env.PATH}`,
  GIT_CONFIG_GLOBAL: GITCONFIG,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_ALLOW_PROTOCOL: 'file',
  GIT_TERMINAL_PROMPT: '0',
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.com',
  RT_GCP_PROJECT: 'none',
  RT_INBOX: `folder:${BOX}`,
  RT_SERVICES_STAND_IN: '1',
  RT_PLATFORM_STANDIN: 'linux',
});
for (const k of ['RT_PRODUCT_ROOT', 'DISPATCH_STATE_DIR', 'DISPATCH_CHECKOUT', 'DISPATCH_WORKTREE', 'RT_TODO_LIST', 'RT_QUALITY_OFF', 'RT_HUB_SUPERVISED']) delete process.env[k];

const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const read = (/** @type {string} */ f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null);
const until = async (/** @type {() => Promise<unknown> | unknown} */ done, /** @type {string} */ what, ms = 60_000) => {
  for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 200))) {
    const v = await done();
    if (v) return v;
    if (Date.now() > end) throw new Error(`not in ${ms / 1000} s: ${what}`);
  }
};

/** @param {string[]} open the public source's releases, each with its artifact */
function sources(open) {
  const changelog = path.join(DIR, 'CHANGELOG.md');
  fs.writeFileSync(changelog, CHANGELOG);
  const assets = Object.fromEntries([FROM, SKIPPED, OUT, NEXT].map((v) => [`v${v}`, artifactFiles(v)]));
  fs.writeFileSync(GH_STATE, JSON.stringify({ changelog, user: { id: 4242, login: OWNER }, assets, sources: { [PUBLIC_SOURCE]: { tags: open, releases: [...open] } } }));
}
const ghRun = (/** @type {string[]} */ args) => spawnSync(path.join(BIN, 'gh'), args, { encoding: 'utf8' });
/** @param {string[]} args */
const gh = (args) => {
  const r = ghRun(args);
  if (r.status !== 0) throw Object.assign(new Error(`gh ${args.join(' ')} failed: ${r.stderr}`), { stderr: r.stderr, status: r.status });
  return r.stdout;
};

const WORK = path.join(DIR, 'work');
const PRIMARY = path.join(DIR, 'primary');
const WT = path.join(DIR, 'rt-dispatcher');
const SYS = path.join(PRIMARY, 'rational-trains');
const ENV_FILE = path.join(PRIMARY, 'rational-trains.env');
fs.cpSync(fileURLToPath(new URL('fixtures/blank-product', import.meta.url)), WORK, { recursive: true });
copySystem(path.join(WORK, 'rational-trains'), { tests: false });
fs.writeFileSync(path.join(WORK, 'rational-trains', 'VERSION'), `${FROM}\n`);
const changes = path.join(WORK, 'rational-trains', 'train', 'update-changes.mjs');
fs.writeFileSync(changes, fs.readFileSync(changes, 'utf8').replace('export const HOP_NOTES = Object.freeze([', `export const HOP_NOTES = Object.freeze([\n  ...${JSON.stringify(NOTES)},`));
fs.appendFileSync(path.join(WORK, PRODUCT_FILE), `RT_GCP_PROJECT=none\nRT_REPO_OWNER=${REPO.split('/')[0]}\nRT_REPO_NAME=${REPO.split('/')[1]}\n`);
fs.writeFileSync(path.join(WORK, 'rational-trains.copy'), formatRecord({ source: PUBLIC_SOURCE, commit: 'c0ffee0', files: new Map([['rational-trains/VERSION', 'a'.repeat(64)]]) }));
git(DIR, 'init', '-q', '-b', 'main', WORK);
git(WORK, 'add', '-A');
git(WORK, 'commit', '-qm', `the copy at ${FROM}`);
const C0 = git(WORK, 'rev-parse', 'HEAD');
git(DIR, 'clone', '-q', '--bare', WORK, ORIGIN);
git(WORK, 'remote', 'add', 'origin', ORIGIN);
git(DIR, 'clone', '-q', `https://github.com/${REPO}.git`, PRIMARY);
fs.writeFileSync(ENV_FILE, `RT_INBOX=folder:${BOX}\n`);
fs.appendFileSync(path.join(PRIMARY, '.git', 'info', 'exclude'), 'rational-trains.env\n');
git(PRIMARY, 'worktree', 'add', '-q', '--detach', WT, C0);
for (const bare of [FACTORY, TODO]) git(DIR, 'init', '-q', '--bare', bare);
const DISPATCH_ENV = path.join(HOME, '.config', 'rt-train', 'dispatch.env');
fs.mkdirSync(path.dirname(DISPATCH_ENV), { recursive: true });
fs.writeFileSync(DISPATCH_ENV, "# the machine's own\n");
writeLedger(ledgerFile(HOME, null), (x) => Object.assign(x, { migrated: FROM, applied: { '0.8.0 machine factory-hub': '2026-12-01T00:00:00.000Z' } }));
fs.writeFileSync(activationFile(HOME, null), `${JSON.stringify({ version: FROM, sha: C0, at: '2026-12-11T10:00:00.000Z', caller: 'install' })}\n`);
fs.writeFileSync(profileFile(HOME), `${JSON.stringify({ id: 'op-2a0b7c1d' })}\n`);
sources([`v${FROM}`, `v${OUT}`]);

/** @param {string} rel */
const copyModule = (rel) => import(pathToFileURL(path.join(SYS, rel)).href);
const node = (/** @type {string} */ tool, /** @type {string[]} */ args, o = {}) => spawnSync(process.execPath, [path.join(SYS, tool), ...args], { encoding: 'utf8', cwd: PRIMARY, ...o });

/** @param {import('node:child_process').ChildProcess} child @param {RegExp} re */
const said = (child, re) =>
  new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`no ${re} in 30 s: ${out}`)), 30_000);
    const seen = (/** @type {Buffer} */ d) => {
      out += d;
      const m = re.exec(out);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    };
    child.stdout?.on('data', seen);
    child.stderr?.on('data', seen);
  });

/** @type {import('node:child_process').ChildProcess[]} */
const kids = [];
async function startHub() {
  const child = spawn(process.execPath, [path.join(SYS, 'train', 'ops', 'hub.mjs'), '--product', PRIMARY, '--port', '0'], { cwd: PRIMARY, env: { ...process.env, RT_HUB_SUPERVISED: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  kids.push(child);
  const at = /** @type {string} */ (await said(child, /Factory Center hub on (http:\/\/127\.0\.0\.1:\d+\/)/));
  return { child, at, exited: new Promise((resolve) => child.once('exit', (code) => resolve(code))) };
}
/** @type {Awaited<ReturnType<typeof startHub>>} */
let hub;
// A connection of its own per request: a kept-alive one the hub has just closed fails a reuse (UND_ERR_SOCKET).
const request = (/** @type {string | URL} */ url, /** @type {RequestInit} */ init = {}) =>
  /** @type {Promise<Response>} */ (
    new Promise((resolve, reject) => {
      const req = http.request(url, { method: init.method ?? 'GET', headers: /** @type {Record<string, string>} */ (init.headers ?? {}), agent: false }, (res) => {
        /** @type {Buffer[]} */
        const parts = [];
        res.on('data', (d) => parts.push(d));
        const headers = Object.entries(res.headers).flatMap(([k, v]) => (typeof v === 'string' ? [[k, v]] : []));
        res.on('end', () => resolve(new Response([204, 304].includes(Number(res.statusCode)) ? null : Buffer.concat(parts), { status: res.statusCode, headers })));
        res.on('error', reject);
      });
      req.on('error', reject);
      req.end(typeof init.body === 'string' ? init.body : undefined);
    })
  );
const page = (/** @type {string} */ p, /** @type {RequestInit} */ init = {}) => request(`${hub.at}d/first/${p}`, init);
const hubJson = async () => (await request(`${hub.at}hub.json`)).json();
const upgradeJson = async (fresh = false) => (await page(`upgrade.json${fresh ? '?fresh=1' : ''}`)).json();
const fromPage = (/** @type {string} */ u, /** @type {RequestInit} */ init) => request(new URL(u, `${hub.at}d/first/`), { ...init, headers: { ...init.headers, origin: new URL(hub.at).origin } });
/** @param {string} id */
async function pressed(id) {
  const r = await fromPage('upgrade', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }) });
  assert.equal(r.status, 202, await r.text());
  return until(async () => {
    const run = (await upgradeJson()).runs?.[id];
    return run && run.state !== 'running' ? run : null;
  }, `the step ${id} ends`, 120_000);
}

function session() {
  const env = { ...process.env };
  const child = spawn(process.execPath, [path.join(SYS, 'train', 'status', 'mcp-server.mjs'), '--product', PRIMARY], { cwd: PRIMARY, env, stdio: ['pipe', 'pipe', 'ignore'] });
  kids.push(child);
  /** @type {Map<number, (reply: any) => void>} */
  const waiting = new Map();
  readline.createInterface({ input: /** @type {import('node:stream').Readable} */ (child.stdout) }).on('line', (line) => {
    const reply = JSON.parse(line);
    waiting.get(reply.id)?.(reply);
  });
  let id = 0;
  const rpc = (/** @type {string} */ method, /** @type {object} */ params) =>
    /** @type {Promise<any>} */ (
      new Promise((resolve) => {
        id += 1;
        waiting.set(id, resolve);
        child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      })
    );
  const ready = rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } });
  return { child, ready, ask: async (/** @type {string} */ name, args = {}) => (await rpc('tools/call', { name, arguments: args })).result };
}

/** @type {ReturnType<typeof session>} */
let mcp;
before(async () => {
  hub = await startHub();
  mcp = session();
  await mcp.ready;
});
after(async () => {
  const live = kids.filter((c) => c.exitCode === null && c.signalCode === null);
  await Promise.all(live.map((c) => new Promise((resolve) => (c.once('exit', resolve), c.kill('SIGKILL')))));
  fs.rmSync(DIR, { recursive: true, force: true, maxRetries: 5 });
});

const AT = '2026-12-13T10:00:00.000Z';
const NOW = new Date('2026-12-13T10:05:00.000Z');
const QUIET = { now: NOW, clock: null, health: { from: '/s/health.json', value: null }, beats: { from: '/s', value: [] }, log: { from: '/l/dispatcher.log', value: '' }, paused: { from: '/s/p.json', value: null }, journal: { from: 'the SQLite journal' }, pull: { from: '/s', value: { record: null } }, schedule: { from: 'the crontab', value: { scripts: [], primary: '/p' } }, ...journalUnread('not read in this walk') };

/** @param {number[]} ready trains whose go is half ticked */
async function snapshotNow(ready = [READY]) {
  const [{ readVersions }, { cronLine }] = await Promise.all([copyModule('train/watch/rt-version.mjs'), copyModule('train/dispatch-cron.mjs')]);
  const crontabText = `${cronLine({ worktree: WT, cronLog: path.join(DIR, 'dispatch.log'), deployment: null })}\n`;
  const versions = readVersions({ root: PRIMARY, system: { root: PRIMARY, prefix: 'rational-trains/' }, versionFile: 'rational-trains/VERSION', crontabText, deployment: null, reading: null });
  const rows = { trains: ready.map((n) => ({ train_issue: String(n), state: 'ready', state_at: AT, kind: 'standard', short_name: 'Next', version: '1.2.0', arrived_at: null })) };
  const inputs = ready.map((n) => ({ train_issue: String(n), input: 'go', value: 'x-', said_at: AT }));
  const status = { rows: { ...rows, cars: [], reviews: [], tests: [], costs: [], steps: [], gates: [], handbacks: [], roles: [], events: [], inputs }, error: null };
  const state = { by: 'reader', at: AT, repo: REPO, deployment: null, rowsAt: AT, journalError: null, dispatcher: null, beats: {}, lanes: {}, versions, closeoutReviewers: null, inputs: null, inputsAt: AT, inputsReadAt: AT, status, inbox: { rows: [], at: AT, error: null }, productLabel: null, systemName: 'Example Trains', telemetry: null, activation: activationStop(readJson(activationFile(HOME, null), null)), paused: null, previous: null, question: null };
  return build(rows, /** @type {any} */ (state));
}
const goAdvice = (/** @type {any} */ snap) => snap.status.waiting.find((/** @type {any} */ w) => w.kind === 'go');
const versionFinding = (/** @type {any} */ snap) => healthOf({ ...QUIET, ...snapshotReads(snap, '/s/snapshot.json', null) }).findings.find((/** @type {any} */ f) => f.signal === 'version');

/** #2210: the tick's update notice. @param {Date} now */
async function notice(now) {
  const { noticeStep } = await copyModule('train/update-changes.mjs');
  /** @type {[string, any][]} */
  const pushed = [];
  const line = noticeStep({ root: PRIMARY, gh, notify: (/** @type {string} */ m, /** @type {any} */ about) => (pushed.push([m, about]), true), state: path.join(stateDir(HOME, null), 'tick-state.json'), now, dry: false, home: HOME, deployment: null, product: () => 'EXAMPLE' });
  return { line, pushed };
}

/** @param {object} o */
async function updater(o) {
  const { update } = await copyModule('train/update.mjs');
  /** @type {string[]} */
  const lines = [];
  const code = await update({ root: PRIMARY, home: HOME, env: process.env, gh, log: (/** @type {unknown} */ l) => lines.push(String(l)), deployment: null, ...o });
  return { code, text: lines.join('\n') };
}

test('[2214-6a69e5] the notice, the upgrade screen and the updater agree on one merged hop over a skipped release, before and after the queue publishes the next', { timeout: 180_000 }, async () => {
  assert.deepEqual([(await mcp.ask('todo')).structuredContent.behind], [undefined], 'the open session runs its copy');
  const cli = node('train/update-changes.mjs', ['--hop', '--json', '--root', PRIMARY]);
  assert.equal(cli.status, 0, cli.stderr);
  const hop = JSON.parse(cli.stdout);
  const served = await upgradeJson();
  assert.deepEqual(served.hop, hop, "the screen serves the tool's own hop");
  assert.deepEqual([hop.from, hop.to, hop.releases, hop.unpublished], [FROM, OUT, [OUT], 1], `${SKIPPED}, never published, is crossed and never named a target`);
  assert.deepEqual(hop.you.map((/** @type {any} */ s) => [s.id, s.command]), [['update', `node rational-trains/train/update.mjs --to v${OUT}`], ['fixture-column', null]]);
  assert.ok(!JSON.stringify(hop).includes('fixture-flag'), `a step ${SKIPPED} adds and ${OUT} removes is left out`);
  assert.ok(hop.new.some((/** @type {any} */ n) => /never published/.test(n.text)), "the skipped release's changes count");
  assert.deepEqual([served.catch_up.label, served.catch_up.to], ['Finish update', OUT]);
  const offered = await notice(new Date('2026-12-13T08:00:00Z'));
  assert.deepEqual(offered.pushed.map(([m]) => m), [`Rational Trains ${OUT} is out; EXAMPLE is on ${FROM}: 5 changes, 3 breaking. To update: node rational-trains/train/update.mjs --to v${OUT}`]);
  assert.match((await updater({ check: true })).text, new RegExp(`target ${OUT} \\(${PUBLIC_SOURCE}\\)`));
  const early = await updater({ to: `v${NEXT}`, yes: true });
  assert.equal(early.code, 2, early.text);
  assert.match(early.text, new RegExp(`v${NEXT} is no release ${PUBLIC_SOURCE} published`));

  /** @type {string[]} */
  const ran = [];
  const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => {
    ran.push([cmd, ...args].join(' '));
    if (cmd === 'git' && args[0] === 'ls-remote') return [FROM, SKIPPED, OUT, NEXT].map((v) => `${'a'.repeat(40)}\trefs/tags/v${v}`).join('\n');
    if (args[0]?.endsWith('move/publish.mjs') && args.includes('--author')) {
      const s = JSON.parse(fs.readFileSync(GH_STATE, 'utf8'));
      const tag = args[args.indexOf('--tag') + 1];
      s.sources[PUBLIC_SOURCE].tags.push(tag);
      s.sources[PUBLIC_SOURCE].releases.push(tag);
      fs.writeFileSync(GH_STATE, JSON.stringify(s));
    }
    return '';
  };
  /** @type {string[]} */
  const logs = [];
  const ghr = (/** @type {string[]} */ args) => {
    const r = ghRun(args);
    return { status: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
  };
  assert.equal(publishPublic({ tag: `v${NEXT}`, sh, gh: ghr, log: (l) => logs.push(l), from: FACTORY, verified: true, owners: () => [OWNER] }), true, logs.join('\n'));
  assert.deepEqual(ran.filter((c) => c.includes('move/publish.mjs')), [`node move/publish.mjs --dry-run --tag v${NEXT}`, `node move/publish.mjs --tag v${NEXT} --author 4242+${OWNER}@users.noreply.github.com`], `only ${NEXT}: ${SKIPPED} lies below the public source's newest`);

  const published = (await upgradeJson(true)).hop;
  assert.deepEqual([published.from, published.to, published.releases, published.unpublished], [FROM, NEXT, [OUT, NEXT], 1]);
  assert.ok(!published.you.some((/** @type {any} */ s) => s.id === 'fixture-column') && published.system.some((/** @type {any} */ s) => s.id === 'fixture-column' && /activation adds/.test(s.text)), `${NEXT} automates the step ${SKIPPED} gave the operator`);
  const next = await notice(new Date('2026-12-15T08:00:00Z'));
  assert.match(next.pushed[0]?.[0] ?? '', new RegExp(`^Rational Trains ${NEXT} is out; .* --to v${NEXT}$`));
  assert.match((await updater({ check: true })).text, new RegExp(`target ${NEXT} \\(${PUBLIC_SOURCE}\\)`));
});

/** @param {string} version */
function merged(version) {
  fs.writeFileSync(path.join(WORK, 'rational-trains', 'VERSION'), `${version}\n`);
  git(WORK, 'commit', '-qam', `Update Rational Trains to v${version}`);
  git(WORK, 'push', '-q', 'origin', 'HEAD:main');
  return git(WORK, 'rev-parse', 'HEAD');
}
let C1 = '';
const OK = (/** @type {string} */ stdout, status = 0) => ({ status, stdout, stderr: '' });
const HEALTH_OK = OK(`${JSON.stringify({ verdict: 'health_passed', line: 'health: passed', paused: null })}\n`);
function tick() {
  /** @type {(cmd: string, args: string[], options?: any) => any} */
  const run = (cmd, args, options = {}) => {
    const tool = String(args[0] ?? '');
    if (tool.endsWith('train/deployment.mjs')) return String(args.at(-1)) !== WT && fs.existsSync(COLUMN_MISSING) ? OK(`  ✅ the settings load\n  ❌ ${RED}\n`, 1) : OK('  ✅ the settings load\n');
    if (tool.endsWith('ci/system-smoke.mjs')) return OK('system smoke: ok, 7 checks\n');
    if (tool.endsWith('train/update-health.mjs')) return HEALTH_OK;
    return runCommand(cmd, args, options);
  };
  const env = { ...process.env, DISPATCH_CHECKOUT: PRIMARY, DISPATCH_WORKTREE: WT, DISPATCH_CRONTAB: path.join(BIN, 'crontab') };
  return activate({ caller: 'tick', run, env, home: HOME, deployment: null, now: () => new Date('2026-12-13T10:00:00Z') });
}

test('[2214-6a69e5] the go waits on the activation, which fails with its whole reason where the operator looks, then succeeds after the recovery and lays the hub the old key left out', { timeout: 300_000 }, async () => {
  C1 = merged(NEXT);
  git(PRIMARY, 'fetch', '-q', 'origin');
  assert.equal(goAdvice(await snapshotNow()).upgrade, `no train runs: the next tick tries to activate ${NEXT} before it dispatches #${READY}, which rides ${NEXT} only if that activation succeeds, else ${FROM}`);
  fs.writeFileSync(COLUMN_MISSING, '');
  const PAST = new Date('2026-01-01T00:00:00Z');
  for (const f of [ENV_FILE, DISPATCH_ENV]) fs.utimesSync(f, PAST, PAST);

  const failed = tick();
  assert.deepEqual([failed.code, failed.state, failed.step, git(WT, 'rev-parse', 'HEAD')], [1, 'failed', 'check', C0], failed.lines.join('\n'));
  const record = readJson(activationFile(HOME, null), null);
  assert.deepEqual([record.version, record.failed.version, record.failed.sha, record.failed.why], [FROM, NEXT, C1, `❌ ${RED}`]);
  const snap = await snapshotNow();
  const go = goAdvice(snap);
  assert.equal(go.upgrade, `the activation of ${NEXT} failed at its step check: each tick tries again before it dispatches #${READY}, and while it fails the dispatcher stays on ${FROM}; #${READY}'s release is fixed only when it starts`);
  assert.equal(messagesOf([go], [], [go])[0].text.split('\n')[2], `  the upgrade: ${go.upgrade}`, "the go's push says it whole");
  assert.deepEqual(versionFinding(snap).what.split('\n').slice(1), [`its activation of ${NEXT} failed at its step check:`, `❌ ${RED}`, 'run:', 'bash rational-trains/quality/setup.sh --tables']);
  assert.deepEqual(linesOf([await snapshotNow([])], NOW).map((r) => [r.line, r.holds]), [['🚅 ❌ activation failed', true]]);
  const told = await notice(new Date('2026-12-15T09:00:00Z'));
  assert.deepEqual(told.pushed[0]?.[0].split('\n'), [
    `Rational Trains ${NEXT}: its activation failed at its step check; the release before it stays installed, and each tick tries again.`,
    `❌ ${RED}`,
    'Run:',
    'bash rational-trains/quality/setup.sh --tables',
    `Nothing else of the upgrade ${FROM} → ${NEXT} waits on you.`,
    `The upgrade screen: ${hub.at}d/first/#upgrade`,
  ]);
  const refused = await pressed('catch-up');
  assert.equal(refused.state, 'refused');
  assert.match(refused.why, new RegExp(`not moved to origin/main: origin/main brings Rational Trains ${NEXT} at ${C1.slice(0, 8)}, whose activation failed at its step check`));
  assert.equal(git(PRIMARY, 'rev-parse', 'HEAD'), C0, 'nothing moved');
  const screen = await upgradeJson();
  const shown = upgradeOf({ hop: screen.hop, activation: activationStop(record), catchUp: screen.catch_up, runs: screen.runs, dir: screen.dir });
  assert.deepEqual(shown?.you.map((s) => [s.id, s.state]), [['activation:0', 'refused'], ['update', 'waiting'], ['catch-up', 'refused']], "the activation's own step first, the catch-up still offered with its refusal");
  assert.equal(shown?.you[0].command, `cd ${PRIMARY} && bash rational-trains/quality/setup.sh --tables`, 'in the primary checkout, from any folder (#2417)');

  fs.rmSync(COLUMN_MISSING);
  fs.writeFileSync(BUS_DOWN, '');
  const good = tick();
  assert.deepEqual([good.code, good.state, git(WT, 'rev-parse', 'HEAD')], [0, 'activated', C1], good.lines.join('\n'));
  assert.deepEqual(readJson(activationFile(HOME, null), null), { version: NEXT, sha: C1, at: '2026-12-13T10:00:00.000Z', caller: 'tick' }, 'the failure is gone with the success');
  assert.equal(activationStop(readJson(activationFile(HOME, null), null)), null);
  assert.deepEqual(linesOf([await snapshotNow([])], NOW), [], 'the status line has nothing to say');
  assert.equal(goAdvice(await snapshotNow()).upgrade, undefined, 'the go no longer waits on an upgrade');
  assert.deepEqual([ENV_FILE, DISPATCH_ENV].map((f) => fs.statSync(f).mtimeMs), [PAST.getTime(), PAST.getTime()], '#2285: settings whose bytes did not change keep their time');
  const ledger = ledgerFile(HOME, null);
  assert.deepEqual([readLedger(ledger).migrated, readLedger(ledger).update, readLedger(ledger).applied[REPAIR]], [NEXT, undefined, undefined], 'the range closed, the repair not applied');
  assert.match(good.left.find((l) => l.startsWith(`${REPAIR}: `)) ?? '', /systemctl --user cannot run: Failed to connect to bus: No medium found/);
  assert.deepEqual([typeof readLeft(ledger)[REPAIR], hubRecord(HOME), fs.existsSync(hubPlaces(HOME).unit)], ['string', null, false]);

  fs.rmSync(BUS_DOWN);
  const retry = spawnSync(process.execPath, [path.join(WT, 'rational-trains', 'train', 'update-migrate.mjs'), '--machine', '--from', NEXT, '--to', NEXT], { cwd: WT, encoding: 'utf8', env: { ...process.env, RT_PRODUCT_ROOT: WT, DISPATCH_CHECKOUT: PRIMARY, DISPATCH_WORKTREE: WT, DISPATCH_CRONTAB: path.join(BIN, 'crontab') } });
  assert.equal(retry.status, 0, retry.stdout + retry.stderr);
  assert.match(retry.stdout, new RegExp(`${REPAIR}: .*${HUB_UNIT}: installed, the hub from ${WT}/rational-trains`));
  assert.deepEqual([typeof readLedger(ledger).applied[REPAIR], readLeft(ledger)[REPAIR], hubRecord(HOME)?.hub, fs.existsSync(hubPlaces(HOME).unit)], ['string', undefined, path.join(WT, 'rational-trains', 'train', 'ops', 'hub.mjs'), true], 'the same version, once the bus is back');
});

async function fixtureNow() {
  const said = await hubJson();
  return {
    head: git(PRIMARY, 'rev-parse', 'HEAD'),
    main: git(PRIMARY, 'rev-parse', 'origin/main'),
    status: git(PRIMARY, 'status', '--porcelain'),
    record: read(activationFile(HOME, null)),
    ledger: read(ledgerFile(HOME, null)),
    sessions: fs.readdirSync(sessionsFolder(HOME)).sort(),
    hub: [said.pid, said.version, Object.keys(said.servers)],
  };
}

const RECONNECT = 'reconnect its status MCP (/mcp, then plugin:rational-trains:trains, Reconnect): it loads the copy, and the conversation stays';

test('[2214-6a69e5] a dry run of the catch-up says what it would do and leaves the fixture as it was', { timeout: 120_000 }, async () => {
  const was = await fixtureNow();
  const { code } = await hubJson();
  const r = node('train/catch-up.mjs', ['--dry-run', '--repo', PRIMARY]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split('\n'), [
    `the primary checkout ${PRIMARY}: would move to origin/main as last fetched: 1 commit(s), ${C0.slice(0, 7)} → ${C1.slice(0, 7)}`,
    `this project's Factory Center (first): would ask the hub on ${hub.at} to restart it (POST ${hub.at}d/first/restart)`,
    `the Factory Center hub: the hub (pid ${hub.child.pid}, port ${new URL(hub.at).port}) runs ${FROM} (${code}): decided once the checkout holds ${NEXT}, which this dry run does not move it to`,
    `the plugin: decided once the checkout holds ${NEXT}, which this dry run does not move it to`,
    `the sessions whose status MCP is behind ${NEXT}: 1`,
    `  pid ${mcp.child.pid}, on ${FROM}: ${RECONNECT}`,
  ]);
  assert.deepEqual(await fixtureNow(), was, 'nothing fetched, moved, restarted or removed');
});

test('[2214-6a69e5] the page brings the machine up: the checkout on main, its server and hub replaced on the new code, the open session told to reconnect, and nothing left on the screen', { timeout: 180_000 }, async () => {
  const old = hub;
  const done = await pressed('catch-up');
  assert.equal(done.state, 'done', done.why);
  const lines = done.why.split('\n');
  assert.match(lines[0], new RegExp(`^the primary checkout ${PRIMARY}: moved to origin/main: 1 commit\\(s\\), `));
  assert.equal(lines[1], "this project's Factory Center (first): this page's server runs this step: the hub restarts it on its moved copy within a minute of the step's end");
  assert.match(lines[2], new RegExp(`^the Factory Center hub: the hub \\(pid ${old.child.pid}, port \\d+\\) runs ${FROM} \\(\\w+\\), its checkout ${NEXT} \\(\\w+\\): it restarts on that code by itself once this page's step ends$`));
  assert.deepEqual(lines.slice(3), [`the plugin: the plugin's refresh to v${NEXT}: ${HOME}/.claude: not there`, `the sessions whose status MCP is behind ${NEXT}: 1`, `  pid ${mcp.child.pid}, on ${FROM}: ${RECONNECT}`]);
  assert.equal(git(PRIMARY, 'rev-parse', 'HEAD'), C1);

  assert.equal(await old.exited, 75, 'the supervised hub ends on its new code once the step is over, for its service to start it again');
  hub = await startHub();
  const served = await (await page('code.json')).json();
  assert.deepEqual([served.version, served.copy.version, (await hubJson()).version], [NEXT, NEXT, NEXT], 'the hub and the server run the new code');
  const screen = await upgradeJson(true);
  assert.deepEqual([screen.hop.from, screen.hop.current], [NEXT, true]);
  assert.equal(upgradeOf({ hop: screen.hop, catchUp: screen.catch_up, runs: screen.runs, activation: activationStop(readJson(activationFile(HOME, null), null)) }), null, 'the screen has nothing left to offer');

  const behind = (await mcp.ask('todo')).structuredContent.behind;
  assert.equal(behind, `this status server runs ${FROM}, its copy is ${NEXT}: reconnect it to load ${NEXT} (/mcp, then plugin:rational-trains:trains, Reconnect)`);
  mcp.child.kill();
  mcp = session();
  await mcp.ready;
  assert.equal((await mcp.ask('todo')).structuredContent.behind, undefined, 'reconnected, it runs the copy');
});

test('[2214-6a69e5] the open session answers from changed settings without a reconnect, and the same bytes start nothing', { timeout: 120_000 }, async () => {
  assert.deepEqual([(await mcp.ask('todo')).structuredContent.state], ['none']);
  const place = `git ${TODO} rt/todo TODO.md`;
  fs.appendFileSync(ENV_FILE, `RT_TODO_LIST=${place}\n`);
  const todo = (await mcp.ask('todo')).structuredContent;
  assert.deepEqual([todo.place, todo.state], [place, 'missing'], 'the next call reads the new setting');
  const { settingsStamp } = await copyModule('train/status/mcp-generation.mjs');
  const one = await settingsStamp(PRIMARY);
  fs.writeFileSync(ENV_FILE, fs.readFileSync(ENV_FILE));
  assert.equal(await settingsStamp(PRIMARY), one, 'a rewrite of the same bytes starts no generation');
});

test('[2214-6a69e5] a finding closed and reopened through the page and the station, then recovered, comes back under its own id', { timeout: 240_000 }, async () => {
  const state = stateDir(HOME, null);
  const sha = C1.slice(0, 8);
  const id = `deployment_health:${sha}:health_failed`;
  const healthFile = (/** @type {string} */ verdict) => fs.writeFileSync(path.join(state, 'health.json'), JSON.stringify({ verdict, check: 'the smoke', sha, version: NEXT, at: '2026-12-13T10:00:00.000Z' }));
  healthFile('health_failed');
  // #1331: the server reads health while a page is open.
  const open = http.get(`${hub.at}d/first/events`, { agent: false }, (res) => res.resume());
  open.on('error', () => {});
  let reads = 0;
  const view = async () => {
    if (reads++ % 25 === 0) await page('refresh?mode=full', { method: 'POST' });
    return (await (await page('view.json')).json().catch(() => null))?.views?.health ?? null;
  };
  const seen = (/** @type {(h: any) => boolean} */ is, /** @type {string} */ what) => until(async () => is(await view()), what, 120_000);
  await seen((h) => h?.findings?.some((/** @type {any} */ f) => f.id === id), 'the server reads the red finding');
  const box = inbox(folderTransport(BOX), { warn: () => {} });
  const station = async () => (await ingestInbox({ box, max: 20, cfg: config() })).appended;
  const sent = await actOnFinding(fromPage, 'close', id, 'known: the column lands with the next release');
  assert.ok(sent.ok, JSON.stringify(sent));
  assert.equal(await station(), 1);
  assert.equal(closuresOf(state)?.closed[id]?.reason, 'known: the column lands with the next release');
  await seen((h) => !h?.findings?.some((/** @type {any} */ f) => f.id === id) && h?.closed?.some((/** @type {any} */ f) => f.id === id), 'the page lists it closed');
  const reopened = await actOnFinding(fromPage, 'reopen', id);
  assert.ok(reopened.ok, JSON.stringify(reopened));
  assert.equal(await station(), 1);
  assert.deepEqual(closuresOf(state)?.closed, {});
  await seen((h) => h?.findings?.some((/** @type {any} */ f) => f.id === id), 'Reopen brings it back');

  assert.ok((await actOnFinding(fromPage, 'close', id, 'stale')).ok);
  assert.equal(await station(), 1);
  let minute = 0;
  const told = () => tellHealth({ dir: state, health: async () => (await mcp.ask('health')).structuredContent, notice: () => true, now: () => new Date(Date.parse('2026-12-13T11:00:00.000Z') + (minute += 1) * 60_000), rules: () => ({ clearReads: 2, retellMs: 6 * 3600e3 }) });
  await told();
  healthFile('health_passed');
  await told();
  assert.equal((await told()).retired?.[0], id, 'two passing reads are a recovery: the close is retired through the inbox');
  assert.equal(await station(), 1);
  assert.equal(closuresOf(state)?.closed[id], undefined);
  healthFile('health_failed');
  assert.ok((await mcp.ask('health')).structuredContent.findings.some((/** @type {any} */ f) => f.id === id), 'its next occurrence shows at once, under the same id');
  open.destroy();
});

test('[2214-6a69e5] the fixture runs in full by default, in soft where its product file says so, and in soft where the mode cannot be read', { timeout: 60_000 }, () => {
  const systemFile = path.join(SYS, 'settings.defaults.conf');
  const mode = () => autopilotNow(() => loadSettings({ env: {}, root: null, localDir: null, repoRoot: WORK, systemFile }));
  const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => execFileSync(cmd, args, { cwd: WORK, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const at = () => autopilotAt({ base: 'HEAD', sh, prefix: 'rational-trains/', systemFile });
  assert.deepEqual([mode(), at()], ['full', 'full'], 'no RT_AUTOPILOT line: the shipped default');
  const conf = path.join(WORK, PRODUCT_FILE);
  const kept = fs.readFileSync(conf, 'utf8');
  fs.writeFileSync(conf, `${kept}RT_AUTOPILOT=soft\n`);
  git(WORK, 'commit', '-qam', 'soft');
  assert.deepEqual([mode(), at()], ['soft', 'soft'], "the team's own line");
  fs.writeFileSync(conf, `${kept}RT_AUTOPILOT full\n`);
  git(WORK, 'commit', '-qam', 'unreadable');
  assert.equal(at(), 'soft', 'a mode that cannot be read is soft');
});
