import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { pluginSettingsAlone } from '../../train/copy-update.mjs';
import { tagOf } from '../../train/dispatch-cron.mjs';
import { wizardChangesOff } from '../../train/deployment.mjs';
import { pluginRemoval } from '../../train/uninstall.mjs';
import { catalog, CLAUDE_SETTINGS, copyRelease, listed, LOCAL_SETTINGS, OWN_REPOSITORY, pluginVerdict, readClaudeSettings, sessionListing, skillsIn, twice } from '../../train/setup/plugin-settings.mjs';
import { MARKER } from '../../lib/skill-pointers.mjs';
import { main as bootstrap } from '../../train/setup/bootstrap.mjs';
import { KEPT_ANSWERS, main as wizard } from '../../train/setup/wizard.mjs';
import { loadSettings, stateFolder } from '../../lib/settings.mjs';
import { step } from '../../train/setup/steps/45-plugin.mjs';
import { onMain } from '../../train/setup/steps/60-machine-install.mjs';
import { pointerPlan } from '../../lib/skill-pointers.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { copySystem } from '../../ci/test/fixtures/product.mjs';

const dirs = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const tmp = () => (dirs.push(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-settings-')))), dirs.at(-1));
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const cat = catalog();
const SKILLS = skillsIn(systemRoot());
const OWN = { permissions: { allow: ['Bash(npm test)'] }, enabledPlugins: { 'other@market': true }, skillOverrides: { mine: 'name-only' }, model: 'opus' };

/** A product as bootstrap leaves it: the copy's skills, their copies in .claude/skills/, the product's own settings. */
function product(settings = OWN) {
  const root = tmp();
  copySystem(path.join(root, 'rational-trains'), { tests: false });
  fs.writeFileSync(path.join(root, 'rational-trains.copy'), 'source example-owner/example-system\ncommit 0000000\n');
  if (settings) fs.mkdirSync(path.join(root, '.claude'), { recursive: true }), fs.writeFileSync(path.join(root, CLAUDE_SETTINGS), JSON.stringify(settings, null, 2));
  skills(root, '--sync');
  return root;
}

/** The copy's own lib/skills.mjs, as bootstrap and the update's trial run it. @param {string} root @param {string[]} args */
function skills(root, ...args) {
  const r = spawnSync(process.execPath, [path.join(root, 'rational-trains/lib/skills.mjs'), ...args, root], { encoding: 'utf8', env: { ...process.env, RT_PRODUCT_ROOT: root } });
  return { status: r.status, lines: `${r.stdout}${r.stderr}`.trim().split('\n') };
}

const io = (root, dryRun = false) => /** @type {any} */ ({ root, dryRun, run: () => ({ status: 0, stdout: '', stderr: '' }) });
const register = (root, dryRun = false) => {
  const f = step.detect(io(root), /** @type {any} */ ({ steps: ['plugin'] }));
  return step.apply(f, { register: 'yes' }, io(root, dryRun), /** @type {any} */ ({}));
};
const copies = (root) => fs.readdirSync(path.join(root, '.claude/skills'));
const session = (root, personal = /** @type {string[]} */ ([])) => listed({ project: copies(root), personal, plugin: SKILLS, prefix: cat.plugin, overrides: readClaudeSettings(root)?.skillOverrides });

// protects: the wizard's write keeps every key of the product's file, pins the marketplace at the copy's release with no autoUpdate (#838), its dry run prints the exact change and writes nothing
test('#763 #838 the dry run prints the exact change, pinned; the run merges, every other key kept', () => {
  const root = product();
  const before = fs.readFileSync(path.join(root, CLAUDE_SETTINGS), 'utf8');
  const dry = register(root, true);
  assert.equal(fs.readFileSync(path.join(root, CLAUDE_SETTINGS), 'utf8'), before);
  const diff = dry.lines.map((l) => l.text.trim()).filter((t) => /^[+-] /.test(t));
  assert.deepEqual(diff.slice(0, 2), [
    `+ enabledPlugins.${cat.key}: true`,
    '+ skillOverrides.engineering-principles: "off"',
  ]);
  assert.ok(diff.includes(`+ extraKnownMarketplaces.${cat.marketplace}: {"source":{"source":"github","repo":"example-owner/example-system","ref":"v${copyRelease()}"}}`), diff.join('\n'));
  assert.equal(diff.length, 2 + 2 * SKILLS.length);
  assert.equal(register(root).status, 0);
  const after = readClaudeSettings(root);
  assert.deepEqual({ ...after, enabledPlugins: { 'other@market': true }, skillOverrides: { mine: 'name-only' }, extraKnownMarketplaces: undefined }, { ...OWN, extraKnownMarketplaces: undefined });
  assert.equal(after?.enabledPlugins[cat.key], true);
  assert.equal(pluginVerdict(root, 'rational-trains/').ok, true);
});

// protects: #909 C8 a wizard run from a newer checkout with --root pinning the plugin at its own release, not the product's copy's
test("#909 the pin is the target product's copy's release, never the runner's", () => {
  const root = product();
  fs.writeFileSync(path.join(root, 'rational-trains/VERSION'), '0.0.1\n');
  assert.notEqual(copyRelease(), '0.0.1');
  const diff = register(root, true).lines.map((l) => l.text.trim());
  assert.ok(diff.includes(`+ extraKnownMarketplaces.${cat.marketplace}: {"source":{"source":"github","repo":"example-owner/example-system","ref":"v0.0.1"}}`), diff.join('\n'));
  fs.rmSync(path.join(root, 'rational-trains/VERSION'));
  const refused = register(root, true);
  assert.equal(refused.status, 1);
  assert.match(refused.lines.at(-1)?.text ?? '', /rational-trains\/VERSION names no release \(x\.y\.z\), so the plugin has no version to be pinned to/);
});

// protects: #838 a copy with no x.y.z release names its VERSION file instead of a pin
test('#838 a copy that names no release is no pin', () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, 'VERSION'), 'main\n');
  assert.throws(() => copyRelease(root), new RegExp(`${path.join(root, 'VERSION')} names no release \\(x\\.y\\.z\\), so the plugin has no version to be pinned to`));
  assert.match(copyRelease(), /^\d+\.\d+\.\d+(?:\.[1-9]\d*)?$/);
});

