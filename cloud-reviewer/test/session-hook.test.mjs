import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { runner } from '../../train/command-result.mjs';
import { TAG } from '../../train/dispatch-cron.mjs';
import { MARK as CHECK } from '../../train/deployment.mjs';
import { HOOK_QUESTIONS, hookLines, machineInstallStep } from '../../train/setup/steps/60-machine-install.mjs';
import { step as telemetryStep } from '../../train/setup/steps/70-telemetry.mjs';
import { main } from '../../train/setup/wizard.mjs';
import { settingsStep } from '../../train/update-trial.mjs';
import { AFTER_LOG, afterMove, gitRunner, RECORD, REFRESH_LOG, sessionStart, startRefresh } from '../../lib/session-hook.mjs';
import { applyHook, COPIED, copyDir, entryCommand, HELD, heldEntries, holdKeys, hookPlan, hookStep, hookVerdict, MARK, promptCommand, withEntry } from '../../lib/session-hook-install.mjs';
import { moveState, stateDir, stateRoot } from '../../lib/files.mjs';
import { loadSettings, OLD_MACHINE_NAMES } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const dirs = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const NODE = process.execPath;
const ID = ['-c', 'user.name=Stand In', '-c', 'user.email=stand-in@example.com'];
const git = (/** @type {string} */ dir, /** @type {string[]} */ ...args) => execFileSync('git', ['-C', dir, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (/** @type {string} */ file, /** @type {string} */ text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

/** A temp folder: an origin, a clone that pushes to it, and `make` for each primary checkout that clones it. @param {{ product?: ((bin: (name: string) => string) => string) | null }} [o] */
function world({ product = () => 'RT_VERSION_FILE=VERSION\n' } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'session-hook-')));
  dirs.push(dir);
  const bin = (/** @type {string} */ name) => `${NODE} ${path.join(dir, 'bin', `${name}.mjs`)}`;
  for (const [name, code] of [['in-use', 0], ['free', 1]]) write(path.join(dir, 'bin', `${name}.mjs`), `process.exit(${code});\n`);
  write(path.join(dir, 'bin', 'after.mjs'), "console.log('after ran in ' + process.cwd());\n");
  const origin = path.join(dir, 'origin.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  const up = path.join(dir, 'up');
  execFileSync('git', ['clone', '-q', origin, up], { stdio: 'ignore' });
  const commit = (/** @type {Record<string, string>} */ files, /** @type {string} */ message) => {
    for (const [f, text] of Object.entries(files)) write(path.join(up, f), text);
    git(up, 'add', '-A');
    git(up, 'commit', '-q', '-m', message);
    git(up, 'push', '-q', 'origin', 'HEAD:main');
  };
  commit({ 'CLAUDE.md': 'old rules\n', 'AGENTS.md': 'old agents\n', VERSION: '1.0.0\n', ...(product == null ? {} : { 'rational-trains.product.conf': product(bin) }) }, 'one');
  const home = path.join(dir, 'home');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const env = { PATH: process.env.PATH, HOME: home, RT_CLAUDE_ACCOUNTS: 'main=~/.claude' };
  return {
    dir,
    home,
    env,
    state: path.join(dir, 'state'),
    bin,
    /** @param {string} name @param {string | null} [settings] the primary's rational-trains.env */
    make(name, settings = 'RT_PRIMARY_FOLLOWS_MAIN=yes\n') {
      const primary = path.join(dir, name);
      execFileSync('git', ['clone', '-q', origin, primary], { stdio: 'ignore' });
      if (settings != null) write(path.join(primary, 'rational-trains.env'), settings);
      return primary;
    },
    /** origin/main one commit on, which every deployment here activated unless `activated` says not. @param {Record<string, string>} [more] */
    advance(more = {}, { activated = true } = {}) {
      commit({ 'CLAUDE.md': 'new rules\n', 'AGENTS.md': 'new agents\n', VERSION: '1.0.1\n', ...more }, 'two');
      if (activated) for (const root of [path.join(dir, 'state'), stateRoot(home)]) for (const d of [[], ['deployments', 'rd']]) record(path.join(root, ...d), { version: '1.0.1', sha: git(up, 'rev-parse', 'HEAD') });
    },
    head: () => git(up, 'rev-parse', 'HEAD'),
    commit,
  };
}

/** The controller's record, as activate.mjs writes it. @param {string} folder @param {object | string} body */
const record = (folder, body) => write(path.join(folder, RECORD), typeof body === 'string' ? body : `${JSON.stringify({ at: '2026-11-11T00:00:00.000Z', caller: 'tick', ...body })}\n`);

/** @param {ReturnType<typeof world>} w @param {string} from @param {object} [o] */
function session(w, from, o = {}) {
  /** @type {import('../../lib/session-hook.mjs').AfterMove[]} */
  const started = [];
  const out = sessionStart({ env: { ...w.env, CLAUDE_PROJECT_DIR: from }, cwd: '/', state: w.state, start: (a) => started.push(a), ...o });
  return { out, started };
}

const headOf = (/** @type {string} */ dir) => git(dir, 'rev-parse', 'HEAD');

// protects: a session in a worktree that moves its own branch, or leaves the primary it reads its skills from behind
test('#428 a session in a linked worktree moves its repository\'s primary to origin/main, never the worktree; one already current says nothing', () => {
  const w = world();
  const primary = w.make('product');
  const wt = path.join(w.dir, 'product-wt-7');
  git(primary, 'worktree', 'add', '-q', '-b', 'feat/7', wt);
  const before = headOf(wt);
  w.advance();
  const { out, started } = session(w, wt);
  assert.deepEqual(out, { systemMessage: `Rational Trains: the primary checkout ${primary} moved to origin/main: 1 commit(s), 1.0.0 → 1.0.1` });
  assert.equal(headOf(primary), git(primary, 'rev-parse', 'origin/main'));
  assert.equal(headOf(wt), before);
  assert.equal(fs.readFileSync(path.join(primary, 'CLAUDE.md'), 'utf8'), 'new rules\n');
  assert.deepEqual(started, []);
  assert.equal(session(w, primary).out, null);
});

// protects: someone's work in progress or a running dev server moved under them, or a session left on old rules in silence
test('#428 on another branch, with a changed tracked file, or in use: not moved, says why, and origin/main\'s rules are in the context', () => {
  const w = world();
  const other = w.make('other');
  git(other, 'checkout', '-q', '-b', 'mine');
  const dirty = w.make('dirty');
  fs.appendFileSync(path.join(dirty, 'AGENTS.md'), 'my edit\n');
  const busy = w.make('busy', `RT_PRIMARY_FOLLOWS_MAIN=yes\nRT_PRIMARY_BUSY_COMMAND=${w.bin('in-use')}\nRT_PRIMARY_AFTER_MOVE_COMMAND=${w.bin('after')}\n`);
  w.advance();
  const heads = [other, dirty, busy].map(headOf);
  const cases = [
    [other, 'it is on mine, not main'],
    [dirty, 'a tracked file there is changed or staged'],
    [busy, `it is in use (${w.bin('in-use')} exited 0)`],
  ];
  for (const [primary, why] of cases) {
    const { out, started } = session(w, primary);
    assert.equal(out?.systemMessage, `Rational Trains: the primary checkout ${primary} was not moved to origin/main: ${why}. origin/main's CLAUDE.md and AGENTS.md are in this session's context, and they win`);
    const context = out?.hookSpecificOutput?.additionalContext ?? '';
    assert.equal(out?.hookSpecificOutput?.hookEventName, 'SessionStart');
    assert.ok(context.startsWith(`This session started in the primary checkout ${primary}, which was not moved to origin/main (${why}). The files below are origin/main's; they win`), context);
    assert.match(context, /## CLAUDE\.md, as origin\/main has it\n\nnew rules\n/);
    assert.match(context, /## AGENTS\.md, as origin\/main has it\n\nnew agents\n/);
    assert.deepEqual(started, [], 'the after-move command runs only after a move');
  }
  assert.deepEqual([other, dirty, busy].map(headOf), heads);
  assert.equal(fs.readFileSync(path.join(dirty, 'AGENTS.md'), 'utf8'), 'old agents\nmy edit\n', 'nothing stashed or reset');

  const wt = path.join(w.dir, 'other-wt');
  git(other, 'worktree', 'add', '-q', '-b', 'side', wt);
  assert.equal(session(w, wt).out?.hookSpecificOutput, undefined, 'a session in a linked worktree gets nothing extra');
});

// protects: the product's install never run after a move, or run when nothing moved
test('#428 the after-move command starts after a move only, in the primary, its log in the deployment\'s state folder', () => {
  const w = world();
  const primary = w.make('named', `RT_DEPLOYMENT=rd\nRT_PRIMARY_FOLLOWS_MAIN=yes\nRT_PRIMARY_AFTER_MOVE_COMMAND=${w.bin('after')}\n`);
  assert.deepEqual(session(w, primary).started, []);
  w.advance();
  const { out, started } = session(w, primary);
  const log = path.join(w.state, 'deployments', 'rd', AFTER_LOG);
  assert.equal(out?.systemMessage, `Rational Trains: the primary checkout ${primary} moved to origin/main: 1 commit(s), 1.0.0 → 1.0.1; ${w.bin('after')} runs in the background, its log ${log}`);
  assert.deepEqual(started.map(({ command, cwd, log: l }) => ({ command, cwd, log: l })), [{ command: w.bin('after'), cwd: primary, log }]);
  afterMove(started[0]);
  assert.match(fs.readFileSync(log, 'utf8'), new RegExp(`after ran in ${primary}\\n.*exit 0\\n$`));
});

// protects: a merge killed partway, leaving index.lock in the operator's primary, or a move that happened reported as refused
test('#539 a fetch that leaves less than the merge\'s 30s skips the move and says so; a merge stopped after HEAD moved is a move', () => {
  const w = world();
  const primary = w.make('slow', `RT_PRIMARY_FOLLOWS_MAIN=yes\nRT_PRIMARY_AFTER_MOVE_COMMAND=${w.bin('after')}\n`);
  const raced = w.make('raced', `RT_PRIMARY_FOLLOWS_MAIN=yes\nRT_PRIMARY_AFTER_MOVE_COMMAND=${w.bin('after')}\n`);
  w.advance();
  const head = headOf(primary);
  const real = gitRunner(w.env);
  let clock = 0;
  /** @type {import('../../lib/session-hook.mjs').Run} */
  const slowFetch = (file, args, o) => {
    const r = real(file, args, o);
    if (args.includes('fetch')) clock += 31_000;
    return r;
  };
  const slow = session(w, primary, { run: slowFetch, now: () => clock });
  assert.match(slow.out?.systemMessage ?? '', /was not moved to origin\/main: 29s of the hook's 60s were left, and its merge needs 30s\. origin\/main's CLAUDE\.md/);
  assert.equal(headOf(primary), head);
  assert.equal(fs.existsSync(path.join(primary, '.git', 'index.lock')), false);
  assert.deepEqual(slow.started, []);

  /** @type {(string | undefined)[]} */
  const signals = [];
  /** @type {import('../../lib/session-hook.mjs').Run} */
  const stopped = (file, args, o) => {
    const r = real(file, args, o);
    if (!args.includes('merge')) return r;
    signals.push(o.signal);
    return { status: null, stdout: '', stderr: '', error: 'spawnSync git ETIMEDOUT' };
  };
  const moved = session(w, primary, { run: stopped });
  assert.deepEqual(signals, ['SIGTERM'], 'git removes its lock on SIGTERM, never on SIGKILL');
  assert.equal(moved.out?.systemMessage, `Rational Trains: the primary checkout ${primary} moved to origin/main: 1 commit(s), 1.0.0 → 1.0.1 (git merge ended with: spawnSync git ETIMEDOUT); ${w.bin('after')} runs in the background, its log ${path.join(w.state, AFTER_LOG)}`);
  assert.equal(moved.started.length, 1);

  /** @type {import('../../lib/session-hook.mjs').Run} */
  const elsewhere = (file, args, o) => {
    if (!args.includes('merge')) return real(file, args, o);
    git(raced, 'commit', '-q', '--allow-empty', '-m', 'not origin/main');
    return { status: null, stdout: '', stderr: '', error: 'spawnSync git ETIMEDOUT' };
  };
  const other = session(w, raced, { run: elsewhere });
  assert.match(other.out?.systemMessage ?? '', /was not moved to origin\/main: git merge --ff-only refused \(spawnSync git ETIMEDOUT\)/);
  assert.deepEqual(other.started, [], 'a HEAD moved anywhere but the merge\'s target is no move');
});

// protects: a move whose own commits change the after-move command running the old one, or none, so the new checkout is never installed
test('#539 the after-move command is read from the moved checkout', () => {
  const w = world({ product: (bin) => `RT_VERSION_FILE=VERSION\nRT_PRIMARY_AFTER_MOVE_COMMAND=${bin('free')}\n` });
  const primary = w.make('product');
  w.advance({ 'rational-trains.product.conf': `RT_VERSION_FILE=VERSION\nRT_PRIMARY_AFTER_MOVE_COMMAND=${w.bin('after')}\n` });
  assert.deepEqual(session(w, primary).started.map((a) => a.command), [w.bin('after')]);
});

const PINNED = (/** @type {string} */ ref) => ({
  'rational-trains/lib/plugin-refresh.mjs': "process.exit(0);\n",
  'rational-trains/.claude-plugin/marketplace.json': JSON.stringify({ name: 'rational-delivery' }),
  '.claude/settings.json': JSON.stringify({ extraKnownMarketplaces: { 'rational-delivery': { source: { source: 'github', repo: 'example-owner/example-system', ref } } } }),
});

// protects: #950 a moved checkout whose pin the account never follows, or a session never told to restart for it
test('#950 after a move the moved copy refreshes the plugin for the session\'s account in the background; a changed pin names the restart', () => {
  const w = world();
  const primary = w.make('product');
  w.advance(PINNED('v0.7.26'));
  /** @type {import('../../lib/session-hook.mjs').Refresh[]} */
  const refreshed = [];
  const log = path.join(w.state, REFRESH_LOG);
  const moved = session(w, primary, { refresh: (/** @type {any} */ r) => refreshed.push(r) });
  assert.equal(moved.out?.systemMessage, `Rational Trains: the primary checkout ${primary} moved to origin/main: 1 commit(s), 1.0.0 → 1.0.1; the plugin follows its pin v0.7.26 in the background, its log ${log}: restart the session to load v0.7.26`);
  assert.deepEqual(refreshed.map(({ tool, cwd, account, log: l }) => ({ tool, cwd, account, log: l })), [{ tool: path.join(primary, 'rational-trains/lib/plugin-refresh.mjs'), cwd: primary, account: path.join(w.home, '.claude'), log }]);
  w.commit({ 'notes.txt': 'more\n' }, 'three');
  for (const root of [w.state, stateRoot(w.home)]) record(root, { version: '1.0.1', sha: w.head() });
  const same = session(w, primary, { env: { ...w.env, CLAUDE_PROJECT_DIR: primary, CLAUDE_CONFIG_DIR: path.join(w.home, '.claude-two') }, refresh: (/** @type {any} */ r) => refreshed.push(r) });
  assert.match(same.out?.systemMessage ?? '', /1\.0\.1 → 1\.0\.1; the plugin's refresh to its pin v0\.7\.26 runs in the background, its log \S+$/);
  assert.equal(refreshed.at(-1)?.account, path.join(w.home, '.claude-two'), "the session's own account");
  const bare = world();
  const plain = bare.make('plain');
  bare.advance({ '.claude/settings.json': PINNED('v0.7.26')['.claude/settings.json'] });
  assert.doesNotMatch(session(bare, plain, { refresh: () => assert.fail('a copy with no refresh starts none') }).out?.systemMessage ?? '', /plugin/);
});

// protects: [1829-352ebe] a pin left unread in silence because a slow merge spent the hook's 60 s
test('[1829-352ebe] the pin is read on its own budget after a slow merge, and a read that does not finish is said', () => {
  const w = world();
  const primary = w.make('slow-merge');
  const again = w.make('unread-pin');
  w.advance(PINNED('v0.7.26'));
  const real = gitRunner(w.env);
  let clock = 0;
  /** @type {import('../../lib/session-hook.mjs').Run} */
  const slowMerge = (file, args, o) => {
    const r = real(file, args, o);
    if (args.includes('merge')) clock += 59_999;
    return r;
  };
  const late = session(w, primary, { run: slowMerge, now: () => clock, refresh: () => undefined });
  assert.match(late.out?.systemMessage ?? '', /; the plugin follows its pin v0\.7\.26 in the background, its log \S+: restart the session to load v0\.7\.26$/);

  /** @type {import('../../lib/session-hook.mjs').Run} */
  const stuck = (file, args, o) => (args.includes('HEAD:.claude/settings.json') ? { status: null, stdout: '', stderr: '', error: 'spawnSync git ETIMEDOUT' } : real(file, args, o));
  const unread = session(w, again, { run: stuck, refresh: () => assert.fail('no pin read, no refresh') });
  assert.match(unread.out?.systemMessage ?? '', /moved to origin\/main: .*; the plugin's pin was not read, so no refresh started \(spawnSync git ETIMEDOUT\)$/);
});

// protects: #950 a session start that waits on the marketplace's removal and install
test('#950 the refresh starts detached: the hook returns before it ends', async () => {
  const w = world();
  const tool = path.join(w.dir, 'slow-refresh.mjs');
  write(tool, "import fs from 'node:fs';\nAtomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);\nfs.writeFileSync(process.argv.at(-1) + '.ran', JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }));\n");
  const log = path.join(w.state, REFRESH_LOG);
  const at = Date.now();
  startRefresh({ tool, cwd: w.dir, account: '/acct/x', log, env: w.env });
  assert.ok(Date.now() - at < 1000, 'returned at once');
  assert.equal(fs.existsSync(`${log}.ran`), false);
  for (let i = 0; i < 100 && !fs.existsSync(`${log}.ran`); i++) await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(JSON.parse(fs.readFileSync(`${log}.ran`, 'utf8')), { args: ['--refresh', '--config-dir', '/acct/x', '--log', log], cwd: w.dir });
});

// protects: a hook that acts on a repository whose operator never chose, or that is no deployment at all
test('#428 a repository that is no deployment, or a deployment with no RT_PRIMARY_FOLLOWS_MAIN of its own, is left alone in silence', () => {
  const plain = world({ product: null });
  const bare = plain.make('plain');
  plain.advance();
  assert.equal(session(plain, bare).out, null);
  assert.equal(session(plain, plain.dir).out, null, 'no repository at all');

  const w = world();
  const unset = w.make('unset', 'RT_DEPLOYMENT=rd\n');
  const off = w.make('off', 'RT_PRIMARY_FOLLOWS_MAIN=no\n');
  w.advance();
  for (const primary of [unset, off]) {
    const head = headOf(primary);
    assert.equal(session(w, primary).out, null);
    assert.equal(headOf(primary), head);
  }
});

// protects: a yes the wizard reads in the deployment's file in the old settings folder that the hook and the check ignore
test('#428 the hook and the check read the deployment\'s file in the old settings folder as the wizard does', () => {
  const w = world();
  const primary = w.make('rd', 'RT_DEPLOYMENT=rd\n');
  write(path.join(w.home, '.config', OLD_MACHINE_NAMES.dir, 'dispatch-rd.env'), 'RT_PRIMARY_FOLLOWS_MAIN=yes\n');
  w.advance();
  assert.match(session(w, primary).out?.systemMessage ?? '', /moved to origin\/main: 1 commit\(s\)/);
  assert.equal(hookVerdict({ env: w.env, home: w.home, checkout: primary, git: () => null }).ok, false, 'not ➖: the repository says yes');
});

// protects: a checkout moved while the operator's own file says it is in use, or held by a project line the operator overrode
test('#428 the busy command of rational-trains.env wins over the product file\'s', () => {
  const w = world({ product: (bin) => `RT_VERSION_FILE=VERSION\nRT_PRIMARY_BUSY_COMMAND=${bin('in-use')}\n` });
  const primary = w.make('product');
  w.advance();
  assert.match(session(w, primary).out?.systemMessage ?? '', /was not moved to origin\/main: it is in use/);
  fs.appendFileSync(path.join(primary, 'rational-trains.env'), `RT_PRIMARY_BUSY_COMMAND=${w.bin('free')}\n`);
  assert.match(session(w, primary).out?.systemMessage ?? '', /moved to origin\/main: 1 commit\(s\)/);
});

/** A schedule naming each checkout's dispatcher, as dispatch-cron.mjs writes its line. @param {string[]} checkouts */
const scheduleOf = (checkouts) => checkouts.map((c, i) => `4-59/20 * * * * '${path.join(c, 'train', 'dispatch.sh')}' --tick >> /dev/null 2>&1  ${TAG}${i ? `, deployment d${i}` : ''}\n`).join('');
const settingsOf = (/** @type {string} */ home) => JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'));
const oursIn = (/** @type {any} */ json) => (json.hooks?.SessionStart ?? []).flatMap((/** @type {any} */ g) => g.hooks).filter((/** @type {any} */ h) => h.command.includes(MARK));

// protects: two entries running the hook twice per session, or one deployment's no switching it off for another that said yes
test('#428 two deployments that say yes: one entry and one copy; either one turned to no keeps it, and the other still moves', () => {
  const w = world();
  const a = w.make('a');
  const b = w.make('b');
  const schedule = scheduleOf([a, b]);
  const first = applyHook(hookPlan({ env: w.env, home: w.home, schedule }));
  assert.equal(first.lines.at(-1), `session hook: on, RT_PRIMARY_FOLLOWS_MAIN=yes in ${a}, ${b}; its copy ${fs.readFileSync(path.join(systemRoot(), 'VERSION'), 'utf8').trim()} in ${copyDir(w.home)}, its entry in 1 folder(s): 1 written`);
  assert.equal(applyHook(hookPlan({ env: w.env, home: w.home, schedule })).changed, 0, 'a second run changes nothing');
  assert.deepEqual(oursIn(settingsOf(w.home)), [{ type: 'command', command: entryCommand(copyDir(w.home)), timeout: 90 }]);
  for (const f of COPIED) assert.equal(fs.readFileSync(path.join(copyDir(w.home), f), 'utf8'), fs.readFileSync(path.join(systemRoot(), f), 'utf8'));

  fs.writeFileSync(path.join(b, 'rational-trains.env'), 'RT_PRIMARY_FOLLOWS_MAIN=no\n');
  const held = applyHook(hookPlan({ env: w.env, home: w.home, schedule }));
  assert.equal(held.changed, 0);
  assert.equal(oursIn(settingsOf(w.home)).length, 1);
  w.advance();
  assert.match(session(w, a).out?.systemMessage ?? '', /moved to origin\/main/);
  assert.equal(session(w, b).out, null);

  fs.writeFileSync(path.join(a, 'rational-trains.env'), 'RT_PRIMARY_FOLLOWS_MAIN=no\n');
  const off = applyHook(hookPlan({ env: w.env, home: w.home, schedule }));
  assert.match(off.lines.at(-1) ?? '', /^session hook: off, no deployment here says RT_PRIMARY_FOLLOWS_MAIN=yes; 1 entry\(ies\) removed$/);
  assert.deepEqual(oursIn(settingsOf(w.home)), []);
  assert.equal(fs.existsSync(copyDir(w.home)), false);
});

// protects: the operator's own settings or hooks lost, a file that is not JSON written over, or a dry run that writes
test('#428 the installer keeps every other key and hook of the operator\'s, refuses a file that is not JSON, and --dry-run writes nothing', () => {
  const w = world();
  const a = w.make('a');
  const schedule = scheduleOf([a]);
  const own = { model: 'opus', hooks: { SessionStart: [{ matcher: 'startup', hooks: [{ type: 'command', command: 'echo mine' }] }], PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'guard.sh' }] }] }, env: { X: '1' } };
  write(path.join(w.home, '.claude', 'settings.json'), JSON.stringify(own));
  const family = path.join(w.home, '.claude-family');
  write(path.join(family, 'settings.json'), '{ not json');
  const env = { ...w.env, RT_CLAUDE_ACCOUNTS: 'main=~/.claude,family=~/.claude-family,gone=~/.claude-gone' };

  const dry = applyHook(hookPlan({ env, home: w.home, schedule }), { dryRun: true });
  assert.deepEqual(settingsOf(w.home), own);
  assert.equal(fs.existsSync(copyDir(w.home)), false);
  assert.ok(dry.lines.includes(`would write the SessionStart and UserPromptSubmit entries in ${path.join(w.home, '.claude', 'settings.json')}`), dry.lines.join('\n'));
  assert.match(dry.lines.at(-1) ?? '', /^session hook \(a dry run, nothing written\): on/);

  const r = applyHook(hookPlan({ env, home: w.home, schedule }));
  assert.ok(r.lines.includes(`kept: ${path.join(family, 'settings.json')} is not a JSON object whose hooks are an object, so it is never written over`), r.lines.join('\n'));
  assert.ok(r.lines.includes(`skipped: ${path.join(w.home, '.claude-gone')} is not there`), r.lines.join('\n'));
  assert.equal(fs.readFileSync(path.join(family, 'settings.json'), 'utf8'), '{ not json');
  const now = settingsOf(w.home);
  const { UserPromptSubmit: prompt, ...theirs } = now.hooks;
  assert.deepEqual({ ...now, hooks: { ...theirs, SessionStart: now.hooks.SessionStart.slice(0, 1) } }, own);
  assert.equal(oursIn(now).length, 1);
  assert.deepEqual(prompt, [{ hooks: [{ type: 'command', command: promptCommand(copyDir(w.home)), timeout: 10 }] }]);

  fs.writeFileSync(path.join(a, 'rational-trains.env'), 'RT_PRIMARY_FOLLOWS_MAIN=no\n');
  applyHook(hookPlan({ env, home: w.home, schedule }));
  assert.deepEqual(settingsOf(w.home), own);
});

// protects: #759, a `"hooks": {}` left in the person's settings once the system's entry was its last hook
test('#759 the entry removed as the last hook takes the hooks key with it; another hook keeps it', () => {
  const ours = { matcher: 'startup|resume', hooks: [{ type: 'command', command: entryCommand('/c') }] };
  const guard = [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'guard.sh' }] }];
  assert.deepEqual(withEntry({ theme: 'dark', hooks: { SessionStart: [ours] } }, null), { theme: 'dark' });
  assert.deepEqual(withEntry({ hooks: { SessionStart: [ours], PreToolUse: guard } }, null), { hooks: { PreToolUse: guard } });
});

