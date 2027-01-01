import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { config, filesOf, HAND, tick } from '../../train/dispatch.mjs';
import { questionIn } from '../../train/question-wait.mjs';
import { promptAt, startupState } from '../../train/conductor-pane.mjs';
import { COMMENTED, issueSaid } from './fixtures/issue-gh.mjs';

const NOW = new Date('2026-12-16T10:00:00Z');
const NO_REPO = { head: () => 'c0ffee00'.padEnd(40, '0'), files: () => [], resolve: () => null, version: () => null };
const BOX = '────────────────────────────────\n❯ \n────────────────────────────────\n  ? for shortcuts\n';
const THEME = "╭──────────────────────────────╮\n│ ✻ Welcome to Claude Code      │\n╰──────────────────────────────╯\n Let's get started.\n Choose the text style that looks best with your terminal\n ❯ 1. Dark mode ✔\n   2. Light mode\n";
const UNFAMILIAR = ' Claude in Chrome extension detected\n Claude can now use the browser you have open.\n Press any key to continue\n';
const BODY = Array.from({ length: 45 }, (_, i) => `   export API_KEY_${i}=fixture-secret-${i}`);
const OPTIONS = [' ❯ 1. Yes', '   2. No (esc)'];
const permission = (inBody = [], options = OPTIONS) => [' Bash command', ...BODY, ...inBody, ' Do you want to proceed?', ...options, ''].join('\n');
const PERMISSION = permission();
const ASKING = '   read -p "Deploy now? (y/n)" answer';
const PROMPT_LIKE = {
  'a (y/n) line': [ASKING],
  'a question of its own': ['   Do you want to deploy fixture-secret-ask?'],
  'a confirm line': ['   echo "Enter to confirm fixture-secret-enter"'],
  'options of its own': ['   Do you want to deploy fixture-secret-opt?', '   1. Yes, fixture-secret-yes', '   2. No, fixture-secret-no'],
};
const WRAPPED = [' ❯ 1. Yes', "   2. Yes, and don't ask again for export commands in", '      /home/fixture/repo/.claude/worktrees/agent-1', '   3. No, and tell Claude what to do differently', '      (esc)'];
const FAR_WRAPPED = [' ❯ 1. Yes', "   2. Yes, and don't ask again for export commands in", ...Array.from({ length: 9 }, (_, i) => `      /home/fixture/repo/part-${i}`), '   3. No, and tell Claude what to do differently (esc)'];
const result = (status = 0, stdout = '') => ({ status, stdout, stderr: '', error: null });

/** A start whose pane shows `w.panes` one read after another, the last one standing; `waited` adds up the start's sleeps since its launch. */
function machine(panes) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'start-watch-2308-'));
  const checkout = path.join(home, 'primary');
  fs.mkdirSync(checkout);
  const c = config({ HOME: home, DISPATCH_CHECKOUT: checkout, DISPATCH_SIGNAL: 'SIGNAL', DISPATCH_GH: 'GH', DISPATCH_TMUX: 'TMUX', DISPATCH_GATE: 'GATE', DISPATCH_CLAUDE: '/fixture/claude', DISPATCH_START_CHECK_MS: '5000' });
  const w = { home, c, panes, said: true, up: false, state: 'ready', reads: 0, waited: 0, comments: [], notices: [] };
  const answers = {
    'GH view': () => result(0, issueSaid(`**Short name:** T\n**State:** ${w.state}\n`)),
    'GH comment': (_, opts) => (w.said ? (w.comments.push(opts.input), result(0, COMMENTED)) : result(1)),
    'SIGNAL --set-state': (args) => ((w.state = args[2]), result()),
    'SIGNAL ': () => result(4, '#698 🔴 red: 1. #708 (Cart 0.5.3) is running\n'),
    'TMUX has-session': () => result(w.up ? 0 : 1),
    'TMUX new-session': () => ((w.up = true), result()),
    'TMUX capture-pane': () => result(0, w.panes[Math.min(w.reads++, w.panes.length - 1)]),
    'TMUX list-windows': () => result(0, `${Math.floor(NOW.getTime() / 1000)} 0\n`),
  };
  const VERB = { GH: 1, SIGNAL: 0, TMUX: 2 };
  w.run = (cmd, args, opts = {}) => answers[`${cmd} ${args[VERB[cmd]] ?? ''}`]?.(args, opts) ?? result(1);
  w.start = () =>
    HAND.start(c, w.run, (m) => (w.said && w.notices.push(m), w.said), 708, '🟢', { dry: false, now: NOW, sleep: (ms) => (w.waited += ms), repo: () => NO_REPO, go: null });
  w.tick = (now) => tick({ c, run: w.run, notify: (m) => (w.said && w.notices.push(m), w.said), sleep: () => {}, now, repo: () => NO_REPO, journal: () => {} });
  w.done = () => fs.rmSync(home, { recursive: true, force: true });
  return w;
}

