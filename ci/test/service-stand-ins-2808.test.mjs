import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { STUBS, stubsInto } from './fixtures/stubs.mjs';

const NAMES = fileURLToPath(new URL('../../lib/test-names.mjs', import.meta.url));
const DISPATCH = fileURLToPath(new URL('../../train/dispatch.sh', import.meta.url));
const CALLS = [
  ['systemctl', ['--user', 'daemon-reload']],
  ['systemd-run', ['--user', '--scope', 'true']],
  ['loginctl', ['show-user', 'test-user']],
  ['launchctl', ['list']],
  ['crontab', ['-l']],
];
const envOf = (more = {}) => ({ ...process.env, RT_TEST_REAL_TOOLS: '', RT_STUB_LOG: '', RT_STUB_ANSWERS: '', ...more });
const scratch = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'service-stand-ins-2808-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const put = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode: 0o755 });
};

function probe(calls, bin, env) {
  return calls.map(([tool, args]) => {
    const found = spawnSync('/bin/sh', ['-c', 'command -v "$1"', 'resolve', tool], { env, encoding: 'utf8', timeout: 60_000 });
    const resolved = found.stdout?.trim();
    if (resolved !== path.join(bin, tool)) return { tool, resolved, status: null };
    const run = spawnSync(resolved, args, { env, encoding: 'utf8', timeout: 60_000 });
    return { tool, resolved, status: run.status, stdout: run.stdout, stderr: run.stderr };
  });
}

const PROBE_SOURCE = `import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { writeSync } from 'node:fs';
const probe = ${probe.toString()};`;

// protects: a test or its child reaching the machine's service manager or crontab, including through dispatch (process)
for (const [tool, args] of CALLS) {
  for (const child of [false, true]) {
    test(`[2808-19a7f3] ${tool} resolves to an unanswered stand-in in ${child ? 'a child' : 'the test process'}`, () => {
      const env = envOf();
      let rows;
      if (child) {
        const code = `${PROBE_SOURCE}\nwriteSync(1, JSON.stringify(probe(${JSON.stringify([[tool, args]])}, ${JSON.stringify(STUBS)}, process.env)));`;
        const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env, encoding: 'utf8', timeout: 60_000 });
        assert.equal(run.status, 0, run.stderr);
        rows = JSON.parse(run.stdout);
      } else {
        rows = probe([[tool, args]], STUBS, env);
      }
      const [row] = rows;
      assert.equal(row.resolved, path.join(STUBS, tool), 'check resolution before any service command is invoked');
      assert.equal(row.status, 1, row.stderr);
      assert.equal(row.stdout, '');
      assert.match(row.stderr, new RegExp(`^${tool}: .*RT_TEST_REAL_TOOLS=${tool}`));
    });
  }
}

test('[2808-19a7f3] stubsInto copies all five guards, recording calls and answering only from fixtures', (t) => {
  const dir = scratch(t);
  const bin = stubsInto(path.join(dir, 'copy', 'bin'));
  const log = path.join(dir, 'calls');
  for (const [tool, args] of CALLS) {
    assert.ok(fs.existsSync(path.join(bin, tool)), `${tool} must be copied from STUB_TOOLS`);
    put(path.join(dir, `${tool}.out`), `fixture for ${tool}\n`);
    put(path.join(dir, `${tool}.status`), '7\n');
    const [row] = probe([[tool, args]], bin, envOf({ PATH: `${bin}:${process.env.PATH}`, RT_STUB_LOG: log, RT_STUB_ANSWERS: dir }));
    assert.equal(row.status, 7, row.stderr);
    assert.equal(row.stdout, `fixture for ${tool}\n`);
  }
  assert.equal(fs.readFileSync(log, 'utf8'), CALLS.map(([tool, args]) => `${tool} ${args.join(' ')}\n`).join(''));
});

function fileRun(dir, child, own = false) {
  const bin = own ? path.join(dir, 'own', 'bin') : STUBS;
  if (own) for (const [tool] of CALLS) put(path.join(bin, tool), '#!/bin/sh\necho own-stand-in\n');
  const code = `${PROBE_SOURCE}\nwriteSync(1, JSON.stringify(probe(${JSON.stringify(CALLS)}, ${JSON.stringify(bin)}, process.env)));`;
  const file = path.join(dir, 'one.test.mjs');
  const results = path.join(dir, 'results.json');
  put(file, `${PROBE_SOURCE}
import { test } from 'node:test';
import fs from 'node:fs';
test('service calls', () => {
  const rows = ${child ? `JSON.parse(spawnSync(process.execPath, ['--input-type=module', '-e', ${JSON.stringify(code)}], { env: process.env, encoding: 'utf8', timeout: 60_000 }).stdout)` : `probe(${JSON.stringify(CALLS)}, ${JSON.stringify(bin)}, process.env)`};
  fs.writeFileSync(${JSON.stringify(results)}, JSON.stringify(rows));
});
`);
  const env = { HOME: path.join(dir, 'home'), PATH: own ? `${bin}:${process.env.PATH}` : process.env.PATH, RT_TEST_REAL_TOOLS: '' };
  const out = fs.openSync(path.join(dir, 'stdout'), 'w');
  const err = fs.openSync(path.join(dir, 'stderr'), 'w');
  let run;
  try {
    run = spawnSync(process.execPath, ['--import', NAMES, file], { cwd: dir, env, stdio: ['ignore', out, err], timeout: 60_000 });
  } finally {
    fs.closeSync(out);
    fs.closeSync(err);
  }
  const stdout = fs.readFileSync(path.join(dir, 'stdout'), 'utf8');
  const stderr = fs.readFileSync(path.join(dir, 'stderr'), 'utf8');
  assert.equal(run.status, 0, stdout + stderr);
  return { stderr, rows: JSON.parse(fs.readFileSync(results, 'utf8')) };
}

