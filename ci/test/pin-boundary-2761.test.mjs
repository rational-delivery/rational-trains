// @ts-check
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { carSide, copyEdits, itemPlace, layoutOf, recordIn, SIDE_LABELS, sideOf, TOP, treeFiles } from '../../lib/boundary.mjs';
import { LAID_MANIFEST } from '../../lib/laid.mjs';
import { lay } from '../../lib/lay.mjs';
import { PIN_FILE } from '../../lib/pin.mjs';
import { COPY_FILE, SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { planOf } from '../../train/dispatch.mjs';
import { checkPlan, gitRepo } from '../../train/plan-check.mjs';
import { lintMakeUp } from '../../train/plan-lint.mjs';
import { noteRefusal } from '../../train/queue-notes.mjs';
import { EXIT, sidesReport } from '../../train/touches.mjs';
import { installRelease, pinned, putAll } from './fixtures/laid-release.mjs';

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pin-boundary-2761-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const tmp = (/** @type {string} */ name) => fs.mkdtempSync(path.join(dir, `${name}-`));
/** @param {string} cwd @param {string[]} args */
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const GATE = 'rational-trains/train/gate.sh';
const RELEASE = { 'train/gate.sh': '#!/bin/sh\n', 'lib/boundary.mjs': 'export {};\n' };
const OWN = { 'apps/web/src/a.jsx': 'a\n', 'docs/README.md': 'd\n' };
const TREE = [GATE, 'rational-trains/lib/boundary.mjs', ...Object.keys(OWN)];
const PINNED = [...TREE, PIN_FILE];
const COPIED = [...TREE, COPY_FILE];
const PRODUCT = SIDE_LABELS.product;

const HEAD = '| # | car | depends on | touches | developer effort | status |\n|---|---|---|---|---|---|';
const planWith = (/** @type {string[]} */ ...rows) => [HEAD, ...rows.map((touches, i) => `| ${i + 1} | #${901 + i}: a car | — | ${touches} | high (issue) | ⏳ |`)].join('\n');

/** The make-up's items for one car, `touches` its cell. @param {string} label @param {string[]} files */
function madeUp(label, files) {
  const car = { title: 'a tool', open: true, effort: 'high', size: { lines: 50 }, refused: [], labels: ['P2', label], milestone: 'Phase 5', onBoard: true, status: 'Todo' };
  const head = { state: 'draft', stateWord: 'draft', kind: 'standard', kindWord: 'standard', version: '0.6.5', kindRefusal: null, shortName: 'Pin', manual: 'none' };
  const r = lintMakeUp({ train: 900, head, whatsNew: { found: true, text: 'x' }, lanes: 3, milestone: 'Phase 5', plan: planOf(planWith('`apps/web/src/a.jsx`'), 900), subIssues: [{ number: 901, open: true }], cars: { 901: car }, outside: {}, vehicles: [], prs: [], check: { head: 'abc', stale: [], unplaced: [], version: { main: '0.6.4' } }, files });
  return r.sections.find((/** @type {any} */ s) => s.name === 'The cars').items;
}

// protects: [2761-86f3b6] a car of a pinned product labelled the system's, or one planned inside the laid folder, starting (unit)
test("in a pinned product every car takes the product's label, and the system's label and a touch in the laid folder are held by name", () => {
  assert.deepEqual([TOP[PIN_FILE].side, TOP[PIN_FILE].planned, layoutOf(PINNED), recordIn([...PINNED, COPY_FILE])], ['product', true, 'copy', PIN_FILE]);
  assert.equal(sideOf(PIN_FILE, PINNED).side, 'product');
  assert.match(sideOf(GATE, PINNED).why, /here the product's own: the tree holds rational-trains\.pin$/);
  assert.equal(carSide(['docs/designs/train-lanes.md', 'apps/web/src/a.jsx'], PINNED).side, 'product');

  const plan = planWith('`apps/web/src/a.jsx`, `rational-trains.pin`', '`docs/designs/train-lanes.md`');
  const sides = (/** @type {string} */ text, /** @type {string} */ label) => sidesReport({ plan: text, files: PINNED, labelsOf: () => [label] });
  assert.equal(sides(plan, PRODUCT).code, EXIT.clear, sides(plan, PRODUCT).lines.join('\n'));
  const system = sides(plan, SIDE_LABELS.system);
  assert.equal(system.code, EXIT.held);
  assert.ok(system.lines.includes(`!! #902: labelled rational-trains, and this product holds the system as a release named by rational-trains.pin: there is no system side here, so it takes ${PRODUCT}; the system's own changes are made in its repository`), system.lines.join('\n'));

  const laid = sides(planWith('`apps/web/src/a.jsx`', '`rational-trains/train/gate.sh`, `rational-trains/ci/**`, `rational-trains.copy`, `rational-trains.pin`'), PRODUCT);
  assert.equal(laid.code, EXIT.held);
  assert.deepEqual(laid.lines.filter((l) => l.startsWith('!!') || l.startsWith('==')), ["!! #902: `rational-trains/train/gate.sh`, `rational-trains/ci/**` in the folder laid from the release `rational-trains.pin` names: git ignores it, so no commit carries the change; it belongs in the system's repository, and a release brings it here"]);
  assert.equal(laid.lines.at(-1), 'sides: HOLD: #902 touches the laid folder; take those touches out before the train is formed');

  assert.deepEqual(madeUp(PRODUCT, PINNED).map((/** @type {any} */ i) => i.level), ['ok']);
  const [label] = madeUp(SIDE_LABELS.system, PINNED);
  assert.deepEqual([label.level, label.text], ['error', `#901 (a tool): labelled \`rational-trains\`, and this product holds the system as a release named by \`rational-trains.pin\`: no system side here, it takes \`${PRODUCT}\``]);
});

// protects: a pinned product's car told of a copy its product does not hold (unit)
test("the queue's note refusals name the pin", () => {
  const refusal = (/** @type {string[]} */ brought) => noteRefusal({ target: 'train/0.6.5', issue: 9, side: 'product', brought, textOf: () => '', copy: true, record: PIN_FILE });
  assert.equal(refusal(['changelog.d/9.md']), null);
  assert.match(String(refusal(['rational-trains/changelog.d/9.md'])), /^rational-trains\/changelog\.d\/9\.md is in the folder laid from the release rational-trains\.pin names, which makes no system release here: /);
  assert.match(String(refusal([])), /this product holds the system as a release named by rational-trains\.pin, so every car's note is the product's$/);
});

// protects: [2761-0d9047] a product with a committed copy held or worded as a pinned one (unit)
test('a product with a copy alone keeps its record, its refresh and its words', () => {
  assert.equal(recordIn(COPIED), COPY_FILE);
  assert.deepEqual([copyEdits([GATE], COPIED), copyEdits([GATE, COPY_FILE], COPIED)], [[GATE], []]);
  const r = sidesReport({ plan: planWith(`\`${GATE}\``), files: COPIED, labelsOf: () => [PRODUCT] });
  assert.equal(r.code, EXIT.clear, r.lines.join('\n'));
  assert.ok(r.lines.some((l) => l.startsWith(`== #901: \`${GATE}\` in the product's copy of the system without \`${COPY_FILE}\`: an edit in place`)), r.lines.join('\n'));
});

/** A pinned product, its release installed under a home of its own and not laid. @param {string} name @param {string} [home] */
function product(name, home = tmp('home')) {
  const pin = installRelease(home, '0.9.1', RELEASE);
  const root = tmp(name);
  putAll(root, { ...OWN, ...pinned(pin) });
  return { root, pin, home };
}
const NAMES = Object.keys({ ...RELEASE, VERSION: '', 'lib/only-0.9.1.mjs': '' }).map((rel) => `${SYSTEM_FOLDER}/${rel}`);
const PRODUCT_FILES = [...Object.keys(OWN), '.gitignore', PIN_FILE];

// protects: [2761-ecc248] a finding on a bare system file filed as the product's, since git lists no file of the laid folder (integration)
test("treeFiles names a pinned checkout's laid files, with .git and without, and a bare system file is the system's", () => {
  for (const [name, checkout] of /** @type {[string, boolean][]} */ ([['checkout', true], ['upload', false]])) {
    const { root, pin, home } = product(name);
    if (checkout) git(root, 'init', '-q');
    assert.deepEqual(treeFiles(root).sort(), [...PRODUCT_FILES].sort(), `${name}: nothing is laid`);
    lay(root, pin, { home });
    putAll(root, { 'rational-trains/lib/mine.mjs': 'export {};\n' });
    const files = treeFiles(root);
    assert.deepEqual([...files].sort(), [...PRODUCT_FILES, ...NAMES].sort(), `${name}: the release's files and no other`);
    const placed = (/** @type {string} */ text) => itemPlace([text], { files, systemRepo: 'example-owner/example-system' });
    assert.deepEqual(placed('`gate.sh:12` reads twice'), { repo: 'example-owner/example-system', label: SIDE_LABELS.system });
    assert.deepEqual(placed('`a.jsx:3` reads twice'), { repo: null, label: PRODUCT });
    fs.rmSync(path.join(root, GATE));
    assert.ok(!treeFiles(root).includes(GATE), `${name}: a file that is gone`);
    fs.appendFileSync(path.join(root, LAID_MANIFEST), '\n');
    assert.deepEqual(treeFiles(root).sort(), [...PRODUCT_FILES].sort(), `${name}: a folder that is not the pin's release`);
  }
});

// protects: a plan that names a system file told on a pinned main that the file is gone, or a release that is not here read as an empty one (integration)
test("the plan check finds a system file in the release a pinned main names, and says which release is not installed", () => {
  const home = os.homedir();
  const { root } = product('plan', home);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'pinned');
  const repo = () => gitRepo({ git: (/** @type {string[]} */ args) => spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' }), ref: 'main', versionFile: 'VERSION' });
  const baseline = git(root, 'rev-parse', 'HEAD');
  const checked = () => checkPlan({ baseline, version: null, touches: { 7: ['gate.sh', GATE, 'apps/web/src/a.jsx', 'gone.sh'] } }, repo(), { changed: false });
  const r = checked();
  assert.deepEqual([r.checked, r.stale, r.unplaced], [4, [], [{ car: 7, touch: 'gone.sh' }]]);

  putAll(root, pinned({ release: '0.9.2', manifest: 'b'.repeat(64), source: 'example-owner/example-system' }));
  git(root, 'commit', '-qam', 'a release this machine lacks');
  assert.throws(checked, /release 0\.9\.2 is not installed on this machine: RT_VERSION=0\.9\.2 /);
});
