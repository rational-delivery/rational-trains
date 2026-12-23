import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { CODEX_MODEL, CODEX_UPGRADE } from '../codex-train.mjs';
import { ENV_FILE, loadSettings, parseEnvFile, PRODUCT_FILE } from '../../lib/settings.mjs';
import { keysStep } from '../../train/setup/steps/20-keys.mjs';
import { deploymentStep } from '../../train/setup/steps/30-deployment.mjs';
import { main } from '../../train/setup/wizard.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const NO_GCLOUD = { cloud: false, gcloud: { installed: false, account: false, project: null }, gh: { project: false } };
const SUBSCRIPTION = { claude: 'found', codex: 'missing', deepseek: 'missing', kimi: 'missing', gemini: 'missing', via: { claude: 'the subscription' } };
const CODEX_PLAN = { ...SUBSCRIPTION, codex: 'found', via: { ...SUBSCRIPTION.via, codex: "codex's login file" } };

function scratch() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quick-start-1639-'));
  for (const args of [['init', '-q'], ['remote', 'add', 'origin', 'https://github.com/acme/shop.git']]) assert.equal(spawnSync('git', ['-C', root, ...args]).status, 0);
  fs.writeFileSync(path.join(root, '.gitignore'), `${ENV_FILE}\n`);
  return { root, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

const factsStep = (id, facts) => ({ id, title: id, detect: () => facts, questions: () => [], apply: () => ({ lines: [], status: 0, commands: [] }) });

const ON_PLAN = 'Logged in using ChatGPT';

async function wizard(root, { keys = SUBSCRIPTION, answers = null, argv = [], keysOf = null, login = ON_PLAN } = {}) {
  const said = [];
  const io = {
    root,
    home: root,
    env: {},
    dryRun: false,
    tty: false,
    run: (file, args) => (file === 'git' ? spawnSync(file, args, { encoding: 'utf8' }) : { status: 0, stdout: file === 'codex' && args.join(' ') === 'login status' ? login : '', stderr: '' }),
    gh: () => assert.fail('gh was asked'),
    say: (line) => said.push(line),
    ask: async () => false,
    prompt: async () => '',
    settings: () => loadSettings({ env: {}, root, localDir: null, repoRoot: root }),
  };
  const extra = [];
  if (answers) {
    const file = path.join(root, '.answers.json');
    fs.writeFileSync(file, JSON.stringify(answers));
    extra.push('--answers', file);
  }
  const steps = [factsStep('machine', NO_GCLOUD), keysOf ?? factsStep('keys', keys), deploymentStep(() => ({ lines: [], status: 0 }))];
  const status = await main([...extra, ...argv], { io, steps });
  return { status, text: said.join('\n') };
}

const quickPlan = async (root, keys, login = ON_PLAN) => {
  const r = await wizard(root, { keys, login, argv: ['--plan', '--json', '--quick'] });
  assert.equal(r.status, 0, r.text);
  return JSON.parse(r.text).steps.find((s) => s.id === 'deployment');
};
const productOf = (root) => parseEnvFile(fs.readFileSync(path.join(root, PRODUCT_FILE), 'utf8'), PRODUCT_FILE);

// protects: the quick start leaving RT_TODO_LIST at none unasked, or asking again a place already written
test('[1639-bac4a1] a fresh quick start asks where the to-do list lives, rt/todo offered first, though its default is none; a kept place is not asked again', async () => {
  const { root, done } = scratch();
  try {
    const deployment = await quickPlan(root, SUBSCRIPTION);
    const todo = deployment.questions.find((q) => q.name === 'deployment.RT_TODO_LIST');
    assert.equal(todo?.default, 'none');
    assert.ok(!deployment.defaults.some((d) => d.name === 'deployment.RT_TODO_LIST'), 'never kept unasked');
    const order = ['rt/todo', "a GitHub Discussion's address", 'none'].map((w) => todo.text.indexOf(w));
    assert.ok(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1])), todo.text);
    assert.equal((await wizard(root, { answers: { 'deployment.RT_TODO_LIST': 'rt/todo' } })).status, 0);
    const again = await quickPlan(root, SUBSCRIPTION);
    assert.ok(!again.questions.some((q) => q.name === 'deployment.RT_TODO_LIST'), 'the place written is kept');
  } finally {
    done();
  }
});

