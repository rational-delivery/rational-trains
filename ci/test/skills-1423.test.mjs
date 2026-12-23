import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { boundaryProblems, HOSTED, sideOf } from '../../lib/boundary.mjs';
import { checkSkills, descriptionBudget, filesUnder, frontMatter, hostPathOf, listedBytes, listingLines, POINTER_LABEL, PRODUCT_SKILLS, skillOf, skillProblems, SKILLS_HOST, SKILLS_SOURCE, sourcePathOf, syncSkills } from '../../lib/skills.mjs';
import { linksOf, namedInstructions } from '../../lib/instructions.mjs';
import { boundaryFor } from '../../cloud-reviewer/lib/prompt.mjs';
import { SKILL_FILES } from '../../cloud-reviewer/lib/deepseek.mjs';
import { SYSTEM_FOLDER, productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';

const root = productRoot();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const CLI = path.join(systemRoot(), 'lib/skills.mjs');
const asProduct = (file) => `${SYSTEM_FOLDER}/${file.slice(systemPrefix().length)}`;
const SKILLS = ['engineering-principles', 'factory', 'market-evaluation', 'report-pdf', 'rt-setup', 'train-depot', 'train-grill', 'train-groom', 'train-polish', 'train-review', 'train-weekly-report', 'writing-tests'];

function scratch(tree) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-1423-'));
  for (const [file, text] of Object.entries(tree)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  return { dir, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const skillText = (name, body = 'Body.\n') => `---\nname: ${name}\ndescription: What ${name} is for.\n---\n\n${body}`;

test('#1423 every skill has one source, and .claude/skills/ is its tracked copy', () => {
  assert.deepEqual(checkSkills(root), []);
  const sources = filesUnder(root, SKILLS_SOURCE);
  assert.deepEqual([...new Set(sources.map(skillOf))].sort(), SKILLS);
  assert.deepEqual(filesUnder(root, SKILLS_HOST), sources.map(hostPathOf), '.claude/skills/ holds the copies and nothing else');
  for (const skill of SKILLS) assert.equal(frontMatter(read(`${SKILLS_SOURCE}${skill}/SKILL.md`))?.name, skill);
  if (fs.existsSync(path.join(root, '.git'))) {
    const tracked = execFileSync('git', ['-C', root, 'ls-files', '--', SKILLS_HOST], { encoding: 'utf8' }).split('\n').filter(Boolean);
    for (const file of sources) assert.ok(tracked.includes(String(hostPathOf(file))), `${hostPathOf(file)} is tracked, not made at a worktree's start`);
  }
  for (const file of sources) {
    const copy = String(hostPathOf(file));
    assert.equal(HOSTED[copy]?.side, 'system', `HOSTED places ${copy} by its source`);
    assert.match(HOSTED[copy].why, new RegExp(`tracked copy of ${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    assert.equal(sideOf(asProduct(file)).side, 'system');
  }
  assert.equal(sourcePathOf('.claude/skills/a/SKILL.md'), `${systemPrefix()}skills/a/SKILL.md`);
  assert.equal(hostPathOf('docs/x.md'), null);
});

test("#1423 a skill's links lead to the same file from the source and from the copy", () => {
  const resolve = (from, target) => (target.startsWith('/') ? `${systemPrefix()}${target.slice(1)}` : path.posix.normalize(path.posix.join(path.posix.dirname(from), target)));
  for (const file of filesUnder(root, SKILLS_SOURCE).filter((f) => f.endsWith('.md'))) {
    const copy = String(hostPathOf(file));
    assert.equal(read(copy), read(file), `${copy} is its source's copy`);
    for (const text of [read(file), read(copy)]) assert.doesNotMatch(text, /\.\.\/\.\.\/\.\.\/|rational-trains\/instructions\//, `${file}: a link is written from the root`);
    for (const link of linksOf(read(file))) {
      const target = link.split('#')[0];
      if (!target) continue;
      const fromSource = resolve(file, target);
      const fromCopy = resolve(copy, target);
      const same = fromSource === fromCopy || (skillOf(fromSource) && skillOf(fromSource) === skillOf(fromCopy));
      assert.ok(same, `${file} links ${link}: ${fromSource} from the source, ${fromCopy} from the copy`);
      assert.ok(fs.existsSync(path.join(root, fromSource)), `${file} links ${link}, which is not there`);
    }
  }
});

test('#408 every shipped skill addresses the owner, in the language the owner writes in', () => {
  for (const file of filesUnder(root, SKILLS_SOURCE).filter((f) => f.endsWith('.md'))) {
    const text = read(file);
    assert.doesNotMatch(text, /\bAndy\b/, `${file} names the system's owner`);
    assert.doesNotMatch(text, /\bin \**Russian\b/, `${file} fixes the reply language`);
    for (const line of text.split('\n').filter((l) => /^Reply\b/.test(l))) assert.match(line, /^Reply in the language the owner writes to you in\b/, file);
  }
  for (const skill of SKILLS) {
    const rule = skill === 'rt-setup' ? /Talk to the person in their language/ : /^Reply in the language the owner writes to you in\b/m;
    assert.match(read(`${SKILLS_SOURCE}${skill}/SKILL.md`), rule, skill);
  }
});

test('#1423 train-depot is in the repository, repository-relative, and names its rules', () => {
  const skill = read(`${SKILLS_SOURCE}train-depot/SKILL.md`);
  assert.doesNotMatch(skill, /\/home\/|~\/\.claude|\/solution\//, 'no path of one machine');
  for (const file of [`${systemPrefix()}instructions/migrations.md`, `${systemPrefix()}instructions/trains.md`]) assert.ok(namedInstructions(skill).includes(file), file);
  const description = frontMatter(skill)?.description ?? '';
  for (const t of ['осмотр в депо', 'ручные хвосты', 'manual tail', 'depot inspection', 'read-only']) assert.ok(description.includes(t), t);
  assert.match(skill, /calls its `depot` tool/, '#1113: the status server\'s own list');
  assert.match(skill, /`manual_tail`, `waiting` and `status` give the same parts/);
  assert.doesNotMatch(skill, /node rational-trains\/quality\/train-marks\.mjs\s*(#|\n)|gh issue list|--search/, '#837: no board read and no issue search');
  for (const file of ['rational-trains/train/snapshot.mjs', 'rational-trains/train/status/mcp-server.mjs', 'rational-trains/quality/migration-ledger.mjs']) assert.ok(skill.includes(file) && fs.existsSync(path.join(systemRoot(), path.relative(SYSTEM_FOLDER, file))), file);
  assert.match(skill, /Never apply a migration, deploy a function or service, or write to production in auto mode/);
});

const WHEN_NOT = {
  'engineering-principles': 'Advice, never a gate',
  factory: 'It only reads.',
  'market-evaluation': "it runs only on the owner's yes",
  'report-pdf': "it never edits the Discussion's text",
  'rt-setup': 'It never asks for, reads aloud or writes a key.',
  'train-depot': 'only in manual mode',
  'train-grill': 'It never ticks a go box.',
  'train-groom': "The go is the owner's.",
  'train-polish': 'It never stops, holds or delays a train.',
  'train-review': "Sonnet's review gates the release queue; the others' do not.",
  'train-weekly-report': 'It never starts, holds or changes a train.',
  'writing-tests': 'Advice for the author; the reviewers check its two hard rules.',
};

// protects: [2159-069e02] a description over RT_SKILL_DESCRIPTION_BYTES listed at every start, a source with no room for the pointer's label, or a trimmed one losing the sentence that says when not to use it
test('[2159-069e02] every skill description fits RT_SKILL_DESCRIPTION_BYTES with the pointer label and keeps its when-not sentence; one byte over fails the check', () => {
  const budget = descriptionBudget();
  assert.equal(budget, 600, 'settings.defaults.conf');
  for (const skill of SKILLS) {
    const description = frontMatter(read(`${SKILLS_SOURCE}${skill}/SKILL.md`))?.description ?? '';
    assert.ok(listedBytes(description) <= budget, `${skill}: ${listedBytes(description)} bytes`);
    assert.ok(description.includes(WHEN_NOT[skill]), `${skill}: ${WHEN_NOT[skill]}`);
  }
  const room = budget - Buffer.byteLength(POINTER_LABEL);
  const tree = (description) => Object.fromEntries([`${systemPrefix()}skills/train-a/SKILL.md`, '.claude/skills/train-a/SKILL.md'].map((f) => [f, `---\nname: train-a\ndescription: ${description}\n---\n`]));
  const problems = (description) => ((t) => skillProblems(Object.keys(t), (f) => t[f], { budget }))(tree(description));
  assert.deepEqual(problems('x'.repeat(room)), [], 'at the limit');
  assert.deepEqual(problems(`${'x'.repeat(room - 1)}é`), [`${systemPrefix()}skills/train-a/SKILL.md: its description is ${budget + 1} bytes with the pointer's label, over RT_SKILL_DESCRIPTION_BYTES (${budget}): every session lists it at its start, so move its detail into the skill's body`], 'one byte over, by a two-byte character');
  const s = scratch(tree('x'.repeat(room + 1)));
  try {
    assert.equal(checkSkills(s.dir).length, 1, 'the check reads the setting itself');
  } finally {
    s.done();
  }
});

test('#1423 the check: a copy and its source out of step', () => {
  const tree = {
    [`${systemPrefix()}skills/train-a/SKILL.md`]: skillText('train-a'),
    '.claude/skills/train-a/SKILL.md': skillText('train-a', 'Edited by hand.\n'),
    [`${systemPrefix()}skills/train-b/SKILL.md`]: skillText('train-b'),
    [`${systemPrefix()}skills/train-c/notes.md`]: 'no SKILL.md',
    '.claude/skills/train-c/notes.md': 'no SKILL.md',
    [`${systemPrefix()}skills/train-d/SKILL.md`]: skillText('train-x'),
    '.claude/skills/train-d/SKILL.md': skillText('train-x'),
    [`${systemPrefix()}skills/train-e/SKILL.md`]: '---\nname: train-e\n---\n',
    '.claude/skills/train-e/SKILL.md': '---\nname: train-e\n---\n',
    '.claude/skills/train-loose/SKILL.md': skillText('train-loose'),
    '.claude/skills/other/SKILL.md': skillText('other'),
    '.claude/skills/ours/SKILL.md': skillText('ours'),
    '.claude/skills/train-ours/SKILL.md': skillText('train-ours'),
    [`${systemPrefix()}skills/README.md`]: 'loose',
  };
  const problems = skillProblems(Object.keys(tree), (f) => tree[f], { productSkills: ['ours', 'train-ours'] });
  const about = (needle) => problems.filter((p) => p.startsWith(needle));
  assert.match(about('.claude/skills/train-a/SKILL.md')[0], /differs from its source .*--sync/);
  assert.match(about('.claude/skills/train-b/SKILL.md')[0], /copy of .* is missing/);
  assert.match(about(`${systemPrefix()}skills/train-c/`)[0], /no SKILL\.md/);
  assert.match(about(`${systemPrefix()}skills/train-d/SKILL.md`)[0], /names "train-x", its folder "train-d"/);
  assert.match(about(`${systemPrefix()}skills/train-e/SKILL.md`)[0], /no description/);
  assert.match(about('.claude/skills/train-loose/SKILL.md')[0], /a train-\* skill with no source/);
  assert.match(about('.claude/skills/train-ours/SKILL.md')[0], /a train-\* skill with no source/, "a train-* skill is the system's, whatever a list says");
  assert.match(about('.claude/skills/other/SKILL.md')[0], new RegExp(`no source in ${systemPrefix()}skills/other/.*PRODUCT_SKILLS`));
  assert.deepEqual(about('.claude/skills/ours/'), [], "a product's own skill, listed");
  assert.match(about(`${systemPrefix()}skills/README.md`)[0], /loose/);
  assert.equal(problems.length, 9, problems.join('\n'));

  const fine = { [`${systemPrefix()}skills/train-a/SKILL.md`]: skillText('train-a'), '.claude/skills/train-a/SKILL.md': skillText('train-a') };
  assert.deepEqual(skillProblems(Object.keys(fine), (f) => fine[f]), []);
  const bad = { ...fine, '.claude/skills/train-z/SKILL.md': skillText('train-z') };
  const through = boundaryProblems(Object.keys(bad), (f) => bad[f] ?? '').filter((p) => p.startsWith('.claude/'));
  assert.equal(through.length, 1);
  assert.match(through[0], /^\.claude\/skills\/train-z\/SKILL\.md: a train-\* skill with no source/, 'the boundary runs the check, once');
});

test('#1423 --sync fills the copies, and the check exits by what it found', () => {
  const s = scratch({
    [`${systemPrefix()}skills/train-a/SKILL.md`]: skillText('train-a'),
    [`${systemPrefix()}skills/train-a/ref/notes.md`]: 'notes',
    [`${systemPrefix()}skills/train-b/SKILL.md`]: skillText('train-b'),
    '.claude/skills/train-b/SKILL.md': 'old',
    '.claude/skills/train-b/gone.md': 'its source was removed',
    '.claude/skills/someone/SKILL.md': skillText('someone'),
  });
  try {
    const run = (...args) => spawnSync(process.execPath, [CLI, ...args, s.dir], { encoding: 'utf8' });
    const before = run();
    assert.equal(before.status, 1);
    assert.match(before.stdout, new RegExp(`^\\.claude/skills/train-b/gone\\.md: ${systemPrefix()}skills/train-b/gone\\.md is gone, so its copy is stale: run .* --sync, which removes it$`, 'm'));
    assert.match(before.stdout, /5 things out of step/);
    assert.deepEqual(syncSkills(s.dir), {
      wrote: ['.claude/skills/train-a/SKILL.md', '.claude/skills/train-a/ref/notes.md', '.claude/skills/train-b/SKILL.md'],
      removed: ['.claude/skills/train-b/gone.md'],
    });
    assert.equal(fs.readFileSync(path.join(s.dir, '.claude/skills/train-b/SKILL.md'), 'utf8'), skillText('train-b'));
    assert.ok(fs.existsSync(path.join(s.dir, '.claude/skills/someone/SKILL.md')), 'a folder with no source is left for the check');
    assert.deepEqual(syncSkills(s.dir), { wrote: [], removed: [] });
    const after = run('--sync');
    assert.equal(after.status, 1, 'the unsourced folder still fails');
    assert.deepEqual(after.stdout.trim().split('\n'), [`.claude/skills/someone/SKILL.md: no source in ${systemPrefix()}skills/someone/: put the system's skill there and run node ${systemPrefix()}lib/skills.mjs --sync, or name a product's own skill in PRODUCT_SKILLS (lib/skills.mjs)`, '1 thing out of step']);
    assert.deepEqual(checkSkills(s.dir, ['someone']), [], "a product's own skill, named, passes the check");
    assert.deepEqual(PRODUCT_SKILLS, [], 'no product skill is named today');
    const ours = { '.claude/skills/ours/SKILL.md': skillText('ours') };
    assert.equal(skillProblems(Object.keys(ours), (f) => ours[f], { productSkills: ['ours'] }).length, 0);
    assert.equal(skillProblems(Object.keys(ours), (f) => ours[f], { productSkills: [] }).length, 1);
    fs.rmSync(path.join(s.dir, '.claude/skills/someone'), { recursive: true });
    const clean = run();
    assert.equal(clean.status, 0, clean.stdout);
    assert.match(clean.stdout, /every skill has one source/);
    const listing = listingLines(s.dir, (t) => t.length);
    assert.match(listing[0], /^skills: 2, \d+ bytes, ~\d+ tokens listed at every session's start$/);
    assert.equal(listing.length, 3);
  } finally {
    s.done();
  }
});

test("#1423 the reviewers' boundary names the skills' source", () => {
  const boundary = boundaryFor(`${SYSTEM_FOLDER}/`);
  assert.ok(boundary.includes('.claude/skills/') && boundary.includes(` ${SYSTEM_FOLDER}/skills/,`));
  for (const f of ['.claude/skills/train-review/SKILL.md', 'rational-trains/skills/train-review/SKILL.md']) assert.match(f, SKILL_FILES);
  assert.doesNotMatch('rational-trains/lib/skills.mjs', SKILL_FILES);
});
