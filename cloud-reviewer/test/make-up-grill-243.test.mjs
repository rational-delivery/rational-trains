import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { grillPrompt, lintMakeUp, makeUpComment } from '../../train/plan-lint.mjs';
import { planOf } from '../../train/dispatch.mjs';
import { GRILL_HEADING, grillOf } from '../../train/grill.mjs';
import { fakeTracker } from '../../lib/code-host/fake.mjs';
import { portsAt, sourceHost } from '../../lib/code-host/hosts.mjs';
import { commentsSaid } from '../../ci/test/fixtures/issue-gh.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';

const root = productRoot();
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

const tableOf = (n) => ['| # | car | depends on | touches | developer effort | status |', '|---|---|---|---|---|---|', ...Array.from({ length: n }, (_, i) => `| ${i + 1} | #${11 + i}: car | — | \`a/${i}.mjs\` | | ⏳ |`)].join('\n');

function factsOf(n, { kind = 'standard', state = 'draft', last = {}, ...extra } = {}) {
  const body = tableOf(n);
  const plan = planOf(body, 1900);
  const cars = Object.fromEntries(plan.order.map((c) => [c, { title: `car ${c}`, body: 'A car.', open: true, effort: 'medium', size: { lines: 40 }, refused: [], labels: ['P2', 'rational-trains'], milestone: 'Phase 5', onBoard: true, status: 'Todo' }]));
  Object.assign(cars[plan.order.at(-1)], last);
  const version = kind === 'cart' ? '0.5.49.1' : '0.5.50';
  return { train: 1900, head: { state, stateWord: state, kind, version, kindRefusal: null, shortName: 'Grill', manual: 'none' }, whatsNew: { found: true, text: 'x' }, lanes: 3, lanesWhy: null, body, collaborators: [], milestone: 'Phase 5', plan, subIssues: plan.order.map((number) => ({ number, open: true })), cars, outside: {}, vehicles: [], prs: [], check: { head: 'f'.repeat(16), stale: [], unplaced: [], version: { main: '0.5.49.0' } }, files: [], ...extra };
}

const go = (r) => r.sections.find((s) => s.name === 'Before the go').items.map((i) => `${i.level} ${i.text}`);
const GRILLED = { body: `${GRILL_HEADING}, 2026-11-03\n\n**Verdict:** GO WITH CHANGES: 3 verified P1/P2 applied\n\n| finding | verdict | change |` };

