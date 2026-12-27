#!/usr/bin/env node
// node rational-trains/quality/prod-verify.mjs --version 0.1.207 [--pr 549] [--sha <merge commit>] [--timeout 1800]
// node rational-trains/quality/prod-verify.mjs --train-cars --pr 703 [--post]   (dry run unless --post)
// node rational-trains/quality/prod-verify.mjs --copy-update 0.7.18 --sha <merge commit> [--pr N] [--timeout 1800]
// Exit 0 live, 1 not live / build failed / a missing asset not a 404, 2 usage. With --pr it then runs the car's end.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { check, COPY_FILE, integrityLines, SYSTEM_DIR } from '../ci/copy-integrity.mjs';
import { versionAt } from '../ci/copy-refresh.mjs';
import { PIN_FILE } from '../lib/pin.mjs';
import { installedManifest, systemAt } from '../lib/system-at.mjs';
import { productRoot, systemPrefix } from '../lib/system-root.mjs';
import { COPY_VERSION } from '../train/copy-offer.mjs';

import { full } from '../train/versions.mjs';

import { record } from './record.mjs';
import { eventRow, firstLive, pagesProject, syncRows } from './reviews.mjs';
import { fetchCar, namedIssue, restPrNode, syncPr } from './sync.mjs';
import { subIssues, updateTrainStatus } from './train-status.mjs';
import { carSummary, readCar } from './car-summary.mjs';
import { historyLine, updateHistory } from './history.mjs';
import { fillManualCars, projectFields, readTrain } from './project-fields.mjs';
import { gcloudToken, ofRepo, query } from './journal.mjs';
import { ghJson, ghText, sleepSync } from './gh.mjs';
import { need, readPages } from './gh/twin-parts.mjs';
import { sessionUsage } from './sessions.mjs';
import { moveStatus, statusEvent } from './statuses.mjs';
import { checkLedgers, describe } from './migration-ledger.mjs';
import { missingAsset } from './deploy-smoke.mjs';
import { carIssueOf } from '../lib/car-issue.mjs';
import { config } from '../lib/config.mjs';
import { tokenHolder, withToken } from '../lib/gcloud.mjs';
import { carriedIssues, planRow } from '../lib/issue-refs.mjs';
import { liveDetail, NO_PRODUCTION, previewProject, production, productFact } from '../lib/product.mjs';
import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { issueAsList } from '../cloud-reviewer/known-issue.mjs';
import { isRelease } from '../lib/release.mjs';

