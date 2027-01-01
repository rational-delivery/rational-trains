import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { created, install, names, onMain, OWNER, PROJECT, viaPlugin, world, yourMachine } from '../../ci/test/fixtures/rehearsal-world.mjs';
import { refuseRealHome, stateDir, underTest } from '../../lib/files.mjs';
import { promptText } from '../../lib/prompts.mjs';
import { openDatabase } from '../../lib/sqlite.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { ledgerFile, writeLedger } from '../../lib/update-migrations.mjs';
import { insertRows, readyJournal } from '../../quality/sqlite-journal.mjs';
import { machineFile } from '../../quality/telemetry.mjs';
import { readFocus, reviewReading } from '../claude-pr.mjs';
import { finishTrain } from '../lib/train-run.mjs';
import { briefText } from '../../train/brief-check.mjs';
import { FIELDS_QUERY, fieldsOf } from '../../lib/code-host/github/board.mjs';
import { boardFieldsVerdict, FIELD_TYPES } from '../../train/deployment.mjs';
import { STATUS_ORDER } from '../../lib/board-names.mjs';
import { trainStateRow, TRAIN_STATES } from '../../quality/journal.mjs';
import { build, rolesRow } from '../../train/snapshot.mjs';
import { formatLine } from '../../train/watch/rt-version.mjs';
import { stages } from '../../train/watch/train-bar.mjs';
import { askedOf, rolesLine } from '../../train/watch/train-cost.mjs';
import { noCarLeft, stepsOf } from '../../train/watch/train-status-brief.mjs';

const AT = '2026-11-06T09:00:00.000Z';
const TICK = fileURLToPath(new URL('../../ci/test/fixtures/tick-activation.mjs', import.meta.url));
const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const tree = (/** @type {string} */ at) => (fs.existsSync(at) ? fs.readdirSync(at, { recursive: true }).map(String).sort() : []);
const envFile = (/** @type {string} */ name) => `RT_DEPLOYMENT=${name}\nRT_GCP_PROJECT=none\nRT_REPO_OWNER=${OWNER}\nRT_REPO_NAME=${name}\nRT_TELEMETRY_URL=https://${name}.test/v1/\n`;

const walk = (async () => {
  const w = await created();
  const [one] = names(1);
  const cloud = ['--mode', 'cloud', '--project', PROJECT];
  w.set({ signIn: true });
  const first = await viaPlugin(w, cloud);
  const profile = path.join(w.scratch, `${one}.profiles`, 'profile');
  fs.writeFileSync(path.join(profile, '.claude', '.credentials.json'), '{}\n');
  const signed = await viaPlugin(w, ['--resume', ...cloud]);
  yourMachine(w, one);
  const machine = await install(w, ['--resume']);
  const clone = path.join(w.scratch, one);
  fs.writeFileSync(path.join(clone, 'rational-trains.env'), envFile(one));
  const plugin = JSON.parse(fs.readFileSync(path.join(profile, '.claude', 'plugins', 'installed_plugins.json'), 'utf8')).plugins['rational-trains@rational-delivery'][0].installPath;
  const copy = (/** @type {string} */ rel) => import(pathToFileURL(path.join(clone, 'rational-trains', rel)).href);
  const insteadOf = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.file://${w.hub}/.insteadOf`, GIT_CONFIG_VALUE_0: 'https://github.com/' };
  return { w, one, clone, plugin, copy, first, signed, machine, env: { ...w.io.env, ...insteadOf } };
})();

// protects: #1099 the README's project-scope install stopping bootstrap, or committed apart in a commit no person is told to make
test('#1099 step 1: the project-scope install leaves .claude/settings.json uncommitted, and bootstrap carries it in its own commit', async () => {
  const { w, one, first } = await walk;
  assert.equal(first.code, 3, first.text);
  assert.match(first.text, /plugin: rational-trains@rational-delivery 0\.1\.0 installed at project scope in an isolated profile, \.claude\/settings\.json left for bootstrap, as the install wrote it$/m);
  assert.match(first.text, new RegExp(`^✅ ${one} bootstrap: committed on rational-trains/install-v0\\.1\\.0`, 'm'));
  const touched = onMain(w, one, ['log', '--format=%s', 'main', '--', '.claude/settings.json']);
  assert.match(touched, /^Rational Trains v0\.1\.0: the first copy \(bootstrap\)$/m);
  assert.doesNotMatch(touched, /the plugin, installed at project scope/);
  assert.equal(JSON.parse(onMain(w, one, ['show', 'main:.claude/settings.json'])).enabledPlugins['rational-trains@rational-delivery'], true);
});

