// @ts-check
// Which of a commit's workflows GitHub starts for its pull request, and whether each has registered a run there (#2155):
// the only evidence that no check is still to come, since GitHub records no run for a workflow its filters skip.
import { pagesOf } from '../../../ci/ci-status.mjs';

/** @typedef {import('../port.mjs').Registration} Registration */
/** @typedef {import('../port.mjs').Producer} Producer */
/** @typedef {Record<string, string[]>} Filters */
/** @typedef {{ name: string, path: string, applies: boolean | string }} Workflow `applies` a string: why it cannot be told */

const FILTERS = Object.freeze({ pull_request: ['branches', 'branches-ignore', 'paths', 'paths-ignore', 'types'], push: ['branches', 'branches-ignore', 'tags', 'tags-ignore', 'paths', 'paths-ignore'] });
// The activity types a pull_request workflow runs on by default: the candidate's push is one of them.
const OPENED = Object.freeze(['opened', 'synchronize', 'reopened']);
// GitHub's path filters read the first 300 changed files; its files API lists at most 3000.
const PATH_LIMIT = 300;
const FILE_LIMIT = 3000;
const DIR = '.github/workflows';
const QUERY = 'query($owner: String!, $name: String!, $expr: String!) { repository(owner: $owner, name: $name) { object(expression: $expr) { ... on Tree { entries { name path type object { ... on Blob { text } } } } } } }';

/** The line without its comment; a # inside quotes is text. @param {string} line */
function uncomment(line) {
  let quote = '';
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (quote) quote = c === quote ? '' : quote;
    else if (c === "'" || c === '"') quote = c;
    else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
  }
  return line;
}

/** A plain or quoted scalar; anything YAML would read as more than a string is refused. @param {string} raw */
function scalarOf(raw) {
  const s = raw.trim();
  if (/^'(?:[^']|'')*'$/.test(s)) return s.slice(1, -1).replace(/''/g, "'");
  if (/^"(?:[^"\\]|\\.)*"$/.test(s)) return JSON.parse(s);
  if (s && !/^[-?:,[\]{}#&*!|>'"%@`]/.test(s)) return s;
  throw new Error(`${s || 'an empty value'} is not read here`);
}

/** `[a, 'b', "c"]`, or one scalar. @param {string} raw @returns {string[]} */
function listOf(raw) {
  const s = raw.trim();
  if (!s.startsWith('[')) return [scalarOf(s)];
  if (!s.endsWith(']')) throw new Error(`${s} is not read here`);
  const items = [];
  for (let rest = s.slice(1, -1).trim(); rest; ) {
    const m = /^\s*('(?:[^']|'')*'|"(?:[^"\\]|\\.)*"|[^,'"[\]{}]+?)\s*(?:,|$)/.exec(rest);
    if (!m) throw new Error(`${s} is not read here`);
    items.push(scalarOf(m[1]));
    rest = rest.slice(m[0].length).trim();
  }
  return items;
}

const indentOf = (/** @type {string} */ l) => l.length - l.trimStart().length;

