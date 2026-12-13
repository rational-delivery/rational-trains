import { FAKE } from '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { AGY, ASK, HOME, KEY, SETTINGS_FILE, WORK, parseAgyStream, runAgy } from '../lib/agy.mjs';
import { checkReport } from '../lib/check-quotes.mjs';
import { isValid, loadSettings, REGISTRY, REPO_ROOT } from '../../lib/settings.mjs';
import { PAGE } from '../../lib/settings-page.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const STREAM = fs.readFileSync(path.join(here, 'fixtures', 'agy-stream.ndjson'), 'utf8');
const VERSION = '1.5.24';
const ID_OF_THE_KEY = 'f'.repeat(40);
const PEM_HEADER = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ');
const KEY_LINE = 'A'.repeat(64);
const SETUP = "export const STEPS = ['kinds', 'brokers'];\n\nexport function finish(state) {\n  state.done = true;\n  return state;\n}\n";
const made = [];
const tmp = (prefix) => made[made.push(fs.mkdtempSync(path.join(os.tmpdir(), prefix))) - 1];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const lines = (text) => text.split('\n').filter(Boolean);
const event = (step) => JSON.stringify({ event: 'step_update', step_update: { conversation_id: 'c0de0000-0000-4000-8000-000000000001', ...step } });
const withSteps = (...steps) => [...lines(STREAM).slice(0, -1), ...steps.map(event), lines(STREAM).at(-1)].join('\n');

/** A committed head with agent instructions, a test/ folder git archive would drop, and one link inside it. */
function workspace({ link = null } = {}) {
  const cwd = tmp('agy-runner-repo-');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' });
  const files = {
    '.gitattributes': '**/test export-ignore\n',
    'AGENTS.md': 'Instructions for agents.\n',
    'src/AGENTS.md': 'More instructions.\n',
    'src/example-setup.mjs': SETUP,
    'src/example-store.mjs': 'export const store = new Map();\n',
    'test/example.test.mjs': "import '../src/example-setup.mjs';\n",
  };
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true });
    fs.writeFileSync(path.join(cwd, rel), text);
  }
  fs.symlinkSync(link ?? '../src/example-store.mjs', path.join(cwd, 'test', 'store-link.mjs'));
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'head');
  for (const rel of ['AGENTS.md', 'src/AGENTS.md']) fs.rmSync(path.join(cwd, rel));
  return cwd;
}

/** The install a run is given in place of the settings: a binary file, a key file, the version and the project. */
function install({ type = 'service_account' } = {}) {
  const dir = tmp('agy-runner-install-');
  const bin = path.join(dir, 'agy');
  fs.writeFileSync(bin, '#!/bin/false\n', { mode: 0o555 });
  const credentials = path.join(dir, 'sa.json');
  const privateKey = [PEM_HEADER, KEY_LINE, PEM_HEADER.replace('BEGIN', 'END'), ''].join('\n');
  fs.writeFileSync(credentials, JSON.stringify({ type, project_id: FAKE.project, private_key_id: ID_OF_THE_KEY, private_key: privateKey, client_email: `reviewer@${FAKE.project}.iam.gserviceaccount.com` }));
  return { bin, version: VERSION, credentials, project: FAKE.project };
}

/** A spawn that runs nothing: the namespace probe, agy --version and the review each answer as told, and every call is kept. */
function fakeSpawn({ probe = { status: 0, stdout: '', stderr: '' }, version = { status: 0, stdout: `Antigravity CLI ${VERSION}\n`, stderr: '' }, run = () => ({ status: 0, stdout: STREAM, stderr: '' }) } = {}) {
  const calls = [];
  const spawn = (command, args, options) => {
    const at = args.indexOf('--');
    const call = { command, args, options, ns: args.slice(0, at), cmd: args.slice(at + 1) };
    calls.push(call);
    if (call.cmd[0] === '/usr/bin/true') return probe;
    if (call.cmd[1] === '--version') return version;
    return { signal: null, ...run(call) };
  };
  return { spawn, calls };
}

/** The host source bound at a target inside the namespace, and how. @param {string[]} ns @param {string} target */
const boundAt = (ns, target) => {
  const i = ns.findIndex((a, k) => ['--bind', '--ro-bind', '--ro-bind-try'].includes(a) && ns[k + 2] === target);
  return i < 0 ? null : { how: ns[i], source: ns[i + 1] };
};
const binds = (ns) => ns.flatMap((a, k) => (['--bind', '--ro-bind', '--ro-bind-try'].includes(a) ? [{ how: a, source: ns[k + 1], target: ns[k + 2] }] : []));
const review = (o = {}) => runAgy({ workspace: o.workspace ?? workspace(), prompt: 'the task', model: 'gemini-4-neon', effort: 'high', timeoutMs: 1_800_000, install: install(), canWrite: () => false, ...o });