// protects: a settings file that does not parse is never written over, and the stop names it
test('#763 a settings file that does not parse stops the step with its name, untouched', () => {
  const root = product(null);
  fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(root, CLAUDE_SETTINGS), '{ "model": "opus", }');
  const out = register(root);
  assert.equal(out.status, 1);
  assert.ok(out.lines[0].text.includes(path.join(root, CLAUDE_SETTINGS)), out.lines[0].text);
  assert.equal(fs.readFileSync(path.join(root, CLAUDE_SETTINGS), 'utf8'), '{ "model": "opus", }');
  assert.equal(pluginVerdict(root, 'rational-trains/').ok, false);
});

// protects: the copies bootstrap lays and the plugin never list a skill twice, the copies coming back once it is gone
test('#763 after bootstrap, the plugin and the copies list each system skill once', () => {
  const root = product();
  assert.deepEqual(twice(listed({ project: copies(root), personal: [], plugin: SKILLS, prefix: cat.plugin })), SKILLS, 'without the rule, every skill twice');
  register(root);
  assert.deepEqual(twice(session(root)), []);
  assert.deepEqual(session(root).filter((n) => !n.startsWith(`${cat.plugin}:`)), []);
  assert.equal(skills(root).status, 0);
});

// protects: a skill an update adds is turned off by the sync, so it is not listed beside the plugin's
test('#763 after an update adds a skill, the sync turns it off too; the check names one left out', () => {
  const root = product();
  register(root);
  fs.cpSync(path.join(root, 'rational-trains/skills/rt-setup'), path.join(root, 'rational-trains/skills/train-new'), { recursive: true });
  fs.writeFileSync(path.join(root, 'rational-trains/skills/train-new/SKILL.md'), '---\nname: train-new\ndescription: New.\n---\n');
  const added = [...SKILLS, 'train-new'].sort();
  const stale = skills(root);
  assert.equal(stale.status, 1);
  assert.match(stale.lines.join('\n'), /\.claude\/settings\.json: it enables .*train-new would be listed twice/);
  assert.ok(skills(root, '--sync').lines.includes(`wrote ${CLAUDE_SETTINGS}`), 'the line the update stages it by');
  assert.deepEqual(twice(listed({ project: copies(root), personal: added, plugin: added, prefix: cat.plugin, overrides: readClaudeSettings(root)?.skillOverrides })), []);
  assert.deepEqual(skills(root, '--sync').lines.filter((l) => l.startsWith('wrote')), [], 'nothing left to write');
  assert.equal(skills(root).status, 0);
});

