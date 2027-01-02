import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { DatabaseSync } from 'node:sqlite';

import { loadConfig, NoGoogleCloud, renderTemplate } from '../../lib/config.mjs';
import { cacheDir, INSTALL_FILE, installId, installOf, markRemoved, stateDir } from '../../lib/files.mjs';
import { openInbox } from '../../lib/inbox.mjs';
import { NAMES_ENV } from '../../lib/test-names.mjs';
import { ofRepo, repoStamp } from '../../quality/bigquery.mjs';
import { savedRounds } from '../lib/pr-checkout.mjs';
import { ENV_FILE, googleCloudOff, loadSettings, parseEnvFile, PRODUCT_FILE, RESERVED_DEPLOYMENTS } from '../../lib/settings.mjs';
import { GEMINI_JOB, reviewedRuns } from '../../train/deployment.mjs';
import { deploymentStep, questions, reviewerList, shortName } from '../../train/setup/steps/30-deployment.mjs';
import { main } from '../../train/setup/wizard.mjs';

const PROJECT = 'acme-trains-1';
const [RESERVED] = RESERVED_DEPLOYMENTS;
const BORROWED = 'someone-elses-9';
const SUBSCRIPTION = { claude: 'found', codex: 'missing', deepseek: 'missing', kimi: 'missing', gemini: 'missing', via: { claude: 'the subscription' } };
const NO_GCLOUD = { cloud: false, gcloud: { installed: false, account: false, project: null }, gh: { project: false } };
const GCLOUD = { cloud: true, gcloud: { installed: true, account: true, project: PROJECT }, gh: { project: true } };

