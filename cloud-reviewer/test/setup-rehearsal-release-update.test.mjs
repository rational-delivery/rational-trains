import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { atTheUpdate, candidate, DATE, dir, FACTORY, git, names, onMain, OWNER, published, stateOf, SYSTEM, world } from '../../ci/test/fixtures/rehearsal-world.mjs';
import { stateDir, stateRoot } from '../../lib/files.mjs';
import { assetNames, buildArtifact } from '../../train/release-artifact.mjs';
import { notesMoved, numberFor, PREFIX, rehearses, repoAct } from '../../train/setup/rehearsal-repos.mjs';

const sums = (/** @type {string} */ at) => fs.readdirSync(at).sort().map((f) => `${f} ${crypto.createHash('sha256').update(fs.readFileSync(path.join(at, f))).digest('hex')}`);
const versions = ['--initial', 'v0.2.0', '--target', 'v0.3.0', '--source', FACTORY];

// protects: #957 #958 N is the system's own published release, released again byte for byte, N+1 the candidate built; the plugin's marketplace is their repository at N's tag, bootstrap installs N from its artifact, the update reaches N+1 and the rollback N again with nothing left, the plugin moved by the machine step, the removal keeping only the retained records
test('#957 #958 N from its published artifact and N+1 the candidate, installed from GitHub, updated and rolled back with nothing left, then removed', async () => {
  const { w, one, own, sys, profile, clone, copy } = await atTheUpdate();
  assert.match(w.said.join('\n'), new RegExp(`✅ ${OWNER}/${own}: v0\\.2\\.0, ${FACTORY}'s own release, its artifact verified, and v0\\.3\\.0, the candidate's \\w+ built into one, both released with their artifacts`));
  assert.ok(w.calls().includes(`train/release-artifact.mjs --verify --tag v0.2.0 --repo ${FACTORY}`));
  assert.deepEqual(onMain(w, own, ['tag', '--list']).trim().split('\n'), ['v0.2.0', 'v0.3.0']);
  assert.equal(onMain(w, own, ['rev-parse', 'v0.2.0^{commit}']).trim(), git(candidate().candidate, 'rev-parse', 'v0.2.0^{commit}'), "N is the release's own commit");
  assert.deepEqual(sums(path.join(w.hub, OWNER, `${own}.releases`, 'v0.2.0')), sums(candidate().n));
  assert.deepEqual(fs.readdirSync(path.join(w.hub, OWNER, `${own}.releases`, 'v0.3.0')).sort(), [...assetNames('0.3.0'), 'SHA256SUMS', 'manifest.json'].sort());
  assert.ok(w.calls().some((l) => l.startsWith(`claude plugin marketplace add ${OWNER}/${own}@v0.2.0 in ${one} as profile`)), 'the marketplace is the releases on GitHub at the pin');
  assert.ok(w.calls().some((l) => l.startsWith(`gh release download v0.2.0 --repo ${OWNER}/${own} `)), 'bootstrap installs N from its artifact');
  assert.equal(copy(), '0.2.0');
  assert.match(fs.readFileSync(path.join(clone, 'rational-trains.copy'), 'utf8'), new RegExp(`^source ${OWNER}/${own}$`, 'm'));
  assert.match((await w.run(['--install', '--resume', '--from', SYSTEM])).text, /no --from or --to/);

  const state = stateDir(profile, one);
  for (const f of ['journal.db', path.join('reports', 'run-1', 'index.html'), 'install.json']) {
    fs.mkdirSync(path.dirname(path.join(state, f)), { recursive: true });
    fs.writeFileSync(path.join(state, f), f === 'install.json' ? `${JSON.stringify({ id: 'abcdef01', removed: `${DATE}T09:00:00.000Z` })}\n` : 'x\n');
  }
  const ticks = path.join(stateDir(w.home, one), 'heartbeat-1.json');
  fs.mkdirSync(path.dirname(ticks), { recursive: true });
  fs.writeFileSync(ticks, '{}\n');
  w.set({ ticks: [ticks] });
  const done = await w.run(['--install', '--resume']);
  assert.equal(done.code, 0, done.text);
  assert.ok(w.calls().includes(`train/update.mjs --to v0.3.0 --source ${OWNER}/${own} --yes`));
  assert.match(done.text, new RegExp(`✅ ${one} update: update\\.mjs --yes from a pin at v0\\.2\\.0, the system's own release: the copy, the pin and the plugin, which the machine step refreshed, at v0\\.3\\.0, nothing left for a person, the check green, each of its \\d+ skills listed once`));
  assert.ok(!w.calls().some((l) => /^claude plugin (?:update|marketplace update) /.test(l)), '#950: the plugin follows in the machine step, never in the rung');
  assert.deepEqual(execFileSync('git', ['-C', clone, 'log', '--format=%s', 'main'], { encoding: 'utf8' }).split('\n').filter((l) => l.startsWith('the update to ')), ['the update to 0.2.0', 'the update to 0.3.0'], '#1032: the checkout follows main after each, as the session hook moves it');
  assert.ok(w.tools.some(([s, r]) => r === 'lib/plugin-version.mjs' && s.startsWith(path.join(profile, '.claude', 'plugins', 'cache'))), "the versions read by the refreshed plugin's own copy");
  assert.match(done.text, new RegExp(`✅ ${one} health: the health check passed after v0\\.3\\.0, nothing paused`));
  assert.ok(w.calls().includes(`train/update.mjs --to v0.2.0 --source ${OWNER}/${own} --yes`), '#958: the rollback is the same command, one release back');
  assert.match(done.text, new RegExp(`✅ ${one} rollback: update\\.mjs --to v0\\.2\\.0 --yes, the release before v0\\.3\\.0: the copy, the pin and the plugin, which the machine step moved down, at v0\\.2\\.0, each settings file byte for byte as before the update, nothing left for a person, the check green, each of its \\d+ skills listed once`));
  assert.equal(stateOf(w).repos[0].plugin.version, '0.2.0');
  assert.deepEqual(w.calls().filter((l) => l.startsWith('train/deployment.mjs ')), Array(3).fill(`train/deployment.mjs --check --root ${clone} --ticks-home ${w.home}`), "#1147: the machine's, the update's and the rollback's check read the ticks' items on your own HOME");
  assert.match(done.text, new RegExp(`✅ ${one} remove: nothing of the system is left in both checkouts, both profiles or this machine; 4 record\\(s\\) kept on purpose`));
  assert.deepEqual(w.tools.filter(([, r]) => r === 'train/uninstall.mjs').map(([s]) => s), [sys, sys, sys], "every uninstall from the rehearsal's own N+1");
  const teammate = path.join(w.scratch, `${one}.profiles`, 'teammate');
  assert.deepEqual(w.homes().filter((l) => l.startsWith('train/uninstall.mjs ')).map((l) => l.split(' ')[1]), [profile, w.home, teammate], "#828: the clone's on the profile's HOME, then on yours, where the ticks wrote");
  assert.ok(!fs.existsSync(ticks) && !fs.existsSync(path.join(state, 'health.json')) && !fs.existsSync(path.join(stateRoot(profile), 'plugin-refresh')));
  const report = w.report();
  for (const rung of ['update', 'health', 'rollback', 'remove']) assert.match(report, new RegExp(`^\\| ${rung} \\| ✅ \\| \\d\\d:\\d\\d \\| `, 'm'), rung);
  for (const kept of [...['install.json', 'journal.db', 'reports'].map((f) => path.join(state, f)), path.join(stateRoot(profile), 'plugin-refresh.log')]) assert.ok(report.includes(`kept on purpose, as the uninstall keeps it: ${kept}\n`), kept);
  assert.ok(!report.includes(OWNER), 'no value of a setting in the report');
  const known = path.join(w.home, '.claude', 'plugins', 'known_marketplaces.json');
  fs.mkdirSync(path.dirname(known), { recursive: true });
  fs.writeFileSync(known, JSON.stringify({ 'rational-delivery': { source: { source: 'github', repo: `${OWNER}/${own}`, ref: 'v0.3.0' } } }));
  const moved = await w.run(['--install', '--resume']);
  assert.equal(moved.code, 1, moved.text);
  assert.match(moved.text, /^❌ the owner's Claude files .*; the plugin's marketplace of main is a rehearsal's releases, as a tick of its dispatcher refreshed it \(#950\)/m);
});

// protects: #957 a relabelled N (a release whose commit the candidate never held), and an N whose artifact does not verify, are refused before any repository is made, while a candidate behind its target takes its version in one commit; the guard refuses every name outside the prefix before gh runs
test('#957 a relabelled N, an N that does not verify, and a repository name outside the prefix are refused', async () => {
  const relabel = path.join(dir, 'relabel');
  git(dir, 'clone', '-q', candidate().candidate, relabel);
  fs.writeFileSync(path.join(relabel, 'VERSION'), '0.2.0\n');
  git(relabel, 'commit', '-qam', 'v0.2.0, the candidate relabelled');
  git(relabel, 'tag', '-f', '-a', 'v0.2.0', '-m', 'relabelled');
  const artifact = path.join(dir, 'relabel-artifact');
  buildArtifact({ tag: 'v0.2.0', out: artifact, from: relabel });
  const w = world();
  published(w, { from: relabel, artifact });
  const r = await w.run(['--create', '--owner', OWNER, '--count', '1', ...versions, '--from', candidate().candidate]);
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /❌ a relabelled N is refused: v0\.2\.0's commit [0-9a-f]{12} is not its artifact's, or not in the candidate's history$/m);
  assert.ok(!w.calls().some((l) => l.startsWith('gh repo create') || l.startsWith('gh release create')), 'nothing made');

  const v = world();
  published(v);
  v.set({ unverified: true });
  const u = await v.run(['--release-check', ...versions, '--from', candidate().candidate, '--walk', 'v0.1.0,v0.2.0']);
  assert.equal(u.code, 1, u.text);
  assert.match(u.text, new RegExp(`❌ v0\\.2\\.0 of ${FACTORY}: its published artifact does not verify \\(!! the release v0\\.2\\.0 does not match its artifact\\); N is the system's own release, never a relabelled candidate$`, 'm'));

  const x = world();
  published(x);
  const ahead = await x.run(['--create', '--owner', OWNER, '--count', '1', '--initial', 'v0.2.0', '--target', 'v0.4.0', '--source', FACTORY, '--from', candidate().candidate]);
  assert.equal(ahead.code, 0, ahead.text);
  assert.equal(JSON.parse(onMain(x, names(2)[1], ['show', 'v0.4.0:.claude-plugin/plugin.json'])).version, '0.4.0', 'a candidate behind the target is given its version in one commit');
  assert.match(onMain(x, names(2)[1], ['show', 'v0.4.0:CHANGELOG.md']), new RegExp(`^## 0\\.4\\.0 — ${DATE}$`, 'm'));

  const c = /** @type {any} */ ({ io: { gh: () => assert.fail('gh ran') }, state: { owner: OWNER } });
  for (const [act, name] of [['create', 'my-product'], ['delete', 'rt-rehearsal-notes'], ['delete', `${PREFIX}${DATE}-1x`]]) assert.equal(repoAct(c, /** @type {any} */ (act), name), `gh repo ${act} ${OWNER}/${name}: refused, the rehearsal ${act}s only its own names, ${PREFIX}<date>-<n>`);
});

// protects: #957 the update rung is ❌ on any line update.mjs leaves for a person, on its failure, and on a plugin the machine step left behind its pin, each before the health rung
test('#957 the update rung: a line left for a person, a failed update and a plugin left behind are each ❌', async () => {
  const cases = [
    [{ left: ['pull main into your checkout', 'the watchdog: by hand'] }, /update: update\.mjs --yes left 1 step\(s\) for a person besides the lines the session hook takes over, listed below: the watchdog: by hand$/m],
    [{ updateFails: true }, /update: update\.mjs --yes exit 1: update: the trial stopped$/m],
    [{ noRefresh: true }, /update: the plugin is 0\.2\.0 after the machine step's refresh, the pin v0\.3\.0: a skew left in place$/m],
  ];
  for (const [more, line] of /** @type {[Record<string, unknown>, RegExp][]} */ (cases)) {
    const { w, one } = await atTheUpdate(more);
    const r = await w.run(['--install', '--resume']);
    assert.equal(r.code, 1, r.text);
    assert.match(r.text, new RegExp(`❌ ${one} ${line.source}`, 'm'));
    assert.ok(!r.text.includes(`${one} health:`), 'nothing after the update ran');
    if (more.left?.length) assert.match(w.report(), /^update:\n\n```\npull main into your checkout\nthe watchdog: by hand\n```$/m);
  }
});

// protects: #1052 the update rung takes the pull and plugin lines an N from before #1032 leaves, makes the pull and lists both; the rollback, N+1's own updater, is still ❌ on a pull line
test("#1052 the update rung: an older N's pull and plugin lines are listed and the pull made; a pull line the rollback leaves is ❌", async () => {
  const left = ['pull main into your checkout, whose copy is not 0.3.0 yet: git checkout main && git pull --ff-only origin main', "once main is pulled, each person's plugin to v0.3.0, the version the pin names: /plugin, then Update now"];
  const { w, one, copy } = await atTheUpdate({ left, leftDown: [left[0]] });
  const r = await w.run(['--install', '--resume']);
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, new RegExp(`^✅ ${one} update: .* at v0\\.3\\.0, nothing left for a person but the lines the session hook takes over, which the rung made and read, listed below, the check green`, 'm'));
  assert.match(w.report(), /^update:\n\n```\npull main into your checkout, whose copy is not 0\.3\.0 yet: .*\nonce main is pulled, each person's plugin to v0\.3\.0, .*\n```$/m);
  assert.match(r.text, new RegExp(`^❌ ${one} rollback: update\\.mjs --yes left 1 step\\(s\\) for a person, listed below: pull main into your checkout`, 'm'));
  assert.equal(copy(), '0.3.0', 'the update pulled, the rollback stopped before its own pull');
});

// protects: #958 after a green update and health, the rollback rung is ❌ on a line it leaves for a person, on a settings file not as before the update, and on a plugin the machine step left above N
test('#958 the rollback rung: a line left for a person, a settings file changed and a plugin left at N+1 are each ❌', async () => {
  const cases = [
    [{ leftDown: ['the watchdog: by hand'] }, /rollback: update\.mjs --yes left 1 step\(s\) for a person, listed below: the watchdog: by hand$/],
    [{ drift: true }, /rollback: update\.mjs left nothing, and these settings files are not as before the update: \S+\/\.config\/rt-train\/dispatch-\S+\.env$/],
    [{ noRefreshDown: true, texts: true }, /rollback: the plugin is 0\.3\.0 after the machine step's refresh, the pin v0\.2\.0: a skew left in place$/],
  ];
  for (const [more, line] of /** @type {[Record<string, unknown>, RegExp][]} */ (cases)) {
    const { w, one } = await atTheUpdate(more);
    const r = await w.run(['--install', '--resume']);
    assert.equal(r.code, 1, r.text);
    for (const rung of ['update', 'health']) assert.match(r.text, new RegExp(`^✅ ${one} ${rung}: `, 'm'), rung);
    assert.match(r.text, new RegExp(`❌ ${one} ${line.source}`, 'm'));
    assert.ok(!r.text.includes(`${one} remove:`), 'nothing after the rollback ran');
  }
});

// protects: #2867 a release check held by the plugin of pointers no rollback moves down; #2073 G1 the teammates' steps update.mjs names apart from this machine's are listed and pass the rollback rung, never in place of a check: a local step or a settings drift beside them is still ❌
test("#2073 the rollback rung: the teammates' steps are listed and pass; beside a local step or a settings file changed it is ❌", async () => {
  const matesDown = ['each teammate, once they pull main: node rational-trains/lib/plugin-refresh.mjs --refresh --rollback'];
  const { w, one } = await atTheUpdate({ matesDown, noRefreshDown: true });
  const r = await w.run(['--install', '--resume']);
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, new RegExp(`✅ ${one} rollback: update\\.mjs --to v0\\.2\\.0 --yes, the release before v0\\.3\\.0: the copy and the pin at v0\\.2\\.0, the plugin's pointers left at v0\\.3\\.0, .*, nothing left for a person; 1 step\\(s\\) for each teammate's own machine once they pull main, listed below, the check green`));
  assert.match(w.report(), /^rollback:\n\n```\neach teammate, once they pull main: node rational-trains\/lib\/plugin-refresh\.mjs --refresh --rollback\n```$/m);
  const cases = [
    [{ leftDown: ['the watchdog: by hand'] }, /rollback: update\.mjs --yes left 1 step\(s\) for a person, listed below: the watchdog: by hand$/],
    [{ drift: true }, /rollback: update\.mjs left nothing, and these settings files are not as before the update: /],
  ];
  for (const [more, line] of /** @type {[Record<string, unknown>, RegExp][]} */ (cases)) {
    const { w: v, one: two } = await atTheUpdate({ matesDown, ...more });
    const t = await v.run(['--install', '--resume']);
    assert.equal(t.code, 1, t.text);
    assert.match(t.text, new RegExp(`❌ ${two} ${line.source}`, 'm'));
  }
});

// protects: [2073-fb8c20] a rollback whose trial fails is ❌ with the lines above update.mjs's summary in the report: the item that blocks and the FAILED step, never an item that blocks nothing, never a setting's value
test("[2073-fb8c20] the rollback rung: a failed trial is ❌ and its lines are recorded, without the items that block nothing and without a setting's value", async () => {
  const trialDown = [
    'the settings check: 1 newly ❌, 1 already ❌',
    '  ❌ rational-trains.product.conf (RT_APP_DIR, RT_QA_DIR, RT_FLAG_REGISTRY): rational-trains.product.conf, line 15: RT_OWNERS, which no tool reads',
    "  already red, not blocking: ❌ the repository (RT_REPO_OWNER, RT_REPO_NAME) is the checkout's origin",
    'the settings migration: RT_OWNERS=someone-private kept',
    'the settings migration: RT_SYSTEM_NAME=Private Customer Train written: the local name, which the product file reads now',
    "add what each newly red line names to the product's files, then run the trial again",
  ];
  const { w, one } = await atTheUpdate({ trialDown });
  const r = await w.run(['--install', '--resume']);
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, new RegExp(`❌ ${one} rollback: update\\.mjs --yes left 1 step\\(s\\) for a person, listed below: do what the lines above name, then: node rational-trains/train/update\\.mjs$`, 'm'));
  const recorded = [
    'do what the lines above name, then: node rational-trains/train/update.mjs',
    trialDown[0],
    trialDown[1].trimEnd(),
    'the settings migration: RT_OWNERS=…',
    'the settings migration: RT_SYSTEM_NAME=…',
    trialDown[5],
    'the trial: FAILED at the settings check (step 4); the old version is in place',
  ];
  assert.ok(w.report().includes(['rollback:', '', '```', ...recorded, '```'].join('\n')), w.report());
  for (const value of ['someone-private', 'Customer', 'Train written']) assert.ok(!w.report().includes(value), `no setting's value: ${value}`);
});

