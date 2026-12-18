// @ts-check
// The result-file envelope every producer hands to the inbox, so the station is the journal's only writer. Its rows
// omit `repo`, `rt_version` and the provenance columns: the envelope carries them. Fields: docs/designs/rational-trains-anywhere.md, E2.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { scrubPosted } from '../cloud-reviewer/lib/scrub.mjs';
import { eventId, isStamped, replyKey, writersColumns } from '../quality/journal.mjs';
import { CAR_ISSUE_TABLES, withoutCarIssue, writesCarIssue } from './car-issue.mjs';
import { REGISTRY } from './settings.mjs';
import { rtVersion } from './version.mjs';

export const ENVELOPE_VERSION = 1;

/** @typedef {(file: Record<string, any>) => Record<string, any>} Upgrade */
/** One per older envelope version, to the next one; v 1 is the first. @type {Readonly<Record<number, Upgrade>>} */
const UPGRADES = Object.freeze({});
export const SUPPORTED_ENVELOPES = Object.freeze([...Object.keys(UPGRADES).map(Number), ENVELOPE_VERSION]);

/** A column dropped from a journal table, per table, with the version it went in: a file produced before it still carries it. @type {Readonly<Record<string, Readonly<Record<string, string>>>>} */
export const RETIRED = Object.freeze({});

/** Every field of an envelope, and no other: nothing else (a prompt, a diff, a key) has a place in one. */
export const FIELDS = Object.freeze(['v', 'kind', 'repo', 'subject', 'event_id', 'produced_at', 'producer', 'rt_version', 'rows']);
/** The producer's provenance, each checked only when present (#928): a secret's setting says whether it is set, never its value. */
export const OPTIONAL_FIELDS = Object.freeze(['plugin_version', 'node_version', 'settings_digest', 'settings']);

/** @typedef {'append' | 'shadow'} IngestMode */
/** @typedef {{ mode: IngestMode, tables: readonly string[] }} Kind */

/**
 * `shadow`: an existing writer still sends these rows, so the station appends nothing until the kind flips.
 * @type {Readonly<Record<string, Readonly<Kind>>>}
 */
export const KINDS = Object.freeze({
  'car-result': Object.freeze({ mode: 'append', tables: Object.freeze(['car_events']) }),
  'car-review': Object.freeze({ mode: 'shadow', tables: Object.freeze(['review_runs', 'findings', 'car_events']) }),
  'finding-action': Object.freeze({ mode: 'append', tables: Object.freeze(['finding_actions']) }),
  'owner-message': Object.freeze({ mode: 'append', tables: Object.freeze(['owner_messages']) }),
  'push-request': Object.freeze({ mode: 'append', tables: Object.freeze(['notifications']) }),
  'sweep-run': Object.freeze({ mode: 'shadow', tables: Object.freeze(['sweep_runs']) }),
  'test-run': Object.freeze({ mode: 'shadow', tables: Object.freeze(['test_runs', 'test_files', 'coverage_dirs', 'static_findings', 'car_events']) }),
});

export const SCHEMA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'quality', 'schema');

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SEMVER = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const HEX = /^[0-9a-f]+$/i;
const MAX_PROBLEMS = 20;

/** @typedef {Record<string, string | number | boolean>} Subject */
/** @typedef {Record<string, unknown>} Row */
/** @typedef {{ key: string, level: string, source: string, value: string | number | boolean | null } | { key: string, level: string, source: string, set: boolean }} Setting */
/**
 * @typedef {{ v: number, kind: string, repo: string, subject: Subject, event_id: string, produced_at: string,
 *   producer: string, rt_version: string | null, rows: Record<string, Row[]>,
 *   plugin_version?: string | null, node_version?: string | null, settings_digest?: string | null, settings?: Setting[] }} Envelope
 */

/** @param {unknown} v */
const isPlainObject = (v) => v != null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
/** #1939 */
export const OWNER_MESSAGE = 'owner-message';
export const MESSAGE_MAX = 2000;
export const MESSAGE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/;
// An operator's id has no @: never an email (#1203 decision 4); a GitHub login is GitHub's shape.
const SENDER = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
export const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
/** #2271: the conductor's answer to a message, a row of its own. */
export const REPLY = 'reply';
const REPLY_URL = /^https:\/\/[^\s"'<>]{1,400}#issuecomment-\d+$/;
/** A line break and a tab are text; any other control character, C1 included, could hide a line from its reader. */
const CONTROL = /(?![\n\t])\p{Cc}/u;
/** #1941: the person confirms the text the conductor reads, so nothing in it may be invisible or break a line unseen. */
const HIDDEN = /[\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;
/** An emoji's own joiner, and one emoji or text selector after a visible character, show as what they are. */
const EMOJI_PARTS = /(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\u{FE0F}])\u{200D}(?=\p{Extended_Pictographic})|(?<=[^\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}])[\u{FE0E}\u{FE0F}]/gu;