export const bundleOf = (html) => String(html ?? '').match(/assets\/index-[^"']*\.js/)?.[0] ?? null;
// Assigned and quoted on both sides: the bundle also holds the release history, so a bare occurrence would read an older version as live.
export const carries = (js, version) => String(js ?? '').includes(`="${version}"`);

// This deployment's rows alone: another repository can share the event id.
/** @param {string} id @param {{ queryImpl: typeof query, token: (() => string) | import('../lib/gcloud.mjs').TokenHolder }} o */
const seenRows = (id, { queryImpl, token }) => withToken(token, (t) => queryImpl(`SELECT event_id FROM \`{{project}}.{{dataset}}.car_events_latest\` WHERE event_id = @id AND ${ofRepo()}`, { token: t, from: 'write', params: { id } }));

// An unreadable journal writes nothing: a second Done with a later moment would grow Release Time silently, while a missed row is a `!!` and a safe re-run.
// `written` only when record() says ok: it never throws.
/** @param {any} row @param {{ queryImpl?: typeof query, recordImpl?: typeof record, token?: (() => string) | import('../lib/gcloud.mjs').TokenHolder }} [o] */
export async function recordDoneOnce(row, { queryImpl = query, recordImpl = record, token = gcloudToken } = {}) {
  if (!row) return { written: false, warning: null };
  let seen;
  try {
    seen = await seenRows(row.event_id, { queryImpl, token });
  } catch (error) {
    return { written: false, warning: `${row.detail}: whether this release's Done is on record could not be read (${String(error?.message ?? error).split('\n')[0]}), so none was written: run the verify again (prod-verify or preview-verify)` };
  }
  if (seen.length) return { written: false, warning: null };
  const done = await recordImpl({ car_events: [row] });
  if (!done?.ok) return { written: false, warning: `${row.detail}: this release's Done was not written (${String(done?.error ?? 'the journal gave no answer').split('\n')[0]}): run the verify again (prod-verify or preview-verify)` };
  return { written: true, warning: null };
}

/**
 * A step of carEnd on the run's holder: a token gcloud cannot give is the step's warning, never the end's failure (#1943).
 * @template T @param {import('../lib/gcloud.mjs').TokenHolder} tokens @param {(token: string) => Promise<T>} call @param {(line: string) => void} [log]
 * @returns {Promise<T>} T, or `{ ok: false, error }`
 */
export function tokenStep(tokens, call, log = (line) => console.log(line)) {
  return withToken(tokens, call).catch((error) => {
    log(`!! ${firstLine(error)}`);
    return /** @type {any} */ ({ ok: false, error: firstLine(error) });
  });
}

// Each step warns and never fails.
export async function carEnd({ pr, stage = 'production_verified', detail, link = production()?.url ?? null, source = 'prod-verify', key }) {
  const at = new Date();
  const tokens = tokenHolder({ token: gcloudToken });
  await record({ car_events: [eventRow({ id: `${pr}:${stage}:${detail}`, stage, ts: at, pr, detail, link, source })] });
  /** @type {{ pr: number, car?: import('./journal.mjs').Row }} */
  const synced = await syncPr(pr);
  const issue = synced.car?.car_issue ?? null;
  const earlier = issue ? (await moveDone(issue, { source, key, tokens, car: ownCar(synced.car) })).earlier : false;
// Before the summary: the fields write the car's costs, which the summary shows.
  const fields = await tokenStep(tokens, (token) => projectFields(pr, { post: true, token }));
  if (fields.ok && fields.board !== 'off') console.log(`== board fields on #${fields.issue}`);
  if (fields.warning) console.log(`!! ${fields.warning}`);
  const summary = await tokenStep(tokens, (token) => carSummary(pr, { post: true, from: 'write', token }));
  if (summary.ok) console.log(`== car summary on #${summary.issue}`);
  const released = stage === 'production_verified' && Boolean(releasedTrain(synced.car));
  if (released) await stampReleased(pr, at, tokens);
  const train = synced.car?.train_issue ?? null;
  if (train) {
    for (const n of await fillManualCars(train)) console.log(`== board fields on manual car #${n}`);
    await updateTrainStatus(train, { post: true, freshScorecard: released });
  }
  const history = await updateHistory({ post: true });
  if (history.ok) console.log(historyLine(history));
  return { issue, train, earlier };
}

/** A synced PR's issue is a car's only where its own branch names that car: a release PR's is its train's (#2000). @param {{ car_issue?: unknown, branch?: unknown } | null | undefined} car */
export const ownCar = (car) => car?.car_issue != null && carIssueOf({ branch: car.branch }) === car.car_issue;

/**
 * `earlier`: this key's Done is on record, so the run ends an earlier pass: a car reopened since (#2107) keeps its Status
 * and its lease.
 * @param {number} issue @param {{ source: string, key: string, tokens: import('../lib/gcloud.mjs').TokenHolder | (() => string), car: boolean, queryImpl?: typeof query, moveImpl?: typeof moveStatus, recordImpl?: typeof record }} o
 */
export async function moveDone(issue, { source, key, tokens, car, queryImpl = query, moveImpl = moveStatus, recordImpl = record }) {
  const row = statusEvent({ issue, status: 'Done', ts: new Date(), source, key, car });
  const seen = await seenRows(row.event_id, { queryImpl, token: tokens }).catch((error) => {
    console.log(`!! #${issue}: whether this release's Done is on record could not be read (${firstLine(error)}): moved as a first end`);
    return [];
  });
  if (seen.length) return { earlier: true };
// The move and the row share the release's key, so a later run for the same release keeps the first moment.
  const moved = await moveImpl(issue, 'Done', { source, key, car });
  // Already Done (the issue closed at the merge): this release's Done is still now.
  if (!moved.ok || moved.moved) return { earlier: false };
  const done = await recordDoneOnce(row, { queryImpl, recordImpl, token: tokens });
  if (done.warning) console.log(`!! ${done.warning}`);
  return { earlier: false };
}

/** @param {number} pr @param {Date} at */
/** @param {number} pr @param {Date} at @param {import('../lib/gcloud.mjs').TokenHolder} tokens */
async function stampReleased(pr, at, tokens) {
  const stamped = await stampTrainCars(pr, { post: true, fallbackTs: at.toISOString(), tokens });
  if (stamped.ok) console.log(`== ${stamped.rows.length ? 'live on' : 'filled, with no live of the release (#1640),'} ${stamped.cars.filter((c) => c.ok).length} of ${stamped.cars.length} cars of train #${stamped.train}`);
}

export const releasedTrain = (car) => (/^train\//.test(String(car?.branch ?? '')) && Number(car?.car_issue) > 0 ? Number(car.car_issue) : null);

/** #2296: a release read over REST, whose train no closing reference names, is held, never stamped as no train's. @param {{ closingCandidates?: number[] }} node @param {any} car @param {number} pr */
function trainReleased(node, car, pr) {
  const train = releasedTrain(car);
  if (!train && node.closingCandidates && /^train\//.test(String(car.branch ?? ''))) throw new Error(`PR #${pr} was read over REST, which has no closing references: the train it releases is unread`);
  return train;
}

export { firstLive };

const allCheckRuns = (sha, { gh = ghJson } = {}) => gh(['api', `repos/${config().repo}/commits/${sha}/check-runs?per_page=100&filter=all`])?.check_runs ?? [];

const FAILED = new Set(['failure', 'cancelled', 'timed_out', 'action_required', 'startup_failure', 'stale']);

// Failed only when every deployment of `project` on the commit completed and none succeeded: one still building or retried is something to wait for.
export function buildFailed(checkRuns, project = previewProject()) {
  if (project == null) return null;
  const deployments = new Map();
  for (const r of checkRuns ?? []) {
    if (r?.app?.slug !== 'cloudflare-workers-and-pages' || pagesProject(r) !== project) continue;
    const key = r.details_url ?? `run:${r.id}`;
    const d = deployments.get(key) ?? { link: r.details_url ?? null, conclusion: null, at: '' };
    if (r.status === 'completed') d.conclusion = r.conclusion ?? null;
    d.at = [d.at, r.completed_at ?? '', r.started_at ?? ''].sort().at(-1);
    deployments.set(key, d);
  }
  const all = [...deployments.values()];
  if (!all.length || !all.every((d) => FAILED.has(d.conclusion))) return null;
  const last = all.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)).at(-1);
  return { link: last.link, conclusion: last.conclusion };
}

/** null (keep waiting) when GitHub cannot be read. */
export const buildCheck = (sha, { project = previewProject(), runs = allCheckRuns } = {}) => {
  try {
    return buildFailed(runs(sha), project);
  } catch {
    return null;
  }
};

export async function waitLive({ version, sha = null, timeoutMs, servesImpl = servesVersion, buildImpl = buildCheck, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now = () => Date.now() }) {
  const deadline = now() + timeoutMs;
  let seen = null;
  for (;;) {
    try {
      seen = await servesImpl(version);
    } catch {
      seen = null;
    }
    if (seen?.live) return { live: true, seen };
    const build = sha ? buildImpl(sha) : null;
    if (build) return { live: false, seen, build };
    if (now() > deadline) return { live: false, seen };
    await sleep(20_000);
  }
}

const TRAIN_PRS = `query($owner: String!, $name: String!, $base: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(baseRefName: $base, states: MERGED, first: 100, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes { number title headRefName createdAt closingIssuesReferences(first: 20) { nodes { number parent { number } } } }
    }
  }
}`;

/**
 * #2296: TRAIN_PRS over REST, every page as one: merged ones only, their closing references unread, so a car comes from its
 * branch or title alone. Any page's twin answers the whole list; trainPrs keeps each PR once, with the car an earlier page confirmed.
 * @param {string} branch
 */
const trainPrsTwin = (branch) => () => ({
  compound: (/** @type {(args: string[]) => string} */ call) => {
    const merged = readPages(call, `repos/${config().repo}/pulls?base=${encodeURIComponent(branch)}&state=all&per_page=100`, (page) => (Array.isArray(page) ? page.filter((r) => need(r.merged_at, 'merged_at')) : null));
    return merged && JSON.stringify({ data: { repository: { pullRequests: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: merged.map(restPrNode) } } } });
  },
});

/** @param {any} node one of TRAIN_PRS's */
function prRow(node) {
  const named = (node.closingIssuesReferences?.nodes ?? []).length ? null : namedIssue(node);
  const { car } = syncRows({ ...node, namedIssue: named ? { number: named } : null });
  return { pr: car.pr, issue: car.car_issue, branch: node.headRefName ?? null, opened: node.createdAt ?? null };
}

function trainPrs(branch, { gh = ghJson } = {}) {
  const out = new Map();
  let after = null;
  do {
    const args = ['api', 'graphql', '-f', `query=${TRAIN_PRS}`, '-F', `owner=${config().repoOwner}`, '-F', `name=${config().repoName}`, '-f', `base=${branch}`, ...(after ? ['-f', `after=${after}`] : [])];
    const page = gh(args, undefined, { twinOf: trainPrsTwin(branch) })?.data?.repository?.pullRequests;
    if (!page) throw new Error(`the PRs merged into ${branch} could not be read`);
    for (const node of page.nodes ?? []) {
      const row = prRow(node);
      out.set(row.pr, { ...row, issue: out.get(row.pr)?.issue ?? row.issue });
    }
    after = page.pageInfo?.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after);
  return [...out.values()];
}

// `newest` per car issue is the PR its board item is filled from.
export function trainCars(prs, subs) {
  const cars = new Set((subs ?? []).map(Number));
  const mine = (prs ?? []).filter((p) => cars.has(Number(p.issue)));
  const newest = new Map();
  for (const p of mine) {
    const n = newest.get(p.issue);
    if (!n || (Date.parse(p.opened ?? '') || 0) > (Date.parse(n.opened ?? '') || 0)) newest.set(p.issue, p);
  }
  return { prs: mine, newest: [...newest.values()], others: (prs ?? []).filter((p) => !cars.has(Number(p.issue))) };
}

// Keyed as syncRows keys a car's own (`<pr>:live:<project>`), so a re-run writes the same events.
export function carLiveRows({ prs, live, source = 'prod-verify', recordedAt = new Date().toISOString(), detailOf = liveDetail, fact = productFact }) {
  return (prs ?? []).flatMap((c) => (live ?? []).map((l) => eventRow({ id: `${c.pr}:live:${l.project}`, stage: 'live', ts: l.ts, pr: c.pr, branch: c.branch, head: l.head, detail: detailOf(l.project), link: l.link, source, recordedAt, fact }))).filter(Boolean);
}

/**
 * The run's journal calls on one holder (#1943); a token handed in is used as given, and a fake fieldsImpl's run asks none.
 * @param {{ token?: string, tokens?: import('../lib/gcloud.mjs').TokenHolder, own: boolean }} o
 * @returns {<T>(call: (auth: string | undefined) => Promise<T>) => Promise<T>}
 */
function authedBy({ token, tokens, own }) {
  const held = tokens ?? (token == null && own ? tokenHolder({ token: gcloudToken }) : null);
  return held ? (call) => withToken(held, call) : (call) => call(token);
}

// The rows just written are added in memory: a row streamed seconds ago may not be readable yet. Without `post`, nothing is written. Never throws.
/** @param {number} pr @param {{ post?: boolean, gh?: typeof ghJson, fetchImpl?: typeof fetchCar, subsImpl?: typeof subIssues, recordImpl?: typeof record, fieldsImpl?: typeof projectFields, summaryImpl?: typeof carSummary | null, readCarImpl?: typeof readCar, sessionsImpl?: typeof sessionUsage, statusImpl?: typeof updateTrainStatus, closeImpl?: typeof ghText, token?: string, tokens?: import('../lib/gcloud.mjs').TokenHolder, fallbackTs?: string | null, fact?: typeof productFact, deployment?: string | null, source?: string, pause?: number, sleep?: typeof sleepSync, log?: (line: string) => void }} [opts] */
export async function stampTrainCars(pr, { post = false, gh = ghJson, fetchImpl = fetchCar, subsImpl = subIssues, recordImpl = record, fieldsImpl = projectFields, summaryImpl = fieldsImpl === projectFields ? carSummary : null, readCarImpl = readCar, sessionsImpl = sessionUsage, statusImpl = updateTrainStatus, closeImpl = ghText, token, tokens, fallbackTs = null, fact = productFact, deployment = undefined, source = 'prod-verify', pause = 1500, sleep = sleepSync, log = (line) => console.log(line) } = {}) {
  try {
    const { node } = fetchImpl(pr, { gh });
    /** @type {{ car: import('./journal.mjs').Row }} */
    const { car } = syncRows(node);
    const train = trainReleased(node, car, pr);
    if (!train) return { ok: true, train: null, cars: [], rows: [] };
    if (!car.merged_at || !car.merge_commit) throw new Error(`PR #${pr} is not merged`);
    let live = firstLive(allCheckRuns(car.merge_commit, { gh }), car.merge_commit);
// No check run yet but production seen serving it: the product's Pages project went live then.
    const project = previewProject(fact);
    const served = production(fact);
    // #727: another project's deployment of the commit (the docs site) is no proof the product shipped.
    const productLive = live.some((l) => l.project === project);
    if (!productLive && fallbackTs && project && served) live = [...live, { project, ts: fallbackTs, head: car.merge_commit, link: served.url }];
    else if (!productLive && project && served) throw new Error(`PR #${pr} has not gone live yet: ${project} has no successful deployment of ${car.merge_commit.slice(0, 8)}`);
    const subList = subsImpl(train, { gh }).issues;
    const subs = subList.map((i) => Number(i.number));
    const { prs, newest, others } = trainCars(trainPrs(car.branch, { gh }), subs);
    for (const o of others) log(`== PR #${o.pr} into ${car.branch} is no car of train #${train} (#${o.issue ?? '?'}): left as it is`);
    const rows = carLiveRows({ prs, live, source, fact, detailOf: (p) => liveDetail(p, { fact, deployment }) });
    if (post && rows.length) {
      const wrote = await recordImpl({ car_events: rows });
      if (!wrote.ok) throw new Error(`the live rows were not written (${wrote.error})`);
    }
    const added = new Map();
    for (const r of rows) added.set(r.pr, [...(added.get(r.pr) ?? []), { event_id: r.event_id, stage: r.stage, pr: r.pr, ts: r.ts, head: r.head, detail: r.detail }]);
    const authed = authedBy({ token, tokens, own: fieldsImpl === projectFields });
// A car's own PR has no version since cars ride a train branch: it takes the release's, unless it has its own.
    const withLive = async (n, opts) => {
      const d = await readCarImpl(n, opts);
      const mine = added.get(Number(n)) ?? [];
      const versioned = car.version && d?.car && !d.car.version ? { ...d, car: { ...d.car, version: car.version } } : d;
      return mine.length ? { ...versioned, events: [...(versioned.events ?? []).filter((e) => !mine.some((m) => m.event_id === e.event_id)), ...mine] } : versioned;
    };
    let usage = null;
    const sessions = async () => (usage ??= await sessionsImpl());
    const cars = [];
    const warnings = new Set();
    const stampCar = async (c, stamped) => {
      const r = await authed((auth) => fieldsImpl(c.pr, { post, readCarImpl: withLive, sessionsImpl: sessions, token: auth }));
      Object.assign(stamped, { ok: r.ok, values: r.values ?? null, error: r.error ?? null });
      if (r.warning) warnings.add(r.warning);
      if (post && summaryImpl) {
        const summary = await authed((auth) => summaryImpl(c.pr, { post: true, readCarImpl: withLive, token: auth, from: 'write' }));
        if (summary.ok) log(`== car summary on #${summary.issue}`);
      }
      if (!r.ok) return;
      const s = (await sessions()).get(Number(c.issue));
      const session = s ? `session $${s.costUsd.toFixed(2)} (lanes ${s.agents}, $${s.agentCostUsd.toFixed(2)}${s.unmapped ? `, ${s.unmapped} unmapped` : ''})` : 'no session';
      log(`== ${post ? 'live' : 'would stamp live'} on #${c.issue} (PR #${c.pr}): ${r.values?.Live ?? '?'}, version ${r.values?.Version ?? '?'}, PR to live ${r.values?.['PR to live (min)'] ?? '?'} min; ${session}`);
    };
    for (const [k, c] of newest.entries()) {
// Board writes spread out, as train-board.mjs does.
      if (post && k && pause) sleep(pause);
      const stamped = { issue: c.issue, pr: c.pr, ok: false, values: null, error: null };
      cars.push(stamped);
      try {
        await stampCar(c, stamped);
      } catch (error) {
        Object.assign(stamped, { ok: false, error: firstLine(error) });
        log(`!! #${c.issue} not stamped: ${stamped.error}`);
      }
    }
    for (const w of warnings) log(`!! ${w}`);
// #659: a car's PR merged into the train branch, not the default one, so GitHub never closed its issue.
    const open = new Set(subList.filter((i) => i.state === 'OPEN').map((i) => Number(i.number)));
    const closed = [];
    for (const c of newest.filter((n) => open.has(Number(n.issue)))) {
      if (!post) {
        log(`== would close #${c.issue}: train #${train} is released`);
        continue;
      }
      try {
        closeImpl(['issue', 'close', String(c.issue), '--repo', config().repo, '--reason', 'completed', '--comment', `Closed by prod-verify: its train #${train} is released (PR #${pr}).`]);
        closed.push(Number(c.issue));
        log(`== closed #${c.issue}: train #${train} is released`);
      } catch (error) {
        log(`!! #${c.issue} not closed (${String(error?.message ?? error).split('\n')[0].slice(0, 200)})`);
      }
    }
    const carried = closeCarried({ train, pr, cars: newest.map((n) => Number(n.issue)), skip: new Set(subs), post, gh, closeImpl, log });
    if (post) await statusImpl(train, { post: true });
    return { ok: true, train, live, rows, cars, others, closed, carried, warnings: [...warnings] };
  } catch (error) {
    const reason = String(error?.message ?? error).split('\n')[0].slice(0, 200);
    process.stderr.write(`== train cars: PR #${pr} not stamped (${reason}); nothing else is affected\n`);
    return { ok: false, error: reason, cars: [], rows: [] };
  }
}

const firstLine = (/** @type {any} */ error) => String(error?.message ?? error).split('\n')[0].slice(0, 200);

/**
 * #760: each issue a released car carries, its plan row's `(with #a, #b)`, closed with it while still open. Never throws.
 * @param {{ train: number, pr: number, cars: number[], skip: Set<number>, post: boolean, gh?: Function, readTrainImpl?: Function, closeImpl?: Function, log: (line: string) => void }} o
 *   cars: the released ones; skip: the train's sub-issues, which the cars' own close covers; the plan is read where Train Guard reads it
 * @returns {number[]} the issues closed
 */
export function closeCarried({ train, pr, cars, skip, post, gh = ghJson, readTrainImpl = (/** @type {number} */ t) => readTrain(t, { gh: (/** @type {string[]} */ args, /** @type {string | undefined} */ input, /** @type {object | undefined} */ opts) => JSON.stringify(gh(args, input, opts)) }), closeImpl = ghText, log }) {
  let body;
  try {
    body = String(readTrainImpl(train)?.body ?? '');
  } catch (error) {
    log(`!! train #${train}'s plan could not be read (${firstLine(error)}): the issues its cars carry are left as they are`);
    return [];
  }
  const carriedBy = carriedIn(body, new Set(cars), skip);
  const closed = [];
  for (const [n, car] of carriedBy) {
    const why = `carried by car #${car}, whose train #${train} is released`;
    if (!closable(n, car, why, { gh, log })) continue;
    if (!post) {
      log(`== would close #${n}: ${why}`);
      continue;
    }
    try {
      closeImpl(['issue', 'close', String(n), '--repo', config().repo, '--reason', 'completed', '--comment', `Closed by prod-verify: carried by car #${car}, whose train #${train} is released (PR #${pr}).`]);
      closed.push(n);
      log(`== closed #${n}: ${why}`);
    } catch (error) {
      log(`!! #${n} not closed (${firstLine(error)})`);
    }
  }
  return closed;
}

/**
 * An open issue its car closes; one that cannot be read, or a known-issues list (#2333), is left open and said.
 * @param {number} n @param {number} car @param {string} why @param {{ gh: Function, log: (line: string) => void }} o
 */
function closable(n, car, why, { gh, log }) {
  let issue;
  try {
    issue = issueAsList(n, gh);
  } catch (error) {
    log(`!! #${n}, ${why}: its state could not be read (${firstLine(error)}), so it is left as it is`);
    return false;
  }
  if (issue.state !== 'OPEN') return false;
  if (issue.list) log(`== #${n} left open: ${issue.list} closes when its lines are decided, never as carried by car #${car}`);
  return !issue.list;
}

/** @param {string} body @param {Set<number>} released @param {Set<number>} skip @returns {Map<number, number>} each carried issue's car */
function carriedIn(body, released, skip) {
  const carriedBy = new Map();
  for (const line of body.split('\n')) {
    const car = planRow(line)?.car;
    if (!released.has(car)) continue;
    for (const n of carriedIssues(line)) if (!skip.has(n) && !carriedBy.has(n)) carriedBy.set(n, car);
  }
  return carriedBy;
}

/**
 * `page` proof: the version is on the page itself; `bundle`: in the main bundle the page names.
 * @param {string} version
 * @param {{ fetchImpl?: typeof fetch, target?: import('../lib/product.mjs').Production | null }} [options]
 */
export async function servesVersion(version, { fetchImpl = fetch, target = production() } = {}) {
  if (!target) return { live: false, bundle: null };
// Only an ok answer proves anything: an error page that names the version is not the release being served.
  const page = await fetchImpl(target.url, { cache: 'no-store', signal: AbortSignal.timeout(20_000) });
  if (!page.ok) return { live: false, bundle: null };
  const html = await page.text();
  const has = (text) => carries(text, version) || carries(text, full(version));
  if (target.proof === 'page') return { live: has(html), bundle: null };
  const bundle = bundleOf(html);
  if (!bundle) return { live: false, bundle: null };
  const script = await fetchImpl(`${target.url}${bundle}`, { signal: AbortSignal.timeout(30_000) });
  if (!script.ok) return { live: false, bundle };
  return { live: has(await script.text()), bundle };
}

/**
 * @param {{ version: string, pr?: string | null }} a
 * @param {{ endImpl?: typeof carEnd, ledgerLines?: () => Promise<string[]>, log?: (line: string) => void }} [options]
 */
export async function noProduction(a, { endImpl = carEnd, ledgerLines = async () => describe(await checkLedgers()), log = (line) => console.log(line) } = {}) {
  log(`NO PRODUCTION: ${a.version} ends at its merge (RT_PRODUCTION_URL=none): nothing is served to wait for`);
  for (const line of await ledgerLines()) log(line);
  if (a.pr) await endImpl({ pr: Number(a.pr), detail: `${a.version}: ${NO_PRODUCTION}`, link: null, key: `release:${a.version}` });
}

/** @typedef {{ version: string | null, integrity: import('../ci/copy-integrity.mjs').Integrity }} CopyAt */

/** The release a commit's pin names, held to the installed one's manifest; null where the commit has no pin. @param {string} sha @param {import('../lib/system-at.mjs').Show} show @returns {CopyAt | null} */
function pinAt(sha, show) {
  try {
    const pin = systemAt(show, sha)?.pin;
    if (!pin) return null;
    const { commit, files } = installedManifest(pin);
    return { version: pin.release, integrity: { state: 'ok', pinned: true, release: pin.release, source: pin.source, commit, files: Object.keys(files).length } };
  } catch (error) {
    return { version: null, integrity: { state: 'failed', pinned: true, reason: /** @type {Error} */ (error).message } };
  }
}

/** @param {string} sha @returns {CopyAt} */
export function copyAt(sha, { run = spawnSync, root = productRoot() } = {}) {
  const failed = (/** @type {string} */ why) => ({ version: null, integrity: /** @type {import('../ci/copy-integrity.mjs').Integrity} */ ({ state: 'failed', reason: why }) });
  if (run('git', ['-C', root, 'cat-file', '-e', `${sha}^{commit}`]).status !== 0) run('git', ['-C', root, 'fetch', '-q', 'origin', sha]);
  const pinned = pinAt(sha, (rev, file) => {
    const r = run('git', ['-C', root, 'show', `${rev}:${file}`], { encoding: 'utf8' });
    return r.status === 0 ? r.stdout : null;
  });
  if (pinned) return pinned;
  const tar = run('git', ['-C', root, 'archive', '--format=tar', sha, '--', SYSTEM_DIR, COPY_FILE], { maxBuffer: 512 * 1024 * 1024 });
  if (tar.status !== 0) return failed(`git archive of ${sha.slice(0, 8)} failed: ${String(tar.stderr ?? '').trim().split('\n')[0]}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copy-at-'));
  try {
    const x = run('tar', ['-x', '-C', dir], { input: tar.stdout });
    if (x.status !== 0) return failed(`its tree could not be unpacked: ${String(x.stderr ?? '').trim().split('\n')[0]}`);
    return { version: versionAt(path.join(dir, COPY_VERSION)), integrity: check(dir) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Whether the merge holds `version`, said of its pin or of its copy. @param {CopyAt} held @param {{ version: string, at: string }} o */
function heldLine({ version: held, integrity }, { version, at }) {
  const [what, file, by] = integrity.pinned ? ['pin', PIN_FILE, "the installed release's manifest"] : ['copy', COPY_VERSION, 'its record'];
  const not = `${what.toUpperCase()} NOT VERIFIED at ${at}`;
  if (integrity.state !== 'ok') return { what, ok: false, line: `${not}: ${integrityLines(integrity)[0]}` };
  if (held !== version) return { what, ok: false, line: `${not}: ${file} reads ${held ?? 'nothing'}, not ${version}` };
  return { what, ok: true, line: `${what.toUpperCase()} ${version} at ${at}: ${integrity.files} files from ${integrity.source} at ${integrity.commit}, as ${by} says` };
}

/**
 * #599: never searches the app's page or bundle for the copy's version, which the app does not carry.
 * @param {{ version: string, sha: string, pr?: number | null, timeoutMs: number }} a
 * @returns {Promise<number>} the exit code
 */
export async function verifyCopyUpdate({ version, sha, pr = null, timeoutMs }, { copy = copyAt, target = production(), project = previewProject(), runs = allCheckRuns, fetchImpl = fetch, sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms)), now = () => Date.now(), recordImpl = record, log = (/** @type {string} */ line) => console.log(line) } = {}) {
  const at = sha.slice(0, 8);
  const fail = (/** @type {string} */ line) => {
    log(line);
    log(`RETRY: node ${systemPrefix()}quality/prod-verify.mjs --copy-update ${version} --sha ${sha}${pr ? ` --pr ${pr}` : ''}`);
    return 1;
  };
  const c = copy(sha);
  const { what, ok, line } = heldLine(c, { version, at });
  if (!ok) return fail(line);
  log(line);
  let link = null;
  if (!target) log(`NO PRODUCTION: nothing is deployed to wait for (RT_PRODUCTION_URL=none)`);
  else if (!project) log(`no deployment to read: RT_PREVIEW_PROJECT is none, so nothing ties ${target.url} to ${at}`);
  else {
    const deadline = now() + timeoutMs;
    for (;;) {
      let checks = null;
      try {
        checks = runs(sha);
      } catch {
        checks = null;
      }
      const live = checks ? firstLive(checks, sha).find((l) => l.project === project) : null;
      if (live) {
        link = live.link;
        break;
      }
      const build = checks ? buildFailed(checks, project) : null;
      if (build) return fail(`DEPLOY FAILED: Cloudflare's ${project} deployment of ${at} ended ${build.conclusion} (${build.link ?? 'no link'})`);
      if (now() > deadline) return fail(`NOT DEPLOYED: no ${project} deployment of ${at} succeeded in ${Math.round(timeoutMs / 1000)} s`);
      await sleep(20_000);
    }
    const page = await fetchImpl(target.url, { cache: 'no-store', signal: AbortSignal.timeout(20_000) }).catch(() => null);
    if (!page?.ok) return fail(`NOT SERVED: ${project} deployed ${at} (${link ?? 'no link'}), and ${target.url} answers ${page?.status ?? 'nothing'}`);
    log(`DEPLOYED ${at}: ${project} (${link ?? 'no link'}), ${target.url} answers ${page.status}`);
  }
  if (pr) {
    const row = eventRow({ id: `${pr}:copy_update_verified:${sha}`, stage: 'copy_update_verified', ts: new Date(), pr, head: sha, detail: `${what} ${version}${target ? '' : `: ${NO_PRODUCTION}`}`, link, source: 'prod-verify' });
    const done = await recordImpl({ car_events: [row] });
    if (!done?.ok) log(`!! the copy update's verification was not written to the journal (${String(done?.error ?? 'no answer').split('\n')[0]})`);
  }
  log(`COPY UPDATE VERIFIED: ${version} at ${at}`);
  return 0;
}