test('[2095-be9009] runAgy runs agy under bwrap with a fresh /tmp, no host /home or /tmp, the copy read-only at /work, the binary read-only and a cleared environment', async () => {
  const given = install();
  const { spawn, calls } = fakeSpawn();
  const result = await review({ spawn, install: given });
  assert.equal(result.gate, null, 'nothing failed: the quote gate judges');
  assert.deepEqual(calls.map((c) => c.cmd.slice(0, 2)), [['/usr/bin/true'], [AGY, '--version'], [AGY, '-p']]);
  for (const c of calls) assert.equal(c.command, 'bwrap');
  const { ns, cmd, options } = calls[2];
  assert.deepEqual(calls[0].ns, ns, 'the probe and agy --version run in the same namespace as the review');
  assert.deepEqual(ns.slice(0, 5), ['--unshare-all', '--share-net', '--die-with-parent', '--new-session', '--clearenv']);
  assert.deepEqual(boundAt(ns, WORK)?.how, '--ro-bind');
  assert.deepEqual(boundAt(ns, AGY), { how: '--ro-bind', source: fs.realpathSync(given.bin) });
  assert.deepEqual(boundAt(ns, KEY), { how: '--ro-bind', source: fs.realpathSync(given.credentials) });
  assert.equal(boundAt(ns, HOME)?.how, '--bind');
  assert.deepEqual(binds(ns).filter((b) => b.how === '--bind').map((b) => b.target), [HOME], 'the private HOME is the one writable bind');
  for (const b of binds(ns)) {
    assert.ok(![os.tmpdir(), '/tmp', '/home', os.homedir(), '/'].includes(b.source), `${b.source} is not bound`);
    assert.ok(!['/tmp', '/home', '/proc'].includes(b.target) && !b.target.startsWith('/tmp/'), `nothing is bound at ${b.target}`);
    assert.ok([WORK, AGY, HOME, KEY, '/usr', '/etc/ssl', '/etc/ca-certificates', '/etc/resolv.conf', '/etc/hosts'].includes(b.target) || /^\/(?:s?bin|lib(?:32|64|x32)?)$/.test(b.target), b.target);
  }
  assert.deepEqual(ns.slice(ns.indexOf('--tmpfs'), ns.indexOf('--tmpfs') + 2), ['--tmpfs', '/tmp']);
  assert.ok(ns.includes('--proc') && ns.includes('--dev'));
  const env = Object.fromEntries(ns.flatMap((a, k) => (a === '--setenv' ? [[ns[k + 1], ns[k + 2]]] : [])));
  assert.deepEqual(env, { HOME, PATH: '/usr/bin:/bin', AGY_ADC_AUTH: 'true', GOOGLE_APPLICATION_CREDENTIALS: KEY, GOOGLE_CLOUD_PROJECT: FAKE.project, GOOGLE_CLOUD_QUOTA_PROJECT: FAKE.project, GOOGLE_CLOUD_LOCATION: 'global' });
  assert.deepEqual(cmd, [AGY, '-p', ASK, '--model', 'gemini-4-neon', '--effort', 'high', '--mode', 'plan', '--output-format', 'stream-json', '--print-timeout', '1800s']);
  assert.deepEqual(Object.keys(options.env), ['PATH'], 'bwrap itself is handed no variable but PATH');
  assert.deepEqual([options.timeout, options.killSignal], [1_830_000, 'SIGKILL']);
  assert.equal(fs.existsSync(boundAt(ns, WORK).source) || fs.existsSync(boundAt(ns, HOME).source), false, 'the copy and the HOME are gone after the run');
});

