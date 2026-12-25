// @ts-check
// A file's name is its event (fileName()), so a name the ledger holds is never appended again.
import { withCarIssue } from '../lib/car-issue.mjs';
import { config } from '../lib/config.mjs';
import { stateDir } from '../lib/files.mjs';
import { NotJson, ofKinds, openInbox } from '../lib/inbox.mjs';
import { provenanceOf } from '../lib/provenance.mjs';
import { FINDING_ACTION, fileName, KINDS, OWNER_MESSAGE, PUSH_REQUEST, REPLY, RETIRED, upgrade, validate } from '../lib/result-file.mjs';
import { SNAPSHOT_TABLE, snapshotRows } from '../lib/settings-digest.mjs';
import { loadSettings } from '../lib/settings.mjs';
import { bqIso } from '../lib/time.mjs';
import { rtVersion } from '../lib/version.mjs';
import { spoolLine } from '../train/conductor-push.mjs';
import { bellOf, ownerRing, pushRing, ringDoorbell } from '../train/doorbell.mjs';
import { applyAction } from '../train/finding-closes.mjs';
import { append, appendRows, gcloudToken, query, repoStamp, RowsRefused } from './journal.mjs';
import { LATE_COLUMNS, lateRefused, refusedField } from './record.mjs';

/** @typedef {import('../lib/result-file.mjs').Envelope} Envelope */
/** @typedef {import('../lib/inbox.mjs').Inbox} Inbox */
/** @typedef {'appended' | 'shadowed' | 'rejected'} Outcome */
/**
 * @typedef {{ where: string, appended: number, shadowed: number, rejected: { file: string, reason: string }[],
 *   again: number, gone: number, left: number, stopped: { file: string, error: string } | null, rung: number, pushes: number, unrung: string[], foreign: string[], waiting: string[] }} Summary
 */
/** @typedef {(row: Record<string, any>, at: string) => boolean | string} Ring  the ring's time, or true: this attempt's (#2332); false: not written */
/** @typedef {(subject: Record<string, any>, row: Record<string, any>, at: string) => boolean | string} PushRing */

export const LEDGER = 'inbox_ledger';

/** @type {Readonly<Record<string, Readonly<{ table: string, tests_total?: string, verdict: string, seconds: string }>>>} */
const FINGERPRINT = Object.freeze({
  'test-run': Object.freeze({ table: 'test_runs', tests_total: 'tests_total', verdict: 'verdict', seconds: 'run_seconds' }),
  'car-review': Object.freeze({ table: 'review_runs', verdict: 'gate', seconds: 'seconds' }),
  'sweep-run': Object.freeze({ table: 'sweep_runs', verdict: 'verdict', seconds: 'wall_seconds' }),
});

// A file's name is `<kind>.<hex>.json`: no comma, so the SQLite list is matched with commas on both sides.
// An install with an id (@install, '' for none) never reads another install's claims of its repository (#725).
export const KNOWN_SQL = Object.freeze({
  bigquery: `SELECT file, outcome FROM \`{{project}}.{{dataset}}.${LEDGER}\`
WHERE file IN UNNEST(SPLIT(@files, ','))
  AND (@install = '' OR repo = @install OR NOT (repo = @repo OR STARTS_WITH(repo, CONCAT(@repo, '@'))))
QUALIFY ROW_NUMBER() OVER (PARTITION BY file ORDER BY recorded_at DESC) = 1`,
  sqlite: `SELECT file, outcome FROM (
  SELECT file, outcome, ROW_NUMBER() OVER (PARTITION BY file ORDER BY recorded_at DESC) AS rn FROM \`{{project}}.{{dataset}}.${LEDGER}\`
  WHERE instr(',' || @files || ',', ',' || file || ',') > 0
    AND (@install = '' OR repo = @install OR NOT (repo = @repo OR substr(repo, 1, length(@repo) + 1) = @repo || '@'))
) WHERE rn = 1`,
});

/** @param {unknown} error */
const messageOf = (error) => String(/** @type {any} */ (error)?.message ?? error).replace(/\s+/g, ' ').slice(0, 300);
/** @param {unknown} v */
const whole = (v) => (Number.isInteger(v) ? Number(v) : null);

/**
 * The late column a "no such field" refusal of a whole write names, of those its rows carry, every one where it names none; none after part of it landed.
 * @param {unknown} error @param {string} table @param {Record<string, unknown>[]} rows @param {Readonly<Record<string, readonly string[]>>} late
 */