// protects: a second deployment's pointers stay on the machine, never naming the plugin's product, and each skill is listed once in both
test("#763 beside a second deployment's pointers, each skill is listed once in either product", () => {
  const home = tmp();
  fs.mkdirSync(path.join(home, '.claude'));
  const lines = [];
  const deployment = (name, plugin) => {
    const root = product(plugin ? OWN : null);
    if (plugin) register(root);
    git(root, 'init', '-q');
    git(root, 'remote', 'add', 'origin', `https://github.com/example-owner/${name}.git`);
    lines.push(`4-59/20 * * * * '${path.join(root, 'rational-trains/train/dispatch.sh')}' --tick  ${tagOf(name)}`);
    return root;
  };
  const shop = deployment('shop', true);
  const other = deployment('other', false);
  const plan = pointerPlan({ env: { ...process.env, HOME: home, RT_CLAUDE_ACCOUNTS: '' }, schedule: `${lines.join('\n')}\n` });
  assert.deepEqual(plan.plugin, ['example-owner/shop']);
  assert.deepEqual([...plan.texts.keys()], SKILLS);
  assert.ok([...plan.texts.values()].every((t) => t.includes('example-owner/other') && !t.includes('example-owner/shop')));
  const pointers = [...plan.texts.keys()];
  assert.deepEqual(twice(session(shop, pointers)), []);
  assert.deepEqual(twice(listed({ project: copies(other), personal: pointers, plugin: [], prefix: cat.plugin })), []);
  const alone = pointerPlan({ env: { ...process.env, HOME: home, RT_CLAUDE_ACCOUNTS: '' }, schedule: `${lines[0]}\n` });
  assert.equal(alone.texts.size, 0, 'no pointer where the plugin serves every deployment');
});

// protects: [2159-82da80] a shared pointer a plugin-free deployment keeps read as a duplicate, a duplicate no override hides passing as one listing, or the local file's word lost
test('[2159-82da80] what a session lists, read from the files: plugin-only, plugin-free and mixed once each; a plugin on in the account alone lists every skill twice', () => {
  const account = tmp();
  const view = (/** @type {string} */ root) => sessionListing({ account, root, system: systemRoot() });
  const shop = product();
  register(shop);
  const plain = product(null);

  assert.deepEqual([view(shop).plugin, view(shop).twice, view(shop).names], [true, [], SKILLS.map((n) => `${cat.plugin}:${n}`)], 'plugin-only');
  assert.deepEqual([view(plain).plugin, view(plain).twice, view(plain).names], [false, [], SKILLS], 'plugin-free: the copies');
  for (const n of SKILLS) fs.mkdirSync(path.join(account, 'skills', n), { recursive: true }), fs.writeFileSync(path.join(account, 'skills', n, 'SKILL.md'), `---\nname: ${n}\ndescription: (pointer) x\n---\n${MARKER}\n`);
  assert.deepEqual([view(plain).twice, view(plain).names], [[], SKILLS], "plugin-free: a pointer over the copy of its name, listed once");
  assert.deepEqual([view(shop).twice, view(shop).names.length], [[], SKILLS.length], 'mixed: the shared pointer kept, hidden by the overrides');

  fs.writeFileSync(path.join(account, 'settings.json'), JSON.stringify({ enabledPlugins: { [cat.key]: true } }));
  assert.deepEqual(view(plain).twice, SKILLS, 'on in the account alone: the pointer and the plugin, each skill twice');
  fs.writeFileSync(path.join(account, 'settings.json'), JSON.stringify({ enabledPlugins: { [cat.key]: true }, skillOverrides: Object.fromEntries(SKILLS.flatMap((n) => [[n, 'off'], [`${cat.plugin}:${n}`, 'on']])) }));
  assert.deepEqual(view(plain).twice, [], "the account's own overrides hide them");
  fs.writeFileSync(path.join(shop, LOCAL_SETTINGS), JSON.stringify({ enabledPlugins: { [cat.key]: false } }));
  assert.equal(view(shop).plugin, false, 'the local file has the last word');
});