/**
 * Why an owner's text is refused, or null: empty, past MESSAGE_MAX, a control or hidden character, or a secret's shape by the check the journal's other
 * text columns get (scrubPosted). @param {unknown} text @returns {string | null}
 */
export function messageRefusal(text) {
  if (typeof text !== 'string' || !text.trim()) return 'the message is empty';
  if ([...text].length > MESSAGE_MAX) return `the message is ${[...text].length} characters, over ${MESSAGE_MAX}`;
  if (CONTROL.test(text)) return 'the message holds a control character: only line breaks and tabs are taken';
  if (HIDDEN.test(text.replace(EMOJI_PARTS, ''))) return "the message holds a character the person's form cannot show (such as a zero-width space, a direction mark, a tag character, or a line or paragraph separator): take it out and send the rest";
  return scrubPosted(text) === text ? null : 'the message holds the shape of a secret (a key, a token, or a long encoded run such as a commit hash): take it out and send the rest';
}

/** @param {unknown} v */
const isScalar = (v) => typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v));

/** A subject must be a flat object of non-empty scalars, at least one. @param {unknown} subject @returns {string | null} */
function subjectProblem(subject) {
  if (!isPlainObject(subject)) return 'subject is not an object of key parts';
  const entries = Object.entries(/** @type {object} */ (subject));
  if (!entries.length) return 'subject has no parts';
  const bad = entries.filter(([, v]) => !isScalar(v) || String(v) === '').map(([k]) => k);
  return bad.length ? `subject's ${bad.join(', ')} not a non-empty string, number or boolean` : null;
}

/**
 * Never from the time produced, so a rerun writes the same event; keys sorted so their order never changes the id.
 * @param {string} kind
 * @param {string} repo
 * @param {Subject} subject
 * @returns {string}
 */
export function resultEventId(kind, repo, subject) {
  const problem = subjectProblem(subject);
  if (problem) throw new Error(problem);
  const parts = Object.keys(subject)
    .sort()
    .map((k) => `${k}=${subject[k]}`);
  return eventId(kind, repo, ...parts);
}

/** @typedef {{ allowed: Set<string>, required: string[], repeated: Set<string> }} Columns */
/** @type {Map<string, Columns | null>} */
const schemas = new Map();

/** A table's writer columns; null with no schema file. @param {string} table @returns {Columns | null} */
function columnsOf(table) {
  if (!schemas.has(table)) {
    /** @type {{ name: string, mode?: string }[] | null} */
    let fields = null;
    try {
      fields = JSON.parse(fs.readFileSync(path.join(SCHEMA_DIR, `${table}.json`), 'utf8'));
    } catch {
      fields = null;
    }
    const named = (/** @type {string} */ mode) => /** @type {{ name: string, mode?: string }[]} */ (fields).filter((f) => f.mode === mode).map((f) => f.name);
    schemas.set(table, Array.isArray(fields) ? { allowed: new Set(writersColumns(fields)), required: named('REQUIRED'), repeated: new Set(named('REPEATED')) } : null);
  }
  return schemas.get(table) ?? null;
}

/** A null list column is left out: BigQuery refuses a null list and stores a missing one as []. @param {unknown} rows */
function asWritten(rows) {
  if (rows === undefined) return undefined;
  const parsed = JSON.parse(JSON.stringify(rows));
  if (!isPlainObject(parsed)) return parsed;
  for (const [table, list] of Object.entries(parsed)) {
    const lists = columnsOf(table)?.repeated;
    if (!lists?.size || !Array.isArray(list)) continue;
    for (const row of list) if (isPlainObject(row)) for (const col of lists) if (row[col] === null) delete row[col];
  }
  return parsed;
}

