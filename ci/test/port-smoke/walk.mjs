// One train walked from its forming to its arrival (#2922) by the system's own modules, over a world's ports and this
// machine's journal: world.mjs's fakes, or GitHub as the App (as-app.mjs, #2968). Each stage keeps what was said and what stood
// then; the tests judge it. What is a world's own: who gives the go, who pushes and opens the car's pull request, and whether
// what stops a train is walked too (`stops`).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { withPrCheckout } from '../../../cloud-reviewer/lib/pr-checkout.mjs';
import { MARK, myReport, postReport } from '../../../cloud-reviewer/lib/report-comment.mjs';
import { REPO } from '../../../lib/test-names.mjs';
import { carSummary } from '../../../quality/car-summary.mjs';
import { stampTrainCars } from '../../../quality/prod-verify.mjs';
import { readTrain } from '../../../quality/project-fields.mjs';
import { recordRailgun } from '../../../quality/railgun.mjs';
import { record } from '../../../quality/record.mjs';
import { query } from '../../../quality/sqlite-journal.mjs';
import { journalStatuses, moveStatus, readStatus } from '../../../quality/statuses.mjs';
import { syncPr } from '../../../quality/sync.mjs';
import { updateTrainStatus } from '../../../quality/train-status.mjs';
import { carResult } from '../../../train/car-result.mjs';
import { config, makeUpOf, tick } from '../../../train/dispatch.mjs';
import { recordGo } from '../../../train/go-record.mjs';
import { ingestInputs, latestSql, readRoad, STATE_FILE } from '../../../train/ingest.mjs';
import { prOf } from '../../../train/lane-exec.mjs';
import { trainInputs } from '../../../train/lease.mjs';
import { gitRepo } from '../../../train/plan-check.mjs';
import { checkGo } from '../../../train/plan-digest.mjs';
import { lintMakeUp } from '../../../train/plan-lint.mjs';
import { authorityHold } from '../../../train/queue-authority.mjs';
import { checkDoneIds } from '../../../train/queue-done-ids.mjs';
import { checkHandOver } from '../../../train/queue-hand-over.mjs';
import { checkRedChecks } from '../../../train/queue-red-checks.mjs';
import { releaseCar } from '../../../train/release-queue.mjs';
import { table, trackerIo } from '../../../train/settings.mjs';
import { EXIT, headOf, run as signalRun, setState, tick as signalTick } from '../../../train/signal.mjs';
import { trainRelease } from '../../../train/train-release.mjs';
import { checkTripwire } from '../../../train/tripwire.mjs';
import { BRANCH, CAR, TRAIN, TRUNK, VIEW, work, world } from './world.mjs';

const read = (sql) => query(sql);
const settled = (promise) => promise.then(() => null, (error) => error.message);
const said = (status, stdout = '') => ({ status, stdout, stderr: '', error: null });
const EVIDENCE = ['revisions', 'bodiesAt'];
const INHERITED = Object.freeze({ developerEffort: 'high', reviewEffort: 'high', reviewers: ['sonnet'], runsAlone: false, reviewRounds: 2, developerModel: 'claude-opus-5-6', conductorModel: 'claude-opus-5-6' });
/** Before the fakes' clock begins: the settings have read as they read now since then. */
const SINCE = '2025-12-31T00:00:00Z';
/** One day for the whole walk: the queue dates the notes anew on another, and pushes a head whose checks nobody has said. */
const DAY = '2026-12-02';

const trainBody = (flow) => [
  '**Kind:** standard', '**Short name:** Ports', '**Version:** 0.9.1', '**State:** draft', '**Manual:** none', '',
  "## What's new", '', 'A train on any host.', '',
  "## Before the start: the owner's go", '', '- [ ] **Go**', '- [ ] **Authority**', '- [x] **Lanes: 1**', '',
  '| # | car | depends on | touches | developer effort | status |', '|---|---|---|---|---|---|',
  `| 1 | #${CAR}: A car | — | \`src/car.mjs\`, \`test/car.test.mjs\`, \`${VIEW}\`, \`${flow}\` | | |`,
].join('\n');
const CAR_BODY = `**Developer effort:** high\n**Size:** about 20 code lines\n\nA car.\n\n### Done when\n\n- [ ] [${CAR}-a3f9c2] it works`;

