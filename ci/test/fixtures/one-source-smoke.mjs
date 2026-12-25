// @ts-check
// #1601: the stand-ins of One Source's smoke that no earlier smoke gives.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { FAKE } from '../../../lib/test-names.mjs';
import { stateDir } from '../../../lib/files.mjs';
import { compareReleases, RELEASE_TAG } from '../../../lib/release.mjs';
import { openDatabase } from '../../../lib/sqlite.mjs';
import { systemRoot } from '../../../lib/system-root.mjs';
import { planRoster } from '../../../quality/project-fields.mjs';
import { query, readyJournal, stored } from '../../../quality/sqlite-journal.mjs';
import { registerBigQueryFunctions } from '../../../quality/sqlite-functions.mjs';
import { ensureTables, SCHEMA_DIR, tableSchema } from '../../../quality/sqlite-schema.mjs';
import { ensureViews, twins } from '../../../quality/sqlite-views.mjs';
import { onceEach } from '../../../train/ingest.mjs';
import { gcsStore, localStore } from '../../../train/lease.mjs';
import { startFakeGcs } from '../../../cloud-reviewer/test/fake-gcs.mjs';
import { restTrains } from './rest-trains.mjs';

/** @typedef {{ id: string, at: string, by: string, body: string }} Edit */

