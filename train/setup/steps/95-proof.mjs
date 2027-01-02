// @ts-check
// node rational-trains/train/setup/steps/95-proof.mjs --file --out <file>   the step's yes command: files the proof car and its train, the result as JSON in <file>
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { loadFacts, productLabel } from '../../../lib/product.mjs';
import { chosenHost, hostFor, portsAt, sourceHost, valueOf } from '../../../lib/code-host/hosts.mjs';
import { ownLogin } from '../../../lib/code-host/words.mjs';
import { takeOwnGit } from '../../../lib/code-host/own-git.mjs';
import { minutesOf } from '../../../lib/launchd.mjs';
import { CAR_GATING_REVIEWER, ENV_FILE, googleCloudOff, isMainModule, loadSettings, localFilesOf, MACHINE_DIR, PRODUCT_FILE, REGISTRY, REPO_ROOT } from '../../../lib/settings.mjs';
import { PIN_FILE } from '../../../lib/pin.mjs';
import { PUBLIC_SOURCE, SYSTEM_FOLDER, systemFolderOf, systemPrefix, systemRoot } from '../../../lib/system-root.mjs';
import { bqMs } from '../../../lib/time.mjs';
import { ofRepo } from '../../../quality/journal.mjs';
import { querySync } from '../../../quality/journal-sync.mjs';
import { checksHere, decidedSaid, heldSaid, LIFT } from '../../../lib/seams/check-decisions.mjs';
import { checkDeployment, defaultIo, MARK } from '../../deployment.mjs';
import { pushesOff } from '../../push-verdict.mjs';
import { SCHEDULE, scheduleOf } from '../../../lib/schedule.mjs';
import { releaseFiles } from '../../release-files.mjs';
import { PROOF_SHORT, WHATS_NEW_PENDING } from '../../plan-lint.mjs';
import { goTicked } from '../../signal.mjs';
import { goVerdict } from '../../plan-digest.mjs';
import { GO_SECTION, goLink } from '../../go-record.mjs';
import { qualityOff } from '../../../quality/record.mjs';
import { next, trainLine, written } from '../../versions.mjs';
import { orcaOffer } from '../../orca-offer.mjs';
import { AGAIN } from './40-product.mjs';
import { failedItems, plainWords } from './90-check.mjs';

const SHORT = PROOF_SHORT;
export const PAGE = 'docs/rational-trains.md';
export const CAR_TITLE = `Document the Rational Trains installation (${PAGE})`;
export const TEMPLATE = '.github/ISSUE_TEMPLATE/autopilot-train.md';
const SELF = fileURLToPath(import.meta.url);
const WAIT = '⏳';
const GOAL = `Prove this installation of Rational Trains with one small real car, the page \`${PAGE}\`, built, tested, reviewed and merged like any car.`;
const WIZARD = `node ${systemPrefix()}train/setup/wizard.mjs`;
const Q = (/** @type {string} */ view) => `\`{{project}}.{{dataset}}.${view}\``;
const FACTORY = '`/rational-trains:factory` in Claude Code, the Factory Center in your browser';
/** #2201: the round a green check ends with while the proof is still to come. */
const CHECKED = 'installed and checked, the proof still to come';

/** Each a stage of STAGES (quality/reviews.mjs), the car's journal events. */
export const RUNGS = Object.freeze([
  { name: 'the build', stage: 'pr_opened', waits: "the car's pull request" },
  { name: 'the tests', stage: 'tests_end', waits: 'a test run whose verdict is PASSED' },
  { name: 'the review', stage: 'review_landed', waits: "Sonnet's review, its gate PASS" },
  { name: 'the report', stage: 'round_recorded', waits: 'the car report' },
  { name: 'the merge', stage: 'merged', waits: "the merge, made for you once you tick the train's Authority box" },
]);

/** @typedef {{ mark: string, text: string }} Line @typedef {(sql: string) => Record<string, any>[]} Read */

/** @param {string | null} root */
const systemIn = (root) => (root ? ([path.join(root, SYSTEM_FOLDER), root].find((dir) => fs.existsSync(path.join(dir, 'train', 'dispatch.sh'))) ?? null) : null);

/** Names, places and switches only: never a secret's value. @param {import('../../../lib/settings.mjs').Settings} s @param {string} [root] */
function installationFacts(s, root = REPO_ROOT) {
  const deployment = s.get('deployment') ?? null;
  return {
    version: fs.existsSync(path.join(root, PIN_FILE)) ? `the release that \`${PIN_FILE}\` names` : `the one in \`${path.posix.join(systemFolderOf(root), 'VERSION')}\``,
    deployment: deployment ?? 'the first deployment (RT_DEPLOYMENT unset)',
    journal: googleCloudOff(s) ? 'local: the journal in SQLite and the tests on this machine (RT_GCP_PROJECT=none)' : `cloud: the journal in BigQuery (project ${s.get('project')}, dataset ${s.get('dataset')}), the tests in Cloud Build`,
    carReviewers: s.get('carReviewers') ?? CAR_GATING_REVIEWER,
    closeoutReviewers: s.get('closeoutReviewers') ?? 'claude',
    telemetry: s.get('telemetry') ?? 'off',
    dispatchFile: `~/.config/${MACHINE_DIR}/${localFilesOf(deployment)[0]}`,
  };
}

