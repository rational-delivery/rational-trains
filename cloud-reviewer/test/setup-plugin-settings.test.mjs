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
import { holdActivation } from '../../lib/files.mjs';
import { accountsRecorded, restored, writeAccount } from '../../lib/plugin-accounts.mjs';
import { catalog, CLAUDE_SETTINGS, copyRelease, listed, LOCAL_SETTINGS, MARKETPLACE_FILE, OWN_REPOSITORY, pluginVerdict, readClaudeSettings, sessionListing, skillsIn, twice } from '../../lib/plugin-settings.mjs';
import { main as refresh } from '../../lib/plugin-refresh.mjs';
import { POINTER_READERS_SINCE } from '../../lib/plugin-version.mjs';
import { MARKER } from '../../lib/skill-pointers.mjs';
import { main as bootstrap } from '../../train/setup/bootstrap.mjs';
import { choicesOf, KEPT_ANSWERS, main as wizard } from '../../train/setup/wizard.mjs';
import { loadSettings, stateFolder } from '../../lib/settings.mjs';
import { step } from '../../train/setup/steps/45-plugin.mjs';
import { onMain } from '../../train/setup/steps/60-machine-install.mjs';
import { pointerPlan, writePointers } from '../../lib/skill-pointers.mjs';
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

// protects: a second deployment's pointers stay in the accounts, and each skill is listed once in both products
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
  const pointers = [...plan.places[0].texts.keys()];
  assert.deepEqual(pointers, SKILLS);
  assert.deepEqual(twice(session(shop, pointers)), []);
  assert.deepEqual(twice(listed({ project: copies(other), personal: pointers, plugin: [], prefix: cat.plugin })), []);
  const alone = pointerPlan({ env: { ...process.env, HOME: home, RT_CLAUDE_ACCOUNTS: '' }, schedule: `${lines[0]}\n` });
  assert.deepEqual(alone.places.map((p) => [path.basename(p.folder), p.texts.size]), [['.claude', 0], ['.agents', SKILLS.length]], 'where the plugin serves every deployment, for the other agents alone');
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

// protects: #1176 #2869 a page that leaves out one of the three answers, or takes local scope for one
test('#1176 #2869 the README and the rt-setup skill name the three answers, project the default, and local scope not supported', () => {
  for (const rel of ['README.md', 'skills/rt-setup/SKILL.md']) {
    const text = fs.readFileSync(path.join(systemRoot(), rel), 'utf8').replace(/\*\*/g, '').replace(/\s+/g, ' ').toLowerCase();
    for (const words of ['project, the default, for a team:', 'user, for a person who works alone:', 'skip: nothing is written', 'local scope is not supported']) assert.ok(text.includes(words), `${rel}: ${words}`);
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

// protects: #1248 L4 the skip an unfinished run kept answering the register question again, so the ❌ line's "--only plugin, and project" never asked
test('#1248 --only plugin in a terminal asks register again over a kept skip, and project registers the plugin', async () => {
  const root = product(null);
  localInstall(root);
  const said = [];
  /** @type {any} */
  const wio = { root, home: tmp(), env: {}, dryRun: false, tty: false, run: io(root).run, say: (/** @type {string} */ l) => said.push(l), ask: async () => true, prompt: async () => 'project', settings: () => loadSettings({ env: {}, root: null, localDir: null, repoRoot: root }) };
  assert.equal(await wizard([], { io: wio, steps: [step], answers: { 'plugin.register': 'skip' } }), 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(stateFolder(wio.home, null), KEPT_ANSWERS), 'utf8')).answers, { 'plugin.register': 'skip' });
  wio.tty = true;
  said.length = 0;
  await wizard(['--only', 'plugin'], { io: wio, steps: [step] });
  assert.match(said.join('\n'), /Enter keeps your last answer \(skip\)/);
  const f = step.detect(io(root), /** @type {any} */ ({ steps: ['plugin'] }));
  assert.deepEqual([f.on, f.local], [true, null]);
});

const FLOOR = POINTER_READERS_SINCE;
const readJsonAt = (/** @type {string} */ file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const lay = (/** @type {string} */ file, /** @type {unknown} */ value) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2)), file);
const texts = (/** @type {{ lines: { text: string }[] }} */ out) => out.lines.map((l) => l.text).join('\n');

