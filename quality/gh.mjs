// A rate-limited call tries its REST twin once (restFallback), then waits 30 s, doubling, until GH_LIMIT_WAIT_MIN minutes have passed; any other error throws at once.
import { execFileSync } from 'node:child_process';
import { loadSettings } from '../lib/settings.mjs';
import { limitStop } from '../lib/stops.mjs';

// `gh project` reports a rate-limited owner lookup as "unknown owner type": the owner here is a constant.
const LIMITED = /rate limit|secondary rate|abuse detection|was submitted too quickly|unknown owner type/i;
const FIRST_WAIT_MS = 30_000;
const JQ_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** `.a.b`: a plain path, read key by key so no pattern has to backtrack over the whole of it (semgrep's detect-redos). */
const plainJq = (jq) => jq.startsWith('.') && jq.slice(1).split('.').every((key) => JQ_KEY.test(key));
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// gh's own error line only: error.message repeats the call's arguments, and stdout
// can carry a comment body, either of which may say "rate limit" about something else.
export const limited = (error) => LIMITED.test(String(error?.stderr ?? ''));

/** A REST field's value, never `undefined`: a missing one fails the fallback rather than map to a wrong value. */
const need = (value, what) => {
  if (value === undefined) throw new Error(`gh: the REST fallback's answer has no ${what}`);
  return value;
};
const labelsOf = (r) => need(r.labels, 'labels').map((l) => ({ color: l.color, description: l.description ?? '', id: l.node_id, name: l.name }));
const ISSUE_FIELDS = {
  body: (r) => need(r.body, 'body') ?? '',
  title: (r) => need(r.title, 'title'),
  number: (r) => need(r.number, 'number'),
  state: (r) => need(r.state, 'state').toUpperCase(),
  labels: labelsOf,
};
const PR_FIELDS = {
  ...ISSUE_FIELDS,
  state: (r) => (need(r.merged_at, 'merged_at') ? 'MERGED' : need(r.state, 'state').toUpperCase()),
  headRefOid: (r) => need(r.head?.sha, 'head.sha'),
  headRefName: (r) => need(r.head?.ref, 'head.ref'),
  baseRefName: (r) => need(r.base?.ref, 'base.ref'),
  mergeCommit: (r) => (need(r.merged_at, 'merged_at') ? { oid: need(r.merge_commit_sha, 'merge_commit_sha') } : null),
};
const FLAGS = { '--json': 'json', '--jq': 'jq', '-q': 'jq', '--repo': 'repo', '-R': 'repo', '--body': 'body', '-b': 'body', '--body-file': 'bodyFile', '-F': 'bodyFile' };

/** A value as `gh --jq` prints it: a string bare, null as nothing, anything else as compact JSON. */
const jqText = (v) => (v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v));

/**
 * @param {string[]} args
 * @param {string} [input]
 * @returns {{ args: string[], input?: string, answer: (text: string) => string | null } | null}
 */
export function restFallback(args, input) {
  const [noun, verb, n, ...rest] = args.map(String);
  if (!['issue', 'pr'].includes(noun) || !['view', 'comment'].includes(verb) || !/^[1-9][0-9]{0,9}$/.test(n ?? '')) return null;
  /** @type {Record<string, string>} */
  const f = {};
  for (let i = 0; i < rest.length; i += 1) {
    const eq = rest[i].startsWith('--') ? rest[i].indexOf('=') : -1;
    const name = FLAGS[eq < 0 ? rest[i] : rest[i].slice(0, eq)];
    const value = eq < 0 ? rest[(i += 1)] : rest[i].slice(eq + 1);
    if (!name || value === undefined || name in f) return null;
    f[name] = value;
  }
  if (f.repo !== undefined && !REPO.test(f.repo)) return null;
  const base = `repos/${f.repo ?? '{owner}/{repo}'}`;
  if (verb === 'comment') {
    if (f.json !== undefined || f.jq !== undefined || (f.body === undefined) === (f.bodyFile === undefined)) return null;
    if (f.bodyFile !== undefined && (f.bodyFile !== '-' || input == null)) return null;
    return { args: ['api', '--method', 'POST', `${base}/issues/${n}/comments`, '--input', '-', '--jq', '.html_url'], input: JSON.stringify({ body: f.body ?? input }), answer: (text) => text };
  }
  const fields = String(f.json ?? '').split(',');
  const map = noun === 'pr' ? PR_FIELDS : ISSUE_FIELDS;
  if (f.json === undefined || f.body !== undefined || f.bodyFile !== undefined || !fields.every((x) => Object.hasOwn(map, x))) return null;
  if (f.jq !== undefined && !plainJq(f.jq)) return null;
  const answer = (text) => {
    const r = JSON.parse(text);
    if (noun === 'issue' && r.pull_request) return null;
    const out = Object.fromEntries(fields.map((x) => [x, map[x](r)]));
    if (f.jq === undefined) return JSON.stringify(out);
    /** @type {unknown} */
    let v = out;
    for (const key of f.jq.slice(1).split('.')) {
      if (v == null) break;
      // jq fails to index a string, a number or an array by name: gh would not answer, so neither does this.
      if (typeof v !== 'object' || Array.isArray(v)) return null;
      v = Object.hasOwn(v, key) ? v[key] : null;
    }
    return jqText(v);
  };
  return { args: ['api', `${base}/${noun === 'pr' ? 'pulls' : 'issues'}/${n}`], answer };
}

