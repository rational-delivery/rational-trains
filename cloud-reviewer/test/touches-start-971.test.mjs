import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { hotFiles, startCheck, touchesMeet } from '../../train/release-queue.mjs';
import { EXIT, report, standIn } from '../../train/touches.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';
import { PRODUCT } from '../../ci/test/fixtures/product.mjs';

const root = productRoot();
const GATE = path.join(systemRoot(), 'train/gate.sh');
const HOLDING = 'apps/web/src/pages/holdings/HoldingDetail.js';
const INCOME = 'apps/web/src/pages/dashboard/components/IncomeHistory.js';

const TRAIN_702 = {
  body: [
    '**Version:** 0.5.17',
    '',
    '| # | car | depends on | touches | lane | status |',
    '|---|---|---|---|---|---|',
    `| 1 | #863: tap targets | — | \`${HOLDING}\`, \`apps/web/src/pages/dashboard/\` | A | ⏳ |`,
    `| 2 | #872: the benchmark | — | \`${HOLDING}\`, \`apps/web/src/metrics/benchmark.js\` | B | ⏳ |`,
    '| 3 | #881: unknown tax | — | `apps/web/src/pages/dashboard/streams.js`, `IncomeHistory.js` | C | ⏳ |',
    '| 4 | #871: sign-up | — | `apps/web/src/pages/login/Login.js` | A | ⏳ |',
    '| 5 | #990: nothing named | — | the My Ratio page | A | ⏳ |',
  ].join('\n'),
  cars: [863, 872, 881, 871, 990],
  statuses: { 863: 'Ready for Deployment', 872: 'Todo', 881: 'In Progress', 871: 'Todo', 990: 'Todo' },
  prs: [{ number: 967, title: 'fix: tap targets of 44px (#863)', headRefName: 'fix/863-tap-targets' }],
  prFiles: { 967: [HOLDING, INCOME, 'apps/web/src/test/dashboard/panels.test.jsx'] },
  branches: ['main', 'train/0.5.17', 'fix/881-unknown-tax'],
  diffs: { 'fix/881-unknown-tax': ['apps/web/src/pages/dashboard/streams.js', INCOME] },
};