test('[2308-ffe017] a first-run dialog that appears after the five-second check is reported on the train and to the owner within a minute', () => {
  const w = machine(['', '✻ Starting…\n', THEME]);
  try {
    const line = w.start();
    assert.match(line, /^STARTED #708/);
    assert.match(line, /HELD at a dialog at its start \("✻ Welcome to Claude Code"\); reported/);
    assert.ok(w.waited <= 60_000, `reported ${w.waited} ms after the launch`);
    const report = w.comments.find((x) => x.startsWith('⚠️'));
    assert.match(report, /#708's conductor stands at a dialog at its start\*\* \(\d+ s after its launch\): its pane shows "✻ Welcome to Claude Code"/);
    assert.ok(w.notices.some((m) => /^Train dispatcher: #708's conductor stands at a dialog at its start .*"✻ Welcome to Claude Code"/.test(m)), 'the owner is pushed');
    const wait = questionIn(w.c.stateDir);
    assert.equal(wait?.train, 708, 'status readers see the conductor waiting at it');
    assert.match(wait.what, /Dark mode|Welcome/);
  } finally {
    w.done();
  }
});

test('[2308-ffe017] an unfamiliar dialog, with no option or key line the dispatcher knows, is reported once it stands', () => {
  const w = machine(['', UNFAMILIAR]);
  try {
    const line = w.start();
    assert.match(line, /HELD at a dialog at its start \("Claude in Chrome extension detected"\)/);
    assert.ok(w.waited <= 60_000);
    assert.equal(w.comments.filter((x) => x.startsWith('⚠️')).length, 1);
    assert.match(JSON.stringify(JSON.parse(fs.readFileSync(filesOf(w.c).state, 'utf8')).prompt), /"waits":true.*"saidAt"/);
  } finally {
    w.done();
  }
});

test('[2308-ffe017] a slow start, its screen changing until the input box, is no dialog, and the input box ends the watch at once', () => {
  const slow = machine(['', '✻ Starting… 1s\n', '✻ Starting… 6s\n', '✻ Starting… 11s\n', BOX]);
  const ready = machine([BOX]);
  try {
    assert.doesNotMatch(slow.start(), /HELD/);
    assert.equal(slow.reads, 5, "the start's own check, then the watch's reads up to the input box");
    assert.deepEqual(slow.comments.filter((x) => x.startsWith('⚠️')), []);
    assert.equal(questionIn(slow.c.stateDir), null);
    assert.doesNotMatch(ready.start(), /HELD/);
    assert.equal(ready.reads, 2);
    assert.equal(ready.waited, 5000, 'the input box at the first check costs the start no wait');
  } finally {
    slow.done();
    ready.done();
  }
});

test('[2308-ffe017] a start that never settles is watched for its first minute only, and reported as no dialog', () => {
  const w = machine(Array.from({ length: 40 }, (_, i) => `✻ Starting… ${i}s\n`));
  try {
    assert.doesNotMatch(w.start(), /HELD/);
    assert.ok(w.waited <= 60_000, `watched ${w.waited} ms`);
    assert.deepEqual(w.comments.filter((x) => x.startsWith('⚠️')), []);
  } finally {
    w.done();
  }
});

test('[2308-ffe017] a start\'s screen: a session that has begun is ready, whatever stands under it; a dialog before it is one', () => {
  assert.equal(startupState(BOX).state, 'ready');
  assert.equal(startupState('').state, 'blank');
  assert.equal(startupState(THEME).state, 'dialog');
  assert.equal(startupState(UNFAMILIAR).state, 'still');
  assert.equal(startupState(`${BOX} Do you want to proceed?\n ❯ 1. Yes\n   2. No\n`).state, 'ready', 'a question under the input box is the session\'s, not its start\'s');
  assert.equal(startupState(PERMISSION).state, 'ready');
  assert.equal(startupState('● Bash(ls)\n  ⎿  Running…\n').state, 'ready');
});

test('[2308-ffe017] the dispatcher reports through any host: a stand-in that is not Claude, and one that has nothing to watch', () => {
  const other = machine([BOX]);
  const none = machine([BOX]);
  try {
    other.c.conductorHost = { prepare: () => ({ applicable: false }), observe: () => ({ applicable: true, state: 'dialog', first: 'Pick a colour scheme', key: 'Pick a colour scheme', stand: 'x' }) };
    none.c.conductorHost = { prepare: () => ({ applicable: false }), observe: () => ({ applicable: false }) };
    assert.match(other.start(), /HELD at a dialog at its start \("Pick a colour scheme"\); reported/);
    assert.match(other.comments.find((x) => x.startsWith('⚠️')), /its pane shows "Pick a colour scheme"/);
    assert.equal(other.reads, 1, "the start's own check alone: Claude's pane reader is not the stand-in's");
    assert.equal(fs.existsSync(path.join(other.home, '.claude.json')), false, "a host that prepares nothing gets no Claude profile");
    assert.doesNotMatch(none.start(), /HELD/);
    assert.deepEqual(none.comments.filter((x) => x.startsWith('⚠️')), []);
  } finally {
    other.done();
    none.done();
  }
});

// protects: [2308-ffe017] a permission prompt the start watch took for a start's dialog: a command's body posted, and the No it is owed never given
test('[2308-ffe017] a permission prompt at the start is left to the question watch: nothing of its command is said, and no question is kept for it', () => {
  const w = machine(['', PERMISSION]);
  try {
    const line = w.start();
    assert.doesNotMatch(line, /HELD|fixture-secret/);
    assert.ok(![...w.comments, ...w.notices].some((x) => x.includes('fixture-secret')), 'no line of the command leaves the pane');
    assert.equal(questionIn(w.c.stateDir), null, 'the tick\'s question watch answers it No, as before');
  } finally {
    w.done();
  }
});

// protects: [2308-ffe017] an unfamiliar start dialog's wait lost at the next tick, while its conductor still stands there
test('[2308-ffe017] an unfamiliar dialog the start reported stays the question its conductor waits at while it stands, and goes with it', () => {
  const w = machine(['', UNFAMILIAR]);
  try {
    assert.match(w.start(), /HELD at a dialog at its start/);
    assert.match(w.tick(new Date(NOW.getTime() + 20 * 60_000)), /still at a question \("Claude in Chrome extension detected"\)/);
    assert.equal(questionIn(w.c.stateDir)?.train, 708, 'the next tick keeps it');
    assert.equal(w.comments.filter((x) => x.startsWith('⚠️')).length, 1, 'said once');
    w.panes = [BOX];
    w.tick(new Date(NOW.getTime() + 40 * 60_000));
    assert.equal(questionIn(w.c.stateDir), null, 'its input box ends the wait');
  } finally {
    w.done();
  }
});

// protects: [2308-ffe017] an unfamiliar start dialog said by no channel, then dropped by the question watch's own write and never said again
test('[2308-ffe017] an unfamiliar dialog no channel took is said again by the question watch, and stays the question after it is said', () => {
  const w = machine(['', UNFAMILIAR]);
  const at = (minutes) => new Date(NOW.getTime() + minutes * 60_000);
  try {
    w.said = false;
    assert.match(w.start(), /HELD at a dialog at its start .*reported nowhere/);
    assert.match(w.tick(at(30)), /at a question for \d+ min \("Claude in Chrome extension detected"\): said nowhere/);
    w.said = true;
    assert.match(w.tick(at(60)), /SAID #708's conductor is at a question/);
    assert.match(w.comments.join('\n'), /Claude in Chrome extension detected/);
    assert.match(w.tick(at(90)), /still at a question \("Claude in Chrome extension detected"\)/);
    assert.equal(questionIn(w.c.stateDir)?.train, 708, 'still the wait status readers see');
  } finally {
    w.done();
  }
});

// protects: #2517 a long command's own "(y/n)" line taken for a start's dialog, a line of its body quoted as the dialog's first
test('#2517 a long command with a prompt-like line of its own is a permission prompt: ready, never a dialog', () => {
  const asked = { key: 'Escape', command: null, question: 'Do you want to proceed?' };
  for (const [name, lines] of Object.entries(PROMPT_LIKE)) {
    assert.equal(startupState(permission(lines)).state, 'ready', name);
    assert.deepEqual(promptAt(permission(lines)).permission, asked, name);
  }
  assert.equal(startupState(permission([ASKING], WRAPPED)).state, 'ready', 'an option wrapped onto the next lines');
  assert.deepEqual(promptAt(permission([ASKING], WRAPPED)).permission, { ...asked, key: '3' }, 'its No read by its number');
  assert.equal(startupState(permission([ASKING], FAR_WRAPPED)).state, 'ready', 'an option wrapped onto many lines');
  assert.deepEqual(promptAt(permission([ASKING], FAR_WRAPPED)).permission, asked, 'its No found however far the options wrap');
});

const FIXTURES = {
  'the input box': BOX,
  'the theme dialog': THEME,
  'an unfamiliar screen': UNFAMILIAR,
  'a long command': PERMISSION,
  'a command whose options wrap': permission([ASKING], WRAPPED),
  'a command whose options wrap onto many lines': permission([ASKING], FAR_WRAPPED),
  ...Object.fromEntries(Object.entries(PROMPT_LIKE).map(([name, lines]) => [`a command with ${name}`, permission(lines)])),
};
/** @param {unknown} v @returns {string[]} */
const strings = (v) => (typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : []);

// protects: #2517 a credential in a command a permission pane shows, published by the start's report, its line, the owner's push or the state file
test('#2517 no start report, said line, push or state-file value carries a line of a command\'s body, for every fixture of the start watch', () => {
  const body = [...BODY, ...Object.values(PROMPT_LIKE).flat()].map((l) => l.trim());
  for (const [name, pane] of Object.entries(FIXTURES)) {
    const w = machine(['', pane]);
    try {
      const said = [w.start(), w.tick(new Date(NOW.getTime() + 60 * 60_000))];
      const file = filesOf(w.c).state;
      const kept = fs.existsSync(file) ? strings(JSON.parse(fs.readFileSync(file, 'utf8'))) : [];
      const out = [...said, ...w.comments, ...w.notices, ...kept].map(String);
      assert.deepEqual(body.filter((l) => out.some((o) => o.includes(l))), [], name);
      assert.ok(!out.some((o) => o.includes('fixture-secret')), name);
    } finally {
      w.done();
    }
  }
});