/** A block mapping's keys, each with its inline value and the deeper lines under it. @param {string[]} block */
function entriesOf(block) {
  const at = indentOf(block[0] ?? '');
  /** @type {{ key: string, value: string, body: string[] }[]} */
  const out = [];
  for (const l of block) {
    const last = out.at(-1);
    if (last && (indentOf(l) > at || (indentOf(l) === at && !last.value && l.trim().startsWith('- ')))) {
      last.body.push(l);
      continue;
    }
    const m = /^([\w-]+|'[\w-]+'|"[\w-]+"):(?:\s+(.*))?$/.exec(l.trim());
    if (indentOf(l) !== at || !m) throw new Error(`${l.trim()} is not read here`);
    out.push({ key: m[1].replace(/^['"]|['"]$/g, ''), value: (m[2] ?? '').trim(), body: [] });
  }
  return out;
}

/** @param {string} event @param {string} value @param {string[]} body @returns {Filters} */
function filtersOf(event, value, body) {
  if (value) {
    if (['null', '~', '{}'].includes(value)) return {};
    throw new Error(`${event}: ${value} is not read here`);
  }
  /** @type {Filters} */
  const filters = {};
  for (const e of body.length ? entriesOf(body) : []) {
    if (!FILTERS[/** @type {keyof typeof FILTERS} */ (event)].includes(e.key)) throw new Error(`${event}.${e.key} is not read here`);
    filters[e.key] = e.value ? listOf(e.value) : e.body.map(itemOf);
  }
  return filters;
}

/** @param {string} line */
function itemOf(line) {
  if (!/^\s*- /.test(line)) throw new Error(`${line.trim()} is not read here`);
  return scalarOf(line.trim().slice(2));
}

/**
 * The pull_request and push triggers of a workflow, read from its top-level `on:`; a shape this reader does not know
 * throws, so the workflow is one GitHub may or may not start.
 * @param {string} text @returns {Partial<Record<'pull_request' | 'push', Filters>>}
 */
export function triggersOf(text) {
  const lines = String(text).split(/\r?\n/).map(uncomment).map((l) => l.replace(/\s+$/, ''));
  const at = lines.findIndex((l) => /^(?:on|'on'|"on")\s*:/.test(l));
  if (at < 0) throw new Error('no on: at its top level');
  const inline = lines[at].replace(/^[^:]*:/, '').trim();
  const rest = lines.slice(at + 1).filter(Boolean);
  const top = rest[0]?.startsWith('- ');
  const end = rest.findIndex((l) => !/^\s/.test(l) && !(top && l.startsWith('- ')));
  const block = end < 0 ? rest : rest.slice(0, end);
  if (!inline && !block.length) throw new Error('on: has nothing under it');
  const listed = block[0]?.trimStart().startsWith('- ');
  const events = inline ? listOf(inline).map(eventOf) : listed ? block.map((l) => eventOf(itemOf(l))) : entriesOf(block);
  return Object.fromEntries(events.filter((e) => Object.hasOwn(FILTERS, e.key)).map((e) => [e.key, filtersOf(e.key, e.value, e.body)]));
}

/** An event named alone, as a list gives it. @param {string} key */
function eventOf(key) {
  if (!/^[\w-]+$/.test(key)) throw new Error(`${key} is not an event's name`);
  return { key, value: '', body: /** @type {string[]} */ ([]) };
}

const GLOB = /\*\*\/|\*\*|\*|\[[^\]]*\]|[?+]|[.^$|(){}\\]/g;
const GLOBS = new Map([['**/', '(?:.*/)?'], ['**', '.*'], ['*', '[^/]*'], ['?', '?'], ['+', '+']]);

/** A filter pattern of GitHub's: `*` within a folder, `**` across, `?` and `+` on the character before; an unclosed `[` throws. @param {string} p */
const patternOf = (p) => new RegExp(`^${p.replace(GLOB, (t) => GLOBS.get(t) ?? (t.startsWith('[') ? t : `\\${t}`))}$`); // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp -- a filter of the repository's own workflow file at the candidate's head, every metacharacter escaped but GitHub's own glob operators, matched against its file paths

/** The last pattern that matches decides, a `!` one excluding. @param {string[]} patterns @param {string} value */
export function matches(patterns, value) {
  let hit = false;
  for (const p of patterns) if (patternOf(p.replace(/^!/, '')).test(value)) hit = !p.startsWith('!');
  return hit;
}

/** @param {Filters} f @param {string} name @param {'branches' | 'tags'} kind @returns {boolean | string} */
function refApplies(f, name, kind) {
  const [on, off] = [f[kind], f[`${kind}-ignore`]];
  if (on && off) return `both ${kind} and ${kind}-ignore`;
  return on ? matches(on, name) : off ? !matches(off, name) : true;
}

/** @param {Filters} f @param {string[]} files @returns {boolean | string} */
function pathsApply(f, files) {
  if (f.paths && f['paths-ignore']) return 'both paths and paths-ignore';
  if (!f.paths && !f['paths-ignore']) return true;
  const hit = f.paths ? files.some((x) => matches(f.paths, x)) : files.some((x) => !matches(f['paths-ignore'], x));
  if (!hit) return files.length >= FILE_LIMIT ? `the pull request lists ${files.length} files, the most the code host lists` : false;
  return files.length > PATH_LIMIT ? `GitHub reads the first ${PATH_LIMIT} of the pull request's ${files.length} files` : true;
}

/** @param {...(boolean | string)} parts */
const all = (...parts) => (parts.includes(false) ? false : parts.find((p) => typeof p === 'string') ?? true);

/** @param {Filters} pull @param {string} base @param {string[]} files @returns {boolean | string} */
function pullApplies(pull, base, files) {
  const types = pull.types ?? OPENED;
  const open = OPENED.filter((t) => types.includes(t)).length;
  const typed = open === OPENED.length || (open > 0 && `its pull_request types (${types.join(', ')}) leave the candidate's event open`);
  return all(typed, refApplies(pull, base, 'branches'), pathsApply(pull, files));
}

/** @param {Filters} push @param {string} branch @returns {boolean | string} */
function pushApplies(push, branch) {
  if ((push.tags || push['tags-ignore']) && !push.branches && !push['branches-ignore']) return false;
  const paths = (!push.paths && !push['paths-ignore']) || 'a push filtered by paths compares the push, not the pull request';
  return all(refApplies(push, branch, 'branches'), paths);
}

/**
 * Whether GitHub starts the workflow for the pull request's push of `branch` into `base`: true, false, or why it cannot be told.
 * @param {ReturnType<typeof triggersOf>} on @param {{ base: string, branch: string, files: string[] }} pr @returns {boolean | string}
 */
export function appliesTo(on, { base, branch, files }) {
  const verdicts = [on.pull_request ? pullApplies(on.pull_request, base, files) : false, on.push ? pushApplies(on.push, branch) : false];
  return verdicts.includes(true) || (verdicts.find((v) => typeof v === 'string') ?? false);
}

/**
 * Every workflow file of the commit that is not disabled, with whether it applies to the pull request.
 * @param {{ api: (args: string[]) => any, sha: string, base: string, branch: string, files: string[], repo: string }} o @returns {Workflow[]}
 */
function workflowsOf({ api, sha, base, branch, files, repo }) {
  const tree = api(['api', 'graphql', '-F', 'owner={owner}', '-F', 'name={repo}', '-f', `expr=${sha}:${DIR}`, '-f', `query=${QUERY}`])?.data?.repository?.object;
  const known = new Map(pagesOf(api, `repos/${repo}/actions/workflows`, 'workflows').flatMap((p) => p?.workflows ?? []).map((w) => [String(w.path), w]));
  return (tree?.entries ?? [])
    .filter((/** @type {any} */ e) => e.type === 'blob' && /\.ya?ml$/.test(String(e.name)) && (known.get(String(e.path))?.state ?? 'active') === 'active')
    .map((/** @type {any} */ e) => {
      const name = String(known.get(String(e.path))?.name ?? e.path);
      try {
        if (typeof e.object?.text !== 'string') throw new Error('its text is not readable');
        return { name, path: String(e.path), applies: appliesTo(triggersOf(e.object.text), { base, branch, files }) };
      } catch (error) {
        return { name, path: String(e.path), applies: `its on: is not read here (${String(/** @type {Error} */ (error)?.message ?? error).slice(0, 120)})` };
      }
    });
}

/** @param {any} w a workflow run @returns {Producer} */
const producerOf = (w) => ({ name: String(w.name), run: Number(w.check_suite_id) || 0, attempt: Number(w.run_attempt) || 1, done: w.status === 'completed', conclusion: String(w.conclusion ?? '') });

/**
 * The newest run of each workflow at `sha`, as the checks' own `run` (its check suite) names it.
 * @param {(args: string[]) => any} api @param {string} sha @param {string} repo @returns {(Producer & { path: string })[]}
 */
function runsAt(api, sha, repo) {
  /** @type {Map<string, any>} */
  const newest = new Map();
  for (const w of pagesOf(api, `repos/${repo}/actions/runs?head_sha=${sha}`, 'workflow_runs').flatMap((p) => p?.workflow_runs ?? [])) {
    const key = String(w.workflow_id);
    if (!newest.has(key) || Number(w.check_suite_id) > Number(newest.get(key).check_suite_id)) newest.set(key, w);
  }
  return [...newest.values()].map((w) => ({ ...producerOf(w), path: String(w.path ?? '').replace(/@.*$/, '') }));
}

/**
 * The registration at the PR's head `sha`: a head GitHub does not show yet is incomplete; the workflows that apply are
 * read once per commit (`memo`), their runs at every read.
 * @param {{ api: (args: string[]) => any, text: (args: string[]) => string, pr: number, sha: string, repo: string, memo: Map<string, Workflow[]> }} o
 * @returns {Registration}
 */
export function registrationOf({ api, text, pr, sha, repo, memo }) {
  const view = api(['pr', 'view', String(pr), '--json', 'headRefOid,headRefName,baseRefName']);
  if (view?.headRefOid !== sha) return { state: 'incomplete', producers: [], reason: `PR #${pr}'s head reads ${String(view?.headRefOid ?? 'nothing').slice(0, 12)}, not ${sha.slice(0, 12)} yet` };
  const key = `${pr}@${sha}`;
  if (!memo.has(key)) {
    const files = text(['api', '--paginate', `repos/${repo}/pulls/${pr}/files?per_page=100`, '--jq', '.[] | .filename, (.previous_filename // empty)']).split('\n').filter(Boolean);
    memo.set(key, workflowsOf({ api, sha, base: String(view.baseRefName), branch: String(view.headRefName), files, repo }));
  }
  const workflows = /** @type {Workflow[]} */ (memo.get(key));
  const runs = runsAt(api, sha, repo);
  const registered = new Set(runs.map((r) => r.path));
  const missing = workflows.filter((w) => w.applies === true && !registered.has(w.path)).map((w) => w.name);
  const unsure = workflows.filter((w) => typeof w.applies === 'string' && !registered.has(w.path)).map((w) => `${w.name} (${w.applies})`);
  const producers = runs.map(({ name, run, attempt, done, conclusion }) => ({ name, run, attempt, done, conclusion }));
  if (missing.length) return { state: 'incomplete', producers, reason: `not registered yet: ${missing.join(', ')}` };
  if (unsure.length) return { state: 'unknown', producers, reason: `it cannot be told whether GitHub starts ${unsure.join('; ')}` };
  return { state: producers.length ? 'complete' : 'none', producers, reason: '' };
}