/** A made-up machine: two Claude accounts, a product on `version` in git, and each other deployment its schedule names. */
function machine({ version = FLOOR, others = /** @type {Record<string, string | null>} */ ({}), root = tmp(), own = /** @type {any} */ (OWN) } = {}) {
  const home = tmp();
  lay(path.join(root, 'rational-trains/VERSION'), `${version}\n`);
  lay(path.join(root, 'rational-trains.copy'), 'source example-owner/example-system\ncommit 0000000\n');
  if (own) lay(path.join(root, CLAUDE_SETTINGS), own);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'remote', 'add', 'origin', 'https://github.com/example-owner/solo.git');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'the product');
  const schedule = Object.entries(others).map(([name, release]) => {
    const dir = path.join(tmp(), name);
    if (release) lay(path.join(dir, 'rational-trains/VERSION'), `${release}\n`), git(dir, 'init', '-q'), git(dir, 'remote', 'add', 'origin', `https://github.com/example-owner/${name}.git`);
    return `4-59/20 * * * * '${path.join(dir, 'rational-trains/train/dispatch.sh')}' --tick  ${tagOf(name)}\n`;
  }).join('');
  const accounts = ['.claude', '.claude-family'].map((n) => path.join(home, n));
  const files = accounts.map((a) => path.join(a, 'settings.json'));
  lay(files[0], OWN);
  lay(files[1], { theme: 'dark' });
  const env = { HOME: home, RT_CLAUDE_ACCOUNTS: 'main=~/.claude,family=~/.claude-family' };
  const said = /** @type {string[]} */ ([]);
  const run = (/** @type {string} */ file, /** @type {string[]} */ args) => (file === 'crontab' ? { status: 0, stdout: schedule, stderr: '' } : gitRun(file, args));
  const wio = /** @type {any} */ ({ root, home, env, dryRun: false, tty: false, run, say: (/** @type {string} */ l) => said.push(l), ask: async () => true, prompt: async () => null, settings: () => loadSettings({ env, root: null, localDir: null, repoRoot: root }) });
  const ctx = /** @type {any} */ ({ steps: ['plugin'] });
  const facts = () => step.detect(wio, ctx);
  return {
    root, home, accounts, files, env, schedule, said, io: wio, facts,
    ask: () => step.questions(facts(), ctx)[0],
    answer: (/** @type {unknown} */ register, dryRun = false) => /** @type {import('../../train/setup/wizard.mjs').Applied} */ (step.apply(facts(), { register }, { ...wio, dryRun }, ctx)),
    bytes: () => files.map((f) => fs.readFileSync(f, 'utf8')),
    record: () => accountsRecorded(home),
    wizard: (/** @type {string[]} */ argv, /** @type {any} */ o = {}) => (said.length = 0, wizard(argv, { io: wio, steps: [step], ...o })),
  };
}
const RULED = Object.fromEntries(SKILLS.flatMap((n) => [[n, 'off'], [`${cat.plugin}:${n}`, 'on']]));
const UNPINNED = { [cat.marketplace]: { source: { source: 'github', repo: 'example-owner/example-system' } } };

/** The plugin as Claude Code installs it for the user, its pointers `names`. @param {string} account @param {string[]} names */
function installPlugin(account, names) {
  const at = path.join(account, 'plugins/cache/rational-trains');
  lay(path.join(at, MARKETPLACE_FILE), { name: cat.marketplace, plugins: [{ name: cat.plugin, skills: names.map((n) => `./plugin/skills/${n}`) }] });
  for (const n of names) lay(path.join(at, 'plugin/skills', n, 'SKILL.md'), `---\nname: ${n}\ndescription: x\n---\n`);
  lay(path.join(account, 'plugins/installed_plugins.json'), { version: 2, plugins: { [cat.key]: [{ scope: 'user', installPath: at }] } });
  lay(path.join(account, 'plugins/known_marketplaces.json'), UNPINNED);
  return at;
}

