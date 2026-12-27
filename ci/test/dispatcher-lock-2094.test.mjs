import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { agentFile, LABEL_PREFIX, labelOf, renderAgent } from '../../lib/launchd.mjs';
import { dispatcherSystems } from '../../lib/skill-pointers.mjs';
import { runner } from '../../train/command-result.mjs';
import { cronLine, lockOf, lockReason, TAG } from '../../train/dispatch-cron.mjs';
import { removeDispatcher } from '../../train/uninstall.mjs';
import { LABEL_PREFIX as WATCHDOG_LABEL, SCHEDULE_TAG, scheduledLine } from '../../train/watchdog.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rt-lock-2094-'));

/** A primary checkout and its dispatcher's worktree, locked as --install leaves it. @param {string} dir */
function locked(dir) {
  const [repo, wt] = [path.join(dir, 'primary'), path.join(dir, 'rt-dispatcher')];
  const git = (/** @type {string[]} */ ...args) => {
    const r = runner('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', '-c', 'commit.gpgsign=false', ...args]);
    assert.equal(r.status, 0, r.stderr || args.join(' '));
  };
  git('init', '-q', '-b', 'main', repo);
  fs.writeFileSync(path.join(repo, 'README'), 'fixture\n');
  git('-C', repo, 'add', '-A');
  git('-C', repo, 'commit', '-qm', 'fixture');
  git('-C', repo, 'worktree', 'add', '-q', '--detach', wt);
  git('-C', repo, 'worktree', 'lock', '--reason', lockReason('shop'), wt);
  return { repo, wt: fs.realpathSync(wt) };
}

// protects: [2092-67b6cc] the full uninstall failing on the lock --install now leaves, or a failed remove dropping the lock
test('[2092-67b6cc] the uninstall lifts the lock for its remove alone: a clean worktree goes, a dirty one stays locked with its reason', () => {
  const dir = tmp();
  try {
    const clean = locked(path.join(dir, 'clean'));
    assert.equal(lockOf(runner, clean.repo, clean.wt), lockReason('shop'));
    assert.deepEqual(removeDispatcher(runner, clean.repo, clean.wt), { ok: true, line: `removed the dispatcher's worktree ${clean.wt}` });
    assert.equal(fs.existsSync(clean.wt), false);

    const dirty = locked(path.join(dir, 'dirty'));
    fs.writeFileSync(path.join(dirty.wt, 'left.txt'), 'a change nobody committed\n');
    const r = removeDispatcher(runner, dirty.repo, dirty.wt);
    assert.equal(r.ok, false);
    assert.match(r.line, /^FAILED: git worktree remove .*clean it, then remove it by hand$/);
    assert.equal(lockOf(runner, dirty.repo, dirty.wt), lockReason('shop'), 'locked again with the reason it had');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: [2092-112ca5] the watchdog's copied tag, label or line rule drifting from the dispatcher's, so it reads no line or another deployment's
test('[2092-112ca5] the watchdog reads the script of its own deployment\'s line as the dispatcher writes it, from the crontab and from a LaunchAgent', () => {
  assert.equal(SCHEDULE_TAG, TAG);
  assert.equal(WATCHDOG_LABEL, LABEL_PREFIX);
  const dir = tmp();
  try {
    const spaced = path.join(dir, 'a worktree');
    const lines = [cronLine({ worktree: spaced, cronLog: '/dev/null', deployment: 'shop' }), cronLine({ worktree: path.join(dir, 'first'), cronLog: '/dev/null', deployment: null })];
    const crontab = path.join(dir, 'crontab');
    fs.writeFileSync(crontab, `#!/bin/sh\ncat <<'EOF'\n0 5 * * * echo unrelated\n${lines.join('\n')}\nEOF\n`, { mode: 0o755 });
    const [env, home] = [{ DISPATCH_CRONTAB: crontab }, path.join(dir, 'home')];
    const want = (/** @type {string} */ line) => path.join(dispatcherSystems(line)[0], 'train', 'dispatch.sh');
    assert.equal(scheduledLine('shop', { home, env })?.script, want(lines[0]));
    assert.equal(scheduledLine(null, { home, env })?.script, want(lines[1]));
    assert.equal(scheduledLine('other', { home, env }), null, 'no line of its own');
    fs.writeFileSync(crontab, '#!/bin/sh\necho "crontab: permission denied" >&2\nexit 1\n');
    assert.throws(() => scheduledLine('shop', { home, env }), /crontab -l failed \(crontab: permission denied\)/);

    const label = labelOf('dispatcher', 'shop');
    fs.mkdirSync(path.dirname(agentFile(home, label)), { recursive: true });
    const script = path.join(dir, 'R&D <x>', 'train', 'dispatch.sh');
    fs.writeFileSync(agentFile(home, label), renderAgent({ label, program: [script, '--tick'], minutes: [4, 24, 44], log: path.join(dir, 'cron.log') }));
    assert.equal(scheduledLine('shop', { home, env })?.script, script, 'its LaunchAgent, where there is one');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
