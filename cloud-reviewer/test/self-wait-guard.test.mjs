import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { guard, REFUSAL } from '../../hooks/self-wait-guard.mjs';
import { promptText } from '../../lib/prompts.mjs';
import { selfMatchingWait } from '../../lib/self-matching.mjs';
import { briefText, checkBrief, findSelfWaits } from '../../train/brief-check.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const ROOT = systemRoot();
const HOOK = path.join(ROOT, 'hooks/self-wait-guard.mjs');
const INCIDENT = 'until ! pgrep -f "claude-pr.mjs --pr 1580 --effort" >/dev/null; do sleep 15; done';
const call = (command, tool = 'Bash') => JSON.stringify({ session_id: 's', hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { command, description: 'd' } });
const hook = (input) => spawnSync(process.execPath, [HOOK], { input, encoding: 'utf8', timeout: 30_000 });

// protects: a self-matching wait is refused before it runs, with the route; a plain query, a PID wait and -A run
test('[1843-fa8b05] #1586 the guard: a wait that finds its own shell is refused with the route, everything else runs', () => {
  for (const c of [INCIDENT, 'until ! pgrep -f "x y" >/dev/null; do sleep 15; done', 'pkill -f foo && echo foo', "until ! pgrep -f '[c]laude-pr|reviewer' >/dev/null; do sleep 15; done"]) {
    const r = hook(call(c));
    assert.equal(r.status, 2, c);
    assert.equal(r.stderr, `${REFUSAL}\n`);
    assert.equal(r.stdout, '');
  }
  assert.match(REFUSAL, /node rational-trains\/train\/wait-for\.mjs --pid <p> --timeout 10m/);
  assert.match(REFUSAL, /node rational-trains\/train\/wait-for\.mjs --line <text> --in <log> --timeout 10m/);
  assert.doesNotMatch(REFUSAL, /kill -0|wait <pid>|\buntil\b|\bwhile\b|\bsleep\b/);
  assert.ok(!REFUSAL.includes('1580'), 'the refusal never repeats the command');
  const passes = ["pgrep -f '[x] y'", 'wait 123', 'pgrep -f x', 'until ! kill -0 4242; do sleep 20; done', 'until ! pgrep -Af foo; do echo foo; sleep 15; done', 'until ! pgrep --ignore-ancestors --full foo; do echo foo; sleep 15; done', 'until ! pgrep -f "open; do sleep 5; done'];
  for (const c of passes) assert.deepEqual([hook(call(c)).status, guard(call(c))], [0, null], c);
  for (const input of [call(INCIDENT, 'Monitor'), '', 'not json', '{"tool_name":"Bash","tool_input":{}}', 'null']) assert.deepEqual([hook(input).status, guard(input)], [0, null], input);
});

test('[1843-fa8b05] the train templates teach one bounded wait', () => {
  for (const name of ['autopilot-train.md', 'ambulance-train.md']) {
    for (const dir of ['.github/ISSUE_TEMPLATE', 'train/setup/templates']) {
      const text = fs.readFileSync(path.join(ROOT, dir, name), 'utf8');
      const line = text.split('\n').find((line) => line.startsWith('- **How to wait for anything else**'));
      assert.ok(line, `${dir}/${name}`);
      assert.match(line, /node rational-trains\/train\/wait-for\.mjs/);
      for (const target of ['--pid <n>', '--file <path>', '--line <text> --in <log>', '--pr <n> --check <name>', '--timeout <duration>']) assert.ok(line.includes(target), target);
      assert.doesNotMatch(text, /until ! kill -0|wait <pid>|\b(?:until|while)\b[^\n]*\bdo sleep\b/);
    }
  }
});

test('[1843-5f5653] both train templates match their shipped copies byte for byte', () => {
  for (const name of ['autopilot-train.md', 'ambulance-train.md']) {
    assert.deepEqual(fs.readFileSync(path.join(ROOT, '.github/ISSUE_TEMPLATE', name)), fs.readFileSync(path.join(ROOT, 'train/setup/templates', name)), name);
  }
});

// protects: the hook reaches every conductor and lane of this repository, and nothing machine-wide is changed
test("#1586 this repository's .claude/settings.json runs the guard before every Bash call", () => {
  const settings = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude/settings.json'), 'utf8'));
  assert.deepEqual(settings.disabledMcpjsonServers, ['trains']);
  const [entry, ...more] = settings.hooks.PreToolUse;
  assert.deepEqual([entry.matcher, more.length], ['Bash', 0]);
  assert.deepEqual(entry.hooks, [{ type: 'command', command: 'node "$CLAUDE_PROJECT_DIR/hooks/self-wait-guard.mjs"', timeout: 10 }]);
});

