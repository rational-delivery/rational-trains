#!/usr/bin/env node
// @ts-check
// node rational-trains/train/say.mjs --train <N> "<text>"    the owner's message to train N's conductor, through the inbox (#1939)
// node rational-trains/train/say.mjs --status [<id>] [--train <N>]    the messages, each with when it was sent, rung, read and answered
// node rational-trains/train/say.mjs --reply <id> --train <N> "<text>"    the conductor's answer to message <id>, a comment on N and a reply row (#2271)
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { portsAt, valueOf } from '../lib/code-host/hosts.mjs';
import { repoOf } from '../lib/config.mjs';
import { readJson, stateRoot } from '../lib/files.mjs';
import { openInbox } from '../lib/inbox.mjs';
import { ownProvenance } from '../lib/provenance.mjs';
import { findingActionFile, GITHUB_LOGIN, MESSAGE_ID, messageRefusal, OWNER_MESSAGE, ownerMessageFile, reasonRefusal, REPLY } from '../lib/result-file.mjs';
import { isMainModule } from '../lib/settings.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { bqIso, utcMinute } from '../lib/time.mjs';
import { gcloudToken, ofRepo, query, readToken, repoStamp } from '../quality/journal.mjs';
import { MEMORY_FILE } from './finding-closes.mjs';
import { hostHere, hostRunner } from './gh-bounded.mjs';

/** @typedef {import('../lib/inbox.mjs').Inbox} Inbox */
/** @typedef {{ id: string, login: string | null }} Operator */
/**
 * @typedef {{ id: string, train: number, car: number | null, sender: string, login: string | null, text: string,
 *   sent_at: string | null, rung_at: string | null, read_at: string | null, read_run: string | null,
 *   reply_text: string | null, replied_at: string | null, reply_url: string | null, from: 'journal' | 'inbox' }} Message
 */
/** @typedef {{ ok: true, id: string, train: number, file: string, where: string, kicked: string } | { ok: false, refused: string }} Said */

const SOURCE = 'say';
const OPERATOR_ID = /^op-[0-9a-f]{8}$/;
const WHOLE = /^[1-9]\d*$/;
const ARGUMENTS = '--train <N> "<text>" | --status [<id>] [--train <N>] | --reply <id> --train <N> "<text>"';
const USAGE = `usage: node ${systemPrefix()}train/say.mjs ${ARGUMENTS}`;

/** The profile adapter's file: the operator's profile, kept with the machine's state, never in a deployment's. @param {string} home */
export const profileFile = (home) => path.join(stateRoot(home), 'operator.json');

/**
 * #1203 decision 4: the operator's id, a short random one made once, the same on any host the profile is copied to; never
 * a host's name, an account's or an email. Throws when the profile holds no id.
 * @param {string} home @returns {string}
 */
function profileId(home) {
  const file = profileFile(home);
  const held = readJson(file);
  if (OPERATOR_ID.test(String(held?.id))) return held.id;
  if (fs.existsSync(file)) throw new Error(`${file} holds no operator id (op- and 8 hex): write its id back, or remove it to make a new one`);
  const id = `op-${crypto.randomBytes(4).toString('hex')}`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(file, `${JSON.stringify({ id })}\n`, { flag: 'wx' });
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'EEXIST') return profileId(home);
    throw error;
  }
  return id;
}

/** The product's tracker, each call under `limits`. @param {NodeJS.ProcessEnv} env @param {object} limits */
const trackerIn = (env, limits) => portsAt(hostHere(), repoOf(env), { gh: (args, input, opts) => hostRunner(args, input, { env, ...limits, ...opts }) }).tracker;

/** The person's signed-in login as provenance, whatever account the factory has (#2960); null where the host's tool is not there or not signed in. @param {NodeJS.ProcessEnv} env */
export function githubLogin(env) {
  let login = '';
  try {
    login = valueOf(trackerIn(env, { timeout: 10_000, waits: [], as: 'person' }).account()).login;
  } catch {
    return null;
  }
  return GITHUB_LOGIN.test(login) ? login : null;
}

/** @param {{ home: string, env: NodeJS.ProcessEnv, login?: (env: NodeJS.ProcessEnv) => string | null }} o @returns {Operator} */
export const operatorOf = ({ home, env, login = githubLogin }) => ({ id: profileId(home), login: login(env) });

/**
 * trains_latest's state of train N here, null where it has none: from the write store, as a local copy up to 15 minutes old
 * could still hold a train running that has arrived since. @param {number} train @returns {Promise<string | null>}
 */