// protects: the uninstall takes out the plugin's entries and nothing of the product's
test('#763 the uninstall removes the two keys and the overrides, nothing else; a file they alone filled goes', () => {
  const root = product();
  git(root, 'init', '-q');
  register(root);
  git(root, 'add', '-A');
  const removal = pluginRemoval(root);
  assert.deepEqual(removal?.value, OWN);
  assert.ok(removal?.lines.includes(`- enabledPlugins.${cat.key}: true`));
  const only = product({});
  git(only, 'init', '-q');
  register(only);
  git(only, 'add', '-A');
  assert.equal(pluginRemoval(only)?.value, null);
});

// protects: the machine-install step commits the settings only when the plugin's entries are the whole change
test("#763 the wizard's files hold the settings when the plugin's entries are their only change", () => {
  const root = product();
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'the product');
  git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const read = (/** @type {string[]} */ args) => {
    try {
      return git(root, ...args);
    } catch {
      return null;
    }
  };
  register(root);
  assert.deepEqual(wizardChangesOff(read, root)?.map((o) => o.file), [CLAUDE_SETTINGS]);
  fs.writeFileSync(path.join(root, CLAUDE_SETTINGS), JSON.stringify({ ...readClaudeSettings(root), model: 'sonnet' }));
  assert.deepEqual(wizardChangesOff(read, root)?.map((o) => [o.file, o.state]), [[CLAUDE_SETTINGS, 'yours']], "a change of the person's own stays theirs to commit");
});

// protects: a commit of the person's own to the settings, on main and not on origin, is never pushed with the wizard's files
test("#763 a commit of the person's own to the settings keeps the push guard", () => {
  const root = product();
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'the product');
  git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  register(root);
  fs.writeFileSync(path.join(root, CLAUDE_SETTINGS), JSON.stringify({ ...readClaudeSettings(root), model: 'sonnet' }));
  git(root, 'commit', '-qam', 'my own settings');
  fs.writeFileSync(path.join(root, 'rational-trains.product.conf'), 'RT_APP_DIR=.\n');
  git(root, 'add', '-N', 'rational-trains.product.conf');
  const run = (/** @type {string} */ file, /** @type {string[]} */ args) => {
    try {
      return { status: 0, stdout: execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }), stderr: '' };
    } catch {
      return { status: 1, stdout: '', stderr: '' };
    }
  };
  const said = onMain(/** @type {any} */ ({ root, run }));
  assert.ok(!said.commands.some((c) => c.id === 'product-push'), JSON.stringify(said));
  assert.match(said.lines.map((l) => l.text).join('\n'), /main holds commits of yours that origin\/main lacks \(\w+ my own settings\)/);
});

/** A product on main, origin/main at its first commit. */
const onOrigin = () => {
  const root = product();
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'the product');
  git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  return root;
};
const gitRun = (/** @type {string} */ file, /** @type {string[]} */ args) => {
  try {
    return { status: 0, stdout: execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }), stderr: '' };
  } catch {
    return { status: 1, stdout: '', stderr: '' };
  }
};

