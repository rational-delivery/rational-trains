import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { LABEL_PREFIX } from '../../lib/launchd.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { TAG } from '../../train/dispatch-cron.mjs';

const TW = path.join(systemRoot(), 'train', 'watch', 'tw');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tw-732-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

// A tmux that keeps its windows in a JSON file: no server is started, and no live session is read.
const FAKE_TMUX = `#!/usr/bin/env node
const fs = require('fs');
const file = process.env.FAKE_TMUX;
const s = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { next: 1, windows: [], log: [] };
const at = process.argv.indexOf('-L') + 2;
const a = process.argv.slice(at);
s.log.push(a.join(' '));
s.flags = [...new Set([...(s.flags ?? []), process.argv.slice(2, at).join(' ')])];
const opt = (f) => a[a.indexOf(f) + 1];
const save = () => fs.writeFileSync(file, JSON.stringify(s));
const win = () => s.windows.find((w) => w.id === opt('-t'));
switch (a[0]) {
  case 'has-session': save(); process.exit(s.windows.length ? 0 : 1);
  case 'list-windows': for (const w of s.windows) console.log(w.id + '\\t' + (w.key ?? '')); break;
  case 'new-session': case 'new-window': {
    if (a[0] === 'new-window' && !s.windows.length) process.exit(1);
    const w = { id: '@' + s.next++, name: opt('-n'), command: a.at(-1) };
    s.windows.push(w);
    console.log(w.id);
    break;
  }
  case 'set-option': if (a[1] === '-w') win().key = a.at(-1); break;
  case 'rename-window': win().name = a.at(-1); break;
  case 'kill-window': s.windows = s.windows.filter((w) => w.id !== opt('-t')); break;
  case 'kill-server': s.windows = []; break;
}
save();
`;

/** A system folder with a stand-in train-watch and a config.mjs that answers systemName from `names`. @param {string} at @param {Record<string, string>} names */
function system(at, names = {}) {
  fs.mkdirSync(path.join(at, 'train', 'watch'), { recursive: true });
  fs.mkdirSync(path.join(at, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(at, 'train', 'watch', 'train-watch'), '#!/bin/sh\n', { mode: 0o755 });
  fs.writeFileSync(path.join(at, 'lib', 'config.mjs'), `const n = ${JSON.stringify(names)}[process.argv[2] === 'repoName' ? 'repo' : process.env.RT_DEPLOYMENT ?? ''];\nif (n) console.log(n); else process.exit(1);\n`);
  return at;
}

/** @param {string} name @param {string[]} cron */
function machine(name, cron = []) {
  const home = path.join(dir, name);
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'tmux'), FAKE_TMUX, { mode: 0o755 });
  const crontab = path.join(home, 'crontab.txt');
  fs.writeFileSync(crontab, cron.join('\n'));
  fs.writeFileSync(path.join(bin, 'crontab'), `#!/bin/sh\ncat '${crontab}'\n`, { mode: 0o755 });
  const state = path.join(home, 'tmux.json');
  const env = { PATH: process.env.PATH, HOME: home, FAKE_TMUX: state, RT_DEPLOYMENT: 'not-this-one' };
  const tw = (/** @type {string[]} */ args, /** @type {Record<string, string>} */ more = {}) => spawnSync('bash', [TW, ...args], { encoding: 'utf8', timeout: 60_000, env: { ...env, ...more } });
  const tmux = () => (fs.existsSync(state) ? JSON.parse(fs.readFileSync(state, 'utf8')) : { windows: [], log: [] });
  return { home, crontab, tw, tmux };
}

const line = (/** @type {string} */ sh, /** @type {string | null} */ d) => `4-59/20 * * * * ${sh} --tick >> /l 2>&1  ${TAG}${d ? `, deployment ${d}` : ''}`;

// protects: tw's own copy of the schedule's shape drifting from what dispatch-cron.mjs and launchd.mjs write
test('#732 the tag and the LaunchAgent label tw reads are the ones the schedule writes', () => {
  const text = fs.readFileSync(TW, 'utf8');
  assert.ok(text.includes(`TAG='${TAG}'`));
  assert.ok(text.includes(`LABEL=${LABEL_PREFIX}.dispatcher\n`));
  assert.equal(fs.statSync(TW).mode & 0o100, 0o100, 'tw is not executable by its owner');
});

