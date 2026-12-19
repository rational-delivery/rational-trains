// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

import { systemRoot } from '../../lib/system-root.mjs';
import { append, trainStateRow } from '../../quality/journal.mjs';
import { adopt, writeState } from '../../train/ops/core/browser-state.mjs';
import * as core from '../../train/ops/core/messages.mjs';

const { awaited, receipts, toTell } = core;
const ROOT = systemRoot();
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2273-'));
const PRODUCT = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2273-product-'));
const HOME = path.join(DIR, 'home');
const STATE = path.join(HOME, '.rational-trains');
const BOX = path.join(DIR, 'inbox');
const PAGE = fs.readFileSync(path.join(ROOT, 'train', 'ops', 'index.html'), 'utf8');
for (const dir of [STATE, BOX]) fs.mkdirSync(dir, { recursive: true });
Object.assign(process.env, { HOME, DISPATCH_STATE_DIR: STATE, RT_GCP_PROJECT: 'none', RT_INBOX: `folder:${BOX}` });
delete process.env.RT_QUALITY_OFF;

const OP = 'op-1a2b3c4d';
const ago = (/** @type {number} */ minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
const urlOf = (/** @type {number} */ train) => `https://github.com/octo-org/octo-repo/issues/${train}#issuecomment-${train}01`;
const said = (/** @type {number} */ train, /** @type {string} */ id, /** @type {string} */ text, /** @type {string} */ at) => ({ message_id: id, train_issue: train, car_issue: null, sender: OP, sender_login: null, text, sent_at: at, recorded_at: at, source: 'say' });
const read = (/** @type {ReturnType<typeof said>} */ m) => ({ ...m, source: 'doorbell', rung_at: m.sent_at, read_at: m.sent_at, read_run: null });
const answer = (/** @type {ReturnType<typeof said>} */ m, /** @type {string} */ text, /** @type {string} */ at) => ({ ...m, source: 'reply', recorded_at: at, reply_text: text, replied_at: at, reply_url: urlOf(m.train_issue) });
const journal = (/** @type {string} */ table, /** @type {any[]} */ rows) => append(table, rows, { token: 'sqlite' });

/** @type {import('node:child_process').ChildProcess} */
let server;
let AT = '';

before(async () => {
  fs.mkdirSync(path.join(PRODUCT, '.git'));
  for (const part of ['lib', 'quality', 'train', path.join('cloud-reviewer', 'lib'), 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(ROOT, part), path.join(PRODUCT, 'rational-trains', part), { recursive: true });
  const env = { ...process.env, RT_TODO_LIST: '', NODE_TEST_CONTEXT: process.env.NODE_TEST_CONTEXT ?? 'child', PATH: `${path.join(ROOT, 'ci', 'test', 'fixtures', 'no-gh')}${path.delimiter}${process.env.PATH}` };
  server = spawn(process.execPath, [path.join(PRODUCT, 'rational-trains', 'train', 'ops', 'server.mjs'), '--product', PRODUCT, '--port', '0'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  AT = await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`no address in 30 s: ${out}`)), 30_000);
    const heard = (/** @type {Buffer} */ d) => {
      out += d;
      const m = /Factory Center on (http:\/\/127\.0\.0\.1:\d+\/)/.exec(out);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    };
    server.stdout?.on('data', heard);
    server.stderr?.on('data', heard);
    server.on('exit', (code) => reject(new Error(`exited ${code}: ${out}`)));
  });
});

after(async () => {
  if (server && server.exitCode === null && server.signalCode === null) {
    const gone = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await gone;
  }
  fs.rmSync(DIR, { recursive: true, force: true });
  fs.rmSync(PRODUCT, { recursive: true, force: true });
});

/** A browser's storage, kept across the page's loads. */
const storage = () => {
  const m = new Map();
  return { getItem: (/** @type {string} */ k) => m.get(k) ?? null, setItem: (/** @type {string} */ k, /** @type {string} */ v) => void m.set(k, String(v)), removeItem: (/** @type {string} */ k) => void m.delete(k) };
};

