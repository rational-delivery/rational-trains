import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { candidate, FACTORY, git, onMain, OWNER, published, stateOf, world } from './fixtures/rehearsal-world.mjs';
import { PIN_FILE, readPin } from '../../lib/pin.mjs';
import { SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { MARK } from '../../train/deployment.mjs';
import { layMachines, profileEnv } from '../../train/setup/rehearsal-machine.mjs';
import { pinLeft, startRung } from '../../train/setup/rehearsal-pin.mjs';
import { runTool } from '../../train/setup/rehearsal-repos.mjs';
import { rehearsalIo } from '../../train/setup/rehearsal.mjs';

const LINUX = { skip: process.platform !== 'linux' && 'the schedule is a crontab stand-in, and macOS installs a LaunchAgent' };
const FAKES = fileURLToPath(new URL('fixtures/seamless/fakes.mjs', import.meta.url));
const FILE = `${SYSTEM_FOLDER}/left.md`;

/**
 * A repository of a release check whose removal is committed and not yet on main, on its own machine. Every script of the system is
 * its own: only GitHub, tmux and the machine's services are stood in. `offline`: whether GitHub answers a tick; `leaks`: the setup's commit has FILE.
 */
async function removed() {
  const built = candidate('0.8.12', '0.8.13');
  const w = world();
  published(w, { n: '0.8.12', from: built.candidate, artifact: built.n });
  const made = await w.run(['--create', '--owner', OWNER, '--count', '1', '--initial', 'v0.8.12', '--target', 'v0.8.13', '--from', built.candidate, '--source', FACTORY]);
  assert.equal(made.code, 0, made.text);
  const [bin, offline] = [path.join(w.hub, '..', 'bin'), path.join(w.hub, 'offline')];
  fs.renameSync(path.join(bin, 'gh'), path.join(bin, 'gh-of-the-world'));
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh
case "$*" in
  *--paginate*/milestones*) ;;
  *search/issues*|*graphql*|*--paginate*) [ ! -f '${offline}' ] || { echo 'could not reach GitHub' >&2; exit 1; }; SEAMLESS_HUB='${w.hub}' exec '${process.execPath}' '${FAKES}' gh "$@" ;;
  'project view'*) echo PVT_1; exit ;;
esac
exec '${bin}/gh-of-the-world' "$@"
`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'tmux'), '#!/bin/sh\necho "no server running" >&2\nexit 1\n', { mode: 0o755 });

  const state = { ...stateOf(w), check: true };
  const repo = Object.assign(state.repos[0], { via: 'checkout', mode: 'local' });
  const dir = path.join(w.scratch, repo.name);
  const hub = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.file://${w.hub}/.insteadOf`, GIT_CONFIG_VALUE_0: 'https://github.com/' };
  const p = { leaks: false, offline: (/** @type {boolean} */ is) => (is ? fs.writeFileSync(offline, '') : fs.rmSync(offline)) };
  const run = (/** @type {string} */ file, /** @type {string[]} */ args, /** @type {any} */ { cwd, env = w.io.env } = {}) => {
    const reaches = file === 'git' || args[0] === 'tick' || file.endsWith('dispatch.sh');
    const r = spawnSync(file, args, { cwd, env: { ...env, ...(reaches ? hub : {}) }, encoding: 'utf8', timeout: 300_000 });
    if (args[0] === 'setup' && r.status === 0 && p.leaks) {
      fs.writeFileSync(path.join(dir, FILE), 'left\n');
      git(dir, 'add', '-f', FILE);
      git(dir, 'commit', '-qm', 'a file of the system');
    }
    return { status: r.error ? null : r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
  const c = /** @type {any} */ ({ io: { ...w.io, run, tool: rehearsalIo().tool }, scratch: w.scratch, state, save: () => {} });
  layMachines(c, repo);
  git(w.scratch, 'clone', '-q', path.join(w.hub, OWNER, `${repo.name}.git`), dir);
  git(dir, 'remote', 'set-url', 'origin', `https://github.com/${OWNER}/${repo.name}.git`);
  git(dir, 'switch', '-q', '-c', `${SYSTEM_FOLDER}/uninstall`);
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'removed');
  fs.writeFileSync(path.join(dir, 'rational-trains.env'), `RT_DEPLOYMENT=${repo.name}\nRT_REPO_OWNER=${OWNER}\nRT_REPO_NAME=${repo.name}\nRT_GCP_PROJECT=none\n`);
  fs.appendFileSync(path.join(dir, '.git', 'info', 'exclude'), 'rational-trains.env\n');

  const env = profileEnv(c, repo, 'profile');
  const uninstall = () => {
    const u = runTool(c, state.system.dir, 'train/uninstall.mjs', ['--root', dir], { cwd: dir, env });
    return { mark: u.status === 0 ? MARK.ok : MARK.bad, text: `uninstall exit ${u.status}` };
  };
  return Object.assign(p, { w, repo, dir, env, start: () => startRung(c, repo, uninstall) });
}

// protects: [2832-e30d20] a release whose own setup puts the system's files into a stranger's repository, or leaves a pin that never ticks or never goes (end to end)
test("[2832-e30d20] the candidate's own rt setup starts a product on a pin that ticks and is removed, and a commit with a file under rational-trains/ or a tick that read nothing is ❌", LINUX, async () => {
  const p = await removed();
  p.leaks = true;
  assert.deepEqual(await p.start(), { mark: MARK.bad, text: `rt setup: its commit holds the system's files, not a pin alone: ${FILE}` });
  assert.throws(() => onMain(p.w, p.repo.name, ['show', `main:${PIN_FILE}`]), 'nothing of it is merged');

  git(p.dir, 'switch', '-q', 'main');
  git(p.dir, 'branch', '-q', '-D', `${SYSTEM_FOLDER}/install-v0.8.13`);
  fs.rmSync(path.join(p.dir, SYSTEM_FOLDER), { recursive: true, force: true });
  p.leaks = false;
  p.offline(true);
  const unread = await p.start();
  assert.match(unread.text, /^the tick: rt tick exit 0, no tick that read the product's trains: .*signal unreadable/);
  assert.equal(readPin(p.dir, { ref: 'HEAD' })?.release, '0.8.13');

  p.offline(false);
  const done = await p.start();
  assert.deepEqual(done, { mark: MARK.ok, text: `rt setup at v0.8.13: a pin and no file under ${SYSTEM_FOLDER}/ in its commit, merged, the release laid, one tick ended well, then removed again: uninstall exit 0` });
  assert.match(fs.readFileSync(path.join(String(p.env.HOME), '.claude', 'logs', `dispatcher-${p.repo.name}.log`), 'utf8').trim().split('\n').at(-1) ?? '', /\| idle: no ready train/);
  assert.deepEqual([pinLeft(p.dir), fs.existsSync(path.join(p.dir, SYSTEM_FOLDER))], [[], false]);
});
