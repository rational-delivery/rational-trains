// @ts-check
// The Kubernetes executor (#2229): the run's Job (#2228) applied in its context and namespace, watched part by part, each
// part's log streamed and its report fetched through the bundle seam (#2226); the Job is deleted at the end, on a
// refusal, past its limit, past its wait for room (#2230) and on a signal (#2436 SK1: the Job has no deadline of its own).
import { execFile, spawn, spawnSync } from 'node:child_process';
import readline from 'node:readline';

import { collectReport, stageBundle } from './bundle.mjs';
import { renderJob } from './kubernetes-job.mjs';
import { attempt, NOT_RUN } from './port.mjs';

/** @typedef {import('./port.mjs').RunSpec} RunSpec */
/**
 * `callMs` bounds each kubectl call, so a stalled one still reaches the limit and the delete. `collect` fetches part `part` (from 1) of `parts` by its GET; by default collectReport, one part under the run's own
 * name and several each under `<run>-part-<i>`.
 * @typedef {{ cluster: import('./kubernetes-job.mjs').Cluster, signer: string, environment: import('./bundle.mjs').TestEnvironment, reports: string, oci?: import('./bundle.mjs').Oci | null, inbox?: string, writer?: string, kubectl?: string, fetchImpl?: typeof fetch, out?: { write: (text: string) => unknown }, pollMs?: number, limitMs?: number, callMs?: number, waitMs?: number, nudgeMs?: number, mark?: (stage: string, detail: string) => void, collect?: (part: number, parts: number, get: string, run: string) => Promise<{ status: number }> }} Place
 */
/** `report` false: the part left none, so it is no pass; `expired` true: it never ran, its wait for room expired (#2230). @typedef {{ part: number, status: number, report: boolean, expired?: boolean }} PartOutcome */
/** @typedef {import('./port.mjs').Outcome & { job: string, parts: PartOutcome[] }} KubernetesOutcome */
/**
 * A Job being watched: `pods` each part's Pod in the last listing, null where none is left; `waiting` since when a part
 * has been refused by the quota, and `waited` the milliseconds of the waits that ended.
 * @typedef {{ at: Place, k: ReturnType<typeof kubectlOf>, name: string, parts: number, logs: ReturnType<typeof streamLog>[], say: (line: string) => void, pods: any[], followed: Set<string>, waiting: { since: number, nudged: number, why: string } | null, waited: number }} Watched
 */

const POLL_MS = 5000;
const LIMIT_MS = 2 * 3600_000;
const FOLLOW_MS = 30_000;
const TAIL = 40;
const MISSES = 3;
const CALL_MS = 120_000;
const WAIT_MS = 60 * 60_000;
const NUDGE_MS = 30_000;
const EXPIRED = 'Expired';
const INDEX = 'batch.kubernetes.io/job-completion-index';
const STUCK = new Set(['CreateContainerConfigError', 'ErrImagePull', 'ImagePullBackOff', 'InvalidImageName']);
const SIGNALS = /** @type {const} */ (['SIGHUP', 'SIGINT', 'SIGTERM']);
const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));
const took = (/** @type {number} */ ms) => (ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`);

/** @param {Place} at */
function kubectlOf(at) {
  const program = at.kubectl ?? 'kubectl';
  const base = ['--context', at.cluster.context, '-n', at.cluster.namespace];
  /** @param {string[]} args @param {string} [input] @returns {Promise<{ status: number, stdout: string, stderr: string }>} */
  const call = (args, input) =>
    new Promise((resolve) => {
      const child = execFile(program, [...base, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: at.callMs ?? CALL_MS }, (error, stdout, stderr) => {
        const code = /** @type {{ code?: unknown } | null} */ (error)?.code;
        resolve({ status: error ? (typeof code === 'number' ? code : 127) : 0, stdout, stderr: stderr || (error?.message ?? '') });
      });
      // A kubectl that exits before reading its input: its own exit and stderr say why.
      child.stdin?.on('error', () => {});
      child.stdin?.end(input ?? '');
    });
  const follow = (/** @type {string} */ pod) => spawn(program, [...base, 'logs', '-f', `pod/${pod}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  const remove = (/** @type {string} */ job) => spawnSync(program, [...base, 'delete', 'job', job, '--ignore-not-found', '--wait=false'], { encoding: 'utf8', timeout: 60_000 });
  return { call, follow, remove, by: `kubectl ${base.join(' ')}` };
}

