// Imported first: the made-up names and this file's own HOME, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadSqlite, openDatabase } from '../../lib/sqlite.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { insertRows, readyJournal } from '../../quality/sqlite-journal.mjs';

const ROOT = systemRoot();
const SERVER = path.join(ROOT, 'train', 'status', 'mcp-server.mjs');
const OWNER = REPO.split('/')[0];
const STATE = path.join(/** @type {string} */ (process.env.HOME), '.rational-trains', 'deployments', 'pulled');
const tmp = (/** @type {string} */ name) => fs.mkdtempSync(path.join(os.tmpdir(), `status-1336-${name}-`));

function product() {
  const dir = tmp('pulled');
  fs.mkdirSync(path.join(dir, '.git'));
  for (const part of ['lib', 'quality', 'train', path.join('cloud-reviewer', 'lib'), 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(ROOT, part), path.join(dir, 'rational-trains', part), { recursive: true });
  fs.writeFileSync(path.join(dir, 'rational-trains.env'), `RT_DEPLOYMENT=pulled\nRT_GCP_PROJECT=example-project\nRT_REPO_OWNER=${OWNER}\nRT_REPO_NAME=pulled\n`);
  return dir;
}

/** One tool call over stdio. @param {string} dir @param {Record<string, string | undefined>} env */
function costs(dir, env) {
  const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'cost_per_car', arguments: { train: 9600 } } };
  const r = spawnSync(process.execPath, [SERVER, '--product', dir], { input: `${JSON.stringify(call)}\n`, env, cwd: os.tmpdir(), encoding: 'utf8' });
  const reply = JSON.parse(r.stdout.split('\n').filter(Boolean)[0]);
  return reply.result;
}

// protects: an answer from the pulled local copy that hides how old it is, or a stale one read at all (#1336, #1486)
test("#1336 a journal answer from the local copy names its synced_at: fresh at 4 minutes, read from BigQuery at 26, past a 15-minute pull's 25-minute limit (#2261)", { timeout: 60_000 }, () => {
  const pulled = product();
  // A copy the server did not take would read BigQuery: gcloud signed in nowhere refuses it a token.
  const env = { ...process.env, CLOUDSDK_CONFIG: tmp('no-gcloud') };
  for (const k of ['RT_GCP_PROJECT', 'RT_REPO_OWNER', 'RT_REPO_NAME']) delete env[k];
  const probe = 'const j = await import(process.argv[1]); const s = await import(process.argv[2]); console.log(JSON.stringify([j.pullSource(), s.journalFile(), s.pulledTables()]));';
  const q = (/** @type {string} */ f) => path.join(pulled, 'rational-trains', 'quality', f);
  const seen = spawnSync(process.execPath, ['--input-type=module', '-e', probe, q('journal.mjs'), q('sqlite-schema.mjs')], { cwd: pulled, env, encoding: 'utf8' });
  assert.equal(seen.status, 0, seen.stderr);
  const [source, file, tables] = JSON.parse(seen.stdout.trim().split('\n').at(-1));
  assert.equal(path.dirname(file), STATE);
  const db = readyJournal(openDatabase(file));
  insertRows('cars', [{ pr: 9612, recorded_at: '2026-11-20T09:00:00Z', source: 'fixture', car_issue: 9611, train_issue: 9600, state: 'MERGED', repo: `${OWNER}/pulled` }], { idOf: () => '1', db });
  db.close();
  const ago = (/** @type {number} */ m) => new Date(Date.now() - m * 60_000).toISOString();
  const syncAll = (/** @type {(t: string) => string} */ at) => {
    const own = new (loadSqlite().DatabaseSync)(file);
    for (const t of tables) own.prepare('INSERT OR REPLACE INTO _synced (tbl, source, bootstrapped_at, synced_at, watermark, rows) VALUES (?, ?, ?, ?, ?, 0)').run(t, source, ago(60), at(t), ago(60));
    own.close();
  };
  syncAll(() => ago(4));
  const fresh = costs(pulled, env).structuredContent;
  assert.deepEqual([fresh.journal.store, typeof fresh.journal.synced_at, fresh.journal.stale, fresh.journal.why, fresh.cars.map((/** @type {any} */ c) => c.car)], ['sqlite', 'string', false, null, [9611]]);
  syncAll((t) => (t === 'cars' ? ago(26) : ago(1)));
  const stale = costs(pulled, env);
  assert.equal(stale.isError, true, 'the oldest table speaks for the copy: BigQuery is asked, and gcloud has no token for it');
  assert.match(JSON.stringify(stale.content), /gcloud/);
});