test('#971: the start check holds #872 beside #863 on HoldingDetail.js', () => {
  const t = standIn(TRAIN_702);
  const calls = [];
  const sh = (cmd, args) => {
    calls.push([cmd, ...args].join(' '));
    return t.sh(cmd, args);
  };
  const r = startCheck({ train: 702, car: 872, ...t, sh });
  assert.deepEqual(r.touches, [HOLDING, 'apps/web/src/metrics/benchmark.js']);
  assert.deepEqual(r.held.map((m) => [m.car, m.status, m.source, m.shared]), [[863, 'Ready for Deployment', 'PR #967', [HOLDING]]]);
  assert.ok(calls.includes('git diff --name-only --no-renames origin/train/0.5.17...FETCH_HEAD'), 'the branch against train/<Version>');
  const fetchTarget = calls.indexOf('git fetch -q origin +refs/heads/train/0.5.17:refs/remotes/origin/train/0.5.17');
  assert.ok(fetchTarget >= 0 && fetchTarget < calls.indexOf('git fetch -q origin fix/881-unknown-tax'), 'the target is fetched before the branch');
  const gone = standIn({ ...TRAIN_702, branches: ['main', 'fix/881-unknown-tax'] });
  const noTarget = [];
  const viaPlan = startCheck({ train: 702, car: 863, ...gone, sh: (cmd, args) => (noTarget.push([cmd, ...args].join(' ')), gone.sh(cmd, args)), readStatusImpl: () => ({ status: 'In Progress' }) });
  assert.ok(!noTarget.some((c) => c.startsWith('git diff') || c.startsWith('git fetch')));
  assert.equal(viaPlan.overlaps.find((m) => m.car === 881)?.source, 'its planned touches');
  const dash = report({ train: 702, car: 863, ...standIn({ ...TRAIN_702, statuses: { ...TRAIN_702.statuses, 863: 'In Progress' } }), hot: hotFiles(path.join(PRODUCT, '.rational/hot-files.json')) });
  assert.equal(dash.code, EXIT.held);
  assert.match(dash.lines.join('\n'), /#881 \(In Progress, branch fix\/881-unknown-tax\): apps\/web\/src\/pages\/dashboard\/streams\.js \(hot\), apps\/web\/src\/pages\/dashboard\/components\/IncomeHistory\.js \(hot\)/);
  const allowed = report({ train: 702, car: 872, allow: [863], ...standIn(TRAIN_702) });
  assert.equal(allowed.code, EXIT.clear);
  assert.match(allowed.lines[0], /^touches: shares with #863 \(Ready for Deployment, PR #967\): apps\/web\/src\/pages\/holdings\/HoldingDetail\.js; allowed by --allow-overlap$/);
  assert.match(allowed.lines.at(-1), /^touches: clear: car #872's 2 planned touches overlap no car in progress but the allowed one\(s\)$/);
  const login = report({ train: 702, car: 871, ...standIn(TRAIN_702) });
  assert.deepEqual([login.code, login.lines], [EXIT.clear, ["touches: clear: car #871's 1 planned touch overlaps no car in progress"]]);
  const none = report({ train: 702, car: 990, ...standIn(TRAIN_702) });
  assert.equal(none.code, EXIT.clear);
  assert.match(none.lines[0], /names no touches in train #702's table: nothing to compare/);
  const down = report({ train: 702, car: 872, sh: () => { throw new Error('HTTP 403: secondary rate limit'); }, readStatusImpl: () => ({ status: null }) });
  assert.equal(down.code, EXIT.unreadable);
  assert.match(down.lines[0], /^touches: unreadable: train #702's cars could not be read \(HTTP 403: secondary rate limit\)/);
});

test('#971: planned touches against planned touches', () => {
  assert.equal(touchesMeet('rational-trains/train/', 'rational-trains/train/gate.sh'), true);
  assert.equal(touchesMeet('rational-trains/train/gate.sh', 'rational-trains/'), true);
  assert.equal(touchesMeet('IncomeHistory.js', INCOME), true);
  assert.equal(touchesMeet('docs/README.md', 'README.md'), true);
  assert.equal(touchesMeet('rational-trains/train/', 'rational-trains/quality/'), false);
  assert.equal(touchesMeet('rational-trains/training.mjs', 'rational-trains/train/'), false);
  const plannedOnly = { ...TRAIN_702, prs: [], branches: [], statuses: { 881: 'In Progress' } };
  const r = startCheck({ train: 702, car: 863, ...standIn(plannedOnly) });
  assert.deepEqual(r.held.map((m) => [m.car, m.source, m.shared]), [[881, 'its planned touches', ['apps/web/src/pages/dashboard/ ~ apps/web/src/pages/dashboard/streams.js', 'apps/web/src/pages/dashboard/ ~ IncomeHistory.js']]]);
});

function gate(args, env = {}) {
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GATE_')));
  return spawnSync('bash', [GATE, ...args], { env: { ...base, GATE_LEFT_PCT: '50', GATE_NO_BOARD: '1', GATE_LOADAVG: '0.10 0.10 0.10', ...env }, encoding: 'utf8', timeout: 60_000 });
}

test('#971: the gate holds an overlapping car at its start', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'touches-971-'));
  try {
    const file = path.join(dir, 'train.json');
    fs.writeFileSync(file, JSON.stringify(TRAIN_702));
    const held = gate(['--train', '702', '--car', '872'], { GATE_TOUCHES_STAND_IN: file });
    assert.equal(held.status, 2, held.stdout + held.stderr);
    assert.match(held.stdout, /^touches: shares with #863 \(Ready for Deployment, PR #967\): apps\/web\/src\/pages\/holdings\/HoldingDetail\.js$/m);
    assert.match(held.stdout, /^touches: HOLD car #872: its planned touches overlap #863\./m);
    assert.equal(held.stdout.trim().split('\n').at(-1), 'GATE: WAIT (touches: car #872 overlaps a car in progress; start another, or run the gate again once it is Done)');
    const go = gate(['--train', '702', '--car', '872', '--allow-overlap', '863'], { GATE_TOUCHES_STAND_IN: file });
    assert.equal(go.status, 0, go.stdout + go.stderr);
    assert.match(go.stdout, /allowed by --allow-overlap\n[\s\S]*GATE: GO\n?$/);
    const clear = gate(['--train', '702', '--car', '871'], { GATE_TOUCHES_STAND_IN: file });
    assert.equal(clear.status, 0);
    assert.match(clear.stdout, /^touches: clear: car #871's/m);
    const plain = gate(['--train', '702', '--car', '872']);
    assert.equal(plain.status, 0);
    assert.doesNotMatch(plain.stdout, /touches:/);
    const check = gate(['--check'], { GATE_TOUCHES_STAND_IN: file });
    assert.equal(check.status, 0);
    assert.doesNotMatch(check.stdout, /touches:/);
    const broken = gate(['--train', '702', '--car', '872'], { GATE_TOUCHES_STAND_IN: path.join(dir, 'missing.json') });
    assert.equal(broken.status, 2);
    assert.match(broken.stdout, /GATE: WAIT \(touches unreadable/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