// protects: #1097 a cloud repository's --resume refused past the sign-in wait; #1098 the machine handed to the profile's HOME, or read back there
test('#1097 #1098 step 2: the sign-in wait, a cloud --resume, the facts on main, the machine on your own HOME and its read-back', async () => {
  const { w, one, clone, first, signed, machine } = await walk;
  assert.match(first.text, new RegExp(`^⏳ ${one} wizard: waiting for your terminal: the isolated profile's sign-in to Claude`, 'm'));
  assert.ok(!signed.text.includes('❌'), signed.text);
  for (const rung of ['wizard', 'conf']) assert.match(signed.text, new RegExp(`^✅ ${one} ${rung}: `, 'm'), rung);
  assert.match(onMain(w, one, ['show', 'main:rational-trains.product.conf']), /^RT_VERSION_LINE=/m);
  assert.match(signed.text, new RegExp(`^ {4}${clone}/rational-trains/train/dispatch\\.sh --install$`, 'm'));
  assert.ok(signed.text.includes(`(to do, in your own account, as cron runs the ticks) Claude Code does not trust the trains' folder yet: open claude in ${path.join(w.home, '.rational-trains', 'deployments', one, 'conductors')} once`), signed.text);
  assert.match(machine.text, new RegExp(`^✅ ${one} machine: read back: dispatch\\.sh --status installed, \\d+ items ✅ or ➖$`, 'm'));
  assert.ok(w.calls().includes(`train/deployment.mjs --check --root ${clone} --ticks-home ${w.home}`));
});

