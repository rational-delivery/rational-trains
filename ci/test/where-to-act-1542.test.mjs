import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { systemRoot } from '../../lib/system-root.mjs';
import { telemetryView } from '../../train/ops/core/telemetry.mjs';
import { FIXTURE } from '../ops-layout.mjs';

const page = fs.readFileSync(path.join(systemRoot(), 'train/ops/index.html'), 'utf8');
const act = (findings) => telemetryView({ calls: { static_analysers: { ok: true, data: { branch: 'main', run_id: 'r1', findings }, ms: 1 } } }).act;
const tool = (t, o = {}) => ({ tool: t, kind: 'tool', status: 'ok', mode: 'enforce', count: null, ...o });
const rule = (t, r, count, baseline) => ({ tool: t, kind: 'rule', rule: r, status: 'ok', count, baseline, held: true });
const free = (t, r, count, baseline) => ({ ...rule(t, r, count, baseline), held: false });
const of = (a, t) => a.tools.find((x) => x.tool === t);

// protects: a rule read against a ratchet it does not have, or the wrong side of it
test('a rule is over, below or held against its baseline only where the ratchet holds it; any other is report', () => {
  const a = act([tool('eslint'), rule('eslint', 'a', 5, 4), rule('eslint', 'b', 3, 4), rule('eslint', 'c', 4, 4), tool('x'), free('x', 'd', 9, 2), rule('x', 'e', 7, null)]);
  assert.deepEqual(of(a, 'eslint').rules, [{ rule: 'a', count: 5, baseline: 4, state: 'over' }, { rule: 'b', count: 3, baseline: 4, state: 'below' }, { rule: 'c', count: 4, baseline: 4, state: 'held' }]);
  assert.deepEqual(of(a, 'x').rules.map((r) => r.state), ['report', 'report']);
});