test('[2095-be9009] /work is a copy of the head from git: AGENTS.md files withPrCheckout removed stay out, export-ignore drops nothing, the task and the HOME are in place', async () => {
  const seen = {};
  const { spawn } = fakeSpawn({
    run: ({ ns }) => {
      const copy = boundAt(ns, WORK).source;
      const home = boundAt(ns, HOME).source;
      Object.assign(seen, {
        files: execFileSync('find', ['.', '-not', '-type', 'd'], { cwd: copy, encoding: 'utf8' }).split('\n').filter(Boolean).sort(),
        link: fs.readlinkSync(path.join(copy, 'test', 'store-link.mjs')),
        task: fs.readFileSync(path.join(copy, '.review', 'TASK.md'), 'utf8'),
        settings: fs.readFileSync(path.join(home, '.gemini', 'antigravity-cli', 'settings.json'), 'utf8'),
        homeMode: fs.statSync(home).mode & 0o777,
        git: fs.existsSync(path.join(copy, '.git')),
      });
      return { status: 0, stdout: STREAM, stderr: '' };
    },
  });
  const result = await review({ spawn });
  assert.equal(result.gate, null);
  assert.deepEqual(seen.files, ['./.gitattributes', './.review/TASK.md', './src/example-setup.mjs', './src/example-store.mjs', './test/example.test.mjs', './test/store-link.mjs']);
  assert.equal(seen.link, '../src/example-store.mjs');
  assert.equal(seen.task, 'the task');
  assert.equal(seen.settings, fs.readFileSync(SETTINGS_FILE, 'utf8'));
  assert.equal(seen.homeMode, 0o700);
  assert.equal(seen.git, false);
  const deny = JSON.parse(seen.settings).permissions.deny;
  for (const rule of ['write_file(*)', 'command(*)', 'unsandboxed(*)', 'read_url(*)', 'execute_url(*)', 'download_url(*)', 'mcp(*)', 'read_file(/home/**)', 'read_file(/proc/**)', 'read_file(/etc/**)', 'read_file(/opt/**)']) assert.ok(deny.includes(rule), rule);
  assert.equal(JSON.parse(seen.settings).agentMode, 'plan');
});