// protects: a token committed to the settings and taken back in the working tree alone, published by the offered push (#822 C20)
test("#822 C20 a settings commit the working tree took back keeps the push guard; the plugin's change alone is offered the push", () => {
  const root = onOrigin();
  register(root);
  const plugin = fs.readFileSync(path.join(root, CLAUDE_SETTINGS), 'utf8');
  fs.writeFileSync(path.join(root, CLAUDE_SETTINGS), JSON.stringify({ ...readClaudeSettings(root), env: { API_TOKEN: 'stand-in-token' } }));
  git(root, 'commit', '-qam', 'a token');
  fs.writeFileSync(path.join(root, CLAUDE_SETTINGS), plugin);
  const taken = onMain(/** @type {any} */ ({ root, run: gitRun }));
  assert.deepEqual(taken.commands.map((c) => c.id), ['product-commit'], JSON.stringify(taken));
  assert.match(taken.lines.map((l) => l.text).join('\n'), /main holds commits of yours that origin\/main lacks \(\w+ a token\)/);

  const clean = onOrigin();
  register(clean);
  git(clean, 'commit', '-qam', 'the plugin');
  assert.deepEqual(onMain(/** @type {any} */ ({ root: clean, run: gitRun })).commands.map((c) => c.id), ['product-push']);
});

// protects: the plugin read as registered while Claude Code cannot fetch it, its marketplace missing (#822 C21)
test('#822 C21 the plugin on without its marketplace is not settled, the check reads ❌, and the step writes the marketplace back', () => {
  const root = product();
  register(root);
  const { extraKnownMarketplaces, ...rest } = /** @type {any} */ (readClaudeSettings(root));
  assert.ok(extraKnownMarketplaces?.[cat.marketplace]);
  fs.writeFileSync(path.join(root, CLAUDE_SETTINGS), JSON.stringify(rest, null, 2));
  const f = step.detect(io(root), /** @type {any} */ ({ steps: ['plugin'] }));
  const ctx = /** @type {any} */ ({ steps: ['plugin', 'check'] });
  assert.deepEqual(step.settled?.(f, ctx), {});
  assert.deepEqual(step.questions(f, ctx).map((q) => q.id), ['register']);
  assert.match(pluginVerdict(root, 'rational-trains/').note, /names no \S+ in extraKnownMarketplaces/);
  assert.equal(pluginVerdict(root, 'rational-trains/').ok, false);
  assert.equal(register(root).status, 0);
  assert.equal(pluginVerdict(root, 'rational-trains/').ok, true);
});

// protects: the default-yes question writing the plugin's settings into the system's own repository (#822 C22)
test("#822 C22 in the system's own repository the plugin step is settled, asks nothing and writes nothing", () => {
  const ctx = /** @type {any} */ ({ steps: ['plugin'] });
  const f = step.detect(io(systemRoot()), ctx);
  assert.deepEqual(step.settled?.(f, ctx), { register: OWN_REPOSITORY });
  assert.deepEqual(step.questions(f, ctx), []);
  const out = step.apply(f, { register: 'yes' }, io(systemRoot(), true), ctx);
  assert.deepEqual([out.status, out.lines.map((l) => l.text)], [0, [`the plugin: ${OWN_REPOSITORY}; nothing written`]]);
});

