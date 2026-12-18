// @ts-check
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { recordInstall } from '../../lib/files.mjs';
import { loadSqlite } from '../../lib/sqlite.mjs';
import { discover } from '../../train/ops/hub.mjs';

const noSchedule = () => ({ status: 1, stdout: '', stderr: 'no crontab here', error: null });

function homeWith(/** @type {(dir: (d: string) => string, home: string) => void} */ fill) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-discover-2421-'));
  const dir = (/** @type {string} */ d) => {
    const at = path.join(home, '.rational-trains', 'deployments', d);
    fs.mkdirSync(at, { recursive: true });
    return at;
  };
  fill(dir, home);
  return home;
}

const ids = (/** @type {string} */ home) => discover({ home, env: {}, run: noSchedule }).projects.map((p) => p.id).sort();

// protects: [2421-40de3c] a test's empty leftover is never listed as a project
test('[2421-40de3c] an empty folder and one holding only an empty journal.db are not listed', () => {
  const home = homeWith((dir) => {
    dir('empty');
    new (loadSqlite().DatabaseSync)(path.join(dir('yields'), 'journal.db')).close();
  });
  try {
    assert.deepEqual(ids(home), []);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// protects: [2421-8f15f5] a deployment with settings outside its state folder, or a journal with tables, stays listed
test('[2421-8f15f5] a folder with its deployment settings, or a journal with tables, is listed', () => {
  const home = homeWith((dir, h) => {
    dir('set');
    fs.mkdirSync(path.join(h, '.config', 'rt-train'), { recursive: true });
    fs.writeFileSync(path.join(h, '.config', 'rt-train', 'dispatch-set.env'), 'RT_GCP_PROJECT=none\n');
    const db = new (loadSqlite().DatabaseSync)(path.join(dir('kept'), 'journal.db'));
    db.exec('CREATE TABLE notifications (id TEXT)');
    db.close();
  });
  try {
    assert.deepEqual(ids(home), ['kept', 'set']);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// protects: [2421-fb0187] a fresh install is listed before its first journal pull
test('[2421-fb0187] a valid install.json with no schedule and no local journal is listed, an invalid one is not', () => {
  const home = homeWith((dir, h) => {
    dir('newbie');
    recordInstall(h, 'newbie', { repo: 'o/r', id: null });
    fs.writeFileSync(path.join(dir('fresh'), 'install.json'), JSON.stringify({ id: '0a1b2c3d', repo: 'o/r', at: '2026-12-16T00:00:00Z' }));
    fs.writeFileSync(path.join(dir('broken'), 'install.json'), JSON.stringify({ id: 'nope' }));
  });
  try {
    assert.deepEqual(ids(home), ['fresh', 'newbie']);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
