import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';

import { created, integration, names, OWNER, PERSON_ACCOUNT, SYSTEM } from '../../ci/test/fixtures/rehearsal-world.mjs';
import { trustOn } from '../../train/setup/rehearsal-machine.mjs';

const KEY = 'rational-trains@rational-delivery';

const fixture = new URL('../../ci/test/fixtures/rehearsal-world.mjs', import.meta.url).href;
const RELEASE_CHECK = `import fs from 'node:fs'; import path from 'node:path'; import { parentPort } from 'node:worker_threads';
const f = await import(${JSON.stringify(fixture)});
try {
  const w = f.world();
  f.published(w);
  w.set({ refuseDelete: true });
  const r = await w.run(['--release-check', '--from', f.candidate().candidate, '--source', f.FACTORY, '--walk', 'v0.1.0,v0.2.0']);
  const two = f.names(4)[1];
  const caches = ['profile', 'teammate'].filter((who) => fs.existsSync(path.join(w.scratch, two + '.profiles', who, '.claude', 'plugins', 'cache', 'rational-delivery')));
  parentPort.postMessage({ ...r, caches, done: f.stateOf(w).repos.find((x) => x.name === two).removal.done });
} finally {
  fs.rmSync(f.dir, { recursive: true, force: true });
}`;
// #1095: the release check runs in a thread of its own beside the walk, each spending its time in subprocesses
const releaseCheck = new Promise((resolve, reject) => {
  const worker = new Worker(new URL(`data:text/javascript,${encodeURIComponent(RELEASE_CHECK)}`), { stdout: true, stderr: true });
  worker.once('message', resolve);
  worker.once('error', reject);
  worker.once('exit', (code) => reject(new Error(`the release check's thread ended (${code}) with no result`)));
});
releaseCheck.catch(() => {});

const walk = (async () => {
  const w = await created();
  const [one] = names(1);
  const it = integration(w, one);
  const product = path.join(w.scratch, one);
  it.run(w.scratch, 'git', ['clone', '-q', `git@github.com:${OWNER}/${one}.git`, product]);
  const sh = (/** @type {string} */ line) => it.run(product, 'bash', ['-c', line]);
  sh(`claude plugin marketplace add ${SYSTEM} && claude plugin install ${KEY} --scope local`);
  const plugin = JSON.parse(fs.readFileSync(path.join(it.home, '.claude', 'plugins', 'installed_plugins.json'), 'utf8')).plugins[KEY][0].installPath;
  const boot = (/** @type {string[]} */ more) => it.run(product, process.execPath, [path.join(plugin, 'train', 'setup', 'bootstrap.mjs'), '--root', product, '--from', SYSTEM, '--to', 'v0.1.0', ...more]);
  return { w, it, one, product, plugin, sh, boot };
})();

// protects: #1176 a local-scope install bootstrapped in silence; #1177 the plugin's next step never said, or said again
test('#1176 #1177 step 1: a local-scope install is refused with the project-scope commands, which work; the hint is said once', async () => {
  const { product, plugin, sh, boot } = await walk;
  const refused = boot(['--dry-run']);
  assert.equal(refused.status, 2, refused.stdout + refused.stderr);
  const repair = /: (claude plugin uninstall \S+ --scope local), then (claude plugin install \S+ --scope project), then run bootstrap again$/m.exec(refused.stdout);
  assert.ok(repair, refused.stdout);
  for (const line of repair.slice(1)) assert.equal(sh(line).status, 0, line);
  const dry = boot(['--dry-run']);
  assert.equal(dry.status, 0, dry.stdout + dry.stderr);

  const { register } = await import(pathToFileURL(path.join(plugin, 'hooks', 'trains-status.mjs')).href);
  const store = new Map();
  const session = async () => {
    const logged = [];
    let start;
    register((/** @type {string} */ event, /** @type {any} */ hook) => event === 'session.start' && (start = hook));
    const $ = { plugin: { root: plugin }, process: { run: async () => ({ exitCode: 1, stdout: '', stderr: '' }) }, clock: { every: () => ({ cancel() {} }) }, fs: { exists: async (p) => fs.existsSync(p) }, store: { get: async (k) => store.get(k), set: async (k, v) => void store.set(k, v) }, ui: { log: (t) => logged.push(t), status() {} } };
    await start($, { cwd: path.join(product, 'src'), isInteractive: true }, async () => ({}));
    await new Promise((r) => setImmediate(r));
    return logged;
  };
  const [hint] = await session();
  assert.match(String(hint), /say "install Rational Trains here" \(or run \/rational-trains:rt-setup\)/);
  assert.deepEqual(await session(), [], 'once per repository');
});

