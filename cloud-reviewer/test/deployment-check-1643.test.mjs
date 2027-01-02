import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { BLOCKS } from '../../train/ambulance.mjs';
import { SIDE_LABELS } from '../../lib/boundary.mjs';
import { ANALYSIS_CLASSES } from '../../lib/seams/validate.mjs';
import { cronLine } from '../../train/dispatch-cron.mjs';
import { FIELDS as SIGNAL_FIELDS } from '../../train/signal.mjs';
import { FIELD_IDS, STATUS_ORDER } from '../../lib/board-names.mjs';
import { TRAIN_STATES } from '../../quality/journal.mjs';
import { TABLES } from '../../quality/journal-check.mjs';
import { BIGQUERY_READS } from '../../quality/check-views/queries.mjs';
import { FIELDS as CAR_FIELDS } from '../../quality/project-fields.mjs';
import { dispatcherPushVerdict, pushChannelVerdict } from '../../train/push-verdict.mjs';
import { analyserCommands } from '../../train/analysers.mjs';
import { FIELDS_QUERY } from '../../lib/code-host/github/board.mjs';
import { boardFieldsVerdict, BUILD_CONFIGS, checkDeployment, defaultIo, FIELD_TYPES, TOKEN_NO_ANSWER, TOKEN_UNSENDABLE, KEYED_VIEWS, labelCommands, labelsFor, main, MARK, missingLabels, SYSTEM_ISSUES, TOTAL_VIEWS, watchdogTimer } from '../../train/deployment.mjs';
import { nameVerdict, NO_BILLING_ROWS } from '../../lib/config.mjs';
import { BILLING_VIEWS } from '../../quality/billing.mjs';
import { installWatchdog, WATCHDOG_FILES, watchdogPlaces } from '../../train/machine.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { named, stateDir } from '../../lib/files.mjs';
import { cronLine as pullLine, RECORD } from '../../train/journal-pull-schedule.mjs';

const PULLED = 'example-project.example_dataset';
const SCRIPT = path.join(systemRoot(), 'train', 'journal-pull-schedule.mjs');
import { MACHINE_NAMES, OLD_MACHINE_NAMES } from '../../lib/settings.mjs';

const root = productRoot();
const D = 'rational-delivery';
const BOARD = 'PVT_kwHOfirstdeployment2';
const OWNER = 'example-owner';
const REPO = `${OWNER}/example-repo`;
const SECRET_VALUE = 'stand-in-reviewer-token-0123456789';
const TOPIC = 'stand-in-topic-0123456789';
const PRODUCT = ['RT_APP_DIR=app', 'RT_QA_DIR=qa', 'RT_FLAG_REGISTRY=app/flags.js', 'RT_PRODUCTION_URL=https://app.example.com/ page', 'RT_PREVIEW_PROJECT=example-app', 'RT_CAR_REVIEWERS=sonnet,gemini', 'RT_CLOSEOUT_REVIEWERS=claude,codex', 'RT_VERSION_LINE=1.0', ''].join('\n');
const FULL_ENV = (deployment) => [...(deployment ? [`RT_DEPLOYMENT=${deployment}`] : []), `RT_REPO_OWNER=${OWNER}`, 'RT_REPO_NAME=example-repo', 'RT_BOARD_NUMBER=7', 'RT_GCP_PROJECT=example-project', 'RT_DATASET=example_dataset', 'RT_GCP_ACCOUNT=claude-agent@example-project.iam.gserviceaccount.com', ''].join('\n');

const FULL_FIELDS = [
  { id: 'f-status', name: 'Status', dataType: 'SINGLE_SELECT', options: STATUS_ORDER.map((name) => ({ name })) },
  { id: 'f-state', name: 'Train state', dataType: 'SINGLE_SELECT', options: TRAIN_STATES.map((name) => ({ name })) },
  ...[...new Set(['Train', 'Car #', ...Object.keys(CAR_FIELDS)])].map((name, i) => ({ id: `f-${i}`, name, dataType: FIELD_TYPES[name] })),
];
/** GitHub's GraphQL answer to FIELDS_QUERY for these fields. @param {any[]} fields */
const graphqlOf = (fields) => JSON.stringify({ data: { repositoryOwner: { projectV2: { fields: { nodes: fields } } } } });

const dispatcherOf = (dir, deployment, names = MACHINE_NAMES) => path.join(dir, deployment ? `${names.dispatcher}-${deployment}` : names.dispatcher);

/**
 * A scratch checkout and home, with what a complete deployment has on the machine, and stand-ins for every reader.
 * `names` OLD_MACHINE_NAMES: a machine a copy from before #494 installed, its dispatcher worktree on that copy.
 * @param {{ deployment?: string | null, env?: string | null, product?: string | null, lockfile?: boolean, keyed?: string[], runs?: number, secret?: boolean, status?: number, crontab?: string | null, labels?: string[], milestones?: number, boardId?: string, fields?: any[], builds?: boolean, machine?: boolean, repositories?: string[], names?: typeof MACHINE_NAMES, codexSandbox?: () => any }} [o]
 */
