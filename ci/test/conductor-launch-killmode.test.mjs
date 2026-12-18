import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { launch } from '../../train/conductor-launch.mjs';

const UNIT = 'rt-conductor-killmode-901';

/** A Linux host with a user bus and a lingering user; `loaded` is the LoadState systemctl reads for the train's unit. */
function host({ loaded = 'not-found' } = {}) {
  const calls = /** @type {string[][]} */ ([]);
  let up = false;
  const r = (status, stdout = '', stderr = '') => ({ status, stdout, stderr, error: null });
  const stood = {
    TMUX: () => (up ? r(0, '4242\n') : r(1, '', 'no server running\n')),
    systemctl: (args) => (args[1] === 'show' ? r(0, `${loaded}\n`) : r(0, 'running\n')),
    loginctl: () => r(0, 'yes\n'),
    'systemd-run': () => ((up = true), r(0)),
  };
  /** @param {string} cmd @param {string[]} args */
  const run = (cmd, args) => (calls.push([cmd, ...args]), stood[cmd]?.(args) ?? r(1, '', 'not stood in'));
  const c = { tmux: 'TMUX', launchOn: 'linux', deployment: 'killmode', env: {} };
  const out = launch(c, run, { n: 901, args: ['-L', 'rt-trains-killmode', 'new-session', '-d', '-s', 'train-901'] });
  return { out, made: calls.find((x) => x[0] === 'systemd-run') };
}

/** The `-p` properties of a systemd-run call. @param {string[]} made */
const props = (made) => made.flatMap((a, i) => (made[i - 1] === '-p' ? [a] : []));

// protects: [2523-killmode] a tmux server's exit that kills every lane left in the conductor's unit, against the resume's promise
test('[2523-killmode] the unit kills only its main process when it stops, so the lanes in its cgroup outlive the tmux server', () => {
  const { out, made } = host();
  assert.equal(out.status, 0);
  assert.ok(made, 'the server is started through systemd-run');
  const p = props(made);
  assert.ok(p.includes('KillMode=process'), p.join(' '));
  assert.ok(!p.some((x) => /^KillMode=(control-group|mixed|none)$/.test(x)), 'no other kill mode beside it');
  assert.ok(made.includes('--collect') && p.includes('Type=forking'), 'still a forking unit collected once inactive, never left running');
  assert.equal(made[2], `--unit=${UNIT}`);
});

// protects: [2523-killmode] a resume while the old unit's lanes still run, refused its unit name and started inside its caller
test('[2523-killmode] a unit name still held by lanes of an earlier server is not reused: the start takes it with a suffix', () => {
  const { out, made } = host({ loaded: 'loaded' });
  assert.equal(out.status, 0);
  assert.match(made[2], new RegExp(`^--unit=${UNIT}-[0-9a-z]+$`));
  assert.match(out.said[0], new RegExp(`its own unit ${UNIT}-[0-9a-z]+ \\(#2375\\)`));
  assert.ok(props(made).includes('KillMode=process'));
});