// protects: a scope never asked, another default than the project's, or its registration written otherwise than before the question had three answers (integration)
test('[2869-8457fd] the step asks project, user or skip, the project by default, whose registration is byte for byte the one a yes wrote', () => {
  const m = machine();
  const q = m.ask();
  assert.deepEqual([choicesOf(q), q.default, q.current], [['project', 'user', 'skip'], 'project', undefined]);
  const accounts = m.bytes();
  assert.equal(m.answer('skip').status, 0);
  assert.equal(git(m.root, 'status', '--porcelain'), '', 'skip writes nothing');

  assert.equal(m.answer('project').status, 0);
  const { enabledPlugins, skillOverrides, ...rest } = OWN;
  const pinned = { [cat.marketplace]: { source: { source: 'github', repo: 'example-owner/example-system', ref: `v${FLOOR}` } } };
  const expected = `${JSON.stringify({ permissions: rest.permissions, skillOverrides: { ...skillOverrides, ...RULED }, model: rest.model, enabledPlugins: { ...enabledPlugins, [cat.key]: true }, extraKnownMarketplaces: pinned }, null, 2)}\n`;
  assert.equal(fs.readFileSync(path.join(m.root, CLAUDE_SETTINGS), 'utf8'), expected);
  assert.equal(m.ask().current, 'project');
  const before = machine();
  before.answer('yes');
  assert.equal(fs.readFileSync(path.join(before.root, CLAUDE_SETTINGS), 'utf8'), expected);
  assert.deepEqual([m.bytes(), m.record()], [accounts, {}], "no account is the project answer's to write");
});

// protects: an account left out, a pin that ties every product to one release, a key of the person's lost, or a file of the product changed (integration)
test("[2869-a02494] user writes every account's settings with no pin, its other keys kept, the product's tree clean, and prints what is the person's once per account", () => {
  const m = machine();
  const before = m.bytes();
  const dry = m.answer('user', true);
  assert.deepEqual([dry.status, m.bytes(), fs.existsSync(path.join(m.home, '.rational-trains'))], [0, before, false], texts(dry));
  assert.equal(dry.lines.filter((l) => l.text === `  + enabledPlugins.${cat.key}: true`).length, 2);
  assert.ok(texts(dry).includes(`would write ${m.files[1]}, every other line kept:`) && texts(dry).includes(`+ extraKnownMarketplaces.${cat.marketplace}: ${JSON.stringify(UNPINNED[cat.marketplace])}`), texts(dry));

  const out = m.answer('user');
  assert.equal(out.status, 0, texts(out));
  assert.deepEqual(m.files.map(readJsonAt), [
    { ...OWN, enabledPlugins: { ...OWN.enabledPlugins, [cat.key]: true }, extraKnownMarketplaces: UNPINNED, skillOverrides: { ...OWN.skillOverrides, ...RULED } },
    { theme: 'dark', enabledPlugins: { [cat.key]: true }, extraKnownMarketplaces: UNPINNED, skillOverrides: RULED },
  ]);
  assert.equal(git(m.root, 'status', '--porcelain', '--untracked-files=all'), '');
  const commands = [['marketplace', 'add', 'example-owner/example-system'], ['install', cat.key, '--scope', 'user']];
  assert.deepEqual(out.next?.map((n) => n.argv), [...commands.map((c) => ['claude', 'plugin', ...c]), ...commands.map((c) => ['env', `CLAUDE_CONFIG_DIR=${m.accounts[1]}`, 'claude', 'plugin', ...c])]);

  assert.equal(m.ask().current, 'user', 'known at the next run');
  const written = m.bytes();
  for (const a of m.accounts) installPlugin(a, SKILLS);
  const again = m.answer('user');
  assert.deepEqual([m.bytes(), again.status, again.next], [written, 0, undefined], 'installed: nothing is left');
  lay(path.join(m.accounts[0], 'plugins/cache/rational-trains', MARKETPLACE_FILE), { name: cat.marketplace, plugins: [{ name: cat.plugin }] });
  assert.deepEqual(m.answer('user').next?.map((n) => n.argv), [['claude', 'plugin', 'update', cat.key, '--scope', 'user']], 'a plugin with texts serves one release');
});

// protects: a person's own setup answers refused, or asked for again, once the words changed (integration)
test('[2869-ec0a53] yes and no from a kept file and from --answers are project and skip, and a resumed setup asks nothing it knows', async () => {
  for (const [was, now] of /** @type {[unknown, string][]} */ ([['yes', 'project'], ['no', 'skip'], [true, 'project'], [false, 'skip']])) {
    for (const from of ['kept', '--answers']) {
      const m = machine();
      const kept = path.join(stateFolder(m.home, null), KEPT_ANSWERS);
      const file = lay(from === 'kept' ? kept : path.join(m.home, 'answers.json'), from === 'kept' ? { checkout: m.root, answers: { 'plugin.register': was } } : { 'plugin.register': was });
      const args = from === 'kept' ? [] : ['--answers', file];
      assert.equal(await m.wizard(['--plan', '--json', ...args]), 0, m.said.join('\n'));
      assert.deepEqual(JSON.parse(m.said[0]).steps[0].questions, [], `${from}: nothing is asked`);
      assert.equal(await m.wizard(args), 0, m.said.join('\n'));
      assert.equal(readClaudeSettings(m.root)?.enabledPlugins[cat.key] === true, now === 'project', `${from}: ${was}`);
      assert.deepEqual(m.record(), {});
    }
  }
});

