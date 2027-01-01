// @ts-check
// The one chooser (#2906): a repository's code host, CI, tracker and web addresses. It reads the reference's host and nothing
// else, never a text among a call's arguments: a comment that names another repository still goes to its own issue's host.
// And what a host brings to the setup, the doctor and the checks (#2920), chosen by RT_CODE_HOST as the settings read say it.
import { config } from '../config.mjs';
import { githubAdapter } from './github/adapter.mjs';
import { HOSTS, hostOf } from './remotes.mjs';

export { sourceRepo, templatesOf, webOf } from './remotes.mjs';
/** The limits this machine's calls met, read of a state folder and judged at a moment; the port's `limits` is this deployment's, now (#2914). */
export { limitRecords, standingLimits } from './github/gh/limit.mjs';

/** @typedef {import('./port.mjs').RepoRef} RepoRef */
/** @typedef {{ codeHost: import('./port.mjs').CodeHost, ci: import('./port.mjs').Ci, tracker: import('./port.mjs').IssueTracker }} Ports */
/**
 * The caller's own runners, so its retries, time limits and seams stay: `gh` answers a command's text or throws; `sh`, the
 * queue's, takes the code host's and the CI's calls in its place, but for the list of releases.
 * @typedef {{ gh?: (args: string[], input?: string, opts?: object) => any, sh?: (cmd: string, args: string[], opts?: object) => string, fetch?: typeof globalThis.fetch, env?: Record<string, string | undefined> }} Runners
 */
/** @typedef {(args: string[], input?: string, opts?: object) => string} Runner a command's text, or a throw */
/** @typedef {{ status: number | null, stdout: string, stderr: string }} Ran */
/** @typedef {(file: string, args: string[], o?: { timeoutMs?: number }) => Ran} Run */
/** @typedef {(ok: boolean | null, text: string) => void} Say one line of the machine step: null is neither right nor wrong */
/**
 * What a person types on this host, or the setup runs on their yes: an argv, or the words to print. `openPr`'s base is the
 * host's own where none is given; `mergeSaid` opens a closed one again first.
 * @typedef {{ signIn: readonly string[], signInState: string, gitSignIn: string, boardAccess: string, openPr: (pr: { repo: string, base?: string, branch: string, title: string, body: string }) => string[], mergePr: (repo: string, number: number) => string[], mergeSaid: (number: number, closed?: boolean) => string, newIssue: string, createLabel: (repo: string, label: { name: string, description: string }) => string, createMilestone: (repo: string, title?: string) => string, viewBoard: (owner: string, number: number | string) => string[] }} Commands
 */
/**
 * What the setup, the doctor and the deployment check ask of a host beside the ports (#2920). `cli` its command's name in a
 * title; `checks` the doctor's rows; `machine` says the machine step's lines and gives its facts, `tool` being the step's own
 * look for a command, with its [macOS, Linux] install; `signIn` reads those facts, or asks where that step did not run, who is
 * signed in and whether a board is in reach; `ownersLine` RT_OWNERS as its logins compare; `api` where a token reads a repository.
 * @typedef {object} Setup
 * @property {string} cli
 * @property {readonly import('../../train/doctor/core.mjs').Check[]} checks
 * @property {(m: { run: Run, tool: (name: string, install: readonly string[]) => boolean, git: boolean, say: Say, again: string }) => Record<string, unknown>} machine
 * @property {(io: { run: Run }, facts?: Record<string, any>) => { signedIn: boolean, board: boolean }} signIn
 * @property {(raw: unknown) => string} ownersLine
 * @property {(repo: string) => string} api
 * @property {Commands} commands
 */
/**
 * `ports` takes the checkout's repository as its third: a call names every repository but that one. `runner` runs a call whose
 * caller has no runner of its own. `boards` null: the host has no project boards; `alerts` null: it keeps none on a
 * repository's dependencies. `refusal` is how a check says there that its needs were refused, and how that is read (#2169).
 * `ownPr` is a branch's pull request and never a fork's, which the port's `prs` gives too (#2919).
 * @typedef {import('./remotes.mjs').Host & { ports: (ref: RepoRef, runners: Runners, checkout?: () => { codeHost: 'github', repo: string }) => Ports, runner: Runner, boards: typeof boards | null, setup: Setup, alerts: typeof githubAdapter.alerts | null, refusal: typeof githubAdapter.refusal, ownPr: (gh: Runner, branch: string, repo?: string) => Pick<import('./port.mjs').Pr, 'number' | 'state' | 'base' | 'head' | 'body'> }} Adapter
 */