/** @param {string} owner @param {string} repo @param {string} template */
function projects(owner, repo, template) {
  let seq = 0;
  const next = (/** @type {string} */ p) => `${p}_${(seq += 1)}`;
  const options = { Status: STATUS_ORDER, 'Train state': TRAIN_STATES };
  const field = ([name, dataType]) => ({ id: next('F'), name, dataType, ...(dataType === 'SINGLE_SELECT' ? { options: (options[name] ?? ['no train yet']).map((n) => ({ id: next('O'), name: n, color: 'GRAY', description: '' })) } : {}) });
  const boards = [{ id: template, owner: 'omicron-soft', number: 5, title: 'Train Guard (template)', repositories: [], fields: Object.entries(FIELD_TYPES).map(field) }];
  const shown = (b) => b && { ...b, url: `https://github.com/users/${b.owner}/projects/${b.number}`, public: false, items: { totalCount: 0 }, repositories: { nodes: b.repositories.map((id) => ({ id })) }, fields: { nodes: b.fields } };
  const str = (q, key) => JSON.parse(new RegExp(`${key}: ("(?:[^"\\\\]|\\\\.)*")`).exec(q)?.[1] ?? 'null');
  const answer = (q, vars) => {
    const b = boards.find((x) => x.id === (str(q, 'projectId') ?? /node\(id: "([^"]+)"/.exec(q)?.[1]));
    if (q.includes('copyProjectV2(')) return (boards.push({ ...structuredClone(b), id: next('PVT'), owner, number: 1, title: str(q, 'title') }), { copyProjectV2: { projectV2: shown(boards.at(-1)) } });
    if (q.includes('updateProjectV2(')) return ((b.title = str(q, 'title')), { updateProjectV2: { projectV2: { id: b.id } } });
    if (q.includes('linkProjectV2ToRepository(')) return (b.repositories.push(`R_${repo}`), { linkProjectV2ToRepository: { repository: { id: `R_${repo}` } } });
    if (q.includes('node(id:')) return { node: shown(b) ?? null };
    if (q.includes('projectV2(number:')) return { repositoryOwner: { projectV2: shown(boards.find((x) => x.owner === vars.owner && x.number === Number(vars.number))) } };
    if (q.includes('repository(owner:')) return { repositoryOwner: { id: `O_${owner}` }, repository: { id: `R_${repo}` } };
    throw new Error(`no stand-in for ${q.slice(0, 60)}`);
  };
  /** @param {string[]} args */
  const gh = (args) => {
    if (args[0] === 'auth') return { status: 0, stdout: `github.com\n  ✓ Logged in to github.com account ${owner} (keyring)\n  - Active account: true\n  - Token scopes: 'repo', 'project'\n`, stderr: '' };
    if (args[1] === 'user') return { status: 1, stdout: '', stderr: 'not asked here' };
    const vars = Object.fromEntries(args.flatMap((a, i) => (['-f', '-F'].includes(args[i - 1]) && !a.startsWith('query=') ? [a.split('=')] : [])));
    return { status: 0, stdout: JSON.stringify({ data: answer(args.find((a) => a.startsWith('query=')).slice(6), vars) }), stderr: '' };
  };
  return { gh, boards };
}

// protects: #1104 the board offered but not made on a yes, made without a field the check reads; #1105 the proof's start a --start its green signal refuses
test('#1104 #1105 step 3: yes makes the board from the trains\' template, linked and whole as the check reads it, and the proof is offered', async () => {
  const { w, one, clone, copy, machine } = await walk;
  const template = /^RT_BOARD_TEMPLATE=(\S+)$/m.exec(fs.readFileSync(path.join(clone, 'rational-trains', 'settings.defaults.conf'), 'utf8'))?.[1];
  const hub = projects(OWNER, one, String(template));
  const [{ main }, { deploymentStep }, { loadSettings }, { textOf }] = await Promise.all(['train/setup/wizard.mjs', 'train/setup/steps/30-deployment.mjs', 'lib/settings.mjs', 'train/setup/board.mjs'].map(copy));
  const said = [];
  const env = { HOME: w.home };
  const io = { root: clone, home: w.home, env, dryRun: false, tty: false, run: (file, args) => (file === 'gh' && args[0] === 'auth' ? hub.gh(args) : file === 'git' ? { status: 0, stdout: git(clone, ...args), stderr: '' } : { status: 0, stdout: '', stderr: '' }), gh: textOf(hub.gh), say: (l) => said.push(l), ask: async () => false, prompt: async () => '', settings: () => loadSettings({ env, root: clone, localDir: null, repoRoot: clone }) };
  const answers = path.join(w.scratch, 'board.answers.json');
  fs.writeFileSync(answers, JSON.stringify({ 'deployment.board': 'yes' }));
  assert.equal(await main(['--answers', answers, '--only', 'deployment'], { io, steps: [deploymentStep(() => ({ lines: [], status: 0 }))] }), 0, said.join('\n'));
  assert.match(said.join('\n'), new RegExp(`✅ the board: number 1, linked to ${OWNER}/${one}, with every field the trains read`));
  const board = hub.boards.at(-1);
  assert.deepEqual([board.owner, board.title, board.repositories], [OWNER, `Train Guard: ${one}`, [`R_${one}`]]);
  assert.match(fs.readFileSync(path.join(clone, 'rational-trains.env'), 'utf8'), /^RT_BOARD_NUMBER=1$/m);
  assert.match(fs.readFileSync(path.join(clone, 'rational-trains.product.conf'), 'utf8'), new RegExp(`^RT_SYSTEM_NAME=${one}$`, 'm'), "#1415: the trains' name is the product's");
  git(clone, 'commit', '-q', '-m', "the trains' name, as the install's PR carries it", '--', 'rational-trains.product.conf');
  const read = hub.gh(['api', 'graphql', '-f', `query=${FIELDS_QUERY}`, '-f', `owner=${OWNER}`, '-F', 'number=1']);
  assert.deepEqual(boardFieldsVerdict(fieldsOf(read.stdout)), boardFieldsVerdict(hub.boards[0].fields));
  assert.equal(boardFieldsVerdict(fieldsOf(read.stdout)).ok, true);
  assert.match(machine.text, new RegExp(`^⏳ ${one} proof: waiting for your yes: --install --resume --yes proof \\(proof\\.file\\)$`, 'm'));
  const { carBody } = await copy('train/setup/steps/95-proof.mjs');
  assert.match(carBody(new Proxy({}, { get: () => 'x' }), 'rational-trains/'), /`rational-trains\/train\/dispatch\.sh --kick <train>` runs that tick now/);
});

// protects: #1100 a product's close-out asking for the system's release check, or that check making repositories from a product's copy
test("#1100 step 4: the product's close-out carries no --release-check, and its copy's rehearsal refuses one with nothing made", async () => {
  const { w, one, copy } = await walk;
  assert.doesNotMatch(onMain(w, one, ['show', 'main:.github/ISSUE_TEMPLATE/train-close-out.md']), /--release-check/);
  const fresh = world();
  const theirs = await copy('train/setup/rehearsal.mjs');
  fresh.main = theirs.main;
  fresh.io.copy = theirs.rehearsalIo().copy;
  const r = await fresh.run(['--release-check', '--from', w.scratch, '--source', 'example-owner/example-system']);
  assert.equal(r.code, 2, r.text);
  assert.match(r.text, /refused, nothing done: --release-check rehearses the system's own release, and this is a product's copy of the system/);
  assert.ok(!fs.existsSync(path.join(fresh.hub, 'calls.log')) && !fs.existsSync(fresh.scratch), 'no gh, claude or tool ran, no scratch folder');
});

/** @param {any} w @param {string} name @param {string} road @param {(rel: string) => Promise<any>} copy */
async function stateOf(w, name, road, copy) {
  const { configuredRoles } = await copy('train/settings.mjs');
  const roles = configuredRoles({ env: { HOME: w.home }, localDir: null });
  const trains = [{ train_issue: 900, state: 'running', state_at: AT, kind: 'standard', short_name: road, version: '0.2.0', arrived_at: null }];
  const rows = { trains, cars: [{ pr: 1901, car_issue: 901, train_issue: 900, state: 'MERGED', opened_at: AT }, { pr: 1902, car_issue: 902, train_issue: 900, state: 'OPEN', opened_at: AT }], reviews: [], tests: [], costs: [], steps: [], gates: [], handbacks: [], inputs: [{ train_issue: 900, input: 'roster', value: '901 902', said_at: AT }], roles: [rolesRow(900, roles, AT)] };
  const state = { by: 'reader', at: AT, repo: `${OWNER}/${name}`, deployment: name, rowsAt: AT, journalError: null, dispatcher: null, beats: {}, lanes: {}, versions: null, closeoutReviewers: null, inputs: null, inputsAt: null, status: { rows, error: null }, inbox: { rows: [], at: AT, error: null }, productLabel: null, telemetry: null, previous: null };
  const at = stateDir(w.home, name);
  fs.mkdirSync(at, { recursive: true });
  fs.writeFileSync(path.join(at, 'snapshot.json'), JSON.stringify(build({ trains }, /** @type {any} */ (state))));
  const db = openDatabase(path.join(at, 'journal.db'));
  readyJournal(db);
  const repo = `${OWNER}/${name}`;
  insertRows('trains', [{ ...trainStateRow({ train: 900, state: 'running', version: '0.2.0', shortName: road, source: 'fixture', recordedAt: AT }), repo }], { idOf: () => `${name}-900`, db });
  insertRows('cars', rows.cars.map((c) => ({ pr: c.pr, recorded_at: AT, source: 'fixture', car_issue: c.car_issue, train_issue: 900, state: c.state, repo })), { idOf: (r) => `${name}-${r.pr}`, db });
  db.close();
}

/** @param {string} plugin @param {string} product @param {string} home @param {[string, object?][]} messages @returns {Promise<any>} */
function launched(plugin, product, home, messages) {
  const { command, args } = JSON.parse(fs.readFileSync(path.join(plugin, '.mcp.json'), 'utf8')).mcpServers.trains;
  const filled = { CLAUDE_PLUGIN_ROOT: plugin, CLAUDE_PROJECT_DIR: product };
  // #1102: Claude Code fills a `${X:-d}` default from its own environment, where the plugin's root is never set
  const argv = args.map((a) => a.replace(/\$\{(\w+)(?::-([^}]*))?\}/g, (_, k, fallback) => (fallback == null ? filled[k] : fallback)));
  return new Promise((resolve, reject) => {
    const child = spawn(command, argv, { cwd: product, env: { PATH: process.env.PATH, HOME: home }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, err, replies: out.split('\n').filter(Boolean).map((l) => JSON.parse(l)).sort((a, b) => a.id - b.id) }));
    child.stdin.end(messages.map((m, i) => JSON.stringify({ jsonrpc: '2.0', id: i + 1, method: 'tools/call', params: { name: m[0], arguments: m[1] ?? {} } })).join('\n') + '\n');
  });
}