/** @param {string} table @param {unknown} row @param {number} i @returns {string[]} */
function rowProblems(table, row, i) {
  const at = `rows.${table}[${i}]`;
  if (!isPlainObject(row)) return [`${at} is not an object`];
  const cols = /** @type {Columns} */ (columnsOf(table));
  const r = /** @type {Row} */ (row);
  const problems = [];
  for (const [col, value] of Object.entries(r)) {
    if (isStamped(col)) problems.push(`${at} sets ${col}, which the envelope carries`);
    else if (!cols.allowed.has(col)) problems.push(`${at} has ${col}, not a column of ${table}`);
    else if (cols.repeated.has(col)) {
      if (!Array.isArray(value) || !value.every(isScalar)) problems.push(`${at}.${col} is not a list of scalars, which ${table} takes there`);
    } else if (value != null && !isScalar(value)) problems.push(`${at}.${col} is not a scalar`);
  }
  for (const col of cols.required) if (r[col] == null) problems.push(`${at} lacks ${col}, which ${table} requires`);
  return problems;
}

const SECRETS = new Set(REGISTRY.filter((e) => e.secret).flatMap((e) => [e.key, e.variable]));
const ENTRY = Object.freeze({ plain: Object.freeze(['key', 'level', 'source', 'value']), secret: Object.freeze(['key', 'level', 'source', 'set']) });

/** @param {unknown} entry @param {number} i @returns {string | null} */
function settingProblem(entry, i) {
  const at = `settings[${i}]`;
  if (!isPlainObject(entry)) return `${at} is not an object`;
  const e = /** @type {Record<string, unknown>} */ (entry);
  const secret = Object.hasOwn(e, 'set') || SECRETS.has(/** @type {string} */ (e.key));
  if (secret && Object.hasOwn(e, 'value')) return `${at} carries a value, and a secret's entry says only whether it is set`;
  const keys = secret ? ENTRY.secret : ENTRY.plain;
  if (Object.keys(e).length !== keys.length || !keys.every((k) => Object.hasOwn(e, k))) return `${at} is not { ${keys.join(', ')} }`;
  const bad = ['key', 'level', 'source'].filter((k) => typeof e[k] !== 'string' || !e[k]);
  if (bad.length) return `${at}'s ${bad.join(', ')} not a non-empty string`;
  if (secret ? typeof e.set !== 'boolean' : !(e.value === null || isScalar(e.value))) return secret ? `${at}.set is not true or false` : `${at}.value is not a scalar or null`;
  return null;
}

/** What is wrong with the provenance fields the file carries. @param {Record<string, any>} f @returns {string[]} */
function provenanceProblems(f) {
  const problems = [];
  for (const key of ['plugin_version', 'node_version']) {
    if (Object.hasOwn(f, key) && f[key] !== null && !(typeof f[key] === 'string' && SEMVER.test(f[key]))) problems.push(`${key} ${JSON.stringify(f[key])} is neither a semver (major.minor.patch) nor null`);
  }
  if (Object.hasOwn(f, 'settings_digest') && f.settings_digest !== null && !(typeof f.settings_digest === 'string' && HEX.test(f.settings_digest))) problems.push(`settings_digest ${JSON.stringify(f.settings_digest)} is neither hex nor null`);
  return Object.hasOwn(f, 'settings') ? [...problems, ...settingsProblems(f.settings)] : problems;
}

/** What is wrong with a settings context as a file or a payload carries it; a secret's value among them. @param {unknown} settings @returns {string[]} */
export function settingsProblems(settings) {
  if (!Array.isArray(settings)) return ['settings is not a list of entries'];
  return settings.flatMap((entry, i) => settingProblem(entry, i) ?? []);
}

/**
 * An owner's message file is one row of its subject's message, the text taken as say.mjs takes it; its receipt says
 * `read` in the subject and carries read_at (#1939). @param {Subject} subject @param {Record<string, Row[]>} rows @returns {string[]}
 */