for (const child of [false, true]) {
  test(`[2808-2c3b97] unanswered calls from ${child ? 'a child' : 'the test process'} are named once when its test file exits`, (t) => {
    const run = fileRun(scratch(t), child);
    const lines = run.stderr.split('\n').filter((line) => line.includes('reached the stand-in of '));
    assert.deepEqual(lines.toSorted(), CALLS.map(([tool, args]) => `reached the stand-in of ${tool}: ${tool} ${args.join(' ')}`).toSorted());
    for (const row of run.rows) {
      assert.equal(row.resolved, path.join(STUBS, row.tool));
      assert.equal(row.status, 1, row.stderr);
    }
  });

  test(`[2808-2c3b97] a test's own service stand-ins in ${child ? 'a child' : 'the test process'} produce no unanswered-call report`, (t) => {
    const run = fileRun(scratch(t), child, true);
    assert.doesNotMatch(run.stderr, /reached the stand-in of /);
    for (const row of run.rows) assert.deepEqual([row.status, row.stdout], [0, 'own-stand-in\n']);
  });
}

function dispatchPath(dir, platform, underTest, installed) {
  const home = path.join(dir, 'home');
  const incomingBin = path.join(dir, 'incoming', 'bin');
  const incoming = `${STUBS}:${incomingBin}:/usr/bin:/bin`;
  const node = '#!/bin/sh\nif [ "$2" = --name ]; then echo "$RT_PLATFORM_STANDIN"; else printf "%s\\n" "$PATH"; command -v crontab || :; command -v systemctl || :; fi\n';
  for (const bin of [path.join(home, '.local', 'bin'), incomingBin]) {
    put(path.join(bin, 'node'), node);
    put(path.join(bin, 'uname'), '#!/bin/sh\nif [ "$RT_PLATFORM_STANDIN" = darwin ]; then echo Darwin; else echo Linux; fi\n');
  }
  if (installed) put(path.join(home, '.local/share/rational-trains/node/bin/node'), node);
  const env = { HOME: home, PATH: incoming, RT_PLATFORM_STANDIN: platform, RT_TEST_REAL_TOOLS: '' };
  if (underTest) env.RT_TEST_REAL_HOME = home;
  const run = spawnSync('/bin/bash', [DISPATCH, '--status'], { cwd: dir, env, encoding: 'utf8', timeout: 60_000 });
  assert.equal(run.status, 0, run.stderr);
  const [seen, crontab, systemctl] = run.stdout.trimEnd().split('\n');
  const runtime = installed ? `:${home}/.local/share/rational-trains/node/bin` : '';
  const brew = fs.existsSync('/opt/homebrew/bin') ? ':/opt/homebrew/bin' : '';
  return { seen, crontab, systemctl, incoming, fallback: `${home}/.local/bin${runtime}:/usr/local/bin${brew}:/usr/bin:/bin` };
}

for (const platform of ['linux', 'darwin']) {
  for (const installed of [false, true]) {
    test(`[2808-12d2d0] ${platform} dispatch under a test finds guarded crontab and systemctl first (${installed ? 'installed' : 'no installed'} Node)`, (t) => {
      const { seen, crontab, systemctl, incoming } = dispatchPath(scratch(t), platform, true, installed);
      assert.ok(seen.startsWith(`${incoming}:`), `incoming PATH must lead: ${seen}`);
      assert.equal(crontab, path.join(STUBS, 'crontab'));
      assert.equal(systemctl, path.join(STUBS, 'systemctl'));
    });

    test(`[2808-12d2d0] ${platform} dispatch without RT_TEST_REAL_HOME keeps its original PATH byte for byte (${installed ? 'installed' : 'no installed'} Node)`, (t) => {
      const { seen, incoming, fallback } = dispatchPath(scratch(t), platform, false, installed);
      assert.equal(seen, platform === 'darwin' ? `${incoming}:${fallback}` : `${fallback}:${incoming}`);
    });
  }
}