function scratch(name = 'Shop_App') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-deployment-'));
  for (const args of [['init', '-q'], ['remote', 'add', 'origin', `https://github.com/acme/${name}.git`]]) assert.equal(spawnSync('git', ['-C', root, ...args]).status, 0);
  fs.writeFileSync(path.join(root, '.gitignore'), `${ENV_FILE}\n`);
  return { root, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

const factsStep = (id, facts) => ({ id, title: id, detect: () => facts, questions: () => [], apply: () => ({ lines: [], status: 0, commands: [] }) });
const noRefusal = () => ({ lines: [], status: 0 });

async function wizard(root, { machine = NO_GCLOUD, keys = SUBSCRIPTION, answers = null, job = false, argv = [], env = {}, localDir = null, tty = false, login = null } = {}) {
  const said = [];
  const ran = [];
  const io = {
    root,
    home: root,
    env,
    dryRun: false,
    tty,
    run: (file, args) => {
      ran.push([file, ...args]);
      if (file === 'git') {
        const r = spawnSync(file, args, { encoding: 'utf8' });
        return { status: r.status, stdout: r.stdout, stderr: r.stderr };
      }
      return { status: 0, stdout: file === 'gcloud' && job ? `${GEMINI_JOB}\n` : '', stderr: '' };
    },
    gh: (args, _input, opts) => {
      ran.push(['gh', ...args]);
      // The factory's own account (#2960) is not who runs the wizard.
      if (args.join(' ') !== 'api user' || opts?.as !== 'person') return assert.fail(`gh was asked ${args.join(' ')} as ${opts?.as}`);
      if (!login) throw new Error('gh names no one');
      return JSON.stringify({ id: 7, login });
    },
    say: (line) => said.push(line),
    ask: async (question) => (said.push(question), tty),
    prompt: async () => '',
    settings: () => loadSettings({ env, root, localDir, repoRoot: root }),
  };
  const extra = [];
  if (answers) {
    const file = path.join(root, '.answers.json');
    fs.writeFileSync(file, JSON.stringify(answers));
    extra.push('--answers', file);
  }
  const steps = [factsStep('machine', machine), factsStep('keys', keys), deploymentStep(noRefusal)];
  const status = await main([...extra, ...argv], { io, steps });
  return { status, text: said.join('\n'), ran };
}

const envOf = (root) => parseEnvFile(fs.readFileSync(path.join(root, ENV_FILE), 'utf8'));
const productOf = (root) => (fs.existsSync(path.join(root, PRODUCT_FILE)) ? parseEnvFile(fs.readFileSync(path.join(root, PRODUCT_FILE), 'utf8'), PRODUCT_FILE) : {});
const configOf = (root) => loadConfig({ env: {}, root, probes: { gcloud: () => BORROWED, metadata: () => null } });

// protects: the name is proposed from the repository, written with its owner and name, and the first product's old name is refused
test("#200 the deployment is named from the repository and names its origin; the first product's old name is refused, nothing written", async () => {
  const { root, done } = scratch();
  try {
    assert.equal(shortName('Shop_App'), 'shop-app');
    assert.equal(shortName(RESERVED), null);
    assert.equal(shortName('2fast'), 'fast');
    const refused = await wizard(root, { answers: { 'deployment.RT_DEPLOYMENT': RESERVED } });
    assert.equal(refused.status, 2, refused.text);
    assert.ok(!fs.existsSync(path.join(root, ENV_FILE)));
    const { status, text } = await wizard(root);
    assert.equal(status, 0, text);
    const env = envOf(root);
    assert.deepEqual([env.RT_DEPLOYMENT, env.RT_REPO_OWNER, env.RT_REPO_NAME], ['shop-app', 'acme', 'Shop_App']);
    assert.equal(fs.statSync(path.join(root, ENV_FILE)).mode & 0o777, 0o600);
    assert.match(text, /✅ read back: shop-app, Google Cloud off/);
  } finally {
    done();
  }
});

// protects: a repository named for the first product's old name gives no default name, and the step says so with a ❌ instead of writing one
test('#200 a repository whose name makes no deployment name is ❌ until the name is answered', async () => {
  const { root, done } = scratch(RESERVED);
  try {
    const none = await wizard(root);
    assert.equal(none.status, 1);
    assert.match(none.text, new RegExp(`❌ no short name for this installation comes from your repository's name ${RESERVED} .*: run this step again and give a short name of your own`));
    const named = await wizard(root, { answers: { 'deployment.RT_DEPLOYMENT': `${RESERVED}-two` } });
    assert.equal(named.status, 0, named.text);
    assert.equal(envOf(root).RT_DEPLOYMENT, `${RESERVED}-two`);
  } finally {
    done();
  }
});

// protects: an installed first deployment is never proposed a name, which would rename its worktrees, files and leases
test('#681 an installed deployment with no name stays unnamed: the name is settled, an answer unused, nothing written', async () => {
  const { root, done } = scratch();
  try {
    fs.writeFileSync(path.join(root, ENV_FILE), 'RT_GCP_PROJECT=none\nRT_SYSTEM_NAME=Shop\n', { mode: 0o600 });
    const io = { root, env: {}, run: (file, args) => spawnSync(file, args, { encoding: 'utf8' }), settings: () => loadSettings({ env: {}, root, localDir: null, repoRoot: root }) };
    const step = deploymentStep(noRefusal);
    const f = step.detect(io, { facts: { machine: NO_GCLOUD, keys: SUBSCRIPTION } });
    assert.equal(f.deployment, null);
    assert.ok(!questions(f).some((q) => q.id === 'RT_DEPLOYMENT'));
    assert.match(step.settled(f).RT_DEPLOYMENT, /the first installation on this machine, and it keeps no name/);
    const { status, text } = await wizard(root, { answers: { 'deployment.RT_DEPLOYMENT': 'shop-app' } });
    assert.equal(status, 0, text);
    assert.match(text, /➖ deployment\.RT_DEPLOYMENT: Keep current \(this is the first installation/);
    assert.match(text, /✅ read back: the first installation, Google Cloud off/);
    assert.match(text, /this machine's state: files, already set in the system's defaults: nothing written/);
    assert.deepEqual([envOf(root).RT_DEPLOYMENT, envOf(root).RT_STATE_STORE, envOf(root).RT_SYSTEM_NAME], [undefined, undefined, 'Shop']);
  } finally {
    done();
  }
});

// protects: another step's line left by an unfinished run does not make a new installation the first deployment
test("#681 an env file with no deployment setting is not an installation: the name is asked, the repository's its default", async () => {
  const { root, done } = scratch();
  try {
    fs.writeFileSync(path.join(root, ENV_FILE), 'RT_GCP_ACCOUNT=ops@acme.test\n', { mode: 0o600 });
    const { status, text } = await wizard(root);
    assert.equal(status, 0, text);
    assert.equal(envOf(root).RT_DEPLOYMENT, 'shop-app');
  } finally {
    done();
  }
});

// protects: a second product whose env file was copied from the first one's taking the first one's unnamed folders (#733 L1)
test("#733 an env file that names another repository is no installation of this one: the name is asked, the repository's its default", async () => {
  const { root, done } = scratch();
  try {
    fs.writeFileSync(path.join(root, ENV_FILE), 'RT_REPO_OWNER=acme\nRT_REPO_NAME=First_App\nRT_GCP_PROJECT=none\n', { mode: 0o600 });
    const { status, text } = await wizard(root);
    assert.equal(status, 0, text);
    assert.deepEqual([envOf(root).RT_DEPLOYMENT, envOf(root).RT_REPO_NAME], ['shop-app', 'Shop_App']);
    assert.doesNotMatch(text, /the first installation on this machine/);
  } finally {
    done();
  }
});

// protects: the first deployment renamed because the shell exports another deployment's name (#733 L2)
test('#733 an installed first deployment run under an exported RT_DEPLOYMENT stops, and nothing is renamed', async () => {
  const { root, done } = scratch();
  try {
    fs.writeFileSync(path.join(root, ENV_FILE), 'RT_GCP_PROJECT=none\nRT_SYSTEM_NAME=Shop\n', { mode: 0o600 });
    const { status, text } = await wizard(root, { env: { RT_DEPLOYMENT: 'shop' } });
    assert.equal(status, 1, text);
    assert.match(text, /❌ your shell exports `RT_DEPLOYMENT=shop`, and rational-trains\.env names no installation.*`unset RT_DEPLOYMENT` in your shell/);
    assert.equal(envOf(root).RT_DEPLOYMENT, undefined);
  } finally {
    done();
  }
});

// protects: local mode writes RT_GCP_PROJECT=none and no dataset, so cloud reads off and the journal takes SQLite even when gcloud names a project
test('#200 local: RT_GCP_PROJECT=none, no RT_DATASET, cloud off, SQLite; a configured gcloud is never borrowed', async () => {
  for (const { machine, answers } of [{ machine: NO_GCLOUD }, { machine: GCLOUD, answers: { 'deployment.journal': 'local' } }]) {
    const { root, done } = scratch();
    try {
      const { status, text, ran } = await wizard(root, { machine, answers });
      assert.equal(status, 0, text);
      const env = envOf(root);
      assert.equal(env.RT_GCP_PROJECT, 'none');
      assert.equal(env.RT_DATASET, undefined);
      assert.equal(configOf(root).cloud, false);
      assert.throws(() => configOf(root).project, NoGoogleCloud);
      assert.ok(googleCloudOff(loadSettings({ env: {}, root, localDir: null, repoRoot: root })), "quality/journal.mjs's writeStore() reads sqlite");
      assert.match(text, /the records: a SQLite file on this machine/);
      assert.ok(ran.every(([file]) => file === 'git' || machine.cloud), 'no gcloud without gcloud');
    } finally {
      done();
    }
  }
  const { root, done } = scratch();
  try {
    fs.writeFileSync(path.join(root, ENV_FILE), 'RT_REPO_OWNER=acme\n', { mode: 0o600 });
    assert.equal(configOf(root).project, BORROWED, 'unset, the probe borrows gcloud: why none is written');
  } finally {
    done();
  }
});

// protects: cloud is written only with gcloud's project and the person's yes, with the dataset's default
test('#200 cloud: with gcloud and a yes, the project and the dataset are written and cloud reads on', async () => {
  const { root, done } = scratch();
  try {
    const { status, text } = await wizard(root, { machine: GCLOUD, answers: { 'deployment.journal': 'cloud' } });
    assert.equal(status, 0, text);
    const env = envOf(root);
    assert.deepEqual([env.RT_GCP_PROJECT, env.RT_DATASET], [PROJECT, 'rational_trains']);
    assert.equal(configOf(root).cloud, true);
    assert.equal(configOf(root).project, PROJECT);
  } finally {
    done();
  }
});

// protects: a cloud installation is not turned local on a machine whose gcloud is not signed in
test('#200 a project rational-trains.env names already stays, whatever the machine found', async () => {
  const { root, done } = scratch();
  try {
    fs.writeFileSync(path.join(root, ENV_FILE), `RT_GCP_PROJECT=${PROJECT}\nRT_DATASET=journal_x\n`, { mode: 0o600 });
    const { status, text } = await wizard(root);
    assert.equal(status, 0, text);
    assert.deepEqual([envOf(root).RT_GCP_PROJECT, envOf(root).RT_DATASET], [PROJECT, 'journal_x']);
  } finally {
    done();
  }
});

// protects: with only a subscription no reviewer line is written and the defaults resolve; a yes writes the whole list
test('#200 the reviewers: none offered on a subscription alone; a yes writes the whole list, a no writes nothing', async () => {
  const { root, done } = scratch();
  try {
    const plain = await wizard(root);
    assert.equal(plain.status, 0, plain.text);
    assert.equal(productOf(root).RT_CLOSEOUT_REVIEWERS, undefined);
    assert.equal(productOf(root).RT_CAR_REVIEWERS, undefined);
    const settings = loadSettings({ env: {}, root, localDir: null, repoRoot: root });
    assert.deepEqual([settings.get('carReviewers'), settings.get('closeoutReviewers')], ['sonnet', 'claude']);

    const keys = { ...SUBSCRIPTION, codex: 'found', deepseek: 'found', kimi: 'found', via: { ...SUBSCRIPTION.via, codex: 'OPENAI_API_KEY', deepseek: 'DEEPSEEK_API_KEY', kimi: 'RT_KIMI_KEY_FILE' } };
    const no = await wizard(root, { keys });
    assert.equal(no.status, 0, no.text);
    assert.deepEqual(productOf(root), { RT_SYSTEM_NAME: 'Shop_App' }, "no reviewer line: the trains' name alone (#1415)");
    const yes = await wizard(root, { keys, answers: { 'deployment.codex': 'yes', 'deployment.car-kimi_agentic': true } });
    assert.equal(yes.status, 0, yes.text);
    assert.equal(productOf(root).RT_CLOSEOUT_REVIEWERS, 'claude,codex');
    assert.equal(productOf(root).RT_CAR_REVIEWERS, 'sonnet,codex,kimi_agentic');
    assert.match(yes.text, /✅ read back: shop-app, Google Cloud off: the records are in SQLite, the reviewers sonnet,codex,kimi_agentic per car, claude,codex at the close-out/);
    const off = await wizard(root, { keys, answers: { 'deployment.codex': 'no' } });
    assert.equal(off.status, 0, off.text);
    assert.equal(productOf(root).RT_CLOSEOUT_REVIEWERS, 'claude');
  } finally {
    done();
  }
});

// protects: gemini is offered only when the Gemini job answers, and written only in cloud mode
test('#200 gemini per car: offered when the job answers, written in cloud mode alone', async () => {
  const { root, done } = scratch();
  try {
    const silent = await wizard(root, { machine: GCLOUD, argv: ['--plan'] });
    assert.doesNotMatch(silent.text, /car-gemini/);
    const local = await wizard(root, { machine: GCLOUD, job: true, answers: { 'deployment.journal': 'local', 'deployment.car-gemini': 'yes' } });
    assert.equal(local.status, 0, local.text);
    assert.equal(productOf(root).RT_CAR_REVIEWERS, undefined);
    assert.match(local.text, /➖ Gemini: not added/);
    const cloud = await wizard(root, { machine: GCLOUD, job: true, answers: { 'deployment.journal': 'cloud', 'deployment.car-gemini': 'yes' } });
    assert.equal(cloud.status, 0, cloud.text);
    assert.equal(productOf(root).RT_CAR_REVIEWERS, 'sonnet,gemini');
    assert.ok(cloud.ran.some((c) => c.slice(0, 5).join(' ') === `gcloud run jobs describe ${GEMINI_JOB}` && c.includes(PROJECT)));
  } finally {
    done();
  }
});

// protects: a second run with the same answers changes no byte, and a dry run writes nothing
test('#200 a second run changes nothing; a dry run writes nothing', async () => {
  const { root, done } = scratch();
  try {
    const keys = { ...SUBSCRIPTION, codex: 'found', via: { ...SUBSCRIPTION.via, codex: 'OPENAI_API_KEY' } };
    const dry = await wizard(root, { machine: GCLOUD, keys, argv: ['--dry-run'] });
    assert.match(dry.text, /would write rational-trains\.env:/);
    assert.ok(!fs.existsSync(path.join(root, ENV_FILE)) && !fs.existsSync(path.join(root, PRODUCT_FILE)));
    const answers = { 'deployment.journal': 'cloud', 'deployment.RT_BOARD_NUMBER': '7', 'deployment.codex': 'yes' };
    assert.equal((await wizard(root, { machine: GCLOUD, keys, answers })).status, 0);
    const before = [ENV_FILE, PRODUCT_FILE].map((f) => fs.readFileSync(path.join(root, f), 'utf8'));
    assert.equal(envOf(root).RT_BOARD_NUMBER, '7');
    const again = await wizard(root, { machine: GCLOUD, keys });
    assert.equal(again.status, 0, again.text);
    assert.match(again.text, /rational-trains\.env: nothing to change/);
    assert.match(again.text, /rational-trains\.product\.conf: nothing to change/);
    assert.deepEqual([ENV_FILE, PRODUCT_FILE].map((f) => fs.readFileSync(path.join(root, f), 'utf8')), before);
  } finally {
    done();
  }
});

// protects: a rerun proposing other values than the install's own, so Enter through it changes a working install (#687)
test('#687 a rerun over a full cloud install asks nothing: each value offers Keep current, and Enter through them changes no byte', async () => {
  const { root, done } = scratch();
  try {
    const keys = { ...SUBSCRIPTION, codex: 'found', via: { ...SUBSCRIPTION.via, codex: 'OPENAI_API_KEY' } };
    assert.equal((await wizard(root, { machine: GCLOUD, keys, answers: { 'deployment.journal': 'cloud', 'deployment.RT_BOARD_NUMBER': '7', 'deployment.codex': 'yes' } })).status, 0);
    const filesOf = () => [ENV_FILE, PRODUCT_FILE].map((f) => fs.readFileSync(path.join(root, f), 'utf8'));
    const before = filesOf();
    const again = await wizard(root, { machine: GCLOUD, keys, tty: true });
    assert.equal(again.status, 0, again.text);
    const lines = again.text.split('\n');
    assert.equal(lines[0], 'No questions to answer and 12 set values to keep or change, then a dry run: nothing is written before your yes.');
    const offered = lines.filter((l) => /^ {2}(?:[a-z, ]+; )?Enter/.test(l));
    assert.deepEqual(offered.map((l) => l.replace(/^.*Enter: Keep current \((.*)\)$/, '$1')), ['shop-app', 'Shop_App', 'cloud', PROJECT, 'rational_trains', 'europe-central2', 'E2_HIGHCPU_8', '7', 'none', 'docs/product.md', 'docs/principles.md', 'yes']);
    assert.ok(lines.includes('Run it now? [y/N] '));
    assert.deepEqual(filesOf(), before);
  } finally {
    done();
  }
});

// protects: a system list that names an offered reviewer is the default, so accepting the defaults writes no narrower line
test('#200 a reviewer the system list names already defaults to yes, and the defaults write nothing', () => {
  const f = { kept: {}, origin: null, cloud: { possible: false }, reviewers: { closeout: { line: null, base: 'claude', offers: [] }, car: { line: null, base: 'sonnet,kimi_agentic', offers: [{ name: 'kimi_agentic', via: 'RT_KIMI_KEY_FILE' }] } } };
  const asked = questions(f).find((q) => q.id === 'car-kimi_agentic');
  assert.equal(asked.default, true);
  assert.equal(reviewerList(f, 'car', { 'car-kimi_agentic': asked.default }, false), null);
  assert.equal(reviewerList(f, 'car', { 'car-kimi_agentic': 'no' }, false), 'sonnet');
});

// protects: a list written with spaces is read as the validator reads it, so a no takes the reviewer off
test('#338 a reviewer list written with spaces: the no takes the name off, the yes defaults hold', async () => {
  const { root, done } = scratch();
  try {
    fs.writeFileSync(path.join(root, PRODUCT_FILE), 'RT_CLOSEOUT_REVIEWERS=claude, codex\nRT_CAR_REVIEWERS=sonnet, kimi_agentic\n');
    const keys = { ...SUBSCRIPTION, codex: 'found', kimi: 'found', via: { ...SUBSCRIPTION.via, codex: 'OPENAI_API_KEY', kimi: 'RT_KIMI_KEY_FILE' } };
    const asked = await wizard(root, { keys, argv: ['--plan'] });
    assert.match(asked.text, /\? deployment\.codex: .*\(default true: it is set up here/, "codex at the close-out alone: asked, its default keeping it");
    assert.match(asked.text, /\? deployment\.car-kimi_agentic: .*\(Keep current \(yes\): /);
    const off = await wizard(root, { keys, answers: { 'deployment.codex': 'no', 'deployment.car-kimi_agentic': 'no' } });
    assert.equal(off.status, 0, off.text);
    assert.deepEqual(productOf(root), { RT_CLOSEOUT_REVIEWERS: 'claude', RT_CAR_REVIEWERS: 'sonnet', RT_SYSTEM_NAME: 'Shop_App' });
  } finally {
    done();
  }
});

// protects: a board the environment exports is said, never reported as none while the loader reads it
test('#338 RT_BOARD_NUMBER in the environment: none writes nothing and says the board it keeps', async () => {
  const { root, done } = scratch();
  try {
    const kept = await wizard(root, { env: { RT_BOARD_NUMBER: '9' }, answers: { 'deployment.RT_BOARD_NUMBER': 'none' } });
    assert.equal(kept.status, 0, kept.text);
    assert.equal(envOf(root).RT_BOARD_NUMBER, undefined);
    assert.match(kept.text, /➖ the board: number 9, set in your shell's environment, wins over none: `unset RT_BOARD_NUMBER` there and in your shell's profile, then run this step again/);
    assert.doesNotMatch(kept.text, /the board: none/);
    const same = await wizard(root, { env: { RT_BOARD_NUMBER: '9' }, answers: { 'deployment.RT_BOARD_NUMBER': '9' } });
    assert.equal(same.status, 0, same.text);
    assert.match(same.text, /the board: number 9$/m);
  } finally {
    done();
  }
});

// protects: a new installation keeps its machine state in state.db, and a store already chosen is never switched
test('#220 the deployment step writes RT_STATE_STORE=sqlite, and keeps a value rational-trains.env has', async () => {
  const { root, done } = scratch();
  try {
    const fresh = await wizard(root);
    assert.equal(fresh.status, 0, fresh.text);
    assert.equal(envOf(root).RT_STATE_STORE, 'sqlite');
    assert.equal(loadSettings({ env: {}, root, localDir: null, repoRoot: root }).get('stateStore'), 'sqlite');
    assert.match(fresh.text, /this machine's state: a SQLite file in its state folder/);
    fs.writeFileSync(path.join(root, ENV_FILE), 'RT_STATE_STORE=files\n', { mode: 0o600 });
    const kept = await wizard(root);
    assert.equal(kept.status, 0, kept.text);
    assert.equal(envOf(root).RT_STATE_STORE, 'files');
    assert.match(kept.text, /this machine's state: files, kept from rational-trains\.env/);
    fs.writeFileSync(path.join(root, ENV_FILE), '', { mode: 0o600 });
    const exported = await wizard(root, { env: { RT_STATE_STORE: 'files' } });
    assert.equal(exported.status, 0, exported.text);
    assert.equal(envOf(root).RT_STATE_STORE, undefined, 'no competing value is written');
    assert.match(exported.text, /this machine's state: files, already set in the environment/);
  } finally {
    done();
  }
});

// protects: a store kept in the old deployment's dispatch file survives a rename, and is read back under the new name
test('#365 a rename keeps the store dispatch-<old>.env set, and the new name reads it back', async () => {
  const { root, done } = scratch();
  const localDir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-deployment-local-'));
  const storeOf = () => loadSettings({ env: {}, root, localDir, repoRoot: root }).get('stateStore');
  try {
    fs.writeFileSync(path.join(root, ENV_FILE), 'RT_DEPLOYMENT=old-name\n', { mode: 0o600 });
    fs.writeFileSync(path.join(localDir, 'dispatch-old-name.env'), 'RT_STATE_STORE=sqlite\n');
    const same = await wizard(root, { localDir, answers: { 'deployment.RT_DEPLOYMENT': 'old-name' } });
    assert.equal(same.status, 0, same.text);
    assert.equal(envOf(root).RT_STATE_STORE, undefined, 'the dispatch file the name reads keeps it: nothing written');
    assert.match(same.text, /this machine's state: sqlite, already set in dispatch-old-name\.env: nothing written/);

    const renamed = await wizard(root, { localDir, answers: { 'deployment.RT_DEPLOYMENT': 'new-name' } });
    assert.equal(renamed.status, 0, renamed.text);
    assert.equal(storeOf(), 'sqlite', 'the loader reads the kept store under the new name');
    assert.equal(envOf(root).RT_STATE_STORE, 'sqlite');
    assert.match(renamed.text, /this machine's state: sqlite, set in dispatch-old-name\.env, which new-name does not read: written into rational-trains\.env/);

    fs.writeFileSync(path.join(root, ENV_FILE), 'RT_DEPLOYMENT=old-name\n', { mode: 0o600 });
    fs.writeFileSync(path.join(localDir, 'dispatch-third-name.env'), 'RT_STATE_STORE=files\n');
    const theirs = await wizard(root, { localDir, answers: { 'deployment.RT_DEPLOYMENT': 'third-name' } });
    assert.equal(theirs.status, 0, theirs.text);
    assert.equal(envOf(root).RT_STATE_STORE, undefined);
    assert.equal(storeOf(), 'files');
    assert.match(theirs.text, /this machine's state: files, already set in dispatch-third-name\.env: nothing written/);
  } finally {
    fs.rmSync(localDir, { recursive: true, force: true });
    done();
  }
});

test('#509 the test machine: what resolves above the system is kept, a cloud install keeps the system default, a new install gets E2_HIGHCPU_8', async () => {
  const machineOf = (root) => loadSettings({ env: {}, root, localDir: null, repoRoot: root }).get('testMachine');
  const cloud = { 'deployment.journal': 'cloud' };
  const fresh = scratch();
  try {
    const { status, text } = await wizard(fresh.root, { machine: GCLOUD, answers: cloud });
    assert.equal(status, 0, text);
    assert.equal(envOf(fresh.root).RT_TEST_MACHINE, 'E2_HIGHCPU_8');
    assert.match(text, /the test builds in [\w-]+, on E2_HIGHCPU_8/);
  } finally {
    fresh.done();
  }
  const product = scratch();
  try {
    fs.writeFileSync(path.join(product.root, PRODUCT_FILE), 'RT_TEST_MACHINE=E2_HIGHCPU_32\n');
    const { status, text } = await wizard(product.root, { machine: GCLOUD, answers: cloud });
    assert.equal(status, 0, text);
    assert.equal(envOf(product.root).RT_TEST_MACHINE, undefined);
    assert.equal(machineOf(product.root), 'E2_HIGHCPU_32');
    assert.match(text, /the test builds in [\w-]+, on E2_HIGHCPU_32/);
  } finally {
    product.done();
  }
  const installed = scratch();
  try {
    const before = `RT_DEPLOYMENT=shop-app\nRT_REPO_OWNER=acme\nRT_REPO_NAME=Shop_App\nRT_SYSTEM_NAME=Shop_App\nRT_GCP_PROJECT=${PROJECT}\nRT_DATASET=rational_trains\nRT_GCP_REGION=europe-central2\nRT_STATE_STORE=sqlite\n`;
    fs.writeFileSync(path.join(installed.root, ENV_FILE), before, { mode: 0o600 });
    const { status, text } = await wizard(installed.root, { machine: GCLOUD });
    assert.equal(status, 0, text);
    assert.match(text, /rational-trains\.env: nothing to change/);
    assert.equal(fs.readFileSync(path.join(installed.root, ENV_FILE), 'utf8'), before);
    assert.equal(machineOf(installed.root), 'E2_HIGHCPU_32');
  } finally {
    installed.done();
  }
});

test('#509 a machine kept in dispatch-<old>.env: the same name writes nothing, a rename writes it into rational-trains.env', async () => {
  const { root, done } = scratch();
  const localDir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-deployment-local-'));
  const machineOf = () => loadSettings({ env: {}, root, localDir, repoRoot: root }).get('testMachine');
  try {
    fs.writeFileSync(path.join(root, ENV_FILE), `RT_DEPLOYMENT=old-name\nRT_GCP_PROJECT=${PROJECT}\n`, { mode: 0o600 });
    fs.writeFileSync(path.join(localDir, 'dispatch-old-name.env'), 'RT_TEST_MACHINE=E2_HIGHCPU_8\n');
    const same = await wizard(root, { localDir, answers: { 'deployment.RT_DEPLOYMENT': 'old-name' } });
    assert.equal(same.status, 0, same.text);
    assert.equal(envOf(root).RT_TEST_MACHINE, undefined);
    assert.equal(machineOf(), 'E2_HIGHCPU_8');

    const renamed = await wizard(root, { localDir, answers: { 'deployment.RT_DEPLOYMENT': 'new-name' } });
    assert.equal(renamed.status, 0, renamed.text);
    assert.equal(envOf(root).RT_TEST_MACHINE, 'E2_HIGHCPU_8');
    assert.equal(machineOf(), 'E2_HIGHCPU_8');
  } finally {
    fs.rmSync(localDir, { recursive: true, force: true });
    done();
  }
});

test('#509 the question proposes the resolved machine and says where it is kept', () => {
  const asked = (cloud) => questions({ kept: {}, origin: null, cloud: { possible: true, project: PROJECT, ...cloud }, reviewers: { closeout: { line: null, base: 'claude', offers: [] }, car: { line: null, base: 'sonnet', offers: [] } } }).find((q) => q.id === 'RT_TEST_MACHINE');
  assert.match(asked({ machine: 'E2_HIGHCPU_32', machineKept: { level: 'project', where: PRODUCT_FILE } }).why, /kept from rational-trains\.product\.conf/);
  assert.match(asked({ machine: 'E2_HIGHCPU_32', machineKept: { level: 'system', where: 'settings.defaults.conf' } }).why, /this installation already runs on/);
  assert.equal(asked({ machine: 'E2_HIGHCPU_8', machineKept: null }).default, 'E2_HIGHCPU_8');
});

/** The old install's journal rows, inbox file and review rounds under shop-app, its state marked as `state` says. @param {string} root @param {'removed' | 'unmarked'} state */
function leftBehind(root, state) {
  const dir = stateDir(root, 'shop-app');
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'journal.db'));
  db.exec("CREATE TABLE trains (repo TEXT, short_name TEXT, state TEXT); INSERT INTO trains VALUES ('acme/Shop_App', 'proof', 'arrived')");
  db.close();
  if (state === 'removed') {
    fs.writeFileSync(path.join(dir, INSTALL_FILE), JSON.stringify({ id: null, repo: 'acme/Shop_App', at: '2026-11-01T00:00:00.000Z' }));
    markRemoved(root, 'shop-app', new Date('2026-11-07T10:00:00Z'));
  }
  const env = { ...NAMES_ENV, HOME: root, XDG_CACHE_HOME: path.join(root, '.cache'), RT_DEPLOYMENT: 'shop-app', RT_REPO_OWNER: 'acme', RT_REPO_NAME: 'Shop_App' };
  const inbox = openInbox({ env, home: root }).where;
  fs.mkdirSync(inbox, { recursive: true });
  fs.writeFileSync(path.join(inbox, `car-result.${'a'.repeat(32)}.json`), '{}');
  const reviews = cacheDir('reviews', { env, deployment: 'shop-app' });
  fs.mkdirSync(reviews, { recursive: true });
  fs.writeFileSync(path.join(reviews, 'rounds-4.json'), JSON.stringify([{ round: 1, head: 'b'.repeat(40) }]));
  return { env, dir, inbox, reviews };
}

// protects: #674, a reinstall under a removed install's name reading its journal rows, inbox files and review rounds as its own
test('#674 a clean start under a reused name reads none of the old journal rows, inbox files or review rounds; a rerun keeps its id', async () => {
  const { root, done } = scratch();
  try {
    const old = leftBehind(root, 'removed');
    const dry = await wizard(root, { argv: ['--dry-run'] });
    assert.match(dry.text, /a clean start: the records left under shop-app on this machine by an installation removed on 2026-11-07 stay where they are/);
    assert.doesNotMatch(dry.text, /availability probe/, 'local: no scheduled cloud job');
    const cloud = await wizard(root, { machine: GCLOUD, argv: ['--dry-run'] });
    assert.match(cloud.text, /⚠️ the nightly builds and the availability probe, where they were scheduled before, still mark their records as the earlier installation's.*`bash \S*ci\/coverage-daily\.sh schedule` and `bash \S*quality\/probe\.sh deploy`/, '#733 L18');
    assert.equal(installOf(root, 'shop-app').removed, '2026-11-07T10:00:00.000Z', 'a dry run writes nothing');
    assert.equal((await wizard(root)).status, 0);
    const id = installId({ env: old.env });
    assert.match(String(id), /^[0-9a-f]{8}$/);
    assert.equal(installOf(root, 'shop-app').removed, null);
    assert.notEqual(cacheDir('reviews', { env: old.env, deployment: 'shop-app' }), old.reviews);
    assert.deepEqual(await savedRounds(4, cacheDir('reviews', { env: old.env, deployment: 'shop-app' })), []);
    assert.deepEqual(await openInbox({ env: old.env, home: root }).list(), []);
    const cfg = loadConfig({ env: old.env, root: null });
    assert.equal(cfg.installId, id, 'a cloud build is handed it');
    const db = new DatabaseSync(path.join(old.dir, 'journal.db'));
    db.prepare('INSERT INTO trains VALUES (?, ?, ?)').run(repoStamp(cfg, id), 'proof', 'draft');
    assert.deepEqual(db.prepare(`SELECT state FROM trains WHERE short_name = 'proof' AND ${renderTemplate(ofRepo(null, { install: id }), cfg)}`).all().map((r) => r.state), ['draft']);
    assert.deepEqual(db.prepare(`SELECT state FROM trains WHERE repo = '${renderTemplate('{{journal_repo}}', cfg)}'`).all().map((r) => r.state), ['draft'], "the weekly report's key");
    db.close();
    const asked = [];
    await reviewedRuns({ project: 'p', dataset: 'd', repo: 'acme/Shop_App', deployment: 'shop-app' }, /** @type {any} */ ({ env: old.env, home: root, query: async (_sql, _project, params) => (asked.push(params), [{ n: 1 }]) }), new Set(['gemini_runs']));
    assert.deepEqual(asked, [{ repo: `acme/Shop_App@${id}` }], "the check's count of Gemini reviews");
    const again = await wizard(root);
    assert.doesNotMatch(again.text, /clean start/);
    assert.equal(installId({ env: old.env }), id);
  } finally {
    done();
  }
});

// protects: #725 C12, a name changed onto a removed install's records starting clean although the answers said keep
test('#674 a name changed onto an earlier install\'s records stops for the decision, never starts clean in its place', async () => {
  const { root, done } = scratch();
  try {
    assert.equal((await wizard(root)).status, 0);
    const dir = stateDir(root, 'old-shop');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, INSTALL_FILE), JSON.stringify({ id: null, repo: 'acme/Shop_App', at: '2026-11-01T00:00:00.000Z' }));
    markRemoved(root, 'old-shop', new Date('2026-11-07T10:00:00Z'));
    const env = fs.readFileSync(path.join(root, ENV_FILE), 'utf8');
    for (const argv of [['--dry-run'], []]) {
      const moved = await wizard(root, { argv, answers: { 'deployment.RT_DEPLOYMENT': 'old-shop', 'deployment.start': 'keep' } });
      assert.equal(moved.status, 1, moved.text);
      assert.doesNotMatch(moved.text, /a clean start/);
      assert.match(moved.text, /the name old-shop holds records left on this machine by an installation removed on 2026-11-07.*`RT_DEPLOYMENT=old-shop`/);
    }
    assert.equal(fs.readFileSync(path.join(root, ENV_FILE), 'utf8'), env, 'nothing written');
    assert.equal(installOf(root, 'old-shop').removed, '2026-11-07T10:00:00.000Z');
  } finally {
    done();
  }
});

// protects: #674, the person's keep carries the old records on; an install from before #674, its own name written, is no other install
test("#674 keep carries the old install on; state the checkout's own settings name is never another install's", async () => {
  const { root, done } = scratch();
  try {
    const old = leftBehind(root, 'unmarked');
    const kept = await wizard(root, { answers: { 'deployment.start': 'keep' } });
    assert.equal(kept.status, 0, kept.text);
    assert.match(kept.text, /kept: this installation carries on with the records left under shop-app on this machine by an installation this checkout does not name/);
    assert.equal(installId({ env: old.env }), null);
    assert.equal(cacheDir('reviews', { env: old.env, deployment: 'shop-app' }), old.reviews);
    assert.equal((await openInbox({ env: old.env, home: root }).list()).length, 1);
    const again = await wizard(root);
    assert.doesNotMatch(again.text, /clean start|carries on/, 'its own settings name it now');
  } finally {
    done();
  }
});

// protects: #1982, the reinstall an update outside its range asks for, losing the installation's trains, costs and manual steps
test('#1982 after uninstall --keep-journal the start question proposes keep, and the trains, costs and manual steps read as before', async () => {
  const { root, done } = scratch();
  try {
    const dir = stateDir(root, 'shop-app');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = 'acme/Shop_App@abcdef12';
    const db = new DatabaseSync(path.join(dir, 'journal.db'));
    db.exec('CREATE TABLE trains (repo TEXT, short_name TEXT, state TEXT); CREATE TABLE car_costs (repo TEXT, car INTEGER, usd REAL); CREATE TABLE manual_steps (repo TEXT, train INTEGER, step TEXT)');
    db.prepare('INSERT INTO trains VALUES (?, ?, ?)').run(stamp, 'proof', 'arrived');
    db.prepare('INSERT INTO car_costs VALUES (?, ?, ?)').run(stamp, 12, 3.5);
    db.prepare('INSERT INTO manual_steps VALUES (?, ?, ?)').run(stamp, 7, 'apply the migration');
    db.close();
    fs.writeFileSync(path.join(dir, INSTALL_FILE), JSON.stringify({ id: 'abcdef12', repo: 'acme/Shop_App', at: '2026-11-01T00:00:00.000Z' }));
    fs.writeFileSync(path.join(root, ENV_FILE), 'RT_DEPLOYMENT=shop-app\n');
    markRemoved(root, 'shop-app', new Date('2026-12-04T10:00:00Z'), { repo: 'acme/Shop_App' });
    assert.equal(installOf(root, 'shop-app').keep, true);
    const env = { ...NAMES_ENV, HOME: root, RT_DEPLOYMENT: 'shop-app', RT_REPO_OWNER: 'acme', RT_REPO_NAME: 'Shop_App' };

    const dry = await wizard(root, { argv: ['--dry-run'] });
    assert.doesNotMatch(dry.text, /a clean start/, dry.text);
    const kept = await wizard(root);
    assert.equal(kept.status, 0, kept.text);
    assert.match(kept.text, /kept: this installation carries on with the records left under shop-app/);
    assert.equal(installId({ env }), 'abcdef12');
    assert.deepEqual([installOf(root, 'shop-app').removed, installOf(root, 'shop-app').keep], [null, false]);
    const cfg = loadConfig({ env, root: null });
    const mine = renderTemplate(ofRepo(null, { install: installId({ env }) }), cfg);
    const read = new DatabaseSync(path.join(dir, 'journal.db'));
    try {
      assert.deepEqual(read.prepare(`SELECT short_name, state FROM trains WHERE ${mine}`).all().map((r) => [r.short_name, r.state]), [['proof', 'arrived']]);
      assert.deepEqual(read.prepare(`SELECT car, usd FROM car_costs WHERE ${mine}`).all().map((r) => [r.car, r.usd]), [[12, 3.5]]);
      assert.deepEqual(read.prepare(`SELECT train, step FROM manual_steps WHERE ${mine}`).all().map((r) => [r.train, r.step]), [[7, 'apply the migration']]);
    } finally {
      read.close();
    }

    fs.writeFileSync(path.join(dir, INSTALL_FILE), JSON.stringify({ id: 'abcdef12', repo: 'acme/Other_App', at: '2026-11-01T00:00:00.000Z' }));
    markRemoved(root, 'shop-app', new Date('2026-12-04T11:00:00Z'), { repo: 'acme/Shop_App' });
    const other = await wizard(root);
    assert.equal(other.status, 0, other.text);
    assert.match(other.text, /a clean start: the records left under shop-app/, "another repository's keep mark proposes no keep");
    assert.notEqual(installId({ env }), 'abcdef12');
  } finally {
    done();
  }
});

// protects: #1982, a reinstall of an installation from before #674, with no install.json, starting clean after --keep-journal
test('#1982 an installation from before #674, its keep mark bound to the repository, is proposed keep and reads its records under no id', async () => {
  const { root, done } = scratch();
  try {
    const old = leftBehind(root, 'unmarked');
    fs.writeFileSync(path.join(root, ENV_FILE), 'RT_DEPLOYMENT=shop-app\n');
    markRemoved(root, 'shop-app', new Date('2026-12-04T10:00:00Z'), { repo: 'acme/Shop_App' });
    assert.deepEqual([installOf(root, 'shop-app').id, installOf(root, 'shop-app').repo, installOf(root, 'shop-app').keep], [null, 'acme/Shop_App', true]);
    const kept = await wizard(root);
    assert.equal(kept.status, 0, kept.text);
    assert.match(kept.text, /kept: this installation carries on with the records left under shop-app/);
    assert.equal(installId({ env: old.env }), null, 'its null id kept: the rows it wrote carry none');
    const read = new DatabaseSync(path.join(old.dir, 'journal.db'));
    try {
      const mine = renderTemplate(ofRepo(null, { install: null }), loadConfig({ env: old.env, root: null }));
      assert.deepEqual(read.prepare(`SELECT state FROM trains WHERE short_name = 'proof' AND ${mine}`).all().map((r) => r.state), ['arrived']);
    } finally {
      read.close();
    }
  } finally {
    done();
  }
});

// protects: #1979, a wizard that leaves RT_OWNERS unset where it can read who runs it, or writes the login over a kept line
test('#1979 the deployment step proposes the person gh is signed in as for RT_OWNERS, and keeps a line already written', async () => {
  const { root, done } = scratch();
  try {
    const signed = { ...NO_GCLOUD, gh: { signedIn: true, project: false } };
    const unread = await wizard(root, { machine: signed });
    assert.equal(unread.status, 0, unread.text);
    assert.equal(productOf(root).RT_OWNERS, undefined, 'gh names no one: nothing proposed');
    assert.match(unread.text, /whose go a train accepts: anyone, as before, until you name them here/);
    const notSignedIn = await wizard(root, { login: 'owner-k' });
    assert.equal(productOf(root).RT_OWNERS, undefined, notSignedIn.text);
    assert.ok(!notSignedIn.ran.some(([file]) => file === 'gh'), 'gh is not asked who it is when the machine step read it signed out');
    const proposed = await wizard(root, { machine: signed, login: 'Owner-K' });
    assert.equal(proposed.status, 0, proposed.text);
    assert.equal(productOf(root).RT_OWNERS, 'owner-k');
    assert.match(proposed.text, /whose go a train accepts: owner-k$/m);
    const answered = await wizard(root, { machine: signed, login: 'owner-k', answers: { 'deployment.RT_OWNERS': '@Owner-K, Bea' } });
    assert.equal(answered.status, 0, answered.text);
    assert.equal(productOf(root).RT_OWNERS, 'owner-k,bea');
    const kept = await wizard(root, { machine: signed, login: 'someone-else' });
    assert.equal(kept.status, 0, kept.text);
    assert.equal(productOf(root).RT_OWNERS, 'owner-k,bea', 'kept, never replaced by the login');
    const none = await wizard(root, { machine: signed, answers: { 'deployment.RT_OWNERS': 'none' } });
    assert.equal(none.status, 2, none.text);
    assert.equal(productOf(root).RT_OWNERS, 'owner-k,bea');
  } finally {
    done();
  }
});

// protects: [2158-c9d0fc] a second operator's fresh machine that copies the team's facts into its own file, or loses them, where the product file holds them
test("[2158-c9d0fc] a fresh machine of a deployment whose product file holds its project, dataset, board and to-do list reads them from there and writes none of them here; another answer is this machine's override", async () => {
  const { root, done } = scratch();
  try {
    const team = { RT_GCP_PROJECT: 'team-project-1', RT_DATASET: 'team_journal', RT_BOARD_NUMBER: '12', RT_TODO_LIST: 'git origin rt/todo TODO.md' };
    fs.writeFileSync(path.join(root, PRODUCT_FILE), Object.entries(team).map(([k, v]) => `${k}='${v}'\n`).join(''));
    const first = await wizard(root, { machine: GCLOUD });
    assert.equal(first.status, 0, first.text);
    assert.deepEqual(Object.keys(team).filter((k) => k in envOf(root)), [], first.text);
    assert.deepEqual(Object.fromEntries(Object.keys(team).map((k) => [k, productOf(root)[k]])), team, 'the product file keeps them as they were');
    const s = loadSettings({ env: {}, root, localDir: null, repoRoot: root, probes: { metadata: () => null, gcloud: () => null, gitRemote: () => null } });
    assert.deepEqual(Object.keys(team).map((k) => [s.get(k), s.resolve(k)?.level]), Object.values(team).map((v) => [v, 'project']));
    assert.match(first.text, /the records: Google Cloud, the project team-project-1, the BigQuery dataset team_journal;/);
    assert.match(first.text, /the team's facts, kept in rational-trains\.product\.conf for every operator: RT_GCP_PROJECT, RT_DATASET, RT_BOARD_NUMBER, RT_TODO_LIST; nothing written for them into rational-trains\.env/);
    assert.match(first.text, /✅ read back: shop-app, Google Cloud on/);
    const mine = await wizard(root, { machine: GCLOUD, answers: { 'deployment.RT_DATASET': 'my_journal' } });
    assert.equal(mine.status, 0, mine.text);
    assert.deepEqual([envOf(root).RT_DATASET, productOf(root).RT_DATASET], ['my_journal', 'team_journal'], "another answer is this machine's own line, the team's stays");
  } finally {
    done();
  }
});