// protects: R1SK1 and R1SK2 of #1527, a wrapper's option value and a pkill option read as the command or a signal
test("#1586 the matcher: a wrapper's option values and pkill's own options", () => {
  for (const c of ['until ! sudo -u andy pgrep -f "x"; do sleep 5; done', 'until ! timeout -s KILL 5 pgrep -f "x"; do sleep 5; done', 'until ! nice -n 10 pgrep -f x; do sleep 5; done', 'until ! timeout --signal KILL 5 pgrep -f x; do sleep 5; done', 'pkill -U 1000 -f foo && echo foo']) assert.equal(selfMatchingWait(c), true, c);
  for (const c of ['until ! pkill -A -f foo; do echo foo; sleep 1; done', 'until ! sudo -u andy pgrep -Af x; do sleep 5; done']) assert.equal(selfMatchingWait(c), false, c);
  assert.equal(selfMatchingWait('pkill -HUP -f foo && echo foo'), true, 'a signal name is still a signal');
});

// protects: [1836-875fef] a wrapper's cluster with its value inside (`-k5s`) taking the command after it as that value
test('[1836-875fef] a wrapper cluster takes the next word only when its value letter is its last', () => {
  for (const c of ['until ! timeout -k5s 10 pgrep -f x; do sleep 5; done', 'until ! timeout -k5s pgrep -f x; do sleep 5; done', 'until ! timeout -sKILL 5 pgrep -f x; do sleep 5; done', 'until ! sudo -Eu andy pgrep -f x; do sleep 5; done', 'until ! nice -n10 pgrep -f x; do sleep 5; done']) assert.equal(selfMatchingWait(c), true, c);
  assert.equal(selfMatchingWait('until ! sudo -Eu andy pgrep -Af x; do sleep 5; done'), false, 'the next word after -Eu is its value, andy, and pgrep still the command');
});

// protects: every lane is told the rule, and a brief that runs such a wait never starts a lane
test('#1586 the lane brief carries the rule, and brief-check refuses a body that runs a self-matching wait', () => {
  const brief = briefText({ car: '1586', title: 'T', branch: 'feat/1586-x', version: '0.7.36', body: 'THE BODY\n', primary: '/srv/work/x', appDir: '.', manager: 'npm', work: '/srv/lanes/work', template: promptText('lane/brief') });
  assert.ok(brief.includes('- never pgrep -f or pkill -f with a pattern that is in the same command (an until or while loop, &&, a subshell): it matches its own shell and never ends (#1586).'));
  assert.deepEqual(findSelfWaits(brief), [], 'the rule itself runs nothing');
  const real = fs.readFileSync(path.join(ROOT, 'cloud-reviewer/test/fixtures/lane-brief-1742.md'), 'utf8');
  assert.deepEqual(findSelfWaits(real), []);
  const body = ['Wait on a PID: `until ! kill -0 4242; do sleep 20; done`, or `pgrep -f \'[c]laude-pr.mjs --pr 123\'`.', `- then run \`${INCIDENT}\``, '```', 'until ! pgrep -f "x y"', 'do', '  sleep 5', 'done', '```', '1. pkill -f foo && echo foo', "it's prose with `pgrep -f` in it"].join('\n');
  assert.deepEqual(findSelfWaits(body), [2, 4, 9]);
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-1586-'));
  try {
    const file = path.join(d, 'brief.md');
    fs.writeFileSync(file, briefText({ car: '1586', title: 'T', branch: 'feat/1586-x', version: '0.7.36', body, primary: '/srv/work/x', appDir: '.', manager: 'npm', work: '/srv/lanes/work', template: promptText('lane/brief') }));
    const r = checkBrief(file);
    assert.equal(r.code, 3);
    assert.equal(r.lines.length, 4);
    assert.match(r.lines.at(-1), /^brief: 3 self-matching wait\(s\); write the body again to wait on a PID or the line a script prints, and check again \(#1586\)\.$/);
    assert.ok(!r.lines.join('\n').includes('1580'), 'lines, never the command');
    const cli = spawnSync(process.execPath, [path.join(ROOT, 'train/brief-check.mjs'), file], { encoding: 'utf8' });
    assert.equal(cli.status, 3);
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});