/** Runs `fn` on a host that has not `ops`, and gives them back. @param {{ world: { lacks?: string[] } }} port @param {string[]} ops @param {() => Promise<any>} fn */
async function without({ world: w }, ops, fn) {
  const had = w.lacks ?? [];
  w.lacks = [...had, ...ops];
  try {
    return await fn();
  } finally {
    w.lacks = had;
  }
}

/** The train's issue and its car's, the plan table and the make-up. */
function formed({ w, main }) {
  const { tracker, gh } = w;
  for (let n = 1; n < TRAIN; n += 1) w.file({ title: `Issue ${n}`, body: 'older' });
  w.file({ title: 'Autopilot train: Ports 0.9.1', body: trainBody(w.flow), labels: ['P1', 'rational-trains'] });
  w.file({ title: 'Issue 8', body: 'between' });
  w.file({ title: 'A car', body: CAR_BODY, labels: ['P2', 'rational-trains'], milestone: '0.9' });
  tracker.link(TRAIN, CAR);
  const io = trackerIo({ tracker, on: false, statuses: (n) => journalStatuses(n, { read }) });
  const { wrote } = table({ train: TRAIN, post: true, io, defaults: { developerEffort: 'medium' } });
  const { sections } = lintMakeUp(makeUpOf(TRAIN, { gh, ports: w.ports, repo: main, read }), { board: false });
  return { wrote, errors: sections.flatMap((s) => s.items).filter((i) => i.level === 'error').map((i) => i.text) };
}

/** The signal's tick over the ports, and the dispatcher's over it, its tmux a stand-in. */
function dispatcher({ w, main, station }) {
  const { tracker, gh } = w;
  const signal = { post: true, gh, ports: w.ports, read, dir: station, gate: () => ({ go: true, text: 'GO' }), account: () => null, ledger: () => ({ ok: true, off: true }), notify: () => true, conductor: () => ({ alive: false, said: 'no session' }), pause: () => {} };
  const [sessions, moves] = [new Set(), []];
  const answers = {
    SIGNAL: ([what, n, state]) => {
      if (what === '--set-state') return moves.push(setState(Number(n), state, { gh, tracker, read }).journal), said(0, '== moved\n');
      const r = signalTick(signal);
      return said(EXIT[r.outcome], `${r.line}\n`);
    },
    TMUX: ([, , verb, ...args]) => (verb === 'new-session' ? (sessions.add(args[args.indexOf('-s') + 1]), said(0)) : said(verb === 'has-session' && sessions.has(args[1].replace(/^=/, '')) ? 0 : 1)),
  };
  const c = config({ HOME: station, DISPATCH_CHECKOUT: w.repo, DISPATCH_SIGNAL: 'SIGNAL', DISPATCH_GH: 'GH', DISPATCH_TMUX: 'TMUX', DISPATCH_GATE: 'GATE', DISPATCH_CLAUDE: '/fixture/claude', DISPATCH_START_CHECK_MS: '0' });
  Object.assign(c, { tracker, startWatchMs: 0 });
  const dispatch = async () => {
    const line = tick({ c, run: (cmd, args) => answers[cmd]?.(args) ?? gh([cmd, ...args]), now: new Date(), notify: () => true, sleep: () => {}, repo: () => main });
    await Promise.all(moves.splice(0));
    return { line, sessions: [...sessions], state: headOf(w.issueOf(TRAIN).body).state };
  };
  const arrive = async () => {
    const { arrivals, line } = await signalRun({ ...signal, manualImpl: async () => null, closeOut: () => null });
    return { arrivals, line, state: headOf(w.issueOf(TRAIN).body).state };
  };
  return { dispatch, arrive };
}

