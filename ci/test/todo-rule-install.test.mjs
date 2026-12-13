import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { directionPointer, loadInstructions, placesAt, SESSIONS_POINTER, SESSIONS_RULE_SINCE, sessionsRuleFilesAt, TODO_POINTER, TODO_RULE_SINCE, todoRuleFiles, todoRuleFilesAt } from '../../lib/instructions.mjs';
import { ENV_FILE, loadSettings, parseEnvFile } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { productFiles } from '../../train/setup/bootstrap.mjs';
import { deploymentStep } from '../../train/setup/steps/30-deployment.mjs';
import { main as wizardMain } from '../../train/setup/wizard.mjs';
import { migrateSettings } from '../../train/update-migrate.mjs';

const RULE = 'rational-trains/instructions/todo.md';
const OWN_AGENTS = '# Our rules\n\nKeep the tests green.\n';
const OWN_CLAUDE = '# Claude\n\n@docs/doctrine.md\n';

/** A product checkout with the entry files given (null: none) and the rule's file in its copy. @param {{ agents?: string | null, claude?: string | null }} [o] */
function product({ agents = null, claude = null } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'todo-rule-1294-')));
  const root = path.join(dir, 'checkout');
  const home = path.join(dir, 'home');
  fs.mkdirSync(path.join(root, 'rational-trains/instructions'), { recursive: true });
  assert.equal(spawnSync('git', ['init', '-q', root]).status, 0);
  fs.mkdirSync(path.join(root, 'docs'));
  fs.mkdirSync(home);
  fs.copyFileSync(path.join(systemRoot(), 'instructions/todo.md'), path.join(root, RULE));
  fs.writeFileSync(path.join(root, 'docs/doctrine.md'), '# Doctrine\n');
  if (agents != null) fs.writeFileSync(path.join(root, 'AGENTS.md'), agents);
  if (claude != null) fs.writeFileSync(path.join(root, 'CLAUDE.md'), claude);
  return { root, home, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const readIn = (/** @type {string} */ root) => (/** @type {string} */ rel) => (fs.existsSync(path.join(root, rel)) ? fs.readFileSync(path.join(root, rel), 'utf8') : null);
const write = (/** @type {string} */ root, /** @type {Record<string, string | null>} */ files) => {
  for (const [rel, text] of Object.entries(files)) if (text != null) fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }), fs.writeFileSync(path.join(root, rel), text);
};

/** An ordinary Claude session's start reaches the rule: CLAUDE.md, its imports, and the pointer's link. @param {string} root */
function reached(root) {
  const loaded = loadInstructions(root);
  assert.ok(loaded.files.some((f) => f.file === 'AGENTS.md'), 'CLAUDE.md imports AGENTS.md');
  assert.ok(loaded.links.includes(RULE), `a session's start links ${RULE}`);
  assert.equal(loaded.text.split(TODO_POINTER).length - 1, 1, 'the pointer once');
}

const FIXTURES = [
  ['no entry file', {}],
  ['AGENTS.md alone', { agents: OWN_AGENTS }],
  ['CLAUDE.md alone, importing another page', { claude: OWN_CLAUDE }],
  ['both, CLAUDE.md importing AGENTS.md', { agents: OWN_AGENTS, claude: `@AGENTS.md\n${OWN_CLAUDE}` }],
];

// protects: the to-do rule unreachable by an ordinary session, a product's own lines lost, or a second pointer on a rerun
test('#1294 the pointer makes the rule reachable, keeps every line, and a second run adds nothing', () => {
  for (const [name, entry] of FIXTURES) {
    const p = product(entry);
    try {
      write(p.root, todoRuleFiles(readIn(p.root)));
      reached(p.root);
      for (const [rel, own] of [['AGENTS.md', entry.agents], ['CLAUDE.md', entry.claude]]) if (own) assert.ok(readIn(p.root)(rel)?.startsWith(own.replace(/\n*$/, '\n')), `${name}: ${rel} keeps its own lines first`);
      assert.deepEqual(todoRuleFiles(readIn(p.root)), {}, `${name}: again, nothing`);
    } finally {
      p.done();
    }
  }
  assert.deepEqual(Object.keys(todoRuleFiles((rel) => (rel === 'CLAUDE.md' ? '@./AGENTS.md\n' : `see ${RULE}\n`))), [], 'an import written ./AGENTS.md counts');
});