/** @param {any} c @param {string[]} args @param {Record<string, string>} [env] */
const wizard = (c, args, env) => {
  const r = c.it.run(c.product, process.execPath, [path.join(c.product, 'rational-trains', 'train', 'setup', 'wizard.mjs'), ...args, '--json'], env);
  try {
    return { code: r.status, ...JSON.parse(r.stdout) };
  } catch {
    assert.fail(`wizard ${args.join(' ')}: exit ${r.status}\n${r.stdout}\n${r.stderr}`);
  }
};
const said = (/** @type {any} */ out) => out.steps.flatMap((s) => s.lines.map((l) => `${l.mark} ${l.text}`.trim())).join('\n');
/** @param {any} c @param {number} train @param {string[]} args */
const signal = (c, train, args) => c.it.run(c.product, process.execPath, [path.join(c.product, 'rational-trains', 'train', 'signal.mjs'), '--set-state', String(train), ...args]);

// protects: #1178 an open install pull request left as a command to type, or merged without the person's yes
test("#1178 step 2: rt-setup offers each command two ways; the repository's steps run, the merge on the yes", async () => {
  const c = await walk;
  const skill = fs.readFileSync(path.join(c.plugin, 'skills', 'rt-setup', 'SKILL.md'), 'utf8');
  for (const words of ['**Every command left for the person is offered two ways**', '**"I run it here, on your yes"**', '`machine-install.install-merge`']) assert.ok(skill.includes(words), words);
  const booted = c.boot(['--yes', 'labels']);
  assert.equal(booted.status, 0, booted.stdout + booted.stderr);
  for (const line of booted.stdout.split('\n').filter((l) => /^ {2}(?:git -C \S+ push|gh pr create) /.test(l))) assert.equal(c.sh(line).status, 0, line);
  const open = wizard(c, ['--only', 'machine-install']);
  const branch = 'rational-trains/install-v0.1.0';
  const [merge] = open.steps[0].commands;
  assert.deepEqual([merge.name, merge.kind, merge.argv, merge.result], ['machine-install.install-merge', 'yes', ['gh', 'pr', 'merge', '1', '--repo', `${OWNER}/${c.one}`, '--merge'], 'not run: it waits for your yes (--yes machine-install.install-merge)']);
  const merged = wizard(c, ['--only', 'machine-install', '--yes', merge.name]);
  assert.match(said(merged), new RegExp(`^✅ the install pull request of ${branch} merged as [0-9a-f]{7}: run this step again`, 'm'));
  for (const line of booted.stdout.split('\n').filter((l) => /^ {2}git -C \S+ (?:checkout|pull) /.test(l))) assert.equal(c.sh(line).status, 0, line);
  assert.equal(c.sh('git show HEAD:rational-trains.copy').status, 0, 'main holds the copy');
});

/** @param {any} c @param {Record<string, string>} answers */
const answered = (c, answers) => {
  const file = path.join(c.it.home, 'answers.json');
  fs.writeFileSync(file, JSON.stringify(answers));
  return ['--answers', file];
};