// protects: Codex found but never offered per car, asked twice, or its yes writing one list only
test('[1639-633fa5] Codex found: the quick start asks one question, and its yes writes Codex per car and at the close-out', async () => {
  const { root, done } = scratch();
  try {
    const deployment = await quickPlan(root, CODEX_PLAN);
    const codex = deployment.questions.filter((q) => /codex/i.test(q.name));
    assert.deepEqual(codex.map((q) => [q.name, q.default]), [['deployment.codex', true]]);
    assert.match(codex[0].text, /each car, in round 1 beside Sonnet and never blocking \(`RT_CAR_REVIEWERS`\), and of each whole train at its close-out \(`RT_CLOSEOUT_REVIEWERS`\)/);
    const yes = await wizard(root, { keys: CODEX_PLAN, answers: { 'deployment.codex': 'yes' } });
    assert.equal(yes.status, 0, yes.text);
    assert.deepEqual([productOf(root).RT_CAR_REVIEWERS, productOf(root).RT_CLOSEOUT_REVIEWERS], ['sonnet,codex', 'claude,codex']);
    const kept = await quickPlan(root, CODEX_PLAN);
    assert.ok(!kept.questions.some((q) => q.name === 'deployment.codex'), 'Codex on both is kept, not asked again');
  } finally {
    done();
  }
});

// protects: Codex defaulted on for an auth file that holds an API key, where a car is never reviewed and the close-out is billed per token
test('[1639-633fa5] Codex logged in with an API key: the question is asked, its default no, and it says why', async () => {
  const { root, done } = scratch();
  try {
    const [codex] = (await quickPlan(root, CODEX_PLAN, 'Logged in using an API key - sk-proj-***')).questions.filter((q) => q.name === 'deployment.codex');
    assert.equal(codex?.default, false);
    assert.match(codex.why, /no ChatGPT plan login is confirmed, and a car is never reviewed on an API key/);
    assert.equal((await quickPlan(root, CODEX_PLAN, '')).questions.find((q) => q.name === 'deployment.codex')?.default, false, 'an unread login status is no plan');
  } finally {
    done();
  }
});

// protects: an install with Codex at the close-out alone losing it there when the merged question is left at its default
test('[1639-633fa5] Codex at the close-out alone: asked again, its default yes, and the default keeps it there and adds it per car', async () => {
  const { root, done } = scratch();
  try {
    fs.writeFileSync(path.join(root, PRODUCT_FILE), 'RT_CLOSEOUT_REVIEWERS=claude,codex\n');
    const [codex] = (await quickPlan(root, CODEX_PLAN, '')).questions.filter((q) => q.name === 'deployment.codex');
    assert.deepEqual([codex?.default, codex?.current], [true, undefined]);
    const enter = await wizard(root, { keys: CODEX_PLAN, login: '' });
    assert.equal(enter.status, 0, enter.text);
    assert.deepEqual([productOf(root).RT_CLOSEOUT_REVIEWERS, productOf(root).RT_CAR_REVIEWERS], ['claude,codex', 'sonnet,codex']);
  } finally {
    done();
  }
});

// protects: [1950-1a07dc] both reviewer lists written for DeepSeek before Codex was installed, read as Codex declined (#1954 S1)
test('[1950-1a07dc] lists written for another reviewer are no Codex answer: asked until answered, and the explicit no is kept', async () => {
  const { root, done } = scratch();
  try {
    const lists = 'RT_CAR_REVIEWERS=sonnet,deepseek_agentic\nRT_CLOSEOUT_REVIEWERS=claude,deepseek\n';
    fs.writeFileSync(path.join(root, PRODUCT_FILE), lists);
    fs.writeFileSync(path.join(root, ENV_FILE), 'RT_GCP_PROJECT=none\n');
    const [codex] = (await quickPlan(root, CODEX_PLAN)).questions.filter((q) => q.name === 'deployment.codex');
    assert.deepEqual([codex?.current, codex?.default], [undefined, false]);
    assert.equal((await wizard(root, { keys: CODEX_PLAN })).status, 0);
    assert.ok((await quickPlan(root, CODEX_PLAN)).questions.some((q) => q.name === 'deployment.codex'), 'a run with no answer records none');
    assert.equal((await wizard(root, { keys: CODEX_PLAN, answers: { 'deployment.codex': 'no' } })).status, 0);
    assert.ok(!(await quickPlan(root, CODEX_PLAN)).questions.some((q) => q.name === 'deployment.codex'), 'the explicit no is kept unasked');
    assert.deepEqual([productOf(root).RT_CAR_REVIEWERS, productOf(root).RT_CLOSEOUT_REVIEWERS], ['sonnet,deepseek_agentic', 'claude,deepseek']);
  } finally {
    done();
  }
});

