// Imported first: the made-up names and a HOME of its own, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { promptNotice, servedCopy, TOLD } from '../../lib/session-hook.mjs';
import { CATCH_UP } from '../../train/ops/core/upgrade.mjs';
import { findingAnswer, firstLine, runChild, upgradeRuns } from '../../train/ops/node/posts.mjs';
import { FACTORY_CLIENT, sessionsFolder } from '../../train/status/mcp-sessions.mjs';
import { bandOf } from '../../train/watch/trains-line.mjs';

const dirs = /** @type {string[]} */ ([]);
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const tmp = (/** @type {string} */ name) => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `crap-2402-${name}-`)));
  dirs.push(d);
  return d;
};
const write = (/** @type {string} */ file, /** @type {string} */ text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const OWN = fs.readFileSync(new URL('../../VERSION', import.meta.url), 'utf8').trim();
const CATCH_UP_TOOL = fileURLToPath(new URL('../../train/catch-up.mjs', import.meta.url));

// protects: a Close or Reopen sent with a body of another shape, its refusal or failure lost, or the health read not handed on
test('#2402 findingAnswer: a body of another shape is 400, a refusal 409, a put 201 with its log line, a throw 500', async () => {
  /** @type {any[]} */
  const seen = [];
  const lines = /** @type {string[]} */ ([]);
  const log = (/** @type {string} */ l) => lines.push(l);
  const act = async (/** @type {any} */ a) => {
    seen.push(a);
    if (a.id === 'boom') throw new Error('disk full\nsecond line');
    return a.id === 'no' ? { ok: false, refused: 'not an open finding' } : { ok: true, id: 'a1', finding: a.id, action: a.action, kicked: 'kicked' };
  };
  const o = { dir: '/state', log, act: /** @type {any} */ (act) };
  for (const body of [null, { id: 7, action: 'close' }, { id: 'x', action: 'delete' }, { id: 'x' }]) assert.equal((await findingAnswer(body, null, o)).status, 400, JSON.stringify(body));
  assert.deepEqual(await findingAnswer({ id: 'no', action: 'close' }, { ok: false }, o), { status: 409, body: { refused: 'not an open finding' } });
  assert.deepEqual(await findingAnswer({ id: 'f1', action: 'reopen', reason: 'fixed' }, { ok: true, data: { findings: [] } }, o), { status: 201, body: { id: 'a1', finding: 'f1', action: 'reopen' } });
  assert.deepEqual(await findingAnswer({ id: 'boom', action: 'close' }, undefined, o), { status: 500, body: { refused: 'the request was not sent (disk full)' } });
  assert.deepEqual(seen.map((a) => [a.reason, a.health, a.dir]), [[null, null, '/state'], ['fixed', { findings: [] }, '/state'], [null, null, '/state']]);
  assert.deepEqual(lines, ['finding f1: reopen a1 put in the inbox; kicked']);
  assert.deepEqual([firstLine('one\ntwo'), firstLine(null)], ['one', 'null']);
});

// protects: a step's child run as another product, its output or its failure to start lost
test('#2402 runChild: the output and the exit, RT_PRODUCT_ROOT the root or the folder, and a command that cannot start', async () => {
  const dir = tmp('child');
  const said = 'process.stdout.write(process.env.RT_PRODUCT_ROOT); process.stderr.write("e"); process.exitCode = 4;';
  assert.deepEqual(await runChild(process.execPath, ['-e', said], { cwd: dir, timeout: 30_000 }), { code: 4, out: dir, err: 'e' });
  assert.equal((await runChild(process.execPath, ['-e', said], { cwd: dir, timeout: 30_000, root: '/elsewhere' })).out, '/elsewhere');
  const none = await runChild(path.join(dir, 'no-such-command'), [], { cwd: dir, timeout: 200 });
  assert.equal(none.code, null);
  assert.match(none.err, /ENOENT/);
});

const HOP = Object.freeze({
  source: 'example-owner/example-system',
  from: '0.8.4',
  to: '9.0.0',
  you: [
    { id: 'update', text: 'Update the copy', command: 'node rational-trains/train/update.mjs --to v9.0.0', button: true, argv: ['node', 'rational-trains/train/update.mjs', '--to', 'v9.0.0'] },
    { id: 'journal-tables', text: 'Tables', command: 'bash rational-trains/quality/setup.sh --tables', button: true, argv: ['bash', 'rational-trains/quality/setup.sh', '--tables'] },
    { id: 'python', text: 'Not node', command: 'python rational-trains/x.py', button: true, argv: ['python', 'rational-trains/x.py'] },
    { id: 'odd', text: 'Odd words', command: "node 'rational-trains/x.mjs;rm'", button: true, argv: ['node', 'rational-trains/x.mjs;rm'] },
    { id: 'changelog:abc', text: 'Read the rule', command: null, button: false },
  ],
});

/**
 * The upgrade side over a made-up product (its primary checkout itself), a clock, and a stand-in runner: the hop tool answers
 * `hop`, every other command `ends[id]`, a step's id read from its first argument.
 * @param {{ hop?: any, hub?: number | null, held?: string | null, state?: string, answer?: (args: string[]) => any }} [o]
 */
function harness({ hop = HOP, hub = null, held = null, state, answer } = {}) {
  const product = tmp('product');
  fs.mkdirSync(path.join(product, '.git'));
  if (held) write(path.join(product, 'rational-trains', 'VERSION'), `${held}\n`);
  const folder = state ?? path.join(tmp('state'), 'state');
  /** @type {any[]} */
  const calls = [];
  const lines = /** @type {string[]} */ ([]);
  const clock = { t: 10_000_000 };
  /** @type {any} */
  const run = async (/** @type {string} */ command, /** @type {string[]} */ args, /** @type {any} */ o) => {
    calls.push({ command, args, ...o });
    if (String(args[0]).endsWith('update-changes.mjs')) return answer ? answer(args) : { code: 0, out: JSON.stringify(hop), err: '' };
    return answer ? answer(args) : { code: 0, out: '', err: '' };
  };
  const u = upgradeRuns({ product, stateDir: () => folder, hub, log: (l) => lines.push(l), run, prefix: () => 'rational-trains/', now: () => clock.t });
  return { u, product, folder, calls, lines, clock, hops: () => calls.filter((c) => String(c.args[0]).endsWith('update-changes.mjs')) };
}

// protects: the hop read on every request, two reads at once, an unread one said as nothing, or the copy's merged update still offered
test('#2402 the hop: read once per 10 minutes and once at a time, fresh on asking, its update left out once the primary checkout holds the target', async () => {
  const h = harness({ held: '9.0.0' });
  const [a, b] = await Promise.all([h.u.view(false), h.u.view(false)]);
  assert.equal(h.hops().length, 1, 'two asks at once share one read');
  assert.deepEqual(a, b);
  assert.deepEqual(a.hop.you.map((/** @type {any} */ s) => s.id), ['journal-tables', 'python', 'odd', 'changelog:abc'], 'merged and pulled: the update is no step');
  assert.deepEqual([a.unread, a.catch_up.to, a.catch_up.command, a.read_at, a.runs, a.running], [null, '9.0.0', `cd ${h.product} && node ${CATCH_UP_TOOL} --to 9.0.0`, new Date(h.clock.t).toISOString(), {}, null]);
  assert.deepEqual(h.hops()[0].args.slice(1), ['--hop', '--json', '--root', h.product]);
  assert.equal(h.hops()[0].cwd, h.product);
  await h.u.view(false);
  assert.equal(h.hops().length, 1, 'kept for 10 minutes');
  h.clock.t += 600_001;
  await h.u.view(false);
  assert.equal(h.hops().length, 2, 'read again once older');
  await h.u.view(true);
  assert.equal(h.hops().length, 3, 'read again on asking');

  for (const [held, kept] of [['1.0.0', true], [null, true]]) {
    const k = harness({ held });
    assert.equal((await k.u.view(false)).hop.you[0].id === 'update', kept, `held ${held}`);
  }
  const bare = harness({ hop: { ...HOP, you: [{ id: 'update', text: 'u', command: 'node', button: true, argv: ['node'] }] }, held: '9.0.0' });
  write(path.join(bare.product, 'VERSION'), '9.0.0\n');
  assert.deepEqual((await bare.u.view(false)).hop.you, [], 'a command of one word reads the root VERSION');
  assert.deepEqual((await harness({ hop: { ...HOP, you: undefined } }).u.view(false)).hop.you, undefined);
});

// protects: a hop that failed or printed no JSON read as a hop, or its reason lost
test('#2402 an unread hop says the tool\'s last line, else its exit', async () => {
  const said = await harness({ answer: () => ({ code: 2, out: '', err: 'gh: something\nupdate-changes: HTTP 503\n' }) }).u.view(false);
  assert.deepEqual([said.hop, said.unread, said.catch_up.to, said.catch_up.label], [null, 'HTTP 503', null, "Bring this machine to main's release"]);
  assert.equal((await harness({ answer: () => ({ code: 1, out: '', err: '' }) }).u.view(false)).unread, 'update-changes.mjs ended with 1');
  assert.equal((await harness({ answer: () => ({ code: 0, out: 'not json', err: '' }) }).u.view(false)).unread, 'update-changes.mjs ended with 0');
  assert.equal((await harness({ answer: () => ({ code: 0, out: 'null', err: 'no hop' }) }).u.view(false)).unread, 'no hop');
});

// protects: the hop started at the copy's release while the activation runs an older one, or at a release it never ran
test('#2402 the hop starts at the activation\'s release only while it is an x.y.z older than the copy\'s', async () => {
  for (const [version, from] of [['0.0.1', ['--from', 'v0.0.1']], ['0.0.1.1', ['--from', 'v0.0.1.1']], ['0.0.1.0', []], ['99.0.0', []], ['next', []], [7, []], [null, []]]) {
    const h = harness();
    if (version !== null) write(path.join(h.folder, 'activation.json'), JSON.stringify({ version }));
    await h.u.view(false);
    assert.deepEqual(h.hops()[0].args.slice(5), from, `activation ${version} against ${OWN}`);
  }
});

// protects: the catch-up's button run with another release, without --in-page under a hub, or as another file than this copy's
test('#2402 the catch-up runs this copy\'s file in the primary checkout, --in-page under a hub, --to the hop\'s target where there is one', async () => {
  const h = harness({ hub: 4242, answer: (args) => (args[0] === CATCH_UP_TOOL ? { code: 3, out: 'checkout\norigin/main holds 0.8.4\n', err: 'x' } : { code: 0, out: JSON.stringify(HOP), err: '' }) });
  const started = await h.u.start(CATCH_UP);
  assert.deepEqual([started.status, started.body], [202, { id: CATCH_UP }]);
  assert.equal(h.u.up.running, CATCH_UP);
  assert.equal(h.u.up.runs[CATCH_UP].state, 'running');
  await started.after();
  const step = h.calls.at(-2);
  assert.deepEqual([step.command, step.args, step.cwd, step.root, step.timeout], [process.execPath, [CATCH_UP_TOOL, '--in-page', '--to', '9.0.0'], h.product, h.product, 0], 'never killed: it runs the plugin\'s refresh (#2417)');
  assert.deepEqual([h.u.up.runs[CATCH_UP].state, h.u.up.runs[CATCH_UP].why, h.u.up.running, h.u.up.at], ['waiting', 'checkout\norigin/main holds 0.8.4', null, 0]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(h.folder, 'upgrade-runs.json'), 'utf8')), h.u.up.runs, 'kept in the state folder');
  assert.deepEqual(h.lines, [`upgrade step ${CATCH_UP}: cd ${h.product} && node ${CATCH_UP_TOOL} --to 9.0.0 in ${h.product}`, `upgrade step ${CATCH_UP} waiting (3): checkout · origin/main holds 0.8.4`]);

  const alone = harness({ answer: (args) => (args[0] === CATCH_UP_TOOL ? { code: 0, out: '', err: '' } : { code: 1, out: '', err: '' }) });
  const run = await alone.u.start(CATCH_UP);
  await run.after();
  assert.deepEqual([alone.calls.at(-2).args, alone.u.up.runs[CATCH_UP].to, alone.u.up.runs[CATCH_UP].state, alone.u.up.runs[CATCH_UP].why], [[CATCH_UP_TOOL], null, 'done', 'ended with 0']);
  assert.match(alone.lines.at(-1) ?? '', /done: ended with 0$/);
});