function messageProblems(subject, rows) {
  const list = rows.owner_messages;
  if (Object.keys(rows).length !== 1 || list?.length !== 1) return ['an owner-message file carries one owner_messages row'];
  const row = list[0];
  const problems = [];
  if (!MESSAGE_ID.test(String(row.message_id))) problems.push(`message_id ${JSON.stringify(row.message_id)} is not an id`);
  if (!SENDER.test(String(row.sender))) problems.push(`sender ${JSON.stringify(String(row.sender).slice(0, 80))} is not an operator's id`);
  if (row.sender_login != null && !GITHUB_LOGIN.test(String(row.sender_login))) problems.push(`sender_login ${JSON.stringify(String(row.sender_login).slice(0, 80))} is not a GitHub login`);
  if (subject.message !== row.message_id || subject.train !== row.train_issue) problems.push("the subject's train and message are not its row's");
  if (Object.keys(subject).some((k) => !['train', 'message', 'read', 'reply'].includes(k)) || (subject.read !== undefined && subject.read !== true)) problems.push('the subject is { train, message }, { train, message, read: true } or { train, message, reply }');
  if ((subject.read === true) !== (row.read_at != null)) problems.push(subject.read ? 'a receipt carries read_at' : 'a message carries no read_at');
  const refused = messageRefusal(row.text);
  if (refused) problems.push(`rows.owner_messages[0].text: ${refused}`);
  return [...problems, ...replyProblems(subject, row)];
}

/** The reply's identity and words (#2271); a row that is no reply carries none of its columns. @param {Subject} subject @param {Row} row @returns {string[]} */
function replyProblems(subject, row) {
  const columns = [row.reply_text, row.replied_at, row.reply_url];
  if (subject.reply === undefined && row.source !== REPLY) return columns.some((v) => v != null) ? ['only a reply carries reply_text, replied_at and reply_url'] : [];
  if (row.source !== REPLY || columns.some((v) => v == null) || row.read_at != null) return ['a reply is source reply, with reply_text, replied_at and reply_url and no read_at'];
  const refused = messageRefusal(row.reply_text)?.replace(/^the message/, 'the reply');
  return [
    ...(subject.reply === replyKey(row.reply_text) ? [] : ["the subject's reply is not its reply_text's key"]),
    ...(refused ? [`rows.owner_messages[0].reply_text: ${refused}`] : []),
    ...(REPLY_URL.test(String(row.reply_url)) ? [] : [`reply_url ${JSON.stringify(String(row.reply_url).slice(0, 80))} is not a comment's link`]),
  ];
}

/** #2207 */
export const FINDING_ACTION = 'finding-action';
const FINDING_ACTIONS = Object.freeze(['close', 'reopen', 'retire']);
const REASON_MAX = 200;
const ACTION_ID = /^[0-9a-f]{12,64}$/;
const FINDING_ID = /^[a-z_]+:[^\p{Cc}\p{Cf}]{1,300}$/u;

/** Why a close's reason is refused, or null: one line, at most REASON_MAX, nothing hidden, no secret's shape; none is no reason. @param {unknown} reason */
export function reasonRefusal(reason) {
  if (reason == null || reason === '') return null;
  if (typeof reason !== 'string') return 'the reason is not text';
  if (/[\n\r]/.test(reason)) return 'the reason is one line';
  if ([...reason].length > REASON_MAX) return `the reason is ${[...reason].length} characters, over ${REASON_MAX}`;
  return messageRefusal(reason)?.replace(/^the message/, 'the reason') ?? null;
}

/**
 * A finding's action is one row for one installation, its subject the row's install and action_id; a close names its severity, red or amber.
 * @param {Subject} subject @param {Record<string, Row[]>} rows @returns {string[]}
 */
function actionProblems(subject, rows) {
  const list = rows.finding_actions;
  if (Object.keys(rows).length !== 1 || list?.length !== 1) return ['a finding-action file carries one finding_actions row'];
  const row = list[0];
  const refused = reasonRefusal(row.reason);
  return [...ACTION_CHECKS.filter(([holds]) => !holds(row, subject)).map(([, problem]) => problem(row)), ...(refused ? [`rows.finding_actions[0].reason: ${refused}`] : [])];
}