const TOOLS = [['status'], ['railgun', { train: 900 }], ['ride_check', { train: 900 }], ['car_events', { car: 901 }], ['telemetry'], ['board', { train: 900 }], ['depot']];

// protects: #1102 the plugin's server never starting in a product; #1111 #1112 #1113 its tools missing there, or one product reading another's
test('#1102 #1111 #1112 #1113 step 5: the status server as the plugin launches it answers from each product\'s own snapshot and journal', async () => {
  const { w, one, clone, plugin, copy } = await walk;
  const manifest = (/** @type {string} */ at) => JSON.parse(fs.readFileSync(path.join(at, '.claude-plugin', 'plugin.json'), 'utf8'));
  assert.deepEqual(manifest(plugin), { ...manifest(systemRoot()), version: '0.1.0' }, 'the installed plugin carries the shipped manifest');
  const other = path.join(w.scratch, 'other');
  git(w.scratch, 'clone', '-q', path.join(w.hub, OWNER, `${one}.git`), other);
  fs.writeFileSync(path.join(other, 'rational-trains.env'), envFile('other'));
  for (const [product, name, road] of [[clone, one, 'Mine'], [other, 'other', 'Theirs']]) {
    await stateOf(w, name, road, copy);
    const before = tree(stateDir(w.home, name));
    const { replies, err } = await launched(plugin, product, w.home, TOOLS);
    assert.equal(replies.length, TOOLS.length, err);
    for (const [i, [tool]] of TOOLS.entries()) assert.notEqual(replies[i].result?.isError, true, `${name} ${tool}: ${JSON.stringify(replies[i])}`);
    const [status, , ride, , , board] = replies.map((r) => r.result.structuredContent);
    assert.deepEqual([status.snapshot.deployment, status.status.trains.map((t) => [t.train, t.short_name])], [name, [[900, road]]]);
    assert.ok(ride.rungs.some((l) => l.rung === 'states'), JSON.stringify(ride));
    assert.deepEqual(board.trains.map((t) => [t.train, t.cars.map((c) => c.car)]), [[900, [901, 902]]]);
    assert.ok('Status' in board.trains[0].cars[0].values, "the board's own field names");
    assert.deepEqual(tree(stateDir(w.home, name)), before, 'nothing written');
  }
});