// protects: a step run that no button names, whose command is no plain node or bash, or whose release the primary checkout does not hold
test('#2402 a button runs only the hop\'s own node or bash step of its id, and a journal step only while the primary checkout holds the target', async () => {
  const unread = harness({ answer: () => ({ code: 1, out: '', err: 'no gh' }) });
  assert.deepEqual((await unread.u.start('update')).body, { refused: 'no step update with a button in the hop' });
  const h = harness();
  for (const id of ['nope', 'python', 'odd', 'changelog:abc']) {
    const r = await h.u.start(id);
    assert.deepEqual([r.status, r.body], [409, { refused: `no step ${id} with a button in the hop 0.8.4 → 9.0.0` }], id);
    await r.after();
  }
  assert.deepEqual(h.u.up.runs, {}, 'a step that is not one is never kept');
  const behind = await h.u.start('journal-tables');
  const why = 'the primary checkout holds no release, not 9.0.0, whose step this is: bring it to 9.0.0 first, Bring this machine to 9.0.0 on this screen';
  assert.deepEqual([behind.status, behind.body, h.u.up.runs['journal-tables'].state, h.u.up.runs['journal-tables'].why], [409, { refused: why }, 'refused', why]);
  write(path.join(h.product, 'rational-trains', 'VERSION'), '8.0.0\n');
  assert.match(String((await h.u.start('journal-tables')).body.refused), /^the primary checkout holds 8\.0\.0, not 9\.0\.0/);

  const at = harness({ held: '9.0.0', answer: (args) => (args[0] === 'rational-trains/quality/setup.sh' ? { code: 0, out: 'tables made\n', err: '' } : { code: 0, out: JSON.stringify(HOP), err: '' }) });
  const ran = await at.u.start('journal-tables');
  assert.equal(ran.status, 202);
  await ran.after();
  assert.deepEqual([at.calls.at(-1).command, at.calls.at(-1).args, at.u.up.runs['journal-tables'].state, at.u.up.runs['journal-tables'].why], ['bash', ['rational-trains/quality/setup.sh', '--tables'], 'done', 'tables made']);
});

