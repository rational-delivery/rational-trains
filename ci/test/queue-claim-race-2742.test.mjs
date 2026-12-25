import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { folderTransport, inbox, newestResult } from '../../lib/inbox.mjs';
import { carResult } from '../../train/car-result.mjs';
import { checkHandOver, storesOf } from '../../train/queue-hand-over.mjs';

const HEAD = 'a'.repeat(40);

async function racingInbox(t, disappear = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claim-race-2742-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const transport = folderTransport(dir);
  const box = inbox(transport);
  const file = (status, at) => carResult({ car: 9, pr: 9, head: HEAD, status, block: status === 'blocked' ? 'locked test contested' : null, repo: REPO, now: new Date(at) });
  const ready = await box.put(file('ready', '2026-12-24T10:00:00Z'));
  const blocked = await box.put(file('blocked', '2026-12-24T11:00:00Z'));
  assert.ok(ready.ok && blocked.ok, 'both valid handovers were put');
  let claimed = false;
  const read = transport.read;
  const raced = inbox({
    ...transport,
    async read(name) {
      if (name === blocked.name && !claimed) {
        claimed = true;
        if (disappear) fs.rmSync(path.join(dir, name));
        else assert.equal(await transport.claim(name), true);
      }
      return read(name);
    },
  });
  return { box: raced, claimed: () => claimed };
}

// protects: [2742-5d09bd] a newer blocked handover claimed during the read being hidden behind an older ready one (integration)
test('[2742-5d09bd] the queue refuses a blocked handover claimed after the processed folder was listed', async (t) => {
  const race = await racingInbox(t);
  const env = { RT_QUALITY_OFF: '', RT_REPO_OWNER: REPO.split('/')[0], RT_REPO_NAME: REPO.split('/')[1] };
  const stores = storesOf({ car: 9, pr: 9, env, open: () => race.box, token: () => 'fixture', queryImpl: async () => [] });
  await assert.rejects(checkHandOver({
    car: 9, pr: 9, target: 'train/0.5.x', head: HEAD, files: [], env, stores,
    sh: () => `${HEAD}\n`, log: () => {},
  }), (error) => error.step === 'start' && /blocked: locked test contested/.test(error.message));
  assert.equal(race.claimed(), true, 'the race must occur during the file read');
});

test('[2742-5d09bd] a listed result gone from both folders throws instead of returning an older ready', async (t) => {
  const race = await racingInbox(t, true);
  await assert.rejects(newestResult({ box: race.box, kind: 'car-result', match: (file) => file.subject.head === HEAD }));
  assert.equal(race.claimed(), true);
});
