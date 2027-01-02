import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { beginUpgrade, endUpgrade } from '../../train/upgrade-record.mjs';
import { keepRun, trialPlace } from '../../train/update-trial.mjs';
import { appMachine } from './fixtures/app-machine.mjs';
import { copySystem } from './fixtures/product.mjs';
import { layTmux } from './fixtures/session-tmux.mjs';

// protects: the failed update's hand-over fetch without a person's login (process); #2986's locked-test contract requires a new file
test('[2986-b83440] a failed update is offered to a repair session when only the App can fetch origin/main', async (t) => {
  const m = await appMachine(t, {
    login: false,
    lay: (checkout) => copySystem(path.join(checkout, 'rational-trains'), { tests: false }),
    files: { '.gitignore': 'rational-trains.env\n', 'rational-trains.product.conf': 'RT_MIGRATIONS_DIR=db/migrations\n' },
  });
  fs.writeFileSync(path.join(m.checkout, 'rational-trains.env'), 'RT_DEPLOYMENT=shop\nRT_GCP_PROJECT=none\n');
  const version = '9.1.0';
  const trial = trialPlace({ repo: m.checkout, version, deployment: 'shop' });
  m.git(m.checkout, 'worktree', 'add', '-q', '-b', trial.branch, trial.worktree);
  const head = m.commit(trial.worktree, { 'rational-trains/VERSION': `${version}\n` });
  keepRun(trial.worktree, { pr: null, url: '', head, checked: false, released: null, local: null, pin: false, back: false, branch: trial.branch });
  const log = path.join(m.home, 'upgrade.log');
  fs.writeFileSync(log, 'checks failed\n');
  beginUpgrade(m.home, { to: version, by: 'person', kept: [], queued: { shop: {
    state: 'failed', stage: 'checks', from: '9.0.0', to: version, by: 'person', waits: null, pr: null,
    why: 'checks failed', command: 'rt upgrade --deployment shop', note: null, log, tail: null,
    trial: { path: trial.worktree, branch: trial.branch }, session: null, move: null,
  } } });
  endUpgrade(m.home);
  fs.mkdirSync(path.join(m.home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(m.home, '.claude/.credentials.json'), '{}');
  fs.writeFileSync(path.join(m.home, '.claude.json'), JSON.stringify({ projects: { [m.checkout]: { hasTrustDialogAccepted: true } } }));
  const { bin } = layTmux(m.home);
  const latest = m.advance({ 'rational-trains.product.conf': 'RT_MIGRATIONS_DIR=db/new-migrations\n' });
  const r = m.run(m.checkout, process.execPath, [path.join(m.checkout, 'rational-trains/train/upgrade-session.mjs'), '--deployment', 'shop', '--check'], {
    ...m.env, RT_PRODUCT_ROOT: m.checkout, DISPATCH_TMUX: bin, DISPATCH_CHECKOUT: m.checkout,
  });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.deepEqual(JSON.parse(r.stdout), { ok: true, why: null, attach: null });
  assert.equal(m.git(m.checkout, 'rev-parse', 'origin/main'), latest, 'the offer used freshly fetched owner settings');
  assert.deepEqual(m.who(), ['app fetch']);
});
