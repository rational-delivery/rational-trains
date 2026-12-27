import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { blocksOf, doctrineOf, homeOf, homeProblems, INVENTORY, inventoryProblems, parseInventory, productHeld, reader, RULE_FILES, ruleFilesOf, rulesOf, SOURCES } from '../../lib/rules-inventory.mjs';
import { CONCERNS, INSTRUCTIONS, instructionFile, loadInstructions, loadSet, SESSIONS_POINTER, SETS, TODO_POINTER, tokenLines } from '../../lib/instructions.mjs';
import { estimateTokens } from '../../lib/tokens.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { notHeld } from '../../ci/test/fixtures/product.mjs';

const root = productRoot();
const read = reader(root);
const product = productHeld(read);
const [TRAINS, REVIEWS, RELEASE, ROADMAP] = ['trains', 'reviews', 'release', 'roadmap'].map(instructionFile);

const withFiles = (changes) => (file) => (file in changes ? changes[file] : read(file));

test('after the move, every rule is in its home and every rule file has its lines', () => {
  assert.deepEqual(inventoryProblems(read), []);
  assert.deepEqual(homeProblems(read), []);
  const entries = parseInventory(read(INVENTORY));
  for (const source of SOURCES) assert.ok(entries.filter((e) => e.source === source).length >= 2, `${source}: its lines are kept`);
  assert.ok(entries.length >= 100, `the inventory has its rules (${entries.length})`);
  assert.deepEqual(RULE_FILES, ['CLAUDE.md', 'AGENTS.md', ...CONCERNS.map(instructionFile)]);
  assert.deepEqual(ruleFilesOf(read), product ? RULE_FILES : CONCERNS.map(instructionFile));
  for (const file of ruleFilesOf(read)) assert.ok(rulesOf(read(file)).length >= 1, `${file} holds rules`);
  for (const c of CONCERNS) assert.ok(entries.some((e) => e.home === `instructions/${c}.md`), `instructions/${c}.md is a home`);
  assert.deepEqual(loadInstructions(root).files.map((f) => f.file), product ? ['CLAUDE.md', 'AGENTS.md', 'docs/designs/product-doctrine.md'] : ['AGENTS.md']);
});

test("a rule of the product's entry files with no line, or gone from its home, fails the check", { skip: notHeld('CLAUDE.md', 'AGENTS.md') }, () => {
  const agents = read('AGENTS.md');
  const heading = inventoryProblems(withFiles({ 'AGENTS.md': `${agents}\n## A new section\n\nSome words.\n` }));
  assert.deepEqual(heading, [`AGENTS.md: § A new section has no line in ${INVENTORY}`]);
  const bold = inventoryProblems(withFiles({ 'CLAUDE.md': `${read('CLAUDE.md')}\n- **Always answer in\n  verse.** Even here.\n` }));
  assert.deepEqual(bold, [`CLAUDE.md: **Always answer in verse.** has no line in ${INVENTORY}`]);
  const gone = inventoryProblems(withFiles({ 'AGENTS.md': agents.replace('**Never apply a migration in auto mode.**', 'Never apply') }));
  assert.match(gone.join('\n'), /\*\*Never apply a migration in auto mode\.\*\* \(.*INVENTORY\.md:\d+\) is not in its home, CLAUDE\.md or AGENTS\.md/);
  const phrase = inventoryProblems(withFiles({ 'AGENTS.md': agents.replace('A reviewer never reads this file', 'A reviewer reads this file') }));
  assert.match(phrase.join('\n'), /"A reviewer never reads this file" \(.*\) is not in its home/);
});