/** The queue as its command runs it, but for the cloud's tests and the scripts it starts, which the world answers. */
function queueOf({ w, ingest, log }) {
  const { tracker, codeHost, ci } = w;
  const run = (more) =>
    releaseCar({ sh: w.sh, host: codeHost, ci, tracker, train: TRAIN, log, headWaitMs: 0, readStatusImpl: (n) => readStatus(n, { read }), authority: authorityHold({ train: TRAIN, refresh: () => null, leases: async () => [] }), ...more });
  /** The refresh is a command of its own there, which the go's next read waits for. */
  let ingested = null;
  const go = (o) => checkGo({ ...o, refresh: () => void (ingested = ingest()), read: async (n) => (await ingested, trainInputs(n)) });
  const clock = () => {
    let t = 0;
    return { now: () => t, pollMs: 30_000, sleep: async (ms) => (t += ms) };
  };
  return {
    car: (pr) => run({ pr, target: TRUNK, handOver: checkHandOver, doneIds: (o) => checkDoneIds({ ...o, ingest }), tripwire: checkTripwire }),
    release: (pr) => run({ pr, target: 'main', releaseDate: () => DAY, go, redChecks: checkRedChecks, ciClock: clock() }),
  };
}

/** The car: its branch, its pull request, a review by a stand-in model, its report, its hand-back and its merge. */
async function carried({ w, dir, queue, sync }) {
  const { codeHost, ci } = w;
  await moveStatus(CAR, 'In Progress', { read, source: 'walk', car: true });
  const push = (jobs, message) => (w.put(work(jobs, w.flow), message), w.push());
  w.git('checkout', '-q', '-b', BRANCH, `origin/${TRUNK}`);
  push(w.stops ? ['test'] : ['test', 'lint'], 'a car');
  const pr = (w.open ?? ((of) => prOf({ codeHost, ...of })))({ branch: BRANCH, target: TRUNK, title: 'A car', car: CAR, summary: 'It works.' });
  const handBack = () => record(carResult({ car: CAR, pr, head: w.tip(BRANCH), branch: BRANCH, status: 'ready', repo: REPO }).rows);

  let jobLost = null;
  if (w.stops) {
    ci.world.risks = { [w.flow]: [{ kind: 'job', path: w.flow, detail: 'job lint' }] };
    await handBack();
    jobLost = { why: await settled(queue.car(pr)), state: w.prOf(pr).state };
    ci.world.risks = { [w.flow]: [] };
    push(['test', 'lint'], 'the job is back');
  }

  const model = async ({ checkout, car, view }) => ({ car, head: view.headRefOid, read: fs.readFileSync(path.join(checkout, 'src/car.mjs'), 'utf8') });
  const review = await withPrCheckout({ pr, name: 'stand-in', out: path.join(dir, 'reviews'), ports: w.ports }, model);
  w.refuseNext('pr comment');
  postReport(pr, `${MARK}\n\nThe stand-in read \`src/car.mjs\` at ${review.head}: PASS.`, codeHost);
  await handBack();
  await moveStatus(CAR, 'Ready for Deployment', { read, source: 'walk', car: true });
  const merged = await queue.car(pr);
  await sync(pr);
  await moveStatus(CAR, 'Done', { read, source: 'walk', key: 'merge', car: true });
  return { pr, jobLost, review, report: myReport(pr, codeHost), merged };
}

/** The release: its pull request by its own tool, each hold, and the merge. */
async function released({ w, queue, sync, log }) {
  const { tracker, codeHost, ci, gh } = w;
  w.git('checkout', '-q', '-B', TRUNK, `origin/${TRUNK}`);
  w.git('pull', '-q', 'origin', TRUNK);
  const nothingLowered = () => ({ run: 'stand-in', lowered: [], files: [], didNotRun: [], above: [], invalid: [] });
  trainRelease({ train: TRAIN, sh: w.sh, host: codeHost, today: () => DAY, lowerImpl: nothingLowered, readTrainImpl: (n) => readTrain(n, { tracker }), log, prefix: '' });
  const pr = w.prs().at(-1).number;
  const main = w.tip('main');
  const GREEN = { test: 'passed', lint: 'passed' };
  const held = async (states) => {
    w.say(w.prOf(pr).head, states);
    return { why: await settled(queue.release(pr)), state: w.prOf(pr).state, moved: w.tip('main') !== main };
  };
  const holds = w.stops && {
    red: await held({ ...GREEN, test: 'failed' }),
    pending: await held({ ...GREEN, lint: 'pending' }),
    absent: await held({ test: 'passed' }),
    unknown: await without(ci, ['registration'], () => held(GREEN)),
    noGo: await without(tracker, EVIDENCE, () => held(GREEN)),
  };
  w.say(w.prOf(pr).head, GREEN);
  // Kept, never thrown: a hold that let the release through is then named by its own test.
  const merged = await queue.release(pr).catch((error) => error);
  await sync(pr);
  const stamped = await stampTrainCars(pr, {
    ...{ post: true, gh, ports: w.ports, token: 't', fallbackTs: w.prOf(pr).mergedAt, pause: 0, log, sessionsImpl: async () => new Map(), fieldsImpl: async () => ({ ok: true, values: {} }) },
    summaryImpl: (n, o) => carSummary(n, { ...o, tracker }),
    statusImpl: (n, o) => updateTrainStatus(n, { ...o, tracker, token: 't' }),
  });
  return { pr, holds, merged, stamped };
}