// protects: two steps at once, or update.mjs's open pull request, refusal or silence read as another state
test('#2402 one step at a time; update.mjs\'s open pull request waits with its block, a refusal says its own last lines, a crash its exit', async () => {
  /** @type {(v: any) => void} */
  let release = () => {};
  const h = harness({ answer: (args) => (args[0] === 'rational-trains/train/update.mjs' ? new Promise((resolve) => (release = resolve)) : { code: 0, out: JSON.stringify(HOP), err: '' }) });
  const first = await h.u.start('update');
  const running = first.after();
  const second = await h.u.start('journal-tables');
  assert.deepEqual([second.status, second.body], [409, { refused: 'another step runs: update' }]);
  release({ code: 0, out: 'ran\nWhat is left for you:\n  merge PR #7\n', err: '' });
  await running;
  assert.deepEqual([h.u.up.runs.update.state, h.u.up.runs.update.why, h.u.up.runs.update.to], ['waiting', 'What is left for you:\nmerge PR #7', '9.0.0']);

  for (const [ended, state, why] of [
    [{ code: 0, out: 'step one\nall done\n', err: '' }, 'done', 'all done'],
    [{ code: 3, out: 'something runs: train #22\nWhat is left for you:\n  nothing\n', err: '' }, 'refused', 'something runs: train #22'],
    [{ code: 1, out: 'a\n', err: 'b\n' }, 'refused', 'a\nb'],
    [{ code: null, out: '', err: '' }, 'refused', 'ended with null'],
  ]) {
    const r = await h.u.start('update');
    const end = r.after();
    release(ended);
    await end;
    assert.deepEqual([h.u.up.runs.update.state, h.u.up.runs.update.why], [state, why], JSON.stringify(ended));
  }
  assert.match(h.lines.at(-1) ?? '', /^upgrade step update refused \(null\): ended with null$/);
});