/** @param {unknown} v */
const shown = (v) => JSON.stringify(String(v).slice(0, 80));
/** Each check of a finding's action row: whether it holds, and its problem when not. @type {[(row: Row, subject: Subject) => boolean, (row: Row) => string][]} */
const ACTION_CHECKS = [
  [(r) => FINDING_ACTIONS.includes(String(r.action)), (r) => `action ${shown(r.action)} is not one of ${FINDING_ACTIONS.join(', ')}`],
  [(r) => ACTION_ID.test(String(r.action_id)), (r) => `action_id ${shown(r.action_id)} is not hex`],
  [(r) => FINDING_ID.test(String(r.finding_id)) && String(r.finding_id).startsWith(`${r.signal}:`), (r) => `finding_id ${shown(r.finding_id)} is not a finding of signal ${JSON.stringify(r.signal)}`],
  [(r) => r.action !== 'close' || ['red', 'amber'].includes(String(r.severity)), () => 'a close names the severity it closed, red or amber'],
  [(r) => r.action !== 'retire' || ACTION_ID.test(String(r.ends)), () => 'a retirement names the close it ends'],
  [(r) => SENDER.test(String(r.sender)), (r) => `sender ${shown(r.sender)} is not an operator's id`],
  [(r) => r.sender_login == null || GITHUB_LOGIN.test(String(r.sender_login)), (r) => `sender_login ${shown(r.sender_login)} is not a GitHub login`],
  [(r, s) => Object.keys(s).sort().join() === 'action,install' && s.action === r.action_id && s.install === r.install, () => "the subject is { install, action }, its row's"],
];

/** #2378 */
export const PUSH_REQUEST = 'push-request';
const PUSH_REQUEST_ID = /^[0-9a-f]{16}-[1-9]\d{0,5}$/;
const RECEIPTS = Object.freeze(['delivered', 'failed']);

/**
 * A push handed to a conductor is one notifications row, pushed false, its subject { request, conductor }; its receipt the same
 * notice's row again, pushed as the receipt says, its subject { request, receipt }. @param {Subject} subject @param {Record<string, Row[]>} rows @returns {string[]}
 */
function pushProblems(subject, rows) {
  const list = rows.notifications;
  if (Object.keys(rows).length !== 1 || list?.length !== 1) return ['a push-request file carries one notifications row'];
  const receipt = subject.receipt === undefined ? null : String(subject.receipt);
  const keys = Object.keys(subject).sort().join();
  if (!PUSH_REQUEST_ID.test(String(subject.request))) return [`request ${shown(subject.request)} is not a push request's id`];
  if (receipt == null ? keys !== 'conductor,request' || !(Number.isInteger(subject.conductor) && Number(subject.conductor) > 0) : keys !== 'receipt,request' || !RECEIPTS.includes(receipt)) return ['the subject is { request, conductor } or { request, receipt: delivered | failed }'];
  return list[0].pushed === (receipt === 'delivered') ? [] : [`a ${receipt ?? 'request'}'s row says pushed ${receipt === 'delivered'}`];
}

/**
 * #2378: a push handed to train `conductor`'s conductor, or its receipt where `receipt` is given; throws as envelope() does.
 * @param {{ repo: string, request: string, row: Row, conductor?: number, receipt?: 'delivered' | 'failed', producer: string, now?: Date, provenance?: Parameters<typeof envelope>[0]['provenance'] }} o @returns {Envelope}
 */
export function pushRequestFile({ repo, request, row, conductor, receipt, producer, now = new Date(), provenance }) {
  /** @type {Subject} */
  const subject = receipt ? { request, receipt } : { request, conductor: Number(conductor) };
  return envelope({ kind: PUSH_REQUEST, repo, subject, rows: { notifications: [row] }, producer, now, provenance });
}

/** The checks of one kind, once its envelope and rows are sound. @param {Record<string, any>} f @param {number} found */
const kindProblems = (f, found) => (found ? [] : (KIND_CHECKS.get(f.kind)?.(f.subject, f.rows) ?? []));
/** @type {ReadonlyMap<unknown, (subject: Subject, rows: Record<string, Row[]>) => string[]>} */
const KIND_CHECKS = new Map([
  [OWNER_MESSAGE, messageProblems],
  [FINDING_ACTION, actionProblems],
  [PUSH_REQUEST, pushProblems],
]);

/** @param {string} a @param {string} b */
const isBefore = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i] < y[i];
};

/**
 * The file in the current envelope: each older version's upgrade in turn, then every column its table retired since the
 * file's rt_version (or with none) dropped and named, and in a file newer than `reader` every column its table's schema
 * here lacks dropped and named (#928). Any other file is returned as it is, for validate to refuse.
 * @param {unknown} file  parsed
 * @param {{ upgrades?: Readonly<Record<number, Upgrade>>, retired?: Readonly<Record<string, Readonly<Record<string, string>>>>, reader?: string | null }} [o]  reader: this reader's rt_version
 * @returns {{ file: unknown, dropped: string[], ahead: string[] }}  each `table.column`
 */
