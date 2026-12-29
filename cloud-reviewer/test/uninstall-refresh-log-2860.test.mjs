import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { runner } from '../../lib/command-result.mjs';
import { stateDir, stateRoot } from '../../lib/files.mjs';
import { LOG as MACHINE_REFRESH_LOG } from '../../lib/plugin-refresh.mjs';
import { AFTER_LOG, REFRESH_LOG } from '../../lib/session-hook.mjs';
import { main as uninstall } from '../../train/uninstall.mjs';

// protects: [2860-657e8d] a retained deployment refresh log left unnamed, and [2860-2ca9e5] one unnamed deployment's log reported twice (integration)
function installation(t, deployment) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uninstall-refresh-2860-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'product');
  const home = path.join(dir, 'home');
  fs.mkdirSync(root);
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(root, '.gitignore'), 'rational-trains.env\n');
  fs.writeFileSync(path.join(root, 'rational-trains.env'), `RT_DEPLOYMENT=${deployment ?? ''}\n`);
  const git = (...args) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q', '-b', 'main');
  git('add', '.gitignore');
  git('commit', '-qm', 'product');
  const state = stateDir(home, deployment);
  const machine = stateRoot(home);
  fs.mkdirSync(state, { recursive: true });
  const env = { HOME: home, PATH: process.env.PATH, RT_CLAUDE_ACCOUNTS: 'main=~/.claude', TMUX_TMPDIR: path.join(dir, 'tmux') };
  const run = (cmd, args, opts) => {
    if (cmd === 'git') return runner(cmd, args, opts);
    if (cmd === 'crontab') return { status: 0, stdout: '', stderr: '', error: null };
    if (cmd === 'tmux' || cmd === 'gh') return { status: 1, stdout: '', stderr: 'no server running on the stand-in\n', error: null };
    assert.fail(`unexpected command: ${cmd} ${args.join(' ')}`);
  };
  const put = (file, text) => fs.writeFileSync(file, text);
  const go = (dry) => {
    const said = [];
    const status = uninstall(['--root', root, ...(dry ? ['--dry-run'] : [])], {
      home, env, run, say: (line) => said.push(line), list: () => ({ status: 0, stdout: '[]', stderr: '' }),
    });
    assert.equal(status, 0, said.join('\n'));
    assert.ok(!said.some((line) => /FAILED:/.test(line)), said.join('\n'));
    return said.filter((line) => line.trimStart().startsWith('kept on purpose:')).join('\n');
  };
  return { state, machine, put, go };
}

for (const dry of [true, false]) {
  for (const present of ['both', 'state', 'machine', 'neither']) {
    test(`[2860-657e8d] ${dry ? 'dry run' : 'removal'} names each existing refresh log (${present})`, (t) => {
      const m = installation(t, 'shop');
      const logs = [path.join(m.state, REFRESH_LOG), path.join(m.machine, MACHINE_REFRESH_LOG)];
      const contents = ['the deployment refresh\n', 'the machine refresh\n'];
      const exists = [present === 'both' || present === 'state', present === 'both' || present === 'machine'];
      logs.forEach((file, i) => { if (exists[i]) m.put(file, contents[i]); });
      const after = path.join(m.state, AFTER_LOG);
      m.put(after, 'after the primary moved\n');
      const kept = m.go(dry);
      assert.equal(kept.split(after).length - 1, 1, 'the neighboring session hook log is still named once');
      logs.forEach((file, i) => {
        assert.equal(fs.existsSync(file), exists[i], file);
        if (exists[i]) assert.equal(fs.readFileSync(file, 'utf8'), contents[i], file);
      });
      logs.forEach((file, i) => assert.equal(kept.split(file).length - 1, Number(exists[i]), `${file} must be named once if present\n${kept}`));
    });
  }

  test(`[2860-2ca9e5] ${dry ? 'dry run' : 'removal'} names an unnamed deployment's shared refresh log once`, (t) => {
    const m = installation(t, null);
    const file = path.join(m.state, REFRESH_LOG);
    assert.equal(file, path.join(m.machine, MACHINE_REFRESH_LOG));
    m.put(file, 'one shared log\n');
    const kept = m.go(dry);
    assert.equal(fs.readFileSync(file, 'utf8'), 'one shared log\n');
    assert.equal(kept.split(file).length - 1, 1, kept);
  });
}
