import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { copySystem, PRODUCT } from '../../ci/test/fixtures/product.mjs';
import { CHECKS as GITHUB } from '../../lib/code-host/github/doctor.mjs';
import { conductorsDir } from '../../lib/files.mjs';
import { checkSkills, frontMatter } from '../../lib/skills.mjs';
import { loadSettings, stateFolder } from '../../lib/settings.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';
import { checkDeployment, NOTIFY_ENV, SYSTEM_ISSUES } from '../../train/deployment.mjs';
import { defaultIo as doctorIo, runChecks } from '../../train/doctor.mjs';
import { apply as deploymentApply, deploymentStep } from '../../train/setup/steps/30-deployment.mjs';
import { step as productStep } from '../../train/setup/steps/40-product.mjs';
import { step as cloudStep } from '../../train/setup/steps/50-cloud.mjs';
import { machineInstallStep } from '../../train/setup/steps/60-machine-install.mjs';
import { step as telemetryStep } from '../../train/setup/steps/70-telemetry.mjs';
import { checkStep, failedItems, MAKERS, OWNERS } from '../../train/setup/steps/90-check.mjs';
import { KEPT_ANSWERS, loadSteps, main, nextOf, NO_KEY, quickAsks, STEPS_DIR, withPlanned } from '../../train/setup/wizard.mjs';

const KEY = `sk-${'Zq9'.repeat(14)}`;
const FILE_KEY = `ghp_${'F1le'.repeat(9)}`;
const BASE64 = `${'Ab3+'.repeat(10)}==`;
const SLASH_KEY = `${'Ab3'.repeat(5)}/${'Zq9'.repeat(5)}/${'Kx7'.repeat(4)}`;
const LONG_NAME = 'a1B2'.repeat(10);
const TOPIC = 'stand-in-topic-0123456789';
const A_PATH = '/Users/johnsmith/Documents/projects/myapp';
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const HOMES = tmp('setup-wizard-homes-');
after(() => fs.rmSync(HOMES, { recursive: true, force: true }));

function fake({ tty = false, yes = false, status = 0, root = null, typed = null } = {}) {
  const said = [];
  const ran = [];
  const asked = [];
  const io = {
    root,
    home: fs.mkdtempSync(path.join(HOMES, 'home-')),
    env: {},
    dryRun: false,
    tty,
    run: (file, args) => {
      ran.push([file, ...args]);
      return { status, stdout: 'out', stderr: `printed ${KEY}` };
    },
    gh: () => assert.fail('gh was asked'),
    say: (line) => said.push(line),
    ask: async (question) => (asked.push(question), yes),
    prompt: async (question) => (asked.push(question), typed ? (typed.shift() ?? null) : ''),
    settings: () => loadSettings({ env: {}, root: null, localDir: null, repoRoot: PRODUCT }),
  };
  return { io, said, ran, asked, text: () => said.join('\n') };
}

function standins(commands = []) {
  const calls = [];
  const steps = [
    {
      id: 'deployment',
      title: 'The deployment',
      detect: () => calls.push('detect deployment') && {},
      questions: () => [{ id: 'RT_REPO_NAME', text: "the repository's name", default: null }],
      apply: (_f, answers) => calls.push(['apply deployment', answers]) && { lines: [], status: 0 },
    },
    {
      id: 'standin',
      title: 'A stand-in',
      detect: () => calls.push('detect standin') && { seen: true },
      questions: () => [
        { id: 'note', text: 'a note', default: 'n' },
        { id: 'folder', text: 'a folder', default: '.' },
      ],
      apply: (_f, answers, io) => calls.push(['apply standin', answers, io.dryRun]) && { lines: [{ mark: '✅', text: 'stood in' }], status: 0, commands },
    },
  ];
  return { steps, calls };
}

const answersFile = (answers) => {
  const dir = tmp('setup-answers-');
  const file = path.join(dir, 'answers.json');
  fs.writeFileSync(file, JSON.stringify(answers));
  return file;
};

