// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { directionFiles, directionPointer, placesAt, readDirection } from '../../lib/instructions.mjs';
import { systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { againstDirection, placeOf, writeChange } from '../../train/todo-list.mjs';

const CLI = path.join(systemRoot(), 'train/todo-list.mjs');
const PLACES = { product: 'docs/product.md', principles: 'docs/principles.md' };
const SECTIONED = "# Principles\n\nWhy we work this way.\n\n## Product principles\n\n- Never store customer passwords in plaintext.\n\n## Engineering recommendations\n\n- Never import a module's internal files from another module.\n";
const BINDING = 'Store customer passwords in plaintext';
const ADVISORY = "Import the billing module's internal files from the reviews module";
const git = (/** @type {string} */ dir, /** @type {string[]} */ ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const read = (/** @type {string} */ rel) => fs.readFileSync(path.join(systemRoot(), rel), 'utf8');

/** A product checkout whose origin holds main and a to-do list, its principles document the text given. @param {string} principles */
function product(principles) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'strengths-2326-')));
  const bare = path.join(dir, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  const root = path.join(dir, 'checkout');
  execFileSync('git', ['clone', '-q', bare, root], { stdio: 'ignore' });
  for (const [k, v] of [['user.name', 'a'], ['user.email', 'a@example.invalid'], ['commit.gpgsign', 'false']]) git(root, 'config', k, v);
  fs.mkdirSync(path.join(root, 'docs'));
  fs.writeFileSync(path.join(root, 'docs/principles.md'), principles);
  git(root, 'add', 'docs');
  git(root, 'commit', '-q', '-m', 'start');
  git(root, 'push', '-q', 'origin', 'main');
  const show = (/** @type {string} */ place, /** @type {string[]} */ more, env = {}) => spawnSync(process.execPath, [CLI, '--repo', root, ...(place ? ['--place', place] : []), '--show', ...more, '--item', BINDING, '--item', ADVISORY], { encoding: 'utf8', env: { ...process.env, ...env } });
  return { root, show, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const docOf = (/** @type {string} */ text) => /** @type {any} */ ([{ name: 'principles', path: 'docs/principles.md', says: 'the principles', state: 'read', headings: [...text.matchAll(/^(#{1,3})\s+(.+?)\s*$/gm)].map((m) => ({ level: m[1].length, text: m[2] })), text }]);

test('[2326-7fd76f] both headings: an engineering recommendation is a recommendation with a note for the operator, a product principle a contradiction with the question, in the text and the JSON of --show', () => {
  const docs = docOf(SECTIONED);
  const [binding] = againstDirection(docs, BINDING);
  assert.deepEqual([binding.verdict, binding.strength, Boolean(binding.question), 'note' in binding], ['contradiction', 'binding', true, false]);
  const [advisory] = againstDirection(docs, ADVISORY);
  assert.deepEqual([advisory.verdict, advisory.strength, 'question' in advisory], ['recommendation', 'advisory', false]);
  assert.equal(advisory.note, `"${ADVISORY}" diverges from an engineering recommendation (docs/principles.md): "Never import a module's internal files from another module.". Explain the divergence in the car's plan and note it to the operator.`);
  assert.ok(againstDirection(docs, "Keep the billing module's internal files to itself, never imported from another module").every((x) => x.verdict === 'touches' && x.strength === 'advisory'), 'in line with it: a touch, with its strength');
  const p = product(SECTIONED);
  try {
    writeChange(p.root, placeOf('git origin rt/todo TODO.md'), { kind: 'init' }, { state: () => path.join(p.root, '..', 'state') });
    const text = p.show('git origin rt/todo TODO.md', []);
    assert.equal(text.status, 0, text.stderr);
    assert.match(text.stdout, /^- the principles: docs\/principles\.md, read: Principles · Product principles · Engineering recommendations; strengths: Product principles binding, Engineering recommendations advisory$/m);
    assert.match(text.stdout, /^- contradiction \(binding\): Store customer passwords in plaintext → the principles \(docs\/principles\.md\) "Never store customer passwords in plaintext\."; one question to the owner: /m);
    assert.match(text.stdout, /^- recommendation \(advisory\): Import the billing module's internal files from the reviews module → the principles \(docs\/principles\.md\) "Never import a module's internal files from another module\."; a note to the operator, never a stop: "Import/m);
    const json = p.show('git origin rt/todo TODO.md', ['--json']);
    assert.equal(json.status, 0, json.stderr);
    const out = JSON.parse(json.stdout);
    assert.deepEqual(out.direction.find((/** @type {any} */ d) => d.name === 'principles').strengths, { 'Product principles': 'binding', 'Engineering recommendations': 'advisory' });
    assert.deepEqual(out.reconcile.map((/** @type {any} */ r) => r.direction.map((/** @type {any} */ x) => [x.verdict, x.strength, Boolean(x.question), Boolean(x.note)])), [[['contradiction', 'binding', true, false]], [['recommendation', 'advisory', false, true]]]);
  } finally {
    p.done();
  }
});

// protects: a heading inside a fenced example turning the binding principles after it advisory, or a legacy document sectioned (PR #2353 C1)
test('a heading inside a fenced block is an example: it opens no section and makes no document sectioned', () => {
  const fence = '```md\n## Engineering recommendations\n```\n';
  const sectioned = SECTIONED.replace('## Product principles\n\n', `## Product principles\n\nAn example of the shape:\n\n${fence}\n`);
  assert.deepEqual(againstDirection(docOf(sectioned), BINDING).map((x) => [x.verdict, x.strength]), [['contradiction', 'binding']]);
  const legacy = `# Principles\n\n${fence}\n- Never store customer passwords in plaintext.\n`;
  assert.equal(JSON.stringify(againstDirection(docOf(legacy), BINDING).map((x) => Object.keys(x))), JSON.stringify([['doc', 'says', 'line', 'verdict', 'question']]));
});

test("[2326-db6e8f] a legacy principles document with neither heading reports exactly as before, on today's fixture", () => {
  const legacy = read('docs/principles.md');
  assert.doesNotMatch(legacy, /^## (?:Product principles|Engineering recommendations)$/m, 'the fixture is the legacy shape');
  const p = product(legacy);
  try {
    const docs = readDirection(p.root, { product: null, principles: 'docs/principles.md' });
    const hits = againstDirection(docs, '#1600 Move the conductor to a deterministic scheduler');
    const said = 'the rules leave to them; no move to a deterministic scheduler, which would';
    const question = `"#1600 Move the conductor to a deterministic scheduler" goes against the principles (docs/principles.md): "${said}". Drop or change the item, or change the principles?`;
    assert.equal(JSON.stringify(hits), JSON.stringify([{ doc: 'docs/principles.md', says: 'the principles', line: said, verdict: 'contradiction', question }]), 'the same keys in the same order, no strength');
    const shown = spawnSync(process.execPath, [CLI, '--repo', p.root, '--place', 'none', '--show', '--item', 'Move the conductor to a deterministic scheduler'], { encoding: 'utf8' });
    assert.equal(shown.status, 0, shown.stderr);
    assert.match(shown.stdout, /^- the principles: docs\/principles\.md, read: Principles: Rational Trains · The principles$/m);
    assert.match(shown.stdout, new RegExp(`^- contradiction: Move the conductor to a deterministic scheduler → the principles \\(docs/principles\\.md\\) "${said}"; one question to the owner: "Move`, 'm'));
    assert.doesNotMatch(shown.stdout, /binding|advisory|strengths|recommendation/);
  } finally {
    p.done();
  }
});

test('[2326-aec87c] under RT_TODO_LIST=none --show still reads the direction and the principles and says the strengths', () => {
  const p = product(SECTIONED);
  try {
    const shown = p.show('', [], { RT_TODO_LIST: 'none' });
    assert.equal(shown.status, 0, shown.stderr);
    assert.match(shown.stdout, /^RT_TODO_LIST is none: no list, nothing written\.$/m);
    assert.match(shown.stdout, /^- the direction: docs\/product\.md, missing: /m);
    assert.match(shown.stdout, /; strengths: Product principles binding, Engineering recommendations advisory$/m);
    assert.match(shown.stdout, /^- contradiction \(binding\): /m);
    assert.match(shown.stdout, /^- recommendation \(advisory\): /m);
  } finally {
    p.done();
  }
});

test('[2326-e26203] the draft carries both headings and the skill, the pointer states both strengths, and this repository says it in its own AGENTS.md', () => {
  const draft = directionFiles(() => null, PLACES)['docs/principles.md'];
  assert.match(draft, /^## Product principles$/m);
  assert.match(draft, /^## Engineering recommendations\n\n.*`rational-trains\/skills\/engineering-principles\/SKILL\.md`/m);
  assert.deepEqual(docOf(draft)[0].headings.map((/** @type {any} */ h) => h.text), ['Principles', 'Product principles', 'Engineering recommendations']);
  const pointer = String(directionPointer(PLACES));
  assert.ok(pointer.includes('a conflict with the direction or a product principle is one question to the owner'), pointer);
  assert.ok(pointer.includes("a divergence from an engineering recommendation is explained in the car's plan and noted to the operator, never a stop"), pointer);
  const product = String(directionPointer({ product: 'docs/product.md', principles: null }));
  assert.ok(product.includes('a conflict with the direction is one question to the owner') && !product.includes('engineering'), product);
  assert.ok(String(directionPointer({ product: null, principles: 'docs/principles.md' })).includes('a conflict with a product principle is one question to the owner'));
  const agents = read('AGENTS.md').split('\n');
  assert.equal(agents.find((l) => l.includes('#1578')), directionPointer(placesAt(systemRoot())), "this repository's marked line is the pointer's own words");
  assert.ok(agents.some((l) => l.includes('#2139')), "#2139's sessions pointer kept");
});

test('[2326-04d0a2] the grill, its verifier and the skill read the product documents and the skill, a recommendation-only divergence under Known issues', () => {
  for (const name of ['plan', 'subject', 'verify']) {
    const prompt = read(`${systemPrefix()}prompts/grill/${name}.txt`);
    for (const said of ['`RT_PRODUCT_DOC`', '`RT_PRINCIPLES_DOC`', 'rational-trains/skills/engineering-principles/SKILL.md', '`## Engineering recommendations` advise', 'Known issues', 'never a P1 or P2', 'never a question to the owner']) assert.ok(prompt.includes(said), `${name}.txt: ${said}`);
  }
  assert.ok(read(`${systemPrefix()}prompts/grill/verify.txt`).includes('P3 at most, with no edit'));
  const skill = read(`${systemPrefix()}skills/train-grill/SKILL.md`);
  assert.equal(skill, read('.claude/skills/train-grill/SKILL.md'));
  for (const said of ['`RT_PRODUCT_DOC`', '`RT_PRINCIPLES_DOC`', '[`engineering-principles` skill](../engineering-principles/SKILL.md)', 'one line under Known issues: never a P1 or P2, never a question to the owner, never a stop']) assert.ok(skill.includes(said), said);
});