// protects: an install from the previous release that never gets the hook, because the updater that ran was the old one
test('#428 the tick of the release that ships the hook installs it with no wizard run, says it once, and a failure is one line', () => {
  const w = world();
  const a = w.make('a');
  const c = { env: w.env, home: w.home, worktree: systemRoot(), crontab: 'CRONTAB', stateDir: w.state };
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {any} */ o) => (cmd === 'CRONTAB' ? { status: 0, stdout: scheduleOf([a]), stderr: '', error: null } : runner(cmd, args, o));
  assert.equal(hookStep({ ...c, worktree: w.dir }, run, { dry: false }), null, 'a worktree with no hook of its own does nothing');
  assert.match(hookStep(c, run, { dry: true }) ?? '', /^session hook \(a dry run, nothing written\): on/);
  assert.equal(fs.existsSync(path.join(w.home, '.claude', 'settings.json')), false);
  assert.match(hookStep(c, run, { dry: false }) ?? '', /^session hook: on, .*: 1 written$/);
  assert.equal(hookStep(c, run, { dry: false }), null);
  w.advance();
  const shell = (/** @type {string} */ from) => execFileSync('sh', ['-c', oursIn(settingsOf(w.home))[0].command], { cwd: from, encoding: 'utf8', env: { ...w.env, CLAUDE_PROJECT_DIR: from } });
  assert.deepEqual(JSON.parse(shell(a)), { systemMessage: `Rational Trains: the primary checkout ${a} moved to origin/main: 1 commit(s), 1.0.0 → 1.0.1` }, 'the copy runs on its own, as Claude Code runs the entry');
  assert.equal(shell(w.dir), '');
  fs.writeFileSync(path.join(copyDir(w.home), 'VERSION'), '0.0.1\n');
  assert.match(hookStep(c, run, { dry: false }) ?? '', /^session hook: on, .*its copy \d+(?:\.\d+){2,3} in .*: 0 written$/, 'an older copy is replaced');
  fs.writeFileSync(path.join(copyDir(w.home), 'VERSION'), '99.0.0\n');
  assert.equal(hookStep(c, run, { dry: false }), null, "another deployment's newer copy is never replaced by an older one");
  const failed = hookStep(c, () => ({ status: 1, stdout: '', stderr: 'crontab: boom', error: null }), { dry: false });
  assert.match(failed ?? '', /^session hook not reconciled \(.*\); the next tick tries again$/);
});

