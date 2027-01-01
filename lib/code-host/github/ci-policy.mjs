// @ts-check
// GitHub's workflow files (#2193, #2909): the folder they are in, and what a change to one risks, a workflow's token permissions,
// jobs, steps and weakened checks read by indentation from the YAML subset they are written in (block maps and lists, flow maps, comments).

/** @typedef {import('../port.mjs').Risk} Risk */
/** @typedef {import('../port.mjs').CiChange} CiChange */
/** @typedef {{ indent: number, text: string }} Row */
/** @typedef {{ value: string, rows: Row[] }} Entry */
/** @typedef {'write-all' | 'read-all' | Map<string, string> | null} Permissions  null: no block, the token's default */
/** @typedef {{ permissions: Permissions | undefined, weak: boolean, steps: string[], weakSteps: string[] }} Job  undefined: the workflow's */
/** @typedef {{ permissions: Permissions, jobs: Map<string, Job> }} Workflow */

/** Where GitHub looks for workflow files, the first that is there. */
export const WORKFLOW_FOLDERS = Object.freeze(['.github/workflows']);
const WORKFLOW_FILE = /^[^/]+\.ya?ml$/;
const KEY = /^("[^"]*"|'[^']*'|[^\s"'#{-][^:#]*?):(?:\s+(.*))?$/;
const FALSE_IF = /^(?:false|\$\{\{\s*false\s*\}\})$/;
const EVERY = '*';
/** @type {Workflow} */
const NOTHING = Object.freeze({ permissions: new Map(), jobs: new Map() });
/** #2193: a job that was not there had no token, whatever its workflow's default. */
const GRANTED_NOTHING = new Map();

const unquote = (/** @type {string} */ s) => s.trim().replace(/^(["'])(.*)\1$/, '$2');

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

/** Unread syntax (an alias, an expression) is the token's default, every scope. @param {Entry | undefined} e @returns {Permissions} */
function permissionsOf(e) {
  if (!e) return null;
  if (e.value === 'write-all' || e.value === 'read-all') return e.value;
  if (e.value && !e.value.startsWith('{')) return null;
  return new Map([...mapOf(e)].map(([scope, x]) => [scope, x.value]));
}

/** @param {Permissions} p @param {string} scope */
const levelOf = (p, scope) => (p === null || p === 'write-all' ? 'write' : p === 'read-all' ? 'read' : scope === EVERY ? 'none' : (p.get(scope) ?? 'none'));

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

/** @param {Permissions} before @param {Permissions} after */
function widened(before, after) {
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

/** @param {CiChange} change @returns {Risk[]} */
function risks({ path, before, after }) {
  const [was, now] = [workflowOf(before), workflowOf(after)];
  /** @type {Risk[]} */
  const out = [...was.jobs.keys()].filter((id) => !now.jobs.has(id)).map((id) => ({ kind: 'job', path, detail: `job ${id}` }));
  for (const [id, job] of now.jobs) {
    const old = was.jobs.get(id);
    const wider = widened(old ? tokenOf(was, old) : GRANTED_NOTHING, tokenOf(now, job));
    if (wider.length) out.push({ kind: 'permissions', path, detail: `job ${id}: ${wider.join(', ')} to write` });
    if (!old) continue;
    for (const step of missing(old.steps, job.steps)) out.push({ kind: 'step', path, detail: `job ${id}: ${step}` });
    if ((job.weak && !old.weak) || missing(job.weakSteps, old.weakSteps).length) out.push({ kind: 'check', path, detail: `job ${id}: continue-on-error or if: false` });
  }
  return out;
}

/** @param {string} file */
const owns = (file) => WORKFLOW_FOLDERS.some((folder) => file.startsWith(`${folder}/`) && WORKFLOW_FILE.test(file.slice(folder.length + 1)));

/** @type {import('../port.mjs').CiPolicy} */
export const githubActions = Object.freeze({ host: 'github-actions', owns, risks });
