import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';
import { trainDetail } from '../../train/ops/core/model.mjs';
import { qualityDetail, qualityTrends, qualityView } from '../../train/ops/core/quality.mjs';

const TRAIN = 39;
const page = fs.readFileSync(path.join(systemRoot(), 'train/ops/index.html'), 'utf8');

/** The page's own cost cell, tags out. */
function saidOf(/** @type {unknown} */ cost) {
  const esc = page.match(/^const esc = .*/m)?.[0];
  const body = page.match(/^function costHtml\(c\) \{\n[\s\S]*?^\}/m)?.[0];
  assert.ok(esc && body && page.includes('<dt>cost</dt><dd>${costHtml(d.cost)}</dd>'), 'the panel draws its cost through costHtml');
  const html = new Function(`${esc}\n${body}\nreturn costHtml;`)()(cost);
  return html.replaceAll('</span><span class="u">', ' · ').replace(/<[^>]*>/g, '');
}

const car = (/** @type {number} */ n, /** @type {number | null} */ toPay = null, /** @type {number | null} */ cost = null, /** @type {number | null} */ api = null) => ({ car: n, values: { 'To Pay (USD)': toPay, 'Cost (USD)': cost, 'API price (USD)': api } });
const row = (/** @type {number} */ n, parts = {}) => ({ train: TRAIN, car: n, usd: null, review_usd: 0.24, test_usd: 0, session_usd: null, ...parts });
const idle = (/** @type {number} */ from, /** @type {number} */ to) => Array.from({ length: to - from + 1 }, (_, i) => car(from + i));

function costOf(/** @type {any[]} */ cars, /** @type {any[]} */ rows = []) {
  const status = { trains: [{ train: TRAIN, state: 'running', kind: 'standard', cars: [] }], costs: { trains: [], cars: rows } };
  return trainDetail({ calls: { status: { ok: true, data: { status } }, board: { ok: true, data: { trains: [{ train: TRAIN, cars }] } } } }, TRAIN).cost;
}

// protects: subscription reviews shown as money paid, a train with no whole price shown as priced
test("[2595-7a76db] two cars with subscription reviews and no session price: nothing paid, $0.48 at API prices, 0 of 10 complete", () => {
  const cost = costOf([car(1, 0, 0.238), car(2, 0, 0.238), ...idle(3, 10)], [row(1), row(2)]);
  assert.deepEqual(cost, {
    to_pay: { usd: 0, known: 2, unknown: 8 }, reviews_tests: { usd: 0.48, known: 2, unknown: 8 }, api: { usd: null, known: 0, unknown: 10 },
    missing: [{ part: 'developer session', cars: 2 }], priced: 0, of: 10,
  });
  const said = saidOf(cost);
  assert.doesNotMatch(said, /paid/);
  assert.equal(said, 'nothing to pay on the cars (2 of 10 cars) · $0.48 reviews and tests, at API prices (2 of 10 cars) · API-equivalent unknown · partial: 0 of 10 cars complete; missing: developer session (2 cars)');
});

// protects: "paid" read from the reviews-and-tests sum
test('[2595-bd6447] platform-key reviews of $1.20 read "$1.20 paid on the cars" from To Pay alone, whatever the reviews and tests cost', () => {
  assert.match(saidOf(costOf([car(1, 1.2, 3, 5)])), /^\$1\.20 paid on the cars · \$3\.00 reviews and tests, at API prices · /);
  assert.match(saidOf(costOf([car(1, 1.2)])), /^\$1\.20 paid on the cars · reviews and tests unknown · API-equivalent unknown · partial/, 'money owed is shown with no other figure known');
  assert.match(saidOf(costOf([car(1, null, 3, 5)])), /^to pay unknown · /);
});

// protects: [2657-8862b4] a whole train read as partial, its total lost, or "nothing to pay" said of more than its cars
test('[2595-a743bf] every car with an API price: the API-equivalent total and no "partial"', () => {
  const said = saidOf(costOf([car(1, 0, 1, 4), car(2, 0, 2, 6.5)]));
  assert.equal(said, 'nothing to pay on the cars · $3.00 reviews and tests, at API prices · $10.50 API-equivalent');
});

// protects: a train nobody priced read as $0
test('[2595-189c15] no cost recorded reads "not recorded yet (null, not 0)", a PR with no review yet included', () => {
  for (const cars of [idle(1, 3), [car(1, 0), ...idle(2, 3)], []]) {
    assert.equal(costOf(cars), null);
    assert.equal(saidOf(costOf(cars)), 'not recorded yet (null, not 0)');
  }
});

// protects: a missing part guessed where the snapshot's cost row does not say it
test('the missing part is named only where the cost row says it; the test author is what is left', () => {
  const cost = costOf([car(1, 0, 1), car(2, 0, 1), car(3, 0, 1), car(4, 0, 1), car(5, 0, 1, 2)], [
    row(1), row(2, { session_usd: 3 }), row(3, { test_usd: null, session_usd: 3 }), row(4, { review_usd: null, test_usd: null }), row(5),
  ]);
  assert.deepEqual(cost.missing, [{ part: 'developer session', cars: 1 }, { part: 'test author', cars: 1 }, { part: 'tests', cars: 1 }]);
  assert.match(saidOf(cost), /partial: 1 of 5 cars complete; missing: developer session \(1 car\), test author \(1 car\), tests \(1 car\)$/);
  assert.match(saidOf(costOf([car(1, 0, 1)])), /partial: 0 of 1 cars complete$/);
});