export function lateColumnsOf(error, table, rows, late = LATE_COLUMNS) {
  const why = String(/** @type {any} */ (error)?.message ?? error);
  if (!/no such field/i.test(why) || /an earlier request wrote/.test(why)) return [];
  return lateRefused(why, late[table] ?? [], rows);
}

/** @typedef {{ deployment: string | null, repo: string, installId?: string | null }} Cfg  installId: config()'s, read from the state folder when left out */

/** @param {Cfg} cfg */
const ownStamp = (cfg) => repoStamp(cfg, cfg.installId);

/** A file of this repository takes this install's stamp (#674): its producer names the repository alone. @param {string} repo @param {Cfg} cfg */
export const stampOf = (repo, cfg, own = ownStamp(cfg)) => (repo === cfg.repo ? own : repo);

/**
 * A rejected file's row keeps nothing the file says but the rows per table that landed before the refusal (`landed`).
 * @param {string} name @param {Outcome} outcome @param {string} at
 * @param {{ file?: Envelope, reason?: string, landed?: Record<string, number> }} [o]
 */
export function ledgerRow(name, outcome, at, { file, reason, landed } = {}) {
  const kind = name.slice(0, name.indexOf('.'));
  const fp = FINGERPRINT[kind];
  const rows = file?.rows;
  /** @type {Record<string, unknown>} */
  const one = fp && rows?.[fp.table]?.length === 1 ? rows[fp.table][0] : {};
  return {
    file: name,
    event_id: file?.event_id ?? null,
    recorded_at: at,
    kind,
    outcome,
    reason: reason == null ? null : reason.slice(0, 500),
    subject: file ? JSON.stringify(file.subject) : null,
    producer: file ? file.producer.slice(0, 100) : null,
    produced_at: file?.produced_at ?? null,
    row_counts: rows ? JSON.stringify(Object.fromEntries(Object.entries(rows).map(([t, r]) => [t, r.length]))) : landed && Object.keys(landed).length ? JSON.stringify(landed) : null,
    tests_total: fp?.tests_total ? whole(one[fp.tests_total]) : null,
    verdict: fp && one[fp.verdict] != null ? String(one[fp.verdict]) : null,
    seconds: fp ? whole(one[fp.seconds]) : null,
  };
}

/**
 * At most `max` new files in name order. A file the journal refuses is rejected, ledger row first; rows that landed before stay and are named (a retry would meet the same refusal).
 * A column the journal has no column for yet, and no late one it goes without, leaves the file whole in the inbox for a run after the tables step,
 * never stopping this one (#2524); refused once part of it landed, it is rejected as above.
 * A held name is only claimed again, unless rejected and listed again by a moving inbox. Other store faults stop the run at that file; throws only before any file.
 * An owner's message rings its train's doorbell before its row is appended; a ring not written leaves the file, no row, for the next run (#1939),
 * and another repository's message is left for that repository's station. So is a finding's action for another installation;
 * this one's is applied into closed-findings.json after its row is appended and before its ledger row (#2207).
 * @param {{ box?: Inbox, max?: number, token?: () => string, fetchImpl?: typeof fetch,
 *   cfg?: Cfg, now?: () => Date, retired?: typeof RETIRED, late?: typeof LATE_COLUMNS, reader?: string | null, ring?: Ring, pushRings?: PushRing }} [o]  reader: this station's rt_version
 * @returns {Promise<Summary>}
 */