if (isMain(import.meta.url)) {
  const { values: a } = parseArgs({ options: { version: { type: 'string' }, pr: { type: 'string' }, sha: { type: 'string' }, timeout: { type: 'string', default: '1800' }, 'train-cars': { type: 'boolean', default: false }, post: { type: 'boolean', default: false }, 'copy-update': { type: 'string' } } });
  if (a['copy-update'] !== undefined) {
    if (!isRelease(a['copy-update']) || !/^[0-9a-f]{40}$/.test(a.sha ?? '') || !/^[1-9]\d*$/.test(a.timeout) || (a.pr != null && !/^[1-9]\d*$/.test(a.pr)) || a.version) {
      process.stderr.write('usage: prod-verify.mjs --copy-update <the copy version> --sha <the merge commit, 40 hex> [--pr N] [--timeout S]\n');
      process.exit(2);
    }
    process.exit(await verifyCopyUpdate({ version: a['copy-update'], sha: /** @type {string} */ (a.sha), pr: a.pr ? Number(a.pr) : null, timeoutMs: Number(a.timeout) * 1000 }));
  }
  if (a['train-cars']) {
    if (!Number(a.pr)) {
      process.stderr.write('usage: prod-verify.mjs --train-cars --pr <the train release PR> [--post]\n');
      process.exit(2);
    }
    const r = await stampTrainCars(Number(a.pr), { post: a.post });
    if (r.ok && !r.train) console.log(`PR #${a.pr} is no train's release: nothing to stamp`);
    else if (r.ok) console.log(`${a.post ? 'STAMPED' : 'DRY RUN'}: ${r.cars.filter((c) => c.ok).length} of ${r.cars.length} cars of train #${r.train} (${r.rows.length} live rows${a.post ? '' : ', not written'})`);
    process.exit(r.ok && r.cars.every((c) => c.ok) ? 0 : 1);
  }
// A non-number --timeout makes the deadline NaN, and `Date.now() > NaN` is never true: a wait with no end.
  if (!/^\d+\.\d+\.\d+(\.\d+)?$/.test(a.version ?? '') || !/^\d+$/.test(a.timeout) || !(Number.isFinite(Number(a.timeout)) && Number(a.timeout) > 0) || (a.pr != null && !/^[1-9]\d*$/.test(a.pr)) || (a.sha != null && !/^[0-9a-f]{7,40}$/.test(a.sha))) {
    process.stderr.write('usage: prod-verify.mjs --version 0.1.NN|0.5.x.y [--pr N] [--sha <merge commit>] [--timeout S] | --train-cars --pr N [--post]\n');
    process.exit(2);
  }
  const target = production();
  if (!target) {
    await noProduction(a);
    process.exit(0);
  }
  let sha = a.sha ?? null;
  if (!sha && a.pr) {
    try {
      sha = /^[0-9a-f]{40}$/.exec(ghText(['pr', 'view', a.pr, '--json', 'mergeCommit', '--jq', '.mergeCommit.oid']))?.[0] ?? null;
    } catch {
      sha = null;
    }
  }
  const waited = await waitLive({ version: a.version, sha, timeoutMs: Number(a.timeout) * 1000, servesImpl: (v) => servesVersion(v, { target }) });
  const seen = waited.seen;
  if (waited.build) {
    console.log(`BUILD FAILED: ${a.version} will not be served: Cloudflare's ${previewProject()} build of ${sha.slice(0, 8)} ended ${waited.build.conclusion} (${waited.build.link ?? 'no link'}). Read its log, retry the deployment on Cloudflare, then run this again`);
    process.exit(1);
  }
  const page = target.proof === 'page';
  if (!waited.live) {
    console.log(`NOT LIVE: ${a.version} not served after ${a.timeout} s (${page ? `${target.url} does not carry it` : `bundle ${seen?.bundle ?? 'unknown'}`})`);
    process.exit(1);
  }
  console.log(`LIVE ${a.version} (${page ? target.url : seen.bundle})`);
  let smoke;
  try {
    smoke = await missingAsset(target.url);
  } catch (error) {
    smoke = { ok: false, why: `the request failed: ${String(error?.message ?? error).split('\n')[0]}` };
  }
  if (!smoke.ok) {
    console.log(`NOT SAFE: ${a.version} is live, and a missing asset answers ${smoke.why}`);
    process.exit(1);
  }
  console.log(`== a missing asset: ${smoke.why}`);
  for (const line of describe(await checkLedgers())) console.log(line);
  if (a.pr) await carEnd({ pr: Number(a.pr), detail: a.version, key: `release:${a.version}` });
}