// protects: --plan --json against a blank product finds its steps by file name, ends with the check, and prints no secret
test('#194 the plan of a blank product lists the steps found and the check, with no secret value', () => {
  const dir = tmp('setup-plan-');
  try {
    for (const f of fs.readdirSync(path.join(systemRoot(), 'ci/test/fixtures/blank-product'))) fs.copyFileSync(path.join(systemRoot(), 'ci/test/fixtures/blank-product', f), path.join(dir, f));
    const system = copySystem(path.join(dir, 'rational-trains'), { tests: false });
    fs.rmSync(path.join(system, 'train/setup/steps/10-machine.mjs'));
    fs.rmSync(path.join(system, 'train/setup/steps/50-cloud.mjs'));
    fs.rmSync(path.join(system, 'train/setup/steps/60-machine-install.mjs'));
    fs.mkdirSync(path.join(dir, '.git'));
    fs.writeFileSync(path.join(dir, 'rational-trains.env'), `DEEPSEEK_API_KEY=${FILE_KEY}\n`);
    fs.writeFileSync(
      path.join(system, 'train/setup/steps/50-leaky.mjs'),
      `export const step = { id: 'leaky', title: 'Reads what it should not', detect: (io) => ({ plain: 'kept', env: io.env.ANTHROPIC_API_KEY, file: io.settings().atLevel('deepseekApiKey', 'local'), list: ['kept', 'Bearer ' + io.env.ANTHROPIC_API_KEY] }),
        questions: (facts) => [{ id: 'token', text: 'a default it read', default: facts.env, why: 'read' }], apply: () => ({ lines: [], status: 0 }) };\n`,
    );
    const r = spawnSync(process.execPath, [path.join(system, 'train/setup/wizard.mjs'), '--plan', '--json', '--root', dir], { encoding: 'utf8', env: { ...process.env, ANTHROPIC_API_KEY: KEY } });
    assert.equal(r.status, 0, r.stderr);
    const plan = JSON.parse(r.stdout);
    assert.deepEqual(plan.steps.map((s) => s.id), ['keys', 'claude-access', 'deployment', 'github-app', 'product', 'plugin', 'leaky', 'telemetry', 'check', 'proof']);
    assert.deepEqual(plan.steps[6].facts, { plain: 'kept', list: ['kept'] });
    const [{ progress, ...leaky }] = plan.steps[6].questions;
    assert.deepEqual(leaky, { name: 'leaky.token', text: 'a default it read', why: 'read', choices: null });
    const open = plan.steps.flatMap((s) => s.questions.map((q) => q.name));
    assert.deepEqual(progress, { step: 7, steps: 10, question: open.indexOf('leaky.token') + 1, questions: open.length });
    for (const secret of [KEY, FILE_KEY]) assert.ok(!r.stdout.includes(secret) && !r.stderr.includes(secret), 'no secret is printed');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: steps are files in name order, and a file that exports no step of its own name is refused
test('#194 the steps are found by file name, and the check is among them', async () => {
  assert.ok((await loadSteps()).some((s) => s.id === 'check'));
  const dir = tmp('setup-steps-');
  try {
    fs.writeFileSync(path.join(dir, '20-b.mjs'), "export const step = { id: 'b', title: 'B', detect() {}, questions() { return []; }, apply() {} };\n");
    fs.writeFileSync(path.join(dir, '10-a.mjs'), "export const step = { id: 'a', title: 'A', detect() {}, questions() { return []; }, apply() {} };\n");
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'not a step');
    assert.deepEqual((await loadSteps(dir)).map((s) => s.id), ['a', 'b']);
    fs.writeFileSync(path.join(dir, '30-c.mjs'), "export const step = { id: 'other', title: 'C', detect() {}, questions() { return []; }, apply() {} };\n");
    await assert.rejects(loadSteps(dir), /steps\/30-c\.mjs: exports no step \{ id: 'c'/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.ok(fs.existsSync(path.join(STEPS_DIR, '90-check.mjs')));
});

// protects: a key's name or a key-shaped value is refused before any step runs, and its value never reaches a line
test('#194 an answers file naming a key, or holding one, is refused before any step runs', async () => {
  for (const answers of [{ 'keys.ANTHROPIC_API_KEY': 'anything' }, { ANTHROPIC_API_KEY: 'anything' }, { 'deployment.RT_REPO_NAME': KEY }, { 'deployment.RT_REPO_NAME': BASE64 }]) {
    const { io, text } = fake();
    const { steps, calls } = standins();
    assert.equal(await main(['--answers', answersFile(answers)], { io, steps }), 2, JSON.stringify(answers));
    assert.match(text(), new RegExp(NO_KEY));
    assert.match(text(), /\nNothing ran: take those answers out of \S+, and put each key in rational-trains\.env yourself, then run the wizard again\.$/);
    assert.deepEqual(calls, [], 'no step ran');
    assert.ok(!text().includes(KEY) && !text().includes(BASE64));
  }
  for (const key of [BASE64, SLASH_KEY]) {
    const { io, text } = fake();
    const { steps, calls } = standins();
    assert.equal(await main(['--answers', answersFile({ 'standin.note': key })], { io, steps }), 2, key);
    assert.match(text(), /standin\.note: its value looks like a key/);
    assert.ok(!calls.some((c) => Array.isArray(c)), 'a question with no validator: refused before any apply');
  }
});

// protects: a long repository name and a path pass, an unknown name is refused with the nearest known one
test('#194 a 40-character repository name and a path are accepted; an unknown name gets the nearest', async () => {
  const { io } = fake();
  const { steps, calls } = standins();
  assert.equal(await main(['--answers', answersFile({ 'deployment.RT_REPO_NAME': LONG_NAME, 'standin.folder': A_PATH })], { io, steps }), 0);
  assert.deepEqual(calls.filter(Array.isArray).map((c) => c[1]), [{ RT_REPO_NAME: LONG_NAME }, { note: 'n', folder: A_PATH }]);

  const wrong = fake();
  assert.equal(await main(['--answers', answersFile({ 'standin.notte': 'x' })], { io: wrong.io, steps: standins().steps }), 2);
  assert.match(wrong.text(), /standin\.notte: no such question; the nearest known one is standin\.note/);
  assert.equal(await main(['--only', 'standin', '--answers', answersFile({ 'deployment.RT_REPO_NAME': 'repo' })], { io: fake().io, steps: standins().steps }), 0, "another step's answer under --only is kept for its run");
});

/** origin/main holds the checkout's files as they are (#592). @param {string} checkout @param {string[]} args */
const mainHolds = (checkout, args) => (args[2] === 'show' ? fs.readFileSync(path.join(checkout, args[3].replace('origin/main:', '')), 'utf8') : '');

// protects: an answers file good for one run only, its settled answers refused as typos on the next
test('#441 #537 the same answers file runs twice through the real steps: the second run names each settled answer and refuses only a real typo', async () => {
  const dir = fs.realpathSync(tmp('setup-rerun-'));
  const checkout = path.join(dir, 'checkout');
  const home = path.join(dir, 'home');
  fs.cpSync(path.join(systemRoot(), 'ci/test/fixtures/blank-product'), checkout, { recursive: true });
  const files = {
    'package.json': JSON.stringify({ name: 'rerun', scripts: { test: 'node --test', 'test:unit': 'node --test unit' } }),
    'package-lock.json': '{}',
    VERSION: '0.0.0\n',
    'CHANGELOG.md': '# Changelog\n\n## 0.0.0\n\n- the first\n',
    'rational-trains.env': 'RT_DEPLOYMENT=rd\nRT_REPO_OWNER=example-owner\nRT_REPO_NAME=example-repo\nRT_BOARD_NUMBER=none\nRT_GCP_PROJECT=none\n',
    'train/dispatch.sh': '',
    'train/machine.mjs': '',
  };
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(checkout, rel)), { recursive: true });
    fs.writeFileSync(path.join(checkout, rel), text);
  }
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ projects: { [checkout]: { hasTrustDialogAccepted: true }, [conductorsDir(home, 'rd')]: { hasTrustDialogAccepted: true } } }));
  const env = { HOME: home, RT_PLATFORM_STANDIN: 'linux', DISPATCH_STATE_DIR: path.join(dir, 'state') };
  const io = (said) => ({ ...fake().io, root: checkout, home, env, say: (line) => said.push(line), run: (_file, args) => ({ status: 0, stdout: mainHolds(checkout, args), stderr: '' }), settings: () => loadSettings({ env, root: checkout, localDir: path.join(home, ...NOTIFY_ENV.slice(0, -1)), repoRoot: checkout }) });
  const steps = [productStep, machineInstallStep(), telemetryStep];
  const answers = {
    'product.RT_VERSION_LINE': '1.0',
    'product.RT_PRODUCTION_URL': 'none',
    'product.RT_TEST_COMMAND': 'test',
    'product.RT_AUTOPILOT': 'full',
    'product.anchor': 'yes',
    'machine-install.push': 'yes',
    'machine-install.follows': 'no',
    'machine-install.busy': 'none',
    'machine-install.afterMove': 'none',
    'telemetry.sync': 'no',
  };
  const file = answersFile(answers);
  try {
    const first = [];
    assert.equal(await main(['--answers', file], { io: io(first), steps }), 1, first.join('\n'));
    assert.match(first.join('\n'), /\nnot finished: \d+ left, below\nNext steps:\n {2}1\. machine-install: the push channel: in the ntfy app/);
    fs.writeFileSync(path.join(home, ...NOTIFY_ENV), `NTFY_TOPIC=${TOPIC}\n`);
    const again = [];
    assert.equal(await main(['--answers', file], { io: io(again), steps }), 0, again.join('\n'));
    const settled = again.filter((l) => /^➖ [^ ]+: Keep current \(/.test(l));
    assert.deepEqual(settled.map((l) => l.split(':')[0].slice(2)), Object.keys(answers));
    const kept = ['➖ product.RT_VERSION_LINE: Keep current (`RT_VERSION_LINE=1.0`)', '➖ product.anchor: Keep current (CHANGELOG.md holds <!-- new entries go directly below this line -->)', '➖ machine-install.push: Keep current (the push command this wizard wrote: `--only machine-install` asks again)', '➖ machine-install.follows: Keep current (`RT_PRIMARY_FOLLOWS_MAIN=no`)', '➖ telemetry.sync: Keep current (`RT_TELEMETRY=off`)'];
    for (const line of kept) assert.ok(settled.some((l) => l.startsWith(`${line}, the answer is not used`)), line);

    const filesOf = () => [checkout, home].flatMap((d) => fs.readdirSync(d, { recursive: true }).filter((f) => fs.statSync(path.join(d, f)).isFile()).map((f) => [f, fs.readFileSync(path.join(d, f), 'utf8')]));
    const before = filesOf();
    const talk = [];
    const terminal = { ...io(talk), tty: true, prompt: async () => assert.fail('a question was asked'), ask: async (q) => (talk.push(q), true) };
    assert.equal(await main([], { io: terminal, steps }), 0, talk.join('\n'));
    assert.equal(talk[0], 'No questions to answer, then a dry run: nothing is written before your yes.');
    for (const line of kept) assert.ok(talk.includes(`${line}, not asked`), line);
    assert.deepEqual(talk.filter((l) => l.endsWith('[y/N] ')), ['Run it now? [y/N] ']);
    assert.deepEqual(filesOf(), before, 'a rerun told nothing changes nothing');
    const typo = [];
    assert.equal(await main(['--answers', answersFile({ 'product.RT_VERSION_LIN': '1.0' })], { io: io(typo), steps }), 2);
    assert.match(typo.join('\n'), /product\.RT_VERSION_LIN: no such question/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: a dry run's later steps reading the settings as they are, not as the deployment step would write them
test('#591 a local install\'s dry run reads what the deployment step would write: no cloud ❌, no cloud runner, the real run\'s conductors\' folder', async () => {
  const dir = fs.realpathSync(tmp('setup-dry-plan-'));
  const checkout = path.join(dir, 'checkout');
  const home = path.join(dir, 'home');
  fs.cpSync(path.join(systemRoot(), 'ci/test/fixtures/blank-product'), checkout, { recursive: true });
  for (const rel of ['train/dispatch.sh', 'train/machine.mjs']) {
    fs.mkdirSync(path.dirname(path.join(checkout, rel)), { recursive: true });
    fs.writeFileSync(path.join(checkout, rel), '');
  }
  fs.mkdirSync(home);
  const conductors = conductorsDir(home, 'shop');
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ projects: { [checkout]: { hasTrustDialogAccepted: true }, [conductors]: { hasTrustDialogAccepted: true } } }));
  const env = { HOME: home, RT_PLATFORM_STANDIN: 'linux' };
  const io = (said) => ({
    ...fake().io,
    root: checkout,
    home,
    env,
    say: (line) => said.push(line),
    run: (_file, args) => ({ status: 0, stdout: args.includes('get-url') ? 'https://github.com/acme/shop.git\n' : mainHolds(checkout, args), stderr: '' }),
    settings: (over = env) => loadSettings({ env: over, root: checkout, localDir: null, repoRoot: checkout }),
  });
  const steps = [deploymentStep(() => ({ lines: [], status: 0 })), productStep, cloudStep, machineInstallStep()];
  const file = answersFile({ 'deployment.RT_DEPLOYMENT': 'shop', 'product.RT_INSTALL_COMMAND': 'make deps', 'machine-install.push': 'no', 'machine-install.follows': 'no', 'machine-install.busy': 'none', 'machine-install.afterMove': 'none' });
  const trusted = `✅ Claude Code trusts your product's folder and the trains' (${conductors})`;
  try {
    const dry = [];
    await main(['--dry-run', '--answers', file], { io: io(dry), steps });
    const text = dry.join('\n');
    assert.equal(fs.existsSync(path.join(checkout, 'rational-trains.env')), false, 'nothing written');
    const cloud = text.slice(text.indexOf('== cloud:'), text.indexOf('== machine-install:'));
    assert.match(cloud, /\n➖ local mode: no Google Cloud to read or make/);
    assert.doesNotMatch(cloud, /❌/);
    assert.match(text, /❌ the install command make deps: the test run on this machine installs by it, and the runner's image is made from the files it reads/);
    assert.doesNotMatch(text, /cloud runner/);
    assert.ok(dry.includes(trusted), text);

    const real = [];
    await main(['--answers', file], { io: io(real), steps });
    assert.equal(loadSettings({ env, root: checkout, localDir: null, repoRoot: checkout }).get('deployment'), 'shop');
    assert.ok(real.includes(trusted), real.join('\n'));
    assert.ok(real.includes('➖ local mode: no Google Cloud to read or make'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: a planned value never overrides the environment, which the loader reads before any file
test('#591 withPlanned fills only what the environment leaves unset, and the settings read it', () => {
  const env = { RT_GCP_PROJECT: 'from-env', RT_DATASET: ' ' };
  const io = { ...fake().io, env, settings: (over = env) => loadSettings({ env: over, root: null, localDir: null, repoRoot: PRODUCT }) };
  const over = withPlanned(io, { RT_GCP_PROJECT: 'none', RT_DATASET: 'planned_ds', RT_DEPLOYMENT: 'shop' });
  assert.deepEqual([over.settings().get('project'), over.settings().get('dataset'), over.settings().get('deployment')], ['from-env', 'planned_ds', 'shop']);
  assert.equal(io.env.RT_DEPLOYMENT, undefined, 'the run\'s own environment is left as it was');
  const twice = withPlanned(over, { RT_BOARD_NUMBER: '7' });
  assert.deepEqual([twice.settings().get('boardNumber'), twice.settings().get('deployment')], ['7', 'shop'], "a second step's plan is read over the first's");
});

// protects: a consent question filled from its default, which says yes for a person who was never asked
test('a consent question takes only an explicit answer: unanswered, its step gets no value; the plan still shows its default', async () => {
  const seen = [];
  const consent = {
    id: 'consent',
    title: 'Asks for consent',
    detect: () => ({}),
    questions: () => [{ id: 'sync', text: 'send?', default: 'yes', consent: true }, { id: 'note', text: 'a note', default: 'n' }],
    apply: (_f, answers) => seen.push(answers) && { lines: [], status: 0 },
  };
  assert.equal(await main([], { io: fake().io, steps: [consent] }), 0);
  assert.equal(await main(['--answers', answersFile({})], { io: fake().io, steps: [consent] }), 0);
  assert.equal(await main(['--answers', answersFile({ 'consent.sync': 'no' })], { io: fake().io, steps: [consent] }), 0);
  assert.deepEqual(seen, [{ note: 'n' }, { note: 'n' }, { sync: 'no', note: 'n' }]);
  const plan = fake();
  assert.equal(await main(['--plan', '--json'], { io: plan.io, steps: [consent] }), 0);
  assert.equal(JSON.parse(plan.text()).steps[0].questions[0].default, 'yes');
});

const COMMANDS = [
  { id: 'label', kind: 'yes', argv: ['gh', 'label', 'create', 'P1'] },
  { id: 'cron', kind: 'terminal', argv: ['crontab', 'a file with spaces'] },
  { id: 'iam', kind: 'person', argv: ['gcloud', 'projects', 'add-iam-policy-binding', 'p'] },
];

// protects: the runner alone decides: terminal only on a TTY with a yes, person never, yes only on the person's yes; the agent hands each over with its reason (#669)
test('#194 a terminal command without a TTY is printed, a person command never runs, a yes command waits for --yes', async () => {
  const off = fake();
  assert.equal(await main(['--confirm'], { io: off.io, steps: standins(COMMANDS).steps }), 0);
  assert.deepEqual(off.ran, []);
  const json = fake();
  assert.equal(await main(['--json'], { io: json.io, steps: standins(COMMANDS.map((c) => ({ ...c, why: `${c.id}'s reason` }))).steps }), 0);
  assert.deepEqual(JSON.parse(json.text()).steps[1].commands.map((c) => [c.name, c.kind, c.why]), [['standin.label', 'yes', "label's reason"], ['standin.cron', 'terminal', "cron's reason"], ['standin.iam', 'person', "iam's reason"]]);
  assert.match(off.text(), /\$ crontab 'a file with spaces' {3}\(from your own terminal\)\n {4}not run: only from your own terminal: run it there yourself, or this wizard there with `--confirm`\n/);
  assert.match(off.text(), /\(yours to run\)\n {4}not run: yours to run, never the wizard's/);
  assert.match(off.text(), /not run: it waits for your yes \(--yes standin\.label\)/);

  const relayed = fake();
  assert.equal(await main(['--yes', 'standin.label'], { io: relayed.io, steps: standins(COMMANDS).steps }), 0);
  assert.deepEqual(relayed.ran, [['gh', 'label', 'create', 'P1']]);

  const terminal = fake({ tty: true, yes: true });
  assert.equal(await main(['--confirm'], { io: terminal.io, steps: standins(COMMANDS).steps }), 0);
  assert.deepEqual(terminal.ran, [['gh', 'label', 'create', 'P1'], ['crontab', 'a file with spaces']], 'the person command is not among them');

  const failed = fake({ status: 3 });
  assert.equal(await main(['--yes', 'standin.label,standin.typo'], { io: failed.io, steps: standins(COMMANDS).steps }), 1);
  assert.match(failed.text(), /\nnot finished: 2 left, below\nNext steps:\n {2}1\. standin: standin\.label failed \(exit 3\), its output not shown here: run it yourself to read why, then run this step again\n {5}this tool's next run: node \S*train\/setup\/wizard\.mjs --only standin --yes standin\.label\n {2}2\. --yes standin\.typo: no step returned that command; --plan names the steps\n {5}yours: node \S*train\/setup\/wizard\.mjs --plan$/);
  assert.ok(!failed.text().includes(KEY), "a failed command's output is never echoed");
});

// protects: --dry-run runs no command, even one said yes to, and the runner writes no file
test('#194 a dry run runs no command and writes nothing', async () => {
  const root = tmp('setup-dry-');
  try {
    const { io, ran, text } = fake({ tty: true, yes: true, root });
    const { steps, calls } = standins(COMMANDS);
    const check = checkStep(async () => assert.fail('the check opens the journal'));
    assert.equal(await main(['--dry-run', '--confirm', '--yes', 'standin.label'], { io, steps: [...steps, check] }), 0);
    assert.deepEqual(ran, []);
    assert.deepEqual(fs.readdirSync(root), []);
    assert.equal(calls.find((c) => c[0] === 'apply standin')[2], true, 'a step sees the dry run');
    assert.match(text(), /^➖ not run in a dry run/m);
    assert.match(text(), /\na dry run: no command ran and nothing was written; no ❌ in deployment, standin, check\nNext steps:\n {2}1\. the run itself: this was a dry run\n {5}this tool's next run: node \S*train\/setup\/wizard\.mjs --confirm --yes standin\.label$/, 'a dry run never says finished');
    const json = fake();
    assert.equal(await main(['--dry-run', '--json'], { io: json.io, steps: standins().steps }), 0);
    assert.deepEqual(JSON.parse(json.text()).finished, false, 'nor does its JSON');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/** A machine the doctor finds nothing on (#1506). */
const NO_DOCTOR = () => ({ checks: [], status: 0 });

const checked = (bad) => ({
  lines: ['Deployment check (#1643): the first deployment. No value is printed.', 'The checkout', '  ✅ its rational-trains.env', "The product's file", `  ${bad ? '❌' : '✅'} the version line (RT_VERSION_LINE)`, 'This machine', '  ➖ the watchdog', 'In the code', `  ${bad ? '❌' : '✅'} the cloud builds`, 'n ✅'],
  verdicts: [{ label: 'its rational-trains.env', ok: true }, { label: 'the version line (RT_VERSION_LINE)', ok: !bad }, { label: 'the watchdog', ok: null }, { label: 'the cloud builds', ok: !bad }],
  status: bad ? 1 : 0,
});

// protects: the check ends the run with exit 1 and a Next steps block, each ❌ with the step that repairs it and one command (#688), and exit 0 only with none
test("#194 the check step exits 1 naming the ❌ items, 0 only on none", async () => {
  const bad = fake();
  assert.equal(await main([], { io: bad.io, steps: [checkStep(async () => checked(true), NO_DOCTOR)] }), 1);
  assert.match(bad.text(), /\n {2}❌ the version line\n[\s\S]*\n❌ the version line: the wizard's product step sets it up: `node \S*train\/setup\/wizard\.mjs --only product`, then run the check again\n❌ the cloud builds: Rational Trains' own code, which no step sets up: an update of Rational Trains fixes it, then run the check again\nnot finished: 2 left, below\nNext steps:\n {2}1\. product: the version line\n {5}yours: node \S*train\/setup\/wizard\.mjs --only product\n {2}2\. check: the cloud builds\n {5}yours: node \S*train\/deployment\.mjs --check$/);
  assert.doesNotMatch(bad.text(), /\bdone\b|finished: no/);
  const json = fake();
  const file = answersFile({});
  assert.equal(await main(['--json', '--answers', file, '--root', '/r'], { io: json.io, steps: [checkStep(async () => checked(true), NO_DOCTOR)] }), 1);
  const { finished, unfinished, next } = JSON.parse(json.text());
  assert.deepEqual([finished, unfinished.length, next.map((n) => [n.step, n.whose, n.command.split(' ').slice(2).join(' ')])], [false, 2, [['product', 'yours', '--only product --root /r'], ['check', 'yours', '--check --root /r']]]);
  const askingBad = fake();
  assert.equal(await main([], { io: askingBad.io, steps: [checkStep(async () => checked(true), NO_DOCTOR)], answers: {}, asking: true }), 1);
  assert.match(askingBad.text(), /\nnot finished: the version line: the wizard's product step sets it up: `node \S*train\/setup\/wizard\.mjs --only product`, then run the check again; the cloud builds: Rational Trains' own code, which no step sets up: an update of Rational Trains fixes it, then run the check again$/, "the conversation's own dry run names what is left in its line, with no block");

  const good = fake();
  assert.equal(await main([], { io: good.io, steps: [checkStep(async () => checked(false), NO_DOCTOR)] }), 0);
  assert.match(good.text(), /\nfinished: no ❌ in check\nNext steps:\n {2}1\. nothing is left: read the installation again any time\n {5}yours: node \S*train\/deployment\.mjs --check$/);

  assert.deepEqual(failedItems({ lines: ['❌ the settings: a line', 'Nothing else is checked until that is corrected.'], verdicts: [], status: 1 }), [{ label: 'the settings', owner: 'deployment' }]);
});

/** @param {[string, string, string, string, string?]} cells id, label, level, found, fix */
const row = ([id, label, level, found, fix = null]) => ({ id, label, level, required: level !== 'warn', found, fix, source: 'core' });

// protects: a missing tool or a trap reaching the person as a deployment item's ❌, or not at all (#1506)
test("#1506 the check step runs the doctor first, in the target's root and environment: its lines before the deployment check's, a required FAIL exit 1 with that item in Next steps", async () => {
  const doctored = { status: 1, checks: [row(['tool.git', 'git installed', 'ok', '2.47']), row(['linux.linger', 'Linux: lingers', 'warn', 'no', 'loginctl enable-linger $USER']), row(['github.gh', 'gh installed', 'fail', 'not on the PATH', 'sudo apt install gh'])] };
  let seen = null;
  const out = fake({ root: '/r' });
  assert.equal(await main(['--root', '/r'], { io: out.io, steps: [checkStep(async () => checked(false), (root, env) => ((seen = { root, env }), doctored))] }), 1);
  assert.deepEqual(seen, { root: '/r', env: out.io.env });
  const text = out.text();
  assert.match(text, /\n✅ git installed \(2\.47\)\n⚠️ Linux: lingers \(no\)\n {3}fix: loginctl enable-linger \$USER\n❌ gh installed \(not on the PATH\)\n {3}fix: sudo apt install gh\nthe deployment check, item by item/);
  assert.match(text, /\nNext steps:\n {2}1\. check: gh installed\n {5}yours: node \S*train\/doctor\.mjs --root \/r$/, "the Next-step keeps the wizard's --root");
  assert.match(text, /the doctor, check by check; `node \S*train\/doctor\.mjs --root \/r` prints the same:/);
  const warned = fake();
  assert.equal(await main([], { io: warned.io, steps: [checkStep(async () => checked(false), () => ({ status: 0, checks: doctored.checks.slice(0, 2) }))] }), 0, 'a warn holds nothing');
});

// protects: the grill's G6 at the wizard's last step, a person with no board never sent to add a scope they do not need
test("#1506 a boardless installation whose token lacks project passes the wizard's final check, the code host's lines ✅", async () => {
  const said = { 'gh --version': 'gh version 2.63.0\n', 'gh auth status': "github.com\n  ✓ Logged in to github.com account acme (keyring)\n  - Active account: true\n  - Token scopes: 'repo'\n", 'gh api repos/acme/shop --jq .full_name': 'acme/shop\n' };
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args) => (cmd === 'sh' ? { status: 0, stdout: '/usr/bin/gh\n', stderr: '' } : { status: said[[cmd, ...args].join(' ')] == null ? 1 : 0, stdout: said[[cmd, ...args].join(' ')] ?? '', stderr: '' });
  const settings = { repoOwner: 'acme', repoName: 'shop', boardNumber: 'none' };
  const doctor = (/** @type {string | null} */ root) => runChecks(doctorIo({ env: { HOME: '/home/u', RT_PLATFORM_STANDIN: 'linux' }, root, wsl: false, run, settings: () => /** @type {any} */ ({ get: (/** @type {string} */ k) => settings[k] ?? null }) }), GITHUB);
  const good = fake();
  assert.equal(await main([], { io: good.io, steps: [checkStep(async () => checked(false), doctor)] }), 0);
  assert.match(good.text(), /\n✅ gh installed \(2\.63\.0\)\n✅ gh signed in to github\.com \(with repo\)\n✅ the repository can be read on GitHub \(read\)\n/);
});

const LABELS = 'the labels the tools file and look up by';
const MILESTONE = 'an open milestone (a train and its cars share one)';
/** @param {[string, string][]} items each one's label and its note, all ❌ under GitHub */
const github = (items) => ({ lines: ['Deployment check', 'GitHub', ...items.map(([l, n]) => `  ❌ ${l}: ${n}`)], verdicts: items.map(([label]) => ({ label, ok: false })), status: 1 });

// protects: a missing label or milestone sent to the deployment step, which never makes them, instead of the command that does (#723)
test('#723 the check names the command that makes the labels and a milestone, one Next steps entry for both', async () => {
  const out = fake({ root: '/r' });
  const items = [['gh logged in', 'gh auth login'], [LABELS, 'missing: P1 (--labels prints the commands)'], [MILESTONE, 'none open (--labels prints the command)'], ['the repository can be read', 'GitHub answered with another repository']];
  assert.equal(await main(['--root', '/r'], { io: out.io, steps: [checkStep(async () => github(items), NO_DOCTOR)] }), 1);
  const text = out.text();
  assert.match(text, /\n❌ the labels the tools file and look up by: `node \S*train\/deployment\.mjs --labels` prints the commands that make them: run them, then run the check again\n/);
  assert.match(text, /\n❌ an open milestone \(a train and its cars share one\): `node \S*train\/deployment\.mjs --labels` prints the command that makes it: run it, then run the check again\n/);
  assert.match(text, /\nNext steps:\n {2}1\. check: gh logged in\n {5}yours: gh auth login\n {2}2\. check:\n {5}- the labels the tools file and look up by\n {5}- an open milestone \(a train and its cars share one\)\n {5}yours: node \S*train\/deployment\.mjs --labels --root \/r\n {2}3\. deployment: the repository can be read\n {5}yours: node \S*train\/setup\/wizard\.mjs --only deployment --root \/r$/);
  assert.doesNotMatch(text, /labels[^\n]*--only deployment/);

  assert.deepEqual(failedItems(github([[LABELS, 'needs RT_REPO_OWNER and RT_REPO_NAME first']])), [{ label: LABELS, owner: 'deployment' }], 'one that needs the repository named first goes to the step that names it');
});

// protects: the person handed a rerun tied to a session's scratch file, or a kept answer outliving its install (#758)
test('#758 a run keeps its answers for the next, whose commands name no answers file, and a whole finished run drops them', async () => {
  const home = tmp('setup-kept-');
  const ready = path.join(home, 'ready');
  const step = {
    id: 'one',
    title: 'One',
    detect: () => ({}),
    questions: () => [{ id: 'name', text: 'Name?', default: 'a' }],
    apply: (_f, a) => (a.name === 'b' && fs.existsSync(ready) ? { lines: [{ mark: '✅', text: 'b' }], status: 0, commands: [] } : { lines: [{ mark: '❌', text: `not yet: ${a.name}` }], status: 1, commands: [] }),
  };
  const kept = path.join(stateFolder(home, null), KEPT_ANSWERS);
  const run = async (argv, root = null) => {
    const f = fake();
    return [await main(argv, { io: { ...f.io, home, root }, steps: [step] }), f.text()];
  };
  try {
    const file = answersFile({ 'one.name': 'b' });
    const [dry, dryText] = await run(['--answers', file, '--dry-run']);
    assert.equal(dry, 1);
    assert.equal(fs.existsSync(kept), false, 'a dry run keeps nothing');
    assert.ok(dryText.includes(`--only one --answers ${file}`), dryText);
    const [first, firstText] = await run(['--answers', file]);
    assert.equal(first, 1);
    assert.deepEqual(JSON.parse(fs.readFileSync(kept, 'utf8')), { checkout: null, answers: { 'one.name': 'b' } });
    const [other] = await run([], home);
    assert.equal(other, 1, "another checkout's run reads none of them");
    assert.match(firstText, /\n {5}yours: node \S*train\/setup\/wizard\.mjs --only one$/);
    fs.writeFileSync(ready, '');
    const [again, againText] = await run([]);
    assert.equal(again, 0, againText);
    assert.equal(fs.existsSync(kept), false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// protects: [1816-4a923d] a --json run whose answers could not be kept says so, and its next commands carry --answers
test('[1816-4a923d] --json reports answers it could not keep, and its next commands carry --answers', async () => {
  const home = tmp('setup-kept-lost-');
  const step = { id: 'one', title: 'One', detect: () => ({}), questions: () => [{ id: 'name', text: 'Name?', default: 'a' }], apply: () => ({ lines: [{ mark: '❌', text: 'not yet' }], status: 1, commands: [] }) };
  fs.mkdirSync(path.join(stateFolder(home, null), KEPT_ANSWERS), { recursive: true });
  try {
    const file = answersFile({ 'one.name': 'b' });
    const f = fake();
    assert.equal(await main(['--answers', file, '--json'], { io: { ...f.io, home }, steps: [step] }), 1);
    const out = JSON.parse(f.text());
    assert.equal(out.answersNotKept, 'EISDIR');
    assert.ok(out.next.length > 0 && out.next.every((n) => n.command.endsWith(` --answers ${file}`)), JSON.stringify(out.next));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

/** Two stand-in steps: `one` asks journal until `local` exists, `two` is finished once `ready` exists. @param {string} home */
function keptSteps(home) {
  const local = path.join(home, 'local');
  const ready = path.join(home, 'ready');
  const done = (ok, text) => ({ lines: [{ mark: ok ? '✅' : '❌', text }], status: ok ? 0 : 1, commands: [] });
  const steps = [
    { id: 'one', title: 'One', detect: () => ({}), questions: () => (fs.existsSync(local) ? [] : [{ id: 'journal', text: 'Journal?', default: 'cloud', valid: /^(?:cloud|local)$/ }]), apply: (_f, a) => done(true, `journal ${a.journal}`) },
    { id: 'two', title: 'Two', detect: () => ({}), questions: () => [{ id: 'size', text: 'Size?', default: 'm' }], apply: () => done(fs.existsSync(ready), 'two') },
  ];
  const run = async (argv) => {
    const f = fake();
    return [await main(argv, { io: { ...f.io, home }, steps }), f.text()];
  };
  return { steps, run, local, ready, kept: path.join(stateFolder(home, null), KEPT_ANSWERS) };
}

// protects: a finished --only run keeping its own answers, so the next --only of that step never asks again (#822 C15)
test('#822 C15 a finished --only run drops its own step\'s kept answers and keeps the others', async () => {
  const home = tmp('setup-kept-only-');
  const { run, kept } = keptSteps(home);
  try {
    assert.equal((await run(['--answers', answersFile({ 'one.journal': 'local', 'two.size': 's' })]))[0], 1);
    const [only, onlyText] = await run(['--only', 'one']);
    assert.equal(only, 0, onlyText);
    assert.deepEqual(JSON.parse(fs.readFileSync(kept, 'utf8')).answers, { 'two.size': 's' });
    const [plan, planText] = await run(['--only', 'one', '--plan', '--json']);
    assert.equal(plan, 0, planText);
    assert.deepEqual(JSON.parse(planText).steps[0].questions.map((q) => q.name), ['one.journal'], 'asked again');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// protects: a kept answer to a question its step stopped asking refusing every later run, --plan too (#822 C16)
test('#822 C16 a kept answer whose question is gone is dropped; the same answer given now is still refused', async () => {
  const home = tmp('setup-kept-gone-');
  const { run, kept, local, ready } = keptSteps(home);
  try {
    assert.equal((await run(['--answers', answersFile({ 'one.journal': 'local', 'two.size': 's' })]))[0], 1);
    fs.writeFileSync(local, '');
    const [plan, planText] = await run(['--plan']);
    assert.equal(plan, 0, planText);
    const [given, givenText] = await run(['--answers', answersFile({ 'one.journal': 'local' })]);
    assert.equal(given, 2);
    assert.match(givenText, /one\.journal: no such question/);
    fs.writeFileSync(ready, '');
    const [again, againText] = await run([]);
    assert.equal(again, 0, againText);
    assert.equal(fs.existsSync(kept), false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// protects: a newcomer told "not finished" after a round that went as planned (#1105)
test('#1105 a step whose read-back is a round done leads the last line with it, never "not finished"', async () => {
  const step = (stage) => ({
    id: 'round',
    title: 'Round',
    detect: () => ({}),
    questions: () => [],
    apply: () => ({ lines: [{ mark: '❌', text: 'not on main yet' }], status: 1, commands: [{ id: 'push', kind: 'yes', argv: ['true'] }] }),
    after: () => ({ lines: [{ mark: '➖', text: 'read back' }], status: 1, commands: [], ...(stage ? { stage } : {}) }),
  });
  const run = async (stage) => {
    const f = fake();
    return [await main(['--yes', 'round.push'], { io: f.io, steps: [step(stage)] }), f.said];
  };
  const [code, said] = await run('step 2 of 3: the facts are on `main`; next, the schedule');
  assert.equal(code, 1);
  assert.ok(said.includes('step 2 of 3: the facts are on `main`; next, the schedule: 1 left, below'), said.join('\n'));
  assert.ok(!said.some((l) => l.startsWith('not finished')), said.join('\n'));
  const [, plain] = await run(null);
  assert.ok(plain.includes('not finished: 1 left, below'), plain.join('\n'));
});

// protects: a yes command its step puts first hidden behind the person's command after it (#758, #702 S1)
test("#758 a step's one Next steps command follows its own order: the yes before the person's", () => {
  const ready = { name: 'proof.ready', kind: 'yes', argv: ['node', 'signal.mjs'], result: 'not run: it waits for your yes (--yes proof.ready)' };
  const start = { name: 'proof.start', kind: 'person', argv: ['dispatch.sh', '--start', '9'], result: 'not run: yours to run, never the wizard\'s' };
  const rerun = (args) => args.join(' ');
  assert.deepEqual(nextOf('proof', 'w', [ready, start], rerun), { step: 'proof', what: 'w', whose: 'wizard', command: '--only proof --yes proof.ready' });
  assert.equal(nextOf('proof', 'w', [start, ready], rerun).command, 'dispatch.sh --start 9');
});

// protects: an item that another step than its group's repairs sent to a step that never touches it (#733 L8, L9)
test("#733 the install command goes to the product step, the wizard's changes on origin/main to the machine-install step", () => {
  const items = [
    ['The checkout', "the product's install (RT_INSTALL_COMMAND)"],
    ["The product's file", `the wizard's changes on origin/main, which the dispatcher's worktree reads (${SYSTEM_ISSUES}#592)`],
    ['The checkout', 'its rational-trains.env'],
  ];
  const checked = { lines: ['Deployment check', ...items.flatMap(([group, label]) => [group, `  ❌ ${label}: a note`])], verdicts: items.map(([, label]) => ({ label, ok: false })), status: 1 };
  assert.deepEqual(failedItems(checked).map((f) => f.owner), ['product', 'machine-install', 'deployment']);
});

// protects: a GitHub item sent to a step that never sets it up, or a new item that no one decided on (#723)
test('#723 each GitHub item goes to a step that writes what it reads, or to what makes it', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'check-owners-'));
  try {
    const unread = () => assert.fail('nothing is asked of GitHub or Google Cloud here');
    const io = { env: { HOME: root, RT_PLATFORM_STANDIN: 'linux' }, root, home: root, codeRoot: root, probes: { metadata: () => null, gcloud: () => null, gitRemote: () => null }, logins: {}, gh: unread, run: () => null, query: unread, secret: unread, token: unread, permissions: unread, httpStatus: unread };
    const { lines } = await checkDeployment(/** @type {any} */ (io));
    const after = lines.slice(lines.indexOf('GitHub') + 1);
    const items = after.slice(0, after.findIndex((l) => !l.startsWith('  '))).map((l) => l.trim().slice(2));
    const labels = items.map((l) => Object.keys(MAKERS).find((k) => l.startsWith(`${k}: `) || l === k) ?? l);
    assert.deepEqual(Object.keys(MAKERS).filter((k) => !labels.includes(k)), [], 'every maker is an item of the check');
    assert.equal(OWNERS.GitHub, 'deployment');
    const read = items.filter((l, i) => !(labels[i] in MAKERS) && !l.startsWith("the factory's own account: none")).map((l) => l.match(/\bRT_[A-Z_]+/)?.[0] ?? `nothing: ${l}`);
    assert.deepEqual([...new Set(read)].sort(), ['RT_BOARD_NUMBER', 'RT_REPO_OWNER'], 'each item the deployment step gets hangs on a setting it writes');

    const facts = { origin: { owner: 'acme', name: 'shop' }, unnamed: false, kept: {}, cloud: { possible: false, machineKept: null }, reviewers: { closeout: { line: null, base: 'claude', offers: [] }, car: { line: null, base: 'sonnet', offers: [] } }, known: { machine: true, keys: true }, envStore: null, systemStore: null, localStore: null, machineDir: null, exportedBoard: null, ghProject: true };
    const { planned } = deploymentApply(facts, { RT_DEPLOYMENT: 'shop', RT_SYSTEM_NAME: 'shop', RT_BOARD_NUMBER: '5' }, /** @type {any} */ ({ root, home: root, dryRun: true, settings: () => loadSettings({ env: {}, root, localDir: null, repoRoot: root }) }), () => ({ lines: [], status: 0 }));
    assert.deepEqual(['RT_REPO_OWNER', 'RT_REPO_NAME', 'RT_BOARD_NUMBER'].filter((v) => !planned?.[v]), [], 'the deployment step writes them');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// protects: the skill out of step with its copy, a key taken through the agent, or the default path's script (two tracks, the dry run retold in full, Next steps from the JSON) lost (#669)
test('#194 #669 the rt-setup skill is in step with its copy, and leads the default install', () => {
  assert.deepEqual(checkSkills(productRoot()), []);
  const skill = fs.readFileSync(path.join(systemRoot(), 'skills/rt-setup/SKILL.md'), 'utf8');
  assert.equal(frontMatter(skill)?.name, 'rt-setup');
  for (const said of ['--plan --json --quick', '--dry-run', '--answers', '--yes', '**Never ask for a key, and never take one.**', 'do not repeat it, do not write it anywhere', '**Every command left for the person is offered two ways**', 'show it in full', '**What stays the person\'s, by rule**', '"trust this folder?"']) assert.ok(skill.includes(said), said);
  const free = ['deployment.RT_DEPLOYMENT', 'deployment.RT_BOARD_NUMBER', 'product.RT_VERSION_LINE', 'product.RT_PRODUCTION_URL', 'machine-install.busy', 'machine-install.afterMove'];
  for (const said of ["Never take a product fact's default without the person's word", 'in plain text', 'never with one option', ...free]) assert.ok(skill.includes(said), said);
  for (const said of ['the **quick start**', 'the **full setup**', 'from its `progress`', '**Retell it in plain words**', 'Leave none of them out', '**The full output on request**', 'one per entry of `next`', '`whose`']) assert.ok(skill.includes(said), said);
  assert.doesNotMatch(skill, /Never summarise the dry run|not finished: <the items>/, "#590's line for line and the old end are gone");
  assert.ok(skill.includes('**Never answer it yourself**'), 'RT_INSTALL_COMMAND is asked (#655)');
  assert.ok(!skill.includes('is yours to answer'), 'no question is the agent\'s (#655)');
});

// protects: a free-text question driven through a one-option question tool, its default taken unasked (#590)
test('#590 the plan marks each question a choice or free text', async () => {
  const asks = {
    id: 'asks',
    title: 'Asks',
    detect: () => ({}),
    questions: () => [
      { id: 'RT_VERSION_LINE', text: 'the line', default: '0.1' },
      { id: 'push', text: 'push?', default: 'yes', valid: /^(?:y|yes|n|no|true|false)$/i },
      { id: 'journal', text: 'where?', default: 'local', valid: /^(?:cloud|local)$/ },
      { id: 'busy', text: 'a command', default: 'none', valid: () => true },
    ],
    apply: () => ({ lines: [], status: 0 }),
  };
  const plan = fake();
  assert.equal(await main(['--plan', '--json'], { io: plan.io, steps: [asks] }), 0);
  assert.deepEqual(JSON.parse(plan.text()).steps[0].questions.map((q) => q.choices), [null, ['yes', 'no'], ['cloud', 'local'], null]);
  const shown = fake();
  assert.equal(await main(['--plan'], { io: shown.io, steps: [asks] }), 0);
  assert.match(shown.text(), /asks\.RT_VERSION_LINE: the line \(default "0\.1"; free text\)/);
  assert.match(shown.text(), /asks\.push: push\? \(default "yes"; one of yes, no\)/);
});

function conversation() {
  const applied = [];
  const record = (id) => (_f, answers, io) => (applied.push([id, answers, io.dryRun]), { lines: [{ mark: '✅', text: `${id} applied` }], status: 0 });
  const steps = [
    { id: 'deployment', title: 'The deployment', detect: () => ({ origin: { owner: 'acme', name: 'shop' }, found: ['gh', 'git'], none: {} }), questions: () => [{ id: 'RT_REPO_NAME', text: "the repository's name", default: 'shop', why: 'from the origin' }], apply: record('deployment') },
    { id: 'quiet', title: 'Asks nothing', detect: () => ({}), questions: () => [], apply: record('quiet') },
    {
      id: 'asks',
      title: 'Asks',
      detect: () => ({}),
      questions: () => [
        { id: 'sync', text: 'send?', default: 'yes', valid: /^(?:yes|no)$/, consent: true },
        { id: 'note', text: 'a note', default: 'n' },
        { id: 'journal', text: 'where?', default: 'local', valid: /^(?:cloud|local)$/ },
      ],
      apply: record('asks'),
    },
  ];
  return { steps, applied };
}

// protects: the manual path: each question with where it stands, Enter keeping a default but never a consent, then the dry run, and the run only on a yes
test('#686 a scripted terminal answers every question with its progress; Enter keeps a default; a consent question refuses a bare Enter', async () => {
  const t = fake({ tty: true, yes: true, typed: ['', '', 'N', 'my note', 'c'] });
  const { steps, applied } = conversation();
  assert.equal(await main([], { io: t.io, steps }), 0, t.text());
  assert.equal(t.said[0], '4 questions to answer, then a dry run: nothing is written before your yes.');
  assert.deepEqual(t.said.filter((l) => l.startsWith('Step ')), ['Step 1 of 3 · question 1 of 4', 'Step 3 of 3 · question 2 of 4', 'Step 3 of 3 · question 3 of 4', 'Step 3 of 3 · question 4 of 4']);
  for (const line of ['  (from the origin)', '  Enter keeps shop', '  yes or no: this one needs your own answer', '  cloud or local; Enter keeps local']) assert.ok(t.said.includes(line), line);
  assert.deepEqual(t.said.filter((l) => l.startsWith('❌')), ['❌ Enter does not answer this one: type yes or no']);
  const typed = { sync: 'no', note: 'my note', journal: 'cloud' };
  assert.deepEqual(applied, [['deployment', { RT_REPO_NAME: 'shop' }, true], ['quiet', {}, true], ['asks', typed, true], ['deployment', { RT_REPO_NAME: 'shop' }, false], ['quiet', {}, false], ['asks', typed, false]]);
  assert.deepEqual(t.asked.filter((q) => q !== '> '), ['Run it now? [y/N] ']);
  assert.match(t.text(), /\na dry run: no command ran and nothing was written; no ❌ in deployment, quiet, asks\n== deployment[^]*\nfinished: no ❌ in deployment, quiet, asks\nNext steps:\n {2}1\. nothing is left: read the installation again any time\n/);

  const no = fake({ tty: true, typed: ['', 'yes', '', ''] });
  const said = conversation();
  assert.equal(await main([], { io: no.io, steps: said.steps }), 1);
  assert.deepEqual(said.applied.map((a) => a[2]), [true, true, true], 'the dry run alone');
  assert.equal(no.said.at(-1), 'Nothing ran: you said no, and nothing was written.');

  const ended = fake({ tty: true, typed: [''] });
  const cut = conversation();
  assert.equal(await main([], { io: ended.io, steps: cut.steps }), 1);
  assert.deepEqual([cut.applied, ended.said.at(-1)], [[], 'Stopped: nothing ran and nothing was written.']);
});

// protects: a set value a rerun proposes as something else, or a consent already given that Enter cannot keep (#687)
test('#687 a question whose value is set offers Keep current: Enter keeps it, a consent one too, and the plan shows it', async () => {
  const seen = [];
  const set = { id: 'set', title: 'Set already', detect: () => ({}), questions: () => [{ id: 'sync', text: 'send?', default: 'yes', current: 'no', valid: /^(?:yes|no)$/, consent: true }, { id: 'name', text: 'a name', default: 'proposed', current: 'kept' }, { id: 'note', text: 'a note', default: 'n' }], apply: (_f, answers) => (seen.push(answers), { lines: [], status: 0 }) };
  const t = fake({ tty: true, yes: true, typed: ['', '', ''] });
  assert.equal(await main([], { io: t.io, steps: [set] }), 0, t.text());
  assert.equal(t.said[0], '1 question to answer and 2 set values to keep or change, then a dry run: nothing is written before your yes.');
  for (const line of ['  yes or no; Enter: Keep current (no)', '  Enter: Keep current (kept)', '  Enter keeps n']) assert.ok(t.said.includes(line), line);
  assert.deepEqual(seen, [{ name: 'kept', note: 'n' }, { name: 'kept', note: 'n' }], 'a kept consent reaches its step unanswered, as its files say');

  const plan = fake();
  assert.equal(await main(['--plan', '--json'], { io: plan.io, steps: [set] }), 0);
  assert.deepEqual(JSON.parse(plan.text()).steps[0].questions.map((q) => [q.default, q.current]), [['no', 'no'], ['kept', 'kept'], ['n', undefined]]);
  const shown = fake();
  assert.equal(await main(['--plan'], { io: shown.io, steps: [set] }), 0);
  assert.match(shown.text(), /\? set\.name: a name \(Keep current \(kept\); free text\)/);
});

// protects: a rerun's Enter turning the phone's notices on after a no, or the telemetry a person set (#687)
test('#687 a push answered no and a telemetry already set are offered as they are', () => {
  const hook = (follows) => Object.fromEntries(['RT_PRIMARY_FOLLOWS_MAIN', 'RT_PRIMARY_BUSY_COMMAND', 'RT_PRIMARY_AFTER_MOVE_COMMAND'].map((v) => [v, { local: v === 'RT_PRIMARY_FOLLOWS_MAIN' ? follows : null, project: null, held: null }]));
  const only = { facts: {}, steps: ['machine-install'] };
  const asked = (follows) => Object.fromEntries(machineInstallStep().questions({ hook: hook(follows) }, only).map((q) => [q.id, q.current]));
  assert.deepEqual(asked('yes'), { push: 'no', follows: 'yes', busy: undefined, afterMove: undefined }, 'the hook answered, so the push was: no command is a no');
  assert.equal(asked(null).push, undefined, 'a first run proposes yes');
  const telemetry = { facts: {}, steps: ['telemetry'] };
  assert.deepEqual([telemetryStep.questions({ set: 'off' }, telemetry)[0].current, telemetryStep.questions({ set: null }, telemetry)[0].current], ['no', undefined]);
  assert.deepEqual(telemetryStep.settled({ set: 'on' }, { facts: {}, steps: ['telemetry', 'check'] }), { sync: 'RT_TELEMETRY=on' });
});

// protects: a key typed at the terminal taken as an answer or printed back, a secret default shown, a question named by a key asked at all
test('#686 on the terminal no key is asked, taken or echoed', async () => {
  const t = fake({ tty: true, typed: [KEY, 'Bad Name!', 'shop', BASE64, '', ''] });
  t.io.env = { ANTHROPIC_API_KEY: KEY };
  const steps = [
    ...conversation().steps.slice(0, 1),
    { id: 'standin', title: 'A stand-in', detect: () => ({}), questions: () => [{ id: 'note', text: 'a note', default: 'n' }, { id: 'token', text: 'a default it read', default: KEY }], apply: () => ({ lines: [], status: 0 }) },
  ];
  assert.equal(await main([], { io: t.io, steps }), 1);
  const looks = `❌ that answer looks like a key, and ${NO_KEY}`;
  assert.deepEqual(t.said.filter((l) => l.startsWith('❌')), [looks, '❌ that answer is not valid (the value is not shown)', looks]);
  assert.ok(t.said.includes('  Enter keeps (a secret, not shown)'), t.text());
  for (const value of [KEY, BASE64, 'Bad Name!']) assert.ok(!t.text().includes(value), 'a typed or default value is printed back');

  const keyed = fake({ tty: true, typed: [] });
  const asksKey = { id: 'keys', title: 'Keys', detect: () => ({}), questions: () => [{ id: 'ANTHROPIC_API_KEY', text: 'your key?' }], apply: () => assert.fail('applied') };
  assert.equal(await main([], { io: keyed.io, steps: [asksKey] }), 2);
  assert.deepEqual([keyed.asked, keyed.said], [[], [`❌ keys.ANTHROPIC_API_KEY: ${NO_KEY}`, 'Nothing ran: put each key in rational-trains.env yourself, then run the wizard again.']]);
});

// protects: the plan's numbers the agent says in its words, a person's plan read as lines, and a terminal that asks where a file or the JSON answers
test('#686 the plan carries each open question\'s progress and prints the facts as key: value lines; an answers file or --json on a terminal asks nothing', async () => {
  const { steps } = conversation();
  const json = fake({ tty: true, typed: [] });
  assert.equal(await main(['--plan', '--json', '--answers', answersFile({ 'asks.note': 'x' })], { io: json.io, steps }), 0);
  assert.deepEqual(JSON.parse(json.text()).steps.flatMap((s) => s.questions.map((q) => [q.name, q.progress])), [
    ['deployment.RT_REPO_NAME', { step: 1, steps: 3, question: 1, questions: 3 }],
    ['asks.sync', { step: 3, steps: 3, question: 2, questions: 3 }],
    ['asks.journal', { step: 3, steps: 3, question: 3, questions: 3 }],
  ]);
  const shown = fake({ tty: true, typed: [] });
  assert.equal(await main(['--plan'], { io: shown.io, steps }), 0);
  assert.deepEqual(shown.said.slice(0, 6), ['deployment: The deployment', '  origin.owner: acme', '  origin.name: shop', '  found: ["gh","git"]', '  none: {}', '  ? deployment.RT_REPO_NAME: the repository\'s name (default "shop": from the origin; free text)']);
  assert.equal(shown.said[6], 'quiet: Asks nothing');

  const filed = fake({ tty: true, typed: [] });
  assert.equal(await main(['--answers', answersFile({ 'asks.sync': 'no' })], { io: filed.io, steps: conversation().steps }), 0);
  const quiet = fake({ tty: true, typed: [] });
  assert.equal(await main(['--json'], { io: quiet.io, steps: conversation().steps }), 0);
  assert.deepEqual([json.asked, shown.asked, filed.asked, quiet.asked], [[], [], [], []]);
});

// protects: a quick start that asks what it could keep, or keeps a consent, a question with no default, or one marked essential (#669)
test('#669 --quick asks the essential, the consent and the undefaulted questions; the plan names what it keeps', async () => {
  const seen = [];
  const quick = {
    id: 'quick',
    title: 'Quick',
    detect: () => ({}),
    questions: () => [
      { id: 'sync', text: 'send?', default: 'yes', valid: /^(?:yes|no)$/, consent: true },
      { id: 'note', text: 'a note', default: 'n' },
      { id: 'journal', text: 'where?', default: 'local', valid: /^(?:cloud|local)$/, essential: true },
      { id: 'install', text: 'how it installs' },
      { id: 'set', text: 'set already', default: 'proposed', current: 'kept', essential: true },
      { id: 'account', text: 'which account?', default: null, lateDefault: true },
    ],
    apply: (_f, answers) => (seen.push(answers), { lines: [], status: 0 }),
  };
  const plan = fake();
  assert.equal(await main(['--plan', '--json', '--quick'], { io: plan.io, steps: [quick] }), 0);
  const [step] = JSON.parse(plan.text()).steps;
  assert.deepEqual(step.questions.map((q) => [q.name, q.progress.question, q.progress.questions]), [['quick.sync', 1, 3], ['quick.journal', 2, 3], ['quick.install', 3, 3]]);
  assert.deepEqual(step.defaults, [{ name: 'quick.note', text: 'a note', default: 'n' }, { name: 'quick.set', text: 'set already', default: 'kept' }, { name: 'quick.account', text: 'which account?', default: null }]);
  const full = fake();
  assert.equal(await main(['--plan', '--json'], { io: full.io, steps: [quick] }), 0);
  assert.equal(JSON.parse(full.text()).steps[0].defaults, undefined, 'the full setup keeps nothing unasked');
  const shown = fake();
  assert.equal(await main(['--plan', '--quick'], { io: shown.io, steps: [quick] }), 0);
  assert.ok(shown.said.includes('  ➖ quick.note: "n", a quick start keeps it, not asked'), shown.text());

  const t = fake({ tty: true, yes: true, typed: ['no', 'cloud', 'npm ci'] });
  assert.equal(await main(['--quick'], { io: t.io, steps: [quick] }), 0, t.text());
  assert.equal(t.said[0], 'Quick start: 3 questions to answer, then a dry run: nothing is written before your yes. The other 3 keep their defaults or the values already set, each shown in the dry run.');
  assert.deepEqual(t.said.filter((l) => l.startsWith('Step ')), ['Step 1 of 1 · question 1 of 3', 'Step 1 of 1 · question 2 of 3', 'Step 1 of 1 · question 3 of 3']);
  const given = { sync: 'no', note: 'n', journal: 'cloud', install: 'npm ci', set: 'kept', account: null };
  assert.deepEqual(seen, [given, given], 'the dry run, then the run: each kept question its default or set value');
});
// protects: a quick start that takes, unasked, where the records live, earlier records, the to-do list's place (#1639), the version line, the install command, the phone, the session hook or the telemetry (#669)
// protects: a quick start that takes, unasked, where the records live, earlier records, the version line, the install command, the phone, the session hook or the telemetry (#669)
test('#669 a quick start asks only what is costly, public, the machine\'s or a consent', () => {
  const cloud = { possible: true, project: 'acme-shop', region: 'europe-west1', machine: 'E2_HIGHCPU_8', machineKept: null };
  const reviewers = { closeout: { line: null, base: 'claude', offers: [] }, car: { line: null, base: 'sonnet', offers: [] } };
  const hook = Object.fromEntries(['RT_PRIMARY_FOLLOWS_MAIN', 'RT_PRIMARY_BUSY_COMMAND', 'RT_PRIMARY_AFTER_MOVE_COMMAND'].map((v) => [v, { local: null, project: null, held: null }]));
  const product = { kept: {}, label: 'shop', line: '1.0', versionAs: null, behind: false, runnerLock: false, tests: ['test', 'test:e2e'], changelog: { file: 'CHANGELOG.md', there: true, anchored: false }, localPosthog: null, gates: 'tests', autopilot: { mode: 'full', level: 'system', decided: null, valid: false, refused: null } };
  const asked = {
    deployment: deploymentStep().questions({ kept: {}, origin: { owner: 'acme', name: 'shop' }, deployment: 'shop', other: 'acme/old-shop', unnamed: false, cloud, reviewers }),
    product: productStep.questions(product),
    cloud: cloudStep.questions({ mode: 'cloud', project: 'acme-shop', dataset: 'rational_trains', region: 'europe-west1', repository: 'rt-tools', account: null }, { facts: {}, steps: ['cloud'] }),
    'machine-install': machineInstallStep().questions({ hook }, { facts: {}, steps: ['machine-install'] }),
    telemetry: telemetryStep.questions({ set: null }, { facts: {}, steps: ['telemetry'] }),
  };
  const quick = Object.entries(asked).flatMap(([step, questions]) => questions.filter(quickAsks).map((q) => `${step}.${q.id}`));
  assert.deepEqual(quick, ['deployment.start', 'deployment.journal', 'deployment.RT_TODO_LIST', 'product.RT_VERSION_LINE', 'product.RT_INSTALL_COMMAND', 'product.RT_AUTOPILOT', 'machine-install.push', 'machine-install.follows', 'telemetry.sync']);
});

// protects: Ctrl+C or Ctrl+D at a real terminal crashing the wizard with a stack trace instead of reading as the input's end, and a pasted address, with GitHub's code in it, shown there (#2966)
test('#686 at a real terminal a typed line is read, Ctrl+C at a y/N is a no, and Ctrl+D ends the input', { skip: spawnSync('script', ['--version']).status !== 0 && 'no script(1) for a terminal' }, async () => {
  const dir = tmp('setup-terminal-');
  const probe = path.join(dir, 'probe.mjs');
  fs.writeFileSync(probe, `const { wizardIo } = await import(${JSON.stringify(pathToFileURL(path.join(systemRoot(), 'train/setup/wizard.mjs')).href)});\nconst io = wizardIo({ root: null });\nconst pasted = await io.prompt('> ', { hidden: true });\nconst given = new AbortController();\nsetImmediate(() => given.abort());\nconst gone = await io.prompt('', { hidden: true, signal: given.signal });\nconsole.log(JSON.stringify([pasted?.length, gone, await io.prompt('> '), await io.ask('[y/N] '), await io.prompt('> ')]));\n`);
  try {
    const said = await new Promise((resolve, reject) => {
      const child = spawn('script', ['-qec', `'${process.execPath}' '${probe}'`, '/dev/null'], { env: { ...process.env, TERM: 'dumb' } });
      const replies = ['the-pasted-code\n', 'typed\n', '\u0003', '\u0004'];
      let out = '';
      let sent = 0;
      const timer = setTimeout(() => (child.kill(), reject(new Error(`no end: ${out}`))), 20_000);
      child.stdout.on('data', (d) => {
        out += d;
        for (; sent < Math.min(out.split(/> |\[y\/N\] /).length - 1, replies.length); sent++) child.stdin.write(replies[sent]);
      });
      child.on('close', () => (clearTimeout(timer), resolve(out.replace(/\r/g, ''))));
    });
    assert.equal(said.trim().match(/\[[^[\]]*\]$/)?.[0], '[15,null,"typed",false,null]', said);
    assert.ok(!said.includes('the-pasted-code'), said);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