// protects: a report rule drawn as "12 / 0" while its tooltip says no ratchet holds it (#1690)
test('a report rule carries no baseline, and the page draws the slash only for a rule the ratchet holds', () => {
  const a = act([tool('mutator', { mode: 'report' }), { ...free('mutator', 'survived', 12, 0), mode: 'report' }]);
  assert.deepEqual(of(a, 'mutator').rules, [{ rule: 'survived', count: 12, baseline: null, state: 'report' }]);
  assert.match(page, /\$\{r\.state !== 'report' && r\.baseline != null && r\.baseline !== r\.count \? ` <span class="rb">\/ /);
});

// protects: the rule that sets the card's state hidden behind "+ N more" by bigger rules at their ratchet (#1690)
test("the rules shown lead with the one deciding the card's state, then by count", () => {
  const a = act([tool('eslint'), rule('eslint', 'complexity', 900, 900), rule('eslint', 'max-lines', 500, 500), rule('eslint', 'max-depth', 300, 300), rule('eslint', 'max-params', 85, 88)]);
  assert.deepEqual([of(a, 'eslint').state, of(a, 'eslint').rules.map((r) => r.rule), of(a, 'eslint').more], ['below', ['max-params', 'complexity', 'max-lines'], 1]);
  const b = act([tool('knip'), rule('knip', 'u', 40, 50), rule('knip', 'e', 9, 50), rule('knip', 'f', 3, 2)]);
  assert.deepEqual(of(b, 'knip').rules.map((r) => [r.rule, r.state]), [['f', 'over'], ['u', 'below'], ['e', 'below']]);
});

// protects: a card's colour and words that disagree with its rules
test('a tool is over if any rule is, else below, else held when enforced, else report; the order over, below, held, report, clean', () => {
  const a = act([
    tool('knip', { mode: 'report' }), free('knip', 'k', 50, null),
    tool('crapper'), rule('crapper', 'c', 20, 20),
    tool('eslint'), rule('eslint', 'a', 10, 12), rule('eslint', 'b', 30, 30),
    tool('jscpd', { mode: 'report' }), free('jscpd', 'j', 900, null),
    tool('depcruise'), rule('depcruise', 'i', 5, 4), rule('depcruise', 'f', 1, 3),
    tool('gitleaks', { count: 0 }),
    { tool: 'lint', kind: 'class', rule: '(class)', status: 'measured', reason: 'eslint: 40 findings' },
    { tool: 'complexity', kind: 'class', rule: '(class)', status: 'measured', reason: 'crapper: 20 functions over CRAP 30; eslint: 10 findings' },
  ]);
  assert.deepEqual(a.tools.map((t) => [t.tool, t.state]), [['depcruise', 'over'], ['eslint', 'below'], ['crapper', 'held'], ['jscpd', 'report'], ['knip', 'report'], ['gitleaks', 'clean']]);
  assert.deepEqual([of(a, 'depcruise').over, of(a, 'depcruise').below, of(a, 'eslint').below], [1, 1, 1]);
  assert.deepEqual([a.run, a.branch, of(a, 'eslint').says, of(a, 'jscpd').says, of(a, 'jscpd').total], ['r1', 'main', 'lint; complexity', '', 900]);
});

// protects: a tool that found nothing drawn as a card, or one with work drawn as nothing found
test('a tool whose counts are all zero is clean; one at zero under a ratchet above zero is below, its ratchet to come down', () => {
  const a = act([tool('mutator', { mode: 'report' }), free('mutator', 'm', 0, null), tool('gitleaks'), rule('gitleaks', 'g', 0, 0), tool('knip'), rule('knip', 'u', 0, 3)]);
  assert.deepEqual(a.tools.map((t) => [t.tool, t.state, t.total]), [['knip', 'below', 0], ['mutator', 'clean', 0], ['gitleaks', 'clean', 0]]);
  assert.deepEqual(of(a, 'gitleaks').rules, [], 'a rule at zero with nothing to hold is not drawn');
});

// protects: a failed analyser's run drawn as clean, or its reason lost (the grill of 2026-11-24)
test('a run that did not measure keeps its status and reason, comes first, and is never clean; off is left out', () => {
  const a = act([
    tool('gitleaks', { count: 0 }),
    tool('semgrep', { status: 'did not run', reason: 'not installed' }),
    tool('osv', { status: 'invalid', reason: 'its baseline file could not be read' }), rule('osv', 'o', 0, 0),
    tool('rt-tsc', { status: 'not applicable', reason: 'not the root' }),
    tool('deps', { status: 'off', mode: 'off' }),
    tool('eslint'), rule('eslint', 'a', 3, 2),
  ]);
  assert.deepEqual(a.tools.map((t) => [t.tool, t.state]), [['semgrep', 'unmeasured'], ['osv', 'unmeasured'], ['rt-tsc', 'unmeasured'], ['eslint', 'over'], ['gitleaks', 'clean']]);
  assert.deepEqual([of(a, 'semgrep').status, of(a, 'semgrep').reason, of(a, 'osv').reason], ['did not run', 'not installed', 'its baseline file could not be read']);
  assert.equal(of(a, 'deps'), undefined);
});

// protects: an ok run whose enforced rule went uncounted, or that read no file, drawn as at the ratchet or clean
test('an ok run with an enforced rule not counted, or a metric files of 0, is unmeasured with its reason', () => {
  const a = act([
    tool('eslint'), rule('eslint', 'complexity:excess', null, 4), rule('eslint', 'a', 9, 9), rule('eslint', 'b', 8, 8), rule('eslint', 'c', 7, 7),
    tool('mutator', { mode: 'report', count: 0, reason: 'the tests failed before any mutant in x.mjs' }), { tool: 'mutator', kind: 'metric', rule: 'files', value: 0 },
    tool('knip', { count: 0 }), { tool: 'knip', kind: 'metric', rule: 'files', value: 40 },
  ]);
  assert.deepEqual(a.tools.map((t) => [t.tool, t.state, t.reason]), [
    ['eslint', 'unmeasured', 'not measured: complexity:excess'],
    ['mutator', 'unmeasured', 'measured no file: the tests failed before any mutant in x.mjs'],
    ['knip', 'clean', null],
  ]);
  assert.deepEqual(of(a, 'eslint').rules.map((r) => [r.rule, r.state]), [['complexity:excess', 'unmeasured'], ['a', 'held'], ['b', 'held']]);
});

// protects: a card that lists every rule, or loses count of those it hides
test('each tool keeps its three biggest rules, and more counts the rest', () => {
  const a = act([tool('eslint'), ...[1, 9, 4, 7, 2].map((n, i) => rule('eslint', `r${i}`, n, n))]);
  assert.deepEqual([of(a, 'eslint').rules.map((r) => r.count), of(a, 'eslint').more], [[9, 7, 4], 2]);
});

// protects: a block drawn from a run the page did not read
test('no static_analysers read gives no block', () => {
  assert.equal(telemetryView({ calls: {} }).act, null);
  assert.equal(telemetryView({ calls: { static_analysers: { ok: false, error: 'boom' } } }).act, null);
  assert.equal(telemetryView({ calls: { static_analysers: { pending: true } } }).act, null);
});

// protects: the block drawn under the Scorecard, or a count with no ratchet in its tooltip
test('the page draws Where to act above the Scorecard, each count with its ratchet in its tooltip', () => {
  assert.match(page, /\$\{actHtml\(T\.act\)\}\$\{scorecardHtml\(sc\)\}/);
  assert.match(page, /now \$\{nn\(r\.count\)\}, the ratchet \$\{nn\(r\.baseline\)\}: /);
  assert.match(page, /below it, the ratchet can come down to \$\{nn\(r\.count\)\}/);
  assert.match(page, /\.actc\.over\{border-left-color:var\(--red\)\} \.actc\.below\{border-left-color:var\(--green\)\} \.actc\.held\{border-left-color:var\(--faint\)\}/);
  assert.match(page, /Nothing found: /);
  const fx = telemetryView(JSON.parse(fs.readFileSync(FIXTURE, 'utf8'))).act;
  assert.deepEqual([...new Set(fx.tools.map((t) => t.state))], ['unmeasured', 'over', 'below', 'held', 'report', 'clean'], 'the fixture draws every state');
});