// protects: a check that reads green while no session would move the primary, or names no way to fix it
test('#428 the check: ➖ where the repository says no, ❌ with the wizard\'s command until installed, then ✅ with the primary against origin/main', () => {
  const w = world();
  const a = w.make('a');
  const off = w.make('off', null);
  const git2 = (/** @type {string[]} */ args) => {
    try {
      return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return null;
    }
  };
  assert.equal(hookVerdict({ env: w.env, home: w.home, checkout: off, git: git2 }).ok, null);
  const missing = hookVerdict({ env: w.env, home: w.home, checkout: a, git: git2 });
  assert.equal(missing.ok, false);
  assert.match(missing.note ?? '', /^not installed as it should be \(no copy in .*; no entry in .*settings\.json\): node \S*train\/setup\/wizard\.mjs --only machine-install$/);
  applyHook(hookPlan({ env: w.env, home: w.home, schedule: scheduleOf([a]) }));
  w.advance();
  git(a, 'fetch', '-q', 'origin');
  const ok = hookVerdict({ env: w.env, home: w.home, checkout: a, git: git2 });
  assert.equal(ok.ok, true);
  assert.match(ok.note ?? '', /^installed \(\d+(?:\.\d+){2,3}\); the primary is at [0-9a-f]{7,} on main, 1 commit\(s\) behind origin\/main as last fetched$/);
});