/**
 * `waits` replaces the GH_LIMIT_WAIT_MIN schedule with its own list; `[]` means no wait and no fallback. #2307: a wait stands
 * as a stop the views show (`onLimit`, lib/stops.mjs) from its first sleep to the call's answer or failure.
 * @param {string[]} args
 * @param {{ input?: string, timeout?: number, killSignal?: NodeJS.Signals | number, env?: NodeJS.ProcessEnv,
 *   run?: typeof execFileSync, sleep?: (ms: number) => void, now?: () => number, waits?: number[], onLimit?: (env: NodeJS.ProcessEnv) => { clear: () => void } | null }} [options]
 * @returns {string}
 */
export function ghRun(args, { input, timeout = 60_000, killSignal, env, run = execFileSync, sleep = sleepSync, now = Date.now, waits, onLimit = limitStop } = {}) {
  const held = { stop: /** @type {{ clear: () => void } | null} */ (null) };
  try {
    return limitedRun(args, { input, timeout, killSignal, env, run, now, waits, sleep: (ms) => ((held.stop ??= onLimit(env ?? process.env)), sleep(ms)) });
  } finally {
    held.stop?.clear();
  }
}

/** @param {string[]} args @param {{ input?: string, timeout: number, killSignal?: NodeJS.Signals | number, env?: NodeJS.ProcessEnv, run: typeof execFileSync, sleep: (ms: number) => void, now: () => number, waits?: number[] }} o */
function limitedRun(args, { input, timeout, killSignal, env, run, sleep, now, waits }) {
  const call = (argv, stdin) =>
    String(run('gh', argv, { encoding: 'utf8', timeout, input: stdin, stdio: [stdin == null ? 'ignore' : 'pipe', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024, ...(killSignal == null ? {} : { killSignal }), ...(env == null ? {} : { env }) })).trim();
  const started = now();
  let deadline = null;
  let fallback = !waits || waits.length > 0;
  for (let attempt = 0, next = FIRST_WAIT_MS; ; attempt += 1, next *= 2) {
    try {
      return call(args, input);
    } catch (error) {
      if (!limited(error)) throw error;
      const rest = fallback ? restFallback(args, input) : null;
      fallback = false;
      if (rest) {
        let text = null;
        try {
          text = call(rest.args, rest.input);
        } catch (restError) {
          if (!limited(restError)) throw restError;
        }
        const answer = text == null ? null : rest.answer(text);
        if (answer != null) {
          process.stderr.write('== gh: rate limited; answered over REST\n');
          return answer.trim();
        }
      }
      if (!waits) deadline ??= started + Number(loadSettings({ env: env ?? process.env }).get('ghLimitWaitMinutes')) * 60_000;
      const wait = waits ? waits[attempt] : Math.min(next, /** @type {number} */ (deadline) - now());
      if (!(wait > 0)) throw error;
      process.stderr.write(`== gh: rate limited; waiting ${Math.round(wait / 1000)} s before trying again\n`);
      sleep(wait);
    }
  }
}

export const ghText = (args, input, opts = {}) => ghRun(args, { ...opts, input });

export const ghJson = (args, input, opts) => JSON.parse(ghText(args, input, opts));

export const subIssuePage = (fields, after = null) => `subIssues(first: 100${after ? `, after: ${JSON.stringify(after)}` : ''}) { nodes { ${fields} } pageInfo { hasNextPage endCursor } }`;

// A page that does not read throws: a partial list is never handed on as the whole.
export function allPages(first, next, { max = 50 } = {}) {
  const nodes = [...(first?.nodes ?? [])];
  let page = first;
  for (let i = 0; page?.pageInfo?.hasNextPage; i += 1) {
    if (!page.pageInfo.endCursor || i >= max) throw new Error('a page of the list could not be read');
    page = next(page.pageInfo.endCursor);
    if (!Array.isArray(page?.nodes)) throw new Error('a page of the list could not be read');
    nodes.push(...page.nodes);
  }
  return nodes;
}
