import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { setImmediate } from 'node:timers/promises';

import * as core from '../../train/ops/core/messages.mjs';

const PAGE = fs.readFileSync(new URL('../../train/ops/index.html', import.meta.url), 'utf8');
const NOW = Date.parse('2026-12-24T12:00:00.000Z');
const DAY = 86_400_000;
const message = (id, patch = {}) => ({ id, train: 2332, text: `message ${id}`, sent_at: new Date(NOW - 60_000).toISOString(), rung_at: null, read_at: null, ...patch });

function browser(t) {
  const clock = { now: NOW };
  t.mock.method(Date, 'now', () => clock.now);
  const requests = [];
  let drawn;
  const section = PAGE.slice(PAGE.indexOf("// ---------- the owner's message (#1940)"), PAGE.indexOf('let sending = false;'));
  const helpers = ['esc', 'hm'].map((name) => PAGE.match(new RegExp(`^const ${name} = .*`, 'm'))?.[0]);
  assert.ok(section.includes('function askSaid(') && helpers.every(Boolean));
  const ctx = vm.createContext({
    ...core, Date, AbortSignal,
    document: { visibilityState: 'visible', addEventListener() {} },
    store: { told: {} }, save() {}, toast() {}, V: { line: { running: [{ n: 2332 }] } },
    renderLine: () => drawn?.(),
    fetch: (url, init) => new Promise((resolve) => requests.push({ url, init, resolve })),
  });
  vm.runInContext(`${helpers.join('\n')}\n${section}\nthis.page = { askSaid, saidHtml, SAID };`, ctx);
  return {
    page: ctx.page, requests, clock,
    complete: async (index, body) => {
      assert.ok(requests[index], `read ${index + 1} was started`);
      const rendered = new Promise((resolve) => { drawn = resolve; });
      requests[index].resolve({ json: async () => body });
      await rendered;
      drawn = null;
      await setImmediate();
    },
  };
}

// protects: Send's forced receipt read disappearing behind an older in-flight read (unit)
test('[2332-70fd76] forced reads during one in-flight read coalesce into exactly one subsequent read', { timeout: 60_000 }, async (t) => {
  const b = browser(t);
  b.page.askSaid(true);
  b.page.askSaid(true);
  b.page.askSaid(true);
  b.page.askSaid();
  assert.equal(b.requests.length, 1, 'no parallel read');
  await b.complete(0, { messages: [] });
  assert.equal(b.requests.length, 2, 'the read requested by Send starts after the older read finishes');
  const sent = message('sent-while-reading');
  await b.complete(1, { messages: [sent] });
  assert.equal(b.requests.length, 2, 'all forced asks during the first read need only one follow-up');
  assert.equal(b.page.SAID.asking, false);
  assert.match(b.page.saidHtml(2332), /sent-while-reading/);
  b.page.askSaid();
  assert.equal(b.requests.length, 2, 'the ordinary cadence resumes');
});

// protects: a failed earlier read swallowing the successful Send's forced read (unit)
test('[2332-70fd76] a failed in-flight read also releases exactly one pending forced read', { timeout: 60_000 }, async (t) => {
  const b = browser(t);
  b.page.askSaid(true);
  b.page.askSaid(true);
  await b.complete(0, { error: 'temporarily unavailable' });
  assert.equal(b.requests.length, 2);
  await b.complete(1, { messages: [] });
  assert.equal(b.page.SAID.error, null);
  assert.equal(b.requests.length, 2);
});

// protects: a message disappearing between the inbox and journal copy and falling back to five-minute polling (unit)
test('[2332-d70db9] a missing message keeps its last receipt, polls at 20 seconds, and yields to the journal row', { timeout: 60_000 }, async (t) => {
  const b = browser(t);
  const rung = message('in-transit', { rung_at: new Date(NOW - 30_000).toISOString() });
  b.page.askSaid(true);
  await b.complete(0, { messages: [rung] });
  const before = b.page.saidHtml(2332);
  assert.match(before, /st-rung/);
  b.page.askSaid(true);
  await b.complete(1, { messages: [] });
  assert.equal(b.page.saidHtml(2332), before, 'a successful empty read retains the displayed row and receipt');
  assert.equal(core.awaited(b.page.SAID.list), true);
  b.clock.now += 19_999;
  b.page.askSaid();
  assert.equal(b.requests.length, 2);
  b.clock.now += 1;
  b.page.askSaid();
  assert.equal(b.requests.length, 3, 'a missing row keeps the 20-second cadence');
  const read = { ...rung, read_at: new Date(b.clock.now).toISOString() };
  await b.complete(2, { messages: [read] });
  assert.equal(b.page.SAID.list.length, 1, 'the journal replaces the retained row instead of duplicating it');
  assert.equal(b.page.SAID.list[0].read_at, read.read_at);
  assert.match(b.page.saidHtml(2332), /st-read/);
  assert.equal(core.awaited(b.page.SAID.list), false);
  b.clock.now += 20_000;
  b.page.askSaid();
  assert.equal(b.requests.length, 3, 'a read receipt restores the quiet cadence');
});

// protects: retained conversations living forever or being expired by send time instead of their latest answer (unit)
test('[2332-d70db9] retained messages expire by their last word and keep a recent answer to an older message', { timeout: 60_000 }, async (t) => {
  const b = browser(t);
  const old = message('too-old', { sent_at: new Date(NOW - DAY - 1).toISOString() });
  const answered = { ...old, id: 'answered-recently', reply_text: 'Held.', replied_at: new Date(NOW - 1_000).toISOString(), reply_url: null };
  b.page.askSaid(true);
  await b.complete(0, { messages: [old, answered] });
  b.page.askSaid(true);
  await b.complete(1, { messages: [] });
  assert.deepEqual(Array.from(b.page.SAID.list, (m) => m.id), ['answered-recently']);
  assert.match(b.page.saidHtml(2332), /Held\./);
  assert.equal(core.awaited(b.page.SAID.list), true, 'a retained answer also waits for the journal copy to catch up');
  b.clock.now += DAY + 1;
  b.page.askSaid(true);
  await b.complete(2, { messages: [] });
  assert.equal(b.page.SAID.list.length, 0);
  assert.equal(b.page.saidHtml(2332), '');
});