test('a rule with no line, out of its home or deleted and back fails the check', () => {
  const trains = read(TRAINS);
  const reviews = read(REVIEWS);
  const sub = inventoryProblems(withFiles({ [TRAINS]: `${trains}\n### Deeper\n` }));
  assert.deepEqual(sub, [`${TRAINS}: § Deeper has no line in ${INVENTORY}`]);
  const ladder = reviews.slice(reviews.indexOf('**Repeat rounds only where they earn it'), reviews.indexOf('\n\n', reviews.indexOf('**Repeat rounds only where they earn it')));
  const moved = inventoryProblems(withFiles({ [REVIEWS]: reviews.replace(ladder, ''), [TRAINS]: `${trains}\n${ladder}\n` }));
  assert.deepEqual(moved, [
    `${TRAINS}: **Repeat rounds only where they earn it: the ladder** is here, but its line gives it another home (instructions/reviews.md)`,
    `**Repeat rounds only where they earn it: the ladder** (${INVENTORY}:${parseInventory(read(INVENTORY)).find((e) => e.key.startsWith('**Repeat rounds')).line}) is not in its home, ${REVIEWS}`,
  ]);
  const back = inventoryProblems(withFiles({ [TRAINS]: `${trains}\nPolish and hotfixes never hold the next train.\n` }));
  assert.match(back.join('\n'), /"Polish and hotfixes never hold the next train" \(.*\) is deleted, and still there/);
  assert.ok(inventoryProblems(withFiles({ [ROADMAP]: null })).includes(`${ROADMAP} is missing`));

  const inv = read(INVENTORY);
  const section = inventoryProblems(withFiles({ [INVENTORY]: `${inv}\n## \`docs/somewhere.md\`\n\n| rule | home | note |\n|---|---|---|\n| **Gemini** | always | |\n` }));
  assert.ok(section.join('\n').includes(`docs/somewhere.md is not one of CLAUDE.md, AGENTS.md, docs/designs/conductor-rules.md, ${TRAINS}`), section.join('\n'));
  const badHome = inventoryProblems(withFiles({ [INVENTORY]: inv.replace('| **Gemini** | instructions/reviews.md |', '| **Gemini** | instructions/gemini.md |') }));
  assert.match(badHome.join('\n'), /"instructions\/gemini\.md" is not a home/);
  const twoHomes = inventoryProblems(withFiles({ [INVENTORY]: inv.replace('| **Gemini** | instructions/reviews.md |', '| **Gemini** | instructions/reviews.md | always |') }));
  assert.match(twoHomes.join('\n'), /"instructions\/reviews\.md \(\+1 cells\)" is not a home/);
  const noReason = inventoryProblems(withFiles({ [INVENTORY]: inv.replace(/^\| "The working rules of the autopilot" \| deleted \|.*$/m, '| "The working rules of the autopilot" | deleted | |') }));
  assert.match(noReason.join('\n'), /is deleted with no reason/);
  const twice = inventoryProblems(withFiles({ [INVENTORY]: `${inv}| **Gemini** | instructions/reviews.md | again |\n` }));
  assert.match(twice.join('\n'), /\*\*Gemini\*\* is listed twice/);
  assert.deepEqual(inventoryProblems(withFiles({ [INVENTORY]: null })), [`${INVENTORY} is missing`]);
});

// protects: [1978-c237bb] the system's own repository checks its instruction files alone, and a product's check still reads its entry files and their homes
test("#1978 without a product's CLAUDE.md the check reads the instruction files alone; with one, the entry files and their homes too", () => {
  const inv = ['## `AGENTS.md`', '', '| rule | home | note |', '|---|---|---|', '| **Keep me** | always | |', '| **Quiet** | doctrine | |', '', '## `rational-trains/instructions/reviews.md`', '', '| rule | home | note |', '|---|---|---|', '| § Reviews | instructions/reviews.md | |'].join('\n');
  const system = { [INVENTORY]: inv, ...Object.fromEntries(CONCERNS.map((c) => [instructionFile(c), ''])), [REVIEWS]: '## Reviews\n\nWords.\n', 'AGENTS.md': 'The system: **Decisions live in issues.**\n' };
  const at = (files) => (f) => files[f] ?? null;
  assert.equal(productHeld(at(system)), systemPrefix() !== '');
  if (!productHeld(at(system))) {
    assert.deepEqual(ruleFilesOf(at(system)), CONCERNS.map(instructionFile));
    assert.deepEqual(inventoryProblems(at(system)), []);
    assert.deepEqual(inventoryProblems(at({ ...system, [REVIEWS]: '## Other\n' })), [`${REVIEWS}: § Other has no line in ${INVENTORY}`, `§ Reviews (${INVENTORY}:12) is not in its home, ${REVIEWS}`]);
  }
  const withProduct = { ...system, 'CLAUDE.md': '@AGENTS.md\n', 'AGENTS.md': '- **Keep me** always.\n- **Stray** here.\n' };
  assert.equal(productHeld(at(withProduct)), true);
  assert.deepEqual(ruleFilesOf(at(withProduct)), RULE_FILES);
  assert.deepEqual(inventoryProblems(at(withProduct)), [
    `${INVENTORY}:6: "doctrine" names no page: CLAUDE.md imports none besides AGENTS.md`,
    `AGENTS.md: **Stray** has no line in ${INVENTORY}`,
  ]);
});