// protects: #2410 an update from the previous release stopped at its trial, the older hook's own gaps read as newly red by this release's trial
test("#2410 an older copy lacking a newer file and the prompt's entry is the skew alone, to the released rule and this trial; one that cannot run, or is not entered, still blocks", () => {
  const w = world();
  const a = w.make('a');
  applyHook(hookPlan({ env: w.env, home: w.home, schedule: scheduleOf([a]) }));
  const dir = copyDir(w.home);
  const file = path.join(w.home, '.claude', 'settings.json');
  fs.writeFileSync(path.join(dir, 'VERSION'), '0.0.1\n');
  fs.rmSync(path.join(dir, 'train', 'status', 'mcp-sessions.mjs'));
  write(file, JSON.stringify(withEntry({}, entryCommand(dir))));
  const note = () => hookVerdict({ env: w.env, home: w.home, checkout: a, git: () => null }).note ?? '';
  const trial = (/** @type {string} */ n) => settingsStep(new Map(), new Map([['the session hook (the primary checkout follows main, #428)', n]]));
  const older = note();
  assert.match(older, /^not installed as it should be \(its copy is 0\.0\.1, older than \d+(?:\.\d+){2,3}\):/, "0.8.4's and 0.7.47's HOOK_SKEW, as released");
  assert.match(older, /--only machine-install, which also lays what the older copy lacks \(no train\/status\/mcp-sessions\.mjs in .*; no UserPromptSubmit entry in .*settings\.json\)$/);
  assert.deepEqual([trial(older).ok, trial(older).skew.length], [true, 1], trial(older).lines.join('\n'));
  write(file, '{}');
  assert.match(note(), /; its copy is 0\.0\.1, older than [\d.]+; no entry in /);
  assert.equal(trial(note()).ok, false, 'no SessionStart entry');
  write(file, JSON.stringify(withEntry({}, entryCommand(dir))));
  fs.rmSync(path.join(dir, 'lib', 'session-hook.mjs'));
  assert.match(note(), /\(no copy in .*; its copy is 0\.0\.1, older than /);
  assert.equal(trial(note()).ok, false, 'a copy that cannot run');
});

// protects: the wizard writing the keys in a dry run, re-asking a settled answer, or an old copy's checkout given a command it lacks
test('#428 the wizard asks the three keys once, writes them where they live, and runs the checkout\'s own installer, --dry-run with it', () => {
  const w = world();
  const checkout = w.make('wizard', 'RT_REPO_OWNER=example-owner\n');
  const system = path.join(w.dir, 'system');
  write(path.join(system, 'lib', 'session-hook-install.mjs'), '');
  write(path.join(checkout, 'rational-trains.product.conf'), `RT_VERSION_FILE=VERSION\nRT_PRIMARY_AFTER_MOVE_COMMAND=${w.bin('after')}\n`);
  /** @type {string[][]} */
  const ran = [];
  const io = (/** @type {boolean} */ dryRun) => /** @type {any} */ ({ root: checkout, home: w.home, env: w.env, dryRun, run: (/** @type {string} */ f, /** @type {string[]} */ a) => (ran.push([f, ...a]), { status: 0, stdout: 'wrote x\nsession hook: on, stand-in\n', stderr: '' }), settings: () => loadSettings({ env: w.env, root: checkout, repoRoot: checkout, localDir: null }) });
  const facts = () => ({ hook: Object.fromEntries(HOOK_QUESTIONS.map((q) => [q.variable, { local: io(false).settings().atLevel(q.variable, 'local'), project: io(false).settings().atLevel(q.variable, 'project') }])) });
  const step = machineInstallStep();
  assert.deepEqual(step.questions({ pushOn: true, ...facts() }, { facts: {}, steps: [] }).map((q) => [q.id, q.default]), [['follows', 'yes'], ['busy', 'none']]);
  const answers = { follows: 'yes', busy: w.bin('in-use'), afterMove: w.bin('free') };
  const env = fs.readFileSync(path.join(checkout, 'rational-trains.env'), 'utf8');

  const dry = hookLines(facts(), answers, io(true), system);
  assert.equal(fs.readFileSync(path.join(checkout, 'rational-trains.env'), 'utf8'), env);
  assert.deepEqual(dry.filter((l) => l.mark).map((l) => l.mark), [CHECK.notMine, CHECK.notMine, CHECK.ok]);
  assert.deepEqual(ran.at(-1), [NODE, path.join(system, 'lib', 'session-hook-install.mjs'), '--install', '--repo', checkout, '--follows', 'yes', '--dry-run']);

  const real = hookLines(facts(), answers, io(false), system);
  assert.equal(real.at(-1)?.text, 'session hook: on, stand-in');
  const s = io(false).settings();
  assert.equal(s.atLevel('RT_PRIMARY_FOLLOWS_MAIN', 'local'), 'yes');
  assert.equal(s.atLevel('RT_PRIMARY_BUSY_COMMAND', 'local'), w.bin('in-use'));
  assert.equal(s.atLevel('RT_PRIMARY_AFTER_MOVE_COMMAND', 'local'), null, "the product file's key is written there");
  assert.equal(s.atLevel('RT_PRIMARY_AFTER_MOVE_COMMAND', 'project'), w.bin('free'));
  assert.deepEqual(step.questions({ pushOn: true, ...facts() }, { facts: {}, steps: [] }), []);
  assert.deepEqual(step.questions({ pushOn: true, ...facts() }, { facts: {}, steps: ['machine-install'] }).map((q) => q.default), ['yes', w.bin('in-use'), w.bin('free')]);
  assert.deepEqual(hookLines(facts(), answers, io(false), path.join(w.dir, 'old-copy')), [], 'an old copy with no installer says nothing');
});

// protects: a key the dispatcher's older loader refuses, written before its tick moves it, so every tick of a named deployment refuses
test("#533 while the dispatcher's copy is older, the wizard holds the env file's keys and the installer for its tick, which writes them and installs the hook", () => {
  const w = world();
  const checkout = w.make('held', 'RT_REPO_OWNER=example-owner\n');
  const envFile = path.join(checkout, 'rational-trains.env');
  const system = path.join(w.dir, 'system');
  write(path.join(system, 'VERSION'), '0.7.16\n');
  write(path.join(system, 'lib', 'session-hook-install.mjs'), '');
  const dispatcher = path.join(w.dir, OLD_MACHINE_NAMES.dispatcher);
  write(path.join(dispatcher, 'train', 'dispatch.sh'), '');
  write(path.join(dispatcher, 'VERSION'), '0.7.15\n');
  const env = { ...w.env, DISPATCH_STATE_DIR: w.state };
  /** @type {string[][]} */
  const ran = [];
  const io = (/** @type {boolean} */ dryRun) => /** @type {any} */ ({ root: checkout, home: w.home, env, dryRun, run: (/** @type {string} */ f, /** @type {string[]} */ a) => (ran.push([f, ...a]), { status: 0, stdout: 'session hook: on, stand-in\n', stderr: '' }), settings: () => loadSettings({ env, root: checkout, repoRoot: checkout, localDir: null }) });
  const facts = () => ({ hook: Object.fromEntries(HOOK_QUESTIONS.map((q) => [q.variable, { local: io(false).settings().atLevel(q.variable, 'local'), project: null }])) });
  const before = fs.readFileSync(envFile, 'utf8');
  const answers = { follows: 'yes', busy: w.bin('in-use') };

  assert.match(hookLines(facts(), answers, io(true), system)[0]?.text ?? '', /^would hold for the schedule's next run, /);
  assert.equal(fs.existsSync(path.join(w.state, HELD)), false, 'a dry run holds nothing');
  const held = hookLines(facts(), answers, io(false), system);
  assert.deepEqual(held.filter((l) => l.mark).map((l) => l.mark), [CHECK.ok]);
  assert.match(held[0].text, /^held for the schedule's next run, whose copy of the system \(0\.7\.15\) is older and would refuse them/);
  assert.ok(held.some((l) => /^ {2}\+ RT_PRIMARY_FOLLOWS_MAIN=yes$/.test(l.text)), 'the held lines, each as data');
  assert.equal(fs.readFileSync(envFile, 'utf8'), before, 'nothing in a file the older loader reads');
  assert.deepEqual(ran, [], 'the installer waits for the tick too');
  hookLines(facts(), { afterMove: 'none' }, io(false), system);
  assert.deepEqual(heldEntries(w.state).map((e) => e.variable), ['RT_PRIMARY_FOLLOWS_MAIN', 'RT_PRIMARY_BUSY_COMMAND', 'RT_PRIMARY_AFTER_MOVE_COMMAND'], 'a second run adds to the hold, never drops what it did not ask');

  const c = { env, home: w.home, worktree: systemRoot(), crontab: 'CRONTAB', stateDir: w.state };
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {any} */ o) => (cmd === 'CRONTAB' ? { status: 0, stdout: scheduleOf([checkout]), stderr: '', error: null } : runner(cmd, args, o));
  assert.match(hookStep(c, run, { dry: true }) ?? '', /^would write the held .* to .*rational-trains\.env$/);
  assert.equal(fs.readFileSync(envFile, 'utf8'), before);
  assert.match(hookStep(c, run, { dry: false }) ?? '', /^wrote the held .* to .*rational-trains\.env; session hook: on, RT_PRIMARY_FOLLOWS_MAIN=yes in /);
  assert.deepEqual(['RT_PRIMARY_FOLLOWS_MAIN', 'RT_PRIMARY_BUSY_COMMAND'].map((v) => io(false).settings().atLevel(v, 'local')), ['yes', w.bin('in-use')]);
  assert.equal(fs.existsSync(path.join(w.state, HELD)), false);
  assert.equal(oursIn(settingsOf(w.home)).length, 1);

  hookLines(facts(), { busy: w.bin('free') }, io(false), system);
  assert.deepEqual(heldEntries(w.state), [{ variable: 'RT_PRIMARY_BUSY_COMMAND', value: w.bin('free') }]);
  hookLines(facts(), { busy: w.bin('in-use') }, io(false), system);
  assert.equal(fs.existsSync(path.join(w.state, HELD)), false, 'an answer back to what the file holds takes its hold back');

  holdKeys(w.state, { file: envFile, entries: [{ variable: 'RT_PRIMARY_FOLLOWS_MAIN', value: 'no' }] });
  write(path.join(dispatcher, 'VERSION'), '0.7.16\n');
  assert.match(hookLines(facts(), { busy: w.bin('free') }, io(false), system)[0]?.text ?? '', /^written to rational-trains\.env:$/);
  assert.deepEqual(['RT_PRIMARY_FOLLOWS_MAIN', 'RT_PRIMARY_BUSY_COMMAND'].map((v) => io(false).settings().atLevel(v, 'local')), ['no', w.bin('free')], "an earlier hold is written with this run's answers, never dropped (#537)");
  assert.equal(fs.existsSync(path.join(w.state, HELD)), false, "the dispatcher's copy is current: nothing is held");
  assert.equal(ran.length, 2, 'the installer runs at once whenever nothing is held');
  assert.deepEqual(ran.at(-1)?.slice(-2), ['--follows', 'no']);
});

// protects: a rerun before the tick that fills the held answers with the questions' defaults, so the tick installs a hook the operator declined
test("#537 a wizard rerun before the dispatcher's tick keeps a held no, as its default or settled, and writes it once the dispatcher is current", async () => {
  const w = world();
  const checkout = w.make('rerun', 'RT_REPO_OWNER=example-owner\n');
  const envFile = path.join(checkout, 'rational-trains.env');
  write(path.join(checkout, 'train', 'dispatch.sh'), '');
  write(path.join(checkout, 'lib', 'session-hook-install.mjs'), '');
  const dispatcher = path.join(w.dir, OLD_MACHINE_NAMES.dispatcher);
  write(path.join(dispatcher, 'train', 'dispatch.sh'), '');
  write(path.join(dispatcher, 'VERSION'), '0.7.15\n');
  const env = { ...w.env, DISPATCH_STATE_DIR: w.state };
  /** @type {string[][]} */
  const ran = [];
  /** @type {string[]} */
  const said = [];
  const onMain = (/** @type {string[]} */ a) => (a[2] === 'show' ? fs.readFileSync(path.join(checkout, a[3].replace('origin/main:', '')), 'utf8') : '');
  const io = /** @type {any} */ ({ root: checkout, home: w.home, env, dryRun: false, tty: false, run: (/** @type {string} */ f, /** @type {string[]} */ a) => (f === 'git' ? { status: 0, stdout: onMain(a), stderr: '' } : (ran.push([f, ...a]), { status: 0, stdout: 'session hook: on, stand-in\n', stderr: '' })), gh: () => '[]', say: (/** @type {string} */ l) => said.push(l), ask: async () => false, settings: () => loadSettings({ env, root: checkout, repoRoot: checkout, localDir: null }) });
  const alone = [machineInstallStep()];
  const full = [machineInstallStep(), telemetryStep];
  const answers = (/** @type {object} */ a) => {
    const file = path.join(w.dir, `answers-${said.length}.json`);
    write(file, JSON.stringify(a));
    return file;
  };
  const before = fs.readFileSync(envFile, 'utf8');
  const declined = [{ variable: 'RT_PRIMARY_FOLLOWS_MAIN', value: 'no' }, { variable: 'RT_PRIMARY_BUSY_COMMAND', value: w.bin('in-use') }, { variable: 'RT_PRIMARY_AFTER_MOVE_COMMAND', value: 'none' }];

  await main(['--answers', answers({ 'machine-install.push': 'no', 'machine-install.follows': 'no', 'machine-install.busy': w.bin('in-use') })], { io, steps: alone });
  assert.deepEqual(heldEntries(w.state), declined);
  await main([], { io, steps: alone });
  assert.deepEqual(heldEntries(w.state), declined, 'asked again alone, each held answer is its default');
  await main(['--answers', answers({ 'machine-install.follows': 'no' })], { io, steps: full });
  assert.ok(said.includes("➖ machine-install.follows: Keep current (`RT_PRIMARY_FOLLOWS_MAIN=no`, held for the schedule's next run), the answer is not used"), said.join('\n'));
  assert.deepEqual(heldEntries(w.state), declined, 'settled by the hold, kept');
  assert.equal(fs.readFileSync(envFile, 'utf8'), before);
  assert.ok(!ran.some((r) => r.includes('--install')), 'the installer waits for the tick');

  write(path.join(dispatcher, 'VERSION'), '1.0.0\n');
  await main([], { io, steps: full });
  assert.deepEqual(declined.map((e) => io.settings().atLevel(e.variable, 'local')), declined.map((e) => e.value), 'the held answers are written once the dispatcher is current');
  assert.equal(fs.existsSync(path.join(w.state, HELD)), false);
  assert.deepEqual(ran.at(-1)?.slice(-2), ['--follows', 'no']);
});

// protects: a first deployment's held keys left behind in ~/.gstack by --move-state, so its tick never writes them
test("#533 the hold moves with a first deployment's state from ~/.gstack, and the tick reads it there", () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'held-move-')));
  dirs.push(home);
  write(path.join(home, '.gstack', 'dispatch-tick.lock'), '');
  const entries = [{ variable: 'RT_PRIMARY_FOLLOWS_MAIN', value: 'yes' }];
  holdKeys(stateDir(home, null), { file: path.join(home, 'p', 'rational-trains.env'), entries });
  assert.ok(fs.existsSync(path.join(home, '.gstack', HELD)));
  assert.ok(moveState(home, { crontab: '' }).includes(HELD));
  assert.equal(stateDir(home, null), path.join(home, '.rational-trains'));
  assert.deepEqual(heldEntries(stateDir(home, null)), entries);
});

