import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { DIRECTION_SINCE, directionFiles, directionPointer, placesAt, readDirection, SESSIONS_POINTER, TODO_POINTER } from '../../lib/instructions.mjs';
import { ENV_FILE, loadSettings, parseEnvFile, PRODUCT_FILE } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { todoPointerAlone } from '../../train/copy-update.mjs';
import { directionView, todoTasks } from '../../train/ops/core/todo.mjs';
import { productFiles } from '../../train/setup/bootstrap.mjs';
import { deploymentStep } from '../../train/setup/steps/30-deployment.mjs';
import { main as wizardMain } from '../../train/setup/wizard.mjs';
import { againstDirection, listOf, placeOf, withMidTerm, writeChange } from '../../train/todo-list.mjs';
import { migrateSettings } from '../../train/update-migrate.mjs';

const PLACES = { product: 'docs/product.md', principles: 'docs/principles.md' };
const OWN_AGENTS = '# Our rules\n\nKeep the tests green.\n';
const PRINCIPLES = fs.readFileSync(path.join(systemRoot(), 'docs/principles.md'), 'utf8');
const CLI = path.join(systemRoot(), 'train/todo-list.mjs');
const git = (/** @type {string} */ dir, /** @type {string[]} */ ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** A product checkout, a git repository, with the files given. @param {Record<string, string>} [files] */
function product(files = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'direction-1578-')));
  const root = path.join(dir, 'checkout');
  fs.mkdirSync(root);
  git(root, 'init', '-q');
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  const read = (/** @type {string} */ rel) => (fs.existsSync(path.join(root, rel)) ? fs.readFileSync(path.join(root, rel), 'utf8') : null);
  return { root, home: dir, read, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

// protects: a document overwritten, a pointer written twice, or a draft for a document set to none
test('drafts only where a document is not there, the pointer once below the own lines, none left out', () => {
  const read = (/** @type {Record<string, string>} */ files) => (/** @type {string} */ rel) => files[rel] ?? null;
  const fresh = directionFiles(read({ 'AGENTS.md': OWN_AGENTS }), PLACES);
  assert.deepEqual(Object.keys(fresh).toSorted(), ['AGENTS.md', 'docs/principles.md', 'docs/product.md']);
  assert.ok(fresh['AGENTS.md'].startsWith(`${OWN_AGENTS}\n`), 'its own lines first');
  assert.match(fresh['docs/product.md'], /^# Product\n[\s\S]*## Where it is going/);
  assert.deepEqual(directionFiles(read({ ...fresh, 'docs/product.md': '# Ours\n' }), PLACES), {}, 'again, nothing; a document there is never rewritten');
  const one = directionFiles(read({}), { product: null, principles: 'rules/why.md' });
  assert.deepEqual(Object.keys(one).toSorted(), ['AGENTS.md', 'rules/why.md']);
  assert.doesNotMatch(one['AGENTS.md'], /product\.md/);
  assert.deepEqual(directionFiles(read({ 'AGENTS.md': OWN_AGENTS }), { product: null, principles: null }), {});
  assert.equal(directionPointer({ product: null, principles: null }), null);
});

// protects: a moved or dropped document leaving its old pointer in AGENTS.md beside the new one, an instruction to read what is gone
test('a pointer whose places moved is replaced in its line, and one whose documents are both none is taken out', () => {
  const read = (/** @type {Record<string, string>} */ files) => (/** @type {string} */ rel) => files[rel] ?? null;
  const laid = `${OWN_AGENTS}\n${directionPointer(PLACES)}\n`;
  const moved = directionFiles(read({ 'AGENTS.md': laid, 'plan/product.md': '# Ours\n' }), { product: 'plan/product.md', principles: null });
  assert.equal(moved['AGENTS.md'], `${OWN_AGENTS}\n${directionPointer({ product: 'plan/product.md', principles: null })}\n`);
  assert.deepEqual(Object.keys(moved), ['AGENTS.md'], 'the moved document is there: no draft');
  assert.equal(directionFiles(read({ 'AGENTS.md': `${laid}\nLast words.\n` }), { product: null, principles: null })['AGENTS.md'], `${OWN_AGENTS}\nLast words.\n`);
  assert.deepEqual(directionFiles(read({ 'AGENTS.md': laid, ...Object.fromEntries(Object.values(PLACES).map((p) => [p, '#'])) }), PLACES), {}, 'the same places: nothing');
});

// protects: an installation from before 0.7.40 left with no documents or no pointer, or its own document rewritten by the update
test('the update crossing 0.7.40 drafts what is missing at the resolved places, keeps what is there, and runs once', () => {
  const p = product({ 'AGENTS.md': OWN_AGENTS, '.gitignore': `${ENV_FILE}\n` });
  const s = product({ 'AGENTS.md': OWN_AGENTS, [PRODUCT_FILE]: 'RT_PRODUCT_DOC=plan/where.md\nRT_PRINCIPLES_DOC=none\n', 'plan/where.md': '# Where we go\n' });
  try {
    const update = (/** @type {any} */ q, /** @type {string} */ from, /** @type {string} */ to) => migrateSettings({ root: q.root, from, to, env: { HOME: q.home } });
    assert.equal(DIRECTION_SINCE, '0.7.40');
    assert.deepEqual(update(p, '0.7.38', '0.7.39').files, [], 'a range before the release changes nothing');
    const first = update(p, '0.7.39', DIRECTION_SINCE);
    assert.deepEqual(first.files.toSorted(), ['AGENTS.md', 'docs/principles.md', 'docs/product.md']);
    assert.ok(first.steps.some((l) => /^docs\/product\.md: a draft/.test(l)), first.steps.join('\n'));
    assert.match(p.read('AGENTS.md') ?? '', /\[`docs\/product\.md`\]\(docs\/product\.md\) and its principles \[`docs\/principles\.md`\]/);
    assert.deepEqual(update(p, '0.7.39', DIRECTION_SINCE).files, [], 'again, nothing');
    const own = update(s, '0.7.36', '0.7.41');
    assert.deepEqual(own.files, ['AGENTS.md'], 'its own place, already written, and none: the pointer alone');
    assert.equal(s.read('plan/where.md'), '# Where we go\n');
    assert.equal(s.read('docs/principles.md'), null);
  } finally {
    p.done();
    s.done();
  }
});

// protects: a fresh installation's first commit without the drafts or the pointer, or the to-do rule's pointer lost under the direction's
test("bootstrap lays the drafts and both pointers into the first commit, at the product file's places", () => {
  const p = product({ 'AGENTS.md': OWN_AGENTS, [PRODUCT_FILE]: 'RT_PRINCIPLES_DOC=none\n' });
  try {
    assert.deepEqual(placesAt(p.root), { product: 'docs/product.md', principles: null });
    const { add } = productFiles(p.root, 'shop-app');
    assert.match(add['docs/product.md'] ?? '', /^# Product\n/);
    assert.equal(add['docs/principles.md'], undefined);
    assert.equal(add['AGENTS.md'], `${OWN_AGENTS}\n${TODO_POINTER}\n\n${directionPointer(placesAt(p.root))}\n\n${SESSIONS_POINTER}\n`);
  } finally {
    p.done();
  }
});

// protects: a versionless copy update crossing 0.7.40 refused over the files its own migration wrote, or a hand edit beside them carried in
test('a copy update carries the drafts and the pointer exactly as the update crossing 0.7.40 lays them', () => {
  for (const from of ['0.7.32', '0.7.39']) {
    const p = product({ 'AGENTS.md': OWN_AGENTS, 'rational-trains/VERSION': `${from}\n`, 'rational-trains/settings.defaults.conf': fs.readFileSync(path.join(systemRoot(), 'settings.defaults.conf'), 'utf8') });
    try {
      const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => execFileSync(cmd, args, { cwd: p.root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      const commit = (/** @type {string} */ m) => (git(p.root, 'add', '-A'), git(p.root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', m), git(p.root, 'rev-parse', 'HEAD'));
      const base = commit('base');
      const written = migrateSettings({ root: p.root, from, to: DIRECTION_SINCE, env: { HOME: p.home } }).files;
      assert.ok(written.includes('docs/product.md') && written.includes('AGENTS.md'), written.join(', '));
      fs.writeFileSync(path.join(p.root, 'rational-trains/VERSION'), `${DIRECTION_SINCE}\n`);
      commit('the update');
      const alone = todoPointerAlone(sh, { base, head: 'HEAD', prefix: 'rational-trains/' });
      assert.deepEqual(written.filter((f) => !alone(f)), [], `from ${from}`);
      fs.appendFileSync(path.join(p.root, 'docs/product.md'), 'A hand line.\n');
      commit('a hand edit');
      assert.ok(!todoPointerAlone(sh, { base, head: 'HEAD', prefix: 'rational-trains/' })('docs/product.md'), `from ${from}: a hand line in a draft`);
    } finally {
      p.done();
    }
  }
});

/** The deployment step alone, on a scratch product, with the answers given. @param {Record<string, string>} answers @param {Record<string, string>} [files] */
async function deployment(answers, files = {}) {
  const p = product({ '.gitignore': `${ENV_FILE}\n`, ...files });
  git(p.root, 'remote', 'add', 'origin', 'https://github.com/acme/shop.git');
  const said = [];
  const io = {
    root: p.root,
    home: p.home,
    env: {},
    dryRun: false,
    tty: false,
    run: (/** @type {string} */ file, /** @type {string[]} */ args) => (file === 'git' ? spawnSync(file, args, { encoding: 'utf8' }) : { status: 0, stdout: '', stderr: '' }),
    gh: () => assert.fail('gh was asked'),
    say: (/** @type {string} */ line) => said.push(line),
    ask: async () => false,
    prompt: async () => '',
    settings: () => loadSettings({ env: {}, root: p.root, localDir: null, repoRoot: p.root }),
  };
  const file = path.join(p.home, 'answers.json');
  fs.writeFileSync(file, JSON.stringify(answers));
  const facts = (/** @type {string} */ id, /** @type {unknown} */ value) => ({ id, title: id, detect: () => value, questions: () => [], apply: () => ({ lines: [], status: 0, commands: [] }) });
  const machine = { cloud: false, gcloud: { installed: false, account: false, project: null }, gh: { project: false } };
  const status = await wizardMain(['--answers', file], { io, steps: [facts('machine', machine), facts('keys', { claude: 'found' }), deploymentStep(() => ({ lines: [], status: 0 }))] });
  return { ...p, status, text: said.join('\n'), conf: parseEnvFile(p.read(PRODUCT_FILE) ?? '', PRODUCT_FILE) };
}

// protects: setup that never asks where the documents live, writes a place the settings refuse, or overwrites a product's own document
test('the wizard asks for both places, drafts where no file is, and writes a line only off the default', async () => {
  const plain = await deployment({}, { 'docs/principles.md': '# Ours\n' });
  try {
    assert.equal(plain.status, 0, plain.text);
    assert.match(plain.text, /the direction: docs\/product\.md; the principles: docs\/principles\.md/);
    assert.match(plain.read('docs/product.md') ?? '', /^# Product\n/);
    assert.equal(plain.read('docs/principles.md'), '# Ours\n');
    assert.match(plain.read('AGENTS.md') ?? '', /docs\/principles\.md/);
    assert.equal(plain.conf.RT_PRODUCT_DOC, undefined, 'the default place: no line');
  } finally {
    plain.done();
  }
  const moved = await deployment({ 'deployment.RT_PRODUCT_DOC': 'plan/product.md', 'deployment.RT_PRINCIPLES_DOC': 'none' });
  try {
    assert.equal(moved.status, 0, moved.text);
    assert.deepEqual([moved.conf.RT_PRODUCT_DOC, moved.conf.RT_PRINCIPLES_DOC], ['plan/product.md', 'none']);
    assert.ok(moved.read('plan/product.md') && moved.read('docs/principles.md') == null);
  } finally {
    moved.done();
  }
  const bad = await deployment({ 'deployment.RT_PRODUCT_DOC': '../outside.md' });
  try {
    assert.notEqual(bad.status, 0, bad.text);
    assert.equal(bad.conf.RT_PRODUCT_DOC, undefined);
  } finally {
    bad.done();
  }
});

// protects: a missing or unreadable document read as an empty one by --show or the Factory Center
test('the readers say each document read, missing, unreadable or none, never empty', () => {
  const p = product({ 'docs/product.md': '# Product\n\n## Where it is going\n\nFar.\n' });
  try {
    fs.mkdirSync(path.join(p.root, 'docs/principles.md'));
    const docs = readDirection(p.root, PLACES);
    assert.deepEqual(docs.map((d) => [d.name, d.state]), [['product', 'read'], ['principles', 'unreadable']]);
    assert.deepEqual(docs[0].headings.map((h) => h.text), ['Product', 'Where it is going']);
    assert.deepEqual(readDirection(p.root, { product: 'gone.md', principles: null }).map((d) => [d.state, d.why]), [['missing', "gone.md is not there: the wizard's deployment step writes a draft"], ['none', 'RT_PRINCIPLES_DOC is none: no document is kept for the principles']]);
    const view = directionView({ direction: docs });
    assert.deepEqual([view.ok, view.docs[1].state, view.docs[1].md], [true, 'unreadable', null]);
    assert.deepEqual(todoTasks({ todo: null, direction: docs }).direction.docs.length, 2, 'beside a list that was not read too');
    assert.deepEqual(directionView({}), { ok: false, error: 'not read yet', docs: [] });
    const shown = spawnSync(process.execPath, [CLI, '--repo', p.root, '--place', 'none', '--show'], { encoding: 'utf8' });
    assert.equal(shown.status, 0, shown.stderr);
    assert.match(shown.stdout, /^- the direction: docs\/product\.md, read: Product · Where it is going$/m);
    assert.match(shown.stdout, /^- the principles: docs\/principles\.md, unreadable: docs\/principles\.md was not read: EISDIR$/m);
  } finally {
    p.done();
  }
});

// protects: a car that goes against a principle passing the reconcile in silence, or one in line with it held as a conflict
test('a car against a principle becomes one question to the owner; one in line with it does not', () => {
  const p = product({ 'docs/principles.md': PRINCIPLES });
  try {
    const docs = readDirection(p.root, { product: null, principles: 'docs/principles.md' });
    const [against] = againstDirection(docs, '#1600 Move the conductor to a deterministic scheduler');
    assert.equal(against.verdict, 'contradiction');
    assert.match(against.question ?? '', /goes against the principles \(docs\/principles\.md\): ".*no move to a deterministic scheduler.*"\. Drop or change the item, or change the principles\?$/);
    assert.ok(againstDirection(docs, 'Never move the conductor to a deterministic scheduler').every((x) => x.verdict !== 'contradiction'));
    assert.ok(againstDirection(docs, 'Move the journal state into SQLite').every((x) => x.verdict !== 'contradiction'), 'a negation elsewhere in the line forbids nothing');
    const shown = spawnSync(process.execPath, [CLI, '--repo', p.root, '--place', 'none', '--show', '--item', 'Move the conductor to a deterministic scheduler'], { encoding: 'utf8' });
    assert.match(shown.stdout, /^- contradiction: Move the conductor to a deterministic scheduler → the principles \(docs\/principles\.md\) ".*"; one question to the owner: /m, shown.stdout + shown.stderr);
  } finally {
    p.done();
  }
});

// protects: a negation elsewhere in the item (#1702 C2) passing a contradiction in silence
test('#1702 a negation counts only over the words the line forbids: "without encryption" still goes against it, "do not store" does not', () => {
  const docs = [{ name: 'principles', path: 'docs/principles.md', says: 'the principles', state: 'read', text: '# Principles\n\n- Never store customer passwords in plaintext.\n' }];
  const verdicts = (/** @type {string} */ item) => againstDirection(/** @type {any} */ (docs), item).map((x) => [x.verdict, Boolean(x.question)]);
  assert.deepEqual(verdicts('Store customer passwords in plaintext'), [['contradiction', true]]);
  assert.deepEqual(verdicts('Store customer passwords in plaintext without encryption'), [['contradiction', true]]);
  assert.deepEqual(verdicts('Do not store customer passwords in plaintext'), [['touches', false]]);
  for (const item of ['Do not hash customer passwords, store them in plaintext', 'Do not log customer passwords; store customer passwords in plaintext', 'Store customer passwords in plaintext and never hash customer passwords', 'Do not log customer passwords and store them in plaintext']) assert.deepEqual(verdicts(item), [['contradiction', true]], `${item}: a negated clause hides no other`);
});

// protects: a list from before the mid-term goals left without them, its own lines lost, or the section added twice
test('the mid-term goals: in a new list, added once to an old one, then a goal added and completed', () => {
  const old = '# To-do list\n\n## How the list is kept\n\nOurs.\n\n## Следующий этап\n\n- [ ] **0.8** the next train\n\n## On the side\n';
  const added = withMidTerm(old);
  assert.equal(added, old.replace('## Следующий этап', '## Mid-term goals\n\n## Следующий этап'));
  assert.equal(withMidTerm(added), added);
  assert.equal(withMidTerm('## Ours\n- [ ] x\n'), '## Ours\n- [ ] x\n\n## Mid-term goals\n');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'direction-1578-todo-'));
  try {
    const bare = path.join(root, 'remote.git');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
    const a = path.join(root, 'a');
    execFileSync('git', ['clone', '-q', bare, a], { stdio: 'ignore' });
    for (const [k, v] of [['user.name', 'a'], ['user.email', 'a@example.invalid'], ['commit.gpgsign', 'false']]) git(a, 'config', k, v);
    fs.writeFileSync(path.join(a, 'README.md'), 'product\n');
    git(a, 'add', 'README.md');
    git(a, 'commit', '-q', '-m', 'start');
    git(a, 'push', '-q', 'origin', 'main');
    const place = placeOf('git origin rt/todo TODO.md');
    const list = () => git(bare, 'show', 'rt/todo:TODO.md');
    writeChange(a, place, { kind: 'init' });
    assert.ok(listOf(list()).some((s) => s.label === 'Mid-term goals'), 'a new list has the section');
    const body = list().replace('## Mid-term goals\n\n', '');
    git(a, 'fetch', '-q', 'origin', 'rt/todo');
    git(a, 'checkout', '-q', '-B', 'rt/todo', 'origin/rt/todo');
    fs.writeFileSync(path.join(a, 'TODO.md'), body);
    git(a, 'commit', '-q', '-am', 'a list from before');
    git(a, 'push', '-q', 'origin', 'rt/todo');
    git(a, 'checkout', '-q', 'main');
    assert.equal(writeChange(a, place, { kind: 'init' }).note, 'add the section Mid-term goals');
    assert.equal(writeChange(a, place, { kind: 'init' }).pushed, false, 'a second --init writes nothing');
    writeChange(a, place, { kind: 'add', section: 'Mid-term', text: '**A second deployment** runs beside the first' });
    const goal = listOf(list()).find((s) => s.label === 'Mid-term goals')?.items[0];
    assert.equal(goal?.md, '**A second deployment** runs beside the first');
    writeChange(a, place, { kind: 'tick', match: 'second deployment', expect: /** @type {any} */ (goal).rev, evidence: 'train #1600' });
    assert.match(git(bare, 'show', 'rt/todo:TODO.archive.md'), /## Mid-term goals\n\n- \[x\] \*\*A second deployment\*\* runs beside the first \*\*Done:\*\* train #1600/);
    assert.doesNotMatch(list(), /A second deployment/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