// protects: a window per hard-coded path, which a worktree's rename broke (#494), and a name typed by hand
test('#732 tw -l finds every dispatcher in the schedule, in its order, once each, named by its display name, from no path of its own', () => {
  const first = system(path.join(dir, 's', 'rt-dispatcher', 'rational-trains'), { '': 'ACME' });
  const named = system(path.join(dir, 's', "it's here", 'rt-dispatcher-rt'), { rt: 'RT' });
  const bare = system(path.join(dir, 's', 'rt-dispatcher-rd', 'rational-trains'));
  const m = machine('list', [
    line(`${first}/train/dispatch.sh`, null),
    `# ${line('/old/train/dispatch.sh', 'old')}`,
    line(`'${named.replace(/'/g, "'\\''")}/train/dispatch.sh'`, 'rt'),
    line('/s/elsewhere/train/dispatch.sh', 'rt'),
    line(`${bare}/train/dispatch.sh`, 'rd'),
    line('/nowhere/train/dispatch.sh', 'gone'),
    '*/2 * * * * /x/reaper.py  # #611 browser reaper',
  ]);
  const r = m.tw(['-l']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split('\n'), [
    `ACME\t-\t${first}/train/watch/train-watch`,
    `RT\trt\t${named}/train/watch/train-watch`,
    `rd\trd\t${bare}/train/watch/train-watch`,
  ]);
});