/**
 * One load of the page's message section against the server, in a fresh context: its store adopted from the browser's storage, as
 * the page's own start does; `now` pins the day its receipts are read in. @param {ReturnType<typeof storage>} LS @param {number} [now]
 */
function load(LS, now) {
  const helpers = ['esc', 'hm'].map((name) => PAGE.match(new RegExp(`^const ${name} = .*`, 'm'))?.[0] ?? '');
  const section = PAGE.slice(PAGE.indexOf("// ---------- the owner's message (#1940)"), PAGE.indexOf('let sending = false;'));
  assert.ok(section.includes('function askSaid(') && helpers.every(Boolean), "the page's message section and its helpers are found");
  const store = adopt({}, LS, 'k', { told: {} });
  const toasts = /** @type {string[]} */ ([]);
  /** @type {(() => void)[]} */
  const drawn = [];
  const ctx = vm.createContext({
    ...core, receipts: (/** @type {any[]} */ list) => receipts(list, now), AbortSignal, Date,
    fetch: (/** @type {string} */ u, /** @type {RequestInit} */ init) => fetch(new URL(u, AT), init),
    document: { visibilityState: 'visible', addEventListener: () => {} },
    store, save: () => writeState(LS, 'k', store),
    toast: (/** @type {string} */ text) => toasts.push(text),
    V: { line: { running: [] } },
    renderLine: () => drawn.shift()?.(),
  });
  vm.runInContext(`${helpers.join('\n')}\n${section}\nthis.page = { askSaid, saidHtml, SAID };`, ctx);
  const page = ctx.page;
  const poll = () => new Promise((resolve) => {
    drawn.push(() => resolve(undefined));
    page.askSaid(true);
  });
  return { page, toasts, poll };
}

