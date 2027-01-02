// @ts-check
// A move to a pin or back reads origin/main before the updater starts, and it does so as the App where there is one (#2967).
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { runner } from '../../lib/command-result.mjs';
import { pinReady } from '../../train/pin-ready.mjs';
import { githubApp } from './fixtures/github-app.mjs';
import { deployment, git, R3 } from './fixtures/pinned-updates.mjs';
import { world } from './fixtures/pin-ready-world.mjs';
import { privateRemote } from './fixtures/private-remote.mjs';

const PRODUCT = 'example-owner/example-product';

// protects: a move that stops over a setting only the deployment's own release knows, or at a private origin on a machine where nobody has a login, before the update that goes as the App (process)
test('rt upgrade --unpin reads origin/main as the App, and as the person where there is none', async (t) => {
  const github = await githubApp(t, { repos: [PRODUCT] });
  const remote = await privateRemote(t, { repo: PRODUCT });
  const p = deployment({ version: R3 });
  fs.mkdirSync(path.dirname(remote.bare), { recursive: true });
  fs.symlinkSync(p.origin, remote.bare);
  git(p.repo, 'config', '--unset-all', `url.${p.origin}.insteadOf`);
  fs.writeFileSync(path.join(p.home, '.gitconfig'), `${remote.config}[credential]\n\thelper = "!f() { echo username=person; echo password=theirs; }; f"\n`);
  const crontab = path.join(p.base, 'crontab');
  fs.writeFileSync(crontab, `#!/bin/sh\necho '4-59/20 * * * * ${p.wt}/${SYSTEM_FOLDER}/train/dispatch.sh --tick >> /dev/null 2>&1  # #706 train dispatcher'\n`, { mode: 0o755 });
  const { RT_GITHUB_APP_FILE: _, ...own } = { ...github.env, ...p.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', DISPATCH_CRONTAB: crontab };
  const settings = 'RT_GCP_PROJECT=none\nRT_RELEASE_FETCH=off\n';
  const cases = { person: fs.readFileSync(p.envFile, 'utf8') + settings, 'x-access-token': `${settings}RT_GITHUB_APP_FILE=${github.file}\n` };
  for (const [who, text] of Object.entries(cases)) {
    fs.writeFileSync(p.envFile, text);
    remote.forget();
    const r = spawnSync(process.execPath, [path.join(systemRoot(), 'train/rt.mjs'), 'upgrade', '--unpin', '--deployment', 'first', '--dry-run'], { cwd: p.home, env: own, encoding: 'utf8', timeout: 120_000 });
    assert.match(r.stdout, /^first: back to a committed copy/, r.stderr);
    assert.deepEqual([...new Set(remote.signedIn().map((s) => `${s.does}: ${s.user}`))], [`fetch: ${who}`]);
  }
});

// protects: a move to a pin that stops at its readiness, which reads origin/main again (integration)
test('the readiness of a move to a pin reads origin/main as the App, and as the person where there is none', async (t) => {
  const github = await githubApp(t, { repos: [PRODUCT] });
  const remote = await privateRemote(t, { repo: PRODUCT });
  const w = world();
  fs.mkdirSync(path.dirname(remote.bare), { recursive: true });
  fs.symlinkSync(w.origin, remote.bare);
  git(w.root, 'remote', 'set-url', 'origin', `https://github.com/${PRODUCT}.git`);
  fs.writeFileSync(path.join(w.home, '.gitconfig'), `${remote.config}[credential]\n\thelper = "!f() { echo username=person; echo password=theirs; }; f"\n`);
  const [owner, name] = PRODUCT.split('/');
  const env = { ...github.env, ...w.env, RT_REPO_OWNER: owner, RT_REPO_NAME: name, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
  for (const [who, file] of /** @type {const} */ ([['person', undefined], ['x-access-token', github.file]])) {
    remote.forget();
    pinReady({ root: w.root, home: w.home, env: { ...env, RT_GITHUB_APP_FILE: file }, run: runner });
    assert.deepEqual([...new Set(remote.signedIn().map((s) => `${s.does}: ${s.user}`))], [`fetch: ${who}`]);
  }
});