/** One part's log, each line said with its part and its tail kept. @param {ReturnType<typeof kubectlOf>} k @param {string} pod @param {string} label @param {(line: string) => void} say */
function streamLog(k, pod, label, say) {
  const child = k.follow(pod);
  /** @type {string[]} */
  const tail = [];
  const keep = (/** @type {string} */ line) => {
    tail.push(line);
    if (tail.length > TAIL) tail.shift();
    say(`[${label}] ${line}`);
  };
  for (const stream of [child.stdout, child.stderr]) if (stream) readline.createInterface({ input: stream }).on('line', keep);
  const done = new Promise((resolve) => (child.on('close', resolve), child.on('error', resolve)));
  return { child, tail, done };
}

/** @param {{ status?: { conditions?: { type: string, status: string }[] } }} job */
const endOf = (job) => job.status?.conditions?.find((c) => ['Complete', 'Failed'].includes(c.type) && c.status === 'True')?.type ?? null;
/** @param {any} pod @returns {number | null} */
const exitCode = (pod) => pod?.status?.containerStatuses?.[0]?.state?.terminated?.exitCode ?? null;

/** A late part's links still answer: its wait for room, then the run's limit (#2472). @param {Place} at */
const lastsOf = (at) => ((at.waitMs ?? WAIT_MS) + (at.limitMs ?? LIMIT_MS)) / 1000;

/** The names the run's report and journal row read where it ran, as the local and image adapters give theirs. @param {Place} at @param {RunSpec} given @returns {Promise<KubernetesOutcome>} */
async function drive(at, given) {
  const where = given.env.RUN_RUNNER_LOCATION || `${at.cluster.context}/${at.cluster.namespace}`;
  const spec = { ...given, env: { ...given.env, RUN_RUNNER: 'kubernetes', RUN_RUNNER_LOCATION: where, RUN_DIR: given.run } };
  const say = (/** @type {string} */ line) => (at.out ?? process.stdout).write(`${line}\n`);
  const draft = { env: { RUN_REPORT_PUT: '', RUN_TEST_ENV: JSON.stringify(at.environment), RUN_REPORTS_AT: at.reports }, reports: [] };
  renderJob(spec, { ...at.cluster, staged: draft });
  const staged = await stageBundle({ source: spec.source, run: spec.run, parts: spec.parts, signer: at.signer, environment: at.environment, reports: at.reports, oci: at.oci, fetchImpl: at.fetchImpl, lasts: lastsOf(at) });
  const job = renderJob(spec, { ...at.cluster, staged });
  const name = job.metadata.name;
  const k = kubectlOf(at);
  /** @type {ReturnType<typeof streamLog>[]} */
  const logs = [];
  const remove = () => {
    logs.forEach((l) => l.child.kill());
    const r = k.remove(name);
    if (r.status !== 0) say(`!! the Job ${name} was not deleted (${(r.stderr || r.error?.message || '').trim()}): ${k.by} delete job ${name}`);
  };
  /** @type {Promise<unknown>} */
  let applying = Promise.resolve();
  const onSignal = (/** @type {NodeJS.Signals} */ signal) => {
    SIGNALS.forEach((s) => process.off(s, onSignal));
    void applying.then(() => (remove(), process.kill(process.pid, signal)));
  };
  SIGNALS.forEach((s) => process.on(s, onSignal));
  const started = Date.now();
  try {
    const apply = k.call(['apply', '-f', '-'], JSON.stringify(job));
    applying = apply;
    const applied = await apply;
    if (applied.status !== 0) throw new Error(`the Job ${name} was not applied: ${applied.stderr.trim()}`);
    say(`== the Job ${name}: ${spec.parts} part${spec.parts > 1 ? 's' : ''} in ${k.by}`);
    /** @type {Watched} */
    const w = { at, k, name, parts: spec.parts, logs, say, pods: [], followed: new Set(), waiting: null, waited: 0 };
    const end = await watch(w);
    if (end !== EXPIRED) await Promise.race([Promise.all(logs.map((l) => l.done)), new Promise((resolve) => setTimeout(resolve, FOLLOW_MS).unref())]);
    const parts = await collectParts(w, spec.run, staged.reports, end === EXPIRED);
    const failed = parts.find((p) => !p.expired && p.status !== 0)?.status;
    const status = failed ?? (end === EXPIRED ? NOT_RUN.exit : end === 'Complete' ? 0 : 1);
    const notRun = status === NOT_RUN.exit ? { notRun: NOT_RUN.why } : {};
    return { status, log: null, reports: at.reports, seconds: { run: Math.round((Date.now() - started) / 1000), provision: null }, job: name, parts, ...notRun, waited: Math.round(w.waited / 1000) };
  } finally {
    SIGNALS.forEach((s) => process.off(s, onSignal));
    remove();
  }
}