// protects: a step a restart cut read as running forever, or a state folder that cannot be written stopping the step
test('#2402 the kept runs: one its server stopped under reads refused, and a folder that cannot be written is said, the run kept in memory', async () => {
  const folder = path.join(tmp('kept'), 'state');
  write(path.join(folder, 'upgrade-runs.json'), JSON.stringify({ update: { to: '9.0.0', state: 'running', why: null, at: 'x' }, other: { to: '9.0.0', state: 'done', why: 'ok', at: 'y' }, odd: null }));
  const h = harness({ state: folder });
  assert.deepEqual(h.u.up.runs, { update: { to: '9.0.0', state: 'refused', why: 'this server stopped while the step ran: its result is not known; run it again', at: 'x' }, other: { to: '9.0.0', state: 'done', why: 'ok', at: 'y' }, odd: null });

  const blocked = path.join(tmp('blocked'), 'file');
  fs.writeFileSync(blocked, '');
  const b = harness({ state: path.join(blocked, 'state') });
  const r = await b.u.start('update');
  await r.after();
  assert.equal(b.u.up.runs.update.state, 'done');
  assert.match(b.lines[0], /^the upgrade steps' results are not kept in .*upgrade-runs\.json: /);
});

/** @param {string} dir @param {string} version */
const copyAt = (dir, version, system = path.join(dir, 'rational-trains')) => {
  write(path.join(system, 'train', 'status', 'mcp-server.mjs'), '');
  if (version !== null) write(path.join(system, 'VERSION'), version);
};

/** A stand-in git: --show-toplevel answers `top`, --git-common-dir `common`, each null for a failure. @param {string | null} top @param {string | null} common */
const gitAt = (top, common) => (/** @type {string} */ _file, /** @type {string[]} */ args) => {
  const said = args.includes('--show-toplevel') ? top : common;
  return said === null ? { status: 128, stdout: '', stderr: 'fatal: not a git repository', error: null } : { status: 0, stdout: `${said}\n`, stderr: '', error: null };
};

// protects: a status server's copy read in the wrong checkout, a missing or empty VERSION read as a version, or a folder with no copy read as one
test('#2402 servedCopy: the folder\'s checkout, else its primary\'s, the copy in its system folder or at its root, its version or none', () => {
  const own = tmp('own');
  const primary = tmp('primary');
  assert.equal(servedCopy(own, gitAt(null, null)), null, 'no repository and no copy');
  copyAt(own, '0.8.5\n');
  assert.deepEqual(servedCopy(own, gitAt(null, null)), { root: own, version: '0.8.5' });
  assert.deepEqual(servedCopy(path.join(own, 'sub'), gitAt(own, path.join(own, '.git'))), { root: own, version: '0.8.5' }, 'the checkout around the folder');
  const bare = tmp('bare');
  assert.equal(servedCopy(bare, gitAt('', path.join(bare, '.git'))), null, 'its own primary, no copy');
  copyAt(primary, '0.8.4\n', primary);
  assert.deepEqual(servedCopy(bare, gitAt(bare, path.join(primary, '.git'))), { root: primary, version: '0.8.4' }, "the primary's copy, at its root");
  assert.equal(servedCopy(bare, gitAt(bare, primary)), null, 'a common dir that is no .git names no primary');
  const quiet = tmp('quiet');
  copyAt(quiet, null);
  assert.deepEqual(servedCopy(quiet, gitAt(null, null)), { root: quiet, version: null }, 'no VERSION');
  copyAt(quiet, '\n');
  assert.deepEqual(servedCopy(quiet, gitAt(null, null)), { root: quiet, version: null }, 'an empty VERSION');
});

// protects: the reconnect advice said for another client's server, a dead or reused pid, the Factory Center's own, twice, or never
test('#2402 promptNotice: the versions this client\'s live status MCPs run, the copy\'s, the Factory Center\'s and the dead left out, each pair said once', () => {
  const copy = tmp('copy');
  copyAt(copy, '0.8.5\n');
  const cache = tmp('cache');
  const state = tmp('told');
  const env = { XDG_CACHE_HOME: cache, CLAUDE_PROJECT_DIR: copy };
  const folder = sessionsFolder('/nowhere', env);
  const SELF = 1000;
  /** @type {Record<number, number>} */
  const parents = { [SELF]: 900, 900: 800, 800: 1, 201: 900, 202: 800, 203: 900, 204: 900, 205: 900, 206: 900, 207: 900, 208: 700, 209: 900, 210: 900 };
  const parent = (/** @type {number} */ pid) => parents[pid] ?? null;
  const start = (/** @type {number} */ pid) => (pid === 203 ? 'other' : `s${pid}`);
  const rec = (/** @type {string} */ name, /** @type {any} */ body) => write(path.join(folder, name), typeof body === 'string' ? body : JSON.stringify(body));
  const live = (/** @type {number} */ pid, /** @type {any} */ more) => rec(`${pid}.json`, { pid, start: `s${pid}`, client: 'claude-code', ...more });
  live(201, { version: '0.1.0' });
  live(202, { version: '0.2.0' });
  live(203, { version: '0.3.0' });
  live(204, { version: '0.4.0', client: FACTORY_CLIENT });
  live(205, { version: 4 });
  live(206, { version: '0.5.0', start: null });
  rec('207.json', '{ not json');
  live(208, { version: '0.6.0' });
  live(209, { version: '0.8.5' });
  live(210, { version: '0.1.0' });
  rec('notes.txt', 'x');
  rec('300.json', { pid: 'x', start: 's1', version: '0.7.0' });
  const o = { env, state, run: gitAt(null, null), parent, start, self: SELF, now: () => 1_000 };
  const said = promptNotice({ input: { session_id: 'one' }, ...o });
  const text = String(said?.systemMessage);
  assert.match(text, /^Rational Trains: this session's status MCP runs (?:0\.1\.0 and 0\.2\.0|0\.2\.0 and 0\.1\.0), its copy is 0\.8\.5: reconnect it to load 0\.8\.5 \(\/mcp, then plugin:rational-trains:trains, Reconnect\); the conversation stays as it is\.$/);
  assert.deepEqual(said, { systemMessage: text, hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: text } });
  assert.equal(promptNotice({ input: { session_id: 'one' }, ...o }), null, 'once per session and pair');
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(state, TOLD), 'utf8'))).sort(), ['one 0.1.0>0.8.5', 'one 0.2.0>0.8.5']);

  fs.writeFileSync(path.join(state, TOLD), JSON.stringify({ 'zero 0.1.0>0.8.5': 1_000 - 31 * 24 * 3_600_000, 'two 0.2.0>0.8.5': 999 }));
  assert.match(promptNotice({ input: { session_id: 'two' }, ...o })?.systemMessage ?? '', /runs 0\.1\.0, its copy/, 'the pair told already left out');
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(state, TOLD), 'utf8'))).sort(), ['two 0.1.0>0.8.5', 'two 0.2.0>0.8.5']);
  fs.writeFileSync(path.join(state, TOLD), 'not json');
  assert.ok(promptNotice({ input: { session_id: 'one' }, ...o }), 'an unreadable record tells again');

  const noProject = { XDG_CACHE_HOME: cache };
  assert.ok(promptNotice({ input: { session_id: 'three', cwd: copy }, ...o, env: noProject }), "the prompt's cwd where no project is set");
  for (const input of [{}, { session_id: '' }, { session_id: 5 }]) assert.equal(promptNotice({ input, ...o }), null, JSON.stringify(input));
  assert.equal(promptNotice({ input: { session_id: 'four', cwd: 7 }, ...o, env: noProject }), null, 'no folder');
  assert.equal(promptNotice({ input: { session_id: 'four' }, ...o, env: { ...env, CLAUDE_PROJECT_DIR: tmp('empty') } }), null, 'no copy');
  assert.equal(promptNotice({ input: { session_id: 'four' }, ...o, env: { ...env, XDG_CACHE_HOME: path.join(cache, 'none') } }), null, 'no sessions folder');
  assert.equal(promptNotice({ input: { session_id: 'four' }, ...o, env: { CLAUDE_PROJECT_DIR: copy, HOME: tmp('home') } }), null, "the home's cache, empty");
  const chain = (/** @type {number} */ pid) => pid + 1;
  assert.equal(promptNotice({ input: { session_id: 'five' }, ...o, parent: chain }), null, 'eight ancestors at most, none of them a session\'s client');
});