/** @param {ReturnType<typeof installationFacts>} f @param {string} [rt] */
export const carBody = (f, rt = systemPrefix()) =>
  [
    '**Developer effort:** medium',
    '',
    'The reason: one page of docs, written from the facts below; the care is to say each one and to name no secret.',
    '',
    '**Size:** about 0 code lines (docs only)',
    '',
    '## Why',
    '',
    'The proof that this installation of Rational Trains works end to end: one small real car on the full path, its tests, its review, its report and its merge, which the conductor makes once you tick the Authority box of its train. The setup wizard filed it, as its last step.',
    '',
    '## What',
    '',
    `A page \`${PAGE}\` that describes this installation, from these facts (the setup wizard read them; no secret's value is among them):`,
    '',
    `- the system's version: ${f.version} (the page says where it is held, never the number, which the next update changes)`,
    `- the deployment: ${f.deployment}`,
    `- cloud or local: ${f.journal}`,
    `- the reviewers: per car \`${f.carReviewers}\` (RT_CAR_REVIEWERS), per train \`${f.closeoutReviewers}\` (RT_CLOSEOUT_REVIEWERS)`,
    `- telemetry: ${f.telemetry} (RT_TELEMETRY)`,
    `- where each settings file lives: \`${ENV_FILE}\` at the checkout's root (this machine's, never committed), \`${PRODUCT_FILE}\` beside it (the product's, committed), \`${f.dispatchFile}\` (the dispatcher's), \`${rt}settings.defaults.conf\` (the system's defaults)`,
    `- how a train starts: formed from \`${TEMPLATE}\` (the \`train-groom\` skill), its go boxes ticked by you, then \`node ${rt}train/signal.mjs --set-state <train> ready\`; the dispatcher starts it on its next green tick, or \`${rt}train/dispatch.sh --kick <train>\` runs that tick now`,
    `- how to update: \`node ${rt}train/update.mjs --check\` shows what an update would do; without \`--check\` it opens the update's pull request and merges it on your yes`,
    `- which steps stay yours: every train's go boxes (ticking Authority hands the train's merges and its release to the conductor; leave it unticked to merge by hand), the keys in \`${ENV_FILE}\`, and the commands the setup wizard prints as yours (billing, a project, an identity, every role) or runs only from your own terminal`,
    '',
    'The developer never runs any of these commands: the page names them.',
    '',
    '## Done when',
    '',
    `- [ ] \`${PAGE}\` exists and says each of the facts above.`,
    "- [ ] The car's tests and review pass.",
    '',
  ].join('\n');

/** @typedef {{ short: string, goal: string, kind: 'standard' | 'cart', lanes: string, later: string }} Shape @typedef {{ number: number, title: string, touches: string }} Row */
const PROOF = Object.freeze(/** @type {Shape} */ ({ short: SHORT, goal: GOAL, kind: 'standard', lanes: "1, the train's one car", later: 'the proof train has one car' }));

/**
 * Every blank the template leaves for the forming, filled; What's new stays the conductor's.
 * @param {string} template @param {{ car?: number, rows?: Row[], shape?: Shape, version: string, sha: string, mainVersion: string, login: string, date: string }} o
 */