// protects: #1103 the developers' default effort back at xhigh; #1106 the header's roles hidden until a transcript, a red ? before the close-out, the normal lag drawn red
test("#1103 #1106 the copy's default developer effort is high, the header names it as asked for from the start, and train-watch reads a healthy train calm", async () => {
  const { w, one, copy } = await walk;
  const { configuredRoles, defaultsOf, resolve } = await copy('train/settings.mjs');
  const roles = configuredRoles({ env: { HOME: w.home }, localDir: null });
  assert.equal(resolve({ car: 901, carBody: 'no lines', defaults: defaultsOf(roles, 'high') }).settings.developerEffort.value, 'high');
  if (!fs.existsSync(path.join(stateDir(w.home, one), 'snapshot.json'))) await stateOf(w, one, 'Mine', copy);
  const snap = JSON.parse(fs.readFileSync(path.join(stateDir(w.home, one), 'snapshot.json'), 'utf8'));
  const none = { models: '', effort: null };
  assert.match(rolesLine({ conductor: none, car: none }, askedOf(snap, 900)), /^conductor asked for: \S+ \(\w+\) · car asked for: \S+ \(high\)$/);
  const train = snap.status.trains[0];
  const steps = stepsOf({ state: 'unread', issue: null, steps: null }, noCarLeft(train.cars, new Set()));
  const road = stages({ cars: train.cars.map((c) => ({ state: c.state })), head: { state: 'running', version: '0.2.0' }, go: '●', steps, mainVersion: '0.1.0' });
  assert.ok(road.every((s) => !s.dots.includes('?')), road.map((s) => `${s.name} ${s.dots}`).join(' '));
  const minute = (/** @type {number} */ m) => new Date(2026, 10, 6, 9, m).getTime();
  const v = { rt: null, main: { version: '0.2.0', sha: 'abcdef12' }, dispatcher: { installed: true, version: '0.1.0', behind: 1, movedAt: new Date(minute(10)).toISOString(), endedAt: null, minutes: [4, 24, 44] }, train: null };
  assert.match(formatLine(v, true, { tickAt: new Date(minute(4)).toISOString(), now: minute(12) }), /dispatcher 0\.1\.0: 1 behind, catches up at 09:24/);
});