/** A Pending Pod's container waiting on a reason it never leaves by itself, or null. @param {any} pod */
const stuckOf = (pod) => (pod.status?.phase === 'Pending' && (pod.status.containerStatuses ?? []).map((/** @type {any} */ c) => c.state?.waiting).find((/** @type {any} */ s) => STUCK.has(s?.reason))) || null;

/** Each part's latest Pod by its completion index, its log followed once it starts; a Pod that cannot start refuses the run (#2472). @param {Watched} w @param {any[]} items */
function seePods(w, items) {
  w.pods = Array.from({ length: w.parts }, () => null);
  for (const pod of items) {
    const i = Number(pod.metadata?.annotations?.[INDEX]);
    if (!(i >= 0 && i < w.parts)) continue;
    w.pods[i] = pod;
    const stuck = stuckOf(pod);
    if (stuck) throw new Error(`part ${i + 1}/${w.parts}'s Pod ${pod.metadata.name} cannot start, ${stuck.reason}${stuck.message ? `: ${stuck.message}` : ''}: the Job is deleted, nothing recorded`);
    if (w.followed.has(pod.metadata.name) || pod.status?.phase === 'Pending') continue;
    w.followed.add(pod.metadata.name);
    w.logs[i] = streamLog(w.k, pod.metadata.name, `part ${i + 1}/${w.parts}`, w.say);
  }
}

/**
 * The quota's refusal of a part's Pod, while a part has none: the Job's newest FailedCreate that names a quota; undefined
 * where the events could not be read, which neither starts nor ends a wait. @param {Watched} w @returns {Promise<string | null | undefined>}
 */
async function quotaRefusal(w) {
  if (w.pods.length === w.parts && w.pods.every(Boolean)) return null;
  const read = await w.k.call(['get', 'events', '--field-selector', `involvedObject.name=${w.name},reason=FailedCreate`, '-o', 'json']);
  if (read.status !== 0) return undefined;
  const when = (/** @type {any} */ e) => String(e.lastTimestamp ?? e.eventTime ?? '');
  const quota = JSON.parse(read.stdout).items.filter((/** @type {any} */ e) => /exceeded quota/.test(String(e.message))).sort((/** @type {any} */ a, /** @type {any} */ b) => when(a).localeCompare(when(b)));
  return quota.length ? String(quota.at(-1).message).replace(/^.*?forbidden: /, '') : null;
}

/**
 * #2230: waiting (quota) said and journaled once, its end too; the Job nudged now and then, as the Job controller's own
 * backoff did not start a refused part once room freed. @param {Watched} w @param {string | null} refused
 */
async function waitForRoom(w, refused) {
  const now = Date.now();
  if (!refused && w.waiting) {
    const waited = took(now - w.waiting.since);
    w.waited += now - w.waiting.since;
    w.waiting = null;
    w.say(`== resumed: every part has its Pod, after ${waited} waiting (quota)`);
    w.at.mark?.('tests_resumed', `resumed after ${waited} waiting (quota)`);
  } else if (refused && !w.waiting) {
    w.waiting = { since: now, nudged: now, why: refused };
    w.say(`== waiting (quota): ${refused}; the run starts when room frees, and is not run past ${took(w.at.waitMs ?? WAIT_MS)}`);
    w.at.mark?.('tests_waiting', `waiting (quota): ${refused}`);
  } else if (w.waiting && now - w.waiting.nudged >= (w.at.nudgeMs ?? NUDGE_MS)) {
    w.waiting.nudged = now;
    await w.k.call(['annotate', 'job', w.name, `rational-trains/nudged=${now}`, '--overwrite']);
  }
}

