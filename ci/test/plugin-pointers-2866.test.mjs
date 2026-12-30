import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { tokenLines } from '../../lib/instructions.mjs';
import { catalog, MARKETPLACE_FILE, pluginSkills, sessionListing, skillsIn } from '../../lib/plugin-settings.mjs';
import { isPointer, pointerText } from '../../lib/skill-pointers.mjs';
import { checkSkills, filesUnder, frontMatter, syncSkills } from '../../lib/skills.mjs';
import { SYSTEM_FOLDER, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { exportPaths, keptBy } from '../../move/paths.mjs';
import { skillText } from '../../train/rt-skill.mjs';
import { INSTALL_LAUNCHER } from '../../train/watch/schedule-line.mjs';
import { copySystem } from './fixtures/product.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-pointers-2866-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const read = (/** @type {string} */ root, /** @type {string} */ file) => fs.readFileSync(path.join(root, file), 'utf8');
/** @param {string} root @param {Record<string, string>} files */
function lay(root, files) {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  return root;
}
const skillOf = (/** @type {string} */ name, description = `What ${name} is for.`) => `---\nname: ${name}\ndescription: ${description}\n---\n\nThe text.\n`;
const market = (/** @type {string[] | undefined} */ skills) => `${JSON.stringify({ name: 'market', plugins: [{ name: 'trains', source: './', skills }] }, null, 2)}\n`;
const pointerOf = (/** @type {string} */ name) => `plugin/skills/${name}/SKILL.md`;
const NOT_ROOT = systemPrefix() ? "the system is not the repository's root, whose plugin alone is written" : false;

// protects: a skill the plugin does not list, or lists by an old description, passing the check (integration)
test('[2866-62106a] a skill with no pointer, a pointer that differs, an entry that lacks one and a pointer to no skill each fail the check, and --sync mends them', { skip: NOT_ROOT }, () => {
  const root = lay(path.join(tmp, 'own'), { [MARKETPLACE_FILE]: market(undefined), 'skills/train-a/SKILL.md': skillOf('train-a'), 'skills/train-b/SKILL.md': skillOf('train-b') });
  const cli = (/** @type {string[]} */ ...args) => spawnSync(process.execPath, [path.join(systemRoot(), 'lib/skills.mjs'), ...args, root], { encoding: 'utf8' });
  syncSkills(root);
  assert.deepEqual(checkSkills(root), []);
  assert.deepEqual(JSON.parse(read(root, MARKETPLACE_FILE)).plugins[0].skills, ['./plugin/skills/train-a', './plugin/skills/train-b']);
  assert.deepEqual(syncSkills(root), { wrote: [], removed: [] }, 'in step, nothing is written');

  const breaks = /** @type {[string, () => void, RegExp][]} */ ([
    ['no pointer', () => fs.rmSync(path.join(root, pointerOf('train-b'))), /^plugin\/skills\/train-b\/SKILL\.md: missing, /],
    ['a pointer edited', () => fs.appendFileSync(path.join(root, pointerOf('train-a')), 'More.\n'), /^plugin\/skills\/train-a\/SKILL\.md: differs from /],
    ['an entry that lacks one', () => fs.writeFileSync(path.join(root, MARKETPLACE_FILE), market(['./plugin/skills/train-a'])), /^\.claude-plugin\/marketplace\.json: its entry does not list each /],
    ['an entry with no list', () => fs.writeFileSync(path.join(root, MARKETPLACE_FILE), market(undefined)), /^\.claude-plugin\/marketplace\.json: its entry does not list each /],
    ['a pointer to no skill', () => lay(root, { [pointerOf('train-gone')]: skillOf('train-gone') }), /^plugin\/skills\/train-gone\/SKILL\.md: the plugin's pointer to no skill/],
  ]);
  for (const [what, spoil, said] of breaks) {
    spoil();
    const red = checkSkills(root);
    assert.deepEqual([red.length, said.test(red[0])], [1, true], `${what}: ${red.join('\n')}`);
    assert.equal(cli().status, 1, what);
    assert.equal(cli('--sync').status, 0, what);
    assert.deepEqual(checkSkills(root), [], what);
  }
  assert.ok(!filesUnder(root, 'plugin/').includes(pointerOf('train-gone')));

  lay(root, Object.fromEntries(['skills', '.claude/skills'].map((d) => [`${d}/train-a/SKILL.md`, skillOf('train-a', 'Changed.')])));
  assert.match(checkSkills(root).join('\n'), /^plugin\/skills\/train-a\/SKILL\.md: differs from .*$/, "the source's description moved on alone");
});

// protects: a plugin's pointer that is no pointer to the tools, says "(pointer)" where nothing else is listed, or leaves a new machine with nothing to do
test("this tree's plugin holds a pointer per skill, under its own description, and rt-setup's offers the install", () => {
  const listed = pluginSkills(systemRoot());
  assert.deepEqual(listed.map((s) => s.name), skillsIn(systemRoot()));
  for (const { name, dir } of listed) {
    assert.equal(dir, path.join(systemRoot(), 'plugin', 'skills', name));
    const text = read(dir, 'SKILL.md');
    assert.deepEqual(frontMatter(text), frontMatter(read(systemRoot(), `skills/${name}/SKILL.md`)), name);
    assert.ok(isPointer(text) && text.includes(`run \`~/.local/bin/rt skill ${name}\``), name);
    assert.ok(text.includes(INSTALL_LAUNCHER), name);
    const [, step] = text.split('\n3. ');
    assert.equal(/ask whether to run it/.test(step) && step.includes("On the person's yes run it, then the command of step 1, chosen anew,"), name === 'rt-setup', name);
    assert.equal(/, and stop:/.test(step), name !== 'rt-setup', name);
    assert.match(text, /^5\. Skip the text's \*\*Versions\*\* step/m, `${name}: a text of another release than the plugin's is no mismatch`);
  }
});

// protects: a machine whose rt is another program sent to it, past the one of its own name, or a no answered from the plugin's own files, another release than the installed one (#2869)
test("the plugin's rt-setup tells the two launchers apart at each step, and on a no it stops", () => {
  const text = read(systemRoot(), pointerOf('rt-setup'));
  assert.equal(text.split('~/.local/bin/rt skill').length - 1, 2, 'allowed, and in step 1 alone');
  assert.ok(text.includes('`~/.local/bin/rational-trains skill rt-setup` where `~/.local/bin/rt` is another program, one without the line `# @rt-launcher@`'));
  assert.ok(read(systemRoot(), 'bin/rt').split('\n').includes('# @rt-launcher@'));
  assert.match(text, /^2\. Only where that program is not there, or it exits 2 /m);
  for (const each of [text, pointerText({ name: 'rt-setup', description: 'd' }, 'rational-trains')]) {
    assert.match(each, /On a no, say that nothing was installed .*, and stop\.$/m);
    for (const gone of ['--copy', 'bootstrap.mjs', 'CLAUDE_PLUGIN_ROOT']) assert.ok(!each.includes(gone), gone);
  }
});

// protects: a plugin's pointer laid in a repository without the system answering `rt skill` with itself, without end
test("a repository without the system whose skill is the plugin's pointer gets the release's text", () => {
  const repo = lay(path.join(tmp, 'other'), { '.claude/skills/factory/SKILL.md': read(systemRoot(), pointerOf('factory')) });
  assert.match(skillText('factory', repo, { home: tmp, env: {}, log: () => {} }), /^skill factory, release \d/);
});

// protects: the listing and the tokens counted from the texts no session of a newer plugin lists, or an older plugin counted as listing none
test("[2866-2af519] the session listing and the tokens' count read the pointers of a plugin that lists them, and skills/ of an older one", async () => {
  const texts = { 'skills/train-a/SKILL.md': skillOf('train-a', 'The text its release ships.'), 'skills/train-b/SKILL.md': skillOf('train-b') };
  const older = lay(path.join(tmp, 'older'), { [MARKETPLACE_FILE]: market(undefined), ...texts });
  const newer = lay(path.join(tmp, 'newer'), { [MARKETPLACE_FILE]: market(['./plugin/skills/train-a', './plugin/skills/gone']), [pointerOf('train-a')]: skillOf('train-a', 'The pointer.'), ...texts });
  const rules = fs.readdirSync(path.join(systemRoot(), 'instructions')).map((f) => `${systemPrefix()}instructions/${f}`);
  const root = lay(path.join(tmp, 'product'), Object.fromEntries(['CLAUDE.md', 'AGENTS.md', ...rules].map((f) => [f, '# rules\n'])));
  const account = lay(path.join(tmp, 'account'), { 'settings.json': JSON.stringify({ enabledPlugins: { [catalog(newer).key]: true } }) });
  const files = (/** @type {string} */ system) => sessionListing({ account, root, system }).files.map((f) => [f.name, path.relative(system, f.file)]);
  assert.deepEqual(files(newer), [['trains:train-a', pointerOf('train-a')]], 'a folder it names that holds no skill is none');
  assert.deepEqual(files(older), [['trains:train-a', 'skills/train-a/SKILL.md'], ['trains:train-b', 'skills/train-b/SKILL.md']]);

  const count = async (/** @type {string} */ system) => (await tokenLines(root, (t) => t.length, { account, system })).filter((l) => /^ {2}trains:train-/.test(l) || l.startsWith('skills: '));
  const bytes = (/** @type {string} */ t) => `${t.length} bytes, ~${t.length} tokens`;
  assert.deepEqual((await count(newer)).slice(1), [`  trains:train-a: ${bytes('trains:train-a: The pointer.')}`]);
  assert.match((await count(older))[0], /^skills: 2 listed, /);
});

// protects: a product given plugin/ at its root, or its release's own files written over by its sync, which its digest then refuses (integration)
test("a product's copy carries plugin/ in the system's folder alone, its sync leaves it as the release has it, and a release exports it", { skip: NOT_ROOT }, () => {
  const product = lay(path.join(tmp, 'pinned'), { [MARKETPLACE_FILE]: market(undefined) });
  copySystem(path.join(product, SYSTEM_FOLDER), { tests: false });
  const at = `${SYSTEM_FOLDER}/${pointerOf('factory')}`;
  fs.appendFileSync(path.join(product, at), 'As an older release has it.\n');
  const before = filesUnder(product, `${SYSTEM_FOLDER}/plugin/`);
  const r = spawnSync(process.execPath, [path.join(product, SYSTEM_FOLDER, 'lib/skills.mjs'), '--sync', product], { encoding: 'utf8', env: { ...process.env, RT_PRODUCT_ROOT: product } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^wrote \.claude\/skills\/factory\/SKILL\.md$/m);
  assert.doesNotMatch(r.stdout, /plugin\/|marketplace/);
  assert.match(read(product, at), /As an older release has it\.\n$/);
  assert.deepEqual(filesUnder(product, `${SYSTEM_FOLDER}/plugin/`), before);
  assert.deepEqual(fs.readdirSync(product).sort(), ['.claude', '.claude-plugin', SYSTEM_FOLDER]);
  assert.equal(read(product, MARKETPLACE_FILE), market(undefined), "a marketplace of the product's own is its own");

  const own = filesUnder(systemRoot(), 'plugin/');
  const paths = exportPaths(filesUnder(systemRoot(), 'lib/').concat(own)).paths.map((p) => p.path);
  for (const file of own) assert.ok(keptBy(file, paths), file);
});