// protects: #1108 a lane's suite run from the sandbox, a round that read nothing passed as the gate, a train review posted twice
test('#1108 the lane runs the suite from its worktree, a review that read no file runs once more, and the train review posts once', async () => {
  const { clone } = await walk;
  const brief = briefText({ car: '1110', title: 'the smoke', branch: 'feat/1110-smoke', version: '0.2.0', body: '', primary: clone, appDir: '.', installCommand: 'npm ci', manager: 'npm', work: '/srv/lanes/work', template: promptText('lane/brief') });
  assert.match(brief, /^- the full suite as node (\S+-wt-1110)\/\S*train\/lane-run\.mjs --car 1110 --in \1 -- \S*ci\/cloud-test\.sh, in the car's worktree/m);
  const reads = [{ gate: 'FAIL (reviewed without reading any file)', readable: 1, changedRead: 0, changedFiles: ['a.js'], costUsd: 0.1, seconds: 1 }, { gate: 'PASS (no findings)', readable: 1, changedRead: 1, changedFiles: ['a.js'], costUsd: 0.1, seconds: 1 }];
  const focuses = [];
  const r = await reviewReading(async (f) => (focuses.push(f), reads[focuses.length - 1]), { reviewer: 'sonnet', focus: undefined, say() {} });
  assert.deepEqual([r.gate, focuses.at(-1)], ['PASS (no findings)', readFocus(['a.js'], undefined)]);
  const comments = [];
  const ghPost = (args, body) => (args[0] === 'api' ? comments.map((c) => JSON.stringify(c)).join('\n') : (comments.push({ url: `https://example.test/c#issuecomment-${comments.length + 1}`, body }), comments.at(-1)?.url));
  const out = fs.mkdtempSync(path.join(path.dirname(clone), 'train-review-'));
  const start = () => finishTrain({ results: [{ pr: 901, merge: 'a'.repeat(40), title: 'x', gate: 'PASS', kept: [], dropped: [], usage: null, costUsd: 0.1 }], to: 'c'.repeat(40), trainIssue: 900, reviewer: 'claude', source: 'claude-train', model: 'm', effort: 'xhigh', title: 'Claude train review (m, xhigh)', letter: 'L', harnessLine: null, out, post: '900', started: Date.now(), record: async () => ({ run: null, file: null }), ghPost });
  await start();
  await start();
  assert.equal(comments.length, 1);
});

function deployed(w, env, name, origin, installed, primary = path.join(w.scratch, `primary-${name}`)) {
  if (!fs.existsSync(primary)) git(w.scratch, 'clone', '-q', origin, primary);
  if (!fs.existsSync(path.join(primary, 'rational-trains.env'))) fs.writeFileSync(path.join(primary, 'rational-trains.env'), envFile(name));
  fs.appendFileSync(path.join(primary, '.git', 'info', 'exclude'), 'rational-trains.env\n');
  const wt = path.join(w.scratch, `rt-dispatcher-${name}`);
  git(primary, 'worktree', 'add', '-q', '--detach', wt, installed);
  fs.mkdirSync(path.join(w.home, '.config', 'rt-train'), { recursive: true });
  fs.writeFileSync(path.join(w.home, '.config', 'rt-train', `dispatch-${name}.env`), "# the machine's own\n");
  writeLedger(ledgerFile(w.home, name), (x) => Object.assign(x, { migrated: '0.1.0', applied: {} }));
  const own = { ...env, HOME: w.home, DISPATCH_CHECKOUT: primary, DISPATCH_WORKTREE: wt, DISPATCH_CRONTAB: path.join(w.hub, '..', 'bin', 'crontab') };
  for (const k of ['DISPATCH_STATE_DIR', 'RT_DEPLOYMENT']) delete own[k];
  return { name, wt, env: own };
}

const ticked = (/** @type {{ name: string, env: any }} */ m, /** @type {string} */ home) =>
  new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [TICK, JSON.stringify({ env: m.env, home, deployment: m.name, sys: 'rational-trains', waitMs: 120_000 })], { env: m.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('error', reject);
    p.on('close', () => {
      try {
        resolve(JSON.parse(out.trim().split('\n').at(-1) ?? ''));
      } catch {
        reject(new Error(out));
      }
    });
  });

