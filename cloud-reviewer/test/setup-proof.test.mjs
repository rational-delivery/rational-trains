// @ts-check
import '../../lib/test-names.mjs';
import { ANALYSIS_CLASSES } from '../../lib/seams/validate.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { REPO } from '../../lib/test-names.mjs';
import { PUBLIC_SOURCE } from '../../lib/system-root.mjs';
import { OLD_MACHINE_NAMES, REGISTRY, REPO_ROOT } from '../../lib/settings.mjs';
import { OLD_PRODUCT_LABEL, productLabel } from '../../lib/product.mjs';
import { OLD_ANALYTICS_SOURCE } from '../../quality/tile-check.mjs';
import { OLD_LIST_NAME_496 } from '../../train/ambulance.mjs';
import { STAGES } from '../../quality/reviews.mjs';
import { baselineOf, planOf } from '../../train/dispatch.mjs';
import { headLine, lanesWhy, whatsNewRead } from '../../train/head-lines.mjs';
import { lintMakeUp, WHATS_NEW_PENDING } from '../../train/plan-lint.mjs';
import { carLines, trainLines } from '../../train/settings.mjs';
import { coveredOf, digestOf, grantValue, refreshAfter } from '../../train/plan-digest.mjs';
import { goBoxes, headOf, kindRefusal, setState } from '../../train/signal.mjs';
import { CAR_TITLE, carRungs, fileProof, PAGE, proofStep, RUNGS, TEMPLATE, trainBody } from '../../train/setup/steps/95-proof.mjs';
import { main } from '../../train/setup/wizard.mjs';
import { OLD_TEXT_CHECK } from '../../train/train-release.mjs';
import { issueSaid } from '../../ci/test/fixtures/issue-gh.mjs';

process.env.RT_BOARD_NUMBER = 'none';

const OLD_OWNER = OLD_LIST_NAME_496.split("'")[0];
const OLD_BLOCKED_WORDS = path.basename(OLD_TEXT_CHECK[1], '.js');

const SECRET = 'stand-in-deepseek-'.padEnd(40, 'z');
const SHA = 'c0ffee0123456789abcdef0123456789abcdef01';
const LOGIN = 'example-person';
const CAR = 41;
const TRAIN = 42;
const VALUES = { repoOwner: 'example-owner', repoName: 'example-repo', deployment: 'rd', project: 'none', carReviewers: 'sonnet,kimi_agentic', closeoutReviewers: 'claude', telemetry: 'on', versionLine: '0.5', productLabel: 'example-repo' };
/** @type {any} */
const SETTINGS = { get: (/** @type {string} */ k) => VALUES[/** @type {keyof typeof VALUES} */ (k)] ?? null, entry: (/** @type {string} */ k) => REGISTRY.find((e) => e.key === k), atLevel: (/** @type {string} */ k, /** @type {string} */ level) => (level !== 'local' ? null : k === 'deepseekApiKey' ? SECRET : (VALUES[/** @type {keyof typeof VALUES} */ (k)] ?? null)) };

/** A GitHub that files issues and keeps their bodies. @param {{ open?: { number: number, title: string }[] }} [o] */
function github({ open = [] } = {}) {
  /** @type {Map<number, { title: string, body: string }>} */
  const issues = new Map();
  /** @type {string[][]} */
  const calls = [];
  const gh = (/** @type {string[]} */ args, /** @type {string | undefined} */ input) => {
    calls.push(args);
    const line = args.join(' ');
    if (line.startsWith('issue list')) return JSON.stringify(open);
    if (line === 'api user') return JSON.stringify({ id: 7, login: LOGIN });
    if (line.startsWith(`api --paginate repos/${REPO}/milestones`)) return '{"title":"Phase 1","dueOn":null}\n';
    if (args[0] === 'issue' && args[1] === 'create') {
      const title = args[args.indexOf('--title') + 1];
      const n = title.startsWith('Autopilot') ? TRAIN : CAR;
      issues.set(n, { title, body: String(input) });
      return `https://github.com/${REPO}/issues/${n}\n`;
    }
    if (/^api repos\/[\w/-]+\/issues\/\d+ --jq \.id$/.test(line)) return '9041\n';
    if (line.startsWith('api -X POST')) return '{}';
    return assert.fail(`gh ${line}`);
  };
  return { gh, issues, calls };
}

const gitOk = (/** @type {string[]} */ args) => ({ status: 0, stdout: args[0] === 'rev-parse' ? `${SHA}\n` : args[0] === 'show' ? '0.5.3\n' : '', stderr: '' });

function filed(o = {}) {
  const hub = github(o);
  /** @type {string[][]} */
  const ran = [];
  const lint = { line: '#42 make-up: ready for the go (1 warning)', sections: [{ items: [{ level: 'ok', text: '**Kind:** standard' }, { level: 'warn', text: WHATS_NEW_PENDING }] }] };
  const run = (/** @type {string} */ file, /** @type {string[]} */ args) => (ran.push([file, ...args]), { status: 0, stdout: `${JSON.stringify(lint)}\n`, stderr: '', pid: 0, output: [], signal: null });
  const env = { ANTHROPIC_API_KEY: 'stand-in-anthropic-'.padEnd(40, 'z') };
  const got = fileProof({ gh: hub.gh, git: /** @type {any} */ (gitOk), run: /** @type {any} */ (run), settings: SETTINGS, env, now: new Date('2026-11-04T10:00:00Z'), versionFile: 'VERSION' });
  return { ...hub, ran, got, env };
}