// protects: tw on a Mac, whose dispatchers are LaunchAgents and have no crontab line
test('#732 on macOS the dispatchers are read from their LaunchAgents', () => {
  const first = system(path.join(dir, 'mac', 'a'), { '': 'Shop' });
  const other = system(path.join(dir, 'mac', 'b'));
  const m = machine('mac');
  const agents = path.join(m.home, 'Library', 'LaunchAgents');
  fs.mkdirSync(agents, { recursive: true });
  fs.writeFileSync(path.join(agents, `${LABEL_PREFIX}.dispatcher.plist`), `${first}/train/dispatch.sh\n`);
  fs.writeFileSync(path.join(agents, `${LABEL_PREFIX}.dispatcher.other.plist`), `${other}/train/dispatch.sh\n`);
  fs.writeFileSync(path.join(agents, `${LABEL_PREFIX}.watchdog.plist`), '/x/watchdog.sh\n');
  fs.writeFileSync(path.join(m.home, 'bin', 'plutil'), '#!/bin/sh\n[ "$2" = ProgramArguments ] && [ "$3" = json ] && printf \'["%s","--tick"]\' "$(head -n 1 "$6")"\n', { mode: 0o755 });
  const r = m.tw(['-l'], { RT_PLATFORM_STANDIN: 'darwin' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split('\n'), [`Shop\t-\t${first}/train/watch/train-watch`, `other\tother\t${other}/train/watch/train-watch`]);
});

// protects: a deployment installed later missing from the dashboard, and a removed one's window left running
test('#732 tw start opens one window per deployment, pinned to it; a later start adds a new deployment and closes a removed one', () => {
  const a = system(path.join(dir, 'start', 'a'), { '': 'ACME' });
  const b = system(path.join(dir, 'start', 'b'), { b: 'B' });
  const c = system(path.join(dir, 'start', 'c'));
  const m = machine('start', [line(`${a}/train/dispatch.sh`, null), line(`${b}/train/dispatch.sh`, 'b')]);
  const r = m.tw(['start']);
  assert.equal(r.status, 0, r.stderr);
  const once = m.tmux();
  assert.deepEqual(once.windows.map((/** @type {any} */ w) => [w.name, w.key]), [['ACME', `-|${a}/train/watch/train-watch`], ['B', `b|${b}/train/watch/train-watch`]]);
  assert.match(once.windows[0].command, /^while true; do RT_DEPLOYMENT='' timeout --foreground 1h \S+\/a\/train\/watch\/train-watch; rc=\$\?;/);
  assert.match(once.windows[1].command, /RT_DEPLOYMENT=b timeout --foreground 1h \S+\/b\/train\/watch\/train-watch;/);
  assert.ok(once.log.includes('bind-key -n q detach-client') && once.log.includes('bind-key -n Escape detach-client'));
  assert.ok(once.log.includes('set-option -g status-right  Ctrl+b 1-2 · q leaves '));
  fs.writeFileSync(m.crontab, [line(`${b}/train/dispatch.sh`, 'b'), line(`${c}/train/dispatch.sh`, 'c')].join('\n'));
  assert.equal(m.tw(['start']).status, 0);
  const twice = m.tmux();
  assert.deepEqual(twice.windows.map((/** @type {any} */ w) => [w.id, w.name]), [['@2', 'B'], ['@3', 'c']]);
  assert.equal(m.tw(['stop']).status, 0);
  assert.deepEqual(m.tmux().windows, []);
});

// protects: #1184 a shell with no UTF-8 locale, where tmux drew every bar and symbol as _
test('#1184 tw starts and attaches its tmux with UTF-8 forced, whatever the shell\'s locale', () => {
  const a = system(path.join(dir, 'utf8', 'a'), { '': 'ACME' });
  const m = machine('utf8', [line(`${a}/train/dispatch.sh`, null)]);
  const r = m.tw([], { LANG: '', LC_ALL: '', LC_CTYPE: '' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(m.tmux().flags, ['-u -L watch']);
  assert.ok(m.tmux().log.includes('attach -t watch'));
});

const TERM_DIM = /^term_dim\(\) \{\n[\s\S]*?\n\}$/m.exec(fs.readFileSync(path.join(systemRoot(), 'train', 'watch', 'train-watch'), 'utf8'))?.[0];

/** term_dim's answer, its stdout a pipe, with no terminal of its own (setsid) and a tput that answers 80 as macOS's does. @param {string} dim @param {Record<string, string>} env */
function dimOf(dim, env) {
  const bin = fs.mkdtempSync(path.join(dir, 'tput-'));
  fs.writeFileSync(path.join(bin, 'tput'), '#!/bin/sh\necho 80\n', { mode: 0o755 });
  const child = spawn('bash', ['-c', `${TERM_DIM}\nterm_dim ${dim} | cat`], { detached: true, env: { PATH: `${bin}:${process.env.PATH}`, ...env } });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  return new Promise((resolve) => child.on('close', () => resolve(out.trim())));
}

// protects: #1184 the frame laid out 80 wide in a 186-column pane: tput inside $(…) asked a pipe and answered terminfo's 80
test('#1184 train-watch reads its width from the terminal, never from a tput that has a pipe for its stdout', async () => {
  assert.ok(TERM_DIM);
  assert.equal(await dimOf('cols', { COLUMNS: '186' }), '186');
  assert.equal(await dimOf('lines', { LINES: '27' }), '27');
  assert.equal(await dimOf('cols', {}), '80');
  if (spawnSync('script', ['--version']).status !== 0 || process.platform !== 'linux') return;
  const sh = path.join(dir, 'term-dim.sh');
  fs.writeFileSync(sh, `${TERM_DIM}\nterm_dim cols | cat; term_dim lines | cat\n`);
  const tty = spawnSync('script', ['-qec', `stty cols 186 rows 28; bash '${sh}'`, '/dev/null'], { encoding: 'utf8', env: { PATH: process.env.PATH, COLUMNS: '50', LINES: '10' } });
  assert.deepEqual(tty.stdout.trim().split(/\r?\n/), ['186', '28']);
});

// protects: a dashboard that stays blank, or opens an empty server, with no dispatcher or no tmux to run it
test('#732 with no dispatcher installed tw says there is nothing to watch; without tmux it gives the install command', () => {
  const m = machine('empty');
  const r = m.tw(['start']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no deployment's dispatcher is installed on this machine/);
  const bin = path.join(dir, 'bare-bin');
  fs.mkdirSync(bin, { recursive: true });
  for (const t of ['bash', 'node', 'dirname', 'awk', 'grep', 'tr', 'uname', 'cat']) {
    const at = spawnSync('bash', ['-c', `command -v ${t}`], { encoding: 'utf8' }).stdout.trim();
    if (at) fs.symlinkSync(at, path.join(bin, t));
  }
  fs.rmSync(path.join(m.home, 'bin', 'tmux'));
  const none = m.tw([], { PATH: bin });
  assert.equal(none.status, 1);
  assert.match(none.stderr, /^tw needs tmux, which is not installed here: (sudo apt|brew) install tmux$/m);
  assert.equal(m.tw(['what']).status, 64);
});