// protects: #838 an install the wizard left unpinned, or an update that moves the copy without the pin, is ❌, and the plugin never moves past the pin
test('#838 the update rung: an unpinned install, and an update without the pin, are each ❌', async () => {
  const { w, one, own } = await atTheUpdate({ unpinned: true });
  const r = await w.run(['--install', '--resume']);
  assert.equal(r.code, 1, r.text);
  assert.ok(r.text.includes(`❌ ${one} update: the installation is not pinned: .claude/settings.json registers rational-delivery as {"source":{"source":"github","repo":"${OWNER}/${own}"},"autoUpdate":true}, not ${OWNER}/${own} pinned at v0.2.0 without autoUpdate`), r.text);
  assert.ok(!w.calls().some((l) => l.startsWith('train/update.mjs')), 'no update ran');

  const { w: v, one: two } = await atTheUpdate({ noPin: true });
  const t = await v.run(['--install', '--resume']);
  assert.equal(t.code, 1, t.text);
  assert.match(t.text, new RegExp(`❌ ${two} update: update\\.mjs left nothing, and still: \\.claude/settings\\.json registers rational-delivery as .*"ref":"v0\\.2\\.0".*, not \\S+ pinned at v0\\.3\\.0`));
  assert.equal(stateOf(v).repos[0].plugin.version, '0.2.0', 'the plugin never moved');
});