const CONTROLLER = (dir = 'rational-trains/') => ({ [`${dir}lib/system-root.mjs`]: '', [`${dir}train/activate.mjs`]: '' });
const SYSTEM_AT = (/** @type {string} */ version) => ({ ...CONTROLLER(), 'rational-trains/VERSION': `${version}\n` });

// protects: a session running a release before any machine step migrated or validated it (#922 row 9(b))
test('#935 the primary stays at an origin/main the record has not activated, never running the busy command, and moves once it has', () => {
  const w = world();
  w.commit(SYSTEM_AT('0.7.24'), 'the bridge');
  const primary = w.make('p', `RT_PRIMARY_FOLLOWS_MAIN=yes\nRT_PRIMARY_BUSY_COMMAND=${w.bin('in-use')}\n`);
  const bridge = w.head();
  record(w.state, { version: '0.7.24', sha: bridge });
  w.advance(SYSTEM_AT('0.7.25'), { activated: false });
  const { out } = session(w, primary);
  assert.equal(out?.systemMessage, `Rational Trains: the primary checkout ${primary} was not moved to origin/main: origin/main brings Rational Trains 0.7.25 at ${w.head().slice(0, 8)}, not activated on this machine yet: the dispatcher's next tick activates it. origin/main's CLAUDE.md and AGENTS.md are in this session's context, and they win`);
  assert.match(out?.hookSpecificOutput?.additionalContext ?? '', /## CLAUDE\.md, as origin\/main has it\n\nnew rules\n/);
  assert.equal(headOf(primary), bridge);
  record(w.state, { version: '0.7.25', sha: w.head() });
  fs.writeFileSync(path.join(primary, 'rational-trains.env'), 'RT_PRIMARY_FOLLOWS_MAIN=yes\n');
  assert.match(session(w, primary).out?.systemMessage ?? '', /moved to origin\/main: 1 commit\(s\)/);
  assert.equal(headOf(primary), w.head());
});

// protects: [2548-e3ff96] a hotfix on main, or the pin that brings it, read by the hook as no release
test('the hook names a hotfix on origin/main, and follows a pin to one', () => {
  const w = world();
  w.commit({ ...SYSTEM_AT('0.8.7'), ...PINNED('v0.8.7') }, 'the release');
  const primary = w.make('p');
  record(w.state, { version: '0.8.7', sha: w.head() });
  w.commit({ ...SYSTEM_AT('0.8.7.1'), ...PINNED('v0.8.7.1') }, 'the hotfix');
  assert.match(session(w, primary).out?.systemMessage ?? '', /origin\/main brings Rational Trains 0\.8\.7\.1 at [0-9a-f]{8}, not activated on this machine yet/);
  record(w.state, { version: '0.8.7.1', sha: w.head() });
  assert.match(session(w, primary, { refresh: () => {} }).out?.systemMessage ?? '', /moved to origin\/main: 1 commit\(s\).*the plugin follows its pin v0\.8\.7\.1 in the background/);
});

// protects: a release whose activation failed run by every session, a same-version settings commit included
test('#935 a failed activation of origin/main names its step and the command; a commit after it is only not activated yet', () => {
  const w = world();
  w.commit(SYSTEM_AT('0.7.24'), 'the bridge');
  const primary = w.make('p', 'RT_DEPLOYMENT=rd\nRT_PRIMARY_FOLLOWS_MAIN=yes\n');
  const good = w.head();
  w.commit({ 'rational-trains.product.conf': 'RT_VERSION_FILE=VERSION\n# a product setting, the system unchanged\n' }, 'settings');
  const failed = { version: '0.7.24', sha: w.head(), step: 'check', why: 'RT_X is newly red\nmore', at: '2026-11-11T00:00:00.000Z' };
  record(path.join(w.state, 'deployments', 'rd'), { version: '0.7.24', sha: good, failed });
  assert.match(session(w, primary).out?.systemMessage ?? '', new RegExp(`was not moved to origin/main: origin/main brings Rational Trains 0\\.7\\.24 at ${w.head().slice(0, 8)}, whose activation failed at its step check \\(RT_X is newly red\\): node rational-trains/train/update\\.mjs --machine$`));
  w.commit({ 'CLAUDE.md': 'newer rules\n' }, 'three');
  assert.match(session(w, primary).out?.systemMessage ?? '', /origin\/main brings Rational Trains 0\.7\.24 at [0-9a-f]{8}, not activated on this machine yet: the dispatcher's next tick activates it/);
  assert.equal(headOf(primary), good);
});

// protects: a session that fails, or moves, because the record is gone, half-made or not the controller's
test('#935 a missing, unreadable or invalid record skips the move with its recovery, and the installed copy exits 0 with one JSON line', () => {
  const w = world();
  const primary = w.make('p');
  w.advance(CONTROLLER(), { activated: false });
  const head = headOf(primary);
  const file = path.join(w.state, RECORD);
  const why = () => session(w, primary).out?.systemMessage.split(' was not moved to origin/main: ')[1]?.split('. origin/main')[0];
  assert.equal(why(), `no release is recorded as activated on this machine (${file} is not there): node rational-trains/train/update.mjs --machine records it`);
  fs.mkdirSync(file, { recursive: true });
  assert.equal(why(), `no release is recorded as activated on this machine (${file} cannot be read (EISDIR)): node rational-trains/train/update.mjs --machine records it`);
  fs.rmSync(file, { recursive: true });
  record(w.state, '{ "sha": "abc');
  assert.equal(why(), `no release is recorded as activated on this machine (${file} is not JSON): node rational-trains/train/update.mjs --machine records it`);
  record(w.state, { version: '1.0.1', sha: 'origin/main' });
  assert.equal(why(), `${file} names no activated release: node rational-trains/train/update.mjs --machine records it`);
  assert.equal(headOf(primary), head);

  const copy = path.join(w.dir, 'state', 'session-hook');
  for (const f of COPIED) write(path.join(copy, f), fs.readFileSync(path.join(systemRoot(), f), 'utf8'));
  fs.rmSync(file);
  const r = spawnSync(NODE, [path.join(copy, 'lib', 'session-hook.mjs'), '--session-start'], { cwd: primary, encoding: 'utf8', env: { ...w.env, CLAUDE_PROJECT_DIR: primary } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.split('\n').length, 2, r.stdout);
  assert.match(JSON.parse(r.stdout).systemMessage, /was not moved to origin\/main: no release is recorded as activated on this machine \(.*activation\.json is not there\)/);
  assert.equal(headOf(primary), head);
  git(path.join(w.dir, 'up'), 'rm', '-rq', 'rational-trains');
  w.commit(CONTROLLER(''), 'the factory\'s own layout');
  record(w.state, '{}\n');
  assert.equal(why(), `${file} names no activated release: node train/activate.mjs --check records it`);
});

// protects: a deployment still on a release without the controller, whose primary the machine's newer shared hook stops moving
test('#998 an origin/main without the controller moves the primary with no record, as before 0.7.24; a git that does not answer holds it', () => {
  const w = world();
  const [primary, mute] = [w.make('p'), w.make('mute')];
  w.advance({ 'rational-trains/lib/system-root.mjs': '', 'rational-trains/VERSION': '0.7.23\n' }, { activated: false });
  assert.equal(session(w, primary).out?.systemMessage, `Rational Trains: the primary checkout ${primary} moved to origin/main: 1 commit(s), 1.0.0 → 1.0.1`);
  assert.equal(headOf(primary), w.head());
  const real = gitRunner(w.env);
  /** @type {import('../../lib/session-hook.mjs').Run} */
  const silent = (file, args, o) => (args.includes('cat-file') ? { status: null, stdout: '', stderr: '', error: 'spawnSync git ETIMEDOUT' } : real(file, args, o));
  assert.match(session(w, mute, { run: silent }).out?.systemMessage ?? '', /was not moved to origin\/main: no release is recorded as activated on this machine/);
  assert.notEqual(headOf(mute), w.head());
});

// protects: a move to whatever origin/main is by the merge, after an activation's fetch moved it past the commit checked
test('#935 the merge takes the commit the record was checked against, never origin/main resolved again', () => {
  const w = world();
  const primary = w.make('p');
  const before = headOf(primary);
  w.advance();
  const checked = w.head();
  const real = gitRunner(w.env);
  /** @type {string[][]} */
  const merges = [];
  /** @type {import('../../lib/session-hook.mjs').Run} */
  const raced = (file, args, o) => {
    if (args.includes('merge')) {
      merges.push(args.slice(2));
      git(primary, 'update-ref', 'refs/remotes/origin/main', before);
    }
    return real(file, args, o);
  };
  assert.match(session(w, primary, { run: raced }).out?.systemMessage ?? '', /moved to origin\/main: 1 commit\(s\)/);
  assert.deepEqual(merges, [['merge', '--ff-only', '-q', checked]]);
  assert.equal(headOf(primary), checked);
});

// protects: one product's technology carried into the factory's core
test('#428 the hook names no product\'s tool', () => {
  for (const file of ['lib/session-hook.mjs', 'lib/session-hook-install.mjs']) {
    const text = fs.readFileSync(path.join(systemRoot(), file), 'utf8');
    for (const word of ['pnpm', 'npm', 'vite', 'astro', 'package.json']) assert.ok(!text.includes(word), `${file} names ${word}`);
  }
});