// protects: #1180 a board lost without gh's project permission; #1179 phone notices only a hand edit turns off; #1190 the cloud's commands in many lines, the owner's account in the report
test('#1180 #1179 #1190 step 3: the board without the project scope, the push turned off, the cloud as one script', async () => {
  const c = await walk;
  c.w.set({ ghScopes: "'repo'" });
  const unscoped = wizard(c, ['--only', 'deployment']);
  assert.match(said(unscoped), /^➖ a board for your trains needs gh's project permission: `gh auth refresh -s project`, then `node rational-trains\/train\/setup\/wizard\.mjs --only deployment`, which asks the board question$/m);
  c.w.set({ ghScopes: "'repo', 'project'" });
  const rerun = wizard(c, ['--only', 'deployment', '--plan']);
  assert.ok(rerun.steps[0].questions.some((/** @type {any} */ q) => q.name === 'deployment.board'), 'the rerun asks the board question');
  assert.match(fs.readFileSync(path.join(c.product, 'rational-trains.product.conf'), 'utf8'), /^RT_SYSTEM_NAME=/m, "#1415: the trains' name is the product's");
  wizard(c, ['--only', 'machine-install', '--yes', 'machine-install.product-commit,machine-install.product-push']);

  wizard(c, ['--only', 'machine-install', ...answered(c, { 'machine-install.push': 'yes' })]);
  const off = wizard(c, ['--only', 'machine-install', ...answered(c, { 'machine-install.push': 'no' })]);
  assert.match(said(off), /^➖ the push: no, written to ~\/\.config\/rt-train\/dispatch-\S+\.env as an empty push command, over the push command this wizard wrote/m);

  const cloud = wizard(c, ['--only', 'cloud'], { RT_GCP_PROJECT: 'example-trains', RT_DATASET: 'rational_trains' });
  const [script] = cloud.steps[0].commands;
  assert.deepEqual([script.name, script.kind, cloud.next[0].command], ['cloud.script', 'person', `bash ${script.argv[1]}`]);
  assert.ok(!JSON.stringify(cloud).includes(PERSON_ACCOUNT), "the report holds no owner's account");
  const before = c.it.cloud().length;
  assert.equal(c.it.run(c.product, 'bash', [script.argv[1]]).status, 0);
  const owner = cloud.steps[0].commands.filter((/** @type {any} */ x) => x.kind === 'person' && x !== script).map((/** @type {any} */ x) => `${PERSON_ACCOUNT}|${x.argv.slice(2).join(' ')}`);
  assert.deepEqual(c.it.cloud().slice(before).filter((l) => l.startsWith(`${PERSON_ACCOUNT}|`)), owner, "each of the owner's commands, in order, as the owner");
});

// protects: #1181 the proof with no way to watch it; #1183 the tick now run unasked, or never offered
test('#1181 #1183 step 4: on a green check the proof is filed, says how to watch it, and offers its start now', async () => {
  const c = await walk;
  wizard(c, ['--only', 'plugin', ...answered(c, { 'plugin.register': 'yes' })]);
  wizard(c, ['--only', 'product', ...answered(c, { 'product.RT_VERSION_LINE': '1.0', 'product.RT_PRODUCTION_URL': 'none' })]);
  fs.appendFileSync(path.join(c.product, 'rational-trains.product.conf'), 'RT_PREVIEW_PROJECT=none\n');
  // #1870: step 3's run installed the push guard, so the facts go through a branch and its pull request, then back to main
  const facts = wizard(c, ['--only', 'machine-install', '--yes', 'machine-install.product-branch,machine-install.product-commit,machine-install.product-push,machine-install.product-pr']);
  assert.deepEqual(facts.steps[0].commands.map((/** @type {any} */ x) => [x.name, x.result]), ['product-branch', 'product-commit', 'product-push', 'product-pr'].map((id) => [`machine-install.${id}`, 'ran ✅']));
  const branch = facts.steps[0].commands[0].argv.at(-1);
  assert.equal(c.it.run(c.product, 'gh', ['pr', 'merge', branch, '--repo', `${OWNER}/${c.one}`, '--merge']).status, 0);
  wizard(c, ['--only', 'machine-install', '--yes', 'preflight.checkout,preflight.pull']);
  for (const x of wizard(c, ['--only', 'machine-install']).steps[0].commands.filter((/** @type {any} */ x) => x.kind === 'terminal')) assert.equal(c.it.run(c.product, x.argv[0], x.argv.slice(1)).status, 0, x.name);
  fs.writeFileSync(path.join(String(c.it.env.CLAUDE_CONFIG_DIR), '.credentials.json'), '{}\n');
  trustOn(c.it.home, [c.product, path.join(c.it.home, '.rational-trains', 'deployments', c.one, 'conductors')]);
  const check = c.it.run(c.product, process.execPath, [path.join(c.product, 'rational-trains', 'train', 'deployment.mjs'), '--check']);
  assert.equal(check.status, 0, check.stdout);

  const filed = wizard(c, ['--only', 'proof', '--yes', 'proof.file', ...answered(c, { 'proof.car': 'yes' })]);
  const watch = (/** @type {number} */ n) => `Watch it: \`tw\` in a terminal, every train on this machine in one dashboard, or \`/rational-trains:factory\` in Claude Code, the Factory Center in your browser; both only read\nthe train's issue: https://github.com/${OWNER}/${c.one}/issues/${n}`;
  const train = Number(/^✅ the train filed, issue (\d+)/m.exec(said(filed))?.[1]);
  assert.ok(said(filed).endsWith(watch(train)), said(filed));
  // #1191: the stand-in GitHub answers no make-up query, so the go is forced, as by a person who read the lint
  assert.equal(signal(c, train, ['ready', '--force']).status, 0);
  const ready = wizard(c, ['--only', 'proof']);
  assert.match(said(ready), /^✅ the train: ready\nstart it now, or let the schedule pick it up\? The trains' dispatcher checks the signal 3 times an hour \(:\d\d, :\d\d, :\d\d\); it is \d\d:\d\d now, its next check at \d\d:\d\d\. Now: the tick below runs that check at once; later: the schedule starts it at \d\d:\d\d$/m);
  assert.ok(said(ready).endsWith(watch(train)), said(ready));
  const [start] = ready.steps[0].commands;
  assert.deepEqual([start.name, start.kind, start.argv], ['proof.start', 'person', [path.join(c.product, 'rational-trains', 'train', 'dispatch.sh'), '--kick', String(train)]]);
  c.train = train;
});

// protects: #1182 a ready train waiting for its tick drawn as no train at all, or train-watch exiting 1 over it
test('#1182 step 5: train-watch with no train running draws the ready one, its tick named, and exits 0', async () => {
  const c = await walk;
  assert.equal(c.it.run(c.product, process.execPath, [path.join(c.product, 'rational-trains', 'train', 'snapshot.mjs'), '--now']).status, 0);
  const r = c.it.run(c.product, path.join(c.product, 'rational-trains', 'train', 'watch', 'train-watch'), ['-s']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, new RegExp(`^${c.one} · train #${c.train}: no conductor is running`));
  assert.match(r.stdout, new RegExp(`^no train running · next: #${c.train} Proof 1\\.0\\.0, ready: the dispatcher reads its signal at its next tick, \\d\\d:\\d\\d$`, 'm'));
});

// protects: #1187 the install ending on an arrived proof with no word of what is installed and what comes next
test('#1187 step 4, its end: the proof train arrives, and the install ends with the finale', async () => {
  const c = await walk;
  for (const state of ['running', 'arrived']) assert.equal(signal(c, c.train, [state]).status, 0, state);
  const arrived = wizard(c, ['--only', 'proof']);
  assert.equal(arrived.code, 0, said(arrived));
  assert.match(said(arrived), new RegExp(`^✅ proved: the train has arrived\\n🎉 Congratulations: Rational Trains is installed and proved\\. Train ${c.train} arrived, version 1\\.0\\.0 released\\n`, 'm'));
  assert.ok(said(arrived).endsWith('\nEnjoy building!') && !said(arrived).includes('Watch it'), said(arrived));
});

// protects: #1189 the uninstall silent on the machine's locks, tw's socket and another account's marketplace
test("#1189 step 6: the uninstall names the machine's locks, tw's socket and the other account's marketplace", async () => {
  const c = await walk;
  const work = path.join(c.it.home, '.claude-work');
  assert.equal(c.sh(`claude plugin marketplace add ${SYSTEM} && claude plugin install ${KEY} --scope project`.replaceAll('claude ', `CLAUDE_CONFIG_DIR=${work} claude `)).status, 0);
  const socket = path.join(String(c.it.env.TMUX_TMPDIR), `tmux-${process.getuid?.()}`, 'watch');
  fs.mkdirSync(path.dirname(socket), { recursive: true });
  fs.writeFileSync(socket, '');
  const r = c.it.run(c.product, process.execPath, [path.join(c.plugin, 'train', 'uninstall.mjs'), '--root', c.product], { RT_CLAUDE_ACCOUNTS: 'main=~/.claude,work=~/.claude-work' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const lines = r.stdout.split('\n');
  for (const line of [`  removed the machine's lock ${path.join(c.it.home, '.rational-trains', 'activation.lock')}`, `  removed the tmux socket ${socket}, no server on it`, "    .claude/settings.json: removed: the plugin's entries and the factory's allow rules were all it held:"]) assert.ok(lines.includes(line), `${line}\n${r.stdout}`);
  const at = lines.indexOf(`Optional: the marketplace rational-delivery in ${work} too (Claude Code adds it where the product's folder is trusted), which no other installation there uses:`);
  assert.equal(lines[at + 1], `  CLAUDE_CONFIG_DIR=${work} claude plugin marketplace remove rational-delivery && rm -rf ${path.join(work, 'plugins', 'cache', 'rational-delivery')}`, r.stdout);
  assert.notEqual(c.sh('git show rational-trains/uninstall:.claude/settings.json').status, 0, 'no emptied extraKnownMarketplaces left behind');
});

// protects: #1095 the release check's profiles left holding the plugin's cache, or a refused delete read as a ❌
test("#1095 step 6: the release check clears its profiles' plugin cache and hands what it may not delete to the owner", async () => {
  const r = /** @type {any} */ (await releaseCheck);
  assert.equal(r.code, 4, r.text);
  assert.doesNotMatch(r.text, /^❌/m);
  assert.ok(r.text.includes('every other rung is ✅), then --release-check again, which reads them gone:\n  gh auth refresh -s delete_repo\n'), r.text);
  assert.deepEqual(r.caches, [], "no plugin cache left in the rehearsal's profiles");
  for (const who of ['profile', 'teammate']) assert.ok(r.done.includes(`the ${who}'s plugin cache`), who);
});