// protects: a change of the person's own beside the plugin's entries read as on origin/main while the plugin never reaches it (#827 L16)
test("#827 L16 the plugin's entries beside a change of the person's: the step reads ❌ and offers no commit; once main has the plugin, theirs is theirs", () => {
  const root = onOrigin();
  register(root);
  fs.writeFileSync(path.join(root, CLAUDE_SETTINGS), JSON.stringify({ ...readClaudeSettings(root), model: 'sonnet' }));
  const said = onMain(/** @type {any} */ ({ root, run: gitRun }));
  assert.deepEqual(said.commands, [], JSON.stringify(said));
  assert.equal(said.lines[0].mark, '❌');
  assert.match(said.lines.map((l) => l.text).join('\n'), /\.claude\/settings\.json holds changes of yours beside the plugin's entries, which the commands below leave out: commit it yourself/);
  git(root, 'commit', '-qam', 'the plugin and mine');
  git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  fs.writeFileSync(path.join(root, CLAUDE_SETTINGS), JSON.stringify({ ...readClaudeSettings(root), model: 'haiku' }));
  assert.deepEqual(onMain(/** @type {any} */ ({ root, run: gitRun })).commands, [], 'the plugin on origin/main: the rest is theirs');
  assert.match(onMain(/** @type {any} */ ({ root, run: gitRun })).lines[0].text, /are on origin\/main/);
});

// protects: an ignored settings file read as unpushed, a push offered that carries nothing, the schedule never offered (#827 L15)
test('#827 L15 an ignored settings file: the step writes nothing and names the rule; one written before reads ❌ ignored, with no push', () => {
  const root = onOrigin();
  fs.writeFileSync(path.join(root, '.gitignore'), '.claude/settings.json\n');
  git(root, 'add', '.gitignore');
  git(root, 'rm', '-q', '--cached', CLAUDE_SETTINGS);
  git(root, 'commit', '-qm', 'the settings ignored');
  git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const before = fs.readFileSync(path.join(root, CLAUDE_SETTINGS), 'utf8');
  const real = { root, dryRun: false, run: gitRun };
  const refused = step.apply(step.detect(/** @type {any} */ (real)), { register: 'yes' }, /** @type {any} */ (real));
  assert.equal(refused.status, 1);
  assert.match(refused.lines.at(-1)?.text ?? '', /nothing written, since git ignores \.claude\/settings\.json \(\.gitignore:1:\.claude\/settings\.json\)/);
  assert.equal(fs.readFileSync(path.join(root, CLAUDE_SETTINGS), 'utf8'), before);

  register(root);
  const off = wizardChangesOff((args) => gitRun('git', ['-C', root, ...args]).stdout || null, root);
  assert.deepEqual(off?.map((o) => [o.file, o.state, o.rule]), [[CLAUDE_SETTINGS, 'ignored', '.gitignore:1:.claude/settings.json']]);
  const said = onMain(/** @type {any} */ ({ root, run: gitRun }));
  assert.deepEqual(said.commands, [], JSON.stringify(said));
  assert.match(said.lines.map((l) => l.text).join('\n'), /git ignores \.claude\/settings\.json \(\.gitignore:1:\.claude\/settings\.json\), so no commit carries it to origin\/main/);

  fs.writeFileSync(path.join(root, '.gitignore'), '.claude/*\n!.claude/settings.json\n');
  assert.deepEqual(wizardChangesOff((args) => gitRun('git', ['-C', root, ...args]).stdout || null, root)?.map((o) => o.state), ['yours'], 'a ! rule that un-ignores it is no ignore');
  fs.writeFileSync(path.join(root, CLAUDE_SETTINGS), before);
  assert.equal(step.apply(step.detect(/** @type {any} */ (real)), { register: 'yes' }, /** @type {any} */ (real)).status, 0);
});

// protects: #871 F2 F3 F5 #1064 the step names a teammate's two commands, the marketplace at the pin first, and the access they need, and writes the file as Claude Code's install rewrites it
test("#871 #1064 the plugin step names the teammate's marketplace at the pin, the install and the access, and writes the file in Claude Code's order", () => {
  const root = product();
  const add = `claude plugin marketplace add example-owner/example-system@v${copyRelease(path.join(root, 'rational-trains'))}`;
  const command = `claude plugin install ${cat.key} --scope project`;
  const f = step.detect(io(root), /** @type {any} */ ({ steps: ['plugin'] }));
  const [question] = step.questions(f, /** @type {any} */ ({ steps: ['plugin'] }));
  assert.ok(question.text.includes(`\`${command}\``) && question.text.includes('`claude plugin marketplace add example-owner/example-system@v<release>`') && question.text.includes('read access to example-owner/example-system') && question.text.includes('`gh auth setup-git`'), question.text);
  const out = register(root);
  assert.equal(out.status, 0);
  assert.ok(out.lines.at(-1)?.text.includes(`each teammate runs \`${add}\`, then \`${command}\`, in the trusted folder`), out.lines.at(-1)?.text);
  assert.deepEqual(out.next?.map((n) => [n.step, n.argv?.join(' ')]), [[null, add], [null, command]]);
  for (const n of out.next ?? []) assert.match(n.what, /^your teammates, each once \.claude\/settings\.json is on main, .*`gh auth setup-git`/);
  const text = fs.readFileSync(path.join(root, CLAUDE_SETTINGS), 'utf8');
  assert.deepEqual(Object.keys(JSON.parse(text)).slice(-2), ['enabledPlugins', 'extraKnownMarketplaces']);
  const { enabledPlugins, extraKnownMarketplaces, ...rest } = JSON.parse(text);
  assert.equal(`${JSON.stringify({ ...rest, enabledPlugins: { ...enabledPlugins, [cat.key]: true }, extraKnownMarketplaces }, null, 2)}\n`, text, "Claude Code 2.1.323's install rewrites nothing");
  assert.equal(step.apply(step.detect(io(root), /** @type {any} */ ({ steps: ['plugin'] })), {}, io(root), /** @type {any} */ ({})).next, undefined, 'registered already: no item for the next steps');
});

// protects: #871 a settings file Claude Code reordered read as a change of the person's, by the wizard's and the copy update's guards; a value or an array's order still is one
test("#871 key order is no change to the wizard's and the copy update's guards; a value and an array's order are", () => {
  const root = product({ ...OWN, permissions: { allow: ['Bash(npm test)', 'Bash(npm run lint)'] } });
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'the product');
  git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const main = fs.readFileSync(path.join(root, CLAUDE_SETTINGS), 'utf8');
  register(root);
  const value = /** @type {Record<string, any>} */ (readClaudeSettings(root));
  const reversed = (/** @type {Record<string, any>} */ o) => Object.fromEntries(Object.entries(o).reverse());
  const write = (/** @type {Record<string, any>} */ v) => fs.writeFileSync(path.join(root, CLAUDE_SETTINGS), `${JSON.stringify(v, null, 2)}\n`);
  const read = (/** @type {string[]} */ args) => gitRun('git', ['-C', root, ...args]).stdout || null;
  const guards = () => [wizardChangesOff(read, root)?.map((o) => o.state).join(), pluginSettingsAlone((rev) => (rev === 'base' ? main : fs.readFileSync(path.join(root, CLAUDE_SETTINGS), 'utf8')), { base: 'base', head: 'head' })(CLAUDE_SETTINGS)];
  write(reversed(Object.fromEntries(Object.entries(value).map(([k, v]) => [k, v && typeof v === 'object' && !Array.isArray(v) ? reversed(v) : v]))));
  assert.deepEqual(guards(), ['uncommitted', true], 'every key reordered, the other plugin and skill overrides among them');
  write({ ...value, enabledPlugins: { ...value.enabledPlugins, 'other@market': false } });
  assert.deepEqual(guards(), ['yours', false], "another plugin's value");
  write({ ...value, permissions: { allow: [...value.permissions.allow].reverse() } });
  assert.deepEqual(guards(), ['yours', false], "an array's order");
});