test('a rule is a heading or a bolded block, read outside fences and tables', () => {
  const text = [
    '# Title',
    '',
    '## One',
    'Plain words, `**not bold**` here.',
    '',
    '- **First rule** with **emphasis**',
    '  that wraps.',
    '- second item, then **its key',
    '  across a line** and `code`.',
    '1. **For `/ship`, the step**',
    '',
    '#1423 said so: **Issue first**.',
    '',
    '| **a cell** | b |',
    '|---|---|',
    '',
    '```bash',
    '## not a heading',
    '**not a rule**',
    '```',
    '### Two',
    '#### Four',
  ].join('\n');
  assert.equal(blocksOf(text).length, 9);
  assert.deepEqual(
    rulesOf(text).map((r) => r.key),
    ['§ One', '**First rule**', '**its key across a line**', '**For `/ship`, the step**', '**Issue first**', '§ Two'],
  );
});

test('after the move, each rule is found in its home and a deleted one nowhere', () => {
  const inv = [
    '## `AGENTS.md`',
    '',
    '| rule | home | note |',
    '|---|---|---|',
    '| **Keep me** | always | |',
    '| § Reviews | instructions/reviews.md | |',
    '| "a quiet rule" | doctrine | |',
    '| **Drop me** | deleted | said twice |',
  ].join('\n');
  const files = {
    [INVENTORY]: inv,
    'AGENTS.md': '- **Keep me** always.\n',
    [`${systemPrefix()}instructions/reviews.md`]: '## Reviews\n\nWords.\n',
    'CLAUDE.md': '@AGENTS.md\n@docs/the-doctrine.md\n',
    'docs/the-doctrine.md': 'Here is a quiet\nrule, wrapped.\n',
  };
  const at = (f) => files[f] ?? null;
  assert.deepEqual(doctrineOf(at), ['docs/the-doctrine.md']);
  assert.deepEqual(homeProblems(at), []);
  const noDoctrine = (f) => (f === 'CLAUDE.md' ? '@AGENTS.md\n' : at(f));
  assert.deepEqual(doctrineOf(noDoctrine), []);
  assert.equal(homeOf('doctrine').ok, false, 'a doctrine home with no page CLAUDE.md imports is no home');
  assert.match(inventoryProblems(noDoctrine).join('\n'), /"doctrine" names no page/);
  const lost = homeProblems((f) => (f === `${systemPrefix()}instructions/reviews.md` ? null : at(f)));
  assert.deepEqual(lost, [`§ Reviews (${INVENTORY}:6) is not in its home, ${systemPrefix()}instructions/reviews.md`]);
  const kept = homeProblems((f) => (f === 'AGENTS.md' ? `${files['AGENTS.md']}\n**Drop me** still.\n` : at(f)));
  assert.deepEqual(kept, [`**Drop me** (${INVENTORY}:8) is deleted, and still there`]);
  assert.equal(homeOf('instructions/trains.md').ok, true);
  assert.equal(homeOf('instructions/../x.md').ok, false);
});