/** The make-up the dispatcher reads, from the filed bodies. @param {string} body @param {string} carBody @param {null} [grill] */
function lintOf(body, carBody, grill) {
  const plan = planOf(body, TRAIN);
  const lines = carLines(carBody, CAR);
  const car = { title: CAR_TITLE, body: carBody, open: true, effort: lines.set.developerEffort ?? null, size: lines.set.size ?? null, refused: lines.refused, labels: [productLabel(), 'P1'], milestone: 'Phase 1', onBoard: false, status: 'Todo' };
  const head = { ...headOf(body), kindRefusal: kindRefusal(body, TRAIN), shortName: headLine(body, 'Short name'), manual: headLine(body, 'Manual'), refused: trainLines(body, TRAIN).refused };
  const lanes = Number(/\*\*Lanes: (\d+)/.exec(body)?.[1]) || null;
  const facts = { train: TRAIN, head, whatsNew: whatsNewRead(body), lanes, lanesWhy: lanesWhy(body), body, collaborators: [LOGIN], milestone: 'Phase 1', plan, subIssues: [{ number: CAR, open: true }], cars: { [CAR]: car }, outside: {}, vehicles: [], prs: [], check: { head: SHA, stale: [], unplaced: [], version: { main: '0.5.3' } }, files: [], labels: ['P1', productLabel()], grill };
  return lintMakeUp(facts, { board: false });
}

