// A stand-in tmux for a failed update's session (#2678): its one session is a process that only waits, so no real server is reached.
import fs from 'node:fs';
import path from 'node:path';

/** It notes its words in $HOME/tmux/calls; a file beside it changes an answer: refuses, attached, or pane, which is what its screen shows. */
const TMUX = `#!/usr/bin/env node
const fs = require('node:fs');
const at = process.env.HOME + '/tmux/';
const args = process.argv.slice(2);
fs.appendFileSync(at + 'calls', JSON.stringify(args) + '\\n');
const pid = () => (fs.existsSync(at + 'pid') ? Number(fs.readFileSync(at + 'pid', 'utf8')) : null);
const has = args.find((a) => /^(has-session|new-session|capture-pane|kill-session|display-message)$/.test(a));
if (args[0] === '-V') console.log('tmux 3.4');
else if (has === 'new-session') {
  if (fs.existsSync(at + 'refuses')) { console.error('no server here'); process.exit(1); }
  const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
  child.unref();
  fs.writeFileSync(at + 'pid', String(child.pid));
  console.log(child.pid);
} else if (pid() === null) process.exit(1);
else if (has === 'capture-pane') console.log(fs.existsSync(at + 'pane') ? fs.readFileSync(at + 'pane', 'utf8') : '────────────────────\\n❯\\n────────────────────');
else if (has === 'display-message') console.log(fs.existsSync(at + 'attached') ? '1' : '0');
else if (has === 'kill-session') { process.kill(pid(), 'SIGKILL'); fs.rmSync(at + 'pid'); }
`;

/** Lays it in `home`. @param {string} home */
export function layTmux(home) {
  const [bin, at] = [path.join(home, 'bin/tmux'), path.join(home, 'tmux')];
  for (const d of [path.dirname(bin), at]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(bin, TMUX, { mode: 0o755 });
  fs.writeFileSync(path.join(at, 'calls'), '');
  return {
    bin,
    /** @param {string} name @param {string} [text] */
    say: (name, text = '') => fs.writeFileSync(path.join(at, name), text),
    /** @returns {string[][]} */
    calls: () => fs.readFileSync(path.join(at, 'calls'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)),
  };
}

/** Ends every session under `dir`, whatever its test did. @param {string} dir */
export function endTmux(dir) {
  for (const file of fs.globSync('**/tmux/pid', { cwd: dir })) {
    try {
      process.kill(Number(fs.readFileSync(path.join(dir, file), 'utf8')), 'SIGKILL');
    } catch {
      // It has ended.
    }
  }
}