// protects: a new settings file git did not take, read back as registered while no commit can name it (#827 L15)
test('#827 L15 a failed intent-to-add is a ❌ line, not a read-back that passes', () => {
  const root = product(null);
  const run = (/** @type {string} */ file, /** @type {string[]} */ args) => (args.includes('--intent-to-add') ? { status: 128, stdout: '', stderr: 'fatal: not a git repository\n' } : { status: 1, stdout: '', stderr: '' });
  const f = step.detect(/** @type {any} */ ({ root, run }));
  const out = step.apply(f, { register: 'yes' }, /** @type {any} */ ({ root, dryRun: false, run }));
  assert.equal(out.status, 1);
  assert.match(out.lines.at(-1)?.text ?? '', /was written, but git did not take it as a new file \(fatal: not a git repository\)/);
});

const LOCAL = '.claude/settings.local.json';
const localInstall = (root) => (fs.mkdirSync(path.join(root, '.claude'), { recursive: true }), fs.writeFileSync(path.join(root, LOCAL), JSON.stringify({ enabledPlugins: { [cat.key]: true } })));
const repair = `claude plugin uninstall ${cat.key} --scope local, then claude plugin install ${cat.key} --scope project`;

// protects: #1176 the README and rt-setup say which install scope is supported, which may work and which is not
test('#1176 the README and the rt-setup skill name project scope supported, user scope not guaranteed, local scope not supported', () => {
  for (const rel of ['README.md', 'skills/rt-setup/SKILL.md']) {
    const text = fs.readFileSync(path.join(systemRoot(), rel), 'utf8').replace(/\*\*/g, '').replace(/\s+/g, ' ').toLowerCase();
    for (const words of ['project scope is the supported path', 'user scope may work across all your repositories, but is not guaranteed', 'local scope is not supported']) assert.ok(text.includes(words), `${rel}: ${words}`);
  }
});