export async function ingestInbox({ box = openInbox(), max = Number(loadSettings().get('inboxMaxFiles')), token = gcloudToken, fetchImpl = fetch, cfg = config(), now = () => new Date(), retired = RETIRED, late = LATE_COLUMNS, reader = rtVersion(), ring, pushRings } = {}) {
  /** @type {Summary} */
  const s = { where: box.where, appended: 0, shadowed: 0, rejected: [], again: 0, gone: 0, left: 0, stopped: null, rung: 0, pushes: 0, unrung: [], foreign: [], waiting: [] };
  const names = await box.list();
  if (!names.length) return s;
  let auth = '';
  const opts = () => ({ token: (auth ||= token()), fetchImpl });
  const own = ownStamp(cfg);
  const install = own != null && own !== cfg.repo ? own : '';
  const known = new Map((await query(KNOWN_SQL, { ...opts(), params: { files: names.join(','), install, repo: cfg.repo }, from: 'write' })).map((r) => [String(r.file), r]));
  /**
   * A file's settings as its digest's snapshot, left out by the journal once that digest landed there (#1333): a failed write is the file's reason, never its refusal, as the writer's own (#938).
   * @param {Envelope} file @param {Parameters<typeof appendRows>[2] & { provenance: import('../lib/provenance.mjs').Provenance }} stamps @returns {Promise<string | null>}
   */
  const keepSettings = async (file, stamps) => {
    const digest = stamps.provenance.settings_digest;
    if (!file.settings?.length) return null;
    if (!digest) return 'its settings not kept: the file names no settings_digest for them';
    try {
      await appendRows(SNAPSHOT_TABLE, snapshotRows(file.settings, digest, { recordedAt: file.produced_at }), stamps);
      return null;
    } catch (error) {
      return `its settings not kept (${messageOf(error)})`;
    }
  };
  const taken = () => s.appended + s.shadowed + s.rejected.length + s.gone;
  /** @param {string} name @param {string} reason @param {Record<string, number>} [landed] */
  const reject = async (name, reason, landed) => {
    await append(LEDGER, [ledgerRow(name, 'rejected', now().toISOString(), { reason, landed })], { ...opts(), repo: own });
    await box.reject(name, reason);
    s.rejected.push({ file: name, reason });
  };
  /** @param {string} name */
  const take = async (name) => {
    /** @type {unknown} */
    let file = null;
    let problems = ['the file is not JSON'];
    /** @type {string[]} */
    let dropped = [];
    /** @type {string[]} */
    let ahead = [];
    try {
      file = await box.read(name);
      if (file === null) return void (s.gone += 1);
      ({ file, dropped, ahead } = upgrade(file, { retired, reader }));
      problems = validate(file);
      if (!problems.length && fileName(/** @type {Envelope} */ (file)) !== name) problems = [`its name is not ${fileName(/** @type {Envelope} */ (file))}, the one its event makes`];
    } catch (error) {
      if (!(error instanceof NotJson)) throw error;
    }
    if (problems.length) return reject(name, problems.join('; '));
    const envelope = /** @type {Envelope} */ (file);
    const rang = ringFirst(envelope, ring, now().toISOString(), { repo: cfg.repo, own, pushRings });
    if (LEFT.has(rang)) return void s[/** @type {'unrung' | 'foreign'} */ (rang)].push(name);
    s.rung += Number(rang === 'rung');
    s.pushes += Number(rang === 'pushed');
    const repo = stampOf(envelope.repo, cfg, own);
    const outcome = KINDS[envelope.kind].mode === 'append' ? 'appended' : 'shadowed';
    // The producer's, null where the file has none: never this station's (#939).
    const provenance = provenanceOf(envelope);
    const stamps = { ...opts(), repo, version: envelope.rt_version, provenance };
    /** @type {Record<string, number>} */
    const landed = {};
    let current = '';
    /** @type {string[]} */
    const held = [];
    try {
      for (const [table, rows] of outcome === 'appended' ? Object.entries(envelope.rows) : []) {
        if (!rows.length) continue;
        current = table;
        const put = (/** @type {Record<string, unknown>[]} */ list) => appendRows(table, list, stamps);
        // A table before the schema step takes the file without the late columns it refuses, one named refusal at a time, never refuses it whole (#797, #866).
        /** @param {Record<string, unknown>[]} list @returns {Promise<number>} */
        const lenient = (list) =>
          put(list).catch((error) => {
            const columns = lateColumnsOf(error, table, list, late);
            if (!columns.length) throw error;
            held.push(...columns.map((c) => `${table}.${c}`));
            return lenient(list.map((row) => Object.fromEntries(Object.entries(row).filter(([c]) => !columns.includes(c)))));
          });
        landed[table] = await lenient(withCarIssue(table, rows, envelope.subject.car));
      }
    } catch (error) {
      const r = refusal(error, landed, current);
      return 'wait' in r ? void s.waiting.push(`${name} (${r.wait})`) : reject(name, r.reason, landed);
    }
    await settle(envelope, () => actionsOf(own, opts()));
    const reasons = [
      ...takenWithout({ dropped, ahead, held, version: envelope.rt_version, reader }),
      // A shadow file's settings too: its writer may not have landed their snapshot (#940).
      await keepSettings(envelope, stamps),
    ].filter(Boolean);
    const reason = reasons.length ? reasons.join('; ') : undefined;
    await append(LEDGER, [ledgerRow(name, outcome, now().toISOString(), { file: envelope, reason })], { ...opts(), repo });
    await box.claim(name);
    s[outcome] += 1;
  };
  const fresh = (/** @type {string} */ n) => !known.has(n) || (box.moves && known.get(n)?.outcome === 'rejected');
  for (const name of names) {
    if (fresh(name) && taken() + s.waiting.length >= max) continue;
    try {
      if (fresh(name)) await take(name);
      else if (await box.claim(name)) s.again += 1;
    } catch (error) {
      s.stopped = { file: name, error: messageOf(error) };
      break;
    }
  }
  s.left = names.filter(fresh).length - taken() - s.foreign.length;
  return s;
}