export function trainBody(template, { car = 0, rows = [{ number: car, title: CAR_TITLE, touches: PAGE }], shape = PROOF, version, sha, mainVersion, login, date }) {
  /** @type {[string | RegExp, string][]} */
  const fills = [
    [/^---\n[\s\S]*?\n---\n+/, ''],
    [/^<!--[\s\S]*?-->\n+/, ''],
    ['<YYYY-MM-DD>', date],
    ['`<sha>`', `\`${sha}\``],
    [/v<its [A-Z]+>/, `v${mainVersion}`],
    ['Open PRs: <none, or which>', 'Open PRs: none named (the setup wizard formed this train)'],
    ["worktrees: <none, or which; they are not touched>", 'worktrees: none'],
    [/^(\*\*Kind:\*\* )standard$/m, `$1${shape.kind}`],
    [/(\*\*Short name:\*\* )<[^>]*>/, `$1${shape.short}`],
    [/(\*\*Version:\*\* )<[^>]*>/, `$1${version}`],
    [/<What the train delivers[^>]*>/, shape.goal],
    ['<none, or the list>', 'none'],
    [/\*\*Lanes: <[^>]*>\*\*/, `**Lanes: ${shape.lanes}**`],
    [/^- \[ \] \*\*Flags removed:\*\*.*\n- \[ \] \*\*Flags changed:\*\*.*\n/m, ''],
    [/^- \[ \] <Any other decision.*\n/m, ''],
    [/^## Authority \([^,<]+, /m, `## Authority (${login}, `],
    [/^\| 1 \| #<n>.*\n\| — \| \*\*cut line\*\*.*\n/m, rows.map((r, i) => `| ${i + 1} | #${r.number}: ${r.title} | — | \`${r.touches}\` | medium (issue) | ⏳ |\n`).join('')],
    ['- <issue>: <why not now>', `- nothing: ${shape.later}.`],
    ['<none expected, or which>', 'none expected'],
  ];
  return fills.reduce((text, [from, to]) => {
    const filled = text.replace(from, to);
    if (typeof from === 'string' ? !text.includes(from) : !from.test(text)) throw new Error(`${TEMPLATE} has no ${String(from).slice(0, 40)}: it is not the template this step fills`);
    return filled;
  }, template);
}

/** @param {string[]} args */
const gitIn = (args) => spawnSync('git', ['-C', REPO_ROOT, ...args], { encoding: 'utf8', timeout: 60_000 });
/** @param {string} file @param {string[]} args */
const nodeRun = (file, args) => spawnSync(process.execPath, [path.join(systemRoot(), file), ...args], { encoding: 'utf8', timeout: 5 * 60_000 });

/**
 * @typedef {{ gh?: import('../../../lib/code-host/hosts.mjs').Runner, host?: import('../../../lib/code-host/hosts.mjs').Adapter, git?: typeof gitIn, run?: typeof nodeRun, settings?: any, root?: string, env?: Record<string, string | undefined>, now?: Date, versionFile?: string | null }} FileOptions
 * @typedef {{ open: { number: number, title: string }[], create: (title: string, body: string) => number, gh: import('../../../lib/code-host/hosts.mjs').Runner, repo: string, milestone: string, label: string, got: Record<string, any> }} CarsContext
 * @typedef {{ shape: Shape, bodies: string[], cars: (c: CarsContext) => Row[] }} Spec
 */

/** The Authority's name where the factory files as an account of its own, which gives none (#2966): the first of those who do; null: whoever files it. @param {{ host: import('../../../lib/code-host/hosts.mjs').Adapter, settings: any, env: Record<string, string | undefined> }} o */
const whoGives = ({ host, settings, env }) => (ownLogin(host, { env, settings }) == null ? null : settings.get('owners')?.split(',')[0].trim() || null);

/**
 * A train of `spec`'s cars, filed and linked, every go box unticked; throws, with what it filed so far in `got`.
 * @param {FileOptions} o @param {Record<string, any>} got @param {(settings: any) => Spec} specOf
 */
export function fileTrain({ settings = loadSettings(), host = chosenHost(settings), gh = host.runner, git = gitIn, run = nodeRun, root = REPO_ROOT, env = process.env, now = new Date(), versionFile = releaseFiles().version }, got, specOf) {
  const spec = specOf(settings);
  const repo = `${settings.get('repoOwner')}/${settings.get('repoName')}`;
  const { commands } = host.setup;
  // A limit is waited out, as it always was: a train half filed is worse than one filed late.
  const patient = (/** @type {string[]} */ args, /** @type {string | undefined} */ input, /** @type {object | undefined} */ opts) => gh(args, input, { ...opts, waits: undefined });
  const { tracker } = portsAt(host, repo, { gh: patient, env });
  const open = valueOf(tracker.issues({ state: 'open', limit: 500 }, ['number', 'title']));
  const filed = open.find((i) => i.title.startsWith(`Autopilot train: ${spec.shape.short} `));
  if (filed) throw new Error(`the proof train is filed already, issue ${filed.number}: once its car is its sub-issue, \`node ${systemPrefix()}train/signal.mjs --set-state ${filed.number} draft\` records it; or close both, ${AGAIN}`);
  const login = whoGives({ host, settings, env }) ?? valueOf(tracker.account()).login;
  const milestone = valueOf(tracker.milestones())[0]?.title;
  if (!milestone) throw new Error(`${repo} has no open milestone, and a car and its train are filed in one: \`${commands.createMilestone(repo)}\` opens one, ${AGAIN}`);
  const said = (/** @type {string[]} */ args) => {
    const r = git(args);
    if (r.status !== 0) throw new Error(`git ${args[0]} failed (exit ${r.status}), so origin/main could not be read: git -C ${REPO_ROOT} fetch origin main, ${AGAIN}`);
    return String(r.stdout).trim();
  };
  said(['fetch', '-q', 'origin', 'main']);
  const sha = said(['rev-parse', 'origin/main']);
  const mainVersion = said(['show', `${sha}:${versionFile}`]);
  const line = trainLine((key) => settings.get(key));
  const version = spec.shape.kind === 'cart' ? written(next(mainVersion, { kind: 'manual', line }), line) : written(next(mainVersion, { kind: 'train', line }), line).replace(/^(\d+\.\d+\.\d+)\.0$/, '$1');
  const template = fs.readFileSync(path.join(root, TEMPLATE), 'utf8');
  const secrets = REGISTRY.filter((e) => e.secret).flatMap((e) => [env[e.variable], settings.atLevel(e.key, 'local')]).map((v) => String(v ?? '').trim()).filter((v) => v.length >= 8);
  const label = productLabel(loadFacts({ settings }).get);
  const create = (/** @type {string} */ title, /** @type {string} */ body) => {
    const made = tracker.createIssue({ title, body, labels: [label, 'P1'], milestone });
    if (made.ok === false && /^could not read the new issue's number/.test(made.reason)) throw new Error(`${commands.newIssue} named no issue for "${title}": ${commands.signInState} says why, ${AGAIN}`);
    return valueOf(made).number;
  };
  const fill = (/** @type {Row[] | undefined} */ rows) => trainBody(template, { rows, shape: spec.shape, version, sha, mainVersion, login, date: now.toISOString().slice(0, 10) });
  if ([...spec.bodies, fill(undefined)].some((text) => secrets.some((v) => text.includes(v)))) throw new Error("the car or its train would hold a secret's value: nothing filed");
  const rows = spec.cars({ open, create, gh, repo, milestone, label, got });
  got.train = create(`Autopilot train: ${spec.shape.short} ${version} (${rows.map((r) => `#${r.number}`).join(', ')})`, fill(rows));
  for (const r of rows) valueOf(tracker.link(got.train, r.number));
  const draft = run('train/signal.mjs', ['--set-state', String(got.train), 'draft']);
  if (draft.status !== 0) throw new Error(`the train, issue ${got.train}, could not be recorded as a draft (exit ${draft.status}): \`node ${systemPrefix()}train/signal.mjs --set-state ${got.train} draft\`, ${AGAIN}`);
  const lint = run('train/plan-lint.mjs', ['--train', String(got.train), '--json']);
  const out = String(lint.stdout ?? '').trim().split('\n').at(-1) ?? '';
  /** @type {{ line?: string, sections?: { items: { level: string, text: string }[] }[] }} */
  const r = /^\{/.test(out) ? JSON.parse(out) : {};
  const warnings = (r.sections ?? []).flatMap((s) => s.items).filter((i) => i.level === 'warn').map((i) => plain(i.text));
  got.lint = { ok: lint.status === 0, line: r.line ?? (out || `plan-lint.mjs exit ${lint.status}`), ...(warnings.length ? { warnings } : {}) };
  return got;
}

/** @param {string} s */
const plain = (s) => s.replace(/\*\*|`/g, '');

/** Whether a make-up warning holds the proof train's go: none does, as no ⚠️ refuses. @param {string} warning */
const warningLine = (warning) =>
  warning === plain(WHATS_NEW_PENDING) ? `${warning}. Expected on a proof train, and it does not hold your go` : `${warning}. Not expected on a proof train; it does not hold your go, but read it before you tick`;

/** @param {FileOptions} [o] @param {{ car?: number, train?: number, lint?: { ok: boolean, line: string, warnings?: string[] } }} [got] */
export function fileProof(o = {}, got = {}) {
  return fileTrain(o, got, (settings) => {
    const body = carBody(installationFacts(settings, o.root));
    return {
      shape: PROOF,
      bodies: [body],
      cars: ({ open, create, got: g }) => [{ number: (g.car = open.find((i) => i.title === CAR_TITLE)?.number ?? create(CAR_TITLE, body)), title: CAR_TITLE, touches: PAGE }],
    };
  });
}

/** @param {Read} read @param {number} car */
export function carRungs(read, car) {
  const opened = (/** @type {string} */ column) => `SELECT ${column} FROM ${Q('car_events_latest')} WHERE stage = 'issue_opened' AND detail = '#${car}' AND ${ofRepo()}`;
  const all = read(`SELECT event_id, pr, branch, stage, ts FROM ${Q('car_events_latest')} WHERE ${ofRepo()} AND (pr IN (${opened('pr')}) OR branch IN (${opened('branch')}))`);
  const newest = (/** @type {Record<string, unknown>[]} */ rows, /** @type {(r: Record<string, unknown>) => unknown} */ at) => [...rows].sort((a, b) => (bqMs(at(b)) ?? 0) - (bqMs(at(a)) ?? 0))[0];
  const openedAt = (/** @type {number} */ n) => bqMs(all.find((e) => e.stage === 'pr_opened' && Number(e.pr) === n)?.ts) ?? 0;
  const prs = [...new Set(all.filter((e) => e.stage === 'issue_opened').map((e) => Number(e.pr)).filter(Boolean))];
  const pr = prs.sort((a, b) => openedAt(b) - openedAt(a) || b - a)[0] ?? null;
  const latest = all.find((e) => e.stage === 'issue_opened' && Number(e.pr) === pr);
  const events = all.filter((e) => (e.pr == null ? e.branch === latest?.branch : Number(e.pr) === pr));
  const of = (/** @type {string} */ stage) => events.filter((e) => e.stage === stage);
  const runs = of('tests_end').map((e) => String(e.event_id).replace(/:tests_end$/, '')).filter((id) => /^[\w.-]+$/.test(id));
  const lastRun = runs.length ? newest(read(`SELECT verdict, started_at, recorded_at FROM ${Q('test_runs_latest')} WHERE run_id IN (${runs.map((id) => `'${id}'`).join(', ')}) AND ${ofRepo()}`), (r) => r.started_at ?? r.recorded_at) : null;
  const passed = lastRun?.verdict === 'PASSED';
  const reviews = pr && of('review_landed').length ? read(`SELECT gate, round FROM ${Q('review_runs_latest')} WHERE pr = ${pr} AND reviewer = '${CAR_GATING_REVIEWER}' AND ${ofRepo()}`) : [];
  const gate = String(reviews.sort((a, b) => Number(b.round) - Number(a.round))[0]?.gate ?? '');
  /** @type {Record<string, string | false>} */
  const done = { pr_opened: `PR #${pr}`, tests_end: passed && 'PASSED', review_landed: gate.startsWith('PASS') && `Sonnet's gate ${gate}`, round_recorded: 'the car report posted', merged: 'merged' };
  return RUNGS.map((r) => {
    const said = of(r.stage).length > 0 && done[r.stage];
    return said ? { mark: MARK.ok, text: `${r.name}: ${said}` } : { mark: WAIT, text: `${r.name}: waiting for ${r.waits}${r.stage === 'review_landed' && gate ? ` (now ${gate})` : ''}` };
  });
}

/** Null when GitHub could not be read. @param {import('../wizard.mjs').Io} io @param {number} train @returns {boolean | null} */
function issueGo(io, train) {
  try {
    const s = io.settings();
    return goTicked(train, { gh: io.gh, repo: `${s.get('repoOwner')}/${s.get('repoName')}` });
  } catch {
    return null;
  }
}

/** GitHub's page of the board, which knows whether its owner is a user or an organization. @param {import('../wizard.mjs').Io} io @param {string} owner @param {string} n */
function boardPage(io, owner, n) {
  try {
    const url = hostFor(io).boards?.projectView({ owner, number: n, key: 'url' }, { gh: io.gh }).trim();
    if (url && /^https:\/\/\S+$/.test(url)) return url;
  } catch {
    // unread: the command below opens it all the same
  }
  return `\`${hostFor(io).setup.commands.viewBoard(owner, n).join(' ')}\``;
}

/** #2302: the go asked by a link to the train's go section, naming the train's issue. @param {import('../wizard.mjs').Io} io @param {number} train */
export function tickAt(io, train) {
  let at = `issue ${train}`;
  try {
    const s = io.settings();
    at = goLink(`${s.get('repoOwner')}/${s.get('repoName')}`, train);
  } catch {
    // unread settings: the issue's number alone
  }
  return `Read the train's issue and tick its go boxes yourself, in its "${GO_SECTION}" section: ${at} (issue ${train} is the train, not its car); then run this step again.`;
}

/** #1181: how to watch the train, at its filing and on every reading until it arrives. @param {import('../wizard.mjs').Io} io @param {number} train @returns {Line[]} */
function watchIt(io, train) {
  const lines = [{ mark: '', text: `Watch it: \`tw\` in a terminal, every train on this machine in one dashboard, or ${FACTORY}; both only read` }];
  try {
    const s = io.settings();
    const owner = String(s.get('repoOwner'));
    lines.push({ mark: '', text: `the train's issue: ${hostFor(io).web(`${owner}/${s.get('repoName')}`).issue(train)}` });
    const board = String(s.get('boardNumber') ?? '');
    if (/^\d+$/.test(board)) lines.push({ mark: '', text: `Train Guard's board: ${boardPage(io, owner, board)}` });
  } catch {
    // unread settings: tw alone
  }
  return lines;
}

/** The person's optional switches still off, each with the run that turns it on. @param {import('../../../lib/settings.mjs').Settings} s @returns {string[]} */
function notYetOn(s) {
  const off = [];
  if (!/^\d+$/.test(String(s.get('boardNumber') ?? ''))) off.push(`Train Guard's board: \`${WIZARD} --only deployment\``);
  if (String(s.get('carReviewers') ?? CAR_GATING_REVIEWER) === CAR_GATING_REVIEWER) off.push(`more reviewers beside Sonnet: \`RT_CAR_REVIEWERS\` in ${PRODUCT_FILE}, changed in words, in a Claude Code session here, for example: "add another reviewer on every car"`);
  return off;
}

/** #2104, #2602: the checks off with the owner's decision on each, the pushes off, said with or without a proof train. @param {import('../wizard.mjs').Io} io @returns {Promise<{ checks: string[], pushes: string[] }>} */
async function saidOff(io) {
  try {
    const s = io.settings();
    const off = await checksHere({ root: io.root ?? undefined, settings: s, host: () => portsAt(hostFor(io), `${s.get('repoOwner')}/${s.get('repoName')}`, { gh: io.gh, env: io.env }).tracker });
    const pushes = pushesOff({ settings: s, home: io.home });
    const [held, decided] = [heldSaid(off), decidedSaid(off)];
    const checks = [
      ...(held ? [`Off, so the trains neither pass nor fail them: ${held} (\`node ${systemPrefix()}train/deployment.mjs --check\` says why). Your first train puts a break-in car first that switches them on (train-groom); any other train but the proof waits for you to ${LIFT}`] : []),
      ...(decided ? [`Off by the owner's decision: ${decided}`] : []),
    ];
    return { checks, pushes: pushes ? [pushes] : [] };
  } catch {
    return { checks: [], pushes: [] };
  }
}

/** #2260: this deployment's tick, as --install schedules it; unread settings read as the first's. @param {import('../wizard.mjs').Io} io */
function tickOf(io) {
  try {
    return scheduleOf(io.settings().get('deployment') ?? null);
  } catch {
    return SCHEDULE;
  }
}

/** #1187: the install's last word, once the proof train has arrived; #2104, #2201: or at once on a green check, the proof declined or still to come. @param {import('../wizard.mjs').Io} io @param {{ train?: number, version?: unknown, riding?: number }} [o] @returns {Promise<Line[]>} */
async function finale(io, { train, version, riding } = {}) {
  const rt = systemPrefix();
  const at = minutesOf(tickOf(io)).map((m) => `:${String(m).padStart(2, '0')}`).join(', ');
  const off = await saidOff(io);
  const texts = [
    train == null
      ? `🎉 Congratulations: Rational Trains is installed and checked${riding ? `. The proof train ${riding} still rides: \`${WIZARD} --only proof\` says it proved once it arrives` : ''}`
      : `🎉 Congratulations: Rational Trains is installed and proved. Train ${train} arrived${version ? `, version ${version} released` : ''}`,
    `Now running on this machine: the trains' schedule (${at}, every hour) and the watchdog that guards it, both green in the check; \`tw\` shows every train`,
    `Every train on one page, with what waits for you and their quality: ${FACTORY}`,
    `Your next step: install the code analysers (\`node ${rt}train/analysers.mjs\` prints the commands), so the trains set the baselines across your whole repository and hold them as ratchets from the next train on; without them the trains skip those checks`,
    ...off.checks,
    'How to work from here: development goes by release trains. File an issue, then say "form a train from issue #N" (the train-groom skill). Polish by hand in a local session; once the result is what you want, say "train-polish": it files the findings, pushes the branch as a draft PR and asks which train carries it',
    `The words the trains use, each with one meaning: ${sourceHost.web(PUBLIC_SOURCE).file('docs/glossary.md', 'main')} (a product's copy carries no docs/)`,
    "To ask about your trains in chat, ask in a Claude Code session here: its trains tools find the installation at their next call; a new session is needed only when the plugin's server was started on an older release",
    `What was installed: ${PAGE}; an update: \`node ${rt}train/update.mjs --check\`; a removal: \`node ${rt}train/uninstall.mjs --root . --dry-run\``,
  ];
  try {
    const off = notYetOn(io.settings());
    if (off.length) texts.push(`Not on yet, when you want them: ${off.join('; ')}`);
  } catch {
    // unread settings: no list of what is off
  }
  return [...texts, ...off.pushes, ...orcaOffer({ system: systemRoot(), env: io.env }), 'Enjoy building!'].map((text) => ({ mark: '', text }));
}

const hhmm = (/** @type {Date} */ at) => `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;

/** Local time: the crontab line and the LaunchAgent keep the same schedule. @param {Date} now @param {string} schedule */
function nextTick(now, schedule) {
  const minutes = minutesOf(schedule);
  const at = new Date(now);
  at.setMinutes(minutes.find((m) => m > now.getMinutes()) ?? minutes[0] + 60, 0, 0);
  return hhmm(at);
}

/** #1855: the schedule's tick, waited for before the go is asked, so the go binds to the configuration as it stands. @param {import('../wizard.mjs').Io} io @param {string | null} system @param {Date} now @returns {Line} */
function settled(io, system, now) {
  const r = system ? io.run(path.join(system, 'train', 'dispatch.sh'), ['--kick', '--wait'], { timeoutMs: 10 * 60_000 }) : null;
  if (r?.status === 0) return { mark: MARK.ok, text: "the trains' schedule read your configuration just now, so the go you give is checked against it" };
  const why = r ? `${r.stdout}\n${r.stderr}`.split('\n').map((l) => l.trim()).find(Boolean) ?? `exit ${r.status}` : "your product's folder holds no copy of Rational Trains to run it from";
  return { mark: MARK.warn, text: `the trains' schedule could not read your configuration now (${why}): a go given before its next run, at ${nextTick(now, tickOf(io))}, may have to be given again` };
}

/** #1855: a train read ready says the go its records hold, as the start reads it. @param {import('../wizard.mjs').Io} io @param {string} state @param {Map<string, string>} inputs @param {number} train @returns {Line[]} */
function goHeld(io, state, inputs, train) {
  if (state !== 'ready' || qualityOff(io.env)) return [];
  const v = goVerdict(inputs, { train });
  return [{ mark: v.ok ? MARK.ok : MARK.warn, text: `the go, as the trains' records hold it: ${v.text}` }];
}

/** #1183: the first ride is the tutorial, so the tick now is a question with the schedule it skips. @param {Date} now @param {string} schedule */
function startNow(now, schedule) {
  const at = minutesOf(schedule).map((m) => `:${String(m).padStart(2, '0')}`);
  return `start it now, or let the schedule pick it up? The trains' dispatcher checks the signal ${at.length} times an hour (${at.join(', ')}); it is ${hhmm(now)} now, its next check at ${nextTick(now, schedule)}. Now: the tick below runs that check at once; later: the schedule starts it at ${nextTick(now, schedule)}`;
}

/** @param {{ read?: Read, check?: (root: string | null) => Promise<{ label: string }[]>, now?: () => Date }} [o] @returns {import('../wizard.mjs').Step} */
export function proofStep({ read, check = async (root) => failedItems(await checkDeployment(defaultIo({ root }))), now = () => new Date() } = {}) {
  /** @type {WeakMap<object, string>} */
  const outs = new WeakMap();
  /** The runs whose reading printed the checked finale: a reading after the run's commands says it no more (#2201). @type {WeakSet<object>} */
  const finished = new WeakSet();
  /** @param {object} facts @param {import('../wizard.mjs').Io} io @param {number} [riding] @returns {Promise<Line[]>} */
  const checkedOnce = async (facts, io, riding) => (finished.has(facts) ? [] : (finished.add(facts), finale(io, { riding })));
  /** @param {object} facts @param {Record<string, unknown>} answers @param {import('../wizard.mjs').Io} io @param {boolean} [again] @returns {Promise<import('../wizard.mjs').Applied>} */
  async function reading(facts, answers, io, again = false) {
    try {
      return await readingOf(facts, answers, io, again);
    } catch (error) {
      return { lines: [{ mark: MARK.bad, text: `the proof could not be read (${String(/** @type {Error} */ (error).message).split('\n')[0]}), ${AGAIN}` }], status: 1, commands: [] };
    }
  }
  /** @param {object} facts @param {Record<string, unknown>} answers @param {import('../wizard.mjs').Io} io @param {boolean} again after the ready command ran @returns {Promise<import('../wizard.mjs').Applied>} */
  async function readingOf(facts, answers, io, again) {
    /** @type {Line[]} */
    const lines = [];
    const say = (/** @type {string} */ mark, /** @type {string} */ text) => lines.push({ mark, text });
    /** @type {import('../wizard.mjs').Command[]} */
    const commands = [];
    const system = systemIn(io.root);
    /** The root's own journal, as --root names it. @type {Read} */
    const journal = read ?? ((sql) => querySync(sql, { spawn: /** @type {any} */ ((/** @type {string} */ node, /** @type {string[]} */ args, /** @type {any} */ o) => spawnSync(node, [path.join(system ?? systemRoot(), 'quality', 'journal-sync.mjs'), ...args.slice(1)], { ...o, cwd: io.root ?? undefined })) }));
    const rows = journal(`SELECT train_issue, state, version FROM ${Q('trains_latest')} WHERE short_name = '${SHORT}' AND ${ofRepo()}`);
    const row = rows.sort((a, b) => Number(b.train_issue) - Number(a.train_issue))[0];
    if (!row) {
      if (![true, 'yes'].includes(/** @type {any} */ (answers.car))) {
        say(MARK.notMine, `the proof car: no, so nothing is filed; \`${WIZARD} --only proof\` asks again`);
        return { lines: [...lines, ...(await finale(io))], status: 0, commands };
      }
      if (!system) return say(MARK.bad, `your product's folder holds no copy of Rational Trains to file the proof car with: \`node <a copy of Rational Trains>/train/setup/bootstrap.mjs --root <your product's folder>\` puts one there, ${AGAIN}`), { lines, status: 1, commands };
      const out = path.join(os.tmpdir(), `rt-proof-${randomUUID()}.json`);
      outs.set(facts, out);
      say('', `files in your repository the car "${CAR_TITLE}" and its train "Autopilot train: ${SHORT} <version> (#<the car>)", the car its one sub-issue and every go box unticked; then records the train as a draft and checks its make-up`);
      commands.push({ id: 'file', kind: 'yes', argv: [process.execPath, path.join(system, 'train', 'setup', 'steps', path.basename(SELF)), '--file', '--out', out], why: 'the proof car and its train, in your repository', timeoutMs: 10 * 60_000 });
      return { lines: [...lines, ...(await checkedOnce(facts, io))], status: 1, commands, stage: CHECKED };
    }
    const train = Number(row.train_issue);
    /** @type {Map<string, string>} */
    const inputs = new Map();
    for (const r of journal(`SELECT input, value, said_at FROM ${Q('train_inputs')} WHERE train_issue = ${train} AND ${ofRepo()}`).sort((a, b) => (bqMs(a.said_at) ?? 0) - (bqMs(b.said_at) ?? 0))) inputs.set(String(r.input), String(r.value));
    const start = system ? [{ id: 'start', kind: 'person', argv: [path.join(system, 'train', 'dispatch.sh'), '--kick', String(train)], why: "the trains' schedule's tick now, which starts it on a green signal; or wait for its next run" }] : [];
    say('', `the proof, step by step, of your train (issue ${train}), from the trains' records:`);
    say(MARK.ok, 'the check: every item ✅ or ➖');
    const live = row.state === 'draft' ? issueGo(io, train) : null;
    const go = live ?? /^x+$/.test(inputs.get('go') ?? '');
    if (row.state !== 'draft') {
      lines.push(...goHeld(io, row.state, inputs, train));
      say(MARK.ok, `the train: ${row.state}`);
      if (row.state === 'ready' && system) {
        say('', startNow(now(), tickOf(io)));
        commands.push(...start);
      }
    } else if (!go) lines.push(settled(io, system, now()), { mark: WAIT, text: `the go: yours, and not given yet, as ${live === null ? "the schedule last read it (the train's issue could not be read now)" : "the train's issue reads now"}. ${tickAt(io, train)}` });
    else if (again) say(MARK.bad, `the train: still a draft in the trains' records after it was marked ready, so the schedule does not start it: \`${WIZARD} --only proof --yes proof.ready\` marks it again`);
    else {
      say(MARK.ok, 'the go: every box ticked');
      commands.push({ id: 'ready', kind: 'yes', argv: [process.execPath, path.join(system ?? systemRoot(), 'train', 'signal.mjs'), '--set-state', String(train), 'ready'], why: 'marks the train ready, reading your go into its records first: your yes is its start', timeoutMs: 10 * 60_000 }, ...start);
      say('', system ? `once it is ready, ${startNow(now(), tickOf(io))}` : `once it is ready, the trains' schedule starts it at its next run, at ${nextTick(now(), tickOf(io))} (${tickOf(io)})`);
    }
    const car = Number([...inputs.keys()].map((k) => /^car:(\d+):/.exec(k)?.[1]).find(Boolean)) || null;
    if (car) lines.push(...carRungs(journal, car));
    const arrived = ['arrived', 'closed'].includes(row.state);
    say(arrived ? MARK.ok : WAIT, arrived ? 'proved: the train has arrived' : 'not proved yet: it is, once the train has arrived');
    if (arrived) return { lines: [...lines, ...(await finale(io, { train, version: row.version }))], status: 0, commands };
    return { lines: [...lines, ...(await checkedOnce(facts, io, train)), ...watchIt(io, train)], status: 1, commands, stage: CHECKED };
  }
  return {
    id: 'proof',
    title: 'The proof: one small real change in your repository, built, tested, reviewed and merged by the trains',
    detect: () => ({}),
    questions: () => [{ id: 'car', text: `Prove the installation with one small real change: a page ${PAGE} describing this installation, built, tested, reviewed and merged like any other? (recommended)`, default: 'yes', why: "yes files it as an issue, with a train of its own on GitHub; nothing starts until you tick that train's go boxes, and its Authority box lets the trains merge it for you", valid: /^(?:yes|no)$/ }],
    apply: async (facts, answers, io, ctx) => {
      if (io.dryRun) return { lines: [{ mark: MARK.notMine, text: 'not offered in a dry run: the check does not run in one' }], status: 0, commands: [] };
      const ran = ctx.done?.check;
      const red = ran ? ran.bad.map((text) => text.split(': ')[0]) : (await check(io.root)).map((f) => plainWords(f.label));
      if (red.length || (ran && ran.status !== 0)) {
        const fix = ran ? 'the check above says what fixes each; run the wizard again once it reads green' : `\`${WIZARD} --only check\` says what fixes each, then \`${WIZARD} --only proof\` again`;
        return { lines: [{ mark: MARK.notMine, text: `not offered while the check reports a ❌${red.length ? ` (${red.join('; ')})` : ''}, so no finale yet: ${fix}` }], status: 0, commands: [] };
      }
      return reading(facts, answers, io);
    },
    after: async (facts, io) => {
      const out = outs.get(facts);
      if (!out) return reading(facts, {}, io, true);
      if (!fs.existsSync(out)) return { lines: [{ mark: MARK.bad, text: `the filing left no result: ${AGAIN.replace(/^then /, '')} to read what it filed` }], status: 1, commands: [] };
      const got = JSON.parse(fs.readFileSync(out, 'utf8'));
      fs.rmSync(out, { force: true });
      /** @type {Line[]} */
      const lines = [];
      if (got.car) lines.push({ mark: MARK.ok, text: `the car filed, issue ${got.car}` });
      if (got.train) lines.push({ mark: MARK.ok, text: `the train filed, issue ${got.train}, the car its one sub-issue, no box ticked` });
      if (got.error) lines.push({ mark: MARK.bad, text: got.error });
      if (got.lint) lines.push({ mark: got.lint.ok ? MARK.ok : MARK.bad, text: `the train's make-up check: ${got.lint.line}` }, ...(got.lint.warnings ?? []).map((/** @type {string} */ w) => ({ mark: MARK.warn, text: warningLine(w) })));
      if (got.lint?.ok) lines.push(settled(io, systemIn(io.root), now()), { mark: WAIT, text: tickAt(io, got.train) });
      const ended = got.train && got.lint?.ok && !got.error;
      if (ended) lines.push(...(await checkedOnce(facts, io, got.train)));
      if (got.train) lines.push(...watchIt(io, got.train));
      return { lines, status: 1, commands: [], ...(ended ? { stage: CHECKED } : {}) };
    },
  };
}

export const step = proofStep();

if (isMainModule(import.meta.url)) {
  const { values } = parseArgs({ options: { file: { type: 'boolean' }, out: { type: 'string' } } });
  if (!values.file || !values.out) {
    console.error(`usage: node ${systemPrefix()}train/setup/steps/95-proof.mjs --file --out <file>`);
    process.exitCode = 64;
  } else {
    /** @type {Record<string, any>} */
    const got = {};
    try {
      takeOwnGit();
      fileProof({}, got);
    } catch (error) {
      got.error = String(/** @type {Error} */ (error).message).split('\n')[0];
    }
    fs.writeFileSync(values.out, `${JSON.stringify(got)}\n`, { mode: 0o600 });
    process.exitCode = got.error || !got.lint?.ok ? 1 : 0;
  }
}