export function upgrade(file, { upgrades = UPGRADES, retired = RETIRED, reader = rtVersion() } = {}) {
  if (!isPlainObject(file)) return { file, dropped: [], ahead: [] };
  let f = /** @type {Record<string, any>} */ (file);
  while (f.v !== ENVELOPE_VERSION && Object.hasOwn(upgrades, f.v)) f = upgrades[f.v](f);
  if (f.v !== ENVELOPE_VERSION || !isPlainObject(f.rows)) return { file: f, dropped: [], ahead: [] };
  const version = f.rt_version;
  const stamped = typeof version === 'string' && SEMVER.test(version);
  const tables = stamped && reader != null && SEMVER.test(reader) && isBefore(reader, version) && Object.hasOwn(KINDS, f.kind) ? KINDS[f.kind].tables : [];
  /** @type {Set<string>} */
  const dropped = new Set();
  /** @type {Set<string>} */
  const ahead = new Set();
  const rows = Object.fromEntries(
    Object.entries(f.rows).map(([table, list]) => {
      const gone = Object.entries(retired[table] ?? {}).filter(([, at]) => version == null || (stamped && isBefore(version, at))).map(([col]) => col);
      const known = tables.includes(table) ? columnsOf(table)?.allowed : undefined;
      if ((!gone.length && !known) || !Array.isArray(list)) return [table, list];
      /** @param {string} col */
      const keep = (col) => {
        const into = gone.includes(col) ? dropped : known && !known.has(col) && !isStamped(col) ? ahead : null;
        into?.add(`${table}.${col}`);
        return !into;
      };
      return [table, list.map((row) => (isPlainObject(row) ? Object.fromEntries(Object.entries(row).filter(([col]) => keep(col))) : row))];
    }),
  );
  return { file: { ...f, rows }, dropped: [...dropped], ahead: [...ahead] };
}

/** Everything wrong with a result file; empty when the station may take it. @param {unknown} file  parsed @returns {string[]} */
export function validate(file) {
  if (!isPlainObject(file)) return ['the file is not a JSON object'];
  const f = /** @type {Record<string, any>} */ (file);
  if (f.v !== ENVELOPE_VERSION) return [`v is ${JSON.stringify(f.v)}, and this reader knows ${ENVELOPE_VERSION}`];
  const problems = [];
  for (const key of Object.keys(f)) if (!FIELDS.includes(key) && !OPTIONAL_FIELDS.includes(key)) problems.push(`${key} is not a field of the envelope`);
  for (const key of FIELDS) if (!Object.hasOwn(f, key)) problems.push(`${key} is missing`);
  problems.push(...provenanceProblems(f));
  const kind = Object.hasOwn(KINDS, f.kind) ? KINDS[f.kind] : null;
  if (!kind) problems.push(`kind ${JSON.stringify(f.kind)} is not one of ${Object.keys(KINDS).join(', ')}`);
  if (typeof f.repo !== 'string' || !REPO.test(f.repo)) problems.push(`repo ${JSON.stringify(f.repo)} is not owner/name`);
  const subject = subjectProblem(f.subject);
  if (subject) problems.push(subject);
  else if (kind && typeof f.repo === 'string' && REPO.test(f.repo) && f.event_id !== resultEventId(f.kind, f.repo, f.subject)) problems.push(`event_id ${JSON.stringify(f.event_id)} is not the one its kind, repo and subject make`);
  if (typeof f.produced_at !== 'string' || Number.isNaN(Date.parse(f.produced_at)) || new Date(f.produced_at).toISOString() !== f.produced_at) problems.push(`produced_at ${JSON.stringify(f.produced_at)} is not an ISO timestamp`);
  if (typeof f.producer !== 'string' || !f.producer.trim()) problems.push('producer is not a non-empty string');
  if (f.rt_version !== null && !(typeof f.rt_version === 'string' && SEMVER.test(f.rt_version))) problems.push(`rt_version ${JSON.stringify(f.rt_version)} is neither a semver (major.minor.patch) nor null`);
  if (!isPlainObject(f.rows)) problems.push('rows is not an object of tables');
  else if (kind) {
    const tables = Object.entries(f.rows);
    if (!tables.some(([, rows]) => Array.isArray(rows) && rows.length)) problems.push('rows holds no row');
    for (const [table, rows] of tables) {
      if (!kind.tables.includes(table)) problems.push(`rows.${table}: a ${f.kind} file carries rows for ${kind.tables.join(', ')} only`);
      else if (!columnsOf(table)) problems.push(`rows.${table}: the journal has no such table`);
      else if (!Array.isArray(rows)) problems.push(`rows.${table} is not a list`);
      else rows.forEach((row, i) => problems.push(...rowProblems(table, row, i)));
    }
    problems.push(...kindProblems(f, problems.length));
  }
  return problems.length > MAX_PROBLEMS ? [...problems.slice(0, MAX_PROBLEMS), `and ${problems.length - MAX_PROBLEMS} more`] : problems;
}

