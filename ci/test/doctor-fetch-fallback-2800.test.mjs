import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { PIN_FILE, pinText } from '../../lib/pin.mjs';
import { PUBLIC_SOURCE, releasesDir, SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';

function world(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-2800-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  const root = path.join(dir, 'product');
  fs.mkdirSync(root);
  execFileSync('git', ['init', '-q', root], { env: { ...process.env, HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
  fs.writeFileSync(path.join(root, PIN_FILE), pinText({ release: '0.8.12', manifest: 'a'.repeat(64), source: PUBLIC_SOURCE }));
  fs.writeFileSync(path.join(root, '.gitignore'), '/rational-trains/\n');
  const fetchLog = path.join(dir, 'fetch.log');
  for (const version of ['0.8.10', '0.8.11']) {
    const release = path.join(releasesDir(home), version);
    const tree = path.join(release, SYSTEM_FOLDER);
    const own = ['settings.defaults.conf', 'cloud-reviewer/lib/main.mjs', 'train/rt.mjs',
      ...fs.readdirSync(path.join(systemRoot(), 'lib')).filter((f) => f.endsWith('.mjs')).map((f) => `lib/${f}`)];
    for (const rel of own) {
      fs.mkdirSync(path.dirname(path.join(tree, rel)), { recursive: true });
      fs.copyFileSync(path.join(systemRoot(), rel), path.join(tree, rel));
    }
    fs.mkdirSync(path.join(tree, 'bin'));
    fs.writeFileSync(path.join(tree, 'bin/install.sh'), `#!/bin/sh\nprintf '%s\\n' "$RT_VERSION $*" >> '${fetchLog}'\necho 'fixture: release unavailable offline' >&2\nexit 1\n`);
    fs.writeFileSync(path.join(tree, 'package.json'), '{"engines":{"node":">=24"}}');
    fs.writeFileSync(path.join(tree, 'train/doctor.mjs'), `console.log(JSON.stringify({version: '${version}', args: process.argv.slice(2)}));\n`);
    fs.writeFileSync(path.join(release, 'manifest.json'), JSON.stringify({ version, files: {} }));
  }
  const run = (args, env = {}) => spawnSync('sh', [path.join(systemRoot(), 'bin/rt'), ...args], {
    cwd: root, env: { ...process.env, HOME: home, RT_VERSION: undefined, RT_PRODUCT_ROOT: undefined,
      PATH: `${path.dirname(process.execPath)}:${process.env.PATH}`, ...env }, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { root, home, fetchLog, run };
}

// protects: [2800-6f7efd] the shell launcher exiting before the doctor's Node fallback can answer (process)
test('[2800-6f7efd] doctor answers from the newest installed release after the checkout pin cannot be fetched', (t) => {
  const w = world(t);
  const r = w.run(['doctor', '--json']);
  assert.equal(r.error, undefined);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { version: '0.8.11', args: ['--root', w.root, '--json'] });
  assert.match(r.stderr, /fixture: release unavailable offline/);
  assert.match(fs.readFileSync(w.fetchLog, 'utf8'), /0\.8\.12 --release-only/);
  assert.equal(fs.existsSync(path.join(w.root, SYSTEM_FOLDER)), false);
  assert.equal(fs.existsSync(path.join(releasesDir(w.home), '0.8.12')), false);
});

test('[2800-6f7efd] lay still fails on the unavailable pin, and an explicit RT_VERSION never falls back for doctor', (t) => {
  const w = world(t);
  for (const [args, env] of [[['lay'], {}], [['doctor'], { RT_VERSION: '0.8.12' }]]) {
    const r = w.run(args, env);
    assert.equal(r.error, undefined);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout, /"version":/, 'no doctor answered from an installed release');
    assert.match(r.stderr, /fixture: release unavailable offline/);
  }
  assert.equal(fs.existsSync(path.join(w.root, SYSTEM_FOLDER)), false);
});
