import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { defaultLogins } from '../../lib/config.mjs';
import { ENV_FILE, loadSettings } from '../../lib/settings.mjs';
import { CALLS, CLAUDE_ARGS, main as probeMain } from '../../train/setup/key-probe.mjs';
import { keysStep, PROBE } from '../../train/setup/steps/20-keys.mjs';
import { step as claudeAccessStep } from '../../train/setup/steps/25-claude-access.mjs';
import { main } from '../../train/setup/wizard.mjs';

const fake = (name) => `fake-${name}-for-tests-only`;
const OPENAI = fake('openai');
const DEEPSEEK = fake('deepseek');
const GEMINI = fake('gemini');
const ANTHROPIC = fake('anthropic');
const TOKEN = fake('oauth');
const SUBSCRIPTION = '`claude auth status`: the subscription';
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

function scratch(lines, mode = 0o600) {
  const root = tmp('setup-keys-');
  const git = (...args) => assert.equal(spawnSync('git', ['-C', root, ...args], { stdio: 'ignore' }).status, 0, args.join(' '));
  git('init', '-q');
  fs.writeFileSync(path.join(root, '.gitignore'), `${ENV_FILE}\n`);
  fs.writeFileSync(path.join(root, ENV_FILE), lines.map((l) => `${l}\n`).join(''));
  fs.chmodSync(path.join(root, ENV_FILE), mode);
  return { root, git, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

const logins = (found = {}) => () => ({ claude: () => found.claude ?? null, gh: () => null, gcloud: () => null, codex: () => found.codex ?? null, wrangler: () => null, deepseekFile: () => found.deepseekFile ?? null, kimiFile: () => found.kimiFile ?? null, supabaseFile: () => null });

function wizardIo(root, env = {}) {
  const said = [];
  const ran = [];
  const io = {
    root,
    home: root,
    env,
    dryRun: false,
    tty: false,
    run: (file, args) => ran.push([file, ...args]) && { status: 0, stdout: '', stderr: '' },
    gh: () => assert.fail('gh was asked'),
    say: (line) => said.push(line),
    ask: async () => false,
    settings: () => loadSettings({ env, root, localDir: null, repoRoot: root }),
  };
  return { io, ran, text: () => said.join('\n') };
}

async function wizard(root, { env = {}, found = {}, argv = [] } = {}) {
  const w = wizardIo(root, env);
  const status = await main(argv, { io: w.io, steps: [keysStep(logins(found))] });
  return { ...w, status };
}

// protects: found or missing per model through the loader and the logins, and the plan's facts and questions hold no key
test('#197 a scratch env file with fake keys: found or missing per model, and the plan holds no key', async () => {
  const s = scratch([`DEEPSEEK_API_KEY=${DEEPSEEK}`, `OPENAI_API_KEY=${OPENAI}`]);
  try {
    const opts = { env: { GEMINI_API_KEY: GEMINI }, found: { claude: SUBSCRIPTION, kimiFile: 'RT_KIMI_KEY_FILE' } };
    const plan = await wizard(s.root, { ...opts, argv: ['--plan', '--json'] });
    assert.equal(plan.status, 0);
    const [keys] = JSON.parse(plan.text()).steps;
    assert.deepEqual(keys.facts, { claude: 'found', codex: 'missing', deepseek: 'found', kimi: 'found', gemini: 'found', via: { claude: SUBSCRIPTION, deepseek: 'DEEPSEEK_API_KEY', kimi: 'RT_KIMI_KEY_FILE', gemini: 'GEMINI_API_KEY' } });
    assert.deepEqual(keys.questions.map((q) => [q.name, q.text, q.default]), ['Claude', 'DeepSeek', 'Kimi', 'Gemini'].map((m) => [`keys.${m.toLowerCase()}`, `Check that ${m} answers, with one small request?`, false]));
    for (const key of [DEEPSEEK, OPENAI, GEMINI]) assert.ok(!plan.text().includes(key), 'no key in the plan');

    const run = await wizard(s.root, opts);
    assert.equal(run.status, 0);
    assert.match(run.text(), /^Claude: found ✅ \(`claude auth status`: the subscription\)\nOpenAI \(Codex\): missing, so it is not used: OPENAI_API_KEY is only in rational-trains\.env, and its reader takes it from the environment alone: export it in your shell's profile, then run this step again\nDeepSeek: found ✅ \(`DEEPSEEK_API_KEY`\)\nKimi: found ✅ \(`RT_KIMI_KEY_FILE`\)\nGemini: found ✅ \(`GEMINI_API_KEY`\)$/m);
    assert.doesNotMatch(run.text(), /\$ /, 'no test call without a yes');
  } finally {
    s.done();
  }
});

// protects: a yes to the question offers one probe command, which still runs only on --yes, its argv holding no key
test('#197 a yes offers the test call as a yes command; it runs only with --yes', async () => {
  const s = scratch([`DEEPSEEK_API_KEY=${DEEPSEEK}`]);
  const answers = path.join(s.root, 'answers.json');
  fs.writeFileSync(answers, JSON.stringify({ 'keys.deepseek': true }));
  try {
    const offered = await wizard(s.root, { found: { claude: SUBSCRIPTION }, argv: ['--answers', answers] });
    assert.equal(offered.status, 0);
    assert.match(offered.text(), /\(on your yes, --yes keys\.deepseek: one small request/);
    assert.match(offered.text(), /not run: it waits for your yes \(--yes keys\.deepseek\)/);
    const ran = await wizard(s.root, { found: { claude: SUBSCRIPTION }, argv: ['--answers', answers, '--yes', 'keys.deepseek'] });
    assert.deepEqual(ran.ran, [[process.execPath, PROBE, 'deepseek', '--root', s.root]]);
    assert.ok(!ran.text().includes(DEEPSEEK));
  } finally {
    s.done();
  }
});

// protects: OPENAI_API_KEY counts from the environment alone; codex's own login counts, with no call to test it
test('#197 OPENAI_API_KEY only in the env file is missing and offers no call; in the environment it is found', async () => {
  const s = scratch([`OPENAI_API_KEY=${OPENAI}`]);
  try {
    const inFile = await wizard(s.root, { found: { claude: SUBSCRIPTION }, argv: ['--plan', '--json'] });
    assert.equal(JSON.parse(inFile.text()).steps[0].facts.codex, 'missing');
    assert.ok(!JSON.parse(inFile.text()).steps[0].questions.some((q) => q.name === 'keys.codex'));
    const inEnv = await wizard(s.root, { env: { OPENAI_API_KEY: OPENAI }, found: { claude: SUBSCRIPTION }, argv: ['--plan', '--json'] });
    const keys = JSON.parse(inEnv.text()).steps[0];
    assert.equal(keys.facts.codex, 'found');
    assert.equal(keys.facts.via.codex, 'OPENAI_API_KEY');
    assert.ok(keys.questions.some((q) => q.name === 'keys.codex'));
    const login = JSON.parse((await wizard(s.root, { found: { claude: SUBSCRIPTION, codex: "codex's login file" }, argv: ['--plan', '--json'] })).text()).steps[0];
    assert.equal(login.facts.codex, 'found');
    assert.ok(!login.questions.some((q) => q.name === 'keys.codex'), "codex's login file is never read, so it is never tested");
  } finally {
    s.done();
  }
});

// protects: a key beside the subscription is a note, never used; a key alone is Claude, tested by its own probe; neither is ❌
test('#206 Claude: a key beside the subscription is never used, a key alone runs Claude, neither is ❌', async () => {
  const s = scratch([]);
  try {
    const both = await wizard(s.root, { env: { ANTHROPIC_API_KEY: ANTHROPIC }, found: { claude: SUBSCRIPTION } });
    assert.equal(both.status, 0);
    assert.match(both.text(), /^Claude: found ✅ \(`claude auth status`: the subscription\)\n➖ Claude: an API key is there too, and it is never used: your subscription runs Claude$/m);

    const keyAlone = await wizard(s.root, { env: { ANTHROPIC_API_KEY: ANTHROPIC } });
    assert.equal(keyAlone.status, 0);
    assert.match(keyAlone.text(), /^Claude: found ✅ \(`ANTHROPIC_API_KEY`: no subscription, so Claude runs on the API key, billed per token\)$/m);
    const plan = JSON.parse((await wizard(s.root, { env: { ANTHROPIC_API_KEY: ANTHROPIC }, argv: ['--plan', '--json'] })).text()).steps[0];
    assert.deepEqual([plan.facts.claude, plan.facts.via.claude], ['found', 'ANTHROPIC_API_KEY']);
    assert.deepEqual(plan.questions.map((q) => q.name), ['keys.anthropic'], 'the key is tested, never the subscription');

    const neither = await wizard(s.root);
    assert.equal(neither.status, 1);
    assert.match(neither.text(), /^❌ Claude: missing, and the trains need it: claude auth login, or with no subscription put your ANTHROPIC_API_KEY in rational-trains\.env yourself, then run this step again$/m);

    const token = await wizard(s.root, { env: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN } });
    assert.match(token.text(), /^Claude: found ✅ \(`CLAUDE_CODE_OAUTH_TOKEN`\)$/m);
    assert.ok(![both, keyAlone, token].some((r) => r.text().includes(ANTHROPIC) || r.text().includes(TOKEN)));
  } finally {
    s.done();
  }
  const fileOnly = scratch([`CLAUDE_CODE_OAUTH_TOKEN=${TOKEN}`]);
  try {
    assert.match((await wizard(fileOnly.root)).text(), /^❌ Claude: missing, and the trains need it \(CLAUDE_CODE_OAUTH_TOKEN is only in rational-trains\.env/m);
  } finally {
    fileOnly.done();
  }
  const keyFile = scratch([`ANTHROPIC_API_KEY=${ANTHROPIC}`]);
  try {
    const r = await wizard(keyFile.root);
    assert.match(r.text(), /^Claude: found ✅ \(`ANTHROPIC_API_KEY`: /m, 'the loader hands the key on, so the file is a home of its own');
    assert.ok(!r.text().includes(ANTHROPIC));
  } finally {
    keyFile.done();
  }
});

// protects: a gate account's subscription other than ~/.claude's counts before the key, so api-key is never written beside it
test('#363 only a secondary RT_CLAUDE_ACCOUNTS account subscribed: Claude is found on it, and the key is neither chosen nor tested', async () => {
  const s = scratch([`ANTHROPIC_API_KEY=${ANTHROPIC}`]);
  try {
    const family = path.join(s.root, 'family');
    const env = { HOME: s.root, RT_CLAUDE_ACCOUNTS: `main=~/.claude,family=${family}` };
    const w = wizardIo(s.root, env);
    const asked = [];
    w.io.run = (file, args) => {
      if (file === 'sh') return { status: 1, stdout: '', stderr: '' };
      asked.push(args.find((a) => a.startsWith('CLAUDE_CONFIG_DIR=')));
      const subscribed = file === 'env' && args.includes(`CLAUDE_CONFIG_DIR=${family}`);
      return { status: 0, stdout: JSON.stringify({ loggedIn: subscribed, authMethod: 'claude.ai' }), stderr: '' };
    };
    assert.equal(await main([], { io: w.io, steps: [keysStep(logins()), claudeAccessStep] }), 0, w.text());
    assert.deepEqual(asked, [`CLAUDE_CONFIG_DIR=${family}`], '~/.claude is the login check, never asked twice');
    assert.match(w.text(), /^Claude: found ✅ \(your list of Claude accounts: the subscription of family\)\n➖ Claude: an API key is there too, and it is never used/m);
    assert.match(w.text(), /^Claude: the subscription runs; nothing written$/m);
    assert.doesNotMatch(fs.readFileSync(path.join(s.root, ENV_FILE), 'utf8'), /RT_CLAUDE_ACCESS/);
    const plan = wizardIo(s.root, env);
    plan.io.run = w.io.run;
    await main(['--plan', '--json'], { io: plan.io, steps: [keysStep(logins())] });
    assert.deepEqual(JSON.parse(plan.text()).steps[0].questions, [], 'the probe would ask ~/.claude, not family');
  } finally {
    s.done();
  }
});

// protects: a key its loader rejects is ❌ with the reason and no login stands in for it; a key only in the file leaves the login be
test('#334 a rejected key is ❌ with its reason whatever login exists; a file-only key does not hide a login', async () => {
  const s = scratch([`OPENAI_API_KEY=${OPENAI}`]);
  try {
    const found = { claude: SUBSCRIPTION, codex: "codex's login file", deepseekFile: 'RT_DEEPSEEK_KEY_FILE' };
    const env = { DEEPSEEK_API_KEY: 'not a key', CLAUDE_CODE_OAUTH_TOKEN: 'not a token' };
    const run = await wizard(s.root, { env, found });
    assert.equal(run.status, 1);
    assert.match(run.text(), /^❌ Claude: the settings: .*from CLAUDE_CODE_OAUTH_TOKEN in the environment\. Correct it there; then run this step again$/m);
    assert.match(run.text(), /^❌ DeepSeek: missing, so it is not used: the settings: .*from DEEPSEEK_API_KEY in the environment\. Correct it there; then run this step again$/m);
    assert.match(run.text(), /^OpenAI \(Codex\): found ✅ \(codex's login file\)$/m);
    const keys = JSON.parse((await wizard(s.root, { env, found, argv: ['--plan', '--json'] })).text()).steps[0];
    assert.deepEqual([keys.facts.claude, keys.facts.deepseek, keys.facts.codex], ['missing', 'missing', 'found']);
    assert.ok(!keys.questions.some((q) => q.name === 'keys.claude' || q.name === 'keys.deepseek'));
  } finally {
    s.done();
  }
});

// protects: the subscription is read from claude's stored login, never from an API key or a token in the environment
test("#197 defaultLogins asks claude auth status with no ANTHROPIC_* or token in claude's environment", () => {
  const bin = tmp('setup-keys-bin-');
  const saved = { PATH: process.env.PATH, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY, CLAUDE_CODE_OAUTH_TOKEN: process.env.CLAUDE_CODE_OAUTH_TOKEN };
  try {
    const answer = "{ loggedIn: true, authMethod: process.env.ANTHROPIC_API_KEY || process.env.CLAUDE_CODE_OAUTH_TOKEN ? 'api_key' : 'claude.ai' }";
    fs.writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}\nconsole.log(JSON.stringify(${answer}));\n`, { mode: 0o755 });
    Object.assign(process.env, { PATH: `${bin}${path.delimiter}${saved.PATH}`, ANTHROPIC_API_KEY: ANTHROPIC, CLAUDE_CODE_OAUTH_TOKEN: TOKEN });
    assert.equal(defaultLogins(loadSettings({ env: {}, root: null, localDir: null }), process.env, null).claude(), SUBSCRIPTION);
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(bin, { recursive: true, force: true });
  }
});

// protects: an env file other users can read is ❌; one git does not ignore stops the step before any key is looked for
test('#197 an env file of mode 644 is ❌; a tracked one is ❌ and nothing else in the step runs', async () => {
  const open = scratch([`DEEPSEEK_API_KEY=${DEEPSEEK}`], 0o644);
  try {
    const r = await wizard(open.root, { found: { claude: SUBSCRIPTION } });
    assert.equal(r.status, 1);
    assert.match(r.text(), /^❌ .*rational-trains\.env is open to other users \(mode 644\): chmod 600 .*, then run this step again$/m);
    assert.match(r.text(), /^DeepSeek: found ✅/m);
  } finally {
    open.done();
  }
  const tracked = scratch([`DEEPSEEK_API_KEY=${DEEPSEEK}`]);
  try {
    tracked.git('add', '-f', ENV_FILE);
    const w = wizardIo(tracked.root);
    const step = keysStep(() => assert.fail('a login was looked for'));
    assert.equal(await main(['--plan', '--json'], { io: w.io, steps: [step] }), 0);
    assert.deepEqual(JSON.parse(w.text()).steps[0], { id: 'keys', title: step.title, facts: {}, questions: [] });
    const run = wizardIo(tracked.root);
    assert.equal(await main([], { io: run.io, steps: [step] }), 1);
    assert.match(run.text(), /^❌ .*rational-trains\.env is not ignored by git, so a key in it would be committed, and nothing else is read until it is: printf '\\n%s\\n' rational-trains\.env >> \S*\.gitignore \(and git -C \S+ rm --cached rational-trains\.env, if git tracks it\), then run this step again$/m);
    assert.doesNotMatch(run.text(), /^(?:Claude|DeepSeek):/m);
  } finally {
    tracked.done();
  }
});

// protects: the printed command joining the env file onto a last line with no newline, or writing a stray file where the path has a space (#733 L16)
test('#733 the printed .gitignore command starts a line of its own and quotes a path with a space', async () => {
  const root = tmp('setup keys ');
  try {
    assert.equal(spawnSync('git', ['-C', root, 'init', '-q']).status, 0);
    fs.writeFileSync(path.join(root, '.gitignore'), '.env');
    fs.writeFileSync(path.join(root, ENV_FILE), '', { mode: 0o600 });
    const run = wizardIo(root);
    assert.equal(await main([], { io: run.io, steps: [keysStep(() => assert.fail('a login was looked for'))] }), 1);
    const command = /until it is: (printf .*?) \(and git -C /.exec(run.text())?.[1];
    assert.ok(command, run.text());
    assert.equal(spawnSync('bash', ['-c', command]).status, 0);
    assert.equal(fs.readFileSync(path.join(root, '.gitignore'), 'utf8'), `.env\n${ENV_FILE}\n`);
    for (const file of ['.env', ENV_FILE]) assert.equal(spawnSync('git', ['-C', root, 'check-ignore', '-q', file]).status, 0, file);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

async function standIn(status) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const sent = String(req.headers.authorization ?? req.headers['x-api-key'] ?? req.headers['x-goog-api-key']);
    seen.push({ url: req.url, sent });
    res.writeHead(status, { location: `http://127.0.0.1:1/?key=${sent}`, 'x-echo': sent });
    res.end(JSON.stringify({ error: { message: `the key ${sent} is not valid` } }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { origin: `http://127.0.0.1:${server.address().port}`, seen, close: () => new Promise((resolve) => server.close(resolve)) };
}

// protects: each probe sends its key in a header only, never in a URL, and prints only fixed words, never the answer's body
test('#197 against a stand-in server each probe sends the key in its header and prints only the fixed words', async () => {
  const dir = tmp('setup-keys-probe-');
  try {
    const kimiFile = path.join(dir, 'kimi.json');
    fs.writeFileSync(kimiFile, JSON.stringify({ KIMI_API_KEY: fake('kimi') }), { mode: 0o600 });
    const env = { HOME: dir, OPENAI_API_KEY: OPENAI, ANTHROPIC_API_KEY: ANTHROPIC, GEMINI_API_KEY: GEMINI, DEEPSEEK_API_KEY: DEEPSEEK, RT_KIMI_KEY_FILE: kimiFile };
    const keyOf = { anthropic: ANTHROPIC, codex: OPENAI, deepseek: DEEPSEEK, kimi: fake('kimi'), gemini: GEMINI };
    const words = { 200: 'answered 200: the key works', 401: 'answered 401: the key was refused', 302: 'answered 302: the key neither works nor was refused' };
    for (const [status, said] of Object.entries(words)) {
      const server = await standIn(Number(status));
      try {
        for (const model of Object.keys(CALLS)) {
          const out = [];
          const code = await probeMain([model, '--root', dir], { env, origin: server.origin, say: (l) => out.push(l) });
          assert.deepEqual(out, [`${model}: ${said}`], `${model} ${status}`);
          assert.equal(code, { 200: 0, 401: 1, 302: 2 }[status]);
          const { url, sent } = server.seen.at(-1);
          assert.equal(url, new URL(CALLS[model].url).pathname, 'one request, to its own path, with nothing in the query');
          assert.ok(sent.endsWith(keyOf[model]), `${model}: the key is in its header`);
        }
        assert.equal(server.seen.length, Object.keys(CALLS).length, 'a redirect is never followed');
      } finally {
        await server.close();
      }
    }
    const gone = await standIn(200);
    await gone.close();
    const out = [];
    assert.equal(await probeMain(['gemini', '--root', dir], { env, origin: gone.origin, say: (l) => out.push(l) }), 3);
    assert.deepEqual(out, ['gemini: no answer (network)']);
    const none = [];
    assert.equal(await probeMain(['codex', '--root', dir], { env: { HOME: dir }, origin: gone.origin, say: (l) => none.push(l) }), 4);
    assert.deepEqual(none, ['codex: no key: OPENAI_API_KEY is not in the environment']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: the probe reads RT_DEEPSEEK_KEY_FILE only when DEEPSEEK_API_KEY is not set, so a bad unused value never fails it
test('#334 a bad RT_DEEPSEEK_KEY_FILE beside DEEPSEEK_API_KEY does not fail the DeepSeek probe', async () => {
  const dir = tmp('setup-keys-probe-');
  const server = await standIn(200);
  try {
    const out = [];
    const env = { HOME: dir, DEEPSEEK_API_KEY: DEEPSEEK, RT_DEEPSEEK_KEY_FILE: 'not/a/home/path' };
    assert.equal(await probeMain(['deepseek', '--root', dir], { env, origin: server.origin, say: (l) => out.push(l) }), 0);
    assert.deepEqual(out, ['deepseek: answered 200: the key works']);
    const none = [];
    assert.equal(await probeMain(['deepseek', '--root', dir], { env: { HOME: dir, RT_DEEPSEEK_KEY_FILE: 'not/a/home/path' }, origin: server.origin, say: (l) => none.push(l) }), 4);
  } finally {
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: [2495-fe37a2] the subscription's test is one word from `claude -p --max-turns 1`, no ANTHROPIC_* in its child, in a coverage build too
test('#197 the subscription is tested by claude -p with no ANTHROPIC_* in its environment', async (t) => {
  if (!process.env.NODE_V8_COVERAGE) {
    process.env.NODE_V8_COVERAGE = tmp('setup-keys-v8-');
    t.after(() => {
      fs.rmSync(process.env.NODE_V8_COVERAGE, { recursive: true, force: true });
      delete process.env.NODE_V8_COVERAGE;
    });
  }
  const calls = [];
  const env = { PATH: '/usr/bin', CLAUDE_CODE_OAUTH_TOKEN: TOKEN, ANTHROPIC_API_KEY: ANTHROPIC, ANTHROPIC_BASE_URL: 'http://127.0.0.1:1', CLAUDE_CODE_USE_BEDROCK: '1' };
  for (const [status, code, said] of [[0, 0, 'answered: the subscription works'], [1, 1, 'claude -p failed (exit 1): the subscription did not answer'], [null, 3, 'no answer (a timeout, or no claude)']]) {
    const out = [];
    const run = (file, args, childEnv) => calls.push({ file, args, childEnv }) && status;
    assert.equal(await probeMain(['claude'], { env, run, say: (l) => out.push(l) }), code);
    assert.deepEqual(out, [`claude: ${said}`]);
  }
  assert.deepEqual(calls[0].file, 'claude');
  assert.deepEqual(calls[0].args.slice(0, 3), ['-p', '--max-turns', '1']);
  assert.equal(calls[0].args, CLAUDE_ARGS);
  // Under NODE_V8_COVERAGE, spawnSync adds that key to the env it is handed: rt#1672
  const { NODE_V8_COVERAGE: _coverage, ...childEnv } = calls[0].childEnv;
  assert.deepEqual(childEnv, { PATH: '/usr/bin', CLAUDE_CODE_OAUTH_TOKEN: TOKEN });
  assert.equal(await probeMain(['openai']), 64);
});