// protects: #1101 the deployments of one machine ticking in the same second, all but the machine lock's first holder starved
test('#1101 step 6: three deployments activate in the same second, each worktree at its origin/main within two ticks', { timeout: 600_000 }, async () => {
  const { w, one, clone, env } = await walk;
  const origin = path.join(w.hub, OWNER, `${one}.git`);
  const installed = execFileSync('git', ['--git-dir', origin, 'rev-parse', 'main'], { encoding: 'utf8' }).trim();
  const all = [one, 'shop', 'books'].map((name) => deployed(w, env, name, origin, installed, name === one ? clone : undefined));
  const next = path.join(w.scratch, 'next');
  git(w.scratch, 'clone', '-q', origin, next);
  fs.writeFileSync(path.join(next, 'rational-trains', 'VERSION'), '0.1.1\n');
  git(next, 'commit', '-qam', '0.1.1');
  git(next, 'push', '-q', 'origin', 'HEAD:main');
  const target = git(next, 'rev-parse', 'HEAD');
  const ticks = [];
  for (let n = 0; n < 2; n += 1) ticks.push(await Promise.all(all.map((m) => ticked(m, w.home))));
  assert.deepEqual(all.map((m) => git(m.wt, 'rev-parse', 'HEAD')), all.map(() => target), JSON.stringify(ticks, null, 1));
  assert.deepEqual(ticks.flat().filter((t) => t.state === 'failed' || t.state === 'busy'), []);
});

// protects: #1107 an uninstall revoking another deployment's token, writing into the HOME, or unable to revoke once its copy is gone; #1348 one run unguarded or on the account's own HOME
test('#1107 step 7: the uninstall twice, the second after the copy is gone: only its token revoked, nothing new in the HOME, the other deployment untouched', { timeout: 300_000 }, async () => {
  const { w, one, clone } = await walk;
  const receiver = path.join(w.hub, 'receiver.mjs');
  const log = path.join(w.hub, 'receiver.log');
  fs.writeFileSync(receiver, "import fs from 'node:fs';\nconst log = process.env.RECEIVER_LOG;\nglobalThis.fetch = async (url, init = {}) => {\n  if (fs.existsSync(`${log}.down`)) throw new TypeError('fetch failed');\n  fs.appendFileSync(log, `${url} ${init.headers?.authorization ?? '-'}\\n`);\n  return new Response('{}', { status: 200 });\n};\n");
  const tokens = Object.fromEntries([[one, 'a'], ['shop', 'b']].map(([name, c]) => [name, machineFile(w.home, name, 'token')]));
  for (const [name, file] of Object.entries(tokens)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${(name === one ? 'a' : 'b').repeat(43)}\n`);
  }
  const shop = tree(stateDir(w.home, 'shop'));
  const before = new Set(tree(w.home));
  fs.writeFileSync(`${log}.down`, '');
  const env = { ...w.io.env, HOME: w.home, NODE_OPTIONS: `--import=${receiver}`, RECEIVER_LOG: log };
  assert.ok(underTest(env) && refuseRealHome(w.home) === w.home, 'the uninstall below runs with the guard armed, on a HOME of its own');
  const uninstall = () => spawnSync(process.execPath, [path.join(systemRoot(), 'train', 'uninstall.mjs'), '--root', clone], { cwd: clone, env, encoding: 'utf8', timeout: 120_000 });
  const down = uninstall();
  assert.equal(down.status, 1, down.stdout + down.stderr);
  assert.ok(fs.existsSync(tokens[one]) && !fs.existsSync(path.join(clone, 'rational-trains')), down.stdout);
  fs.rmSync(`${log}.down`);
  const up = uninstall();
  assert.equal(up.status, 0, up.stdout + up.stderr);
  assert.equal(fs.readFileSync(log, 'utf8'), `https://${one}.test/v1/revoke Bearer ${'a'.repeat(43)}\n`);
  assert.ok(!fs.existsSync(tokens[one]) && fs.existsSync(tokens.shop));
  assert.deepEqual(tree(w.home).filter((p) => !before.has(p)), [], 'nothing new in the HOME');
  assert.deepEqual(tree(stateDir(w.home, 'shop')), shop, "the other deployment's files as they were");
});