const cart = () => candidate('0.8.7', '0.8.7.1', '0.7.47');
const cartWorld = () => {
  const w = world();
  const { candidate: from, n, line } = cart();
  published(w, { n: '0.8.7', from, artifact: n, line });
  return w;
};
const cartCheck = ['--release-check', '--source', FACTORY, '--walk', 'v0.1.0,v0.8.7'];

// protects: #2561 a four-part candidate over releases that read three parts is rehearsed as the next three-part release on every path, N still the newest before its own version; the same command resumes it, and the output and the report name both numbers and why
test('#2561 --release-check of a four-part candidate: built as the next three-part release, updated to it and back, resumed by the same command', async () => {
  const w = cartWorld();
  // The candidate's own release, already out: never its N.
  fs.mkdirSync(path.join(w.hub, `${FACTORY}.releases`, 'v0.8.7.1'));
  const check = [...cartCheck, '--from', cart().candidate];
  const [one, two, three, own, five] = names(5);
  const why = "The candidate's own version is v0.8.7.1, rehearsed here as v0.8.8, never as v0.8.7.1 itself: a product at v0.8.7, v0.1.0 or v0.7.47 reads three parts, passes over a four-part release and gets this code as the next three-part one (#2548)";
  w.set({ updateFailsFrom: '0.7.47' });
  const first = await w.run(check);
  assert.equal(first.code, 1, first.text);
  assert.ok(first.text.split('\n').includes(`== ${why}`), first.text);
  assert.deepEqual(onMain(w, own, ['tag', '--list']).trim().split('\n'), ['v0.1.0', 'v0.7.47', 'v0.8.7', 'v0.8.8']);
  assert.equal(onMain(w, own, ['rev-parse', 'v0.8.8^{commit}~1']).trim(), git(cart().candidate, 'rev-parse', 'HEAD'), "the candidate's commit, under one that gives it the number");
  for (const name of [one, two]) {
    assert.match(first.text, new RegExp(`^✅ ${name} update: .* at v0\\.8\\.8, nothing left`, 'm'));
    assert.match(first.text, new RegExp(`^✅ ${name} rollback: update\\.mjs --to v0\\.8\\.7 --yes, the release before v0\\.8\\.8: `, 'm'));
  }
  assert.match(first.text, new RegExp(`^✅ ${three} candidate: update\\.mjs --to v0\\.8\\.8 --yes`, 'm'));
  assert.ok(!w.calls().some((l) => l.startsWith('train/update.mjs --to v0.8.7.1 ')), 'no update to the four-part number');

  w.set({ updateFailsFrom: null });
  const again = await w.run(check);
  assert.equal(again.code, 0, again.text);
  assert.ok(again.text.split('\n').includes(`== ${why}`), again.text);
  assert.match(again.text, new RegExp(`^✅ ${five} update: .* at v0\\.8\\.8, nothing left`, 'm'));
  assert.equal(w.calls().filter((l) => l.startsWith('gh repo create')).length, 5, 'the kept check resumed, no new one made');
  assert.ok(w.report().split('\n').includes(`${why}.`), w.report());
});

