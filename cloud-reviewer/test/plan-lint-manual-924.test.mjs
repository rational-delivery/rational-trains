// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { journalSteps, lintMakeUp } from '../../train/plan-lint.mjs';
import { ingestSteps, stepMark } from '../../train/render.mjs';
import { TAIL_MARK, tailCheck, tailItems } from '../../train/manual-tail.mjs';
import { config, makeUpOnStart } from '../../train/dispatch.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const LINT = path.join(systemRoot(), 'train/plan-lint.mjs');
const NOW = '2026-11-10T12:00:00.000Z';
const M4 = "after the release: add RT_RAILGUN_BASELINE_REPO=omicron-soft/example-org.github.io to the rational-trains.env of the first product's checkout and of the factory's (#874; unset, the #1085 baseline part of check-views reads not applicable)";
const said = (text) => tailCheck(text).map((i) => `${i.level} ${i.text}`);
const step = (stepId, title, over = {}) => ({ stepId, train: 841, status: 'open', issue: 841, ordinal: 4, title, why: null, blocks: null, owner: 'owner', ts: null, recordedAt: null, source: 'manual-step', ...over });

// protects: 841:m4 told the owner to put a project-level key into rational-trains.env, which the loader refuses
test('#924 841:m4 replayed: the wrong file, the right one named, and the update migration', () => {
  const [m4] = tailCheck(M4);
  assert.equal(m4.level, 'error');
  assert.match(m4.text, /^RT_RAILGUN_BASELINE_REPO goes into rational-trains\.env, a local-level file, .* its file is rational-trains\.product\.conf\b/);
  assert.match(m4.text, /ship it as an update migration \(instructions\/release\.md\)/);
  assert.deepEqual(said('after the release: set RT_GCP_PROJECT=none in rational-trains.env'), ['ok RT_GCP_PROJECT goes into rational-trains.env, a file of its level (local)']);
  assert.match(said('add RT_RAILGUN_BASELINE_REPO=a/b to rational-trains.product.conf')[0], /^error RT_RAILGUN_BASELINE_REPO is set by hand in rational-trains\.product\.conf: ship it as an update migration/);
  assert.match(said("echo 'RT_CLAUDE_ACCESS=api-key' >> rational-trains.product.conf")[0], /^error RT_CLAUDE_ACCESS goes into rational-trains\.product\.conf, a project-level file, .* its file is rational-trains\.env\b/);
});

// protects: a name no tool reads is a ⚠️ (#972), a non-setting written into a file is refused, in a command's environment it passes
test('#924 an unknown name, and a NOT_SETTINGS name in a command and in a file', () => {
  assert.match(said('RT_NOPE_THING=1 in rational-trains.env')[0], /^warn RT_NOPE_THING: no tool reads it/);
  assert.match(said('`RT_NOPE_THING=1 node x.mjs`')[0], /^warn RT_NOPE_THING: no tool reads it/);
  assert.deepEqual(said('run `RT_TEST_WORKERS=2 node --test cloud-reviewer/test/x.test.mjs`'), [], 'a known name in a command environment');
  assert.match(said('write RT_TEST_WORKERS=2 into rational-trains.env')[0], /^error RT_TEST_WORKERS is not a setting .*: no file may set it, rational-trains\.env included/);
  assert.deepEqual(said('the lane reads RT_TEST_WORKERS'), [], 'a non-setting in prose');
});

