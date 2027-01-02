import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { carGit } from '../../train/car-identity.mjs';
import { appMachine } from './fixtures/app-machine.mjs';

// protects: the car's workflow permission and accepted home paths (integration/process); #2986 requires independent tests in new files
const CAR = { contents: 'write', pull_requests: 'write', issues: 'write', checks: 'read', actions: 'read' };

function living(t, env) {
  const was = { ...process.env };
  const take = (next) => {
    for (const name of Object.keys(process.env)) if (next[name] === undefined) delete process.env[name];
    Object.assign(process.env, next);
  };
  take(env);
  t.after(() => take(was));
}

for (const planned of [true, false]) {
  test(`[2986-3ee248] a new car branch with an upstream-only workflow commit ${planned ? 'gets workflow rights when planned' : 'reports why an undeclared workflow is refused'}`, async (t) => {
    const m = await appMachine(t);
    m.git(m.checkout, 'switch', '-qc', 'feat/5-closeout');
    m.commit(m.checkout, { [m.WORKFLOW]: 'on: pull_request\n' });
    m.git(m.checkout, 'update-ref', 'refs/remotes/upstream/ci', 'HEAD');
    const bin = path.join(m.remote.dir, 'bin');
    fs.mkdirSync(bin);
    const body = `| # | car | depends on | touches | developer effort | status |\n|---|---|---|---|---|---|\n| 1 | #5: closeout | — | ${planned ? '`.github/workflows/ci.yml`' : '`plain.txt`'} | high | ⏳ |\n`;
    fs.writeFileSync(path.join(bin, 'gh'), `#!${process.execPath}
const asked = process.argv.slice(2).join(' ');
const repository = { nameWithOwner: ${JSON.stringify(REPO)} };
if (asked.includes('parent {')) console.log(JSON.stringify({ data: { repository: { issue: { repository, parent: { number: 9, repository } } } } }));
else if (asked.startsWith('issue view 9')) console.log(JSON.stringify({ body: ${JSON.stringify(body)} }));
else { console.error('unexpected plan request: ' + asked); process.exitCode = 1; }
`, { mode: 0o755 });
    const env = { ...m.env, PATH: `${bin}${path.delimiter}${m.env.PATH}` };
    living(t, env);
    const lane = await carGit({ dir: m.checkout, env });
    assert.ok(lane);
    t.after(lane.done);
    assert.deepEqual(m.github.given(lane.env.GH_TOKEN), planned ? { ...CAR, workflows: 'write' } : CAR);
    if (!planned) assert.match(lane.said.join('\n'), /#5 changes a workflow.*touches in the plan of #9 name none/);
  });
}

for (const name of ['home with space', 'home+plus', 'home-é']) {
  test(`[2986-2329f4] a car fetch and push use the App with an accepted ~/ setting under ${name}`, async (t) => {
    const m = await appMachine(t);
    const home = path.join(m.github.dir, name);
    fs.mkdirSync(home);
    fs.copyFileSync(path.join(m.home, '.gitconfig'), path.join(home, '.gitconfig'));
    fs.copyFileSync(m.github.file, path.join(home, 'app.json'));
    fs.chmodSync(path.join(home, 'app.json'), 0o600);
    m.git(m.checkout, 'switch', '-qc', 'feat/5-closeout');
    const env = { ...m.env, HOME: home, RT_GITHUB_APP_FILE: '~/app.json' };
    living(t, env);
    const lane = await carGit({ dir: m.checkout, env });
    assert.ok(lane, 'the original ~/ setting was accepted');
    t.after(lane.done);
    for (const args of [['fetch', '-q', 'origin'], ['push', '-q', 'origin', 'HEAD:refs/heads/feat/5-closeout']]) {
      const r = m.run(m.checkout, 'git', args, lane.env);
      assert.equal(r.status, 0, r.stderr);
      const signed = m.remote.signedIn();
      assert.ok(signed.length);
      for (const s of signed) assert.deepEqual(m.github.given(s.password), CAR);
      assert.deepEqual(m.who(), [`app ${args[0]}`]);
    }
  });
}