function deploymentOf(o = {}) {
  const deployment = o.deployment ?? null;
  const names = o.names ?? MACHINE_NAMES;
  const older = (/** @type {string} */ text) => text.replaceAll(MACHINE_NAMES.watchdog, names.watchdog).replaceAll(`/${MACHINE_NAMES.dir}/`, `/${names.dir}/`);
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'deployment-1643-')));
  const checkout = path.join(dir, 'checkout');
  const home = path.join(dir, 'home');
  const code = path.join(dir, 'code');
  fs.mkdirSync(path.join(checkout, '.git'), { recursive: true });
  const env = o.env === undefined ? FULL_ENV(deployment) : o.env;
  if (env != null) fs.writeFileSync(path.join(checkout, 'rational-trains.env'), env);
  const product = o.product === undefined ? PRODUCT : o.product;
  if (product != null) fs.writeFileSync(path.join(checkout, 'rational-trains.product.conf'), product);
  if (o.lockfile !== false) fs.writeFileSync(path.join(checkout, 'package-lock.json'), '{}\n');
  fs.mkdirSync(path.join(home, '.config', names.dir), { recursive: true });
  fs.writeFileSync(path.join(home, '.config', names.dir, 'notify.env'), `NTFY_TOPIC=${TOPIC}\n`);
  if (o.machine !== false) {
    const wants = path.join(home, '.config', 'systemd', 'user', 'timers.target.wants');
    fs.mkdirSync(wants, { recursive: true });
    fs.writeFileSync(path.join(wants, watchdogTimer(deployment, names)), '');
    const train = path.join(dispatcherOf(dir, deployment, names), systemPrefix(), 'train');
    const units = watchdogPlaces({ home, deployment }).units.map((u) => path.join('systemd', u));
    for (const f of [...WATCHDOG_FILES.map((w) => w.name), ...units]) {
      fs.mkdirSync(path.dirname(path.join(train, older(f))), { recursive: true });
      fs.writeFileSync(path.join(train, older(f)), older(fs.readFileSync(path.join(systemRoot(), 'train', f), 'utf8')), { mode: 0o755 });
    }
    assert.ok(installWatchdog({ from: path.dirname(train), home, deployment, names, platform: 'linux', run: () => ({ status: 0, stdout: '', stderr: '', error: null }) }).ok);
    fs.writeFileSync(path.join(home, '.config', names.dir, deployment ? `dispatch-${deployment}.env` : 'dispatch.env'), `WATCHDOG_NOTIFY_CMD=~/.local/lib/${names.dir}/${deployment ? `${deployment}/` : ''}notify.sh\n`);
    fs.mkdirSync(path.join(home, '.claude'));
    fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), '{}');
    fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ projects: { [home]: { hasTrustDialogAccepted: true } } }));
  }
  fs.mkdirSync(path.join(code, systemPrefix(), 'ci'), { recursive: true });
  for (const f of BUILD_CONFIGS) fs.writeFileSync(path.join(code, systemPrefix(), 'ci', f), o.builds ? 'env:\n  - RT_DEPLOYMENT=$_RT_DEPLOYMENT\n' : 'env:\n  - RT_GCP_PROJECT=$_RT_GCP_PROJECT\n');

  /** @type {string[][]} */
  const ghCalls = [];
  /** @type {string[][]} */
  const runCalls = [];
  /** @type {string[]} */
  const queries = [];
  const current = cronLine({ worktree: dispatcherOf(dir, deployment, names), cronLog: path.join(home, '.claude', 'logs', deployment ? `dispatcher-${deployment}.cron.log` : 'dispatcher.cron.log'), deployment });
  const crontab = o.crontab === undefined ? `${current}\n` : typeof o.crontab === 'function' ? o.crontab(current) : o.crontab;
  const io = {
    env: { HOME: home },
    root: checkout,
    home,
    codeRoot: code,
    probes: { metadata: () => null, gcloud: () => null, gitRemote: () => null },
    logins: { gh: () => '`gh auth status`', gcloud: () => '`gcloud auth list`' },
    /** @param {string[]} args */
    gh: (args) => {
      ghCalls.push(args);
      if (args[0] === 'api' && args[1] === `repos/${REPO}`) return JSON.stringify({ owner: { login: OWNER, type: 'User' }, name: REPO.split('/')[1], html_url: `https://github.com/${REPO}`, visibility: 'private' });
      if (args[0] === 'api' && args[2]?.startsWith(`repos/${REPO}/milestones?`)) return '{"title":"Phase 1","dueOn":null}\n'.repeat(o.milestones ?? 1);
      if (args[0] === 'project' && args[1] === 'view') return `${o.boardId ?? BOARD}\n`;
      if (args[0] === 'api' && args[1] === 'graphql' && args.includes(`query=${FIELDS_QUERY}`)) return graphqlOf(o.fields ?? FULL_FIELDS);
      if (args[0] === 'label' && args[1] === 'list') return JSON.stringify((o.labels ?? labelsFor().map((l) => l.name)).map((name) => ({ name })));
      throw new Error(`gh: unexpected ${args.join(' ')}`);
    },
    /** @param {string} file @param {string[]} args */
    run: (file, args) => {
      runCalls.push([file, ...args]);
      if (file === 'git' && args[2] === 'show') return fs.readFileSync(path.join(args[1], args[3].replace('origin/main:', '')), 'utf8');
      if (file === 'git' && args[2] === 'status') return '';
      if (file === 'git') return `https://github.com/${REPO}.git\n`;
      if (file === 'crontab') return crontab;
      if (file === 'gcloud' && args.slice(0, 3).join(' ') === 'run jobs describe') return 'gemini-reviewer\n';
      if (file === 'gcloud' && args.slice(0, 3).join(' ') === 'artifacts repositories describe') {
        const location = args[args.indexOf('--location') + 1];
        return (!o.repositories || o.repositories.includes(location)) && args[3] === 'rt-tools' ? `projects/example-project/locations/${location}/repositories/${args[3]}\n` : null;
      }
      if (file === 'codex') return o.codex === undefined ? 'codex-cli 0.166.0\n' : o.codex;
      if (file === 'sh') return o.night === undefined ? `${process.execPath}\n` : o.night;
      if (path.isAbsolute(file)) {
        try {
          return execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
        } catch {
          return null;
        }
      }
      return null;
    },
    /** @param {string} sql */
    query: async (sql) => {
      queries.push(sql);
      if (sql.includes('INFORMATION_SCHEMA.COLUMNS')) return (o.keyed ?? [...TABLES, ...KEYED_VIEWS]).map((table_name) => ({ table_name, repo: '1' }));
      if (sql.includes('.gemini_runs`')) return [{ n: o.runs ?? 0 }];
      if (sql.includes('INFORMATION_SCHEMA.TABLES')) return o.billed && sql.includes(`.${o.billed.split('.')[1]}.INFORMATION_SCHEMA.TABLES`) ? [{ table_name: o.billed.split('.')[2] }] : [];
      if (sql.includes('INFORMATION_SCHEMA.VIEWS')) return BILLING_VIEWS.map((table_name) => ({ table_name, view_definition: `SELECT * FROM ${o.billed ? `\`${o.billed}\`` : NO_BILLING_ROWS}` }));
      throw new Error(`query: unexpected ${sql.slice(0, 80)}`);
    },
    secret: () => {
      if (typeof o.secret === 'string') return o.secret;
      if (o.secret === false) throw Object.assign(new Error('Command failed: gcloud secrets versions access latest --project example-project'), { stderr: 'ERROR: PERMISSION_DENIED on project example-project\n' });
      return SECRET_VALUE;
    },
    httpStatus: o.httpStatus ?? (async () => o.status ?? 200),
    token: () => 'stand-in-gcloud-token-0123456789',
    permissions: async (_project, wanted) => wanted,
    codexSandbox: o.codexSandbox ?? (() => ({ state: 'ok', version: '0.166.0', checkedAt: '2026-12-05T10:00:00.000Z', cached: true })),
  };
  return { io, dir, home, ghCalls, runCalls, queries };
}

/** The mark of the line whose item label starts with `label`. @param {string[]} lines @param {string} label */
const markOf = (lines, label) => {
  const line = lines.find((l) => l.trimStart().slice(2).trimStart().startsWith(label));
  assert.ok(line, `no line for ${label}:\n${lines.join('\n')}`);
  return { mark: line.trim().slice(0, 1), line };
};

/** The journal's pull laid in `home`, its record and its crontab line beside the dispatcher's. @param {any} io @param {string} home */
function withPull(io, home) {
  fs.mkdirSync(stateDir(home, null), { recursive: true });
  fs.writeFileSync(path.join(stateDir(home, null), RECORD), JSON.stringify({ dataset: PULLED, repo: null, first: true, source: PULLED, script: SCRIPT, node: process.execPath }));
  const line = pullLine(home, { key: PULLED, script: SCRIPT, node: process.execPath, every: 5 });
  const run = io.run;
  io.run = (/** @type {string} */ file, /** @type {string[]} */ args) => (file === 'crontab' ? `${run(file, args)}${line}\n` : run(file, args));
}

const BILLED = 'example-project.cost_export.gcp_billing_export_v1_0A';
const VALUES = [REPO, 'example-project', 'example_dataset', SECRET_VALUE, TOPIC, 'app.example.com', 'example-app'];
const BOARD_ITEMS = ["the board, Train Guard's", "the board's fields", "the dispatcher's board is this one"];
const CLOUD_ITEMS = ['gcloud logged in', "the journal's tables carry repo", 'the views key by repository', "the runner's Docker repository", 'the Gemini job', "the Gemini reviewer's token", 'the cloud builds carry RT_DEPLOYMENT'];
const JOURNAL_OPENS = 'the journal opens (SQLite, on this Node)';
const BLANK_PRODUCT = fs.readFileSync(path.join(systemRoot(), 'ci/test/fixtures/blank-product/rational-trains.product.conf'), 'utf8');

test('a complete first deployment: every item ✅ but the SQLite journal, exit 0, no value printed', async () => {
  const { io, home } = deploymentOf({ builds: true, billed: BILLED, product: `${PRODUCT}RT_PRODUCT_LABEL=${SIDE_LABELS.product}\nRT_SYSTEM_NAME=Example Trains\nRT_AUTOPILOT_DECIDED=full 2026-12-01\nRT_TEST_ONE=none\nRT_BILLING_EXPORT=${BILLED}\nRT_ANALYSIS_CLASSES=classes.json\nRT_FORMAT_CHECK=cmd:true\n` });
  fs.writeFileSync(path.join(String(io.root), 'classes.json'), JSON.stringify(Object.fromEntries(ANALYSIS_CLASSES.map((c) => [c.id, { inapplicable: 'a made-up checkout holds no code' }]))));
  withPull(io, home);
  const { lines, status, verdicts } = await checkDeployment(io);
  assert.equal(status, 0, lines.join('\n'));
  assert.match(lines.join('\n'), /✅ the billing export's views \(v_costs, v_gemini_reconcile\): the cost views read RT_BILLING_EXPORT's table$/m);
  assert.deepEqual(
    verdicts.filter((v) => v.ok !== true).map((v) => v.label),
    ["the factory's own account", JOURNAL_OPENS, "this machine's analysers", `the session hook (the primary checkout follows main, ${SYSTEM_ISSUES}#428)`],
    lines.join('\n'),
  );
  assert.match(lines[0], /the first deployment \(RT_DEPLOYMENT unset\)/);
  assert.match(lines.at(-1) ?? '', new RegExp(`^${verdicts.length - 4} ${MARK.ok}, 0 ${MARK.bad}, 4 ${MARK.notMine}`));
  for (const v of VALUES) assert.ok(!lines.join('\n').includes(v), `printed ${v}`);
});

// protects: #2681 the first deployment's billing views judged by the second's RT_BILLING_EXPORT, or a missing one passed as kept
test("#2681 another deployment's billing views are its own, whatever this one's RT_BILLING_EXPORT; a missing one is still this check's ❌, and its own views are held to its setting", async () => {
  const verdictOf = async (/** @type {string[]} */ identity, views = BILLING_VIEWS) => {
    const { io } = deploymentOf({ billed: BILLED, product: `${PRODUCT}RT_BILLING_EXPORT=none\n` });
    const query = io.query;
    io.query = async (sql) => (sql.includes('.journal_identity`') ? identity.map((value) => ({ value })) : (await query(sql)).filter((/** @type {any} */ r) => !BILLING_VIEWS.includes(r.table_name) || views.includes(r.table_name)));
    return markOf((await checkDeployment(io)).lines, "the billing export's views");
  };
  const others = await verdictOf(['example-owner/first-product']);
  assert.equal(others.mark, '➖', others.line);
  assert.match(others.line, /kept as they are, example-owner\/first-product's, this journal's first deployment, .*bash rational-trains\/quality\/setup\.sh --views in its checkout; they read that deployment's RT_BILLING_EXPORT, not this one's$/);
  const missing = await verdictOf(['example-owner/first-product'], ['v_costs']);
  assert.match(missing.line, /❌ .*: v_gemini_reconcile not made: bash \S*quality\/setup\.sh --views$/);
  for (const identity of [[REPO], []]) assert.match((await verdictOf(identity)).line, /❌ .*not made as RT_BILLING_EXPORT says/, String(identity));
});

// protects: #1415 a check that hides where the trains' name comes from, or says nothing where no file names it
test("#1415 the name the trains go by: the product file's, a machine's own over it, a warning where nothing names it", () => {
  const at = (level) => ({ sourceOf: () => (level ? { level, file: level === 'env' ? null : `/p/${level}`, line: level === 'env' ? null : 1, text: '' } : null) });
  assert.deepEqual([nameVerdict(at('project')), nameVerdict(at('local')), nameVerdict(at('env'))].map((v) => [v.ok, v.warn ?? false, v.note]), [
    [true, false, "the product's, from its product file"],
    [true, false, "this machine's own (its local files), over the product file's"],
    [true, false, "this machine's own (the environment), over the product file's"],
  ]);
  const none = nameVerdict(at(null));
  assert.deepEqual([none.ok, none.warn], [true, true]);
  assert.match(String(none.note), /^neither the product file nor this machine names it: the deployment's name stands in, else the repository's; add the line RT_SYSTEM_NAME=… to rational-trains\.product\.conf$/);
});

// protects: a lockfile-free product's update stopping at its trial, before a PR, never at the queue after it (#663)
test("#663 the product's install: the runner's verdict, ❌ for no lockfile, both, or a command; ✅ for one lockfile or none", async () => {
  const INSTALL = "the product's install (RT_INSTALL_COMMAND)";
  const cases = [
    { lockfile: false, mark: MARK.bad, note: /root has no product adapter: .*Set RT_INSTALL_COMMAND in rational-trains\.product\.conf \(or none: the product installs nothing\); node \S*train\/setup\/wizard\.mjs --only product asks it$/ },
    { lockfile: false, extra: 'pnpm-lock.yaml', mark: MARK.ok, note: /unset: by the root's lockfile \(pnpm\)$/ },
    { extra: 'pnpm-lock.yaml', mark: MARK.bad, note: /both pnpm-lock\.yaml and package-lock\.json: .*Remove the one the product does not use$/ },
    { install: 'make deps', mark: MARK.bad, note: /RT_INSTALL_COMMAND is "make deps", .*#457\)$/ },
    { lockfile: false, install: 'none', mark: MARK.ok, note: /none: the product installs nothing$/ },
  ];
  for (const c of cases) {
    const { io } = deploymentOf({ lockfile: c.lockfile, product: `${PRODUCT}${c.install ? `RT_INSTALL_COMMAND=${c.install}\n` : ''}` });
    if (c.extra) fs.writeFileSync(path.join(io.root, c.extra), '');
    const { lines } = await checkDeployment(io);
    const { mark, line } = markOf(lines, INSTALL);
    assert.equal(mark, c.mark, line);
    assert.match(line, c.note);
  }
});

test("L8 the product's install: an image profile the runner's tag refuses reads ❌, one it takes ✅", async () => {
  // protects: a deployment check that reads ✅ for an image profile every test run then refuses (#457, #1315)
  const INSTALL = "the product's install (RT_INSTALL_COMMAND)";
  const cases = [
    { conf: 'RT_RUNNER_DOCKERFILE=runner.Dockerfile\n', mark: MARK.bad, note: /RT_RUNNER_DOCKERFILE is runner\.Dockerfile, and RT_INSTALL_COMMAND is unset/ },
    { conf: 'RT_INSTALL_INPUTS=pyproject.toml\n', mark: MARK.bad, note: /RT_INSTALL_INPUTS is "pyproject\.toml", and RT_INSTALL_COMMAND is unset/ },
    { conf: 'RT_INSTALL_COMMAND=uv sync\nRT_INSTALL_INPUTS=uv.lock\n', mark: MARK.bad, note: /RT_INSTALL_INPUTS names uv\.lock, which is not a file of the repository/ },
    { conf: 'RT_RUNNER_DOCKERFILE=runner.Dockerfile\nRT_INSTALL_COMMAND=uv sync\nRT_INSTALL_INPUTS=pyproject.toml\n', mark: MARK.ok, note: /uv sync, the runner image's install over pyproject\.toml/, tracked: true },
  ];
  for (const c of cases) {
    const { io } = deploymentOf({ product: `${PRODUCT}${c.conf}` });
    for (const f of ['runner.Dockerfile', 'pyproject.toml']) fs.writeFileSync(path.join(io.root, f), f === 'pyproject.toml' ? '[project]\nname = "x"\n' : 'FROM python:3.12-slim\n');
    if (c.tracked) {
      fs.rmSync(path.join(io.root, '.git'), { recursive: true });
      execFileSync('git', ['init', '-q'], { cwd: io.root });
      execFileSync('git', ['add', 'pyproject.toml'], { cwd: io.root });
    }
    const { lines } = await checkDeployment(io);
    const { mark, line } = markOf(lines, INSTALL);
    assert.equal(mark, c.mark, line);
    assert.match(line, c.note);
  }
});

// protects: an update's trial runs the new check on a machine its copy installed under the old names, and a ❌ there stops it (#494)
test('#494 a machine an older copy installed: every item ✅ under the old names, each saying the step that renames it', async () => {
  for (const deployment of [null, D]) {
    const { io } = deploymentOf({ deployment, builds: true, names: OLD_MACHINE_NAMES, boardId: deployment ? 'PVT_another_board' : undefined });
    const { lines, status } = await checkDeployment(io);
    assert.equal(status, 0, lines.join('\n'));
    assert.match(markOf(lines, "the dispatcher's worktree").line, new RegExp(`✅ the dispatcher's worktree: under its old name, ${named(OLD_MACHINE_NAMES.dispatcher, deployment)}: .*dispatch\\.sh --install, in manual mode, makes ${named(MACHINE_NAMES.dispatcher, deployment)}`));
    assert.match(markOf(lines, "the watchdog's timer, enabled").line, new RegExp(`✅ .*under its old name, ${watchdogTimer(deployment && 'RT_DEPLOYMENT', OLD_MACHINE_NAMES).replace('.', '\\.')}: the update's machine step`));
    for (const label of ["the watchdog's installed copies", 'the push channel (NTFY_TOPIC)', "the dispatcher's push channel (WATCHDOG_NOTIFY_CMD)", "the dispatcher's crontab line"]) assert.equal(markOf(lines, label).mark, MARK.ok, label);
  }
});

test("the first deployment: a second deployment's preconditions are ➖, not ❌", async () => {
  const { io } = deploymentOf({ keyed: [], runs: 3 });
  const { lines, status } = await checkDeployment(io);
  assert.equal(status, 0, lines.join('\n'));
  assert.equal(markOf(lines, "the journal's tables carry repo").mark, MARK.notMine);
  assert.match(markOf(lines, "the journal's tables carry repo").line, new RegExp(`not yet on ${TABLES.length} of ${TABLES.length} tables: .*setup\\.sh --tables`));
  assert.equal(markOf(lines, 'the views key by repository').mark, MARK.notMine);
  assert.match(markOf(lines, 'the views key by repository').line, /setup\.sh --views, which a named deployment runs while no table of its dataset holds a row with no repo/);
  assert.equal(markOf(lines, 'the cloud builds carry RT_DEPLOYMENT').mark, MARK.notMine);
  assert.match(markOf(lines, 'the cloud builds carry RT_DEPLOYMENT').line, /the readers count every deployment's rows for a number; the first deployment's rows carry no repo/);
});

test('a draft named deployment: every missing item named, exit 1', async () => {
  const { io, ghCalls, queries } = deploymentOf({ deployment: D, env: `RT_DEPLOYMENT=${D}\nRT_REPO_OWNER=${OWNER}\nRT_REPO_NAME=example-repo\n`, product: null, crontab: '', labels: [], milestones: 0, machine: false });
  const { lines, status } = await checkDeployment(io);
  assert.equal(status, 1);
  assert.match(lines[0], /a named deployment \(RT_DEPLOYMENT set\)/);
  const expectBad = {
    'the Google Cloud project and the journal': /not set/,
    'rational-trains.product.conf': /RT_APP_DIR/,
    'where a release is served': /first deployment's production address/,
    'the Pages project of its previews': /first deployment's Pages project/,
    'the version line (RT_VERSION_LINE)': /add RT_VERSION_LINE=<major>\.<phase> to rational-trains\.product\.conf/,
    'the labels the tools file': new RegExp(`missing: ${labelsFor().map((l) => l.name).join(', ')}`),
    'an open milestone': /none open/,
    "the journal's tables carry repo": /needs RT_GCP_PROJECT and RT_DATASET first/,
    'the views key by repository': /needs RT_GCP_PROJECT and RT_DATASET first/,
    "the dispatcher's crontab line": /not installed/,
    "the dispatcher's worktree": /not made/,
    "the watchdog's timer, enabled": /not enabled/,
    "the watchdog's installed copies": /no dispatcher worktree to compare them with/,
    'the cloud builds carry RT_DEPLOYMENT': /build rows would go in as the first deployment's/,
  };
  for (const [label, why] of Object.entries(expectBad)) {
    const { mark, line } = markOf(lines, label);
    assert.equal(mark, MARK.bad, line);
    assert.match(line, why);
  }
  for (const label of ['its rational-trains.env', "the deployment's name", 'the repository (RT_REPO_OWNER', 'gh logged in', 'the repository can be read', 'gcloud logged in']) assert.equal(markOf(lines, label).mark, MARK.ok, label);
  assert.match(markOf(lines, "Train Guard's board").line, new RegExp(`^ {2}${MARK.ok} Train Guard's board \\(RT_BOARD_NUMBER\\): none or unset: no board; Train Guard's facts are read from the journal$`));
  for (const label of ["the Gemini reviewer's token", 'the Gemini job', 'the push channel', "the dispatcher's push channel", ...BOARD_ITEMS]) assert.equal(markOf(lines, label).mark, MARK.notMine, label);
  assert.ok(!ghCalls.some((a) => a[0] === 'project' || a[1] === 'graphql'), 'no board read without its number');
  assert.equal(queries.length, 0, 'no journal read without its project');
});

test('#1924 the version line: ❌ with the line to add for any deployment without it', async () => {
  const without = PRODUCT.replace('RT_VERSION_LINE=1.0\n', '');
  for (const deployment of [null, D]) {
    const { io } = deploymentOf({ deployment, builds: true, boardId: deployment ? 'PVT_another_board' : undefined, product: without });
    const { lines, status } = await checkDeployment(io);
    const item = markOf(lines, 'the version line (RT_VERSION_LINE)');
    assert.equal(item.mark, MARK.bad, item.line);
    assert.match(item.line, /not given, and no version is worked out without it: add RT_VERSION_LINE=<major>\.<phase> to rational-trains\.product\.conf/);
    assert.equal(status, 1);
    assert.deepEqual(lines.filter((l) => l.startsWith(`  ${MARK.bad}`)).length, 1, lines.join('\n'));
  }
  const fromEnv = deploymentOf({ product: without });
  fromEnv.io.env = { ...fromEnv.io.env, RT_VERSION_LINE: '1.0', RT_PRODUCT_FACTS: 'off' };
  assert.equal(markOf((await checkDeployment(fromEnv.io)).lines, 'the version line (RT_VERSION_LINE)').mark, MARK.ok);
});

test('a complete named deployment: the repo key, the builds and the board id each decide their own line', async () => {
  const gaps = await checkDeployment(deploymentOf({ deployment: D, keyed: [], boardId: 'PVT_another_board' }).io);
  assert.equal(gaps.status, 1);
  assert.equal(markOf(gaps.lines, "the journal's tables carry repo").mark, MARK.bad);
  assert.equal(markOf(gaps.lines, 'the views key by repository').mark, MARK.bad);
  assert.match(markOf(gaps.lines, 'the views key by repository').line, /a named deployment runs while no table of its dataset holds a row with no repo \(omicron-soft\/rational-trains#201\)/);
  assert.equal(markOf(gaps.lines, 'the cloud builds carry RT_DEPLOYMENT').mark, MARK.bad);
  const own = markOf(gaps.lines, "the dispatcher's board is this one");
  assert.equal(own.mark, MARK.ok, own.line);
  assert.match(own.line, /its own board, found by RT_BOARD_NUMBER$/);
  assert.equal(markOf(gaps.lines, "the watchdog's timer, enabled").mark, MARK.ok, 'its own instance');
  assert.equal(markOf((await checkDeployment(deploymentOf({}).io)).lines, "the dispatcher's board is this one").mark, MARK.ok);
  const first = markOf((await checkDeployment(deploymentOf({ boardId: 'PVT_another_board' }).io)).lines, "the dispatcher's board is this one");
  assert.equal(first.mark, MARK.ok, `#470: the first deployment's board is its RT_BOARD_NUMBER's too, no pinned id: ${first.line}`);
  const odd = markOf((await checkDeployment(deploymentOf({ boardId: 'not-a-board' }).io)).lines, "the dispatcher's board is this one");
  assert.equal(odd.mark, MARK.bad, odd.line);

  const done = await checkDeployment(deploymentOf({ deployment: D, builds: true, boardId: 'PVT_another_board' }).io);
  assert.deepEqual(
    done.lines.filter((l) => l.startsWith(`  ${MARK.bad}`)),
    [],
  );
  assert.equal(done.status, 0);
});

// protects: [2414-ed0e8b] the activation's candidate, checked before its machine step, reads a table its installer makes as that step's work
test('[2414-ed0e8b] the activation candidate: a table the release installer makes is ➖, the installed checkout still ❌', async () => {
  const keyed = [...TABLES, ...KEYED_VIEWS].filter((t) => t !== 'finding_actions');
  const placed = deploymentOf({ deployment: D, keyed });
  const candidate = path.join(stateDir(placed.home, D), 'candidate');
  fs.mkdirSync(path.dirname(candidate), { recursive: true });
  fs.cpSync(placed.io.root, candidate, { recursive: true });
  const installed = markOf((await checkDeployment(placed.io)).lines, "the journal's tables carry repo");
  assert.equal(installed.mark, MARK.bad, installed.line);
  const ahead = markOf((await checkDeployment({ ...placed.io, root: candidate })).lines, "the journal's tables carry repo");
  assert.equal(ahead.mark, MARK.notMine, ahead.line);
  assert.match(ahead.line, /not yet on 1 of \d+ tables: finding_actions not made yet: the activation's machine step makes it \(quality\/journal-install\.mjs --tables\)/);
});

test("the reviewer's token: by GitHub's answer, else by the journal's runs, never a value", async () => {
  assert.equal(markOf((await checkDeployment(deploymentOf({ status: 404 }).io)).lines, "the Gemini reviewer's token").mark, MARK.bad);
  const seen = await checkDeployment(deploymentOf({ secret: false, runs: 12 }).io);
  const ok = markOf(seen.lines, "the Gemini reviewer's token");
  assert.equal(ok.mark, MARK.ok);
  assert.match(ok.line, /not readable by this account \(ERROR: PERMISSION_DENIED on project RT_GCP_PROJECT\).*12 time\(s\)/);
  const none = markOf((await checkDeployment(deploymentOf({ secret: false, runs: 0 }).io)).lines, "the Gemini reviewer's token");
  assert.equal(none.mark, MARK.bad);
  assert.match(none.line, /a GitHub setting the owner grants$/);
});

// protects: a product's posted check linking a system decision to the product's own issue of that number
test("#657 the check's lines cite the system's issues with its repository, never a bare #N", async () => {
  const states = [{ builds: true }, { keyed: [], runs: 3 }, { secret: false, runs: 0 }, { deployment: D, keyed: [], boardId: 'PVT_another_board' }, { deployment: D, product: BLANK_PRODUCT, crontab: null, machine: false }];
  const lines = (await Promise.all(states.map(async (o) => (await checkDeployment(deploymentOf(o).io)).lines))).flat();
  const bare = lines.filter((l) => /(?<![\w&/#.-])#\d+\b/.test(l));
  assert.deepEqual(bare, []);
  for (const n of [201, 428, 432, 592]) assert.ok(lines.some((l) => l.includes(`${SYSTEM_ISSUES}#${n}`)), `${SYSTEM_ISSUES}#${n}`);
});

// protects: a new installation's check is free of Gemini ❌s, and one that lists Gemini is still checked (#185)
// protects: another release's watchdog over this deployment's reading ✅ because its files exist
test("#396 the watchdog's installed copies: each file that differs from the dispatcher worktree's, with that worktree's command", async () => {
  for (const deployment of [null, D]) {
    const { io, dir, home } = deploymentOf({ deployment, builds: true, boardId: deployment ? 'PVT_another_board' : undefined });
    const p = watchdogPlaces({ home, deployment });
    const fix = `node ${path.join(dispatcherOf(dir, deployment), systemPrefix(), 'train', 'machine.mjs')} --watchdog`;
    const item = async () => markOf((await checkDeployment(io)).lines, "the watchdog's installed copies");
    assert.equal((await item()).mark, MARK.ok, (await item()).line);
    fs.appendFileSync(path.join(p.dir, 'watchdog.mjs'), '// another release\n');
    fs.writeFileSync(path.join(p.unitDir, p.units[1]), '[Timer]\nOnUnitActiveSec=1h\n');
    fs.rmSync(path.join(p.dir, 'notify.sh'));
    const { mark, line } = await item();
    assert.equal(mark, MARK.bad, line);
    assert.ok(line.endsWith(`: missing: notify.sh; not the dispatcher worktree's: watchdog.mjs, ${p.units[1]}: ${fix}`), line);
  }
});

// protects: #1098 a check run on a HOME the ticks never run on (a rehearsal's profile) reading their items there, and not where cron runs them
test("#1098 --ticks-home: the jobs' commands, the crontab line, the timer, its copies, the login and the conductors' trust read where cron runs the ticks", async () => {
  const TICKS = [`the commands the scheduled jobs find`, "the dispatcher's crontab line", "the watchdog's timer, enabled", "the watchdog's installed copies", 'the Claude login', "the conductors' folder"];
  const { io, home, runCalls } = deploymentOf({ deployment: D, builds: true, boardId: 'PVT_another_board' });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'profile-1098-'));
  const marks = async (/** @type {any} */ on) => {
    const { lines } = await checkDeployment(on);
    return TICKS.map((label) => markOf(lines, label).mark);
  };
  const own = await marks(io);
  assert.deepEqual(own, TICKS.map(() => MARK.ok));
  const elsewhere = { ...io, home: profile, env: { ...io.env, HOME: profile } };
  assert.ok((await marks(elsewhere)).slice(1).every((m) => m !== MARK.ok), 'the profile holds none of them');
  runCalls.length = 0;
  assert.deepEqual(await marks({ ...elsewhere, ticksHome: home }), own);
  assert.ok(runCalls.some((c) => c[0] === 'sh' && String(c[4]).startsWith(`${home}/.local/bin:`)), "the jobs' PATH is the ticks' HOME's");
});

// protects: #1147 --ticks-home reading the claude command, the accounts and the push with the profile's settings, not those cron loads on the ticks' HOME
test("#1147 --ticks-home: the claude command, the login's accounts and both push items by the settings on the ticks' HOME", async () => {
  const { io, home, runCalls } = deploymentOf({ deployment: D, builds: true, boardId: 'PVT_another_board' });
  const local = (/** @type {string} */ h) => path.join(h, '.config', MACHINE_NAMES.dir, `dispatch-${D}.env`);
  fs.appendFileSync(local(home), 'DISPATCH_CLAUDE=/opt/ticks-claude/claude\nRT_CLAUDE_ACCOUNTS=main=~/.claude,family=~/.claude-family\n');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'profile-1147-'));
  fs.mkdirSync(path.dirname(local(profile)), { recursive: true });
  fs.writeFileSync(local(profile), 'WATCHDOG_NOTIFY_CMD=\n');
  const { lines } = await checkDeployment({ ...io, home: profile, env: { ...io.env, HOME: profile }, ticksHome: home });
  assert.match(markOf(lines, 'the Claude login').line, /^ {2}❌ the Claude login: family: no \.credentials\.json in its folder/);
  assert.ok(runCalls.some((c) => c[0] === 'sh' && c[5] === '/opt/ticks-claude/claude'), "the dispatcher's claude command, as the ticks' HOME names it");
  for (const label of ['the push channel (NTFY_TOPIC)', "the dispatcher's push channel"]) assert.equal(markOf(lines, label).mark, MARK.ok, label);
  const alone = await checkDeployment({ ...io, home: profile, env: { ...io.env, HOME: profile } });
  for (const label of ['the push channel (NTFY_TOPIC)', "the dispatcher's push channel"]) assert.equal(markOf(alone.lines, label).mark, MARK.notMine, `${label}, the profile's own no`);
});

// protects: a path built from the deployment's name printed masked, which no one can open (#559)
test('#559 a path the system builds is printed whole; the settings stay masked in prose', async () => {
  const { io, dir } = deploymentOf({ deployment: D, builds: true, boardId: 'PVT_another_board' });
  const p = watchdogPlaces({ home: io.home, deployment: D });
  fs.rmSync(path.join(p.dir, 'notify.sh'));
  const { lines } = await checkDeployment(io);
  const { line } = markOf(lines, "the watchdog's installed copies");
  assert.ok(line.includes(path.join(dispatcherOf(dir, D), systemPrefix())), line);
  assert.ok(!lines.some((l) => l.includes('/RT_DEPLOYMENT') || l.includes('-RT_DEPLOYMENT')), lines.join('\n'));
});

// protects: an analyser's install command printed with the deployment's name masked inside its $HOME path (#822 C14), and the check's item a wall of commands (#1105)
test("#822 C14 #1105 the analysers item is one line naming analysers.mjs, which prints each command whole under a deployment named as its folder", async () => {
  const deployment = 'rational-trains';
  const env = `RT_DEPLOYMENT=${deployment}\nRT_REPO_OWNER=${OWNER}\nRT_REPO_NAME=example-repo\nRT_GCP_PROJECT=none\nRT_BOARD_NUMBER=none\n`;
  const { io } = deploymentOf({ deployment, env, product: BLANK_PRODUCT });
  const { line } = markOf((await checkDeployment(io)).lines, "this machine's analysers");
  assert.ok(line.includes(`train/analysers.mjs\` prints the`), line);
  assert.ok(!line.includes('$HOME') && !line.includes('curl'), line);
  const { lines, status } = await analyserCommands(io);
  assert.equal(status, 0);
  assert.equal(lines[0], '# Run by a person; nothing here has run.');
  assert.ok(lines.some((l) => l.includes('$HOME/.local/share/rational-trains-tools/')), lines.join('\n'));
  const refused = await analyserCommands({ ...io, env: { ...io.env, RT_PLATFORM_STANDIN: 'win32' } });
  assert.equal(refused.status, 1);
  assert.match(refused.lines[0], /^not read: /);
});

// protects: a region with no runner repository passing the check, and the first build failing on its image
test('#69 the runner repository and the Gemini job are looked up in RT_GCP_REGION, and a region without the repository is named', async () => {
  const { io, runCalls } = deploymentOf({ builds: true, env: `${FULL_ENV(null)}RT_GCP_REGION=europe-west9\n`, repositories: ['europe-central2'] });
  const { lines, status } = await checkDeployment(io);
  assert.equal(status, 1);
  const { mark, line } = markOf(lines, "the runner's Docker repository");
  assert.equal(mark, MARK.bad, line);
  assert.match(line, /: the project has no rt-tools \(RT_RUNNER_REPOSITORY\) in europe-west9, or this account cannot read it/);
  assert.ok(runCalls.some((c) => c.join(' ') === 'gcloud run jobs describe gemini-reviewer --project example-project --region europe-west9 --format value(metadata.name)'), 'the job in the region');
  const there = deploymentOf({ builds: true, env: `${FULL_ENV(null)}RT_GCP_REGION=europe-west9\n`, repositories: ['europe-west9'] });
  assert.equal(markOf((await checkDeployment(there.io)).lines, "the runner's Docker repository").mark, MARK.ok);
});

// protects: [2099-3fc648] a deployment that names no Codex probed for its sandbox, or the row read as a failure there
test("#2099 Codex's sandbox is ➖ where neither RT_CAR_REVIEWERS nor RT_CLOSEOUT_REVIEWERS names Codex, and nothing is probed", async () => {
  const ITEM = "Codex's sandbox (codex exec -s read-only reads a file)";
  const none = deploymentOf({ builds: true, product: PRODUCT.replace('RT_CLOSEOUT_REVIEWERS=claude,codex', 'RT_CLOSEOUT_REVIEWERS=claude'), codexSandbox: () => assert.fail('no probe where no list names Codex') });
  const { mark, line } = markOf((await checkDeployment(none.io)).lines, ITEM);
  assert.equal(mark, MARK.notMine, line);
  assert.match(line, /: neither RT_CAR_REVIEWERS nor RT_CLOSEOUT_REVIEWERS names Codex$/);
  const named = deploymentOf({ builds: true });
  assert.equal(markOf((await checkDeployment(named.io)).lines, ITEM).line.trim(), `${MARK.ok} ${ITEM}: reads a file (codex-cli 0.166.0, checked 2026-12-05)`);
});

test('#185 the Gemini items are ➖ unless RT_CAR_REVIEWERS names Gemini', async () => {
  const GEMINI = ["the Gemini reviewer's token", 'the Gemini job'];
  const none = deploymentOf({ builds: true, product: PRODUCT.replace('RT_CAR_REVIEWERS=sonnet,gemini\n', ''), status: 404 });
  const quiet = await checkDeployment(none.io);
  assert.equal(quiet.status, 0, quiet.lines.join('\n'));
  for (const label of GEMINI) {
    const { mark, line } = markOf(quiet.lines, label);
    assert.equal(mark, MARK.notMine, line);
    assert.match(line, /: RT_CAR_REVIEWERS names no Gemini$/);
  }
  assert.ok(!none.runCalls.some((c) => c.slice(0, 4).join(' ') === 'gcloud run jobs describe'), 'the job is not looked up');
  for (const listed of ['sonnet,gemini_toolless', 'sonnet,gemini']) {
    const { io, runCalls } = deploymentOf({ builds: true, product: PRODUCT.replace('RT_CAR_REVIEWERS=sonnet,gemini', `RT_CAR_REVIEWERS=${listed}`), status: 404 });
    const { lines } = await checkDeployment(io);
    assert.equal(markOf(lines, "the Gemini reviewer's token").mark, MARK.bad, listed);
    assert.equal(markOf(lines, 'the Gemini job').mark, MARK.ok, listed);
    assert.ok(runCalls.some((c) => c.slice(0, 4).join(' ') === 'gcloud run jobs describe'), listed);
  }
  const local = deploymentOf({ builds: true, product: PRODUCT.replace('RT_CAR_REVIEWERS=sonnet,gemini\n', ''), env: `${FULL_ENV(null)}RT_CAR_REVIEWERS=sonnet,gemini\n` });
  assert.equal(markOf((await checkDeployment(local.io)).lines, 'the Gemini job').mark, MARK.ok, 'the resolved list, a local line included');
});

// protects: a local install (RT_GCP_PROJECT=none, no board) reads as off, never as a missing name, and asks no cloud
test('#210 RT_GCP_PROJECT=none and no board: no ❌ from the board or Google Cloud, nothing asked of either', async () => {
  for (const env of [`RT_REPO_OWNER=${OWNER}\nRT_REPO_NAME=example-repo\nRT_GCP_PROJECT=none\n`, `RT_REPO_OWNER=${OWNER}\nRT_REPO_NAME=example-repo\nRT_GCP_PROJECT=none\nRT_BOARD_NUMBER=none\n`]) {
    const { io, ghCalls, runCalls, queries } = deploymentOf({ env, product: BLANK_PRODUCT });
    const { lines } = await checkDeployment(io);
    assert.match(markOf(lines, "Train Guard's board").line, /✅ .*: none or unset: no board; Train Guard's facts are read from the journal$/);
    assert.match(markOf(lines, 'the Google Cloud project and the journal').line, /✅ .*: none: no Google Cloud; the tests run on this machine and the journal is SQLite$/);
    for (const label of BOARD_ITEMS) assert.match(markOf(lines, label).line, new RegExp(`^ {2}${MARK.notMine} .*: off \\(RT_BOARD_NUMBER none or unset: no board\\)$`), label);
    for (const label of CLOUD_ITEMS) assert.match(markOf(lines, label).line, new RegExp(`^ {2}${MARK.notMine} .*: off \\(RT_GCP_PROJECT=none: no Google Cloud\\)$`), label);
    assert.ok(!ghCalls.some((a) => a[0] === 'project' || a[1] === 'graphql'), 'no board read');
    assert.deepEqual([queries, runCalls.filter((c) => c[0] === 'gcloud')], [[], []], 'nothing asked of Google Cloud');
  }
});

// protects: a product with no tests told it lacks nightly builds it cannot use (#872)
test('#872 the nightly builds: ➖ "no tests" with or without a project, ➖ off with no tests asked of no cloud, ✅ with the job names', async () => {
  const NIGHTLY = 'the nightly builds';
  const off = `RT_DEPLOYMENT=${D}\nRT_REPO_OWNER=${OWNER}\nRT_REPO_NAME=example-repo\nRT_GCP_PROJECT=none\nRT_BOARD_NUMBER=none\n`;
  for (const env of [FULL_ENV(D), off]) {
    const { line } = markOf((await checkDeployment(deploymentOf({ deployment: D, env, product: `${PRODUCT}RT_TEST_COMMAND=none\n` }).io)).lines, NIGHTLY);
    assert.match(line, new RegExp(`^ {2}${MARK.notMine} .*: no tests: no nightly builds \\(RT_TEST_COMMAND=none, the system lanes skipped\\)$`));
  }
  const lanes = markOf((await checkDeployment(deploymentOf({ deployment: D, env: off, product: `${PRODUCT}RT_TEST_COMMAND=none\nRT_SYSTEM_LANES=run\n` }).io)).lines, NIGHTLY);
  assert.match(lanes.line, /: off \(RT_GCP_PROJECT=none: no Google Cloud\)$/, "the system's own lanes are tests");
  const tested = markOf((await checkDeployment(deploymentOf({ deployment: D }).io)).lines, NIGHTLY);
  assert.equal(tested.mark, MARK.ok, tested.line);
  assert.match(tested.line, /: both jobs are named \(RT_COVERAGE_JOB, RT_NIGHTLY_TRAIN_JOB\), and the schedule makes or updates them$/);
  const taken = markOf((await checkDeployment(deploymentOf({ deployment: D, product: `${PRODUCT}RT_COVERAGE_JOB=rt-coverage-daily\n` }).io)).lines, NIGHTLY);
  assert.equal(taken.mark, MARK.bad, "a named deployment's job named as the first's");
});

// protects: a Node the SQLite loader refuses passing the check and failing at the first journal write of a night
test("#234 the journal opens: ✅ on this Node with RT_GCP_PROJECT=none, ❌ with the loader's Node 24 sentence, ➖ with a project", async () => {
  const off = `RT_REPO_OWNER=${OWNER}\nRT_REPO_NAME=example-repo\nRT_GCP_PROJECT=none\nRT_BOARD_NUMBER=none\n`;
  const here = deploymentOf({ env: off, product: BLANK_PRODUCT });
  const opens = markOf((await checkDeployment(here.io)).lines, JOURNAL_OPENS);
  assert.match(opens.line, new RegExp(`^ {2}${MARK.ok} ${JOURNAL_OPENS.replace(/[()]/g, '\\$&')}: SQLite 3\\.\\d+\\.\\d+ on Node ${process.version}, its \\d+ reads prepared, ${Object.keys(BIGQUERY_READS).length} BigQuery's only: quality/replay-selection\\.mjs redRunsSql, quality/replay-selection\\.mjs evidenceSql \\(the replay`));
  assert.ok(fs.existsSync(path.join(here.home, '.rational-trains', 'journal.db')), "the state folder's journal.db, the one the first write opens");

  const old = deploymentOf({ env: off, product: BLANK_PRODUCT });
  old.io.requireSqlite = () => ({ DatabaseSync: class {}, StatementSync: class { columns() {} } });
  const refused = await checkDeployment(old.io);
  assert.equal(refused.status, 1);
  assert.ok(markOf(refused.lines, JOURNAL_OPENS).line.endsWith(`${MARK.bad} ${JOURNAL_OPENS}: the SQLite journal needs Node 24 LTS: its node:sqlite has no DatabaseSync.aggregate()`), refused.lines.join('\n'));

  const newer = deploymentOf({ env: off, product: BLANK_PRODUCT });
  newer.io.requireSqlite = () => ({ DatabaseSync: class { prepare() { return { get: () => ({ v: '3.99.0' }) }; } close() {} aggregate() {} }, StatementSync: class { columns() {} } });
  const untested = markOf((await checkDeployment(newer.io)).lines, JOURNAL_OPENS).line;
  assert.ok(untested.includes(`${MARK.warn} ${JOURNAL_OPENS}: SQLite 3.99.0 on Node ${process.version} (SQLite 3.99.0 is newer than 3.54, the newest the journal's views are tested on), its `), untested);

  const cloud = deploymentOf({ builds: true });
  const { line } = markOf((await checkDeployment(cloud.io)).lines, JOURNAL_OPENS);
  assert.ok(line.endsWith(`${MARK.notMine} ${JOURNAL_OPENS}: RT_GCP_PROJECT is not none: the journal is BigQuery`), line);
  assert.ok(!fs.existsSync(path.join(cloud.home, '.rational-trains')), 'nothing opened on BigQuery');
});

// protects: a SQLite that refuses a report's read passing the check on its version alone, the report then saying nothing (#2111)
test("[2111-3ac02c] the journal row prepares every registered read and is ❌ naming the refused one, SQLite's and Node's versions", async () => {
  const off = `RT_REPO_OWNER=${OWNER}\nRT_REPO_NAME=example-repo\nRT_GCP_PROJECT=none\nRT_BOARD_NUMBER=none\n`;
  const deep = deploymentOf({ env: off, product: BLANK_PRODUCT });
  const prepared = [];
  deep.io.prepareRead = (sql) => {
    const text = typeof sql === 'string' ? sql : sql.sqlite;
    prepared.push(text);
    if (text.includes('v_railgun` AS r')) throw new Error('VIEWs and/or subqueries nested too deep');
  };
  const checked = await checkDeployment(deep.io);
  const { line } = markOf(checked.lines, JOURNAL_OPENS);
  assert.equal(checked.status, 1);
  const v = line.match(/SQLite (\d+\.\d+\.\d+)/)?.[1];
  assert.ok(line.endsWith(`${MARK.bad} ${JOURNAL_OPENS}: SQLite ${v} on Node ${process.version} refuses 2 of the journal's reads (quality/history.mjs lanesSql: VIEWs and/or subqueries nested too deep; quality/railgun-report.mjs carsSql: VIEWs and/or subqueries nested too deep): the reports that use them say "not read"`), line);
  assert.ok(prepared.length > 30 && prepared.some((t) => t.includes('v_cars')), 'every SQLite-capable read went to prepare');
});

// protects: a shell on nvm's Node 24 passing the check while dispatch.sh's PATH finds a Node the loader refuses
test("#269 the journal opens under the night's node too: dispatch.sh's PATH, the loader's sentence, none found", async () => {
  const off = `RT_REPO_OWNER=${OWNER}\nRT_REPO_NAME=example-repo\nRT_GCP_PROJECT=none\nRT_BOARD_NUMBER=none\n`;
  const opens = async (night) => {
    const s = deploymentOf({ env: off, product: BLANK_PRODUCT, night });
    const r = await checkDeployment(s.io);
    return { ...markOf(r.lines, JOURNAL_OPENS), status: r.status, asked: s.runCalls.find((c) => c[0] === 'sh'), dir: s.dir };
  };
  const here = await opens(undefined);
  assert.ok(here.line.endsWith(`; Node ${process.version}, SQLite ${here.line.match(/SQLite (3\.\d+\.\d+)/)[1]}, the night's ${process.execPath}`), here.line);
  assert.deepEqual(here.asked, ['sh', '-c', 'PATH=$1; command -v node', 'sh', `${path.join(here.dir, 'home')}/.local/bin:/usr/local/bin:/usr/bin:/bin`]);

  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'night-269-'));
  try {
    const node = (name, body) => {
      fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
      return `${path.join(bin, name)}\n`;
    };
    const old = await opens(node('old', `exec "${process.execPath}" --no-experimental-sqlite "$@"`));
    assert.equal(old.status, 1);
    assert.ok(old.line.endsWith(`${MARK.bad} ${JOURNAL_OPENS}: the night's ${path.join(bin, 'old')} (dispatch.sh's PATH): the SQLite journal needs Node 24 LTS: this Node (${process.version}) has no node:sqlite`), old.line);
    const broken = await opens(node('broken', 'exit 1'));
    assert.ok(broken.line.endsWith(`${MARK.bad} ${JOURNAL_OPENS}: the night's ${path.join(bin, 'broken')} (dispatch.sh's PATH) could not run the SQLite loader's check`), broken.line);
    const newer = await opens(node('newer', `echo '{"node":"v26.99.0","sqlite":"3.99.0"}'`));
    assert.ok(newer.line.includes(`${MARK.warn} ${JOURNAL_OPENS}: SQLite `), newer.line);
    assert.ok(newer.line.endsWith(`; Node v26.99.0, SQLite 3.99.0, the night's ${path.join(bin, 'newer')} (SQLite 3.99.0 is newer than 3.54, the newest the journal's views are tested on)`), newer.line);
  } finally {
    fs.rmSync(bin, { recursive: true, force: true });
  }
  const none = await opens(null);
  assert.ok(none.line.endsWith(`${MARK.bad} ${JOURNAL_OPENS}: the SQLite journal needs Node 24 LTS: dispatch.sh's PATH ($HOME/.local/bin:/usr/local/bin:/usr/bin:/bin) has no node`), none.line);
});

test('it only reads: gh calls are reads, --labels prints commands and runs none', async () => {
  const s = deploymentOf({ labels: ['P1', 'ops'], milestones: 0 });
  await checkDeployment(s.io);
  const printed = labelCommands(s.io);
  const query = (a) => a[0] === 'api' && a[1] === 'graphql' && a[3] === `query=${FIELDS_QUERY}` && /^query\b/.test(FIELDS_QUERY) && !a.some((x) => ['-X', '--method', '--input'].includes(x));
  const reads = (a) => query(a) || (a[0] === 'api' && !a.some((x) => ['-f', '-F', '-X', '--method', '--field', '--raw-field', '--input'].includes(x))) || (a[0] === 'project' && a[1] === 'view') || (a[0] === 'label' && a[1] === 'list');
  assert.deepEqual(
    s.ghCalls.filter((a) => !reads(a)),
    [],
  );
  assert.ok(s.runCalls.every((a) => ['git', 'crontab', 'gcloud'].includes(a[0]) || (a[0] === 'sh' && a[2] === 'PATH=$1; command -v "$2"') || (a[0] === 'sh' && a[2] === 'env -i "$@"; exit 0' && a.slice(-3).join(' ') === 'auth status --json') || a.join(' ') === 'codex --version') && s.runCalls.every((a) => !a.includes('create') && !a.includes('update')));
  assert.equal(printed.status, 0);
  assert.equal(printed.lines[0], '# Run by a person; nothing here has run.');
  assert.deepEqual(
    printed.lines.slice(1).map((l) => l.split(' ').slice(0, 4).join(' ')),
    [...labelsFor().filter((l) => !['P1', 'ops'].includes(l.name)).map((l) => `gh label create ${JSON.stringify(l.name)}`), `gh api repos/${REPO}/milestones -f`],
  );

  const offline = deploymentOf();
  offline.io.gh = () => {
    throw Object.assign(new Error('Command failed: gh label list'), { stderr: 'To get started with GitHub CLI, please run:  gh auth login\n' });
  };
  assert.deepEqual(labelCommands(offline.io), { lines: ['the labels and milestones could not be read (To get started with GitHub CLI, please run:  gh auth login): gh auth status, then again'], status: 1 });
});

// protects: a new installation's product file naming its own label, so no product is handed the first product's label (rt#70)
test("the labels follow the checkout's RT_PRODUCT_LABEL", async () => {
  const own = deploymentOf({ product: `${PRODUCT}RT_PRODUCT_LABEL=example-product\n` });
  assert.deepEqual(labelCommands(own.io).lines.slice(1), [`gh label create "example-product" --repo ${REPO} --description "The product's side"`]);
  const { lines } = await checkDeployment(own.io);
  assert.ok(lines.some((l) => l.includes(`${MARK.bad} the labels the tools file and look up by: missing: example-product`)), lines.join('\n'));
});

test('a refused settings line stops the check, naming it', async () => {
  const { lines, status } = await checkDeployment(deploymentOf({ env: 'RT_REPO_OWNR=example-owner\n' }).io);
  assert.equal(status, 1);
  assert.equal(lines.length, 2);
  assert.match(lines[0], new RegExp(`^${MARK.bad} the settings: .*RT_REPO_OWNR, which no tool reads`));
});

test("the checker's lists are the tools' own", () => {
  const names = labelsFor().map((l) => l.name);
  for (const n of [SIDE_LABELS.product, SIDE_LABELS.system, BLOCKS, 'P1', 'P2', 'P3']) assert.ok(names.includes(n), n);
  const views = fs
    .readdirSync(path.join(systemRoot(), 'quality', 'views'))
    .filter((f) => f.endsWith('.sql'))
    .map((f) => f.slice(0, -4));
  assert.deepEqual([...KEYED_VIEWS, ...TOTAL_VIEWS].sort(), views.sort());
  const units = path.join(systemRoot(), 'train', 'systemd');
  assert.ok(fs.existsSync(path.join(units, watchdogTimer(null))));
  assert.equal(watchdogTimer(D), `rt-train-watchdog@${D}.timer`);
  assert.ok(fs.existsSync(path.join(units, 'rt-train-watchdog@.timer')));
  for (const f of BUILD_CONFIGS) assert.ok(fs.existsSync(path.join(systemRoot(), 'ci', f)), f);
  assert.deepEqual(missingLabels([{ name: 'p1' }]), names.filter((n) => n !== 'P1'), 'labels compare as GitHub does, without case');

  const renamed = FULL_FIELDS.map((f) => (f.name === 'Status' ? { ...f, id: FIELD_IDS.Status, name: 'Status ⏳' } : f.name === 'Train state' ? { ...f, id: SIGNAL_FIELDS['Train state'], name: 'State 🚦' } : f));
  assert.equal(boardFieldsVerdict(renamed).ok, true);
  const short = FULL_FIELDS.filter((f) => f.name !== 'Car #').map((f) => (f.name === 'Status' ? { ...f, options: f.options?.filter((x) => x.name !== 'Ready for Deployment') } : f));
  assert.deepEqual(boardFieldsVerdict(short), { ok: false, note: 'missing: Car #; Status has no option Ready for Deployment' });
});

// protects: exactly one of --check and --labels; anything else is the usage and 64
test('the command line', async () => {
  const errors = [];
  const error = console.error;
  console.error = (line) => errors.push(line);
  try {
    assert.equal(await main([]), 64);
    assert.equal(await main(['--check', '--labels']), 64);
    assert.equal(await main(['--nope']), 64);
  } finally {
    console.error = error;
  }
  assert.ok(errors.every((l) => new RegExp(String.raw`^usage: node ${systemPrefix()}train\/deployment\.mjs --check \| --labels`).test(l)));
});

/** A stand-in token in two parts, so a test can look for either half in the output. */
const HALVES = ['stand-in-token-first-half', 'stand-in-token-second-half'];

test('#1674 C15: a token with a line break, a CR or a NUL never reaches a line', async () => {
  const realStatus = defaultIo({ env: {}, root: null }).httpStatus;
  for (const sep of ['\n', '\r', '\0']) {
    assert.equal(await realStatus('https://example.invalid/', HALVES.join(sep)), 0, JSON.stringify(sep));
    const { io } = deploymentOf({ secret: HALVES.join(sep) });
    const { lines } = await checkDeployment(io);
    const item = markOf(lines, "the Gemini reviewer's token");
    assert.equal(item.mark, MARK.bad);
    assert.ok(item.line.endsWith(TOKEN_UNSENDABLE), item.line);
    for (const h of HALVES) assert.ok(!lines.join('\n').includes(h), `printed the token (${JSON.stringify(sep)})`);
  }
  const throwing = deploymentOf({
    secret: HALVES[0],
    httpStatus: async (_url, token) => {
      throw new TypeError(`Headers.append: "Bearer ${token}" is an invalid header value.`);
    },
  });
  const { lines } = await checkDeployment(throwing.io);
  assert.ok(markOf(lines, "the Gemini reviewer's token").line.endsWith(TOKEN_NO_ANSWER));
  assert.ok(!lines.join('\n').includes(HALVES[0]), 'printed the token');
});

test('#1674 C16: a commented-out or stale crontab line is ❌', async () => {
  const commented = await checkDeployment(deploymentOf({ crontab: (line) => `# ${line}\n` }).io);
  assert.equal(markOf(commented.lines, "the dispatcher's crontab line").mark, MARK.bad);
  assert.match(markOf(commented.lines, "the dispatcher's crontab line").line, /commented out, so it never runs/);
  const stale = await checkDeployment(deploymentOf({ crontab: (line) => `${line.replace(/\S*dispatch\.sh/, '/old/tools/train/dispatch.sh')}\n` }).io);
  assert.equal(markOf(stale.lines, "the dispatcher's crontab line").mark, MARK.bad);
  assert.match(markOf(stale.lines, "the dispatcher's crontab line").line, /does not run .*dispatch\.sh: a person re-installs it/);
  const both = await checkDeployment(deploymentOf({ crontab: (line) => `# old: ${line}\n${line}\n` }).io);
  assert.equal(markOf(both.lines, "the dispatcher's crontab line").mark, MARK.ok, 'a commented copy beside the live line is no second line');
  const assigned = await checkDeployment(deploymentOf({ crontab: (line) => `${line.replace(/^((?:\S+ ){5})/, "$1RT_OWNERS=a RT_BILLING_EXPORT='p.d.t' ")}\n` }).io);
  assert.equal(markOf(assigned.lines, "the dispatcher's crontab line").mark, MARK.ok, '#2127: a line with NAME=value before its script is current');
  const named = await checkDeployment(deploymentOf({ deployment: D, builds: true }).io);
  assert.equal(markOf(named.lines, "the dispatcher's crontab line").mark, MARK.ok, "a named deployment's current line");
});

test('#1674 C17: a board field of the wrong data type is ❌', async () => {
  assert.equal(FIELD_TYPES.Train, 'SINGLE_SELECT');
  assert.equal(FIELD_TYPES['Car #'], 'NUMBER');
  assert.equal(FIELD_TYPES.Live, 'DATE');
  assert.equal(FIELD_TYPES.Version, 'TEXT');
  const wrong = FULL_FIELDS.map((f) => (f.name === 'Train' ? { ...f, dataType: 'TEXT' } : f.name === 'Rounds' ? { ...f, dataType: 'TEXT' } : f));
  assert.deepEqual(boardFieldsVerdict(wrong), { ok: false, note: 'Train is TEXT, not SINGLE_SELECT; Rounds is TEXT, not NUMBER' });
  const { lines } = await checkDeployment(deploymentOf({ fields: wrong }).io);
  assert.equal(markOf(lines, "the board's fields").mark, MARK.bad);
  assert.match(markOf(lines, "the board's fields").line, /Train is TEXT, not SINGLE_SELECT/);
  const state = FULL_FIELDS.map((f) => (f.name === 'Train state' ? { ...f, dataType: 'TEXT', options: undefined } : f));
  assert.match(boardFieldsVerdict(state).note ?? '', /^Train state is TEXT, not SINGLE_SELECT/);
});

test('#1674 A7: the push channel is notify.env\'s, as the watchdog reads it', async () => {
  const { io, home } = deploymentOf({ env: `${FULL_ENV(null)}NTFY_TOPIC=${TOPIC}\n` });
  fs.rmSync(path.join(home, '.config', 'rt-train', 'notify.env'));
  io.env = { ...io.env, NTFY_TOPIC: TOPIC };
  const gone = await checkDeployment(io);
  assert.equal(markOf(gone.lines, 'the push channel').mark, MARK.bad);
  assert.match(markOf(gone.lines, 'the push channel').line, /no ~\/\.config\/rt-train\/notify\.env, the one file the watchdog's notify\.sh reads/);
  assert.equal(pushChannelVerdict('NTFY_SERVER=https://ntfy.example.test\n').ok, false);
  assert.equal(pushChannelVerdict(`# NTFY_TOPIC=${TOPIC}\n`).ok, false);
  assert.deepEqual(pushChannelVerdict(`export NTFY_TOPIC="${TOPIC}"\n`), { ok: true, note: undefined });
  const odd = pushChannelVerdict('NTFY_TOPIC=has.a.dot\n');
  assert.equal(odd.ok, false);
  assert.ok(!String(odd.note).includes('has.a.dot'), 'the value is never shown');
  const broken = pushChannelVerdict(`${TOPIC} without a name\n`);
  assert.equal(broken.ok, false);
  assert.ok(!String(broken.note).includes(TOPIC), 'a refused line is never quoted');
});

test("#106 the dispatcher's push channel: its own dispatch-<deployment>.env's command, an executable file, never a value", async () => {
  const label = "the dispatcher's push channel";
  const { io, home } = deploymentOf({ deployment: D });
  const config = path.join(home, '.config', 'rt-train');
  const own = path.join(config, `dispatch-${D}.env`);
  const notify = path.join(home, '.local', 'lib', 'rt-train', D, 'notify.sh');
  /** @param {string} mark @param {string} why */
  const expect = async (mark, why) => {
    const { lines } = await checkDeployment(io);
    const { mark: got, line } = markOf(lines, label);
    assert.equal(got, mark, `${why}: ${line}`);
    assert.ok(!line.includes(home) && !line.includes(D), `${why}: no value printed: ${line}`);
    return line;
  };
  assert.match(await expect(MARK.ok, 'the line and an executable file'), /✅ the dispatcher's push channel \(WATCHDOG_NOTIFY_CMD\)$/);

  fs.rmSync(own);
  fs.writeFileSync(path.join(config, 'dispatch.env'), `WATCHDOG_NOTIFY_CMD=${notify}\n`);
  io.env = { ...io.env, WATCHDOG_NOTIFY_CMD: notify };
  assert.match(await expect(MARK.notMine, "no dispatch-<deployment>.env: the first deployment's file, the shell's variable and notify.env's topic do not count (#661)"), /optional, no push channel/);
  io.env = { HOME: home };
  fs.rmSync(path.join(config, 'dispatch.env'));

  fs.writeFileSync(own, 'DISPATCH_DEVELOPER_EFFORT=high\n');
  assert.match(await expect(MARK.notMine, 'a file without the line'), /optional, no push channel/);
  assert.match(dispatcherPushVerdict(null, { home, deployment: D }).note ?? '', /add WATCHDOG_NOTIFY_CMD=~\/\.local\/lib\/rt-train\/<deployment>\/notify\.sh to ~\/\.config\/rt-train\/dispatch-<deployment>\.env/);

  fs.writeFileSync(own, `WATCHDOG_NOTIFY_CMD=${notify} --quiet\n`);
  assert.equal((await expect(MARK.ok, 'an absolute path with an argument')).trim().at(0), MARK.ok);
  fs.chmodSync(notify, 0o644);
  assert.match(await expect(MARK.bad, 'not executable'), /not executable .*chmod \+x it/);
  fs.rmSync(notify);
  assert.match(await expect(MARK.bad, 'not there'), /not there .*name ~\/\.local\/lib\/rt-train\/<deployment>\/notify\.sh in ~\/\.config\/rt-train\/dispatch-<deployment>\.env/);
  fs.writeFileSync(own, 'WATCHDOG_NOTIFY_CMD=./notify.sh\n');
  assert.match(await expect(MARK.bad, 'a relative path'), /relative path/);
  for (const command of ["'cat >> /dev/null'", `'"$HOME/notify.sh" --quiet'`, 'NTFY_TOPIC=/x/y ./notify.sh', '~other/notify.sh']) {
    fs.writeFileSync(own, `WATCHDOG_NOTIFY_CMD=${command}\n`);
    assert.match(await expect(MARK.ok, `a shell command: ${command}`), /a shell command, not a plain file path/);
  }
});

// protects: another deployment's notify.env failing this one's update, and a printed fix naming a folder not yet there
test("#661 push is the deployment's own: another's topic leaves it ➖, and the fix names the copies' folder before the move", async () => {
  const { io, home } = deploymentOf({ deployment: D, names: OLD_MACHINE_NAMES });
  const own = path.join(home, '.config', OLD_MACHINE_NAMES.dir, `dispatch-${D}.env`);
  fs.writeFileSync(own, `WATCHDOG_NOTIFY_CMD=~/.local/lib/${MACHINE_NAMES.dir}/${D}/notify.sh\n`);
  const moved = markOf((await checkDeployment(io)).lines, "the dispatcher's push channel");
  assert.equal(moved.mark, MARK.bad, moved.line);
  assert.match(moved.line, new RegExp(`name ~/\\.local/lib/${OLD_MACHINE_NAMES.dir}/<deployment>/notify\\.sh in ~/\\.config/${OLD_MACHINE_NAMES.dir}/dispatch-<deployment>\\.env`));
  fs.writeFileSync(own, 'DISPATCH_DEVELOPER_EFFORT=high\n');
  const { lines } = await checkDeployment(io);
  for (const label of ['the push channel (NTFY_TOPIC)', "the dispatcher's push channel"]) assert.equal(markOf(lines, label).mark, MARK.notMine, label);
});