async function journalState(train) {
  const rows = await query(`SELECT state FROM \`{{project}}.{{dataset}}.trains_latest\` WHERE train_issue = ${Number(train)} AND ${ofRepo()}`, { from: 'write', token: gcloudToken() });
  return rows[0]?.state == null ? null : String(rows[0].state);
}

/** @param {unknown} error */
const messageOf = (error) => String(/** @type {any} */ (error)?.message ?? error).split('\n')[0].slice(0, 200);

/**
 * Why train N takes no message, or null: say's refusals, which a page that sends as say does gives as they are (#1940).
 * @param {number} train @param {unknown} text @param {(train: number) => Promise<string | null>} stateOf @returns {Promise<string | null>}
 */
export async function refusalOf(train, text, stateOf = journalState) {
  if (!Number.isInteger(train) || train <= 0) return `"${train}" is not a train's issue number`;
  const refused = messageRefusal(text);
  if (refused) return refused;
  let state;
  try {
    state = await stateOf(train);
  } catch (error) {
    return `#${train}'s state could not be read from the journal (${messageOf(error)}), so nothing was put: a message goes only to a running train`;
  }
  return state === 'running' ? null : `#${train} is ${state ? `${state}, not running` : 'not a train the journal knows'}: a message goes only to a running train's conductor`;
}

/**
 * The tick, now, so the station takes the message and rings the doorbell without waiting for cron; its words, or why not.
 * @param {NodeJS.ProcessEnv} env @returns {Promise<string>}
 */
async function kickNow(env) {
  try {
    const dispatch = await import('./dispatch-kick.mjs');
    return dispatch.kick(dispatch.config(env)).text;
  } catch (error) {
    return `no tick kicked (${messageOf(error)}): the dispatcher's next tick takes it`;
  }
}

// Never from a test: `node --test` marks its files' processes, and a tick there would run the real dispatcher.
const noKick = async () => 'no tick kicked from a test';

/**
 * Train N's conductor gets `text` from the operator: one owner-message file in the inbox, which the station appends and
 * rings the doorbell with. The one way a message is sent; #1940's page sends through it.
 * @param {{ train: number, text: string, env?: NodeJS.ProcessEnv, home?: string, box?: Inbox, now?: Date, source?: string,
 *   operator?: Operator, stateOf?: (train: number) => Promise<string | null>, kick?: (env: NodeJS.ProcessEnv) => Promise<string> }} o
 * @returns {Promise<Said>}
 */
export async function say({ train, text: given, env = process.env, home = env.HOME || os.homedir(), box, now = new Date(), source = SOURCE, operator, stateOf = journalState, kick = env.NODE_TEST_CONTEXT ? noKick : kickNow }) {
  const text = typeof given === 'string' ? given.replace(/\r\n/g, '\n') : given;
  const refused = await refusalOf(train, text, stateOf);
  if (refused) return { ok: false, refused };
  let file;
  try {
    const from = operator ?? operatorOf({ home, env });
    const at = now.toISOString();
    const row = { message_id: crypto.randomBytes(6).toString('hex'), train_issue: train, car_issue: null, sender: from.id, sender_login: from.login, text, sent_at: at, recorded_at: at, source };
    file = ownerMessageFile({ repo: repoOf(env), row, producer: 'say.mjs', now, provenance: ownProvenance() });
  } catch (error) {
    return { ok: false, refused: `the message could not be made (${messageOf(error)})` };
  }
  const put = await (box ?? openInbox({ env, home })).put(file);
  if ('error' in put) return { ok: false, refused: `the message was not put in the inbox (${put.error})` };
  const kicked = await kick(env);
  return { ok: true, id: String(file.subject.message), train, file: put.where.endsWith('/') ? `${put.where}${put.name}` : path.join(put.where, put.name), where: put.where, kicked };
}

/** The answer's comment on train N, its link as the host gives it. @param {number} train @param {string} body @param {NodeJS.ProcessEnv} env */
const postComment = (train, body, env) => valueOf(trackerIn(env, { timeout: 60_000 }).comment(train, body)).url;

/** The write store: a message the station has just taken is not in the local copy yet. @param {string} sql @param {Record<string, string>} params */
const writeRead = (sql, params) => query(sql, { from: 'write', token: gcloudToken(), params });

/** @param {unknown} text @param {string} [id] */
const replyRefusal = (text, id) => (id != null && !MESSAGE_ID.test(id) ? `"${id}" is not a message id` : (messageRefusal(text)?.replace(/^the message/, 'the reply') ?? null));

/** @typedef {{ ok: true, id: string, train: number, url: string, file: string, kicked: string } | { ok: false, refused: string }} Replied */

