// @ts-check
// An in-memory CI for tests (#1997, #2905, #2909): a world's checks, workflow files, registrations, runners and annotations,
// for a host with runs and jobs, or one with commit statuses alone.
import { current, noRunnerOf, registered, seenAs } from '../port.mjs';
import { answering, rowOf } from './answers.mjs';

/** @typedef {import('../port.mjs').Runner} Runner */
/** @typedef {import('../port.mjs').Seen} Seen */
/** @typedef {import('../port.mjs').HostCheck} HostCheck */
/**
 * A queued job (`conclusion: 'queued'`) asks for its runner by `labels`. `word`, in place of a state, is the host's own.
 * @typedef {{ name: string, state?: Seen, word?: string, conclusion?: string, url?: string, at?: string, completedAt?: string | null, workflow?: string, run?: number, attempt?: number | null, job?: number, labels?: string[] }} FakeCheck
 */
/** `jobs` are its checks' names; it applies unless said. @typedef {{ path: string, name: string, jobs: string[], applies?: boolean | string }} FakeWorkflow */
/**
 * `runners.complete` false is a list that is not every runner the jobs could take. `annotations` by the check's name.
 * `workflows` are the files at a commit, read in the first of `folders` that holds one; with none named, the host does not
 * list them. `runs` false: the host has commit statuses alone. `words`: its words for a check's state. `risks`, by a workflow
 * file's path, what any change of it risks; a file it does not name nobody judges.
 * @typedef {{ prs?: { number: number }[], checks?: Record<string, FakeCheck[]>, apps?: Record<string, Partial<import('../port.mjs').AppRun>[]>, registrations?: Record<string, import('../port.mjs').Registration>, workflows?: Record<string, FakeWorkflow[]>, folders?: string[], runs?: boolean, words?: Record<string, Seen>, risks?: Record<string, import('../port.mjs').Risk[]>, runners?: { complete: boolean, list: Runner[] }, annotations?: Record<string, import('../port.mjs').Annotation[]> }} CiPart
 */
/** @typedef {CiPart & import('./answers.mjs').Faults} CiWorld */

const CONCLUSION = Object.freeze({ passed: 'success', failed: 'failure', pending: 'in_progress', 'not run': 'cancelled' });
const OF_A_RUN = /** @type {const} */ (['run', 'attempt', 'job']);
const GIVEN = /** @type {const} */ (['at', 'completedAt', 'workflow', ...OF_A_RUN]);
const FOLDERS = Object.freeze(['.ci/workflows']);

/** @param {FakeCheck} c @param {string} sha @param {CiWorld} w @returns {HostCheck} */
function hostCheck(c, sha, { runners, words = {}, runs = true }) {
  const state = c.state ?? seenAs(words, String(c.word));
  const conclusion = c.conclusion ?? c.word ?? CONCLUSION[state];
  const asks = state === 'pending' && conclusion === 'queued' && c.labels?.includes('self-hosted');
  const noRunner = asks ? noRunnerOf(c.labels ?? [], runners?.complete ? runners.list : null) : null;
  const given = GIVEN.filter((k) => c[k] !== undefined && (runs || !(/** @type {readonly string[]} */ (OF_A_RUN).includes(k))));
  return { name: c.name, sha, state, conclusion, url: c.url ?? '', ...Object.fromEntries(given.map((k) => [k, c[k]])), ...(noRunner ? { noRunner } : {}) };
}

/** @param {CiWorld} w @param {string} sha */
const checksAt = (w, sha) => (w.checks?.[sha] ?? []).map((c) => hostCheck(c, sha, w));

/** The name a producer registers under: a workflow, or, with statuses alone, a workflow's job. @param {CiWorld} w @param {string | undefined} workflow @param {string} job */
const keyOf = (w, workflow, job) => (w.runs === false ? [workflow, job].filter(Boolean).join(' / ') : String(workflow));

/** What has registered, read off the checks; a run is done once every job its file names has settled. @param {CiWorld} w @param {string} sha */
function producersAt(w, sha) {
  const checks = current(checksAt(w, sha));
  return [...new Set(checks.map((c) => keyOf(w, c.workflow, c.name)))].map((key) => {
    const own = checks.filter((c) => keyOf(w, c.workflow, c.name) === key);
    const run = w.runs === false ? undefined : Math.max(...own.map((c) => c.run ?? 0));
    const last = own.filter((c) => c.run === run);
    const jobs = run === undefined ? [] : (w.workflows?.[sha]?.find((f) => f.name === key)?.jobs ?? []);
    const done = last.every((c) => c.state !== 'pending') && jobs.every((job) => last.some((c) => c.name === job));
    return { key, name: key, workflow: own[0].workflow, ...(run === undefined ? { job: own[0].name } : { run }), done };
  });
}

/** What the files of the first folder that is there name; null where the world names none. @param {CiWorld} w @param {string} sha @returns {import('../port.mjs').Due[] | null} */
function dueAt(w, sha) {
  const files = w.workflows?.[sha];
  if (!files) return null;
  const inside = (/** @type {string} */ folder) => files.filter((f) => f.path.startsWith(`${folder}/`));
  const read = (w.folders ?? FOLDERS).map(inside).find((found) => found.length) ?? [];
  return read.flatMap(({ name, jobs, applies = true }) => (w.runs === false ? jobs.map((job) => keyOf(w, name, job)) : [name]).map((key) => ({ key, name: key, applies })));
}

/** @param {CiWorld} w @returns {import('../port.mjs').CiPolicy} */
const policyOf = (w) => ({ host: 'fake', owns: (file) => Object.hasOwn(w.risks ?? {}, file), risks: ({ path }) => w.risks?.[path] ?? [] });

/** @param {CiWorld} w @param {import('./answers.mjs').Answer} answer @returns {import('../port.mjs').Ci} */
const ciOver = (w, answer) => ({
  checks: (sha) => answer('checks', [sha], () => checksAt(w, sha)),
  appRuns: (sha) => answer('appRuns', [sha], () => (w.apps?.[sha] ?? []).map((r, i) => ({ id: String(i + 1), app: '', name: '', done: true, conclusion: null, url: null, startedAt: null, completedAt: null, ...r }))),
  registration: (pr, sha) =>
    answer('registration', [pr, sha], () => {
      rowOf(w.prs, pr, 'pull request');
      if (w.workflows) return registered('the host', dueAt(w, sha), producersAt(w, sha));
      return w.registrations?.[sha] ?? { state: /** @type {const} */ ('unknown'), producers: [], reason: `the world names no registration at ${sha.slice(0, 7)}` };
    }),
  annotations: (check) => answer('annotations', [check], () => w.annotations?.[check.name] ?? []),
  workflowFolders: () => answer('workflowFolders', [], () => [...(w.folders ?? FOLDERS)]),
  policy: () => {
    const asked = answer('policy', [], () => null);
    return asked.ok ? { ok: true, value: policyOf(w) } : asked;
  },
});

/** @param {CiWorld} [world] @returns {Readonly<import('../port.mjs').Ci & { calls: unknown[][], world: CiWorld }>} */
export function fakeCi(world = {}) {
  const w = structuredClone(world);
  const { calls, answer } = answering(w);
  return Object.freeze({ calls, world: w, ...ciOver(w, answer) });
}