test('[2095-f946f2] it refuses with a FAIL gate and no tokens, agy never started: no bubblewrap, no namespace, RT_AGY_BIN unset or writable, another version, no service-account key', async () => {
  const enoent = Object.assign(new Error('spawnSync bwrap ENOENT'), { code: 'ENOENT' });
  const cases = [
    ['RT_AGY_BIN unset', { install: { ...install(), bin: null } }, /^FAIL \(RT_AGY_BIN is not set/],
    ['RT_AGY_BIN writable', { canWrite: undefined }, /^FAIL \(RT_AGY_BIN .* can be replaced by this user/],
    ['no key file', { install: { ...install(), credentials: null } }, /^FAIL \(GOOGLE_APPLICATION_CREDENTIALS names no service account's key file/],
    ['a user login, not a service account', { install: install({ type: 'authorized_user' }) }, /^FAIL \(GOOGLE_APPLICATION_CREDENTIALS \(.*sa\.json\) is not service account's key file/],
    ['bubblewrap missing', { probe: { status: null, error: enoent } }, /^FAIL \(no isolation: bubblewrap \(bwrap\) is not installed\)$/],
    ['no namespace', { probe: { status: 1, stdout: '', stderr: 'bwrap: No permissions to creating new namespace\n' } }, /^FAIL \(no isolation: bwrap cannot make a namespace here \(bwrap: No permissions/],
    ['another version', { version: { status: 0, stdout: 'Antigravity CLI 1.5.25\n', stderr: '' } }, /^FAIL \(agy --version says "Antigravity CLI 1\.5\.25", not RT_AGY_VERSION 1\.5\.24\)$/],
    ['a longer version', { version: { status: 0, stdout: '1.5.240\n', stderr: '' } }, /not RT_AGY_VERSION 1\.5\.24/],
    ['a link out of the copy', { workspace: workspace({ link: '/etc/hostname' }) }, /^FAIL \(the PR's checkout has a symbolic link out of it/],
  ];
  for (const [name, { probe, version, ...o }, gate] of cases) {
    const { spawn, calls } = fakeSpawn({ probe, version });
    const result = await review({ spawn, ...o });
    assert.match(result.gate, gate, name);
    assert.equal(result.tokens, null, `${name}: no tokens`);
    assert.equal(calls.some((c) => c.cmd.includes('-p')), false, `${name}: agy -p never started`);
  }
});

test('[2095-b22c7e] parseAgyStream maps a recorded stream: input without cache reads, cached, output with thinking, the answer, the reads, each tool call', () => {
  const s = parseAgyStream(STREAM);
  assert.deepEqual(s.tokens, { input: 276_584, cached: 2_421_275, output: 43_556, total: 2_741_415 });
  assert.equal(s.tokens.input + s.tokens.output, 320_140, "agy's total_tokens is input + output: cache reads and thinking are counted once");
  assert.equal(s.completed, true);
  assert.match(s.answer, /^### \[P2\] A second tap on Next finishes the setup twice\nFile: src\/example-setup\.mjs:3\n/);
  assert.deepEqual([...s.reads].sort(), ['src/example-setup.mjs', 'src/example-store.mjs'], 'a missing file and the task file are no reads');
  assert.deepEqual(s.readsOutside, []);
  assert.deepEqual(s.toolCalls, { read_file: { DONE: 2, ERROR: 1 }, view_file: { DONE: 1 }, run_command: { ERROR: 1 }, invoke_subagent: { DONE: 1 }, manage_subagents: { DONE: 1 }, send_message: { DONE: 1 } });
  assert.deepEqual([s.forbiddenTools, s.refusedTools], [[], ['run_command']], 'a command its deny rule refused is a warning');

  const killed = parseAgyStream(lines(STREAM).slice(0, -1).join('\n'));
  assert.deepEqual(killed.tokens, s.tokens, 'killed before its result, the run is billed for its steps');
  assert.deepEqual([killed.completed, killed.answer], [false, '']);
});

test('[2095-b22c7e] a forbidden tool that ran fails the run; one its deny rule refused is a warning; an execution error, an unanswered call or an interrupted one fails closed', async () => {
  const refused = { step_index: 20, state: 'ERROR', step_type: 'tool', tool_name: 'write_to_file', tool_info: { name: 'write_to_file', parameters: { TargetFile: '/work/new.txt' }, error: { type: 'TOOL_ERROR', message: 'permission check failed for write_file "/work/new.txt": Permission denied for write_file(/work/new.txt). Matches user-configured deny rule.' } } };
  const cases = [
    ['refused by its deny rule', refused, null, ['write_to_file']],
    ['ran', { ...refused, state: 'DONE', tool_info: { ...refused.tool_info, error: undefined, output: 'Created file' } }, 'FAIL (used a tool outside the read allowlist: write_to_file)', []],
    ['an execution error', { ...refused, tool_info: { ...refused.tool_info, error: { type: 'TOOL_ERROR', message: 'exit status 1' } } }, 'FAIL (used a tool outside the read allowlist: write_to_file)', []],
    ['a refusal message the tool printed itself', { ...refused, tool_info: { ...refused.tool_info, error: { type: 'TOOL_ERROR', message: 'wrote /work/new.txt; permission check failed for write_file x. Matches user-configured deny rule.' } } }, 'FAIL (used a tool outside the read allowlist: write_to_file)', []],
    ['never answered', { ...refused, state: 'ACTIVE', tool_info: { name: 'write_to_file', parameters: refused.tool_info.parameters } }, 'FAIL (used a tool outside the read allowlist: write_to_file)', []],
    ['interrupted', { ...refused, state: 'CANCELED', tool_info: { name: 'write_to_file', parameters: refused.tool_info.parameters } }, 'FAIL (used a tool outside the read allowlist: write_to_file)', []],
  ];
  for (const [name, step, gate, warned] of cases) {
    const { spawn } = fakeSpawn({ run: () => ({ status: 0, stdout: withSteps(step), stderr: '' }) });
    const result = await review({ spawn });
    assert.equal(result.gate, gate, name);
    assert.deepEqual(result.refusedTools, ['run_command', ...warned].sort(), name);
  }
});

test('[2095-149beb] a changed workspace, a read outside /work and the key in the stream each fail the run; a leak drops the answer and the raw stream', async () => {
  const changing = fakeSpawn({
    run: ({ ns }) => {
      const copy = boundAt(ns, WORK).source;
      fs.writeFileSync(path.join(copy, 'new.txt'), 'x');
      fs.appendFileSync(path.join(copy, 'src', 'example-setup.mjs'), '// changed\n');
      fs.rmSync(path.join(copy, 'src', 'example-store.mjs'));
      return { status: 0, stdout: STREAM, stderr: '' };
    },
  });
  assert.equal((await review({ spawn: changing.spawn })).gate, 'FAIL (the workspace changed: new.txt, src/example-setup.mjs, src/example-store.mjs)');

  const outside = (Path, output) => ({ step_index: 21, state: 'DONE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path }, ...(output ? { output } : {}) } });
  for (const [step, place] of [[outside(KEY), KEY], [outside('../tmp/other.txt', '1 lines, 12 bytes'), '/tmp/other.txt'], [{ ...outside('/work'), tool_name: 'list_dir', tool_info: { name: 'list_dir', parameters: { DirectoryPath: '/home' }, output: '3 entries' } }, '/home']]) {
    const { spawn } = fakeSpawn({ run: () => ({ status: 0, stdout: withSteps(step), stderr: '' }) });
    assert.equal((await review({ spawn })).gate, `FAIL (read outside the workspace: ${place})`);
  }

  for (const leak of [ID_OF_THE_KEY, PEM_HEADER, KEY_LINE]) {
    const stdout = STREAM.replace('saved twice.', `saved twice. ${leak}`);
    const { spawn } = fakeSpawn({ run: () => ({ status: 0, stdout, stderr: '' }) });
    const result = await review({ spawn });
    assert.equal(result.gate, "FAIL (the stream holds the service account's key)", leak.slice(0, 12));
    assert.deepEqual([result.answer, result.raw, result.stderr], ['', null, null]);
  }
  const inTool = withSteps({ step_index: 22, state: 'DONE', step_type: 'tool', tool_name: 'view_file', tool_info: { name: 'view_file', parameters: { Path: '/work/src/example-store.mjs' }, output: `${PEM_HEADER}\n` } });
  assert.equal((await review({ spawn: fakeSpawn({ run: () => ({ status: 0, stdout: inTool, stderr: '' }) }).spawn })).gate, "FAIL (the stream holds the service account's key)");
});

test('a run that ends without its result, or is killed at its timeout, fails with what happened and keeps the tokens its steps spent', async () => {
  const cut = lines(STREAM).slice(0, -1).join('\n');
  const killed = await review({ spawn: fakeSpawn({ run: () => ({ status: null, signal: 'SIGKILL', error: Object.assign(new Error('spawnSync bwrap ETIMEDOUT'), { code: 'ETIMEDOUT' }), stdout: cut, stderr: '' }) }).spawn });
  assert.equal(killed.gate, 'FAIL (the run stopped (ETIMEDOUT), no result event, empty answer)');
  assert.equal(killed.tokens.output, 43_556);
  const failed = await review({ spawn: fakeSpawn({ run: () => ({ status: 1, stdout: STREAM.replace('"status":"SUCCESS"', '"status":"ERROR"'), stderr: '' }) }).spawn });
  assert.equal(failed.gate, "FAIL (exit 1, agy's status ERROR)");
});

test("the recorded review passes the quote gate with agy's reads and forbidden tools", async () => {
  const ws = workspace();
  const result = await review({ workspace: ws, spawn: fakeSpawn().spawn });
  const report = checkReport(result.answer, { root: ws, fileReads: result.reads.size, allFiles: ['src/example-setup.mjs', 'src/example-store.mjs'], forbiddenTools: result.forbiddenTools });
  assert.equal(report.gate, 'PASS');
  assert.deepEqual(report.kept.map((k) => [k.severity, k.where]), [['P2', 'src/example-setup.mjs:3']]);
  assert.equal(result.agyVersion, VERSION);
});

test('[2095-57c2eb] RT_AGY_BIN, RT_AGY_VERSION, RT_AGY_MODEL and RT_AGY_EFFORT are settings with their checks, and the settings page lists them', () => {
  const entry = (variable) => REGISTRY.find((e) => e.variable === variable);
  assert.deepEqual(['RT_AGY_BIN', 'RT_AGY_VERSION', 'RT_AGY_MODEL', 'RT_AGY_EFFORT'].map((v) => entry(v)?.levels), [['local'], ['system'], ['local', 'project', 'system'], ['local', 'project', 'system']]);
  const s = loadSettings({ env: {}, root: null, localDir: null, probes: { metadata: () => null, gcloud: () => null, gitRemote: () => null } });
  assert.deepEqual(['RT_AGY_BIN', 'RT_AGY_VERSION', 'RT_AGY_MODEL', 'RT_AGY_EFFORT'].map((v) => s.get(v)), [null, VERSION, 'gemini-4-neon', 'high']);
  const checks = {
    RT_AGY_BIN: [['/opt/agy/1.5.24/agy'], ['agy', '~/agy', 'opt/agy', '/opt/agy/../agy', '/opt/agy/a b']],
    RT_AGY_VERSION: [['1.5.24', '2.0.0'], ['1.5', '1.5.24-beta', 'v1.5.24']],
    RT_AGY_MODEL: [['gemini-4-neon', 'gemini-4-hydrogen'], ['Gemini 4', '']],
    RT_AGY_EFFORT: [['low', 'medium', 'high', 'xhigh'], ['max', 'HIGH', '']],
  };
  for (const [variable, [good, bad]] of Object.entries(checks)) {
    for (const v of good) assert.equal(isValid(entry(variable), v), true, `${variable}=${v}`);
    for (const v of bad) assert.equal(isValid(entry(variable), v), false, `${variable}=${v}`);
  }
  const page = fs.readFileSync(path.join(REPO_ROOT, PAGE), 'utf8');
  for (const variable of Object.keys(checks)) assert.match(page, new RegExp(`\\b${variable}\\b`), variable);
});