// protects: Codex missing yet named by the deployment step, with no way to install it said
test('[1639-2fadad] Codex missing: the keys step offers its install, and the deployment step asks and says nothing of Codex', async () => {
  const { root, done } = scratch();
  try {
    const none = () => null;
    const keys = keysStep(() => ({ claude: () => 'the subscription', gh: none, gcloud: none, codex: none, wrangler: none, deepseekFile: none, kimiFile: none, supabaseFile: none }));
    const run = await wizard(root, { keysOf: keys });
    assert.equal(run.status, 0, run.text);
    assert.ok(run.text.includes(`OpenAI (Codex): missing, so it is not used; to have Codex review each car and each whole train on your ChatGPT plan: \`${CODEX_UPGRADE}\`, then \`codex login\`, then this wizard again`), run.text);
    const deployment = run.text.slice(run.text.indexOf('this installation:'));
    assert.doesNotMatch(deployment, /codex/i);
    assert.ok(!(await quickPlan(root, SUBSCRIPTION)).questions.some((q) => /codex/i.test(q.name)));
  } finally {
    done();
  }
});

const rateLine = (/** @type {string} */ text) => String(text.split('\n').find((l) => l.includes("each role's model and its rate: ")));

// protects: Codex on while its cost reads unknown and nothing says which rate is missing, or whose rate is used
test("[1639-b7cf0a] Codex on: the step names its model and its rate, the catalog's, or this machine's own where its file names it", async () => {
  const { root, done } = scratch();
  try {
    const first = await wizard(root, { keys: CODEX_PLAN, answers: { 'deployment.codex': 'yes' } });
    assert.match(rateLine(first.text), new RegExp(`${CODEX_MODEL.replaceAll('.', '\\.')}: priced \\(https://developers\\.openai\\.com/`));
    fs.mkdirSync(path.join(root, '.config'));
    fs.writeFileSync(path.join(root, '.config', 'codex-rates.json'), JSON.stringify({ [CODEX_MODEL]: { input: 1, cached_input: 0.1, output: 8 } }));
    const priced = await wizard(root, { keys: CODEX_PLAN });
    assert.equal(priced.status, 0, priced.text);
    assert.ok(rateLine(priced.text).includes(`${CODEX_MODEL}: local (~/.config/codex-rates.json)`), priced.text);
    fs.rmSync(path.join(root, '.config'), { recursive: true });
    const off = await wizard(root, { keys: CODEX_PLAN, answers: { 'deployment.codex': 'no' } });
    assert.equal(off.status, 0, off.text);
    assert.doesNotMatch(rateLine(off.text), /codex/i);
  } finally {
    done();
  }
});

// protects: the reviewers' file misnamed, or the way to change them later never said
test('[1639-40d973] the step says once that the reviewers change later in words, and names the product file for RT_CAR_REVIEWERS', async () => {
  const { root, done } = scratch();
  try {
    const found = await wizard(root, { keys: CODEX_PLAN, answers: { 'deployment.codex': 'no' } });
    const line = `the reviewers are \`RT_CAR_REVIEWERS\` and \`RT_CLOSEOUT_REVIEWERS\` in ${PRODUCT_FILE}; change them later in words, in a Claude Code session here, for example: "add Codex on every car, I have the subscription"`;
    assert.equal(found.text.split(line).length - 1, 1, found.text);
    const missing = await wizard(root);
    assert.match(missing.text, /in rational-trains\.product\.conf; change them later in words, in a Claude Code session here, for example: "add another reviewer on every car"/);
  } finally {
    done();
  }
});

// protects: the skill's quick start silent on the to-do list, or its two copies apart
test('[1639-8a7c45] the rt-setup skill lists the to-do question among the quick start\'s, and both copies say so', async () => {
  const { root, done } = scratch();
  try {
    assert.ok((await quickPlan(root, SUBSCRIPTION)).questions.some((q) => q.name === 'deployment.RT_TODO_LIST'));
    const copies = ['skills/rt-setup/SKILL.md', '.claude/skills/rt-setup/SKILL.md'].map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8'));
    for (const text of copies) assert.match(text, /\*\*The to-do list\*\* \(`deployment\.RT_TODO_LIST`, #1639\): every quick start lists it, though its default is `none`, since whoever gets the Factory Center gets its To-do tab\. Offer `rt\/todo` first/);
    assert.equal(copies[0], copies[1]);
  } finally {
    done();
  }
});