/**
 * A refused write's file: a column the journal has no column for yet, before any of its rows landed, waits whole (#2524); a row refused, or a
 * refusal after part landed, rejects it, `landed` named; any other fault is thrown. @param {unknown} error @param {Record<string, number>} landed @param {string} table
 * @returns {{ wait: string } | { reason: string }}
 */
function refusal(error, landed, table) {
  const why = String(/** @type {any} */ (error)?.message ?? error);
  const behind = /no such field/i.test(why) ? (refusedField(why) ?? 'a column it names') : null;
  if (!(error instanceof RowsRefused) && !behind) throw error;
  // insertRows' own words for a large write refused after an earlier request of it went in.
  const part = Number(/an earlier request wrote the first (\d+) of/.exec(why)?.[1] ?? 0);
  if (part) landed[table] = part;
  if (behind && !Object.keys(landed).length) return { wait: `${table}.${behind}` };
  const kept = Object.entries(landed).map(([t, n]) => `${t} ${n}`).join(', ');
  return { reason: `the journal refused its rows${kept ? ` after some landed, which stay in it (${kept})` : ''}: ${messageOf(error)}` };
}

/** A finding's action, the one row of its file; null for another kind. @param {Envelope} envelope */
const actionOf = (envelope) => (envelope.kind === FINDING_ACTION ? envelope.rows.finding_actions[0] : null);

/** The installation's finding_actions rows, for a projection rebuilt. @param {string} install @param {{ token: string, fetchImpl: typeof fetch }} o */
async function actionsOf(install, o) {
  const rows = await query(ACTIONS_SQL, { ...o, params: { install }, from: 'write' });
  return rows.map((r) => ({ ...r, acted_at: bqIso(r.acted_at) }));
}

const ACTIONS_SQL = `SELECT action_id, action, finding_id, signal, severity, occurrence, what, reason, sender, sender_login, acted_at, ends FROM \`{{project}}.{{dataset}}.finding_actions\` WHERE install = @install`;

/** A finding's action folded into the state folder's projection; any other file settles nothing. @param {Envelope} envelope @param {() => Promise<Record<string, any>[]>} rebuild */
async function settle(envelope, rebuild) {
  const action = actionOf(envelope);
  if (action) await applyAction(stateDir(), action, { rebuild });
}

/** @type {Ring} */
const ringOwner = (row, at) => ringDoorbell(bellOf(), row.train_issue, ownerRing(row, at));
/** #2378: a push handed to a conductor rings its train's doorbell. @type {PushRing} */
const ringPush = (subject, row, at) => ringDoorbell(bellOf(), subject.conductor, pushRing(subject.request, row, at));

/** What ringFirst leaves in the inbox, untaken: a message whose ring was not written, and another repository's. @type {Set<string | null>} */
const LEFT = new Set(['unrung', 'foreign']);

/**
 * #1939: an owner's message rung before its row is appended, which then carries rung_at, the time of the ring its doorbell holds (#2332); a receipt, a reply (#2271), or another kind, rings nothing;
 * a push handed to a conductor rings its train's doorbell (#2378), its receipt nothing.
 * Another repository's message, receipt or reply is left for its own station, which stamps it as its own: this host's doorbell is this repository's trains' alone; so is
 * another installation's finding action (#2207). @param {Envelope} envelope @param {Ring | undefined} ring @param {string} tried
 * @param {{ repo: string, own: string | null, pushRings?: PushRing }} station its repository, its installation's stamp and its push ring
 * @returns {'rung' | 'pushed' | 'unrung' | 'foreign' | null}
 */