const text = (/** @type {string} */ html) => html.replace(/<[^>]*>/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();

// protects: an answer read as one more "read", or a message with no answer that reads otherwise than sent, rung or read
test('[2273-4c54f7] the receipts read answered with the reply\'s text, time and link; a message with no reply reads sent, rung or read as before', () => {
  const now = Date.parse('2026-12-17T12:00:00.000Z');
  const m = (/** @type {string} */ id, /** @type {(string | null)[]} */ [sent, rung = null, readAt = null], /** @type {(string | null)[]} */ [reply = null, at = null] = []) => ({ id, train: 7301, text: `text ${id}`, sent_at: sent, rung_at: rung, read_at: readAt, reply_text: reply, replied_at: at, reply_url: reply ? urlOf(7301) : null });
  const list = [
    m('d', ['2026-12-17T11:00:00.000Z', '2026-12-17T11:01:00.000Z', '2026-12-17T11:02:00.000Z'], ['On it.', '2026-12-17T11:30:00.000Z']),
    m('c', ['2026-12-17T10:00:00.000Z']),
    m('b', ['2026-12-17T09:00:00.000Z', '2026-12-17T09:01:00.000Z']),
    m('a', ['2026-12-17T08:00:00.000Z', '2026-12-17T08:01:00.000Z', '2026-12-17T08:20:00.000Z']),
    m('old', ['2026-12-16T02:00:00.000Z', '2026-12-16T02:01:00.000Z', '2026-12-16T02:05:00.000Z'], ['Done, released.', '2026-12-17T09:00:00.000Z']),
    m('gone', ['2026-12-16T02:00:00.000Z', '2026-12-16T02:01:00.000Z', '2026-12-16T02:05:00.000Z'], ['Too late.', '2026-12-16T03:00:00.000Z']),
  ];
  assert.deepEqual(receipts(list, now).map((r) => [r.id, r.state, r.at, r.reply?.text ?? null, r.reply?.url ?? null]), [
    ['d', 'answered', '2026-12-17T11:30:00.000Z', 'On it.', urlOf(7301)],
    ['c', 'sent', '2026-12-17T10:00:00.000Z', null, null],
    ['b', 'rung', '2026-12-17T09:01:00.000Z', null, null],
    ['a', 'read', '2026-12-17T08:20:00.000Z', null, null],
    ['old', 'answered', '2026-12-17T09:00:00.000Z', 'Done, released.', urlOf(7301)],
  ], 'an answer within the day keeps its message sent 34 hours before; one older than the day goes with it');
  const plain = list.slice(1, 4).map(({ reply_text: _t, replied_at: _a, reply_url: _u, ...rest }) => rest);
  assert.deepEqual(receipts(plain, now).map((r) => [r.id, r.state, r.reply]), [['c', 'sent', null], ['b', 'rung', null], ['a', 'read', null]], "an older conductor's rows, without the reply's columns");
  assert.deepEqual([awaited([list[0]], now), awaited(list.slice(0, 2), now)], [false, true], 'an answer is no receipt to wait for');
  assert.equal(core.replyLink('javascript:alert(1)'), null, 'only a web address is linked');
});

// protects: a reply drawn as the owner's own words, without its link, or a notice raised on every poll
test('[2273-5ed1a2] the card draws the reply under its message, marked as the conductor\'s with its comment link, and a new reply raises a notice once', () => {
  const now = Date.parse('2026-12-17T12:00:00.000Z');
  const list = [{ id: 'e1f2a3b4c5d6', train: 7301, text: 'Hold the release.', sent_at: '2026-12-17T11:00:00.000Z', rung_at: null, read_at: '2026-12-17T11:02:00.000Z', reply_text: 'Held: waiting for the smoke.', replied_at: '2026-12-17T11:10:00.000Z', reply_url: urlOf(7301) }];
  const first = toTell(list, {}, now);
  assert.deepEqual(first.tell.map((m) => m.id), ['e1f2a3b4c5d6']);
  assert.deepEqual(toTell(list, first.told, now).tell, [], 'told once');
  assert.deepEqual(toTell(list, first.told, now + 3 * 86_400_000).told, {}, 'what the browser keeps of it goes after two days');
  const later = [{ ...list[0], reply_text: 'Green now: released.', replied_at: '2026-12-17T11:40:00.000Z' }];
  assert.deepEqual(toTell(later, first.told, now).tell.map((m) => m.reply?.text), ['Green now: released.'], 'a later answer to the same message is told again');

  const { page } = load(storage(), now);
  Object.assign(page.SAID, { list, at: now });
  const html = page.saidHtml(7301);
  assert.match(html, /<div class="msg"[^>]*><span class="tag st-answered"[^>]*>answered [^<]*<\/span><span class="txt"[^>]*>Hold the release\.<\/span>[\s\S]*?<\/div><div class="reply"[^>]*><span class="tag st-conductor"[^>]*>conductor [^<]*<\/span><span class="txt"[^>]*>Held: waiting for the smoke\.<\/span><a href="https:\/\/github\.com\/octo-org\/octo-repo\/issues\/7301#issuecomment-730101"/);
  assert.equal(page.saidHtml(7302), '', "another train's card shows nothing of it");
  assert.match(PAGE, /\$\{saidHtml\(t\.n\)\}/, 'every train card draws its conversations, running, arrived or closed');
  assert.match(PAGE, /const hiddenClosed = closed\.filter\(\(t\) => !talked\.has\(t\.n\)\)\.slice\(more\.arrived\);/, 'a closed train with a conversation of the last day is never folded away, and "Show earlier" counts only the others');
});

// protects: an answer's toast pushed out unseen by a fourth toast, though it was kept as told
test('[2273-5ed1a2] an answer\'s toast stays until dismissed: newer toasts push out passing ones only', () => {
  const source = PAGE.slice(PAGE.indexOf('function toast('), PAGE.indexOf('/** What a person asked for'));
  const children = /** @type {any[]} */ ([]);
  const box = { children, appendChild: (/** @type {any} */ el) => void children.push(el), firstElementChild: null };
  const element = () => {
    const el = { className: '', innerHTML: '', querySelector: () => ({}), classList: { contains: (/** @type {string} */ c) => el.className.split(' ').includes(c), add() {}, remove() {} }, remove: () => void children.splice(children.indexOf(el), 1) };
    return el;
  };
  const toast = vm.runInNewContext(`${source}\ntoast`, { $: () => box, document: { createElement: element }, requestAnimationFrame: () => {}, setTimeout: () => {} });
  for (const n of [1, 2, 3, 4]) toast(`answer ${n}`, { ms: 0 });
  toast('refreshed');
  assert.deepEqual(children.map((t) => t.innerHTML.split('<')[0]), ['answer 1', 'answer 2', 'answer 3', 'answer 4']);
});

// protects: an answer lost because its train arrived or closed before the page asked again, or a notice raised twice or again after a reload
test('[2273-8b7b45] a reply that lands, then its train arrives or closes before the next poll: it stays under its message and raises its notice once, also after a reload', async () => {
  const older = said(7311, 'a1b2c3d4e5f6', 'Is the gate green?', ago(30 * 60));
  const recent = said(7311, 'b1c2d3e4f5a6', 'Pause after the current car.', ago(60));
  const closing = said(7312, 'c1d2e3f4a5b6', 'Close it today.', ago(120));
  const quiet = said(7313, 'd1e2f3a4b5c6', 'Nothing to say back.', ago(90));
  await journal('trains', [trainStateRow({ train: 7311, state: 'running', source: 'test' }), trainStateRow({ train: 7312, state: 'running', source: 'test' }), trainStateRow({ train: 7313, state: 'running', source: 'test' })]);
  await journal('owner_messages', [older, read(older), recent, read(recent), closing, read(closing), quiet, read(quiet)]);

  const LS = storage();
  const before = load(LS);
  await before.poll();
  assert.deepEqual(receipts(before.page.SAID.list).map((m) => [m.id, m.state]).sort(), [['b1c2d3e4f5a6', 'read'], ['c1d2e3f4a5b6', 'read'], ['d1e2f3a4b5c6', 'read']], 'the message sent 30 hours ago is out of the day, as before');
  assert.deepEqual(before.toasts, []);

  await journal('owner_messages', [answer(older, 'Green since noon.', ago(5)), answer(recent, 'Paused.', ago(4)), answer(closing, 'Closed.', ago(3))]);
  await journal('trains', [trainStateRow({ train: 7311, state: 'arrived', source: 'test' }), trainStateRow({ train: 7312, state: 'closed', source: 'test' }), trainStateRow({ train: 7313, state: 'arrived', source: 'test' })]);
  await before.poll();
  assert.equal(text(before.page.saidHtml(7311)).replace(/\d\d:\d\d/g, 'HH:MM'), 'answered HH:MM Pause after the current car. b1c2d3e4f5a6 conductor HH:MM Paused. comment answered HH:MM Is the gate green? a1b2c3d4e5f6 conductor HH:MM Green since noon. comment', 'the arrived train keeps both, the older message brought back by its answer');
  assert.match(text(before.page.saidHtml(7312)), /Close it today\. c1d2e3f4a5b6 conductor \d\d:\d\d Closed\./, 'the closed train too');
  assert.match(text(before.page.saidHtml(7313)), /^read \d\d:\d\d Nothing to say back\. d1e2f3a4b5c6$/, 'a message with no answer reads read, as before');
  assert.equal(before.toasts.length, 3, before.toasts.join('\n'));
  assert.ok(before.toasts.some((t) => t.includes("#7311's conductor answered your message: Paused.") && t.includes(`href="${urlOf(7311)}"`)), before.toasts.join('\n'));
  await before.poll();
  assert.equal(before.toasts.length, 3, 'the next poll raises none again');

  const reloaded = load(LS);
  await reloaded.poll();
  assert.match(text(reloaded.page.saidHtml(7311)), /Green since noon\./, 'after a reload the answer is still under its message');
  assert.deepEqual(reloaded.toasts, [], 'and its notice is not raised again');
  assert.equal((await (await fetch(`${AT}messages.json?recent`)).json()).messages.length, 4, 'the server finds them itself, whatever the browser remembers');
});
