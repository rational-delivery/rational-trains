// @ts-check
// GitHub's CI (#2909): the checks at one commit, its combined status and its check runs, with why one was not run; whether
// each workflow has registered; what a job said; and what a change to a workflow file risks.
import { config } from '../../config.mjs';
import { attempt, CI_OPS, completed, noRunnerOf, seenAs, unsupported } from '../port.mjs';
import { WORKFLOW_FOLDERS } from './ci-folders.mjs';
import { githubActions } from './ci-policy.mjs';
import { pagesOf, restPages } from './gh/pages.mjs';
import { ghJson, ghText } from './gh/run.mjs';
import { refusalOf } from './needs-refusal.mjs';
import { registrationOf } from './workflows.mjs';

/** @typedef {import('../port.mjs').HostCheck} HostCheck */
/** @typedef {import('../port.mjs').Runner} Runner */

/** @type {Readonly<Record<string, import('../port.mjs').Seen>>} */
const STATUS = Object.freeze({ success: 'passed', pending: 'pending' });
/** A cancelled run was not run, never a red test (#2155). @type {Readonly<Record<string, import('../port.mjs').Seen>>} */
const CONCLUSION = Object.freeze({ success: 'passed', cancelled: 'not run' });
const SELF_HOSTED = 'self-hosted';

/** @param {{ status?: string, conclusion?: string | null }} run */
const runState = (run) => (run.status === 'completed' ? seenAs(CONCLUSION, String(run.conclusion)) : 'pending');

/**
 * The repository's self-hosted runners when they are every runner its jobs could take: an owner that is a user has no
 * organisation's or enterprise's runners, and every page is read; else null.
 * @param {(args: string[]) => any} gh @param {string} repo @returns {Runner[] | null}
 */
function inventoryOf(gh, repo) {
  try {
    if (gh(['api', `repos/${repo}`])?.owner?.type !== 'User') return null;
    const pages = pagesOf(gh, `repos/${repo}/actions/runners`, 'runners');
    const runners = pages.flatMap((p) => p?.runners ?? []);
    if (!(runners.length >= Number(pages[0]?.total_count))) return null;
    return runners.map((r) => ({ name: String(r.name), online: r.status === 'online', labels: (r.labels ?? []).map((/** @type {{ name: unknown }} */ l) => String(l.name)) }));
  } catch {
    return null;
  }
}

/** The labels a job asks for; none where they cannot be read. @param {(args: string[]) => any} gh @param {string} repo @param {number | undefined} job @returns {string[]} */
function labelsOf(gh, repo, job) {
  try {
    return (gh(['api', `repos/${repo}/actions/jobs/${job}`])?.labels ?? []).map(String);
  } catch {
    return [];
  }
}

/** Each queued Actions job of a self-hosted pool that no online runner can take says so; the inventory is read once, and only then. @param {HostCheck[]} runs @param {(args: string[]) => any} gh @param {string} repo */
function markRunnerless(runs, gh, repo) {
  /** @type {Runner[] | null | undefined} */
  let inventory;
  for (const c of runs.filter((r) => r.state === 'pending' && r.conclusion === 'queued' && r.workflow?.startsWith('workflow:'))) {
    const labels = labelsOf(gh, repo, c.job);
    if (!labels.some((l) => l.toLowerCase() === SELF_HOSTED)) continue;
    if (inventory === undefined) inventory = inventoryOf(gh, repo);
    const why = noRunnerOf(labels, inventory);
    if (why) c.noRunner = why;
  }
  return runs;
}

/**
 * A failed job whose own preflight refused a need on this very commit, workflow run and attempt was not run (#2169): the
 * marker is read from the job's check run alone, so another job's or an earlier attempt's refusal never classifies it, and
 * annotations that cannot be read leave it red.
 * @param {HostCheck} c @param {{ id: number }} flow @param {(args: string[]) => any} gh @param {string} repo @returns {HostCheck}
 */
function refusedOrRed(c, flow, gh, repo) {
  try {
    const found = (gh(['api', `repos/${repo}/check-runs/${c.job}/annotations?per_page=100`]) ?? []).map(refusalOf);
    const r = found.find((/** @type {import('./needs-refusal.mjs').Refusal | null} */ x) => x && x.sha === c.sha && x.run === Number(flow.id) && x.attempt === c.attempt);
    return r ? { ...c, state: 'not run', conclusion: r.why, refused: r.needs } : c;
  } catch {
    return c;
  }
}