// protects: a file of the person's written over, or a run that stops midway and does not say where (integration)
test("[2869-754aca] an account's file that does not parse stops before any write; a write that fails on the second account names it and the one done", () => {
  const m = machine();
  const [first] = m.bytes();
  fs.writeFileSync(m.files[1], '{ "theme": "dark", }');
  const broken = m.answer('user');
  assert.equal(broken.status, 1);
  assert.match(texts(broken), new RegExp(`nothing written in any account: ${m.files[1]} does not parse as a JSON object`));
  assert.deepEqual([m.bytes(), m.record()], [[first, '{ "theme": "dark", }'], {}]);

  fs.writeFileSync(m.files[1], '{ "skillOverrides": "none" }');
  assert.match(texts(m.answer('user')), new RegExp(`nothing written in any account: ${m.files[1]}: its skillOverrides is not an object`));

  fs.writeFileSync(m.files[1], '{}');
  const inTheWay = `${m.files[1]}.${process.pid}.tmp`;
  fs.mkdirSync(inTheWay);
  const half = m.answer('user');
  assert.equal(half.status, 1);
  assert.match(half.lines.at(-1)?.text ?? '', new RegExp(`^${m.files[1]} is left as it was: .*; written before it, and kept: ${m.files[0]}, `));
  assert.deepEqual([fs.readFileSync(m.files[1], 'utf8'), Object.keys(m.record())], ['{}', [m.accounts[0]]]);
  fs.rmdirSync(inTheWay);
  assert.equal(m.answer('user').status, 0);
  assert.deepEqual(Object.keys(m.record()), m.accounts, 'run again, it ends the second');
});

// protects: a folder made for an account that is not there, or a run that says it is done with none written (integration)
test('an account whose folder is not there is skipped and named; with none there, or while an activation runs, nothing is written', () => {
  const m = machine();
  fs.rmSync(m.accounts[1], { recursive: true });
  const one = m.answer('user');
  assert.equal(one.status, 0, texts(one));
  assert.ok(texts(one).includes(`skipped: ${m.accounts[1]} is not there`), texts(one));
  assert.deepEqual([fs.existsSync(m.accounts[1]), Object.keys(m.record()), m.ask().current], [false, [m.accounts[0]], 'user']);
  fs.rmSync(m.accounts[0], { recursive: true });
  const none = m.answer('user');
  assert.equal(none.status, 1);
  assert.match(texts(none), /nothing written in any account: no Claude account is there yet/);
  assert.equal(m.ask().current, undefined);

  const held = machine();
  const before = held.bytes();
  const hold = holdActivation({ home: held.home });
  const out = held.answer('user');
  hold?.release();
  assert.equal(out.status, 1);
  assert.match(texts(out), /nothing written, since an update of this machine runs/);
  assert.deepEqual([held.bytes(), held.record()], [before, {}]);
});

