import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { CONCERNS, INSTRUCTIONS, instructionFile, loadInstructions, loadInstructionSet, namedInstructions, SESSIONS_POINTER, SETS, tokenLines } from '../../lib/instructions.mjs';
import { execFileSync } from 'node:child_process';
import { catalog, CLAUDE_SETTINGS } from '../../train/setup/plugin-settings.mjs';
import { INSTRUCTIONS as SERVER_INSTRUCTIONS, TOOLS } from '../../train/status/mcp-server.mjs';
import { conductorCommand } from '../../train/dispatch.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { notHeld } from '../../ci/test/fixtures/product.mjs';

const root = productRoot();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const ALL = CONCERNS.map(instructionFile);
const missing = (text) => namedInstructions(text).filter((f) => !fs.existsSync(path.join(root, f)));

const READERS = {
  'CLAUDE.md': ALL,
  [`${systemPrefix()}skills/train-review/SKILL.md`]: ['reviews'],
  [`${systemPrefix()}skills/train-polish/SKILL.md`]: ['release', 'roadmap', 'trains'],
  [`${systemPrefix()}skills/train-groom/SKILL.md`]: ['trains', 'roadmap', 'release'],
  [`${systemPrefix()}skills/train-depot/SKILL.md`]: ['migrations', 'trains'],
  '.github/ISSUE_TEMPLATE/autopilot-train.md': ALL,
  '.github/ISSUE_TEMPLATE/ambulance-train.md': ALL,
  '.github/ISSUE_TEMPLATE/train-close-out.md': ['trains', 'reviews', 'release', 'migrations'],
};

test('namedInstructions reads a path written out and a relative link', () => {
  const text = [
    'Read [`reviews.md`](../../../rational-trains/instructions/reviews.md) first,',
    'then `rational-trains/instructions/trains.md` and rational-trains/instructions/trains.md again,',
    'and [the folder](rational-trains/instructions/), and rational-trains/instructions/nope.md#a-heading.',
    'Not docs/rational-trains-instructions.md, nor rational-trains/instructions/x.mdx.',
  ].join('\n');
  assert.deepEqual(namedInstructions(text), [`${INSTRUCTIONS}/reviews.md`, `${INSTRUCTIONS}/trains.md`, `${INSTRUCTIONS}/nope.md`]);
  assert.deepEqual(missing(text), [`${INSTRUCTIONS}/nope.md`]);
});