/**
 * The conductor's answer to message `id` (#2271): its comment on train N, then a reply row in the inbox beside the
 * message's own fields as they were, so the owner's words stay the owner's. A secret's shape is refused before either.
 * @param {{ train: number, id: string, text: string, env?: NodeJS.ProcessEnv, box?: Inbox, now?: Date, read?: Parameters<typeof messagesOf>[0]['read'],
 *   post?: (train: number, body: string, env: NodeJS.ProcessEnv) => string, kick?: (env: NodeJS.ProcessEnv) => Promise<string> }} o
 * @returns {Promise<Replied>}
 */
export async function reply({ train, id, text: given, env = process.env, box, now = new Date(), read = writeRead, post = postComment, kick = env.NODE_TEST_CONTEXT ? noKick : kickNow }) {
  const text = typeof given === 'string' ? given.replace(/\r\n/g, '\n') : given;
  const refused = replyRefusal(text, id);
  if (refused) return { ok: false, refused };
  const inbox = box ?? openInbox({ env });
  let message;
  try {
    message = (await messagesOf({ train, id, env, box: inbox, read }))[0];
  } catch (error) {
    return { ok: false, refused: `message ${id} could not be read (${messageOf(error)}), so nothing was posted` };
  }
  if (!message) return { ok: false, refused: `#${train} has no message ${id}: answer a message its doorbell printed` };
  let url;
  try {
    url = post(train, `Answer to message \`${id}\`:\n\n${text}`, env);
  } catch (error) {
    return { ok: false, refused: `the answer was not posted on #${train} (${messageOf(error)}), so nothing was put` };
  }
  let file;
  try {
    const at = now.toISOString();
    const row = { message_id: id, train_issue: train, car_issue: message.car, sender: message.sender, sender_login: message.login, text: message.text, sent_at: message.sent_at, recorded_at: at, source: REPLY, reply_text: text, replied_at: at, reply_url: url };
    file = ownerMessageFile({ repo: repoOf(env), row, producer: 'say.mjs', now, provenance: ownProvenance() });
  } catch (error) {
    return { ok: false, refused: `the answer is posted (${url}), but its reply could not be made (${messageOf(error)})` };
  }
  const put = await inbox.put(file);
  if ('error' in put) return { ok: false, refused: `the answer is posted (${url}), but its reply was not put in the inbox (${put.error})` };
  return { ok: true, id, train, url, file: put.where.endsWith('/') ? `${put.where}${put.name}` : path.join(put.where, put.name), kicked: await kick(env) };
}

/** @typedef {import('./status/health-view.mjs').Finding & { occurrence?: string | null }} Shown */
/** @typedef {{ findings: Shown[], checked: { closed?: Shown[] }[] }} Health */
/** @typedef {{ ok: true, id: string, finding: string, action: string, kicked: string } | { ok: false, refused: string }} Acted */

/** The finding a Close or Reopen is of, as the last health read gave it, or why there is none. @param {string} action @param {string} id @param {Health | null | undefined} health @returns {Shown | string} */
function shownOf(action, id, health) {
  if (!health) return 'health has not been read yet: nothing to close';
  if (action === 'reopen') return health.checked.flatMap((c) => c.closed ?? []).find((x) => x.id === id) ?? 'that finding is not closed in the last health read: read health again';
  return health.findings.find((x) => x.id === id && (x.severity === 'red' || x.severity === 'amber')) ?? 'that finding is not an open red or amber one in the last health read: read health again';
}

/** The finding a request is of, or why it is refused. @param {string} action @param {string} id @param {unknown} reason @param {Health | null | undefined} health @returns {Shown | string} */
function actionable(action, id, reason, health) {
  if (action !== 'close' && action !== 'reopen') return 'the action is close or reopen';
  return reasonRefusal(reason) ?? shownOf(action, id, health);
}

/**
 * A finding_actions row of a new action id; a close's occurrence is the health memory's told at, a reopen's its close's.
 * @param {{ action: string, reason: unknown, shown: Shown, dir: string, from: Operator, install: string, at: string }} o
 */
function actionRow({ action, reason, shown, dir, from, install, at }) {
  const occurrence = action === 'close' ? readJson(path.join(dir, MEMORY_FILE))?.told?.[shown.id]?.at : shown.occurrence;
  const said = typeof reason === 'string' ? reason.trim() : '';
  return { action_id: crypto.randomBytes(6).toString('hex'), action, finding_id: shown.id, signal: shown.signal, severity: shown.severity, occurrence: occurrence ?? null, what: String(shown.what).slice(0, 500), reason: said || null, install, sender: from.id, sender_login: from.login, acted_at: at, recorded_at: at, source: 'factory-center' };
}