/** @param {{ train: number, cars: number[], bodies: Record<number, string>, edits: Edit[] }} o its edits newest first, its cars never edited */
export function host({ train, cars, bodies, edits }) {
  const body = edits[0].body;
  const born = edits.at(-1)?.at;
  const repository = (/** @type {any} */ r) => JSON.stringify({ data: { repository: r } });
  const gh = (/** @type {string[]} */ args) => {
    const q = args.find((a) => a.startsWith('query=')) ?? '';
    const asked = [...q.matchAll(/\bi(\d+): issue\(/g)].map((m) => Number(m[1]));
    if (asked.length) return repository(Object.fromEntries(asked.map((n) => [`i${n}`, { createdAt: born, lastEditedAt: null, body: bodies[n] ?? '', userContentEdits: { nodes: [] } }])));
    if (q.includes('userContentEdits')) {
      const first = Number(/first: (\d+)/.exec(q)?.[1]);
      const from = Number(/after: "(\d+)"/.exec(q)?.[1] ?? 0);
      const nodes = edits.slice(from, from + first).map((e) => ({ id: e.id, editedAt: e.at, editor: { login: e.by }, diff: e.body }));
      return repository({ issue: { createdAt: born, author: { login: 'owner' }, body, userContentEdits: { pageInfo: { hasNextPage: from + first < edits.length, endCursor: String(from + first) }, nodes } } });
    }
    if (/issue\(number: \d+\) \{ subIssues/.test(q)) return repository({ issue: { subIssues: { nodes: cars.map((n) => ({ number: n, state: 'OPEN', body: bodies[n] ?? '' })) } } });
    // #2216, #2311: readAll's reads; the train is open, so its title finds it where the journal keeps no row of it.
    const issue = { number: train, title: `Autopilot train: #${train}`, body, state: 'OPEN', projectItems: { nodes: [] }, subIssues: { nodes: [] } };
    return restTrains({ board: [issue], open: [issue] })(args) ?? '{}';
  };
  return { gh: onceEach(/** @type {any} */ (gh)), issue: { body, roster: planRoster(body), cars, subIssues: cars.map((n) => ({ number: n, title: null, open: true })) } };
}

/** @type {[string, () => Promise<{ store: import('../../../train/lease.mjs').Store, done: () => void }>][]} */
export const LEASE_STORES = [
  ['Cloud Storage', async () => {
    const fake = await startFakeGcs({ bucket: `${FAKE.project}-train-locks` });
    return { store: gcsStore({ bucket: `${FAKE.project}-train-locks`, base: fake.url }), done: () => fake.close() };
  }],
  ['leases.db', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1601-leases-'));
    return { store: localStore({ file: path.join(dir, 'leases.db') }), done: () => fs.rmSync(dir, { recursive: true, force: true }) };
  }],
];

const NEW_TABLES = ['review_rounds', 'finding_status'];
const NEW_VIEWS = NEW_TABLES.map((t) => `${t}_latest`);

/** A journal at the schema before train #1595, a dataset before `setup.sh --tables`, refusing in BigQuery's words. @param {string} dir */
export function previousJournal(dir) {
  const schema = path.join(dir, 'schema');
  fs.mkdirSync(schema, { recursive: true });
  for (const f of fs.readdirSync(SCHEMA_DIR).filter((f) => f.endsWith('.json') && !NEW_TABLES.includes(f.slice(0, -5)))) {
    const fields = JSON.parse(fs.readFileSync(path.join(SCHEMA_DIR, f), 'utf8'));
    fs.writeFileSync(path.join(schema, f), JSON.stringify(f === 'findings.json' ? fields.filter((/** @type {any} */ c) => c.name !== 'finding_key') : fields));
  }
  const db = registerBigQueryFunctions(openDatabase(path.join(dir, 'journal.db')));
  db.exec('PRAGMA case_sensitive_like = true');
  ensureTables(db, { dir: schema });
  ensureViews(db, { all: twins().filter((t) => !NEW_VIEWS.includes(t.name) && !/\bfindings\b/.test(t.sql)) });
  const columns = (/** @type {string} */ table) => db.prepare(`PRAGMA table_info("${table}")`).all().map((c) => String(c.name));
  /** @param {Record<string, Record<string, any>[]>} tables */
  const record = async (tables) => {
    /** @type {Record<string, number>} */
    const written = {};
    for (const [table, rows] of Object.entries(tables ?? {})) {
      const have = columns(table);
      if (!have.length) return { ok: false, error: `Not found: Table ${FAKE.project}:${FAKE.dataset}.${table}`, written };
      const fields = tableSchema(table).filter((f) => have.includes(f.name));
      try {
        const values = rows.filter(Boolean).map((row, i) => stored(table, fields, row, i));
        const insert = db.prepare(`INSERT INTO "${table}" (${fields.map((f) => `"${f.name}"`).join(', ')}) VALUES (${fields.map(() => '?').join(', ')})`);
        for (const v of values) insert.run(...v);
        written[table] = values.length;
      } catch (error) {
        return { ok: false, error: String(/** @type {Error} */ (error).message), written };
      }
    }
    return { ok: true, written };
  };
  /** @param {import('../../../quality/journal.mjs').Sql} sql */
  const ask = (sql) => query(sql, { db });
  /** @param {string} table */
  const aside = (table) => {
    // legacy: the modern rename parses every view again (some 15 s)
    db.exec(`PRAGMA legacy_alter_table = ON; ALTER TABLE "${table}" RENAME TO "${table}_aside"`);
    return () => db.exec(`ALTER TABLE "${table}_aside" RENAME TO "${table}"; PRAGMA legacy_alter_table = OFF`);
  };
  return { db, record, ask, columns, aside, tables: () => void ensureTables(db), views: () => void readyJournal(db) };
}

const PACKED = 'ci/previous-release.tgz';

/** The release cloud-test.sh packs, archived from `root`'s own tags. @param {string} root @param {string} to @returns {string} the archive */
function archived(root, to) {
  const git = (/** @type {string[]} */ ...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (git('rev-parse', '--show-prefix').trim()) throw new Error(`${root} is a product's copy, whose tags are not the system's releases`);
  const own = fs.readFileSync(path.join(root, 'VERSION'), 'utf8').trim();
  const releases = git('tag', '--list', 'v*').split('\n').flatMap((t) => RELEASE_TAG.exec(t)?.[1] ?? []);
  const version = releases.filter((v) => compareReleases(v, own) <= 0).sort(compareReleases).at(-1);
  if (!version) throw new Error(`${root} has no release tag at or below ${own} (a shallow clone has none)`);
  git('archive', '--format=tar', '-o', to, `refs/tags/v${version}`, '--', '.', ':(exclude)docs');
  return to;
}

/**
 * #2336: the previous release as the station, and the environment its processes run in; its home and state are inside `dir`.
 * @param {string} dir @param {{ root?: string }} [o]
 * @returns {{ why: string } | { why?: undefined, dir: string, version: string, env: NodeJS.ProcessEnv }}
 */
export function previousStation(dir, { root = systemRoot() } = {}) {
  const [station, home] = ['release', 'home'].map((name) => path.join(dir, name));
  for (const made of [station, stateDir(home)]) fs.mkdirSync(made, { recursive: true });
  let tar = path.join(root, PACKED);
  try {
    if (!fs.existsSync(tar)) tar = archived(root, path.join(dir, 'release.tar'));
  } catch (error) {
    return { why: `no previous release to run as the station: no ${PACKED} (cloud-test.sh packs it), and none archived: ${String(/** @type {any} */ (error)?.stderr || /** @type {Error} */ (error).message).trim()}` };
  }
  execFileSync('tar', ['-xf', tar, '-C', station]);
  const version = fs.readFileSync(path.join(station, 'VERSION'), 'utf8').trim();
  return { dir: station, version, env: { ...process.env, DISPATCH_SOURCE: station, HOME: home, RT_QUALITY_OFF: '1' } };
}