test("#1443 the conductor's start prompt names its instruction files", () => {
  const prompt = conductorCommand({ checkout: '/x', claude: 'claude', roles: { conductorModel: 'm', conductorEffort: 'high', subagentModel: 's', developerEffort: 'xhigh' } }, 9001, 'green').at(-1);
  assert.deepEqual(namedInstructions(prompt), [...SETS.conductor.reads]);
  assert.deepEqual(SETS.conductor.reads, ALL);
  assert.deepEqual(missing(prompt), []);
  assert.match(prompt, /The rules \(#1443\): CLAUDE\.md does not load them; before the first gate, read /);
  assert.ok(prompt.includes(`as origin/main has them (git show origin/main:${INSTRUCTIONS}/trains.md and so on), never from the checkout you start in`), prompt);
  assert.doesNotMatch(prompt, /'/, 'no apostrophe for the dry run to mangle');
});

test('#1443 every reader names the instruction files its role reads, and each one exists', () => {
  for (const [file, needs] of Object.entries(READERS).filter(([f]) => f !== 'CLAUDE.md' || !notHeld(f))) {
    const text = file === 'CLAUDE.md' ? loadInstructions(root).text : read(file);
    assert.deepEqual(missing(text), [], `${file} names a file that is not there`);
    const named = namedInstructions(text);
    for (const need of needs) {
      const want = need.includes('/') ? need : instructionFile(need);
      assert.ok(named.includes(want), `${file} does not name ${want}`);
    }
  }
  for (const dir of fs.readdirSync(path.join(systemRoot(), 'skills'))) {
    const skill = `${systemPrefix()}skills/${dir}/SKILL.md`;
    if (fs.existsSync(path.join(root, skill))) assert.deepEqual(missing(read(skill)), [], `${skill} names a file that is not there`);
  }
});

// protects: [1978-c237bb] a train rule leaking into an app-only start, or missing from a conductor's, in a product and in the system's own repository
test('#1443 an app-only start carries no train rule, a conductor start carries them all', () => {
  const app = loadInstructions(root).text;
  const conductor = loadInstructionSet(root, 'conductor').text;
  for (const rule of [
    '**Every train starts from a control issue**',
    '- **the gate before every car**',
    '**Every train ends with a close-out issue**',
    '| **2, the last by default** | Sonnet alone | only after round 1\'s fixes |',
    '**A car\'s release goes through the queue**',
    '**Milestones are the sprints',
    '**The full suite runs where the deployment runs it**',
    '**Applying is a separate, deliberate job**',
  ]) {
    assert.equal(app.includes(rule), false, `an app-only start carries ${rule}`);
    assert.ok(conductor.includes(rule), `a conductor's start lacks ${rule}`);
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'instructions-1443-'));
  try {
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '# x\n');
    fs.mkdirSync(path.join(dir, INSTRUCTIONS), { recursive: true });
    assert.throws(() => loadInstructionSet(dir, 'conductor'), { message: `the conductor set reads ${instructionFile('trains')}, which does not exist` });
    for (const f of ALL) fs.writeFileSync(path.join(dir, f), '# rules\n');
    assert.equal(loadInstructionSet(dir, 'conductor').files.length, 1 + ALL.length);
    fs.writeFileSync(path.join(dir, instructionFile('reviews')), '# rules\n@ladder.md\n');
    assert.throws(() => loadInstructionSet(dir, 'conductor'), /reviews\.md imports @ladder\.md: a file read on demand is read as written/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("#1443 an app-only start carries the product's always rules", { skip: notHeld('CLAUDE.md') }, () => {
  const app = loadInstructions(root).text;
  for (const rule of ['**Never apply a migration in auto mode.**', '**Merging a PR does not apply its migration. Nothing does**', '**Do every task in its own git worktree**']) assert.ok(app.includes(rule), rule);
});

/** @param {string} dir @param {Record<string, string>} files */
const lay = (dir, files) => {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
};
/** The figures of a line: its bytes, then its tokens. @param {string[]} lines @param {string} start */
const figures = (lines, start) => {
  const line = lines.find((l) => l.startsWith(start)) ?? assert.fail(`no line ${start}:\n${lines.join('\n')}`);
  return [...line.matchAll(/~?([\d,]+) (bytes|tokens)/g)].map((m) => Number(m[1].replaceAll(',', '')));
};
const STARTED = 'started';
const sized = (/** @type {string} */ t) => `${Buffer.byteLength(t, 'utf8')} bytes, ~${Math.ceil(Buffer.byteLength(t, 'utf8') / 3)} tokens`;
const SERVER = `export const INSTRUCTIONS = 'Answers status questions.';
export const TOOLS = [{ name: 'status', description: 'The whole status.', inputSchema: { type: 'object', properties: {} } }, { name: 'car', description: 'One car.', inputSchema: { type: 'object', properties: { car: { type: 'integer' } } } }];
if (process.argv[1] === (await import('node:url')).fileURLToPath(import.meta.url)) (await import('node:fs')).writeFileSync(new URL('${STARTED}', import.meta.url), 'started');
`;

// protects: [2159-496b0f] a start whose skills, session hook or MCP metadata go uncounted, the sessions rule counted twice when imported or not at all, a deferred payload in the eager total, or a server started to be measured
test('[2159-496b0f] --tokens counts the whole start: the sessions rule once, the skills, the hook, the MCP metadata eager and deferred apart, disabled and unavailable said', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'instructions-2159-'));
  try {
    const [root, system, account] = ['product', 'system', 'account'].map((d) => path.join(dir, d));
    const sessions = instructionFile('sessions');
    lay(root, { 'CLAUDE.md': '# rules\n@AGENTS.md\n', 'AGENTS.md': `${SESSIONS_POINTER}\n`, ...Object.fromEntries(ALL.map((f) => [f, '# rules\n'])), '.claude/skills/train-a/SKILL.md': '---\nname: train-a\ndescription: What it is for.\n---\n' });
    lay(system, { '.claude-plugin/marketplace.json': JSON.stringify({ name: 'market', plugins: [{ name: 'trains-plugin' }] }), '.mcp.json': JSON.stringify({ mcpServers: { trains: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/server.mjs'] }, gone: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/gone.mjs'] } } }), 'server.mjs': SERVER });
    const key = catalog(system).key;
    lay(account, { 'settings.json': JSON.stringify({ enabledPlugins: { [key]: true } }) });
    const estimate = (/** @type {string} */ t) => Math.ceil(Buffer.byteLength(t, 'utf8') / 3);
    const lines = await tokenLines(root, estimate, { account, system });

    assert.deepEqual(loadInstructionSet(root, 'app').files.map((f) => f.file), ['CLAUDE.md', 'AGENTS.md', sessions], 'the sessions rule an ordinary session reads');
    lay(root, { 'CLAUDE.md': `# rules\n@AGENTS.md\n@${sessions}\n` });
    assert.deepEqual(loadInstructionSet(root, 'app').files.map((f) => f.file), ['CLAUDE.md', 'AGENTS.md', sessions], 'imported, it is counted once');
    assert.ok(lines.includes(`  ${sessions}: 8 bytes, ~3 tokens`), lines.join('\n'));

    const app = figures(lines, 'app: ');
    const skills = figures(lines, 'skills: 1 listed, ');
    assert.deepEqual(skills, [24, 8], 'name and description');
    assert.deepEqual(figures(lines, '  trains: instructions, eager: '), [25, 9]);
    const names = figures(lines, '  trains: 2 tool names, eager: ');
    const deferred = figures(lines, '  trains: 2 tool descriptions and schemas, deferred');
    assert.ok(deferred[0] > 100, String(deferred));
    assert.ok(lines.includes(`mcp: ${key} enabled, 2 server(s) read as metadata, none started`), lines.join('\n'));
    assert.match(lines.find((l) => l.startsWith('  gone: ')) ?? '', /^ {2}gone: unavailable: gone\.mjs did not load/);
    assert.match(lines.find((l) => l.startsWith('session hook: ')) ?? '', /^session hook: 0 bytes at a start that finds the primary checkout current or moves it .*; about [\d,]+ bytes/);
    const whole = figures(lines, 'whole start, app: ');
    assert.deepEqual(whole.slice(0, 2), [app[0] + skills[0] + 25 + names[0], app[1] + skills[1] + 9 + names[1]], 'eager: the set, the skills, the instructions and the tool names');
    assert.ok(whole.includes(deferred[0]), 'the deferred payload said apart, never in the eager total');
    assert.equal(fs.existsSync(path.join(system, STARTED)), false, 'read as metadata: the server never started');

    lay(account, { 'settings.json': JSON.stringify({ enabledPlugins: { [key]: true }, skillOverrides: { 'train-a': 'off' } }) });
    assert.ok((await tokenLines(root, estimate, { account, system })).includes("skills: 0 listed, 0 bytes, ~0 tokens at every session's start"), 'a skill the overrides hide counts nothing');
    lay(account, { 'settings.json': JSON.stringify({ enabledPlugins: { [key]: true } }), 'skills/train-a/SKILL.md': '---\nname: train-a\ndescription: A pointer, longer than the copy.\n---\n' });
    lay(system, { 'skills/train-a/SKILL.md': '---\nname: train-a\ndescription: The plugin.\n---\n' });
    const twice = await tokenLines(root, estimate, { account, system });
    assert.match(twice.find((l) => l.startsWith('skills: ')) ?? '', /^skills: 2 listed, .*; listed twice: train-a: node .*doctor\.mjs names the fix$/);
    assert.ok(twice.includes(`  train-a: ${sized('train-a: A pointer, longer than the copy.')}`) && twice.includes(`  trains-plugin:train-a: ${sized('trains-plugin:train-a: The plugin.')}`), 'each listing measured from its own text');
    fs.rmSync(path.join(system, 'skills'), { recursive: true });
    fs.rmSync(path.join(account, 'skills'), { recursive: true });

    const git = (/** @type {string[]} */ ...args) => execFileSync('git', ['-C', root, ...args], { stdio: 'ignore', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
    git('init', '-q');
    lay(root, { 'CLAUDE.md': `# rules\n${'x'.repeat(50_000)}\n@AGENTS.md\n` });
    git('add', '-A');
    git('commit', '-qm', 'main grew');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    lay(root, { 'CLAUDE.md': '# rules\n@AGENTS.md\n' });
    const hookAt = (await tokenLines(root, estimate, { account, system })).find((l) => l.startsWith('session hook: ')) ?? '';
    assert.ok(Number(/about ([\d,]+) bytes/.exec(hookAt)?.[1].replaceAll(',', '')) > 40_000, `origin/main's rules, cut as the hook cuts them: ${hookAt}`);
    assert.match(hookAt, /about 4\d,\d{3} bytes/, 'cut at 40,000 characters with its note, not the 50,000 of the file');

    lay(account, { 'settings.json': '{}' });
    const off = await tokenLines(root, estimate, { account, system });
    assert.ok(off.includes(`mcp: disabled: no settings scope here turns ${key} on, so trains, gone loads nothing`), off.join('\n'));
    lay(root, { [CLAUDE_SETTINGS]: JSON.stringify({ enabledPlugins: { [key]: true } }) });
    assert.ok((await tokenLines(root, estimate, { account, system })).some((l) => l.startsWith(`mcp: ${key} enabled`)), "the project's settings turn it on too");
    fs.rmSync(path.join(system, '.mcp.json'));
    assert.match((await tokenLines(root, estimate, { account, system })).find((l) => l.startsWith('mcp: ')) ?? '', /^mcp: unavailable: .*\.mcp\.json was not read/);

    lay(account, { 'settings.json': JSON.stringify({ enabledPlugins: { [catalog(systemRoot()).key]: true } }) });
    const real = await tokenLines(root, estimate, { account, system: systemRoot() });
    assert.deepEqual(figures(real, '  trains: instructions, eager: ')[0], Buffer.byteLength(SERVER_INSTRUCTIONS, 'utf8'), "the status server's own text");
    assert.ok(real.some((l) => l.startsWith(`  trains: ${TOOLS.length} tool descriptions and schemas, deferred`)), real.join('\n'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