// protects: one plugin given to an account whose other product's gate then waits on it (integration)
test('[2869-32d89e] with a deployment below the floor, or one not read, user is refused, asked or from --answers, and names it', async () => {
  const cases = /** @type {[any, RegExp][]} */ ([
    [{ others: { shop: '0.8.13', other: FLOOR } }, /example-owner\/shop \(0\.8\.13\)/],
    [{ others: { gone: null } }, /unread: \S+gone\/rational-trains is no checkout/],
    [{ version: '0.8.13' }, /this product \(0\.8\.13\)/],
  ]);
  for (const [o, named] of cases) {
    const m = machine(o);
    const before = m.bytes();
    const q = m.ask();
    assert.deepEqual([choicesOf(q), q.default], [['project', 'skip'], 'project']);
    assert.match(String(q.why), named);
    assert.doesNotMatch(String(q.why), /other \(/);
    assert.equal(await m.wizard(['--answers', lay(path.join(m.home, 'answers.json'), { 'plugin.register': 'user' })]), 2);
    assert.match(m.said.join('\n'), named);
    assert.match(m.said.join('\n'), /`rt upgrade` updates them/);
    const out = m.answer('user');
    assert.equal(out.status, 1);
    assert.match(texts(out), named);
    assert.deepEqual([m.bytes(), m.record()], [before, {}]);
  }
  assert.deepEqual(choicesOf(machine({ others: { other: FLOOR, newer: '0.9.0' } }).ask()), ['project', 'user', 'skip']);
});

// protects: a write that cannot be undone: a value replaced and not kept, the person's own entry taken for the setup's, a second run over the first record (integration)
test('[2869-9da264] each write is recorded with what was there; an entry that said the same is neither written nor recorded, and a second run keeps the first record', () => {
  const m = machine();
  const pinned = { autoUpdate: true, source: { source: 'github', repo: 'example-owner/example-system', ref: 'v0.8.13' } };
  const was = { model: 'opus', enabledPlugins: { [cat.key]: false }, extraKnownMarketplaces: { [cat.marketplace]: pinned }, skillOverrides: { factory: 'off', 'rt-setup': 'name-only' } };
  lay(m.files[0], was);
  const mine = { theme: 'dark', enabledPlugins: { [cat.key]: true }, extraKnownMarketplaces: { [cat.marketplace]: { source: { source: 'directory', path: '/srv/rational-trains' } } } };
  lay(m.files[1], mine);
  assert.equal(m.answer('user').status, 0);
  const record = m.record();
  const [first, second] = m.accounts.map((a) => record[a]);
  assert.deepEqual(first.enabledPlugins, { [cat.key]: { before: false, wrote: true } });
  assert.deepEqual(first.extraKnownMarketplaces, { [cat.marketplace]: { before: pinned, wrote: { autoUpdate: true, ...UNPINNED[cat.marketplace] } } });
  assert.equal(Object.hasOwn(first.skillOverrides, 'factory'), false, "the person's own");
  assert.deepEqual([first.skillOverrides['rt-setup'], first.skillOverrides['train-groom']], [{ before: 'name-only', wrote: 'off' }, { wrote: 'off' }]);
  assert.deepEqual(Object.keys(second), ['skillOverrides'], 'a plugin on already, from a marketplace with no release named');
  assert.deepEqual(readJsonAt(m.files[1]).extraKnownMarketplaces, mine.extraKnownMarketplaces);

  lay(m.files[0], { ...readJsonAt(m.files[0]), enabledPlugins: {} });
  assert.equal(m.answer('user').status, 0);
  assert.deepEqual(m.record(), record);
  assert.deepEqual(m.accounts.map((a, i) => restored(readJsonAt(m.files[i]), record[a])), [was, mine]);
  const edited = { ...readJsonAt(m.files[0]), skillOverrides: { 'rt-setup': 'on' } };
  assert.deepEqual(restored(edited, record[m.accounts[0]]).skillOverrides, { 'rt-setup': 'on' }, "changed since: the person's");
});

// protects: Enter putting the plugin into the team's repository, once the person changed one override or added an account (integration)
test('the user answer stays the current one while its plugin is on, whatever else changed in the accounts', () => {
  const m = machine();
  m.answer('user');
  const written = readJsonAt(m.files[0]);
  lay(m.files[0], { ...written, skillOverrides: { ...written.skillOverrides, 'train-groom': 'name-only' } });
  lay(m.files[1], { theme: 'dark' });
  assert.equal(m.ask().current, 'user');
  lay(m.files[0], { ...written, enabledPlugins: { [cat.key]: false } });
  assert.equal(m.ask().current, undefined, 'turned off by hand');
  fs.writeFileSync(path.join(m.home, '.claude/settings.json'), '{');
  assert.equal(m.ask().current, undefined);
});

/** A stand-in for Claude Code's plugin commands, its installs and marketplaces in the account's own files. */
function claudeAt(/** @type {string[]} */ args, /** @type {{ env: any }} */ { env }) {
  const account = env.CLAUDE_CONFIG_DIR ?? path.join(env.HOME, '.claude');
  const [known, held] = ['known_marketplaces.json', 'held.json'].map((n) => path.join(account, 'plugins', n));
  const installs = fs.existsSync(held) ? readJsonAt(held) : [{ id: cat.key, scope: 'user', version: FLOOR, enabled: true }];
  const words = args.join(' ');
  if (words.startsWith('plugin marketplace remove')) lay(known, {}), lay(held, []);
  else if (words.startsWith('plugin marketplace add')) lay(known, { [cat.marketplace]: { source: { source: 'github', repo: args[3].split('@')[0], ref: args[3].split('@')[1] } } });
  else if (words.startsWith('plugin install')) lay(held, [{ id: cat.key, scope: 'user', version: readJsonAt(known)[cat.marketplace].source.ref.slice(1), enabled: true }]);
  else assert.equal(words, 'plugin list --json');
  return { status: 0, stdout: words === 'plugin list --json' ? JSON.stringify(installs) : '', stderr: '' };
}

// protects: a person who works alone offered the team's registration after their first update, or a marketplace Claude Code then ignores (integration)
test("the entry an update's refresh left at its release keeps the user answer, and a second one writes nothing", () => {
  const m = machine();
  assert.equal(m.answer('user').status, 0);
  for (const a of m.accounts) installPlugin(a, SKILLS);
  const line = /** @type {string[]} */ ([]);
  assert.equal(refresh(['--refresh', '--root', m.root, '--to', '0.9.0'], { env: m.env, claude: claudeAt, tagged: () => true, waitMs: 0, say: (/** @type {string} */ l) => line.push(l) }), 0, line.join('\n'));
  const at = { ...UNPINNED[cat.marketplace].source, ref: 'v0.9.0' };
  assert.deepEqual(m.files.map((f) => readJsonAt(f).extraKnownMarketplaces[cat.marketplace].source), [at, at], line.join('\n'));
  assert.equal(m.ask().current, 'user');
  const [before, record] = [m.bytes(), m.record()];
  const again = m.answer('user');
  assert.deepEqual([again.status, again.next, m.bytes(), m.record()], [0, undefined, before, record], texts(again));
});

// protects: settings written with no record of it, which no uninstall could then undo (integration)
test('a record that cannot be written puts the account back as it was, its file made by the write gone', () => {
  const m = machine();
  const [before] = m.bytes();
  const entriesOf = () => ({ enabledPlugins: { [cat.key]: true } });
  const bare = path.join(m.home, '.claude-new');
  fs.mkdirSync(bare);
  for (const folder of [m.accounts[0], bare]) assert.throws(() => writeAccount({ home: m.home, folder, entriesOf, writer: '' }), new RegExp(`${folder}/settings\\.json is left as it was: state\\.db: `));
  assert.deepEqual([m.bytes()[0], fs.readdirSync(bare), m.record()], [before, [], {}]);
});

// protects: [2900-3489a7] a team's registration taken out, or left without a word, by one person's answer or by an update (integration)
test("[2869-b86d76] a product registered at project scope keeps its registration through user, skip and an update, and user says how to take it out", () => {
  const m = machine({ root: product() });
  lay(path.join(m.root, 'rational-trains/VERSION'), `${FLOOR}\n`);
  assert.equal(m.answer('project').status, 0);
  const text = () => fs.readFileSync(path.join(m.root, CLAUDE_SETTINGS), 'utf8');
  const registered = text();
  const out = m.answer('user');
  assert.equal(out.status, 0, texts(out));
  assert.match(texts(out), new RegExp(`registered in \\.claude/settings\\.json too, which stays, .*take ${cat.key} out of its enabledPlugins and ${cat.marketplace} out of its extraKnownMarketplaces`));
  const bare = path.join(m.home, '.claude-teammate');
  const { enabledPlugins, extraKnownMarketplaces, skillOverrides: ruled, ...kept } = JSON.parse(text());
  const { [cat.key]: _on, ...others } = enabledPlugins;
  lay(path.join(m.root, CLAUDE_SETTINGS), { ...kept, enabledPlugins: others, skillOverrides: Object.fromEntries(Object.entries(ruled).filter(([n]) => !Object.hasOwn(ruled, `${cat.plugin}:${n}`) && !n.startsWith(`${cat.plugin}:`))) });
  assert.deepEqual([sessionListing({ account: bare, root: m.root, system: systemRoot() }).names, readClaudeSettings(m.root)], [SKILLS, OWN], "what it says, done: the product's copies for a teammate with no plugin, the person's override kept");
  fs.writeFileSync(path.join(m.root, CLAUDE_SETTINGS), registered);
  assert.match(texts(m.answer('skip')), /its registration stays/);
  assert.equal(text(), registered);
  assert.equal(m.ask().current, 'project');

  const accounts = m.bytes();
  lay(path.join(m.root, 'rational-trains/skills/train-new/SKILL.md'), '---\nname: train-new\ndescription: New.\n---\n');
  assert.equal(skills(m.root, '--sync').status, 0);
  const { skillOverrides, ...rest } = JSON.parse(registered);
  assert.deepEqual(JSON.parse(text()), { ...rest, skillOverrides: { ...skillOverrides, 'train-new': 'off', [`${cat.plugin}:train-new`]: 'on' } });
  assert.deepEqual(m.bytes(), accounts, "a product's sync is no account's");
});

// protects: a skill a later release brings listed beside the plugin's, or hidden while the plugin lacks it; a dry run that writes; the person's word on a skill written over (integration)
test("[2869-049efa] an update that ships a new skill adds its override to the accounts the setup registered, recorded; a dry run writes nothing, a personal entry stays, and the undo gives back the first settings", () => {
  const m = machine({ root: product() });
  lay(path.join(m.root, 'rational-trains/VERSION'), `${FLOOR}\n`);
  const originals = m.files.map(readJsonAt);
  const third = path.join(m.home, '.claude-other');
  lay(path.join(third, 'settings.json'), { enabledPlugins: { [cat.key]: true } });
  assert.equal(m.answer('user').status, 0);
  const schedule = `4-59/20 * * * * '${path.join(m.root, 'rational-trains/train/dispatch.sh')}' --tick  ${tagOf('solo')}\n`;
  const env = { ...process.env, ...m.env, RT_CLAUDE_ACCOUNTS: `${m.env.RT_CLAUDE_ACCOUNTS},other=~/.claude-other` };
  const tick = (dryRun = false) => writePointers({ env, schedule, dryRun });
  for (const a of [...m.accounts, third]) installPlugin(a, SKILLS);
  tick();
  const settled = [m.bytes(), m.record()];

  const added = ['train-mine', 'train-new'];
  for (const n of added) for (const dir of ['rational-trains/skills', '.claude/skills']) lay(path.join(m.root, dir, n, 'SKILL.md'), `---\nname: ${n}\ndescription: x\n---\n`);
  tick();
  assert.deepEqual([m.bytes(), m.record()], settled, 'a plugin that lacks the skill yet hides no copy of it');

  lay(m.files[0], { ...readJsonAt(m.files[0]), skillOverrides: { ...readJsonAt(m.files[0]).skillOverrides, 'train-mine': 'name-only' } });
  const at = [...m.accounts, third].map((a) => installPlugin(a, [...SKILLS, ...added]));
  const before = [m.bytes(), m.record()];
  const dry = tick(true);
  assert.ok(dry.changed && dry.lines.at(-1)?.includes(`would turn off the bare train-new beside the plugin's in ${m.files[0]}`), dry.lines.at(-1));
  assert.deepEqual([m.bytes(), m.record()], before);
  const other = fs.readFileSync(path.join(third, 'settings.json'), 'utf8');
  tick();
  const view = (/** @type {number} */ i) => sessionListing({ account: m.accounts[i], root: m.root, system: at[i] });
  assert.deepEqual([view(1).twice, view(1).names], [[], [...SKILLS, ...added].sort().map((n) => `${cat.plugin}:${n}`)]);
  assert.deepEqual(view(0).twice, ['train-mine'], "the person's own word on it stands");
  assert.equal(readJsonAt(m.files[0]).skillOverrides['train-mine'], 'name-only');
  assert.deepEqual(m.record()[m.accounts[1]].skillOverrides['train-new'], { wrote: 'off' });
  assert.equal(fs.readFileSync(path.join(third, 'settings.json'), 'utf8'), other, 'an account the setup never wrote into');
  assert.equal(tick().changed, 0);

  const [first, second] = m.files.map((f, i) => restored(readJsonAt(f), m.record()[m.accounts[i]]));
  assert.deepEqual([first, second], [{ ...originals[0], skillOverrides: { ...originals[0].skillOverrides, 'train-mine': 'name-only' } }, originals[1]]);
  const { 'train-new': _gone, ...rest } = readJsonAt(m.files[1]).skillOverrides;
  lay(m.files[1], { ...readJsonAt(m.files[1]), skillOverrides: rest });
  assert.equal(tick().changed, 0, 'an override the person took out stays out');
});

// protects: #2865's R1C1: a product's own copies listed beside the plugin's in an account whose own settings turn it on (integration)
test("[2869-a02494] where an account's own settings turn the plugin on, user takes the product's copies out of its listing", () => {
  const m = machine({ root: product() });
  lay(path.join(m.root, 'rational-trains/VERSION'), `${FLOOR}\n`);
  lay(m.files[0], { enabledPlugins: { [cat.key]: true } });
  const at = installPlugin(m.accounts[0], SKILLS);
  const view = () => sessionListing({ account: m.accounts[0], root: m.root, system: at });
  assert.deepEqual(view().twice, SKILLS);
  assert.equal(m.answer('user').status, 0);
  assert.deepEqual([view().twice, view().names], [[], SKILLS.map((n) => `${cat.plugin}:${n}`)]);
});

// protects: a check that calls a plugin of the account's own not registered, stays red once an account has it, or passes one on at both scopes without a word (integration)
test("[2870-6094e3] the deployment check is green for the plugin at the project or in the account it runs for, names where, and warns on both with the one to take out", () => {
  const m = machine({ root: product() });
  const [account, other] = m.accounts;
  const check = (/** @type {string} */ at = account) => pluginVerdict(m.root, 'rational-trains/', { account: at });
  assert.match(check().note, /^not registered, in \.claude\/settings\.json or in \S+, which is optional/);
  const bare = { enabledPlugins: { [cat.key]: true } };
  lay(m.files[0], bare);
  assert.deepEqual([check().ok, check().note.includes(`is on in ${m.files[0]}, yet nothing there names ${cat.marketplace}`)], [false, true], 'Claude Code cannot fetch it');
  lay(m.files[0], { ...bare, extraKnownMarketplaces: UNPINNED });
  installPlugin(account, SKILLS);
  assert.deepEqual([check().ok, check().warn, / are listed twice: `node rational-trains\/train\/setup\/wizard\.mjs --only plugin`, and answer user$/.test(check().note)], [true, true, true]);
  assert.equal(m.answer('user').status, 0);
  assert.deepEqual(check(), { ok: true, note: `${cat.key} in ${m.files[0]}, for that account alone, each skill listed once` });
  lay(m.files[1], { theme: 'dark' });
  assert.match(check(other).note, /^not registered/, 'the account the check runs for, never another');

  const own = readClaudeSettings(m.root);
  lay(path.join(m.root, CLAUDE_SETTINGS), { ...own, enabledPlugins: { [cat.key]: false } });
  assert.match(check().note, /is turned off in \.claude\/settings\.json/, "the product's settings have the last word");
  lay(path.join(m.root, CLAUDE_SETTINGS), { ...own, ...bare });
  assert.match(check(other).note, /names no \S+ in extraKnownMarketplaces/, 'an offline install, then skip: red for the team');
  const half = check();
  assert.deepEqual([half.ok, half.warn, half.note.includes("take one out, the product's")], [true, true, true], half.note);

  lay(path.join(m.root, CLAUDE_SETTINGS), own);
  assert.equal(m.answer('project').status, 0);
  assert.deepEqual([check(other).ok, check(other).warn, check(other).note.includes('in .claude/settings.json, for everyone')], [true, undefined, true]);
  const both = check();
  assert.deepEqual([both.ok, both.warn], [true, true]);
  assert.ok(Object.hasOwn(accountsRecorded(m.home), fs.realpathSync(account)), 'user, then project: the record of the first answer is still there');
  assert.ok(both.note.startsWith(`${cat.key} is on twice, in .claude/settings.json and in ${m.files[0]}; take one out, the account's, since everyone who opens this product loads it by the product's: \`claude plugin uninstall ${cat.key} --scope user\`, then its skills' entries, `), both.note);
  assert.ok(both.note.includes(`out of skillOverrides in ${m.files[0]}, which would hide those skills in your other products`), both.note);
  const team = readClaudeSettings(m.root);
  lay(path.join(m.root, CLAUDE_SETTINGS), { ...team, skillOverrides: {} });
  assert.deepEqual([check().ok, / would be listed twice: `node rational-trains\/lib\/skills\.mjs --sync`/.test(check().note)], [false, true], "what the team's file lacks comes first");
});