/** The boards' own functions, for the tool that makes one: no other of the four hosts has boards an API can make. */
export const { boards } = githubAdapter;

/** @type {Readonly<Record<import('../config.mjs').Config['codeHost'], Adapter>>} */
const BY_NAME = Object.freeze({ github: githubAdapter });
const ADAPTERS = Object.freeze(Object.values(BY_NAME));

/** The host RT_CODE_HOST names in the settings read; where none were, the system's default. @param {Pick<import('../settings.mjs').Settings, 'get'> | null} [settings] @returns {Adapter} */
export const chosenHost = (settings) => BY_NAME[/** @type {keyof typeof BY_NAME} */ (settings?.get('codeHost') ?? 'github')];

/**
 * The host a tool's settings name, unless its io brings one. Settings that do not read give the default: the setup, the doctor
 * and the check each refuse them in a line of their own, and still say the rest.
 * @param {{ host?: Adapter, settings: () => Pick<import('../settings.mjs').Settings, 'get'> | null }} io @returns {Adapter}
 */
export function hostFor(io) {
  if (io.host) return io.host;
  try {
    return chosenHost(io.settings());
  } catch {
    return chosenHost();
  }
}

/** The host the system's own source is on. */
export const sourceHost = BY_NAME.github;

const NO_CHECKOUT = () => {
  throw new Error('no checkout is asked for');
};

/**
 * The three ports of `repo`, owner/name, on `host`, every call naming it: a setup's or a check's target is often another
 * checkout than the one it runs in. @param {Adapter} host @param {string} repo @param {Runners} runners @returns {Ports}
 */
export function portsAt(host, repo, runners) {
  const [owner, name] = repo.split('/');
  return host.ports({ host: host.host, owner, name }, runners, NO_CHECKOUT);
}

/** An answer, or what its call threw, kept whole. @template T @param {import('./port.mjs').Result<T>} r @returns {T} */
export function valueOf(r) {
  if (r.ok) return r.value;
  throw (/** @type {import('./port.mjs').Refusal} */ (r).cause);
}

/**
 * An issue its caller cannot go on without (#2915): one the tracker has not is a failure, never an empty body.
 * @template {keyof import('./port.mjs').Issue} F @param {import('./port.mjs').IssueTracker} tracker @param {number} n @param {readonly F[]} fields
 */
export function issueHere(tracker, n, fields) {
  const issue = valueOf(tracker.issue(Number(n), fields));
  if (!issue) throw new Error(`no issue #${n}`);
  return issue;
}

/** The product's repository, on the host RT_CODE_HOST names. @param {Pick<import('../config.mjs').Config, 'codeHost' | 'repoOwner' | 'repoName'>} [cfg] @returns {RepoRef} */
export const productRepo = (cfg = config()) => ({ host: HOSTS[cfg.codeHost].host, owner: cfg.repoOwner, name: cfg.repoName });

/** The product's host. @param {RepoRef} [ref] @returns {Adapter} */
export const productHost = (ref = productRepo()) => hostOf(ref, ADAPTERS);

/**
 * The product's ports, each call with `limits` (a runner's options) where the adapter sets none of its own; `gh` the
 * caller's own runner, else the host's. @param {object} [limits] @param {Runners['gh']} [gh] @returns {Ports}
 */
export function productPorts(limits = {}, gh = undefined) {
  const ref = productRepo();
  const run = gh ?? productHost(ref).runner;
  return portsOf(ref, { gh: (args, input, opts) => run(args, input, { ...limits, ...opts }) });
}

/** The three ports of one repository. @param {RepoRef} ref @param {Runners} [runners] @param {readonly Adapter[]} [hosts] @returns {Ports} */
export const portsOf = (ref, runners = {}, hosts = ADAPTERS) => hostOf(ref, hosts).ports(ref, runners);