test('--tokens prints what each role starts with', async () => {
  const lines = await tokenLines(root, estimateTokens);
  const bytes = {};
  for (const name of Object.keys(SETS)) {
    const files = loadSet(root, name);
    assert.equal(new Set(files.map((f) => f.file)).size, files.length, `${name}: each file once`);
    const head = lines.find((l) => l.startsWith(`${name}: `));
    const tokens = files.reduce((a, f) => a + estimateTokens(fs.readFileSync(path.join(root, f.file), 'utf8')), 0);
    assert.match(head, new RegExp(`~${tokens.toLocaleString('en')} tokens`));
    bytes[name] = files.reduce((a, f) => a + f.bytes, 0);
  }
  assert.deepEqual(SETS.app.reads, [instructionFile('sessions')], '#2139: the session rules, read before the first change');
  assert.deepEqual(SETS.conductor.reads, CONCERNS.map(instructionFile));
  assert.ok(loadSet(root, 'app').every((f) => !f.file.startsWith(`${INSTRUCTIONS}/`) || f.file === instructionFile('sessions')), 'an ordinary start reads no train rule');
  assert.ok(bytes.app * 2 < bytes.conductor, `the app-only start (${bytes.app} bytes) is far below the conductor's (${bytes.conductor})`);
  assert.throws(() => loadSet(root, 'nobody'), /no instruction set "nobody"/);
  const out = execFileSync(process.execPath, [path.join(systemRoot(), 'lib/instructions.mjs'), '--tokens', root], { encoding: 'utf8' });
  assert.deepEqual(out.trim().split('\n'), lines);
  const inv = read(INVENTORY);
  assert.match(inv, /node rational-trains\/lib\/instructions\.mjs --tokens/);
  assert.match(inv, /^\| an app-only task: .* \| [\d,]+ \| ~[\d,]+ \| [\d,]+ \| ~[\d,]+ \|$/m);
  assert.match(inv, /^\| a conductor's start: .* \| [\d,]+ \| ~[\d,]+ \| [\d,]+ \| ~[\d,]+ \|$/m);
});

test('the check runs as a command', () => {
  const out = execFileSync(process.execPath, [path.join(systemRoot(), 'lib/rules-inventory.mjs'), root], { encoding: 'utf8' });
  assert.match(out, new RegExp(`^every rule has one home and is in it: \\d+ lines, and every rule of ${ruleFilesOf(read).length} files has its line$`, 'm'));
  const list = execFileSync(process.execPath, [path.join(systemRoot(), 'lib/rules-inventory.mjs'), '--list', root], { encoding: 'utf8' }).split('\n');
  assert.ok(list.includes(`${instructionFile('sessions')}\t**Do every task in its own git worktree**`));
  assert.ok(list.includes(`${REVIEWS}\t**Repeat rounds only where they earn it: the ladder**`));
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'rules-1443-'));
  try {
    for (const f of [INVENTORY, ...ruleFilesOf(read), ...doctrineOf(read)]) {
      fs.mkdirSync(path.join(copy, path.dirname(f)), { recursive: true });
      fs.writeFileSync(path.join(copy, f), read(f));
    }
    fs.appendFileSync(path.join(copy, RELEASE), '\n## A new rule\n');
    const r = spawnSync(process.execPath, [path.join(systemRoot(), 'lib/rules-inventory.mjs'), copy], { encoding: 'utf8' });
    assert.equal(r.status, 1, r.stdout);
    assert.equal(r.stdout, `${RELEASE}: § A new rule has no line in ${INVENTORY}\n1 problem in the rules inventory\n`);
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
});

const SYSTEM_RULES = () => [...CONCERNS.map(instructionFile), ...fs.readdirSync(path.join(systemRoot(), 'skills')).map((d) => `${systemPrefix()}skills/${d}/SKILL.md`)];
const MOVED = ['pnpm --filter @acme/app test', 'apps/web/package.json', 'services/atlas/deploy.sh', 'pnpm --filter @acme/mail-templates push --yes'];