function ringFirst(envelope, ring, tried, { repo, own, pushRings }) {
  const action = actionOf(envelope);
  if (action) return action.install === own ? null : 'foreign';
  if (envelope.kind === PUSH_REQUEST) {
    if (envelope.repo !== repo) return 'foreign';
    if (envelope.subject.receipt !== undefined) return null;
    return (pushRings ?? ringPush)(envelope.subject, envelope.rows.notifications[0], tried) ? 'pushed' : 'unrung';
  }
  if (envelope.kind !== OWNER_MESSAGE) return null;
  if (envelope.repo !== repo) return 'foreign';
  const [message] = envelope.rows.owner_messages.filter((r) => r.read_at == null && r.source !== REPLY);
  if (!message) return null;
  const rang = (ring ?? ringOwner)(message, tried);
  if (!rang) return 'unrung';
  const at = rang === true ? tried : rang;
  envelope.rows.owner_messages = [{ ...message, rung_at: at }];
  return 'rung';
}

/** The columns a file was taken without, each kind in its words. @param {{ dropped: string[], ahead: string[], held: string[], version: string | null, reader: string | null }} o */
const takenWithout = ({ dropped, ahead, held, version, reader }) => [
  dropped.length && `taken without ${dropped.join(', ')}, retired since its rt_version ${version ?? '(none)'}`,
  ahead.length && `taken without ${ahead.join(', ')}, columns of its rt_version ${version}, newer than this station (${reader})`,
  held.length && `taken without ${held.join(', ')}, which the journal has no column for yet (bash rational-trains/quality/setup.sh --tables adds it)`,
];

/** @param {string[]} waiting */
const waitingPart = (waiting) => waiting.length > 0 && `waiting for a column the journal has no column for yet (bash rational-trains/quality/setup.sh --tables adds it): ${waiting.join(', ')}`;

/** The run as one line of the tick's log, each rejected file named with its reason; null when it took nothing. @param {Summary} s */
function summaryLine(s) {
  const parts = [
    s.appended && `${s.appended} appended`,
    s.shadowed && `${s.shadowed} shadowed`,
    s.rejected.length && `${s.rejected.length} rejected: ${s.rejected.map((r) => `${r.file} (${r.reason.slice(0, 160)})`).join(', ')}`,
    s.again && `${s.again} already in the ledger, claimed again`,
    s.gone && `${s.gone} gone before it was read`,
    s.rung && `${s.rung} owner's message${s.rung === 1 ? '' : 's'} rung`,
    s.pushes && `${s.pushes} push${s.pushes === 1 ? '' : 'es'} rung for ${s.pushes === 1 ? 'its' : 'their'} conductor`,
    s.unrung.length && `not rung, the doorbell's file not written: ${s.unrung.join(', ')}`,
    s.foreign.length && `another repository's or installation's file, left for its own station: ${s.foreign.join(', ')}`,
    waitingPart(s.waiting),
    s.stopped && `stopped at ${s.stopped.file}: ${s.stopped.error}`,
    s.left && `${s.left} left for the next tick`,
  ].filter(Boolean);
  return parts.length ? `inbox: ${parts.join(', ')}` : null;
}

/**
 * `kinds`: only these kinds' files are taken; where they take push requests, or with none, the pushes handed off are put in the inbox
 * first (#2378), so this run rings them, a paused tick's too (#2524).
 * @param {Parameters<typeof ingestInbox>[0] & { kinds?: string[], spool?: () => Promise<string | null> }} [o] @returns {Promise<string | null>}
 */
export async function ingestLine({ kinds, spool = () => spoolLine(), ...o } = {}) {
  const handed = kinds && !kinds.includes(PUSH_REQUEST) ? null : await spool();
  try {
    return [handed, summaryLine(await ingestInbox(kinds ? { ...o, box: ofKinds(o.box ?? openInbox(), kinds) } : o))].filter(Boolean).join('; ') || null;
  } catch (error) {
    const why = messageOf(error);
    return `inbox: nothing taken (${new RegExp(`Not found: Table \\S*${LEDGER}\\b`).test(why) ? `${LEDGER} is not there yet: bash rational-trains/quality/setup.sh --tables makes it` : why}); the tick goes on`;
  }
}
