// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountSaid, COMMENTED } from './fixtures/issue-gh.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CAR_ROW_TYPES } from '../../quality/check-views/repo.mjs';
import { updateHistory } from '../../quality/history.mjs';
import { carsSql, DISCOVERY_LABEL } from '../../quality/railgun-report.mjs';
import { DETAILS } from '../ops-layout.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (/** @type {string} */ f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

// protects: the cars_latest fixture checks build every column the view reads (L14)
test('#1381 every cars column cars_latest names is in CAR_ROW_TYPES', () => {
  const sql = read('quality/views/cars_latest.sql').replace(/^--.*$/gm, '');
  const named = JSON.parse(read('quality/schema/cars.json')).map((c) => c.name).filter((n) => new RegExp(`\\b${n}\\b`).test(sql));
  assert.ok(named.includes('set_size_lines') && named.includes('set_max_code_lines'), named.join(','));
  assert.deepEqual(named.filter((n) => !(n in CAR_ROW_TYPES)), []);
});

// protects: off, a failing view never stops the railgun's discovery comment (L18)
test('#1381 history off with v_costs throwing: ok, and the discovery comment posts', async () => {
  const cars = carsSql();
  const queryImpl = async (/** @type {unknown} */ sql) => {
    if (JSON.stringify(sql).includes('v_costs')) throw new Error('v_costs is broken');
    return JSON.stringify(sql) === JSON.stringify(cars) ? [{ pr: 9801, train_issue: 9081, developer_model: 'model-a', developer_effort: 'medium' }] : [];
  };
  const calls = [];
  const gh = (/** @type {string[]} */ args) => {
    calls.push(args);
    if (args[1] === 'list') return args.includes(DISCOVERY_LABEL) ? JSON.stringify([{ number: 77, labels: [] }]) : '[]';
    if (args[1] === 'comment') return COMMENTED;
    return args[1] === 'user' ? accountSaid('me') : '';
  };
  const r = await updateHistory({ post: true, token: 't', queryImpl, syncImpl: async () => ({ ok: true }), ghImpl: gh, on: () => false });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.off, true);
  assert.equal(r.discovery?.ok, true, JSON.stringify(r.discovery));
  assert.ok(calls.some((a) => a[0] === 'issue' && a[1] === 'comment' && a[2] === '77'), JSON.stringify(calls));
});

// protects: a product with no QA folder runs the factory's sweep at step 0, never ticks it not needed (L7)
test('#1381 step 0 under RT_QA_DIR=none names the --factory sweep', () => {
  for (const f of ['.github/ISSUE_TEMPLATE/train-close-out.md', 'train/setup/templates/train-close-out.md', '.github/ISSUE_TEMPLATE/autopilot-train.md', 'train/setup/templates/autopilot-train.md', '.github/ISSUE_TEMPLATE/ambulance-train.md', 'train/setup/templates/ambulance-train.md']) {
    const text = read(f);
    assert.ok(text.includes('ci/cloud-sweep.sh --factory close-out'), f);
    assert.ok(!/`none`: ticked\s+`not needed`\), `rational-trains\/ci\/cloud-sweep/.test(text) && !text.includes("ticks the close-out's step 0 `not needed`"), f);
  }
});

// protects: the layout check opens Telemetry's train row in a view the page has, by selectors it renders (L6, C9)
test('#1381 the layout check opens a row the page renders', () => {
  const html = read('train/ops/index.html');
  const { view, open } = DETAILS.telemetry;
  assert.ok(html.includes(`id="${view.slice(1)}"`), view);
  assert.ok(html.includes(`class="${open.split('.')[1]}"`) && html.includes('tr.qrow'), open);
});