test('#1582 the instruction files and skills name the product through its facts', async () => {
  const { NOT_SETTINGS, REGISTRY } = await import('../../lib/settings.mjs');
  const { FACT_KEYS, PRODUCT_KEYS } = await import('../../lib/product.mjs');
  const known = new Set([...REGISTRY.map((e) => e.variable), ...NOT_SETTINGS.flatMap((n) => n.names)]);
  const system = SYSTEM_RULES();
  const named = [];
  for (const file of system) {
    const text = read(file).replace(/\s+/g, ' ');
    for (const [name] of text.matchAll(/\bRT_[A-Z_]+\b/g)) {
      assert.ok(known.has(name), `${file} names ${name}, which the settings loader does not know`);
      named.push(name);
    }
    for (const [, key] of text.matchAll(/product\.mjs --fact (\w+)/g)) assert.ok(FACT_KEYS.includes(key), `${file}: \`product.mjs --fact ${key}\` is no fact`);
    for (const [, key] of text.matchAll(/product\.mjs (\w+)/g)) assert.ok(key in PRODUCT_KEYS, `${file}: \`product.mjs ${key}\` is no product key`);
  }
  for (const name of ['RT_TEST_COMMAND', 'RT_TEST_LANES', 'RT_VERSION_MANIFEST', 'RT_NOTES_CLIENT']) assert.ok(named.includes(name), `the instruction files say ${name}`);
  for (const words of MOVED) for (const file of system) assert.equal(read(file).includes(words), false, `${file} names the first product's \`${words}\` again: say it through the product's facts`);
});

test("#1582 the doctrine names the first product's own", { skip: notHeld('CLAUDE.md', 'docs/designs/product-doctrine.md') }, () => {
  const doctrine = read('docs/designs/product-doctrine.md');
  for (const words of MOVED) assert.ok(doctrine.includes(words), `the product doctrine names the first product's \`${words}\``);
  assert.match(doctrine,/\[`release-notes\.md`\]\(\.\.\/\.\.\/apps\/web\/src\/content\/release-notes\.md\)/, "the doctrine links the first product's client notes");
});