/**
 * The page's Close and Reopen of a health finding (#2207): one finding-action file in the inbox for the station to apply, with
 * this installation's stamp and the operator's id; a close's occurrence is the health memory's told at. Never throws.
 * @param {{ action: string, id: string, reason?: unknown, health: Health | null | undefined, dir: string, env?: NodeJS.ProcessEnv, home?: string,
 *   box?: Inbox, now?: Date, operator?: Operator, install?: string, kick?: (env: NodeJS.ProcessEnv) => Promise<string> }} o
 * @returns {Promise<Acted>}
 */
export async function actOnFinding({ action, id, reason, health, dir, env = process.env, home = env.HOME || os.homedir(), box, now = new Date(), operator, install, kick = env.NODE_TEST_CONTEXT ? noKick : kickNow }) {
  const shown = actionable(action, id, reason, health);
  if (typeof shown === 'string') return { ok: false, refused: shown };
  let file;
  try {
    const row = actionRow({ action, reason, shown, dir, from: operator ?? operatorOf({ home, env }), install: install ?? String(repoStamp()), at: now.toISOString() });
    file = findingActionFile({ repo: repoOf(env), row, producer: 'say.mjs', now, provenance: ownProvenance() });
  } catch (error) {
    return { ok: false, refused: `the request could not be made (${messageOf(error)})` };
  }
  const put = await (box ?? openInbox({ env, home })).put(file);
  if ('error' in put) return { ok: false, refused: `the request was not put in the inbox (${put.error})` };
  return { ok: true, id: String(file.subject.action), finding: id, action, kicked: await kick(env) };
}

/** A journal's TIMESTAMP, epoch seconds as text, read as ISO, as the inbox's is. @param {Record<string, any>} r @param {'journal' | 'inbox'} from @returns {Message} */
const messageRow = (r, from) => ({
  id: String(r.message_id),
  train: Number(r.train_issue),
  car: r.car_issue == null ? null : Number(r.car_issue),
  sender: String(r.sender),
  login: r.sender_login == null ? null : String(r.sender_login),
  text: String(r.text),
  sent_at: bqIso(r.sent_at),
  rung_at: bqIso(r.rung_at),
  read_at: bqIso(r.read_at),
  read_run: r.read_run == null ? null : String(r.read_run),
  reply_text: r.reply_text == null ? null : String(r.reply_text),
  replied_at: bqIso(r.replied_at),
  reply_url: r.reply_url == null ? null : String(r.reply_url),
  from,
});

/**
 * This repository's messages in the inbox the station has not taken: on a moving inbox, every one listed; a shared inbox's
 * other repositories' are theirs. @param {Inbox} box @param {string} repo
 */
async function inboxMessages(box, repo) {
  const out = [];
  for (const name of (await box.list()).filter((n) => n.startsWith(`${OWNER_MESSAGE}.`))) {
    try {
      const file = /** @type {any} */ (await box.read(name));
      const row = file?.repo === repo ? file.rows?.owner_messages?.[0] : null;
      if (row && row.read_at == null && row.source !== REPLY) out.push(messageRow(row, 'inbox'));
    } catch {
      // A file not JSON is the station's to reject; status shows what it can read.
    }
  }
  return out;
}

/**
 * Train N's messages, or the one of `id`, or with neither every one of this repository (#2273), newest first: each its
 * owner_messages_latest row, and those still in the inbox as sent alone. #1941's card reads them through this.
 * @param {{ train?: number | null, id?: string | null, env?: NodeJS.ProcessEnv, box?: Inbox, read?: (sql: string, params: Record<string, string>) => Promise<Record<string, any>[]> }} o
 * @returns {Promise<Message[]>}
 */
export async function messagesOf({ train = null, id = null, env = process.env, box, read = (sql, params) => query(sql, { token: readToken(), params }) }) {
  if (id != null && !MESSAGE_ID.test(id)) throw new Error(`"${id}" is not a message id`);
  const where = [ofRepo(), ...(train == null ? [] : [`train_issue = ${Number(train)}`]), ...(id == null ? [] : ['message_id = @id'])].join(' AND ');
  const rows = (await read(`SELECT * FROM \`{{project}}.{{dataset}}.owner_messages_latest\` WHERE ${where}`, id == null ? {} : { id })).map((r) => messageRow(r, 'journal'));
  const known = new Set(rows.map((m) => m.id));
  const waiting = (await inboxMessages(box ?? openInbox({ env }), repoOf(env))).filter((m) => !known.has(m.id) && (train == null || m.train === train) && (id == null || m.id === id));
  return [...rows, ...waiting].sort((a, b) => String(b.sent_at).localeCompare(String(a.sent_at)));
}