const split = (/** @type {number} */ n, /** @type {number | null} */ session, parts = {}) => ({ car: n, review_cost_usd: 0.5, test_cost_usd: 0, session_cost_usd: session, ...parts });
/** An arrived train with this cost_per_car answer. */
const rawSplit = (/** @type {any[]} */ cars) => ({ calls: { board: { ok: true, data: { trains: [{ train: TRAIN, state: 'arrived', cars: cars.map((c) => car(c.car)) }] } }, costs_by_train: { [TRAIN]: { ok: true, data: { cars } } } } });

/** The Quality view's own "Cost per car" words, tags out. */
function splitSaid(/** @type {any[]} */ cars) {
  const d = qualityDetail(rawSplit(cars), TRAIN);
  const helpers = ['money', 'sumOf'].map((name) => page.match(new RegExp(`^const ${name} = .*`, 'm'))?.[0]).join('\n');
  const words = page.match(/Cost per car, by part(\$\{d\.costs \? `.*? : ''\})<\/div>/)?.[1];
  assert.ok(words, 'the page says the cost split beside its chart');
  return new Function('d', 'testsWord', `${helpers}\nreturn \`${words}\`;`)(d, () => 'tests').replace(/<[^>]*>/g, '');
}

// protects: an unknown session cost printed as $0.00, or a partial sum read as the whole
test('[2657-9a50b9] the cost split prints a part nobody knows as a dash and a partial sum with the cars it leaves out', () => {
  assert.equal(splitSaid([split(1, null), split(2, null)]), ' · tests $0.00, reviews $1.00, sessions —');
  assert.equal(splitSaid([split(1, 3), split(2, null)]), ' · tests $0.00, reviews $1.00, sessions $3.00 +1 unknown');
  assert.equal(splitSaid([split(1, 3), split(2, 4, { review_cost_usd: null, test_cost_usd: null })]), ' · tests $0.00 +1 unknown, reviews $0.50 +1 unknown, sessions $7.00');
});

// protects: a car whose test or review cost is unknown counted as $0 in the train's row and its trends
test('a partly known test or review cost is marked in the train row, and its trend averages the cars that have one', () => {
  const raw = rawSplit([split(1, 3, { test_cost_usd: 2 }), split(2, 3, { test_cost_usd: null, review_cost_usd: null }), split(3, 3, { test_cost_usd: 4 })]);
  const cell = page.match(/^ +<td class="num">(\$\{sumOf\(r\.tests_usd, .*\})<\/td>$/m)?.[1];
  const helpers = ['money', 'sumOf'].map((name) => page.match(new RegExp(`^const ${name} = .*`, 'm'))?.[0]).join('\n');
  const html = new Function('r', `${helpers}\nreturn \`${cell}\`;`)(qualityView(raw).trains[0]);
  assert.equal(html.replace(/<[^>]*>/g, ''), '$6.00 +1 unknown');
  const point = (/** @type {string} */ key) => qualityTrends(raw).find((s) => s.key === key)?.points[0];
  assert.deepEqual([point('tests_usd_per_car').v, point('tests_usd_per_car').priced], [3, '2/3']);
  assert.deepEqual([point('reviews_usd_per_car').v, point('reviews_usd_per_car').priced], [0.5, '2/3']);
  assert.match(point('reviews_usd_per_car').partial, /^1 of 3 cars have no price/);
});

// protects: the Quality view's train rows naming the figures by other words, or a partial sum there read as the whole
test("the Quality view's train rows use the panel's words, and each sum says how many cars it leaves out", () => {
  assert.match(page, /<th title="reviews and tests, at API prices">reviews and tests<\/th><th [^>]*>to pay<\/th><th [^>]*>API-equivalent<\/th>/);
  const cars = [car(1, 1.2, 3, 5), car(2, null, 1), car(3, 0), { ...car(4), why: { 'Cost (USD)': 'a car with no PR: the writer leaves it empty, never 0' } }];
  const [r] = qualityView({ calls: { board: { ok: true, data: { trains: [{ train: TRAIN, cars }] } } } }).trains;
  const helpers = ['money', 'sumOf'].map((name) => page.match(new RegExp(`^const ${name} = .*`, 'm'))?.[0]).join('\n');
  const row = page.match(/^ +<td class="num"[^>]*>\$\{bar\(r\.cost, maxCost\)\}.*\n.*$/m)?.[0];
  const html = new Function('r', 'bar', 'maxCost', 'n0', `${helpers}\nreturn \`${row}\`;`)(r, () => '', 1, () => '');
  assert.deepEqual([...html.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((m) => m[1].replace(/<[^>]*>/g, '')), ['$4.00 +1 unknown', '$1.20 +1 unknown', '$5.00 +2 unknown', '']);
});