/**
 * GitHub's combined status and every check run of one commit, through gh's own login: `workflow` its producer, `run` its
 * check suite, `attempt` its workflow run's attempt (Actions alone), `job` its check run (#1823).
 * @param {string} sha @param {{ gh?: (args: string[]) => any, repo?: string }} [o] @returns {HostCheck[]}
 */
export function github(sha, { gh = ghJson, repo = config().repo } = {}) {
  const at = `repos/${repo}/commits/${sha}`;
  const statuses = pagesOf(gh, `${at}/status`, 'statuses').flatMap((p) => (p?.statuses ?? []).map((/** @type {any} */ s) => ({ name: s.context, sha: p.sha, state: seenAs(STATUS, s.state), conclusion: s.state, url: s.target_url ?? '', workflow: 'status' })));
  const flows = new Map(pagesOf(gh, `repos/${repo}/actions/runs?head_sha=${sha}`, 'workflow_runs').flatMap((p) => p?.workflow_runs ?? []).map((w) => [w.check_suite_id, w]));
  const rerun = [...flows.values()].filter((w) => w.run_attempt > 1);
  const attempts = new Map(rerun.flatMap((w) => pagesOf(gh, `repos/${repo}/actions/runs/${w.id}/jobs?filter=all`, 'jobs').flatMap((p) => p?.jobs ?? [])).map((j) => [j.id, j.run_attempt]));
  const runs = pagesOf(gh, `${at}/check-runs?filter=all`, 'check_runs').flatMap((p) => (p?.check_runs ?? []).map((/** @type {any} */ r) => {
    const flow = flows.get(r.check_suite?.id);
    const tried = !flow ? null : flow.run_attempt > 1 ? (attempts.get(r.id) ?? 0) : 1;
    /** @type {HostCheck} */
    const c = { name: r.name, sha: r.head_sha, state: runState(r), conclusion: r.conclusion ?? r.status, url: r.html_url ?? r.details_url ?? '', workflow: flow ? `workflow:${flow.workflow_id}` : `app:${r.app?.slug ?? ''}`, run: Number(r.check_suite?.id) || 0, attempt: tried, job: Number(r.id) || 0 };
    return flow && r.conclusion === 'failure' && r.output?.annotations_count > 0 ? refusedOrRed(c, flow, gh, repo) : c;
  }));
  return [...statuses, ...markRunnerless(runs, gh, repo)];
}

/** @param {any} r a check run @returns {import('../port.mjs').AppRun} */
const appRunOf = (r) => ({
  ...{ id: String(r.id ?? ''), app: r.app?.slug ?? '', name: r.name ?? '', done: r.status === 'completed', conclusion: r.conclusion ?? null },
  ...{ url: r.details_url ?? null, startedAt: r.started_at ?? null, completedAt: r.completed_at ?? null },
});

/** @param {{ annotation_level: 'failure' | 'warning' | 'notice', title?: string | null, message?: string | null }} a @returns {import('../port.mjs').Annotation} */
const annotationOf = (a) => ({ level: a.annotation_level, title: a.title ?? '', message: a.message ?? '' });

/**
 * The CI port of one repository. `sh` runs every call, the queue's own runner among them; `repo`, owner/name, is the
 * repository asked; unset, the worktree's own remote, as gh fills it in.
 * @param {{ sh?: (cmd: string, args: string[]) => string, repo?: string }} [o] @returns {Readonly<import('../port.mjs').Ci>}
 */
export function githubCi({ sh = (_cmd, args) => ghText(args), repo } = {}) {
  const name = repo ?? '{owner}/{repo}';
  const run = (/** @type {string[]} */ args) => sh('gh', args);
  const api = (/** @type {string[]} */ args) => JSON.parse(run(args));
  /** @type {Map<string, import('../port.mjs').Due[]>} */
  const memo = new Map();
  return completed(CI_OPS, {
    checks: (sha) => attempt('checks', () => github(sha, { gh: api, repo: name })),
    appRuns: (sha) => attempt('appRuns', () => (api(['api', `repos/${name}/commits/${sha}/check-runs?per_page=100&filter=all`])?.check_runs ?? []).map(appRunOf)),
    registration: (pr, sha) => attempt('registration', () => registrationOf({ api, text: run, pr, sha, repo: name, on: repo ? ['--repo', repo] : [], memo })),
    // A commit status has no job, so nothing it could have said.
    annotations: ({ job }) => (job ? attempt('annotations', () => restPages(run, `repos/${name}/check-runs/${job}/annotations?per_page=100`).flat().map(annotationOf)) : unsupported('annotations')),
    workflowFolders: () => attempt('workflowFolders', () => [...WORKFLOW_FOLDERS]),
    policy: () => attempt('policy', () => githubActions),
  });
}