/** @param {string | null} iso */
const minute = (iso) => (iso && Number.isFinite(Date.parse(iso)) ? utcMinute(new Date(iso)) : null);

/** A message's line: sent, rung and read, or where it waits. @param {Message} m */
function statusLine(m) {
  const sent = `sent ${minute(m.sent_at) ?? 'at an unknown time'}`;
  const rung = m.from === 'inbox' ? 'in the inbox, not taken by the station yet' : m.rung_at ? `rung ${minute(m.rung_at)}` : 'not rung';
  const read = m.from === 'inbox' ? null : m.read_at ? `read ${minute(m.read_at)}${m.read_run ? ` (the conductor's run of ${m.read_run})` : ''}` : 'not read yet';
  const answered = m.reply_text == null ? null : `answered ${minute(m.replied_at)} (${m.reply_url})`;
  const words = m.text.length > 80 ? `${m.text.slice(0, 79)}…` : m.text;
  return `- ${m.id} to #${m.train} from ${m.sender}${m.login ? ` (${m.login})` : ''}: ${[sent, rung, read, answered].filter(Boolean).join(' · ')}: ${JSON.stringify(words)}`;
}

const OPTIONS = /** @type {const} */ ({ train: { type: 'string' }, status: { type: 'boolean' }, reply: { type: 'string' } });

/**
 * `--status [<id>] [--train <N>]`. @param {number | null} train @param {string[]} positionals
 * @param {{ env?: NodeJS.ProcessEnv, box?: Inbox, read?: Parameters<typeof messagesOf>[0]['read'] }} o
 * @returns {Promise<{ code: number, out?: string, err?: string }>}
 */
async function statusOf(train, positionals, o) {
  if (positionals.length > 1 || (train == null && !positionals.length)) return { code: 2, err: USAGE };
  try {
    const list = await messagesOf({ train, id: positionals[0] ?? null, env: o.env, box: o.box, read: o.read });
    const head = positionals[0] ? `message ${positionals[0]}` : `#${train}'s messages`;
    return { code: 0, out: list.length ? [`${head}, newest first:`, ...list.map(statusLine)].join('\n') : `${head}: none` };
  } catch (error) {
    return { code: 3, err: `say: the messages could not be read (${messageOf(error)})` };
  }
}

/** @param {Replied} r */
const replied = (r) => ('refused' in r ? { code: 1, err: `say: refused: ${r.refused}` } : { code: 0, out: `the answer to message ${r.id} is posted on #${r.train} (${r.url}) and put in the inbox (${r.file}); ${r.kicked}` });

/**
 * @param {string[]} argv
 * @param {Partial<Parameters<typeof say>[0]> & Partial<Pick<Parameters<typeof reply>[0], 'post'>> & { read?: Parameters<typeof messagesOf>[0]['read'] }} [o]
 * @returns {Promise<{ code: number, out?: string, err?: string }>}
 */
export async function run(argv, o = {}) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true });
  } catch (error) {
    return { code: 2, err: `say: ${messageOf(error)}\n${USAGE}` };
  }
  const { values: a, positionals } = parsed;
  if (a.train !== undefined && !WHOLE.test(String(a.train))) return { code: 2, err: `say: --train is a train's issue number, not "${a.train}"\n${USAGE}` };
  const train = a.train === undefined ? null : Number(a.train);
  if (a.status) return statusOf(train, positionals, o);
  if (train == null || !positionals.length) return { code: 2, err: USAGE };
  if (a.reply !== undefined) return replied(await reply({ ...o, train, id: String(a.reply), text: positionals.join(' ') }));
  const r = await say({ ...o, train, text: positionals.join(' ') });
  if ('refused' in r) return { code: 1, err: `say: refused: ${r.refused}` };
  return { code: 0, out: `message ${r.id} to #${r.train}: put in the inbox (${r.file}), sent, not rung yet; ${r.kicked}\nWhen it is rung and read: node ${systemPrefix()}train/say.mjs --status ${r.id}` };
}

if (isMainModule(import.meta.url)) {
  const { code, out, err } = await run(process.argv.slice(2));
  for (const [text, to] of /** @type {const} */ ([[out, process.stdout], [err, process.stderr]])) if (text) to.write(`${text}\n`);
  process.exitCode = code;
}