// protects: RT_DEPLOYMENT is the checkout's alone (checkoutOnly), while the loader lets an empty value through
test('#924 checkoutOnly: RT_DEPLOYMENT in ~/.config/rt-train/', () => {
  assert.match(said('put RT_DEPLOYMENT=second into ~/.config/rt-train/dispatch.env')[0], /^error RT_DEPLOYMENT goes into ~\/\.config\/rt-train\/dispatch\.env, .* only the deployment checkout's rational-trains\.env/);
  assert.equal(tailCheck('`RT_DEPLOYMENT=` in ~/.config/rt-train/dispatch.env')[0].level, 'ok', 'an empty value unsets, as the loader allows');
  assert.equal(tailCheck('RT_DEPLOYMENT=second in rational-trains.env')[0].level, 'ok');
});

// protects: a key named in prose, with no file, passes the make-up with a warning
test('#924 a key in prose passes with a ⚠️; a step with one file reads its fenced lines into it', () => {
  assert.match(said('check that RT_GCP_PROJECT is right')[0], /^warn RT_GCP_PROJECT is named with no file to put it in/);
  assert.match(said('RT_RAILGUN_BASELINE_REPO=a/b, by hand')[0], /^error RT_RAILGUN_BASELINE_REPO is a project-level key, set by a step: ship it as an update migration/);
  assert.equal(tailCheck('Add to rational-trains.env:\n```\nRT_SUPABASE_DEV=abcdefghijklmnopqrst\n```')[0].level, 'ok');
  assert.equal(tailCheck('Add to rational-trains.env:\n```\nRT_RAILGUN_BASELINE_REPO=a/b\n```')[0].level, 'error');
});

const facts = (over = {}) => ({
  ...over,
  train: 889,
  head: { kind: 'standard', state: 'draft', stateWord: 'draft', version: '0.7.23', shortName: 'Own Quality', manual: 'none', ...over.head },
  whatsNew: { found: true, text: 'x' },
  lanes: 3,
  lanesWhy: undefined,
  milestone: null,
  plan: { order: [], depends: {}, touches: {}, cells: {}, noTouchesCell: [] },
  subIssues: [],
  cars: {},
  vehicles: [],
  prs: [],
  check: { head: 'c0ffee00', stale: [], unplaced: [], version: { main: '0.7.22' } },
  files: [],
  manualSteps: over.manualSteps,
  manualStepsUnread: over.manualStepsUnread,
});
const tail = (r) => r.sections.find((s) => s.name === 'The manual tail').items;

// protects: the make-up reads the Manual line and the journal's open steps; an unreadable journal is said, never empty
test('#924 the make-up: the Manual line and the journal-only steps', () => {
  assert.deepEqual(tail(lintMakeUp(facts(), { board: false })), [], 'a tail that names no setting');
  const red = lintMakeUp(facts({ manualSteps: [step('841:m4', M4), step('841:m5', M4.replace('RT_RAILGUN', 'RT_X'), { status: 'done' })] }), { board: false });
  assert.equal(red.ready, false);
  assert.deepEqual(tail(red).map((i) => i.level), ['error']);
  assert.match(tail(red)[0].text, /^`841:m4`: RT_RAILGUN_BASELINE_REPO goes into rational-trains\.env/);
  const prose = lintMakeUp(facts({ head: { manual: 'after the release: check RT_GCP_PROJECT' } }), { board: false });
  assert.deepEqual(tail(prose).map((i) => i.level), ['warn']);
  assert.equal(prose.errors, lintMakeUp(facts(), { board: false }).errors, 'a ⚠️ adds no error');
  assert.match(tail(lintMakeUp(facts({ manualStepsUnread: 'no token for the journal' }), { board: false }))[0].text, /could not be read \(no token for the journal\)/);
  assert.deepEqual(tailItems({ manual: null, steps: [], unread: null }), []);
});

// protects: the journal adapter's rows arrive as plain arrays, and a failed read is never an empty tail
test('#924 journalSteps: rows, none, and an unreadable journal', async () => {
  const rows = [step('841:m4', M4)];
  const read = async () => ({ trains: new Map(), steps: new Map([[841, rows]]) });
  const got = await journalSteps(841, { read, token: () => 't' });
  assert.deepEqual(JSON.parse(JSON.stringify(got)), { manualSteps: rows });
  assert.deepEqual(await journalSteps(842, { read, token: () => 't' }), { manualSteps: [] });
  assert.deepEqual(await journalSteps(841, { read: async () => { throw new Error('journal down'); }, token: () => 't' }), { manualStepsUnread: 'journal down' });
});

// protects: the dispatcher's stand-in path asks the child for the journal's steps, and the child lints serialized ones
test('#924 the dispatcher stand-in path: --journal, and a journal-only step in the facts', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tail-924-'));
  try {
    const file = path.join(home, 'facts.json');
    fs.writeFileSync(file, JSON.stringify({ ...facts({ manualSteps: [step('841:m4', M4)] }), checksOff: [] }));
    const r = spawnSync(process.execPath, [LINT, '--stand-in', file, '--json', '--journal'], { encoding: 'utf8', timeout: 60_000 });
    assert.equal(r.status, 1, r.stderr);
    const out = JSON.parse(r.stdout.trim().split('\n').at(-1));
    assert.match(tail(out)[0].text, /^`841:m4`: RT_RAILGUN_BASELINE_REPO goes into rational-trains\.env.*rational-trains\.product\.conf/);
    const c = config({ HOME: home, DISPATCH_CHECKOUT: '/repo/primary', DISPATCH_SOURCE: home, DISPATCH_SIGNAL: 'SIGNAL', DISPATCH_GH: 'GH', DISPATCH_TMUX: 'TMUX', DISPATCH_CLAUDE: '/x/claude', DISPATCH_START_CHECK_MS: '0' });
    const calls = [];
    const run = (cmd, args) => {
      calls.push(args);
      if (cmd === 'GH') return { status: 0, stdout: '{"labels":[],"url":"https://github.com/o/r/issues/889"}\n', stderr: '' };
      return { status: 0, stdout: '{"train":889,"ready":true,"errors":0,"warnings":0,"sections":[]}\n', stderr: '' };
    };
    makeUpOnStart(c, run, 889, { repo: { fetched: 'yes' }, read: () => facts() });
    assert.ok(calls.some((a) => String(a[0]).endsWith('plan-lint.mjs') && a.includes('--stand-in') && a.at(-1) === '--journal'), JSON.stringify(calls));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

const closeOut = (boxes) => ['- [ ] **7. The owner\'s steps between trains**: every machine-wide change.', ...boxes, '- [ ] **8. Next.**'].join('\n');

// protects: the close-out's step 7 is read whole (continuation lines, fences), marked or not, and from the journal too
test('#924 the close-out renders the check under each open step, from its whole current text', () => {
  const body = closeOut(['  - [ ] after the release, add it:', '    ```', '    RT_RAILGUN_BASELINE_REPO=a/b >> rational-trains.env', '    ```', '  - [x] done: RT_NOPE_DONE=1 in rational-trains.env']);
  const first = ingestSteps({ train: 841, closeOut: 906, body, steps: [], now: NOW });
  const lines = first.body.split('\n');
  const settingsCheck = (l) => l.includes(TAIL_MARK) && l.includes('(#924)');
  const at = lines.findIndex(settingsCheck);
  assert.ok(at > 0, first.body);
  assert.match(lines[at], /^ {4}❌ RT_RAILGUN_BASELINE_REPO goes into rational-trains\.env.*rational-trains\.product\.conf.*\(#924\) <!-- tail-check -->$/);
  assert.equal(lines[at - 1], '    ```', 'under the step, after its fence');
  assert.equal(lines.filter(settingsCheck).length, 1, 'a ticked step is not checked');
  assert.equal(lines.filter((l) => l.includes('(#959)')).length, 1, '#959 #1135: the open step of kind setting, not the ticked one');
  assert.equal(ingestSteps({ train: 841, closeOut: 906, body: first.body, steps: first.steps, now: NOW }).body, first.body, 'rendered again, the same body');

  const edited = first.body.replace('RT_RAILGUN_BASELINE_REPO=a/b >> rational-trains.env', 'RT_GCP_PROJECT=none >> rational-trains.env');
  const again = ingestSteps({ train: 841, closeOut: 906, body: edited, steps: first.steps, now: NOW });
  assert.equal(again.body.split('\n').some(settingsCheck), false, 'fixed after ingestion: the line goes');
  const wrong = ingestSteps({ train: 841, closeOut: 906, body: first.body.replace(/\n.*\(#924\) <!-- tail-check -->/, '').replace('>> rational-trains.env', '>> ~/.config/rt-train/dispatch.env'), steps: first.steps, now: NOW });
  assert.match(wrong.body, /❌ RT_RAILGUN_BASELINE_REPO goes into ~\/\.config\/rt-train\/dispatch\.env/, 'edited after ingestion: checked as it reads now');

  const journal = step('841:m4', M4);
  const only = ingestSteps({ train: 841, closeOut: 906, body: closeOut(['  - [x] none']), steps: [journal], now: NOW });
  const mine = only.body.split('\n');
  const box = mine.findIndex((l) => l.includes(stepMark('841:m4')));
  assert.match(mine[box + 1], /^ {4}❌ RT_RAILGUN_BASELINE_REPO goes into rational-trains\.env/, 'a journal-only step, under its box');
});