const NOW = new Date('2026-12-12T10:05:00.000Z');
/** A checkout whose env file names the snapshot's product, so the band reads it as this folder's. */
function checkout() {
  const dir = tmp('band');
  fs.mkdirSync(path.join(dir, '.git'));
  fs.writeFileSync(path.join(dir, 'rational-trains.env'), 'RT_SYSTEM_NAME=Example Trains\n');
  return dir;
}
/** @param {any} activation @param {any[]} [trains] @param {{ at?: string, repo?: string }} [o] */
const snapOf = (activation, trains = [], { at = '2026-12-12T10:00:00.000Z', repo } = {}) => ({ at, status: { deployment: { system_name: 'Example Trains', ...(repo ? { repo } : {}), activation }, trains, waiting: [] } });

// protects: the failed activation's band with a made-up train, version, step or command, or an old reading drawn as fresh
test('#2402 the band of a failed activation: its train by number and short name where one waits, else the product; its parts said or their absence', () => {
  const folder = checkout();
  const full = { version: '0.8.1', step: 'check', lines: ['❌ the tables'], commands: ['bash setup.sh --tables'], train: 22 };
  const band = bandOf(folder, [{ key: 'example', snap: snapOf(full, [{ train: 22, state: 'ready', kind: 'standard', short_name: 'Next', version: '0.8.5' }], { repo: 'example-owner/example-product' }) }], NOW);
  assert.deepEqual(
    [band?.train, band?.title, band?.version, band?.where, band?.tip, band?.marks, band?.stale],
    [22, '🚅 #22 Next', '0.8.5', 'activation of 0.8.1 failed', 'example-owner/example-product · the activation of 0.8.1 failed · it holds #22 on the release before', [{ glyph: '👉', tip: 'Waits for you: the activation of 0.8.1 failed at its step check: ❌ the tables · run: bash setup.sh --tables' }], false]
  );
  const plain = bandOf(folder, [{ key: 'example', snap: snapOf({ train: 22 }, [{ train: 22, state: 'ready', kind: 'standard' }]) }], NOW);
  assert.deepEqual([plain?.title, plain?.version], ['🚅 #22', null]);
  const none = bandOf(folder, [{ key: 'example', snap: snapOf({}, [], { at: '2026-12-11T10:00:00.000Z' }) }], NOW);
  assert.deepEqual(
    [none?.train, none?.title, none?.version, none?.where, none?.tip, none?.marks[0].tip, none?.stale],
    [null, '🚅 Example Trains', null, '⚠ old reading · activation of the new release failed', 'the activation of the new release failed · no train waits on it', 'Waits for you: the activation of the new release failed at its step unknown: ', true]
  );
});