// protects: a fresh installation's first commit without the pointer
test('#1294 bootstrap lays the pointer into the first commit, over the entry files there or new', () => {
  for (const [name, entry] of FIXTURES) {
    const p = product(entry);
    try {
      const { add } = productFiles(p.root, 'shop-app');
      write(p.root, add);
      reached(p.root);
      if (entry.agents) assert.ok(readIn(p.root)('AGENTS.md')?.startsWith(entry.agents), name);
    } finally {
      p.done();
    }
  }
});

// protects: a CLAUDE.md linked to AGENTS.md written twice through one file, losing the pointer for a self-import
test('#1294 a CLAUDE.md that is a link to AGENTS.md gets the pointer alone, once, by setup and by the update', () => {
  for (const lay of ['bootstrap', 'update']) {
    const p = product({ agents: OWN_AGENTS });
    try {
      fs.symlinkSync('AGENTS.md', path.join(p.root, 'CLAUDE.md'));
      if (lay === 'bootstrap') write(p.root, productFiles(p.root, 'shop-app').add);
      else assert.deepEqual(migrateSettings({ root: p.root, from: '0.7.32', to: TODO_RULE_SINCE, env: { HOME: p.home } }).files, ['AGENTS.md']);
      const text = readIn(p.root)('CLAUDE.md') ?? '';
      assert.ok(fs.lstatSync(path.join(p.root, 'CLAUDE.md')).isSymbolicLink(), `${lay}: the link stays a link`);
      assert.equal(text, `${OWN_AGENTS}\n${TODO_POINTER}\n${lay === 'bootstrap' ? `\n${directionPointer(placesAt(p.root))}\n\n${SESSIONS_POINTER}\n` : ''}`, lay);
      assert.ok(loadInstructions(p.root).links.includes(RULE), `${lay}: a session's start links the rule`);
      assert.deepEqual(todoRuleFilesAt(p.root), {}, `${lay}: again, nothing`);
    } finally {
      p.done();
    }
  }
});