// protects: the grill comment reads ✅ with its date and verdict, its absence ⚠️ on a standard train only, and neither refuses
test('#243 the grill item', () => {
  const grilled = lintMakeUp(factsOf(3, { grill: GRILLED }));
  assert.deepEqual(go(grilled), ['ok grilled 2026-11-03: GO WITH CHANGES: 3 verified P1/P2 applied']);
  const none = lintMakeUp(factsOf(3, { grill: null }));
  assert.deepEqual(go(none), ['warn not grilled yet: train-groom step 9']);
  assert.equal(none.ready, true);
  assert.match(makeUpComment(none), /^### 🧾 Make-up: ready for the go$/m);
  assert.match(go(lintMakeUp(factsOf(3, { grill: { unread: 'HTTP 502' } })))[0], /^warn the grill comment could not be read \(HTTP 502\)/);
  assert.deepEqual(go(lintMakeUp(factsOf(3, { kind: 'cart', grill: null }))), []);
  assert.deepEqual(go(lintMakeUp(factsOf(3, { kind: 'ambulance', grill: null }))), []);
  assert.deepEqual(go(lintMakeUp(factsOf(3, { state: 'running', grill: null }))), [], 'a train that has run is read as it stands');
  assert.deepEqual(go(lintMakeUp(factsOf(3))), [], 'a stand-in that never read the comments');
});

// protects: a train of five cars or more with no smoke car is asked whether it is one feature; a smoke car is named; neither refuses
test('#243 the whole-train smoke item', () => {
  const bare = lintMakeUp(factsOf(6));
  assert.deepEqual(go(bare), ['warn no whole-train smoke car: is this train one feature? (train-groom step 1)']);
  assert.equal(bare.ready, true);
  assert.deepEqual(go(lintMakeUp(factsOf(6, { last: { title: 'The update, end to end' } }))), ['info #16 (The update, end to end), the last car, walks the train end to end: its whole-train smoke']);
  assert.equal(go(lintMakeUp(factsOf(6, { last: { body: 'Runs the smoke over the whole path.' } })))[0].slice(0, 9), 'info #16 ');
  assert.deepEqual(go(lintMakeUp(factsOf(4))), []);
  assert.deepEqual(go(lintMakeUp(factsOf(6, { kind: 'cart' }))), []);
  assert.deepEqual(go(lintMakeUp({ ...factsOf(6), body: undefined })), [], 'facts read without bodies');
});

// protects: makeUpOf's grill read takes the latest grill comment, says none, and turns a failed read into a reason, never a throw
test('#243 grillOf', () => {
  const asked = [];
  const answer = (out) => portsAt(sourceHost, 'o/r', { gh: (args) => (asked.push(args), out) }).tracker;
  assert.deepEqual(grillOf(answer(commentsSaid([`${GRILL_HEADING}, old`, GRILLED.body, `quoted: ${GRILL_HEADING}`].map((body, id) => ({ id, body })))), 1900), GRILLED);
  assert.equal(asked[0][2], 'repos/o/r/issues/1900/comments?per_page=100');
  assert.equal(grillOf(answer(''), 1900), null);
  assert.deepEqual(grillOf(fakeTracker({ fail: { comments: 'HTTP 403\nmore' } }), 1900), { unread: 'HTTP 403' });
});

// protects: --grill-prompt prints the tool's own prompt with the brief folder's absolute path last, and refuses a missing folder or company
test('#243 plan-lint.mjs --grill-prompt', () => {
  const brief = fs.mkdtempSync(path.join(os.tmpdir(), 'grill-'));
  const run = (...args) => spawnSync(process.execPath, [path.join(systemRoot(), 'train/plan-lint.mjs'), ...args], { encoding: 'utf8' });
  const r = run('--grill-prompt', brief);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `${read(`${systemPrefix()}prompts/grill/plan.txt`)}${brief}\n`);
  assert.equal(grillPrompt(brief), r.stdout);
  for (const bad of [['--grill-prompt', path.join(brief, 'none')], ['--grill-prompt', brief, '--json'], ['--grill-prompt', brief, '--train', '1']]) assert.equal(run(...bad).status, 64, bad.join(' '));
  fs.rmSync(brief, { recursive: true, force: true });
});

// protects: step 9 and the smoke rule are in both copies of the skill, with Codex and the same-model fallback at high, and the prompt carries its rules
test('#243 the skill, the prompt and the page', () => {
  const skill = read(`${systemPrefix()}skills/train-groom/SKILL.md`);
  assert.equal(skill, read('.claude/skills/train-groom/SKILL.md'));
  assert.match(skill, /^### 9\. The grill: an independent read of the plan against the code, before the go$/m);
  for (const said of ['node rational-trains/cloud-reviewer/codex-run.mjs --grill <train> --cwd <worktree> < prompt.txt', 'claude -p --model <that model> --effort high --safe-mode --restricted --tools Read,Grep,Glob', '**The whole-train smoke** (#243)', '### 🔥 Grill of the plan', '**Verdict:**']) assert.ok(skill.includes(said), said);
  const prompt = read(`${systemPrefix()}prompts/grill/plan.txt`);
  for (const said of ['P1 and P2 only', '`file:line`', 'is discarded', 'Known issues', 'GO, GO WITH CHANGES', 'NO GO', 'whole-train smoke']) assert.ok(prompt.includes(said), said);
  assert.match(read('docs/designs/train-dispatcher.md'), /^- \*\*Before the go\*\* \(#243\)/m);
});