/** @param {string} dir @param {ReturnType<typeof world>} w */
async function ride(dir, w) {
  const { tracker, codeHost, ports, gh } = w;
  const station = path.join(dir, 'station');
  const configFile = path.join(station, 'go-config.json');
  fs.mkdirSync(station);
  fs.writeFileSync(configFile, JSON.stringify({ from: SINCE, value: JSON.stringify(INHERITED) }));
  const lines = [];
  const log = (line) => lines.push(line);
  const main = gitRepo({ git: (args) => spawnSync('git', args, { cwd: w.repo, encoding: 'utf8' }) });
  const go = { configFile, saveRun: false, recorded: async (trains) => query(latestSql(trains).sqlite) };
  const road = (kept) => readRoad({ gh, ports, board: null, kept, trainImpl: (n) => readTrain(n, { tracker }), closeOutsImpl: () => new Map(), token: () => null, inheritedImpl: () => INHERITED, go });
  const ingest = () => ingestInputs({ file: path.join(station, STATE_FILE), read: road });
  const sync = (pr) => syncPr(pr, { gh, ports, defaultsImpl: async () => null, ranImpl: () => null, sessionsImpl: async () => new Map(), warn: () => {}, railgunImpl: (node, o) => recordRailgun(node, { ...o, codeHost, warn: () => {} }) });
  const { dispatch, arrive } = dispatcher({ w, main, station });
  const queue = queueOf({ w, ingest, log });

  const plan = formed({ w, main });
  await setState(TRAIN, 'ready', { gh, tracker, read }).journal;
  const inChat = () => recordGo({ train: TRAIN, owner: 'ada', words: 'go, with the merges', at: w.issueOf(TRAIN).updatedAt, authority: true, gh, tracker });
  const given = await (w.give ?? inChat)(ingest);
  await ingest();
  const blind = w.stops && (await without(tracker, EVIDENCE, async () => (await ingest(), dispatch())));
  if (w.stops) await ingest();
  const started = await dispatch();
  w.later();
  const car = await carried({ w, dir, queue, sync });
  w.later();
  const release = await released({ w, queue, sync, log });

  await moveStatus(TRAIN, 'Done', { read, source: 'walk', key: 'release:0.9.1' });
  const waiting = await arrive();
  tracker.comment(TRAIN, '## Retrospective\n\nIt went.');
  const arrived = await arrive();
  const rows = {
    trains: query('SELECT state, version FROM `{{project}}.{{dataset}}.trains_latest`'),
    cars: query('SELECT pr, car_issue, train_issue, url FROM `{{project}}.{{dataset}}.cars_latest` ORDER BY pr'),
    links: query("SELECT stage, pr, link FROM `{{project}}.{{dataset}}.car_events_latest` WHERE stage IN ('merged', 'live') ORDER BY stage, pr"),
  };
  return { plan, given, blind, started, car, release, waiting, arrived, rows, lines };
}

/** @param {string} dir a folder of the test's own @param {ReturnType<typeof world>} [w] */
export async function walk(dir, w = world(dir)) {
  const cwd = process.cwd();
  process.chdir(w.repo);
  try {
    return { w, ...(await ride(dir, w)) };
  } finally {
    process.chdir(cwd);
  }
}
