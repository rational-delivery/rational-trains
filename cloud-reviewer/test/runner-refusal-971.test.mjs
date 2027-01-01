import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isMain, refusedLine, runMain } from '../../lib/main.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUNNERS = path.resolve(HERE, '..');
const OTHER_HEAD = 'f'.repeat(40);

function world() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'refusal-971-'));
  const repo = path.join(dir, 'repo');
  const bin = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  for (const d of [repo, bin, home, path.join(home, '.deepseek')]) fs.mkdirSync(d, { recursive: true });
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' } }).trim();
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const a = 1;\n');
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'one');
  const head = git('rev-parse', 'HEAD');
  // gh answers every `pr view` with an open PR whose head is another commit; anything else fails loudly.
  const view = JSON.stringify({ number: 4242, title: 'fix: x (#1)', headRefOid: OTHER_HEAD, headRefName: 'a-branch', baseRefName: 'main', state: 'OPEN' });
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\nif [ "$1" = pr ] && [ "$2" = view ]; then echo '${view}'; exit 0; fi\necho "unexpected gh $*" >&2; exit 9\n`, { mode: 0o755 });
  for (const tool of ['claude', 'codex']) fs.writeFileSync(path.join(bin, tool), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  for (const tool of ['gcloud']) fs.writeFileSync(path.join(bin, tool), `#!/bin/sh\necho "unexpected ${tool} $*" >&2; exit 9\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(home, '.deepseek', 'auth.json'), JSON.stringify({ DEEPSEEK_API_KEY: 'sk-test-971' }), { mode: 0o600 });
  const env = { PATH: `${bin}:${process.env.PATH}`, HOME: home, XDG_CACHE_HOME: path.join(dir, 'cache'), RT_QUALITY_OFF: '1', RT_REPO_OWNER: 'example-owner', RT_REPO_NAME: 'example-repo', GIT_CONFIG_GLOBAL: os.devNull };
  const run = (script, args) => spawnSync(process.execPath, [script, ...args], { cwd: repo, env, encoding: 'utf8', timeout: 60_000 });
  return { dir, repo, head, run, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const lastLine = (text) => text.trim().split('\n').at(-1);

test('#971: every reviewer runner that refuses exits non-zero and says no review ran', () => {
  const w = world();
  try {
    const cases = [
      ['claude-pr', 'claude-pr.mjs', ['--pr', '4242'], 'no review ran'],
      ['codex-pr', 'codex-pr.mjs', ['--pr', '4242'], 'no review ran'],
      ['cloud-run', 'cloud-run.mjs', ['start', '--pr', '4242'], 'no review was started'],
    ];
    for (const [name, script, args, what] of cases) {
      const r = w.run(path.join(RUNNERS, script), args);
      const label = `${script} ${args.join(' ')}`;
      assert.equal(r.status, 1, `${label}: exit status (stderr: ${r.stderr.slice(-300)})`);
      assert.match(r.stderr, new RegExp(`${name}: PR #4242's head on GitHub is fffffff, but this checkout is at ${w.head.slice(0, 7)}: push first`), label);
      assert.equal(lastLine(r.stderr), refusedLine(name, what), `${label}: the last line`);
      assert.equal(r.stdout, '', `${label}: no result line`);
      assert.doesNotMatch(r.stderr, /unexpected (gh|gcloud)/, `${label}: nothing past the refusal ran`);
    }
  } finally {
    w.done();
  }
});

test('#971: a runner reached through a symlink or a path with a space still runs', () => {
  const w = world();
  try {
    const spaced = path.join(w.dir, 'a folder with spaces');
    fs.mkdirSync(spaced);
    const link = path.join(spaced, 'claude-pr.mjs');
    fs.symlinkSync(path.join(RUNNERS, 'claude-pr.mjs'), link);
    const r = w.run(link, ['--pr', '4242']);
    assert.equal(r.status, 1);
    assert.equal(lastLine(r.stderr), 'claude-pr: no review ran (exit 1)');
    const self = path.join(RUNNERS, 'claude-pr.mjs');
    const url = new URL(`file://${self}`).href;
    assert.equal(isMain(url, self), true);
    assert.equal(isMain(url, link), true, 'through the symlink');
    assert.equal(isMain(url, path.join(RUNNERS, 'codex-pr.mjs')), false);
    assert.equal(isMain(url, undefined), false);
    assert.equal(isMain(url, path.join(w.dir, 'missing.mjs')), false);
  } finally {
    w.done();
  }
});

test('#971: runMain ends a refusal with exit 1 and the line', async () => {
  const out = [];
  const exits = [];
  await runMain('x-pr', async () => {
    throw new Error('PR #1 is merged');
  }, { exit: (c) => exits.push(c), write: (s) => out.push(s) });
  assert.deepEqual(exits, [1]);
  assert.equal(out.join(''), 'x-pr: PR #1 is merged\nx-pr: no review ran (exit 1)\n');
  const quiet = [];
  await runMain('x-pr', async () => 'ok', { exit: (c) => quiet.push(c), write: () => quiet.push('wrote') });
  assert.deepEqual(quiet, []);
});
