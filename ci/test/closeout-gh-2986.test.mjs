import { NAMES_ENV, REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { hostnameIn, repoOfCall } from '../../lib/code-host/github/gh/calls.mjs';
import { limitRecords } from '../../lib/code-host/github/gh/limit.mjs';
import { ghRun } from '../../lib/code-host/github/gh/run.mjs';
import { carGit } from '../../train/car-identity.mjs';
import { appMachine } from './fixtures/app-machine.mjs';
import { githubApp } from './fixtures/github-app.mjs';

// protects: the App's gh trust boundaries (unit/integration); a new file is required by the independent locked-test contract for #2986
const BOT = 'example-trains[bot]';
const LIMITED = 'HTTP 403: API rate limit exceeded (https://api.github.com/repos/x)';
const REFUSED = 'HTTP 401: Bad credentials (https://api.github.com/graphql)';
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

for (const [label, args] of [
  ['comment', ['issue', 'comment', '5', '--repo', REPO, '--body', '--hostname=forge.example']],
  ['title', ['issue', 'edit', '5', '--repo', REPO, '--title', '--hostname=forge.example']],
  ['search', ['issue', 'list', '--repo', REPO, '--search', '--hostname=forge.example']],
  ['comment containing an address', ['issue', 'comment', '5', '--repo', REPO, '--body', 'https://forge.example/repos/someone/else']],
  ['title containing an address', ['issue', 'edit', '5', '--repo', REPO, '--title', 'https://forge.example/repos/someone/else']],
  ['API input filename', ['api', `repos/${REPO}/issues`, '--input', 'https://forge.example/payload.json']],
]) {
  test(`[2986-7c04de] ${label} is a value and the call still signs in as the App`, async (t) => {
    const github = await githubApp(t);
    const env = { ...github.env, ...NAMES_ENV, GH_TOKEN: 'a-persons-test-token', GITHUB_TOKEN: 'another-test-token' };
    let seen;
    assert.equal(ghRun(args, { env, run: (_cmd, _args, o) => { seen = o.env; return 'sent'; } }), 'sent');
    assert.ok(github.given(seen.GH_TOKEN), 'the call used a token minted by the App');
    assert.equal(seen.GITHUB_TOKEN, undefined);
    assert.equal(hostnameIn(args), null);
  });
}

test('[2986-7c04de] only an API endpoint or an actual hostname option selects another host', () => {
  assert.equal(hostnameIn(['api', '--hostname', 'forge.example', 'user']), 'forge.example');
  assert.equal(hostnameIn(['api', 'user', '--hostname=forge.example']), 'forge.example');
  assert.equal(hostnameIn(['api', '--', 'https://api.forge.example/repos/a/b']), 'forge.example');
  assert.equal(repoOfCall(['api', '--', 'repos/someone/else']), 'someone/else');
  assert.equal(repoOfCall(['api', '--', 'https://api.forge.example/repos/a/b']), 'forge.example/a/b');
});

test('[2986-7c04de] another repository endpoint after -- keeps the person’s token', async (t) => {
  const github = await githubApp(t);
  const env = { ...github.env, ...NAMES_ENV, GH_TOKEN: 'a-persons-test-token' };
  for (const args of [['api', '--hostname', 'forge.example', `repos/${REPO}`], ['api', '--', 'repos/someone/else/issues']]) {
    let token;
    ghRun(args, { env, run: (_cmd, _args, o) => { token = o.env.GH_TOKEN; return '{}'; } });
    assert.equal(token === env.GH_TOKEN, true, 'the call kept the person’s token');
  }
  assert.equal(github.asks().length, 0);
});

async function car(t, ownFile = false) {
  const m = await appMachine(t);
  m.git(m.checkout, 'switch', '-qc', 'feat/5-closeout');
  const env = { ...m.env };
  if (ownFile) {
    env.RT_CAR_TOKEN_FILE = path.join(m.remote.dir, 'car-token');
    fs.writeFileSync(env.RT_CAR_TOKEN_FILE, 'a-car-token-provided-by-the-owner', { mode: 0o600 });
  }
  living(t, env);
  const lane = await carGit({ dir: m.checkout, env });
  assert.ok(lane);
  t.after(lane.done);
  const limitDir = path.join(m.remote.dir, 'limits');
  let now = 1_800_000_000_000;
  const call = (its, fail = false, args = ['api', `repos/${REPO}`]) => ghRun(args, {
    env: its, limitDir, probe: false, waits: [], twinOf: () => null, onLimit: () => null, now: () => ++now,
    run: (_cmd, _args, o) => {
      if (its === lane.env) {
        if (ownFile) assert.equal(o.env.GH_TOKEN === lane.env.GH_TOKEN, true);
        else assert.deepEqual(m.github.given(o.env.GH_TOKEN), CAR, 'a car gh call retains its restricted token');
      }
      if (fail) throw Object.assign(new Error('refused'), { stderr: LIMITED });
      return '{}';
    },
  });
  const person = { ...m.shell, RT_GITHUB_APP_FILE: 'none', GH_TOKEN: 'a-persons-test-token' };
  return { m, env, lane, call, person, kept: () => limitRecords(limitDir).map((r) => r.account ?? 'person').sort() };
}

test('[2986-7d6aea] a car refusal is recorded by the factory App’s account', async (t) => {
  const c = await car(t);
  assert.deepEqual(c.m.github.given(c.lane.env.GH_TOKEN), CAR);
  assert.throws(() => c.call(c.lane.env, true), /refused/);
  assert.deepEqual(c.kept(), [BOT]);
});

test('[2986-7d6aea] car and person successes clear only their own rate limits, in both directions', async (t) => {
  const c = await car(t);
  assert.throws(() => c.call(c.person, true), /refused/);
  c.call(c.lane.env);
  assert.deepEqual(c.kept(), ['person'], 'a car success leaves the person’s limit');
  assert.throws(() => c.call(c.lane.env, true), /refused/);
  assert.deepEqual(c.kept(), [BOT, 'person'].sort());
  c.call(c.person);
  assert.deepEqual(c.kept(), [BOT], 'a person success leaves the App’s limit');
  c.call(c.lane.env);
  assert.deepEqual(c.kept(), []);
});

test('[2986-7d6aea] after a car gh call gets 401 the next command asks for a fresh token', async (t) => {
  const { m, env, lane } = await car(t);
  const first = lane.env.GH_TOKEN;
  assert.throws(() => ghRun(['issue', 'edit', '5', '--title', 'a', '--add-label', 'b'], {
    env: lane.env, waits: [], twinOf: () => null,
    run: () => { throw Object.assign(new Error('bad credentials'), { stderr: REFUSED }); },
  }));
  const next = await carGit({ dir: m.checkout, env });
  t.after(next.done);
  assert.equal(next.env.GH_TOKEN === first, false, 'a refused car token is not served to another command');
  assert.deepEqual(m.github.given(next.env.GH_TOKEN), CAR, 'renewal keeps the car’s restricted rights');
});

test('[2986-7d6aea] a car with its own token file retains its existing rate-limit identity', async (t) => {
  const c = await car(t, true);
  assert.throws(() => c.call(c.lane.env, true), /refused/);
  assert.deepEqual(c.kept(), ['person']);
  assert.equal(c.m.github.asks().length, 0);
});