/** Until the Job is Complete or Failed, past the run's limit (a refusal) or past its wait for room (EXPIRED). @param {Watched} w @returns {Promise<string>} */
async function watch(w) {
  const [limit, wait] = [w.at.limitMs ?? LIMIT_MS, w.at.waitMs ?? WAIT_MS];
  const clock = { started: Date.now(), misses: 0 };
  for (;; await sleep(w.at.pollMs ?? POLL_MS)) {
    const end = await look(w, clock);
    if (end) return end;
    if (w.waiting && Date.now() - w.waiting.since > wait) return expire(w, w.waiting);
    if (!w.waiting && Date.now() - clock.started > limit) throw new Error(`the Job ${w.name} did not end within ${Math.round(limit / 60_000)} minutes: deleted, nothing recorded`);
  }
}

/** One read of the Job and its Pods, a wait for room said: its end, or null; the run's clock restarts once it resumes. @param {Watched} w @param {{ started: number, misses: number }} clock */
async function look(w, clock) {
  const read = await w.k.call(['get', 'job', w.name, '-o', 'json']);
  if (read.status !== 0 && (/NotFound/.test(read.stderr) || ++clock.misses >= MISSES)) throw new Error(`the Job ${w.name} could not be read: ${read.stderr.trim()}`);
  if (read.status === 0) clock.misses = 0;
  const listed = await w.k.call(['get', 'pods', '-l', `job-name=${w.name}`, '-o', 'json']);
  if (listed.status === 0) seePods(w, JSON.parse(listed.stdout).items);
  const end = read.status === 0 ? endOf(JSON.parse(read.stdout)) : null;
  const was = w.waiting;
  // A Job that failed while a part waited never resumed: that part never ran.
  const refused = end ? null : await quotaRefusal(w);
  if (end !== 'Failed' && refused !== undefined) await waitForRoom(w, refused);
  if (was && !w.waiting) clock.started = Date.now();
  return end;
}

/** @param {Watched} w @param {NonNullable<Watched['waiting']>} waiting */
function expire(w, waiting) {
  const waited = took(Date.now() - waiting.since);
  w.waited += Date.now() - waiting.since;
  w.say(`!! ${NOT_RUN.words}: ${waiting.why}, for ${waited}; the Job is deleted, and no verdict of its tests recorded`);
  w.at.mark?.('tests_wait_expired', `${NOT_RUN.words}: ${waited} waiting (quota), ${waiting.why}`);
  return EXPIRED;
}

/**
 * Every part's report fetched, whatever the Job's end: a failed part says its log's end, and a part with no report
 * (one Kubernetes deleted once another failed, under backoffLimit 0) is named, never read as passed. Past the wait for
 * room, a part whose Pod never ended is expired, never fetched.
 * @param {Watched} w @param {string} run @param {string[]} gets @param {boolean} expired @returns {Promise<PartOutcome[]>}
 */
async function collectParts(w, run, gets, expired) {
  const { at, parts: n, say } = w;
  const collect = at.collect ?? ((part, parts, get, name) => collectReport({ get, run: parts > 1 ? `${name}-part-${part}` : name, reports: at.reports, inbox: at.inbox, writer: at.writer, fetchImpl: at.fetchImpl }));
  /** @type {PartOutcome[]} */
  const out = [];
  for (let i = 0; i < n; i++) {
    const [pod, label] = [w.pods[i], `part ${i + 1}/${n}`];
    if (expired && !['Succeeded', 'Failed'].includes(pod?.status?.phase)) {
      out.push({ part: i + 1, status: NOT_RUN.exit, report: false, expired: true });
      continue;
    }
    if (pod?.status?.phase === 'Failed') say([`!! ${label} failed, exit ${exitCode(pod) ?? 'unknown'}; its log ends:`, ...(w.logs[i]?.tail ?? ['(no log)']).map((l) => `   ${l}`)].join('\n'));
    const got = await collect(i + 1, n, gets[i], run).catch((/** @type {Error} */ e) => (say(`!! ${label} left no report (${pod ? `its Pod ${pod.status?.phase ?? 'unknown'}` : 'no Pod of it is left'}: ${e.message}): the run is not passed`), null));
    out.push({ part: i + 1, status: got ? got.status : exitCode(pod) || 1, report: Boolean(got) });
  }
  return out;
}

/** @param {Place} at @returns {import('./port.mjs').TestExecutor} */
export const kubernetesExecutor = (at) => ({ name: 'kubernetes', run: (spec) => attempt(spec, () => drive(at, spec)) });