/**
 * A checked result file (throws naming every problem); the rows are checked as JSON writes them.
 * @param {{ kind: string, repo: string, subject: Subject, rows: Record<string, Row[]>, producer: string,
 *   version?: string | null, now?: Date, provenance?: Partial<Pick<Envelope, 'plugin_version' | 'node_version' | 'settings_digest' | 'settings'>> }} o
 *   `version`: rtVersion() unless given; `provenance`: only the fields it gives are written (#939)
 * @returns {Envelope}
 */
export function envelope({ kind, repo, subject, rows, producer, version = rtVersion(), now = new Date(), provenance = {} }) {
  const identified = Object.hasOwn(KINDS, kind) && typeof repo === 'string' && REPO.test(repo) && !subjectProblem(subject);
  const carried = /** @type {Record<string, unknown>} */ (provenance);
  const given = Object.fromEntries(OPTIONAL_FIELDS.filter((key) => carried[key] !== undefined).map((key) => [key, carried[key]]));
  const file = { v: ENVELOPE_VERSION, kind, repo, subject, event_id: identified ? resultEventId(kind, repo, subject) : null, produced_at: now.toISOString(), producer, rt_version: version, ...given, rows: asWritten(carIssueAsOf(rows, version)) };
  const problems = validate(file);
  if (problems.length) throw new Error(`result file: ${problems.join('; ')}`);
  return /** @type {Envelope} */ (file);
}

/** @param {unknown} rows @param {string | null} version */
function carIssueAsOf(rows, version) {
  if (writesCarIssue(version) || !isPlainObject(rows)) return rows;
  return Object.fromEntries(Object.entries(/** @type {object} */ (rows)).map(([table, list]) => [table, CAR_ISSUE_TABLES.includes(table) && Array.isArray(list) ? list.map(withoutCarIssue) : list]));
}

/** One name per event, so a rerun replaces its own file. @param {{ kind: string, event_id: string }} file @returns {string} */
export function fileName({ kind, event_id }) {
  if (!Object.hasOwn(KINDS, kind)) throw new Error(`kind ${JSON.stringify(kind)} is not one of ${Object.keys(KINDS).join(', ')}`);
  if (typeof event_id !== 'string' || !event_id) throw new Error('a result file without an event_id has no name');
  return `${kind}.${crypto.createHash('sha256').update(event_id).digest('hex').slice(0, 32)}.json`;
}

/**
 * An owner's message as its one result file, its read receipt where the row carries read_at (#1939), or the conductor's reply
 * where it is source reply (#2271); throws as envelope() does.
 * @param {{ repo: string, row: Row, producer: string, now?: Date, provenance?: Parameters<typeof envelope>[0]['provenance'] }} o @returns {Envelope}
 */
export function ownerMessageFile({ repo, row, producer, now = new Date(), provenance }) {
  /** @type {Subject} */
  const subject = { train: Number(row.train_issue), message: String(row.message_id) };
  if (row.source === REPLY) subject.reply = replyKey(row.reply_text);
  else if (row.read_at != null) subject.read = true;
  return envelope({ kind: OWNER_MESSAGE, repo, subject, rows: { owner_messages: [row] }, producer, now, provenance });
}

/**
 * A finding's close, reopen or retirement as its one result file (#2207); throws as envelope() does.
 * @param {{ repo: string, row: Row, producer: string, now?: Date, provenance?: Parameters<typeof envelope>[0]['provenance'] }} o @returns {Envelope}
 */
export function findingActionFile({ repo, row, producer, now = new Date(), provenance }) {
  return envelope({ kind: FINDING_ACTION, repo, subject: { install: String(row.install), action: String(row.action_id) }, rows: { finding_actions: [row] }, producer, now, provenance });
}
