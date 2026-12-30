// The plugin as a person installs it (#2866): ci/plugin-check.mjs runs this file under the pinned Claude Code, over the unpacked export it names.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { isPointer } from '../../../lib/skill-pointers.mjs';

const { PLUGIN_CHECK_ROOT: PLUGIN = '', PLUGIN_CHECK_CLI: CLI = '' } = process.env;
assert.ok(PLUGIN && CLI, 'ci/plugin-check.mjs runs this file and names the plugin and the CLI');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-skills-')));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const MARKETPLACE = '.claude-plugin/marketplace.json';
const ADDRESS = 'https://github.com/example/trains.git';
const market = JSON.parse(fs.readFileSync(path.join(PLUGIN, MARKETPLACE), 'utf8'));
const NAME = market.plugins[0].name;
const SHIPPED = fs.readdirSync(path.join(PLUGIN, 'skills')).sort();
const UNLISTED = 'unlisted';

/** A product beside an empty account, the plugin's folder at its root, holding one skill more that the marketplace's entry does not list. @param {string} name */
function product(name) {
  const [root, home] = ['product', 'home'].map((d) => path.join(tmp, name, d));
  const folder = path.join(root, NAME);
  fs.mkdirSync(home, { recursive: true });
  fs.cpSync(PLUGIN, folder, { recursive: true });
  fs.mkdirSync(path.join(folder, 'skills', UNLISTED));
  fs.writeFileSync(path.join(folder, 'skills', UNLISTED, 'SKILL.md'), `---\nname: ${UNLISTED}\ndescription: A text the plugin must not list.\n---\n`);
  const env = { PATH: process.env.PATH, HOME: home, TMPDIR: os.tmpdir(), MCP_TIMEOUT: '120000', DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  const claude = (/** @type {string[]} */ ...args) => spawnSync(CLI, args, { cwd: root, env, encoding: 'utf8', timeout: 240_000, input: '', maxBuffer: 1e8 });
  return { root, home, folder, claude };
}

/** The README's two commands, then what a session starts with; no login, so it ends before any model is asked. @param {ReturnType<typeof product>} p @param {string} source */
function started(p, source) {
  for (const args of [['marketplace', 'add', source], ['install', `${NAME}@${market.name}`, '--scope', 'project']]) {
    const r = p.claude('plugin', ...args);
    assert.equal(r.status, 0, `claude plugin ${args.join(' ')}: ${r.stdout}${r.stderr}`);
  }
  const said = p.claude('-p', 'hi', '--output-format', 'stream-json', '--verbose');
  const init = said.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((l) => l.subtype === 'init');
  assert.ok(init, `no session started: ${said.stdout}${said.stderr}`);
  const at = init.plugins.find((/** @type {{ name: string }} */ x) => x.name === NAME).path;
  return { at, commands: init.slash_commands, skills: init.skills.filter((/** @type {string} */ s) => s.startsWith(`${NAME}:`)).map((/** @type {string} */ s) => s.slice(NAME.length + 1)).sort() };
}

/** Each skill once, by the pointer the entry names. @param {ReturnType<typeof started>} seen */
function pointersAlone({ at, skills }) {
  assert.deepEqual(skills, SHIPPED);
  const listed = JSON.parse(fs.readFileSync(path.join(at, MARKETPLACE), 'utf8')).plugins[0].skills;
  assert.deepEqual(listed.map((/** @type {string} */ d) => path.basename(d)), SHIPPED);
  for (const dir of listed) assert.ok(isPointer(fs.readFileSync(path.join(at, dir, 'SKILL.md'), 'utf8')), dir);
}

/** The hooks module's own command, and the status server's answer, which a session does not wait for and `mcp list` does. @param {ReturnType<typeof product>} p @param {ReturnType<typeof started>} seen */
function hooksAndServer(p, { commands }) {
  assert.ok(commands.includes('trains-dispatcher'), 'the hooks module registered its command');
  const file = path.join(p.home, '.claude.json');
  const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...kept, projects: { ...kept.projects, [p.root]: { hasTrustDialogAccepted: true } } }));
  const servers = p.claude('mcp', 'list').stdout;
  assert.match(servers, new RegExp(`^plugin:${NAME}:trains: .*mcp-server\\.mjs .* ✔ Connected$`, 'm'), servers);
}

// protects: [2866-d551e8] the plugin of a repository's address listing the skills' texts, a skill twice or not at all, or starting no hooks or status server
test("[2866-cf9b25] installed from its marketplace's address, the plugin lists each shipped skill once, by its pointer, and its hooks and status server start", () => {
  const p = product('address');
  const git = (/** @type {string[]} */ ...args) => execFileSync('git', ['-C', p.folder, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { stdio: 'ignore' });
  git('init', '-q');
  git('add', '-A', '-f');
  git('commit', '-qm', 'release');
  const served = path.join(tmp, 'address', 'served');
  fs.renameSync(p.folder, served);
  fs.writeFileSync(path.join(p.home, '.gitconfig'), `[url "file://${served}"]\n\tinsteadOf = ${ADDRESS}\n`);
  const seen = started(p, ADDRESS);
  pointersAlone(seen);
  hooksAndServer(p, seen);
});

// protects: [2866-d551e8] the offline way in listing skills/, as --plugin-dir did, or starting no hooks or status server
test('[2866-88e5c3] an unpacked zip added as a marketplace lists the pointers alone, and its hooks and status server start', () => {
  const p = product('folder');
  const seen = started(p, `./${NAME}`);
  pointersAlone(seen);
  hooksAndServer(p, seen);
});

// protects: this file reading a green where Claude Code goes back to skills/
test('an entry that lists no skill lists skills/, the unlisted one among them', () => {
  const p = product('no-list');
  const { skills: _, ...entry } = market.plugins[0];
  fs.writeFileSync(path.join(p.folder, MARKETPLACE), JSON.stringify({ ...market, plugins: [entry] }));
  assert.deepEqual(started(p, `./${NAME}`).skills, [...SHIPPED, UNLISTED].sort());
});
