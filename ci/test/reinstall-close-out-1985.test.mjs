import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { stateDir } from '../../lib/files.mjs';
import { systemRepo } from '../../lib/product.mjs';
import { loadSettings, parseEnvFile, PRODUCT_FILE } from '../../lib/settings.mjs';
import { PUBLIC_SOURCE } from '../../lib/system-root.mjs';
import { runner } from '../../lib/command-result.mjs';
import { watchFile } from '../../train/self-wait-watch.mjs';
import { productFiles } from '../../train/setup/bootstrap.mjs';
import { DISPOSABLE, KEPT, main as uninstall } from '../../train/uninstall.mjs';

const BASE = 'RT_APP_DIR=.\nRT_PRODUCT_LABEL=shop-app\n';

function tmp(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const write = (root, files) => {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
};

function reinstalled(t, conf) {
  const root = tmp(t, 'rt-reinstall-2061-');
  if (conf !== null) write(root, { [PRODUCT_FILE]: conf });
  const laid = productFiles(root, 'shop-app').add[PRODUCT_FILE];
  const text = laid ?? conf;
  write(root, { [PRODUCT_FILE]: text });
  const settings = loadSettings({ env: {}, root, localDir: null, repoRoot: root, probes: { metadata: () => null, gcloud: () => null } });
  return { laid, text, repo: systemRepo({ settings }) };
}

test('[2061-b2aa35] a reinstall over a product file with no RT_SYSTEM_REPO, or a finally empty one, sets none: the items stay in the product', (t) => {
  const cases = {
    missing: BASE,
    empty: `${BASE}RT_SYSTEM_REPO=\n`,
    'empty with a note': `${BASE}RT_SYSTEM_REPO=   # unset\n`,
    'double-quoted empty': `${BASE}RT_SYSTEM_REPO=""\n`,
    'single-quoted empty': `${BASE}RT_SYSTEM_REPO=''\n`,
    'a final empty duplicate': `RT_SYSTEM_REPO=example-owner/example-system\n${BASE}RT_SYSTEM_REPO=\n`,
    'no newline at the end': 'RT_APP_DIR=.\nRT_PRODUCT_LABEL=shop-app',
  };
  for (const [name, conf] of Object.entries(cases)) {
    const r = reinstalled(t, conf);
    assert.equal(r.repo, null, `${name}: the product's items never go to ${PUBLIC_SOURCE}\n${r.text}`);
    assert.equal(parseEnvFile(r.text, PRODUCT_FILE).RT_SYSTEM_REPO, 'none', name);
    assert.equal(r.text.match(/^RT_SYSTEM_REPO=/gm)?.length, 1, `${name}: one line, the empty ones gone\n${r.text}`);
    assert.equal(parseEnvFile(r.text, PRODUCT_FILE).RT_PRODUCT_LABEL, 'shop-app', `${name}: every other line kept`);
  }
});

test('[2061-b2aa35] an explicit RT_SYSTEM_REPO is kept as written, and a new installation still reads the public source', (t) => {
  for (const conf of [`${BASE}RT_SYSTEM_REPO=example-owner/example-system\n`, `RT_SYSTEM_REPO=\n${BASE}RT_SYSTEM_REPO=example-owner/example-system\n`, `${BASE}RT_SYSTEM_REPO=none\n`]) {
    const r = reinstalled(t, conf);
    assert.equal(r.laid, undefined, `an explicit final value is the product's own: the file is not rewritten\n${conf}`);
  }
  assert.equal(reinstalled(t, `${BASE}RT_SYSTEM_REPO=example-owner/example-system\n`).repo, 'example-owner/example-system');
  const label = reinstalled(t, 'RT_APP_DIR=.\n');
  assert.deepEqual([parseEnvFile(label.text, PRODUCT_FILE).RT_PRODUCT_LABEL, label.repo], ['shop-app', null], 'the label line and none together');
  const fresh = reinstalled(t, null);
  assert.equal(parseEnvFile(fresh.text, PRODUCT_FILE).RT_SYSTEM_REPO, undefined, 'a first installation is no reinstall');
  assert.equal(fresh.repo, PUBLIC_SOURCE);
});

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function machine(t) {
  const where = tmp(t, 'rt-uninstall-2061-');
  const home = path.join(where, 'home');
  const root = path.join(where, 'example-product');
  write(root, {
    'app.js': 'product\n',
    '.gitignore': 'rational-trains.env\n',
    'rational-trains/VERSION': '0.8.0\n',
    'rational-trains/train/dispatch.sh': '#!/bin/sh\n',
    'rational-trains.copy': 'source example-owner/example-system\n',
    [PRODUCT_FILE]: `${BASE}RT_SYSTEM_REPO=none\n`,
  });
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'user.email', 't@t');
  git(root, 'remote', 'add', 'origin', 'https://github.com/example-owner/example-product.git');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'product');
  write(root, { 'rational-trains.env': 'RT_DEPLOYMENT=shop\n' });
  write(where, { 'crontab.txt': '0 5 * * * echo the person own line\n', 'bin/crontab': '#!/bin/sh\nif [ "$1" = -l ]; then cat "$CRONFILE"; else cat > "$CRONFILE"; fi\n' });
  fs.chmodSync(path.join(where, 'bin/crontab'), 0o755);
  const state = stateDir(home, 'shop');
  const watch = watchFile({ stateDir: state });
  write(state, { [path.basename(watch)]: '{"pid":1}\n', 'heartbeat-12.json': '{}' });
  const own = path.join(home, '.config/rt-train/dispatch-shop.env');
  write(home, { '.config/rt-train/dispatch-shop.env': 'DISPATCH_CONDUCTOR_EFFORT=high\n' });
  const env = { PATH: process.env.PATH, HOME: home, DISPATCH_CRONTAB: path.join(where, 'bin/crontab'), TMUX_TMPDIR: path.join(where, 'tmux') };
  const said = [];
  const none = { status: 1, stdout: '', stderr: 'no server running on the stand-in\n', error: null };
  const run = (cmd, args, opts = {}) => {
    if (cmd === 'tmux' || cmd === 'gh') return none;
    if (cmd === 'systemctl') return { status: 0, stdout: '', stderr: '', error: null };
    return runner(cmd, args, { ...opts, env: { ...opts.env, CRONFILE: path.join(where, 'crontab.txt') } });
  };
  const go = (...args) => uninstall(['--root', root, ...args], { env, home, run, say: (l) => said.push(l), list: () => [] });
  return { own, watch, go, text: () => said.join('\n') };
}

test("[2061-ccdbd1] uninstall --keep-journal keeps the deployment's dispatch-<name>.env and says so; without it the file goes", (t) => {
  const kept = machine(t);
  assert.equal(kept.go('--keep-journal'), 0, kept.text());
  assert.equal(fs.readFileSync(kept.own, 'utf8'), 'DISPATCH_CONDUCTOR_EFFORT=high\n', kept.text());
  assert.ok(kept.text().includes(`kept: ${kept.own}, the deployment's settings, which --keep-journal carries on to the reinstall`), kept.text());
  const gone = machine(t);
  assert.equal(gone.go(), 0, gone.text());
  assert.ok(!fs.existsSync(gone.own), gone.text());
});

test('[2061-06f333] an uninstall removes self-wait-watch.json from the state folder', (t) => {
  assert.ok(DISPOSABLE.test('self-wait-watch.json') && !KEPT.test('self-wait-watch.json'));
  const m = machine(t);
  assert.ok(fs.existsSync(m.watch));
  assert.equal(m.go('--keep-journal'), 0, m.text());
  assert.ok(!fs.existsSync(m.watch), m.text());
});