// protects: the to-do rule's file read by no role, or a rule of it with no line, where the factory holds no product's files
test('#1294 the to-do rule is a concern, every rule of it has its line there, and the pointer its always line', () => {
  assert.ok(CONCERNS.includes('todo'));
  assert.equal(homeOf('instructions/todo.md').ok, true);
  const own = (rel) => fs.readFileSync(path.join(systemRoot(), rel), 'utf8');
  const entries = parseInventory(own('instructions/INVENTORY.md'));
  const lines = entries.filter((e) => e.source === instructionFile('todo'));
  assert.deepEqual(lines.map((e) => e.key), rulesOf(own('instructions/todo.md')).map((r) => r.key));
  assert.ok(lines.every((e) => e.home === 'instructions/todo.md'));
  const pointer = entries.find((e) => e.source === 'AGENTS.md' && e.key.startsWith('"') && TODO_POINTER.includes(e.key.slice(1, -1)));
  assert.equal(pointer?.home, 'always', 'the installed pointer is an always rule of AGENTS.md');
  assert.ok(own('AGENTS.md').includes(pointer.key.slice(1, -1)), "the factory's own AGENTS.md carries it");
  assert.doesNotMatch(own('instructions/todo.md'), /discussions\/\d|https?:\/\//, 'no concrete list is named');
});

// protects: [2139-381c99] a session rule with no home, the worktree recipe counted twice, or the rules unreachable by a session in this repository
test('[2139-381c99] the session rules are a concern holding the four rules, each with its line, and this repository\'s AGENTS.md reaches them', () => {
  assert.ok(CONCERNS.includes('sessions'));
  const own = (rel) => fs.readFileSync(path.join(systemRoot(), rel), 'utf8');
  const keys = rulesOf(own('instructions/sessions.md')).map((r) => r.key);
  for (const key of ['§ Working in this repo: every task gets a worktree', '**Do every task in its own git worktree**', '**Never stash or discard changes you did not make**', '§ A git write runs alone', '§ A long body is written from a file', '§ A SHA is read, never typed']) assert.ok(keys.includes(key), `instructions/sessions.md holds ${key}`);
  const entries = parseInventory(own('instructions/INVENTORY.md'));
  for (const key of keys) assert.deepEqual(entries.filter((e) => e.key === key).map((e) => e.home), ['instructions/sessions.md'], `${key}: one line, homed in instructions/sessions.md`);
  for (const phrase of ['Directory `<RT_WORKTREE_PREFIX><issue>`, branch `feat/<issue>-<slug>`', '`git checkout main` fails in a worktree']) assert.equal(entries.find((e) => e.key === `"${phrase}"`)?.home, 'instructions/sessions.md', phrase);
  const pointer = entries.find((e) => e.source === 'AGENTS.md' && e.key.startsWith('"') && SESSIONS_POINTER.includes(e.key.slice(1, -1)));
  assert.equal(pointer?.home, 'always', 'the installed pointer is an always rule of AGENTS.md');
  const loaded = loadInstructions(systemRoot(), 'AGENTS.md');
  assert.ok(loaded.text.includes(pointer.key.slice(1, -1)), "this repository's AGENTS.md carries the pointer");
  assert.ok(loaded.links.includes('instructions/sessions.md') && fs.existsSync(path.join(systemRoot(), 'instructions/sessions.md')), 'an ordinary session here reaches the rules');
  assert.match(own('instructions/trains.md'), /the worktree recipe is\s+\[`sessions\.md`\]\(sessions\.md\)'s/);
});

// protects: [2140-7d31f2] the three train rules of #2131's audit dropped from trains.md, or left without their inventory lines
test('[2140-7d31f2] trains.md holds the read-not-remembered, no-edit-while-running and shown-to-fail rules, each with its line', () => {
  const own = (rel) => fs.readFileSync(path.join(systemRoot(), rel), 'utf8');
  const keys = rulesOf(own('instructions/trains.md')).map((r) => r.key);
  const entries = parseInventory(own('instructions/INVENTORY.md'));
  for (const key of ["**Times and ids in a train's comments are read, never written from memory**", '**Never edit a script while it runs**', '**A check is shown to fail once before it is trusted**']) {
    assert.ok(keys.includes(key), `instructions/trains.md holds ${key}`);
    assert.deepEqual(entries.filter((e) => e.key === key).map((e) => e.home), ['instructions/trains.md'], `${key}: one line, homed in instructions/trains.md`);
  }
  assert.match(own('instructions/trains.md'), /\*\*a probe reads the content type and the\s+body, not only the status code\*\*/);
  assert.deepEqual(homeProblems(read), []);
  assert.deepEqual(inventoryProblems(read), []);
});

// protects: [2143-df2e0f] the stub rule dropped from trains.md, left without its inventory line, or the train template no longer pointing to it
test('[2143-df2e0f] trains.md holds the blocked-car stub rule with its line, and the train template points to it', () => {
  const own = (rel) => fs.readFileSync(path.join(systemRoot(), rel), 'utf8');
  const key = '**A blocked car may leave a stub, and the train goes on**';
  assert.ok(rulesOf(own('instructions/trains.md')).some((r) => r.key === key), `instructions/trains.md holds ${key}`);
  assert.deepEqual(parseInventory(own('instructions/INVENTORY.md')).filter((e) => e.key === key).map((e) => e.home), ['instructions/trains.md']);
  const rule = own('instructions/trains.md').split(key)[1].split('\n\n')[0];
  for (const part of ['`STUB(#N)`', 'a test holds its shape', '`Refs #N`, never\n  `Closes #N`', 'to depending on the stub car', 'retried after the last runnable car', 'accept that stub by name']) assert.ok(rule.includes(part), `the rule says ${part}`);
  assert.ok(own('.github/ISSUE_TEMPLATE/autopilot-train.md').includes(`- ${key} (\`rational-trains/instructions/trains.md\``), 'the template\'s Rules point to the home');
  assert.deepEqual(homeProblems(read), []);
  assert.deepEqual(inventoryProblems(read), []);
});
