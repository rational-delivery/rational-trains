// Imported first: the made-up names and a HOME of its own, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { tickCrossed, tickPutBack, tickUndo } from '../../train/activate.mjs';
import { firstLine } from '../../train/command-result.mjs';
import { diedAtOnce, keepFailure, reportBy, resumeEnvOf } from '../../train/conductor-start.mjs';
import { main as uninstall } from '../../train/uninstall.mjs';
import { stateRoot } from '../../lib/settings.mjs';
import { ownDeployment, pushHanded, pushOff } from '../../train/watchdog.mjs';

const dirs = /** @type {string[]} */ ([]);
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const tmp = (/** @type {string} */ name) => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `crap-2263-${name}-`)));
  dirs.push(d);
  return d;
};

/** An update from 0.8.6 to 0.8.7, the first deployment's, its activation failed. @param {Record<string, any>} [o] */
const pass = (o = {}) => ({ down: false, installing: true, installed: { version: '0.8.6' }, target: { version: '0.8.7' }, tickMoved: false, home: process.env.HOME, deployment: null, env: {}, wt: '/wt', ...o });

// protects: a failed activation that reverses no tick step it took, or one it never took
test('#2516 tickCrossed: only an update from below 0.8.7 to it or later crossed the tick step', () => {
  assert.equal(tickCrossed(pass()), true);
  assert.equal(tickCrossed(pass({ target: { version: '0.8.9' } })), true);
  assert.equal(tickCrossed(pass({ down: true })), false);
  assert.equal(Boolean(tickCrossed(pass({ installing: false }))), false);
  assert.equal(tickCrossed(pass({ installed: { version: '0.8.7' } })), false);
  assert.equal(tickCrossed(pass({ target: { version: '0.8.6' } })), false);
});