// protects: the pointer written through an AGENTS.md linked to CLAUDE.md left out of the update's commit (#1412)
test('#1412 the update stages and commits the file the pointer is written in, through either link or none', () => {
  for (const [name, link, own, real] of [['AGENTS.md -> CLAUDE.md', 'AGENTS.md', 'CLAUDE.md', 'CLAUDE.md'], ['CLAUDE.md -> AGENTS.md', 'CLAUDE.md', 'AGENTS.md', 'AGENTS.md'], ['plain files', null, 'AGENTS.md', 'AGENTS.md']]) {
    const p = product(link ? { [own === 'CLAUDE.md' ? 'claude' : 'agents']: OWN_AGENTS } : { agents: OWN_AGENTS, claude: '@AGENTS.md\n' });
    const git = (/** @type {string[]} */ args) => spawnSync('git', ['-C', p.root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' });
    try {
      if (link) fs.symlinkSync(own, path.join(p.root, link));
      assert.equal(git(['add', '-A']).status, 0);
      assert.equal(git(['commit', '-q', '-m', 'before']).status, 0);
      const { files } = migrateSettings({ root: p.root, from: '0.7.32', to: TODO_RULE_SINCE, env: { HOME: p.home } });
      assert.deepEqual(files, [real], name);
      assert.equal(git(['add', ...files]).status, 0);
      assert.equal(git(['commit', '-q', '-m', 'update']).status, 0, name);
      assert.ok(git(['show', `HEAD:${real}`]).stdout.includes(TODO_POINTER), `${name}: the pointer is in the commit`);
      assert.equal(git(['status', '--porcelain']).stdout, '', `${name}: nothing left behind`);
    } finally {
      p.done();
    }
  }
});

// protects: a product whose git ignores its CLAUDE.md refused its install or its update over a file the commit cannot carry
test('#1294 an entry file the product ignores is left as it is, the other still laid', () => {
  const p = product({ claude: OWN_CLAUDE });
  try {
    fs.writeFileSync(path.join(p.root, '.gitignore'), 'CLAUDE.md\n');
    assert.deepEqual(Object.keys(productFiles(p.root, 'shop-app').add).filter((rel) => rel.endsWith('.md') && !rel.includes('/') && rel !== 'CHANGELOG.md'), ['AGENTS.md']);
    assert.deepEqual(migrateSettings({ root: p.root, from: '0.7.32', to: TODO_RULE_SINCE, env: { HOME: p.home } }).files, ['AGENTS.md']);
    assert.equal(readIn(p.root)('CLAUDE.md'), OWN_CLAUDE);
  } finally {
    p.done();
  }
});

// protects: [1831-4b32d8] CLAUDE.md given @AGENTS.md by the update or setup while the product's git ignores AGENTS.md, a file its commits never carry
test('[1831-4b32d8] an AGENTS.md the product ignores is not written, and CLAUDE.md gets no @AGENTS.md pointing at it, by the update or setup', () => {
  for (const [name, agents] of [['none', null], ['its own, without the pointer', OWN_AGENTS], ['its own, with the pointer', `${OWN_AGENTS}\n${TODO_POINTER}\n`]]) {
    const p = product({ agents, claude: OWN_CLAUDE });
    try {
      fs.writeFileSync(path.join(p.root, '.gitignore'), 'AGENTS.md\n');
      assert.deepEqual(Object.keys(productFiles(p.root, 'shop-app').add).filter((rel) => /^(AGENTS|CLAUDE)\.md$/.test(rel)), [], `${name}: setup`);
      const { files, steps } = migrateSettings({ root: p.root, from: '0.7.32', to: TODO_RULE_SINCE, env: { HOME: p.home } });
      assert.deepEqual([files, steps], [[], []], name);
      assert.deepEqual([readIn(p.root)('CLAUDE.md'), readIn(p.root)('AGENTS.md')], [OWN_CLAUDE, agents], name);
    } finally {
      p.done();
    }
  }
});

// protects: an update to the release that brings the rule leaving the product without its pointer, or adding it on every update
test('#1294 the update crossing its release installs the pointer once; a later update leaves it alone', () => {
  for (const [name, entry] of FIXTURES) {
    const p = product(entry);
    try {
      const update = (/** @type {string} */ from, /** @type {string} */ to) => migrateSettings({ root: p.root, from, to, env: { HOME: p.home } });
      assert.deepEqual(update('0.7.29', '0.7.32').files, [], `${name}: a range before the rule changes nothing`);
      const due = Object.keys(todoRuleFiles(readIn(p.root))).toSorted();
      const first = update('0.7.32', TODO_RULE_SINCE);
      assert.deepEqual(first.files.toSorted(), due, name);
      assert.ok(first.steps.every((s) => /^(AGENTS|CLAUDE)\.md: /.test(s)), first.steps.join('\n'));
      reached(p.root);
      assert.deepEqual(update('0.7.32', TODO_RULE_SINCE).files, [], `${name}: again, nothing`);
      fs.writeFileSync(path.join(p.root, 'AGENTS.md'), OWN_AGENTS);
      assert.deepEqual(update(TODO_RULE_SINCE, '0.7.39').files, [], `${name}: a pointer taken out later is the product's choice`);
    } finally {
      p.done();
    }
  }
});

const SESSIONS = 'rational-trains/instructions/sessions.md';

// protects: [2139-9918c2] the session rules unreachable by a product's session, its own lines lost, or a second pointer, by setup or the update
test('[2139-9918c2] setup and the update crossing 0.8.4 lay the session rules\' pointer once, below every existing line', () => {
  for (const [name, entry] of FIXTURES) {
    for (const lay of ['bootstrap', 'update']) {
      const p = product(entry);
      try {
        let before = null;
        if (lay === 'bootstrap') write(p.root, productFiles(p.root, 'shop-app').add);
        else {
          write(p.root, todoRuleFiles(readIn(p.root)));
          before = readIn(p.root)('AGENTS.md');
          assert.deepEqual(migrateSettings({ root: p.root, from: '0.8.3', to: SESSIONS_RULE_SINCE, env: { HOME: p.home } }).files.filter((f) => f.endsWith('.md')), ['AGENTS.md'], `${name}, ${lay}`);
          assert.equal(readIn(p.root)('AGENTS.md'), `${before}\n${SESSIONS_POINTER}\n`, `${name}: every line kept, the pointer below`);
        }
        const loaded = loadInstructions(p.root);
        assert.ok(loaded.links.includes(SESSIONS), `${name}, ${lay}: a session's start links ${SESSIONS}`);
        assert.equal(loaded.text.split(SESSIONS_POINTER).length - 1, 1, `${name}, ${lay}: the pointer once`);
        if (entry.agents) assert.ok(readIn(p.root)('AGENTS.md')?.startsWith(entry.agents), `${name}, ${lay}: its own lines first`);
        assert.deepEqual(sessionsRuleFilesAt(p.root), {}, `${name}, ${lay}: again, nothing`);
        if (lay === 'update') assert.deepEqual(migrateSettings({ root: p.root, from: SESSIONS_RULE_SINCE, to: '0.8.5', env: { HOME: p.home } }).files, [], `${name}: a later update lays nothing`);
      } finally {
        p.done();
      }
    }
  }
});

// protects: [2139-9918c2] the session rules' pointer written through a root link turned into a file, or left out of the update's files
test('[2139-9918c2] the update lays the session rules\' pointer through either link, the link kept', () => {
  for (const [name, link, own] of [['CLAUDE.md -> AGENTS.md', 'CLAUDE.md', 'AGENTS.md'], ['AGENTS.md -> CLAUDE.md', 'AGENTS.md', 'CLAUDE.md']]) {
    const p = product({ [own === 'AGENTS.md' ? 'agents' : 'claude']: `${OWN_AGENTS}\n${TODO_POINTER}\n` });
    try {
      fs.symlinkSync(own, path.join(p.root, link));
      assert.deepEqual(migrateSettings({ root: p.root, from: '0.8.3', to: SESSIONS_RULE_SINCE, env: { HOME: p.home } }).files.filter((f) => f.endsWith('.md')), [own], name);
      assert.ok(fs.lstatSync(path.join(p.root, link)).isSymbolicLink(), `${name}: the link stays a link`);
      assert.equal(readIn(p.root)(own), `${OWN_AGENTS}\n${TODO_POINTER}\n\n${SESSIONS_POINTER}\n`, name);
      assert.ok(loadInstructions(p.root).links.includes(SESSIONS), `${name}: a session's start links the rule`);
    } finally {
      p.done();
    }
  }
});

// protects: [2139-9918c2] an update that writes the pointer through a root link into a file outside the checkout, which a discarded trial leaves changed
test('[2139-9918c2] entry files linked outside the checkout are left as they are, and the update says so', () => {
  const p = product();
  try {
    const shared = path.join(p.root, '..', 'shared.md');
    fs.writeFileSync(shared, `${OWN_AGENTS}\n${TODO_POINTER}\n`);
    for (const rel of ['AGENTS.md', 'CLAUDE.md']) fs.symlinkSync('../shared.md', path.join(p.root, rel));
    const { files, steps } = migrateSettings({ root: p.root, from: '0.8.3', to: SESSIONS_RULE_SINCE, env: { HOME: p.home } });
    assert.deepEqual(files.filter((f) => f.endsWith('.md')), []);
    assert.deepEqual(steps.filter((l) => !l.startsWith('.claude/')), ["AGENTS.md: left as it is, since its link leaves the checkout (#2139)"]);
    assert.equal(fs.readFileSync(shared, 'utf8'), `${OWN_AGENTS}\n${TODO_POINTER}\n`);
  } finally {
    p.done();
  }
});

// protects: [2139-9918c2] a first copy of a release before 0.8.4 told to read a sessions.md its copy lacks
test('[2139-9918c2] bootstrap lays the session rules\' pointer only for a release that has them', () => {
  const p = product({ agents: OWN_AGENTS });
  try {
    assert.ok(!productFiles(p.root, 'shop-app', undefined, '0.8.3').add['AGENTS.md']?.includes(SESSIONS_POINTER), '0.8.3');
    assert.ok(productFiles(p.root, 'shop-app', undefined, SESSIONS_RULE_SINCE).add['AGENTS.md']?.includes(SESSIONS_POINTER), SESSIONS_RULE_SINCE);
  } finally {
    p.done();
  }
});

/** The deployment step alone, on a scratch repository, with the answers given. @param {Record<string, string>} answers */
async function deployment(answers = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'todo-wizard-1294-')));
  for (const args of [['init', '-q'], ['remote', 'add', 'origin', 'https://github.com/acme/shop.git']]) spawnSync('git', ['-C', dir, ...args]);
  fs.writeFileSync(path.join(dir, '.gitignore'), `${ENV_FILE}\n`);
  const said = [];
  const io = {
    root: dir,
    home: dir,
    env: {},
    dryRun: false,
    tty: false,
    run: (file, args) => (file === 'git' ? spawnSync(file, args, { encoding: 'utf8' }) : { status: 0, stdout: '', stderr: '' }),
    gh: () => assert.fail('gh was asked'),
    say: (line) => said.push(line),
    ask: async () => false,
    prompt: async () => '',
    settings: () => loadSettings({ env: {}, root: dir, localDir: null, repoRoot: dir }),
  };
  const file = path.join(dir, '.answers.json');
  fs.writeFileSync(file, JSON.stringify(answers));
  const facts = (id, value) => ({ id, title: id, detect: () => value, questions: () => [], apply: () => ({ lines: [], status: 0, commands: [] }) });
  const machine = { cloud: false, gcloud: { installed: false, account: false, project: null }, gh: { project: false } };
  const keys = { claude: 'found', via: { claude: 'the subscription' } };
  const status = await wizardMain(['--answers', file], { io, steps: [facts('machine', machine), facts('keys', keys), deploymentStep(() => ({ lines: [], status: 0 }))] });
  const env = parseEnvFile(readIn(dir)(ENV_FILE) ?? '', ENV_FILE);
  fs.rmSync(dir, { recursive: true, force: true });
  return { status, text: said.join('\n'), todo: env.RT_TODO_LIST };
}

// protects: the wizard writing a to-do place the settings refuse, or one the operator never chose
test("#1294 the wizard asks for the list's place: none by default, the rt/todo branch offered, a refused value never written", async () => {
  const plain = await deployment();
  assert.equal(plain.status, 0, plain.text);
  assert.equal(plain.todo, undefined, 'none by default: no line');
  assert.match(plain.text, /the to-do list: none/);
  const branch = await deployment({ 'deployment.RT_TODO_LIST': 'rt/todo' });
  assert.equal(branch.status, 0, branch.text);
  assert.equal(branch.todo, 'git origin rt/todo TODO.md');
  assert.match(branch.text, /todo-list\.mjs --init/);
  const bad = await deployment({ 'deployment.RT_TODO_LIST': 'somewhere else' });
  assert.notEqual(bad.status, 0, bad.text);
  assert.equal(bad.todo, undefined);
});
