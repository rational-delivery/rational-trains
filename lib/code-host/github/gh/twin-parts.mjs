// What the REST twins share (twins.mjs lists them). A twin owns its command, positionals, flag schema, fields and jq rule.

/** @typedef {{ args: string[], input?: string, answer: (text: string) => string | null }} OneRequest */
/**
 * A command that needs more than one request: `call` makes each, as the command itself would be (its timeout, kill signal
 * and environment), with its own stdin, and returns its trimmed answer. Never catch a failed `call`.
 * @typedef {{ compound: (call: (args: string[], input?: string) => string) => string | null }} Compound
 */
/** Null: not this twin's command, or not a form it answers as gh would. @typedef {(args: string[], input?: string) => OneRequest | Compound | null} Twin */
/** A flag: the name its value is kept under; `many` keeps each value given, in a list; `bare` takes no value. @typedef {{ name: string, many?: boolean, bare?: boolean }} Flag */

const JQ_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;
const NEXT = /<([^<>]+)>; rel="next"/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** An issue's or a pull request's number, as gh takes it. @param {string | undefined} n */
export const isNumber = (n) => /^[1-9][0-9]{0,9}$/.test(n ?? '');

/** @param {string | undefined} repo @returns {string | null} null for a name that is no repository's */
export function repoPath(repo) {
  if (repo === undefined) return 'repos/{owner}/{repo}';
  return REPO.test(repo) ? `repos/${repo}` : null;
}

/** `--flag=value` as its two halves, any other token whole. @param {string} token */
function halves(token) {
  const eq = token.startsWith('--') ? token.indexOf('=') : -1;
  return eq < 0 ? [token] : [token.slice(0, eq), token.slice(eq + 1)];
}

/**
 * The flags by the twin's own schema, or null for one it does not name, one with no value, or one given twice.
 * @param {string[]} argv @param {Record<string, Flag>} schema @returns {Record<string, any> | null}
 */
export function flagsOf(argv, schema) {
  /** @type {Record<string, any>} */
  const found = {};
  for (let i = 0; i < argv.length; i += 1) {
    const [token, joined] = halves(argv[i]);
    if (!Object.hasOwn(schema, token)) return null;
    const { name, many, bare } = schema[token];
    const given = bare ? joined === undefined || undefined : (joined ?? argv[(i += 1)]);
    if (given === undefined || (name in found && !many)) return null;
    found[name] = many ? [...(found[name] ?? []), given] : given;
  }
  return found;
}

/** A REST field's value, never `undefined`: a missing one fails the fallback rather than map to a wrong value. @param {any} value @param {string} what @returns {any} */
export const need = (value, what) => {
  if (value === undefined) throw new Error(`gh: the REST fallback's answer has no ${what}`);
  return value;
};

/** The `--json` fields REST gives an issue and a pull request alike. @type {Readonly<Record<'body' | 'title' | 'number' | 'labels', (r: any) => any>>} */
export const COMMON_FIELDS = Object.freeze({
  body: (r) => need(r.body, 'body') ?? '',
  title: (r) => need(r.title, 'title'),
  number: (r) => need(r.number, 'number'),
  labels: (r) => need(r.labels, 'labels').map((/** @type {any} */ l) => ({ color: l.color, description: l.description ?? '', id: l.node_id, name: l.name })),
});

/**
 * Reads the fields `--json` asks for off REST's answer; null where `map` lacks one.
 * @param {string | undefined} json @param {Record<string, (r: any) => unknown>} map @returns {((r: any) => Record<string, unknown>) | null}
 */
export function fieldsOf(json, map) {
  const fields = (json ?? '').split(',');
  if (!fields.every((x) => Object.hasOwn(map, x))) return null;
  return (r) => Object.fromEntries(fields.map((x) => [x, map[x](r)]));
}

/** `.a.b`: a plain path, read key by key so no pattern has to backtrack over the whole of it (semgrep's detect-redos). @param {string} jq */
export const plainJq = (jq) => jq.startsWith('.') && jq.slice(1).split('.').every((key) => JQ_KEY.test(key));

/** A value as `gh --jq` prints it: a string bare, null as nothing, anything else as compact JSON. @param {unknown} v */
const jqText = (v) => (v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v));

/**
 * What gh prints of `out`: all of it with no `--jq`, else a plain path's value, or null where jq could not follow the path.
 * @param {Record<string, unknown>} out @param {string | undefined} jq @returns {string | null}
 */
export function printed(out, jq) {
  if (jq === undefined) return JSON.stringify(out);
  /** @type {unknown} */
  let v = out;
  for (const key of jq.slice(1).split('.')) {
    if (v == null) break;
    // jq fails to index a string, a number or an array by name: gh would not answer, so neither does this.
    if (typeof v !== 'object' || Array.isArray(v)) return null;
    v = Object.hasOwn(v, key) ? /** @type {Record<string, unknown>} */ (v)[key] : null;
  }
  return jqText(v);
}

const ELEMENT = /^\.\[([0-9]{1,3})\](\.[^ ]+)(?: \/\/ (?:empty|""))?$/;

/** How a list's rows are printed: whole, or one's plain path (`.[0].url`, `.[0].url // empty`); null for any other `--jq`. @param {string | undefined} jq */
export function rowsPrinter(jq) {
  if (jq === undefined) return (/** @type {unknown[]} */ rows) => JSON.stringify(rows);
  const [, i, path] = ELEMENT.exec(jq) ?? [];
  return path && plainJq(path) ? (/** @type {any[]} */ rows) => printed(rows[Number(i)] ?? null, path) : null;
}

/**
 * The rows `pick` keeps of each page, by GitHub's own link to the next (a cursor: a row that leaves the list meanwhile skips no other).
 * @param {(args: string[], input?: string) => string} call @param {string} endpoint @param {(page: any) => any[] | null} pick null: the page is no whole answer
 */
export function readPages(call, endpoint, pick, limit = Infinity) {
  const rows = [];
  for (let next = /** @type {string | undefined} */ (endpoint); next && rows.length < limit; ) {
    const text = call(['api', '--include', next]);
    const blank = text.search(/\r?\n\r?\n/);
    const kept = pick(JSON.parse(text.slice(blank)));
    if (!kept) return null;
    rows.push(...kept);
    next = NEXT.exec(text.slice(0, blank))?.[1];
  }
  return rows.slice(0, limit);
}