// protects: the tick's put-back said, or its failure said with the reinstall that mends it
test('#2516 tickPutBack and tickUndo: the tick moved back said, a failure with dispatch.sh --install, an untouched tick left alone', () => {
  assert.match(tickPutBack(pass({ down: true })), /^the tick: the first deployment's tick stays at /);
  assert.match(tickPutBack(pass({ env: undefined })), /^the tick is NOT put back \(.+\): \/wt\/train\/dispatch\.sh --install$/);
  assert.deepEqual(tickUndo(pass({ installing: false })), []);
  assert.deepEqual(tickUndo(pass({ down: true, tickMoved: true })), [tickPutBack(pass({ down: true }))]);
});

// protects: a push sent where the owner said No, or held back where nobody did
test('#2516 pushOff: an empty WATCHDOG_NOTIFY_CMD is the owner\'s No, a set or absent one sends', () => {
  assert.equal(pushOff(undefined, {}), false);
  assert.equal(pushOff(undefined, { WATCHDOG_NOTIFY_CMD: '' }), true);
  assert.equal(pushOff(undefined, { WATCHDOG_NOTIFY_CMD: '  ' }), true);
  assert.equal(pushOff(undefined, { WATCHDOG_NOTIFY_CMD: 'notify.sh' }), false);
  assert.equal(pushOff('some-deployment', {}), false);
});

// protects: a push with no channel or no topic lost, or one notify.sh refused handed to the conductor anyway
test('#2516 pushHanded: no command or no topic hands the push to the conductor\'s spool, any other exit does not', () => {
  const o = { train: 7, deployment: undefined, episode: 'beat at 10:00' };
  const spool = path.join(stateRoot(), 'push-requests');
  const requests = () => (fs.existsSync(spool) ? fs.readdirSync(spool).filter((f) => f.endsWith('.json')) : []);
  assert.equal(pushHanded({ status: 1 }, 'stalled', o), false);
  assert.deepEqual(requests(), []);
  assert.equal(pushHanded(null, 'stalled', o), false);
  assert.equal(requests().length, 1);
  const [file] = requests();
  assert.equal(JSON.parse(fs.readFileSync(path.join(spool, file), 'utf8')).notice.text, 'stalled');
  assert.equal(pushHanded({ status: 2 }, 'stalled again', o), false);
  assert.deepEqual(requests(), [file]);
});

// protects: a deployment name that cannot be read stopping the push instead of naming the repository
test('#2516 ownDeployment: the name, or undefined where the settings refuse it', () => {
  assert.equal(ownDeployment(), null);
  process.env.RT_DEPLOYMENT = 'Not A Name!';
  try {
    assert.equal(ownDeployment(), undefined);
  } finally {
    delete process.env.RT_DEPLOYMENT;
  }
});

// protects: a lock that cannot be written read as written, so a boot replays a resume it should not
test('#2516 keepFailure: null once written, the first line of the error cut at 120 otherwise', () => {
  const kept = /** @type {object[]} */ ([]);
  const fails = (/** @type {unknown} */ error) => () => {
    throw error;
  };
  assert.equal(keepFailure((f) => kept.push(f), { a: 1 }), null);
  assert.deepEqual(kept, [{ a: 1 }]);
  assert.equal(keepFailure(fails(new Error('disk full\nsecond line')), {}), 'disk full');
  assert.equal(keepFailure(fails('x'.repeat(200)), {}), 'x'.repeat(120));
});

// protects: a resume run under the wrong Claude config, or a dead resume reported without why or left unmarked
test('#2516 resumeEnvOf and diedAtOnce: the inherited config only without an account; a dead resume marked gone and said', () => {
  assert.deepEqual(resumeEnvOf({ account: 'a@example.com' }), {});
  assert.deepEqual(resumeEnvOf({ inherited: '/cfg' }), { env: { CLAUDE_CONFIG_DIR: '/cfg' } });
  const now = new Date('2026-12-17T10:20:30Z');
  const lock = { startedAt: '2026-12-17T09:00:00Z' };
  const resumed = { resumedAt: now.toISOString(), resumedBoot: 'b2', gone: undefined };
  const kept = /** @type {any[]} */ ([]);
  const keep = (/** @type {any} */ f) => kept.push(f);
  const boot = diedAtOnce(7, { lock, resumed, keep, now, made: { status: 0 } });
  assert.match(boot.why, /^Its one resume in this boot, at .+, did not stay up \(its session ended at once; #2257\)\.$/);
  assert.equal(boot.key, `7:${lock.startedAt}:${resumed.resumedAt}`);
  assert.deepEqual(kept, [{ ...resumed, gone: now.toISOString() }]);
  const made = { status: 1, stderr: 'no server running\nmore' };
  const unwritable = () => {
    throw new Error('read-only');
  };
  const byHand = diedAtOnce(7, { lock, resumed, keep: unwritable, now, made, how: { ref: '#2376' } });
  assert.match(byHand.why, new RegExp(`^Its resume by hand, at .+, did not stay up \\(tmux: ${firstLine(made)}; #2376\\)\\.$`));
});

// protects: a held start's report said nowhere while a channel took it, or its markup pushed to the phone
test('#2516 reportBy: reported where either channel took it, the push without bold or code marks', () => {
  const pushed = /** @type {string[]} */ ([]);
  const said = /** @type {string[]} */ ([]);
  const report = (/** @type {boolean} */ say, /** @type {boolean | null} */ push) => reportBy((b) => (said.push(b), say), (m) => (pushed.push(m), push));
  assert.equal(report(true, null)('k', '**held** at `start`'), 'reported');
  assert.equal(report(false, true)('k', 'x'), 'reported');
  assert.equal(report(false, null)('k', 'x'), 'reported nowhere');
  assert.equal(said[0], '⚠️ **held** at `start`');
  assert.equal(pushed[0], 'Train dispatcher: held at start');
});

// protects: the obsolete mark written for a folder that is no deployment, or its refusal not said
test('#2516 uninstall --obsolete: usage without a place, a refusal for a missing root or unreadable settings', () => {
  const lines = /** @type {string[]} */ ([]);
  const o = { env: { ...process.env }, home: process.env.HOME, say: (/** @type {string} */ l) => lines.push(l) };
  const dir = tmp('probe');
  assert.equal(uninstall(['--root', dir, '--obsolete', '  '], o), 64);
  assert.equal(uninstall(['--obsolete', 'host-2'], o), 64);
  assert.equal(uninstall(['--root', dir, '--obsolete', 'host-2', '--bogus'], o), 64);
  lines.length = 0;
  assert.equal(uninstall(['--root', path.join(dir, 'gone'), '--obsolete', 'host-2'], o), 2);
  assert.deepEqual(lines, [`uninstall: refused, nothing written: this checkout is not a deployment here (${path.join(dir, 'gone')} is not there)`]);
  lines.length = 0;
  assert.equal(uninstall(['--root', dir, '--obsolete', 'host-2'], o), 2);
  assert.deepEqual(lines, ['uninstall: refused, nothing written: this checkout is not a deployment here (no rational-trains.env)']);
  fs.writeFileSync(path.join(dir, 'rational-trains.env'), 'RT_NOT_A_KEY=1\n');
  lines.length = 0;
  assert.equal(uninstall(['--root', dir, '--obsolete', 'host-2'], o), 2);
  assert.match(lines[0], /^uninstall: refused, nothing written: this checkout is not a deployment here \(its settings cannot be read \(.*RT_NOT_A_KEY/);
});

// protects: a removal run without a root, or past a root that is not there, writing anything
test('#2516 uninstall: usage without a root, a refusal for a root that is not there', () => {
  const lines = /** @type {string[]} */ ([]);
  const o = { env: { ...process.env }, home: process.env.HOME, say: (/** @type {string} */ l) => lines.push(l) };
  assert.equal(uninstall(['--dry-run'], o), 64);
  assert.equal(uninstall(['--root', '/x', '--bogus'], o), 64);
  lines.length = 0;
  const gone = path.join(tmp('removal'), 'gone');
  assert.equal(uninstall(['--root', gone, '--dry-run'], o), 2);
  assert.deepEqual(lines, [`uninstall: refused, nothing written: ${gone} is not a git checkout's root`]);
});