// protects: #1176 a local-scope install stops bootstrap with the project-scope repair before the dirty-tree refusal and before any write, ignored or untracked, dry run or real
test('#1176 a local-scope install: bootstrap refuses with the repair, nothing written, the settings ignored or untracked', async () => {
  for (const ignored of [false, true]) {
    const root = tmp();
    fs.writeFileSync(path.join(root, 'app.js'), 'product\n');
    if (ignored) fs.writeFileSync(path.join(root, '.gitignore'), `${LOCAL}\n`);
    git(root, 'init', '-q', '-b', 'main');
    git(root, 'remote', 'add', 'origin', 'https://github.com/example-owner/example-product.git');
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'the product');
    localInstall(root);
    for (const dry of [['--dry-run'], []]) {
      const said = [];
      const fake = { say: (/** @type {string} */ l) => said.push(l), gh: () => assert.fail('read releases'), tty: false, ask: async () => false, run: () => ({ status: 0 }) };
      assert.equal(await bootstrap(['--root', root, '--to', 'v0.1.0', ...dry], { io: fake }), 2, said.join('\n'));
      assert.equal(said.join('\n'), `bootstrap: refused, nothing written: the plugin is installed at local scope (${LOCAL} alone), which keeps it out of the repository and is not supported: ${repair}, then run bootstrap again`);
      assert.equal(git(root, 'status', '--porcelain', '--untracked-files=all'), ignored ? '' : `?? ${LOCAL}`);
      assert.equal(git(root, 'branch', '--list'), '* main');
    }
  }
});

// protects: #1176 an existing installation's wizard names a local-scope install and its repair instead of a quiet no
test('#1176 the plugin step: a local-scope install left unregistered reads ❌ with the repair; registered at project scope, it is no local install', () => {
  const root = product(null);
  localInstall(root);
  const f = step.detect(io(root), /** @type {any} */ ({ steps: ['plugin'] }));
  const out = step.apply(f, { register: 'no' }, io(root), /** @type {any} */ ({}));
  assert.equal(out.status, 1);
  assert.ok(out.lines.at(-1)?.text.includes(repair), out.lines.at(-1)?.text);
  register(root);
  assert.equal(step.detect(io(root), /** @type {any} */ ({ steps: ['plugin'] })).local, null);
});

// protects: #1248 L4 the no an unfinished run kept answering the register question again, so the ❌ line's "--only plugin, and yes" never asked
test('#1248 --only plugin in a terminal asks register again over a kept no, and a yes registers the plugin', async () => {
  const root = product(null);
  localInstall(root);
  const said = [];
  /** @type {any} */
  const wio = { root, home: tmp(), env: {}, dryRun: false, tty: false, run: io(root).run, say: (/** @type {string} */ l) => said.push(l), ask: async () => true, prompt: async () => 'yes', settings: () => loadSettings({ env: {}, root: null, localDir: null, repoRoot: root }) };
  assert.equal(await wizard([], { io: wio, steps: [step], answers: { 'plugin.register': 'no' } }), 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(stateFolder(wio.home, null), KEPT_ANSWERS), 'utf8')).answers, { 'plugin.register': 'no' });
  wio.tty = true;
  said.length = 0;
  await wizard(['--only', 'plugin'], { io: wio, steps: [step] });
  assert.match(said.join('\n'), /Enter keeps your last answer \(no\)/);
  const f = step.detect(io(root), /** @type {any} */ ({ steps: ['plugin'] }));
  assert.deepEqual([f.on, f.local], [true, null]);
});
