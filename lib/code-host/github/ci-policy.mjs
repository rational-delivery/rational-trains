// @ts-check
// What a change to a GitHub workflow file risks (#2193, #2909): its token permissions, jobs, steps and weakened checks, read by
// indentation from the YAML subset they are written in (block maps and lists, flow maps, comments), and its triggers (#2954).
import { WORKFLOW_FOLDERS } from './ci-folders.mjs';
import { OPENED, triggersOf } from './workflows.mjs';

/** @typedef {import('../port.mjs').Risk} Risk */
/** @typedef {import('../port.mjs').CiChange} CiChange */
/** @typedef {import('./workflows.mjs').Filters} Filters */
/** @typedef {{ indent: number, text: string }} Row */
/** @typedef {{ value: string, rows: Row[] }} Entry */
/** @typedef {'write-all' | 'read-all' | 'unread' | Map<string, string> | null} Permissions  null: no block, the token's default */
/** @typedef {{ permissions: Permissions | undefined, weak: boolean, steps: string[], weakSteps: string[] }} Job  undefined: the workflow's */
/** @typedef {{ permissions: Permissions, jobs: Map<string, Job> }} Workflow */

const WORKFLOW_FILE = /^[^/]+\.ya?ml$/;
const KEY = /^("[^"]*"|'[^']*'|[^\s"'#{-][^:#]*?):(?:\s+(.*))?$/;
/** An anchor's name, before the key or the value it marks (#2987). */
const ANCHOR = /^&[^\s,[\]{}]+(?:\s+|$)/;
const SCOPE = /^[\w-]+$/;
const LEVEL = /^(?:read|write|none)$/;
const FALSE_IF = /^(?:false|\$\{\{\s*false\s*\}\})$/;
const EVERY = '*';
const ALIAS = /(?:^|[\s[{,])\*\S/m;
/** @type {Workflow} */
const NOTHING = Object.freeze({ permissions: new Map(), jobs: new Map() });
/** #2193: a job that was not there had no token, whatever its workflow's default. */
const GRANTED_NOTHING = new Map();
/** The triggers a check runs on, each with the filters that narrow it. */
const CHECKED = Object.freeze({ pull_request: ['branches', 'paths', 'types'], push: ['branches', 'tags', 'paths'] });
const PRIVILEGED = Object.freeze(['pull_request_target', 'workflow_run']);

const unquote = (/** @type {string} */ s) => s.trim().replace(ANCHOR, '').replace(/^(["'])(.*)\1$/, '$2');

/** @param {string} line */
function uncommented(line) {
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) quote = c === quote ? '' : quote;
    else if (c === '"' || c === "'") quote = c;
    else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
  }
  return line;
}

/** @param {string} text @returns {Row[]} */
const rowsOf = (text) => text.split('\n').map((l) => ({ indent: l.length - l.trimStart().length, text: uncommented(l).trim() })).filter((r) => r.text);

/** The rows after `i` that belong to it: deeper ones, and a list at its own indent. @param {Row[]} rows @param {number} i @param {boolean} list */
function under(rows, i, list) {
  const at = rows[i].indent;
  const end = rows.findIndex((x, j) => j > i && (x.indent < at || (x.indent === at && !(list && x.text.startsWith('-')))));
  return rows.slice(i + 1, end < 0 ? rows.length : end);
}

/** @param {Row[]} rows @returns {Map<string, Entry>} */
function entries(rows) {
  const at = Math.min(...rows.map((r) => r.indent));
  /** @type {Map<string, Entry>} */
  const out = new Map();
  rows.forEach((r, i) => {
    const m = r.indent === at ? KEY.exec(r.text) : null;
    if (m) out.set(unquote(m[1]), { value: unquote(m[2] ?? ''), rows: under(rows, i, true) });
  });
  return out;
}

/** A flow map's pairs, over one line or several; a nested map, a list, a quote or an expression stays one value. @param {string} text @returns {Map<string, Entry>} */
function flowEntries(text) {
  const body = text.trim().replace(/^\{/, '').replace(/\}$/, '');
  const masked = body.replace(/"[^"]*"|'[^']*'|\$\{\{.*?\}\}|\{[^{}]*\}|\[[^[\]]*\]/g, (m) => '_'.repeat(m.length));
  const cuts = [...masked.matchAll(/,/g)].map((m) => Number(m.index));
  const pairs = [-1, ...cuts].map((at, i) => /^\s*([^:]+?)\s*:\s*(.*?)\s*$/.exec(body.slice(at + 1, cuts[i] ?? body.length)));
  return new Map(pairs.flatMap((m) => (m ? [[unquote(m[1]), { value: unquote(m[2]), rows: [] }]] : [])));
}

/** An entry's map, written as a block or as a flow map. @param {Entry | undefined} e */
const mapOf = (e) => (e?.value.startsWith('{') ? flowEntries([e.value, ...e.rows.map((r) => r.text)].join(' ')) : entries(e?.rows ?? []));

/** @param {Row[]} rows @returns {Map<string, Entry>[]} */
function items(rows) {
  const at = Math.min(...rows.map((r) => r.indent));
  return rows.flatMap((r, i) => {
    if (r.indent !== at || !/^-(?:\s|$)/.test(r.text)) return [];
    const rest = r.text.replace(/^-\s*/, '');
    const more = under(rows, i, false);
    if (rest.startsWith('{')) return [flowEntries([rest, ...more.map((x) => x.text)].join(' '))];
    return [entries([...(rest ? [{ indent: at + r.text.length - rest.length, text: rest }] : []), ...more])];
  });
}

/** An entry whose word, flow map or anchor is on the line after its key, as if it were beside it. @param {Entry} e @returns {Entry} */
function besideKey(e) {
  const next = e.rows[0]?.text.replace(ANCHOR, '') ?? '';
  return e.value || !e.rows.length || KEY.test(next) ? e : { value: unquote(next), rows: e.rows.slice(1) };
}

/** Unread syntax (an alias, an expression), for one scope too, may be every scope. @param {Entry | undefined} given @returns {Permissions} */
function permissionsOf(given) {
  if (!given) return null;
  const e = besideKey(given);
  if (e.value === 'write-all' || e.value === 'read-all') return e.value;
  if (e.value ? !e.value.startsWith('{') : e.rows.some((r) => !KEY.test(r.text))) return 'unread';
  const scopes = [...mapOf(e)].map(([scope, x]) => /** @type {[string, string]} */ ([scope, x.value]));
  return scopes.every(([scope, level]) => SCOPE.test(scope) && LEVEL.test(level)) ? new Map(scopes) : 'unread';
}

/** @param {Permissions} p @param {string} scope */
const levelOf = (p, scope) => (p === null || p === 'unread' || p === 'write-all' ? 'write' : p === 'read-all' ? 'read' : scope === EVERY ? 'none' : (p.get(scope) ?? 'none'));

/** @param {Map<string, Entry>} e */
const weakOf = (e) => ((v) => v !== '' && v !== 'false')(e.get('continue-on-error')?.value ?? '') || FALSE_IF.test(e.get('if')?.value ?? '');

/** @param {Map<string, Entry>} step */
const stepId = (step) => (step.has('name') ? `name ${step.get('name')?.value}` : step.has('uses') ? `uses ${step.get('uses')?.value.replace(/@.*$/, '')}` : 'run');

/** A weakened step by what it runs too, so moving the weakness to another step is seen. @param {Map<string, Entry>} step */
const weakId = (step) => (step.has('run') && !step.has('name') ? `run ${step.get('run')?.value} ${step.get('run')?.rows.map((r) => r.text).join(' ')}` : stepId(step));

/** @param {string | null} text @returns {Workflow} */
function workflowOf(text) {
  if (text == null) return NOTHING;
  const top = entries(rowsOf(text));
  /** @type {Map<string, Job>} */
  const jobs = new Map();
  for (const [id, e] of mapOf(top.get('jobs'))) {
    const job = mapOf(e);
    const steps = items(job.get('steps')?.rows ?? []);
    jobs.set(id, { permissions: job.has('permissions') ? permissionsOf(job.get('permissions')) : undefined, weak: weakOf(job), steps: steps.map(stepId), weakSteps: steps.filter(weakOf).map(weakId) });
  }
  return { permissions: permissionsOf(top.get('permissions')), jobs };
}

/** @param {Workflow} w @param {Job | undefined} job */
const tokenOf = (w, job) => (job?.permissions === undefined ? w.permissions : job.permissions);

/**
 * #2954: a side before that names no scope grants nothing to compare with, so each scope written after it is wider. #2987: two
 * sides that are not read are the same token only in a workflow that did not change (`same`).
 * @param {Permissions} was @param {Permissions} after @param {boolean} same
 */
function widened(was, after, same) {
  if (was === after && (same || was !== 'unread')) return [];
  const before = was === null || was === 'unread' ? GRANTED_NOTHING : was;
  const scopes = new Set([EVERY, ...[before, after].flatMap((p) => (p instanceof Map ? [...p.keys()] : []))]);
  const wider = [...scopes].filter((s) => levelOf(after, s) === 'write' && levelOf(before, s) !== 'write');
  return wider.includes(EVERY) ? ['every scope (write-all, or no permissions: block)'] : wider;
}

/** Each of `before` not in `after`, counted. @param {string[]} before @param {string[]} after */
function missing(before, after) {
  const left = [...after];
  return before.filter((x) => {
    const at = left.indexOf(x);
    if (at < 0) return true;
    left.splice(at, 1);
    return false;
  });
}

const excludes = (/** @type {string} */ pattern) => pattern.startsWith('!');

/** What a filter lets through, null for everything: a push filtered by its tags alone runs for no branch, and the reverse. @param {Filters} f @param {string} kind */
function letThrough(f, kind) {
  if (f[kind] || kind === 'types') return f[kind] ?? OPENED;
  const other = { branches: 'tags', tags: 'branches' }[kind];
  return other && !f[`${kind}-ignore`] && (f[other] || f[`${other}-ignore`]) ? [] : null;
}

/** Whether a filter stops what it let through; the last pattern that matches decides, so beside a `!` the order counts. @param {Filters} was @param {Filters} now @param {string} kind */
function narrowed(was, now, kind) {
  const ignored = was[`${kind}-ignore`] ?? [];
  if (now[`${kind}-ignore`]?.some((x) => !ignored.includes(x))) return true;
  const [before, after] = [letThrough(was, kind), letThrough(now, kind)];
  if (!before || !after) return Boolean(after);
  const [kept, left] = [before.filter((x) => after.includes(x)), after.filter((x) => before.includes(x))];
  return before.some((x) => !excludes(x) && !after.includes(x)) || after.some((x) => excludes(x) && !before.includes(x)) || (after.some(excludes) && kept.join('\n') !== left.join('\n'));
}

/** Rows as text again, comments aside. @param {Row[]} rows */
const textOf = (rows) => rows.map((r) => `${' '.repeat(r.indent)}${r.text}`).join('\n');

/** A workflow's text but for its jobs, comments aside. @param {string} text */
function outsideJobs(text) {
  const rows = rowsOf(text);
  const at = rows.findIndex((r) => r.indent === 0 && /^jobs\s*:/.test(r.text));
  const kept = at < 0 ? rows : [...rows.slice(0, at), ...rows.slice(at + 1 + under(rows, at, true).length)];
  return textOf(kept);
}

/** Only the jobs differ, and nothing outside them is an alias, whose anchor a job may hold. @param {string} before @param {string} after */
const sameOutsideJobs = (before, after) => outsideJobs(before) === outsideJobs(after) && !ALIAS.test(outsideJobs(after));

/** #2954: a check's trigger gone or narrowed, and one added that runs with the base's secrets and token. @param {CiChange} change @returns {Risk[]} */
function triggerRisks({ path, before, after }) {
  if (after == null) return [];
  try {
    const [was, now] = [before == null ? {} : triggersOf(before), triggersOf(after)];
    const lost = Object.entries(CHECKED).flatMap(([event, kinds]) => {
      const [old, left] = [was[event], now[event]];
      if (!old) return [];
      return left ? kinds.filter((kind) => narrowed(old, left, kind)).map((kind) => `${event}'s ${kind} narrowed`) : [`${event} gone`];
    });
    const added = PRIVILEGED.filter((event) => now[event] && !was[event]);
    return [
      ...lost.map((what) => /** @type {Risk} */ ({ kind: 'check', path, detail: `on: ${what}` })),
      ...added.map((event) => /** @type {Risk} */ ({ kind: 'permissions', path, detail: `on: ${event} added, which runs with the base's secrets and token` })),
    ];
  } catch (error) {
    if (before != null && sameOutsideJobs(before, after)) return [];
    return [{ kind: 'check', path, detail: `on: cannot be read on both sides (${/** @type {Error} */ (error).message.slice(0, 120)})` }];
  }
}

/** @param {CiChange} change @returns {Risk[]} */
function risks(change) {
  const { path, before, after } = change;
  const [was, now] = [workflowOf(before), workflowOf(after)];
  const same = textOf(rowsOf(before ?? '')) === textOf(rowsOf(after ?? ''));
  /** @type {Risk[]} */
  const out = [...was.jobs.keys()].filter((id) => !now.jobs.has(id)).map((id) => ({ kind: 'job', path, detail: `job ${id}` }));
  for (const [id, job] of now.jobs) {
    const old = was.jobs.get(id);
    const wider = widened(old ? tokenOf(was, old) : GRANTED_NOTHING, tokenOf(now, job), same);
    if (wider.length) out.push({ kind: 'permissions', path, detail: `job ${id}: ${wider.join(', ')} to write` });
    if (!old) continue;
    for (const step of missing(old.steps, job.steps)) out.push({ kind: 'step', path, detail: `job ${id}: ${step}` });
    if ((job.weak && !old.weak) || missing(job.weakSteps, old.weakSteps).length) out.push({ kind: 'check', path, detail: `job ${id}: continue-on-error or if: false` });
  }
  return [...out, ...triggerRisks(change)];
}

/** @param {string} file */
const owns = (file) => WORKFLOW_FOLDERS.some((folder) => file.startsWith(`${folder}/`) && WORKFLOW_FILE.test(file.slice(folder.length + 1)));

/** @type {import('../port.mjs').CiPolicy} */
export const githubActions = Object.freeze({ host: 'github-actions', owns, risks });
