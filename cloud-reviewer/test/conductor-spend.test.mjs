import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { conductorsDir } from '../../lib/files.mjs';
import { entryPrice, usageEntry } from '../../quality/sessions.mjs';
import { localFacts } from '../../train/status/local-facts.mjs';
import { conductorPlaces, loadSpend, projectOf, readTrain, saveSpend } from '../../train/watch/train-cost.mjs';

const line = (/** @type {Record<string, any>} */ o) => `${JSON.stringify(o)}\n`;
const start = (/** @type {number} */ n) => line({ type: 'user', message: { content: `стартуй #${n}` } });
const reply = (/** @type {string} */ id, /** @type {number} */ out) => line({ type: 'assistant', requestId: id, message: { id, model: 'claude-opus-5-5', usage: { input_tokens: 100, output_tokens: out } } });
const priced = (/** @type {string} */ id, /** @type {number} */ out) => /** @type {number} */ (entryPrice(/** @type {any} */ (usageEntry(JSON.parse(reply(id, out))))));

function world() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'conductor-spend-1376-'));
  const projects = path.join(home, '.claude', 'projects');
  const env = { HOME: home, DISPATCH_CHECKOUT: path.join(home, 'product') };
  const transcript = (/** @type {string | null} */ deployment, /** @type {string} */ name, /** @type {string} */ text) => {
    const dir = path.join(projects, projectOf(path.join(conductorsDir(home, deployment), '900')));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
    return path.join(dir, name);
  };
  return { home, projects, env, transcript, cacheFile: path.join(home, 'spend.json'), places: conductorPlaces(900, { env, deployment: 'mine' }) };
}

// protects: another deployment's train of the same number publishing its spend here (#1376 C15)
test('#1376 only this deployment\'s conductor folders are read', async () => {
  const w = world();
  w.transcript('mine', 'a.jsonl', start(900) + reply('m1', 10));
  w.transcript('other', 'b.jsonl', start(900) + reply('o1', 500));
  const { t } = await readTrain({ heads: {}, trains: {} }, 900, { projects: w.projects, places: w.places });
  assert.deepEqual([t?.tot.req, t?.tot.out, t?.files.length], [1, 10, 1]);
  assert.ok(w.places.includes(path.join(w.home, 'product')), 'the primary checkout, where an untrusted account\'s conductor starts');
});

// protects: a restarted conductor's new transcript dropped, or its old one's spend lost (#1376 C14)
test('#1376 transcripts A then B of one train: the spend holds both', async () => {
  const w = world();
  w.transcript('mine', 'a.jsonl', start(900) + reply('a1', 10));
  const tick = async () => {
    const cache = loadSpend(w.cacheFile);
    const { t } = await readTrain(cache, 900, { projects: w.projects, places: w.places });
    saveSpend(w.cacheFile, cache, [900]);
    return /** @type {any} */ (t);
  };
  assert.equal((await tick()).tot.req, 1);
  w.transcript('mine', 'b.jsonl', start(900) + reply('a1', 10) + reply('b1', 20));
  const both = await tick();
  assert.deepEqual([both.tot.req, both.tot.out, both.files.length], [2, 30, 2], 'a request copied into B is counted once');
});

// protects: a cached usd kept after the rates file changed (#1376 C16)
test('#1376 a rates change between two loads recomputes the totals', async () => {
  const w = world();
  w.transcript('mine', 'a.jsonl', start(900) + reply('r1', 40));
  const cache = loadSpend(w.cacheFile);
  await readTrain(cache, 900, { projects: w.projects, places: w.places });
  saveSpend(w.cacheFile, cache, [900]);
  const saved = JSON.parse(fs.readFileSync(w.cacheFile, 'utf8'));
  fs.writeFileSync(w.cacheFile, JSON.stringify({ ...saved, trains: { 900: { ...saved.trains[900], tot: { ...saved.trains[900].tot, usd: 99 } } } }));
  assert.equal(loadSpend(w.cacheFile).trains[900].tot.usd, 99, 'the same rates keep the cache');
  fs.writeFileSync(w.cacheFile, JSON.stringify({ ...saved, rates: 'other rates', trains: { 900: { ...saved.trains[900], tot: { ...saved.trains[900].tot, usd: 99 } } } }));
  const again = loadSpend(w.cacheFile);
  const { t } = await readTrain(again, 900, { projects: w.projects, places: w.places });
  assert.deepEqual([t?.tot.req, t?.tot.usd], [1, priced('r1', 40)]);
});

// protects: [2863-58a973] a train on the second account shown at no cost, or two accounts read as one (integration)
test('[2863-58a973] the live cost and the conductor\'s spend read every account, and say accounts they cannot read', async (t) => {
  const w = world();
  t.after(() => fs.rmSync(w.home, { recursive: true, force: true }));
  const env = { ...w.env, RT_CLAUDE_ACCOUNTS: 'main=~/.claude,second=~/.claude-second' };
  fs.mkdirSync(w.projects, { recursive: true });
  const dir = path.join(w.home, '.claude-second', 'projects', projectOf(path.join(conductorsDir(w.home, 'mine'), '900')));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'b.jsonl'), start(900) + reply('b1', 20));
  const live = async () => (await readTrain({ heads: {}, trains: {} }, 900, { env, places: w.places })).t;
  assert.deepEqual([(await live())?.tot.req, (await live())?.tot.out], [1, 20]);
  w.transcript('mine', 'a.jsonl', start(900) + reply('a1', 10));
  assert.deepEqual([(await live())?.tot.req, (await live())?.tot.out], [2, 30]);

  const lanes = path.join(dir, 'b', 'subagents');
  fs.mkdirSync(lanes, { recursive: true });
  fs.writeFileSync(path.join(lanes, 'agent-x.jsonl'), reply('x1', 5));
  fs.linkSync(path.join(dir, 'b.jsonl'), path.join(w.projects, path.basename(dir), 'b.jsonl'));
  assert.deepEqual([(await live())?.tot.req, (await live())?.tot.out], [3, 35], "a conductor's transcript linked without its lanes hides none of them");

  const facts = async (/** @type {NodeJS.ProcessEnv} */ e) => (await localFacts({ trains: [900], dir: w.home, deployment: 'mine', env: { ...e, DISPATCH_TMUX: path.join(w.home, 'no-tmux') }, cacheFile: w.cacheFile })).conductors[0];
  const spend = await facts(env);
  assert.deepEqual([spend.spend?.requests, spend.spend?.tokens.output, spend.spend_why], [3, 35, null]);
  const unread = await facts({ ...env, RT_CLAUDE_ACCOUNTS: 'not a list' });
  assert.equal(unread.spend, null);
  assert.match(String(unread.spend_why), /^RT_CLAUDE_ACCOUNTS could not be read: /);
});