// protects: #2561 a given --target, the four-part number itself included, is the number rehearsed, with no stand-in said
test("#2561 --release-check with a --target rehearses that number, a four-part candidate's own included", async () => {
  const w = cartWorld();
  w.set({ installFails: true });
  const r = await w.run([...cartCheck, '--from', cart().candidate, '--target', 'v0.8.7.1']);
  assert.equal(stateOf(w).system?.target, '0.8.7.1', r.text);
  assert.equal(stateOf(w).system.real, undefined);
  assert.doesNotMatch(`${r.text}\n${w.report()}`, /rehearsed here as/);
});

// protects: #2561 #1422 a check under a stand-in number is matched by the candidate's own version, its notes moved included, and a --target by the number rehearsed, the refusal naming both
test("#2561 a kept check under a stand-in number: the candidate's own version resumes it, another --target does not", () => {
  const { io } = world();
  const at = fs.mkdtempSync(path.join(dir, 'cart-notes-'));
  git(dir, 'clone', '-q', cart().candidate, at);
  const kept = /** @type {any} */ ({ system: { initial: '0.8.7', target: '0.8.8', real: '0.8.7.1', commit: git(at, 'rev-parse', 'HEAD') }, repos: [] });
  const asked = (/** @type {string | null} */ target) => rehearses(/** @type {any} */ (io), kept, at, target);
  assert.deepEqual([asked(null), asked('0.8.8'), asked('0.8.7.1')], [true, true, false]);
  fs.appendFileSync(path.join(at, 'CHANGELOG.md'), '- one more\n');
  git(at, 'commit', '-qam', 'its notes');
  const moved = (/** @type {string | null} */ target) => notesMoved(/** @type {any} */ (io), kept, at, target);
  assert.deepEqual(moved(null), { from: kept.system.commit, to: git(at, 'rev-parse', 'HEAD'), files: ['CHANGELOG.md'] });
  assert.deepEqual(moved('0.8.7.1'), { why: 'it rehearses v0.8.7.1 as v0.8.8, and the candidate is v0.8.7.1' });
});

// protects: #2561 the number changes only for a four-part version with a start that reads three parts, N, the walk's or the last of the line before alone
test('#2561 numberFor: the next three-part release only where a four-part version meets a release that reads three', () => {
  const c = /** @type {any} */ ({ io: { gh: () => JSON.stringify([{ tagName: 'v0.8.7' }, { tagName: 'v0.9.0' }]) } });
  const cases = /** @type {[string, string[], string][]} */ ([
    ['0.8.8', ['0.8.7', '0.7.23', '0.7.24'], '0.8.8'],
    ['0.8.7.1', ['0.8.7'], '0.8.8'],
    ['0.8.9.2', ['0.8.9', '0.7.23', '0.8.8'], '0.8.10'],
    ['0.8.9.1', ['0.8.9', '0.8.7.1', '0.8.8'], '0.8.9.1'],
    ['0.9.0.1', ['0.9.0'], '0.9.1'],
  ]);
  for (const [version, starts, want] of cases) assert.equal(numberFor(c, FACTORY, version, starts), want, `${version} from ${starts.join(', ')}`);
});
