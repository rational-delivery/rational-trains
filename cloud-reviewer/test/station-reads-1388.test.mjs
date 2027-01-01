import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { conductorsDir, stateDir } from '../../lib/files.mjs';
import { readRoad } from '../../train/ingest.mjs';
import { conductorPlaces, projectOf, readTrain } from '../../train/watch/train-cost.mjs';
import { restTrains } from '../../ci/test/fixtures/rest-trains.mjs';
import { carsAsked, carsSaid } from '../../ci/test/fixtures/issue-gh.mjs';

const line = (/** @type {Record<string, any>} */ o) => `${JSON.stringify(o)}\n`;
const said = (/** @type {string} */ text) => line({ type: 'user', message: { content: text } });
const reply = (/** @type {string} */ id) => line({ type: 'assistant', requestId: id, message: { id, model: 'claude-opus-5-5', usage: { input_tokens: 100, output_tokens: 10 } } });

// protects: a transcript counted for the wrong train, or one that has said nothing yet never read again (#1265)
test("readTrain: a transcript is the train's when its first said message starts it; one silent so far is read again", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'station-reads-1388-'));
  const projects = path.join(home, '.claude', 'projects');
  const env = { HOME: home, DISPATCH_CHECKOUT: path.join(home, 'product') };
  const dir = path.join(projects, projectOf(path.join(conductorsDir(home, 'mine'), '900')));
  fs.mkdirSync(path.join(dir, 'unreadable.jsonl'), { recursive: true });
  const put = (/** @type {string} */ name, /** @type {string} */ text) => fs.writeFileSync(path.join(dir, name), text);
  put('mine.jsonl', said('стартуй #900') + reply('a1'));
  put('other.jsonl', said('стартуй #901') + reply('b1'));
  put('chat.jsonl', said('how is the train?') + said('стартуй #900') + reply('c1'));
  put('long.jsonl', Array.from({ length: 41 }, (_, i) => reply(`l${i}`)).join('') + said('стартуй #900'));
  put('silent.jsonl', '');
  const cache = { heads: {}, trains: {} };
  const read = async () => (await readTrain(cache, 900, { projects, places: conductorPlaces(900, { env, deployment: 'mine' }) })).t;
  const first = await read();
  assert.deepEqual(first?.files.map((f) => path.basename(f)), ['mine.jsonl']);
  assert.equal(first?.tot.req, 1);
  assert.deepEqual(Object.keys(cache.heads).map((f) => [path.basename(f), cache.heads[f]]).sort(), [['chat.jsonl', 0], ['long.jsonl', 0], ['mine.jsonl', 900], ['other.jsonl', 901]], 'a silent or unreadable transcript keeps no head');
  put('silent.jsonl', said('стартуй #900') + reply('s1'));
  const second = await read();
  assert.deepEqual([second?.files.map((f) => path.basename(f)).sort(), second?.tot.req], [['mine.jsonl', 'silent.jsonl'], 2]);
  fs.rmSync(home, { recursive: true, force: true });
});

const roadGh = () => (/** @type {string[]} */ args) => {
  const q = args.find((a) => a.startsWith('query=')) ?? '';
  if (carsAsked(q)) return carsSaid([]);
  // #2216: readAll over REST.
  return restTrains({ board: [{ number: 900, title: 'Autopilot train: #900', body: '**Kind:** standard\n**Version:** 0.9.0.\n**State:** running.\n', state: 'OPEN', projectItems: { nodes: [] }, subIssues: { nodes: [] } }] })(args) ?? '{}';
};

/** @param {unknown} snapshot undefined: no snapshot file */
async function askedWith(snapshot) {
  const file = path.join(stateDir(), 'snapshot.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (snapshot === undefined) fs.rmSync(file, { force: true });
  else fs.writeFileSync(file, JSON.stringify(snapshot));
  /** @type {number[][]} */
  const asked = [];
  await readRoad({
    gh: roadGh(),
    board: 'PVT_test',
    token: () => 't',
    trainImpl: () => /** @type {any} */ ({ cars: [], subIssues: [], roster: [] }),
    closeOutsImpl: () => new Map(),
    commentsImpl: () => [],
    mainImpl: () => assert.fail('down'),
    diffsImpl: (prs) => (asked.push(prs), new Map()),
  });
  return asked;
}

// protects: a riding train's car PRs, which only the snapshot names, never read for their diffs (#1266)
test("readRoad: a riding train's car PRs as the last snapshot names them; a PR that is no number is none", async () => {
  const cars = [{ pr: 1901 }, { pr: '1902' }, { pr: 0 }, { pr: 'x' }, {}, null];
  assert.deepEqual(await askedWith({ status: { trains: [{ train: 900, cars }, { train: 800, cars: [{ pr: 1801 }] }, { train: 901 }] } }), [[1901, 1902]]);
  assert.deepEqual(await askedWith({ status: { trains: [{ train: 900, cars: 'none' }] } }), []);
  assert.deepEqual(await askedWith({ status: { trains: 'none' } }), []);
  assert.deepEqual(await askedWith(undefined), [], 'no snapshot yet: no PR to read');
});