const tick = (/** @type {string} */ body) => body.replace(/^## Before the start[\s\S]*?(?=^## )/m, (go) => go.replaceAll('- [ ]', '- [x]'));

// protects: one car and one train filed and linked, no box ticked, the facts in the car's body and no secret's value in either
test('#207 the step files exactly one car and one train, links them, and ticks no box', () => {
  const { issues, calls, ran, got, env } = filed();
  assert.deepEqual(got, { car: CAR, train: TRAIN, lint: { ok: true, line: '#42 make-up: ready for the go (1 warning)', warnings: ["## What's new is still the template's placeholder: right before the go; the conductor writes it before the release"] } });
  assert.equal(calls.filter((c) => c[1] === 'create').length, 2);
  assert.deepEqual(calls.at(-1), ['api', '-X', 'POST', `repos/${REPO}/issues/${TRAIN}/sub_issues`, '-F', 'sub_issue_id=9041', '-F', 'replace_parent=true']);
  assert.deepEqual(ran.map((r) => r.slice(1).join(' ')), [`--set-state ${TRAIN} draft`, `--train ${TRAIN} --json`]);
  const car = /** @type {any} */ (issues.get(CAR));
  const train = /** @type {any} */ (issues.get(TRAIN));
  assert.equal(train.title, `Autopilot train: Proof 0.5.4 (#${CAR})`);
  for (const fact of ['rd', 'local: the journal in SQLite', '`sonnet,kimi_agentic`', '`claude`', 'telemetry: on', 'rational-trains.env', 'rational-trains.product.conf', '~/.config/rt-train/dispatch-rd.env', 'settings.defaults.conf', 'signal.mjs --set-state <train> ready', 'update.mjs --check', 'ticking Authority hands the train\'s merges and its release to the conductor']) assert.ok(car.body.includes(fact), fact);
  for (const secret of [SECRET, env.ANTHROPIC_API_KEY]) assert.ok(!car.body.includes(secret) && !train.body.includes(secret));
  const boxes = goBoxes(train.body) ?? [];
  assert.ok(boxes.length > 3 && boxes.every((b) => !b.ticked));
  const creates = calls.filter((c) => c[1] === 'create');
  assert.ok(creates.every((c) => c[c.indexOf('--label') + 1] === 'example-repo'), "the product's own side label, never the first product's (rt#70)");
  assert.match(train.body, /^## Before the start: the owner's go$/m);
  assert.ok(train.body.includes(`\n## Authority (${LOGIN}, <date of the go>)\n`), 'the proof names its login where the template says the owner');
  assert.doesNotMatch(train.body, new RegExp(`${OLD_OWNER}'s go|${OLD_ANALYTICS_SOURCE}/flags|flagOwnership`));
  assert.doesNotMatch(train.body.replaceAll(`../${OLD_MACHINE_NAMES.dispatcher}/`, ''), new RegExp(`\\b${OLD_PRODUCT_LABEL}\\b|${OLD_PRODUCT_LABEL}-|@${OLD_PRODUCT_LABEL}/|${OLD_OWNER}|dev@|test@|ci-qa-accounts|Tests only in the cloud|faqContent|${OLD_BLOCKED_WORDS}|ios-standard`, 'i'), 'no page, account, package, socket or cloud-only rule of the first product');
  assert.match(train.body, /^- \[ \] \*\*Authority\*\* as below: ticking it hands every merge of this train, and its release, to the conductor \(omicron-soft\/rational-trains#601\)/m);
  assert.throws(() => filed({ open: [{ number: 7, title: 'Autopilot train: Proof 0.5.4 (#6)' }] }), /the proof train is filed already, issue 7: once its car is its sub-issue, `node \S*train\/signal\.mjs --set-state 7 draft` records it; or close both, then run this step again/);
  const again = filed({ open: [{ number: 6, title: CAR_TITLE }] });
  assert.deepEqual([again.got.car, again.calls.filter((c) => c[1] === 'create').length], [6, 1]);
});

// protects: a body that would carry a secret's value, or a template with a blank missing, files nothing
test('#207 a secret that would reach a body files nothing', () => {
  const hub = github();
  const settings = { ...SETTINGS, get: (/** @type {string} */ k) => (k === 'deployment' ? SECRET : SETTINGS.get(k)) };
  assert.throws(() => fileProof({ gh: hub.gh, git: /** @type {any} */ (gitOk), run: /** @type {any} */ (() => assert.fail('ran')), settings, env: {}, versionFile: 'VERSION' }), /would hold a secret's value: nothing filed/);
  assert.equal(hub.calls.filter((c) => c[1] === 'create').length, 0);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-proof-template-'));
  fs.mkdirSync(path.join(root, path.dirname(TEMPLATE)), { recursive: true });
  fs.writeFileSync(path.join(root, TEMPLATE), fs.readFileSync(path.join(REPO_ROOT, TEMPLATE), 'utf8').replace('<What the train delivers', '<What it delivers'));
  const old = github();
  assert.throws(() => fileProof({ gh: old.gh, git: /** @type {any} */ (gitOk), run: /** @type {any} */ (() => assert.fail('ran')), settings: SETTINGS, env: {}, root, versionFile: 'VERSION' }), /has no \/<What the train delivers/);
  assert.equal(old.calls.filter((c) => c[1] === 'create').length, 0);
  fs.rmSync(root, { recursive: true, force: true });
});

// protects: [1843-fa8b05] the filled template keeps bounded wait examples, fills its head and plan, lints clean, and takes ready once ticked
test('#207 the filed train from the real template lints clean, and --set-state ready accepts it once ticked', async () => {
  assert.ok(fs.existsSync(path.join(REPO_ROOT, TEMPLATE)));
  const { issues } = filed();
  const car = /** @type {any} */ (issues.get(CAR));
  const body = /** @type {any} */ (issues.get(TRAIN)).body;
  assert.match(String(headLine(body, 'Short name')), /^Proof\. /);
  assert.equal(headOf(body).version, '0.5.4');
  assert.equal(baselineOf(body), SHA);
  assert.match(body, /Baseline: `origin\/main` = `c0ffee0123456789abcdef0123456789abcdef01`, \*\*v0\.5\.3\*\*/);
  assert.deepEqual(planOf(body, TRAIN).order, [CAR]);
  assert.match(body, new RegExp(`^\\| 1 \\| #${CAR}: Document the Rational Trains installation \\(docs/rational-trains\\.md\\) \\| — \\| \`${PAGE}\` \\| medium \\(issue\\) \\| ⏳ \\|$`, 'm'));
  assert.match(body, /^## Authority \(example-person, <date of the go>\)$/m);
  for (const blank of ['<YYYY-MM-DD>', '<sha>', '<0.5.x>', '#<n>', '<title>', '<none, or', '<What the train', '<Any other', '<issue>: <why', 'Flags removed', '**cut line**', '\n---\n']) assert.ok(!body.includes(blank), blank);
  assert.match(body, /^- \*\*How to wait for anything else\*\*[^\n]*train\/wait-for\.mjs[^\n]*--pid <n>[^\n]*--pr <n>[^\n]*--timeout 10m/m);
  const r = lintOf(body, car.body, null);
  assert.deepEqual(r.sections.flatMap((s) => s.items).filter((i) => i.level === 'error'), []);
  assert.deepEqual(r.sections.flatMap((s) => s.items).filter((i) => i.level === 'warn').map((i) => i.text), [WHATS_NEW_PENDING], 'a proof train is never "not grilled yet"');

  const ticked = tick(body);
  let now = ticked;
  /** @type {any} */
  const gh = (/** @type {string[]} */ args, /** @type {string | undefined} */ input) => {
    if (args[0] === 'issue' && args[1] === 'edit') return ((now = String(input)), '');
    if (args[0] === 'issue' && args[1] === 'view') return issueSaid(now, { number: TRAIN, title: `Autopilot train: Proof 0.5.4 (#${CAR})` });
    return JSON.stringify({ data: { repository: { issue: { number: TRAIN, title: `Autopilot train: Proof 0.5.4 (#${CAR})`, state: 'OPEN', body: now, repository: { nameWithOwner: REPO }, subIssues: { nodes: [{ number: CAR, state: 'OPEN' }] }, id: 'I_42' } } } });
  };
  /** @type {any[]} */
  const rows = [];
  const moved = setState(TRAIN, 'ready', { gh, lint: () => (lintOf(now, car.body).ready ? null : 'red'), write: async (/** @type {any} */ t) => (rows.push(...t.trains), { ok: true }), read: () => [] });
  await moved.journal;
  assert.equal(moved.to, 'ready');
  assert.equal(headOf(now).state, 'ready');
  assert.deepEqual(rows.map((x) => [x.train_issue, x.state, x.short_name]), [[TRAIN, 'ready', 'Proof']]);
});

/** A journal at one rung: the rows each read finds. @param {{ train?: string | null, go?: string, stages?: string[], verdict?: string, gate?: string, inputs?: { input: string, value: string }[] }} [o] */
function journal({ train = 'draft', go = 'x-xxxx', stages = [], verdict = 'PASSED', gate = 'PASS', inputs = [] } = {}) {
  /** @type {string[]} */
  const reads = [];
  let state = train;
  const read = (/** @type {string} */ sql) => {
    reads.push(sql);
    if (sql.includes('.trains_latest`')) return state ? [{ train_issue: String(TRAIN), state, version: '0.5.4' }] : [];
    if (sql.includes('.train_inputs`')) return [{ input: 'go', value: '------', said_at: '1.7e9' }, { input: 'go', value: go, said_at: '1.8e9' }, { input: `car:${CAR}:developer_effort`, value: 'medium', said_at: '1.7e9' }, ...inputs.map((r) => ({ ...r, said_at: '1.9e9' }))];
    if (sql.includes('.car_events_latest`')) return ['issue_opened', ...stages].map((stage) => ({ event_id: stage === 'tests_end' ? 'run-1:tests_end' : `77:${stage}`, pr: '77', stage }));
    if (sql.includes('.test_runs_latest`')) return [{ verdict }];
    if (sql.includes('.review_runs_latest`')) return [{ gate: 'FAIL (1 critical finding)', round: '1' }, { gate, round: '2' }];
    return assert.fail(sql);
  };
  return { read, reads, move: (/** @type {string} */ to) => (state = to) };
}

// protects: every rung names a stage of STAGES, and the ladder reads ✅ or waiting from the journal at each rung
test('#207 the ladder, read from a fixture journal at each rung', () => {
  for (const r of RUNGS) assert.ok(STAGES.includes(r.stage), `${r.name}: ${r.stage} is no stage of STAGES`);
  const ladder = (/** @type {any} */ o) => carRungs(journal(o).read, CAR).map((l) => `${l.mark} ${l.text}`);
  assert.deepEqual(ladder({ stages: [] }), RUNGS.map((r) => `⏳ ${r.name}: waiting for ${r.waits}`));
  assert.deepEqual(ladder({ stages: ['pr_opened', 'tests_end'], verdict: 'FAILED' }).slice(0, 2), ['✅ the build: PR #77', '⏳ the tests: waiting for a test run whose verdict is PASSED']);
  assert.deepEqual(ladder({ stages: ['pr_opened', 'tests_end', 'review_landed'], gate: 'FAIL (2 critical findings)' }).slice(1, 3), ['✅ the tests: PASSED', "⏳ the review: waiting for Sonnet's review, its gate PASS (now FAIL (2 critical findings))"]);
  assert.deepEqual(ladder({ stages: RUNGS.map((r) => r.stage) }), ['✅ the build: PR #77', '✅ the tests: PASSED', "✅ the review: Sonnet's gate PASS", '✅ the report: the car report posted', '✅ the merge: merged']);
  assert.ok(journal().reads.every((sql) => !sql.includes('stage = ') || STAGES.some((s) => sql.includes(`'${s}'`))));
});

/** Two PRs of the car, the first closed with its tests and review green, and the second's runs. @param {{ verdict: string, started_at: string }[]} runs */
function twoPrs(runs) {
  const ev = (/** @type {[string, number | null, string, string, string?]} */ [id, pr, stage, ts, branch = 'fix/41-b']) => ({ event_id: id, pr: pr == null ? null : String(pr), branch, stage, ts });
  const events = [
    ['70:issue_opened', 70, 'issue_opened', '2026-11-01T10:00:00Z', 'fix/41-a'],
    ['70:pr_opened', 70, 'pr_opened', '2026-11-01T10:01:00Z', 'fix/41-a'],
    ['old:tests_end', 70, 'tests_end', '2026-11-01T10:30:00Z', 'fix/41-a'],
    ['70:review_landed', 70, 'review_landed', '2026-11-01T11:00:00Z', 'fix/41-a'],
    ['70:merged', 70, 'merged', '2026-11-01T12:00:00Z', 'fix/41-a'],
    ['77:issue_opened', 77, 'issue_opened', '2026-11-01T10:00:00Z'],
    ['77:pr_opened', 77, 'pr_opened', '2026-11-02T10:01:00Z'],
    ...runs.map((r, i) => [`run-${i}:tests_end`, i ? 77 : null, 'tests_end', r.started_at]),
  ].map((e) => ev(/** @type {any} */ (e)));
  /** @type {string[]} */
  const runIds = [];
  const read = (/** @type {string} */ sql) => {
    if (sql.includes('.car_events_latest`')) return events;
    if (sql.includes('.test_runs_latest`')) return runIds.push(sql), runs;
    if (sql.includes('.review_runs_latest`')) return assert.fail(`the old PR's review read: ${sql}`);
    return assert.fail(sql);
  };
  return { ladder: carRungs(read, CAR).map((l) => `${l.mark} ${l.text}`), runIds };
}

// protects: [1816-66107e] the newest PR by its time is the car's, and an older closed PR's events count for nothing
test('[1816-66107e] the ladder reads the newest PR only, never an older closed one', () => {
  const { ladder, runIds } = twoPrs([]);
  assert.deepEqual(ladder, ['✅ the build: PR #77', ...RUNGS.slice(1).map((r) => `⏳ ${r.name}: waiting for ${r.waits}`)]);
  assert.deepEqual(runIds, [], "the old PR's run is not read");
});

// protects: [1816-84416c] the newest run by its time decides the tests rung: a later FAILED undoes an earlier PASSED
test('[1816-84416c] the tests rung is the newest run, an earlier PASSED never hides a later FAILED', () => {
  const failedLast = twoPrs([{ verdict: 'PASSED', started_at: '2026-11-02T11:00:00Z' }, { verdict: 'FAILED', started_at: '2026-11-02T12:00:00Z' }]);
  assert.equal(failedLast.ladder[1], '⏳ the tests: waiting for a test run whose verdict is PASSED');
  assert.match(failedLast.runIds[0], /'run-0'/, 'the run before the PR, on its branch, counts');
  assert.doesNotMatch(failedLast.runIds[0], /'old'/);
  const passedLast = twoPrs([{ verdict: 'FAILED', started_at: '2026-11-02T11:00:00Z' }, { verdict: 'PASSED', started_at: '2026-11-02T12:00:00Z' }]);
  assert.equal(passedLast.ladder[1], '✅ the tests: PASSED');
});

/** @param {boolean} all */
const goBody = (all) => `**State:** draft\n\n## Before the start\n\n- [x] **Box 1**\n- [${all ? 'x' : ' '}] **Box 2**\n\n## Plan\n`;

/** The wizard's io: GitHub answers only the train's issue, and only with `body`; the schedule's tick answers `kicked`. @param {{ body?: string, onReady?: () => void, kicked?: { status: number, stdout: string, stderr: string } }} [o] */
function standIn({ body, onReady, kicked = { status: 0, stdout: '', stderr: '' } } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'setup-proof-')));
  fs.mkdirSync(path.join(root, 'rational-trains', 'train'), { recursive: true });
  fs.writeFileSync(path.join(root, 'rational-trains', 'train', 'dispatch.sh'), '');
  /** @type {string[][]} */
  const ran = [];
  /** @type {string[]} */
  const said = [];
  /** @type {(number | undefined)[]} */
  const timeouts = [];
  const io = {
    root,
    home: root,
    env: {},
    dryRun: false,
    tty: false,
    run: (/** @type {string} */ file, /** @type {string[]} */ args, /** @type {{ timeoutMs?: number }} */ o = {}) => {
      ran.push([file, ...args]);
      timeouts.push(o.timeoutMs);
      if (args.includes('--set-state')) onReady?.();
      if (args.includes('--kick')) return kicked;
      const out = args.includes('--file') ? args[args.indexOf('--out') + 1] : null;
      if (out) fs.writeFileSync(out, JSON.stringify({ car: CAR, train: TRAIN, lint: { ok: true, line: '#42 make-up: ready for the go (2 warnings)', warnings: ["## What's new is still the template's placeholder: right before the go; the conductor writes it before the release", 'no number in the go\'s Lanes: box'] } }));
      return { status: 0, stdout: '', stderr: '' };
    },
    gh: (/** @type {string[]} */ args) => (body != null && args.join(' ') === `issue view ${TRAIN} --repo ${REPO} --json body,url` ? issueSaid(body, { number: TRAIN }) : assert.fail(args.join(' '))),
    say: (/** @type {string} */ line) => said.push(line),
    ask: async () => false,
    settings: () => SETTINGS,
  };
  return { io, ran, said, timeouts, text: () => said.join('\n'), done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

const SETTLED = "✅ the trains' schedule read your configuration just now, so the go you give is checked against it";
const kickOf = (/** @type {{ io: { root: string } }} */ s) => [path.join(s.io.root, 'rational-trains', 'train', 'dispatch.sh'), '--kick', '--wait'];

const checkStepOf = (/** @type {boolean} */ green) => ({ id: 'check', title: 'The check', detect: () => ({}), questions: () => [], apply: () => ({ lines: green ? [] : [{ mark: '❌', text: 'an item' }], status: green ? 0 : 1, commands: [] }) });

// protects: no proof while the check is red; filed on the yes; unticked boxes mark nothing ready, ticked and a yes calls ready once
test('#207 the step in the wizard: offered after a green check, filed on a yes, ready once on ticked boxes and a yes', async () => {
  const red = standIn();
  const quiet = journal({ train: null });
  assert.equal(await main([], { io: /** @type {any} */ (red.io), steps: [/** @type {any} */ (checkStepOf(false)), proofStep({ read: quiet.read, check: async () => assert.fail('the check ran twice') })] }), 1);
  assert.match(red.text(), /➖ not offered while the check reports a ❌/);
  assert.deepEqual(quiet.reads, []);
  red.done();

  const first = standIn();
  const steps = [/** @type {any} */ (checkStepOf(true)), proofStep({ read: journal({ train: null }).read })];
  assert.equal(await main([], { io: /** @type {any} */ (first.io), steps }), 1);
  assert.match(first.text(), /not run: it waits for your yes \(--yes proof\.file\)/);
  assert.deepEqual(first.ran, []);
  assert.equal(await main(['--yes', 'proof.file'], { io: /** @type {any} */ (first.io), steps: [checkStepOf(true), proofStep({ read: journal({ train: null }).read })] }), 1);
  assert.equal(first.ran.filter((r) => r.includes('--file')).length, 1);
  assert.ok(first.text().includes(`✅ the train filed, issue 42, the car its one sub-issue, no box ticked\n✅ the train's make-up check: #42 make-up: ready for the go (2 warnings)\n⚠️ ## What's new is still the template's placeholder: right before the go; the conductor writes it before the release. Expected on a proof train, and it does not hold your go\n⚠️ no number in the go's Lanes: box. Not expected on a proof train; it does not hold your go, but read it before you tick\n${SETTLED}\n⏳ Read the train's issue and tick its go boxes yourself, in its "Before the start: the owner's go" section: https://github.com/${REPO}/issues/${TRAIN}#before-the-start-the-owners-go (issue ${TRAIN} is the train, not its car); then run this step again.`), first.text());
  first.done();

  const unticked = standIn({ body: goBody(false) });
  assert.equal(await main(['--only', 'proof', '--yes', 'proof.ready'], { io: /** @type {any} */ (unticked.io), steps: [proofStep({ read: journal().read, check: async () => [] })] }), 1);
  assert.match(unticked.text(), /⏳ the go: yours, and not given yet, as the train's issue reads now\./);
  assert.deepEqual(unticked.ran, [kickOf(unticked)], 'no ready, only the tick before the go is asked');
  assert.match(unticked.text(), /--yes proof\.ready: no step returned that command/);
  unticked.done();
  const unread = standIn();
  assert.equal(await main(['--only', 'proof'], { io: /** @type {any} */ (unread.io), steps: [proofStep({ read: journal().read, check: async () => [] })] }), 1);
  assert.match(unread.text(), /⏳ the go: yours, and not given yet, as the schedule last read it \(the train's issue could not be read now\)\./);
  unread.done();

  const ticked = standIn({ body: goBody(true) });
  assert.equal(await main(['--only', 'proof', '--yes', 'proof.ready'], { io: /** @type {any} */ (ticked.io), steps: [proofStep({ read: journal().read, check: async () => [], now: () => new Date(2026, 10, 4, 10, 50) })] }), 1);
  assert.deepEqual(ticked.ran.map((r) => r.slice(2)), [['--set-state', String(TRAIN), 'ready']], 'the boxes ticked since the last tick: ready on the yes');
  assert.match(ticked.text(), /✅ the go: every box ticked\nonce it is ready, start it now, or let the schedule pick it up\? The trains' dispatcher checks the signal 3 times an hour \(:10, :30, :50\); it is 10:50 now, its next check at 11:10\. Now: the tick below runs that check at once; later: the schedule starts it at 11:10\n/);
  ticked.done();
  const revoked = standIn({ body: goBody(false) });
  assert.equal(await main(['--only', 'proof', '--yes', 'proof.ready'], { io: /** @type {any} */ (revoked.io), steps: [proofStep({ read: journal({ go: 'xxxxxx' }).read, check: async () => [] })] }), 1);
  assert.deepEqual(revoked.ran.filter((r) => r.includes('--set-state')), [], 'a box unticked since the last tick wins over the journal');
  assert.match(revoked.text(), /⏳ the go: yours, and not given yet, as the train's issue reads now\./);
  revoked.done();

  const moved = journal({ go: 'xxxxxx' });
  const go = standIn({ onReady: () => moved.move('ready') });
  assert.equal(await main(['--only', 'proof', '--yes', 'proof.ready'], { io: /** @type {any} */ (go.io), steps: [proofStep({ read: moved.read, check: async () => [] })] }), 1);
  assert.deepEqual(go.ran.map((r) => r.slice(1)), [[path.join(go.io.root, 'rational-trains', 'train', 'signal.mjs'), '--set-state', String(TRAIN), 'ready']]);
  assert.deepEqual(go.timeouts, [10 * 60_000], "--set-state's budget with its go read first (#1855), never the wizard's 30 s (#557)");
  assert.match(go.text(), /dispatch\.sh --kick 42 {3}\(yours to run: the trains' schedule's tick now, which starts it on a green signal; or wait for its next run\)/, '#1105: --start refuses a green signal');
  assert.ok(!go.text().includes('--start'), go.text());
  assert.match(go.text(), /\n✅ the train: ready\nstart it now, or let the schedule pick it up\? The trains' dispatcher checks the signal 3 times an hour \(:10, :30, :50\); it is \d\d:\d\d now, its next check at \d\d:\d0\./, '#1183 read back from the journal after the yes, with the question the kick answers');
  assert.ok(!go.text().includes('❌'), go.text());
  go.done();

  const stuck = standIn();
  assert.equal(await main(['--only', 'proof', '--yes', 'proof.ready', '--json'], { io: /** @type {any} */ (stuck.io), steps: [proofStep({ read: journal({ go: 'xxxxxx' }).read, check: async () => [] })] }), 1);
  assert.match(JSON.parse(stuck.text()).unfinished.join('\n'), /^the train: still a draft in the trains' records after it was marked ready, so the schedule does not start it: `node \S*train\/setup\/wizard\.mjs --only proof --yes proof\.ready` marks it again$/, 'a ready that wrote nothing is ❌, never a ✅ go (#557)');
  stuck.done();

  const arrived = standIn();
  assert.equal(await main(['--only', 'proof'], { io: /** @type {any} */ (arrived.io), steps: [proofStep({ read: journal({ train: 'arrived', stages: RUNGS.map((r) => r.stage) }).read, check: async () => [] })] }), 0);
  assert.match(arrived.text(), /✅ the merge: merged\n✅ proved: the train has arrived/);
  assert.ok(!arrived.text().includes('Watch it'), arrived.text());
  arrived.done();
});

// protects: [1855-02d467] a go asked for before the station read the configuration as it stands, so the first tick after the go records it unestablished
test("[1855-02d467] the schedule's tick reads the configuration before the go is asked, at the filing and at each reading of an unticked go, and says when it could not", async () => {
  const filing = standIn();
  assert.equal(await main(['--yes', 'proof.file'], { io: /** @type {any} */ (filing.io), steps: [/** @type {any} */ (checkStepOf(true)), proofStep({ read: journal({ train: null }).read })] }), 1);
  assert.deepEqual([filing.ran.length, filing.ran[1], filing.timeouts[1]], [2, kickOf(filing), 10 * 60_000], 'after the filing, before the go is asked');
  assert.ok(filing.text().includes(`${SETTLED}\n⏳ Read the train's issue and tick its go boxes yourself`), filing.text());
  filing.done();

  const unticked = standIn({ body: goBody(false) });
  assert.equal(await main(['--only', 'proof'], { io: /** @type {any} */ (unticked.io), steps: [proofStep({ read: journal().read, check: async () => [] })] }), 1);
  assert.ok(unticked.text().includes(`${SETTLED}\n⏳ the go: yours, and not given yet`), unticked.text());
  unticked.done();

  const ticked = standIn({ body: goBody(true) });
  assert.equal(await main(['--only', 'proof'], { io: /** @type {any} */ (ticked.io), steps: [proofStep({ read: journal().read, check: async () => [] })] }), 1);
  assert.deepEqual(ticked.ran, [], 'a go given is never read against a configuration read after it');
  ticked.done();

  const paused = standIn({ body: goBody(false), kicked: { status: 1, stdout: 'paused since 2026-11-29T13:00:00.000Z: no tick kicked; nothing starts until --resume\n', stderr: '' } });
  assert.equal(await main(['--only', 'proof'], { io: /** @type {any} */ (paused.io), steps: [proofStep({ read: journal().read, check: async () => [], now: () => new Date(2026, 10, 4, 10, 50) })] }), 1);
  assert.ok(paused.text().includes("⚠️ the trains' schedule could not read your configuration now (paused since 2026-11-29T13:00:00.000Z: no tick kicked; nothing starts until --resume): a go given before its next run, at 11:10, may have to be given again\n⏳ the go: yours"), paused.text());
  paused.done();
});

// protects: [1855-66bd04] a proof marked ready whose go waits for the next tick or a hand-run ingest, and a reading after it silent on the go
test('[1855-66bd04] proof.ready is --set-state ready, which reads the go into the journal first; the reading after it says the go the records hold', async () => {
  const plan = coveredOf(new Map());
  const grant = [{ input: 'go_edit', value: 'E' }, { input: 'go_grant:E', value: grantValue({ digest: digestOf(plan), at: '2026-11-29T13:57:32Z', by: LOGIN }) }, { input: 'go_plan:E', value: JSON.stringify(Object.fromEntries(plan)) }];
  const moved = journal({ go: 'xxxxxx', inputs: grant });
  const at = standIn({ onReady: () => moved.move('ready') });
  assert.equal(await main(['--only', 'proof', '--yes', 'proof.ready'], { io: /** @type {any} */ (at.io), steps: [proofStep({ read: moved.read, check: async () => [] })] }), 1);
  const [ready] = at.ran;
  assert.deepEqual(ready.slice(-3), ['--set-state', String(TRAIN), 'ready']);
  /** @type {number[]} */
  const read = [];
  await refreshAfter(TRAIN, String(ready.at(-1)), { go: (n) => (read.push(n), ''), snapshot: async () => null, say: () => {} })();
  assert.deepEqual(read, [TRAIN], 'the move it makes reads the go from GitHub into the journal first');
  assert.ok(!at.ran.flat().some((a) => a.includes('ingest.mjs')) && !at.text().includes('ingest.mjs'), 'no ingest run, nor one left to run by hand');
  assert.ok(at.text().includes(`✅ the go, as the trains' records hold it: given by @${LOGIN} at 2026-11-29T13:57:32Z (edit E), plan digest ${digestOf(plan)}, unchanged since\n✅ the train: ready\n`), at.text());
  at.done();

  const lost = journal({ train: 'ready', inputs: [grant[0], { input: 'go_grant:E', value: 'unestablished at 2026-11-29T13:57:32Z by owner: the configuration was not read the same from before the go until now' }] });
  const red = standIn();
  assert.equal(await main(['--only', 'proof'], { io: /** @type {any} */ (red.io), steps: [proofStep({ read: lost.read, check: async () => [] })] }), 1);
  assert.match(red.text(), /⚠️ the go, as the trains' records hold it: train #42's go is unestablished at 2026-11-29T13:57:32Z by owner: .*: the go approves a plan, not a train: tick `Plan digest: [0-9a-f]{16}` under "Before the start", one line; or untick one box and tick it again/);
  red.done();
});

// protects: #1187 the arrival ends the install with the finale: the facts read, the analysers first, the phrases to say, the glossary (#1573), only the switches still off
test('#1187 the arrived proof closes the install with the finale', async () => {
  const at = standIn();
  const steps = [proofStep({ read: journal({ train: 'arrived', stages: RUNGS.map((r) => r.stage) }).read, check: async () => [] })];
  assert.equal(await main(['--only', 'proof'], { io: /** @type {any} */ (at.io), steps }), 0);
  const text = at.text();
  assert.ok(text.includes('✅ proved: the train has arrived\n🎉 Congratulations: Rational Trains is installed and proved. Train 42 arrived, version 0.5.4 released\n'), text);
  for (const said of ["the trains' schedule (:10, :30, :50, every hour) and the watchdog", '`tw`', 'shows every train\nEvery train on one page, with what waits for you and their quality: `/rational-trains:factory` in Claude Code, the Factory Center in your browser\n', 'Your next step: install the code analysers (`node ', 'train/analysers.mjs` prints the commands)', '"form a train from issue #N" (the train-groom skill)', 'say "train-polish"', `The words the trains use, each with one meaning: https://github.com/${PUBLIC_SOURCE}/blob/main/docs/glossary.md (a product's copy carries no docs/)\n`, 'its trains tools find the installation at their next call', PAGE, 'train/update.mjs --check', 'train/uninstall.mjs --root . --dry-run']) assert.ok(text.includes(said), said);
  assert.match(text, /Not on yet, when you want them: Train Guard's board: `node \S+ --only deployment`\npushes are off \(WATCHDOG_NOTIFY_CMD unset; no NTFY_TOPIC in ~\/\.config\/rt-train\/notify\.env\): .* --only machine-install\nEnjoy building!\n/);
  assert.match(text, /without them the trains skip those checks\nOff, so the trains neither pass nor fail them: lint, format, typecheck, .* says why\)\. Your first train puts a break-in car first that switches them on \(train-groom\); any other train but the proof waits for you to switch each on, or record the owner's decision \(.*\)\n/);
  assert.ok(text.indexOf('Your next step') < text.indexOf('How to work from here'), 'the analysers come first');
  at.done();
  const all = standIn();
  fs.mkdirSync(path.join(all.io.home, '.config', 'rt-train'), { recursive: true });
  fs.writeFileSync(path.join(all.io.home, '.config', 'rt-train', 'notify.env'), 'NTFY_TOPIC=topic\n');
  const values = { boardNumber: '7', notifyCommand: 'notify.sh', carReviewers: 'sonnet,kimi_agentic', lint: 'cmd:true', formatCheck: 'cmd:true', typecheck: 'cmd:true', analysisClasses: 'classes.json', testExecutor: 'local' };
  fs.writeFileSync(path.join(all.io.root, 'classes.json'), JSON.stringify(Object.fromEntries(ANALYSIS_CLASSES.map((c) => [c.id, { inapplicable: 'a stand-in' }]))));
  const on = { ...all.io, settings: () => ({ ...SETTINGS, get: (/** @type {string} */ k) => values[/** @type {keyof typeof values} */ (k)] ?? SETTINGS.get(k) }) };
  assert.equal(await main(['--only', 'proof'], { io: /** @type {any} */ (on), steps }), 0);
  assert.ok(!all.text().includes('Not on yet') && !all.text().includes('Off, so') && all.text().includes('shows every train\n') && all.text().includes('--dry-run`\nEnjoy building!\n'), all.text());
  all.done();
});

const WATCH = `Watch it: \`tw\` in a terminal, every train on this machine in one dashboard, or \`/rational-trains:factory\` in Claude Code, the Factory Center in your browser; both only read\nthe train's issue: https://github.com/${REPO}/issues/${TRAIN}`;

// protects: #1181 the filing and every reading before the arrival end with tw, the train's link, and the board's only when RT_BOARD_NUMBER names one
test('#1181 the proof ends with how to watch it: tw, the train, the board when there is one', async () => {
  const first = standIn();
  const steps = () => [/** @type {any} */ (checkStepOf(true)), proofStep({ read: journal({ train: null }).read })];
  assert.equal(await main(['--yes', 'proof.file'], { io: /** @type {any} */ (first.io), steps: steps() }), 1);
  assert.ok(first.text().includes(`⏳ Read the train's issue and tick its go boxes yourself, in its "Before the start: the owner's go" section: https://github.com/${REPO}/issues/${TRAIN}#before-the-start-the-owners-go (issue ${TRAIN} is the train, not its car); then run this step again.\n${WATCH}`), first.text());
  assert.doesNotMatch(first.text(), /^Train Guard's board: /m, 'no board: no line');
  first.done();

  const board = standIn();
  const shown = { ...board.io, settings: () => ({ ...SETTINGS, get: (/** @type {string} */ k) => (k === 'boardNumber' ? '7' : SETTINGS.get(k)) }) };
  const url = `https://github.com/orgs/${VALUES.repoOwner}/projects/7`;
  shown.gh = (/** @type {string[]} */ args) => (args.join(' ') === `project view 7 --owner ${VALUES.repoOwner} --format json --jq .url` ? `${url}\n` : assert.fail(args.join(' ')));
  assert.equal(await main(['--only', 'proof'], { io: /** @type {any} */ (shown), steps: [proofStep({ read: journal({ train: 'running' }).read, check: async () => [] })] }), 1);
  assert.ok(board.text().includes(`⏳ not proved yet: it is, once the train has arrived\n`) && board.text().includes(`Enjoy building!\n${WATCH}\nTrain Guard's board: ${url}`), board.text());
  shown.gh = () => assert.fail('gh down');
  assert.equal(await main(['--only', 'proof'], { io: /** @type {any} */ (shown), steps: [proofStep({ read: journal({ train: 'running' }).read, check: async () => [] })] }), 1);
  assert.ok(board.text().includes(`Train Guard's board: \`gh project view 7 --owner ${VALUES.repoOwner} --web\``), board.text());
  board.done();
});

// protects: a login the template already names fills its heading, and the journal read is the --root checkout's own copy's
test('#207 a login of Owner fills the heading, and the journal is read through the root\'s own copy', async () => {
  const template = fs.readFileSync(path.join(REPO_ROOT, TEMPLATE), 'utf8');
  assert.match(trainBody(template, { car: 1, version: '1.0.0', sha: SHA, mainVersion: '0.0.0', login: 'Owner', date: '2026-11-04' }), /^## Authority \(Owner, <date of the go>\)$/m);
  const other = standIn();
  fs.mkdirSync(path.join(other.io.root, 'rational-trains', 'quality'), { recursive: true });
  fs.writeFileSync(path.join(other.io.root, 'rational-trains', 'quality', 'journal-sync.mjs'), "process.stdout.write('[]\\n');\n");
  assert.equal(await main(['--only', 'proof'], { io: /** @type {any} */ (other.io), steps: [proofStep({ check: async () => [] })] }), 1);
  assert.match(other.text(), /not run: it waits for your yes \(--yes proof\.file\)/);
  other.done();
});
