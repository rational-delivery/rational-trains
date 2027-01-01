#!/usr/bin/env node
// @ts-check
// node rational-trains/train/go-record.mjs --train N --owner <login> --words "<their words>" [--at <ISO time>] [--authority]
//   A session's go on the owner's word in its own chat (#2302): the boxes ticked and the words written in one edit, then a comment.
import { parseArgs } from 'node:util';

import { isMain } from '../lib/main.mjs';
import { issueHere, portsAt, valueOf } from '../lib/code-host/hosts.mjs';
import { wordsHere } from '../lib/code-host/words.mjs';
import { config } from '../lib/config.mjs';
import { hostHere } from './gh-bounded.mjs';
import { chatLine, chatOf, chatsOf, goAgain, withChatGo } from './head-lines.mjs';
import { ownersNow } from './plan-digest.mjs';

/** @typedef {import('./head-lines.mjs').Chat} Chat */
/** @typedef {{ id: string, at?: string, by?: string | null, chat?: Chat & { recorder: string } }} ChatEdit */

export const GO_SECTION = "Before the start: the owner's go";
export const GO_ANCHOR = 'before-the-start-the-owners-go';
export const GO_CHAT = 'go_chat:';
export const AUTHORITY_CHAT = 'authority_chat:';

/** #2302: an edit counts the chat's word only from 10 minutes before the time it names to 2 hours after, so a stale line gives no later go. */
const WINDOW = Object.freeze({ before: 10 * 60_000, after: 2 * 3_600_000 });

/** The go section's link, never the bare issue. @param {string} repo owner/name @param {number} train */
export const goLink = (repo, train) => `${hostHere().web(repo).issue(Number(train))}#${GO_ANCHOR}`;

const oneLine = (/** @type {string} */ s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/**
 * #2302: the approving edit as its grant names it. A chat line in its revision, inside the window, names the owner whose
 * word it was and keeps the edit's author as its recorder; for Authority, only a line that says Authority was included.
 * #2361: only the edit that wrote the line: `before`, the body just before it, must be read and lack that line.
 * @param {{ edit: ChatEdit, body?: string | null, before?: string | null }} e @param {{ authority?: boolean }} [o] @returns {ChatEdit}
 */
export function chatEdit(e, { authority = false } = {}) {
  const chat = chatOf(e.body);
  const lag = Date.parse(String(e.edit.at)) - Date.parse(String(chat?.at));
  if (!chat || !(lag >= -WINDOW.before && lag <= WINDOW.after) || (authority && !chat.authority) || !wrote(e.before, chat)) return e.edit;
  return { ...e.edit, by: chat.owner, chat: { ...chat, recorder: e.edit.by ?? 'unknown' } };
}

/** #2361: a body read before the edit, none of whose chat lines is the one the edit holds. @param {string | null | undefined} before @param {Chat} chat */
const wrote = (before, chat) => typeof before === 'string' && !chatsOf(before).some((had) => chatLine(had) === chatLine(chat));

/** The journal's record of a chat go. @param {ChatEdit['chat']} chat @param {string | null} [digest] */
export const chatValue = (chat, digest = null) =>
  chat ? `by ${chat.owner} at ${chat.at}, recorded by ${chat.recorder}${chat.authority ? ', Authority included' : ''}${digest ? `, plan digest ${digest}` : ''}: "${oneLine(chat.words)}"` : '';

/**
 * #2302: the go the owner gave in this session's chat, recorded where the go is read: the edit that ticks the boxes
 * carries the words, and a comment says who, when and what. Throws before any write on a refusal.
 * @param {{ train: number, owner: string, words: string, at?: string, authority?: boolean, gh?: import('../lib/code-host/hosts.mjs').Runner, repo?: string, tracker?: import('../lib/code-host/port.mjs').IssueTracker, owners?: string[] | null }} o
 */
export function recordGo({ train, owner, words, at = new Date().toISOString(), authority = false, gh, repo = config().repo, tracker = portsAt(hostHere(), repo, { gh }).tracker, owners = ownersNow() }) {
  if (!Number.isInteger(train) || train <= 0) throw new Error('--train: the train is its issue number');
  const { identity, notOwner } = wordsHere();
  const who = identity(owner);
  if (!who) throw new Error(`--owner: "${owner}" is no login`);
  if (!oneLine(words)) throw new Error("--words: the owner's words, quoted, are the record");
  const when = new Date(at);
  if (!Number.isFinite(when.getTime())) throw new Error(`--at: "${at}" is no time`);
  const refused = notOwner(who, owners);
  if (refused) throw new Error(`${refused} is not one of RT_OWNERS (${owners?.join(', ')}): only an owner's word gives the go`);
  const chat = { owner: who, at: when.toISOString(), words: oneLine(words), authority };
  const edit = (/** @type {string} */ body) => valueOf(tracker.editIssue(train, { body }));
  const now = issueHere(tracker, train, ['body']).body;
  const again = goAgain(now);
  if (again) edit(again);
  edit(withChatGo(again ?? now, chat));
  const said = `${chatLine(chat)}\n\nRecorded by a session on the owner's direct instruction in its own conversation (#2302). Authority: ${authority ? 'ticked on these words, which hand over the merges' : 'not ticked on these words, which do not hand over the merges'}.`;
  valueOf(tracker.comment(train, said));
  return [`== #${train}: ${chatLine(chat)}`, `== the go's grant names ${who}; the edit's author is the recorder. The next ingestion records it as ${GO_CHAT}<edit>: ${goLink(repo, train)}`];
}

if (isMain(import.meta.url)) {
  const { values: a } = parseArgs({ options: { train: { type: 'string' }, owner: { type: 'string' }, words: { type: 'string' }, at: { type: 'string' }, authority: { type: 'boolean', default: false } } });
  try {
    for (const l of recordGo({ train: Number(a.train), owner: String(a.owner ?? ''), words: String(a.words ?? ''), at: a.at, authority: a.authority })) console.log(l);
  } catch (error) {
    console.error(`go-record: ${String(/** @type {any} */ (error)?.message ?? error).split('\n')[0]}`);
    process.exitCode = 2;
  }
}
