// protects: #2209 the upgrade screen: the server's hop, its three sections in order, a button or a command with Copy, shown only when something waits
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { formatRecord } from '../copy-integrity.mjs';
import { sourceRepo, webOf } from '../../lib/code-host/remotes.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { activationStop, components, MOVES, partLine, partsBehind } from '../../train/ops/core/components.mjs';
import { linesOf, readAfter, STATE_SAID, upgradeOf } from '../../train/ops/core/upgrade.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = systemRoot();
const PAGE = fs.readFileSync(path.join(ROOT, 'train/ops/index.html'), 'utf8');
const SYSTEM = 'example-owner/example-system';
const FROM = fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim();
const CHANGELOG = ['# Changelog', '', '## 9.0.0 — 2026-12-12', '', 'Breaking:', '', '- **Read the new rule** (#13): it changes how a lane waits.', '', '- **A faster queue** (#10).', '', `## ${FROM} — 2026-12-10`, '', '- **Before** (#1).', ''].join('\n');

/** A product holding its own copy, its record naming SYSTEM, a gh first on PATH that answers SYSTEM's tags and changelog, and a stand-in update.mjs. */
function product() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'upgrade-2209-')));
  fs.mkdirSync(path.join(dir, '.git'));
  for (const part of ['lib', 'quality', 'train', path.join('cloud-reviewer', 'lib'), 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(ROOT, part), path.join(dir, 'rational-trains', part), { recursive: true });
  fs.cpSync(path.join(ROOT, 'ci'), path.join(dir, 'rational-trains', 'ci'), { recursive: true, filter: (src) => src === path.join(ROOT, 'ci') || (path.dirname(src) === path.join(ROOT, 'ci') && src.endsWith('.mjs')) });
  fs.writeFileSync(path.join(dir, 'rational-trains', 'train', 'update.mjs'), "if (process.getBuiltinModule('node:fs').existsSync('refuse')) { console.log('something runs: train #22'); console.log('What is left for you:'); console.log('  nothing'); process.exit(3); }\nconsole.log('What is left for you:'); console.log(`  merge PR #7: https://github.com/o/p/pull/7`); console.log(`  ran ${process.argv.slice(2).join(' ')} in ${process.cwd()} for ${process.env.RT_PRODUCT_ROOT}`);\n");
  fs.writeFileSync(path.join(dir, 'rational-trains.copy'), formatRecord({ source: SYSTEM, commit: 'c0ffee0', files: new Map([['rational-trains/VERSION', 'a'.repeat(64)]]) }));
  const home = path.join(dir, 'home');
  fs.mkdirSync(path.join(home, '.rational-trains'), { recursive: true });
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'changelog.md'), CHANGELOG);
  fs.writeFileSync(path.join(bin, 'gh'), `#!/usr/bin/env node\nconst a = process.argv.slice(2).join(' ');\nif (a.includes('repos/${SYSTEM}/git/matching-refs')) console.log('refs/tags/v${FROM}\\nrefs/tags/v9.0.0');\nelse if (a.includes('repos/${SYSTEM}/contents/CHANGELOG.md?ref=v9.0.0')) process.stdout.write(require('fs').readFileSync(${JSON.stringify(path.join(bin, 'changelog.md'))}, 'utf8'));\nelse { console.error('HTTP 404 ' + a); process.exit(1); }\n`, { mode: 0o755 });
  const env = { ...process.env, HOME: home, RT_GCP_PROJECT: 'none', RT_TODO_LIST: '', PATH: `${bin}${path.delimiter}${path.join(here, 'fixtures/no-gh')}${path.delimiter}${process.env.PATH}` };
  return { dir, env };
}

const started = (child) =>
  new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`no address in 20 s: ${out}`)), 20_000);
    child.stdout.on('data', (d) => {
      out += d;
      const m = /Factory Center on (http:\/\/127\.0\.0\.1:\d+\/)/.exec(out);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    child.stderr.on('data', (d) => (out += d));
  });

// protects: [2209-60f5ee] the page's server serves update-changes.mjs --hop --json of its own deployment, and runs a button's step by its id alone
test("[2209-60f5ee] GET /upgrade.json serves this deployment's hop as update-changes.mjs --hop --json reads it; POST /upgrade runs a button's own command", { timeout: 120_000 }, async (t) => {
  const { dir, env } = product();
  const child = spawn(process.execPath, [path.join(dir, 'rational-trains', 'train', 'ops', 'server.mjs'), '--product', dir, '--port', '0'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => {
    if (child.exitCode === null) {
      const gone = new Promise((resolve) => child.once('exit', resolve));
      child.kill();
      await gone;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const at = await started(child);
  const served = await (await fetch(`${at}upgrade.json`)).json();
  const cli = spawnSync(process.execPath, [path.join(dir, 'rational-trains', 'train', 'update-changes.mjs'), '--hop', '--json', '--root', dir], { encoding: 'utf8', env, cwd: dir });
  assert.equal(cli.status, 0, cli.stderr);
  assert.deepEqual(served.hop, JSON.parse(cli.stdout), 'the same hop the tool prints, never a second reading of the changelog');
  assert.deepEqual([served.hop.from, served.hop.to, served.hop.current, served.unread], [FROM, '9.0.0', false, null]);
  assert.deepEqual(served.hop.you[0], { id: 'update', text: 'Update the copy to v9.0.0: run this first; it opens one pull request, which your queue releases', command: 'node rational-trains/train/update.mjs --to v9.0.0', button: true, argv: ['node', 'rational-trains/train/update.mjs', '--to', 'v9.0.0'] });

  const origin = new URL(at).origin;
  const post = (body, headers = { origin }) => fetch(`${at}upgrade`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  assert.equal((await post({ id: 'update' }, {})).status, 403, "never from another page's address");
  assert.deepEqual([served.hop.you.length, served.hop.new[0].breaking, served.hop.new[0].text], [1, true, 'Read the new rule (#13)'], 'a breaking line no note classifies is news');
  const none = await post({ id: served.hop.new[0].id });
  assert.equal(none.status, 409, 'a step with no button runs nothing');
  assert.match((await none.json()).refused, /no step changelog:\w+ with a button in the hop/);
  assert.equal((await post({ id: 'update' })).status, 202);
  let runs = null;
  for (let i = 0; i < 100 && !['done', 'waiting'].includes(runs?.update?.state); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    runs = (await (await fetch(`${at}upgrade.json`)).json()).runs;
  }
  assert.deepEqual([runs.update.to, runs.update.state, runs.update.why], ['9.0.0', 'waiting', `What is left for you:\nmerge PR #7: https://github.com/o/p/pull/7\nran --to v9.0.0 in ${dir} for ${dir}`], "the hop's own command, in the primary checkout and as its product; a pull request left open waits, its whole block said");

  fs.writeFileSync(path.join(dir, 'refuse'), '');
  assert.equal((await post({ id: 'update' })).status, 202);
  for (let i = 0; i < 100 && runs.update.state !== 'refused'; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    runs = (await (await fetch(`${at}upgrade.json`)).json()).runs;
  }
  assert.deepEqual([runs.update.state, runs.update.why], ['refused', 'something runs: train #22'], "a refusal says its own lines, never the summary's empty list");

  fs.writeFileSync(path.join(env.HOME, '.rational-trains', 'activation.json'), JSON.stringify({ version: '0.8.3', sha: 'a'.repeat(40) }));
  const behind = (await (await fetch(`${at}upgrade.json?fresh=1`)).json()).hop;
  assert.deepEqual([behind.from, behind.to], ['0.8.3', '9.0.0'], 'from the release the activation runs while it has not reached the copy, as the #2210 notice reads it');
});

// protects: #2211 the catch-up's button running anything but this copy's catch-up.mjs, its refusal lost, or its probe taken from another page
test('#2211 the server offers the catch-up beside the hop, runs its own copy of it on the button, says its refusal, and probes POST /upgrade for its page alone', { timeout: 120_000 }, async (t) => {
  const { dir, env } = product();
  execFileSync('git', ['init', '-q', dir]);
  const child = spawn(process.execPath, [path.join(dir, 'rational-trains', 'train', 'ops', 'server.mjs'), '--product', dir, '--port', '0'], { env: { ...env, GIT_CEILING_DIRECTORIES: path.dirname(dir) }, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => {
    if (child.exitCode === null) {
      const gone = new Promise((resolve) => child.once('exit', resolve));
      child.kill();
      await gone;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const at = await started(child);
  const origin = new URL(at).origin;
  const served = await (await fetch(`${at}upgrade.json`)).json();
  assert.deepEqual(served.catch_up, { id: 'catch-up', text: served.catch_up.text, command: `cd ${dir} && node ${dir}/rational-trains/train/catch-up.mjs --to 9.0.0`, button: true, label: 'Finish update', to: '9.0.0' });
  const probe = (headers) => fetch(`${at}can-post?action=upgrade`, { method: 'POST', headers }).then((r) => r.status);
  assert.deepEqual([await probe({ origin }), await probe({})], [204, 403]);
  assert.equal((await fetch(`${at}upgrade`, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify({ id: 'catch-up' }) })).status, 202);
  let runs = null;
  for (let i = 0; i < 100 && runs?.['catch-up']?.state !== 'refused'; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    runs = (await (await fetch(`${at}upgrade.json`)).json()).runs;
  }
  assert.deepEqual([runs['catch-up'].to, runs['catch-up'].state, runs['catch-up'].why], ['9.0.0', 'refused', `${dir} is in no deployment's repository: nothing to bring up`]);
});

const HOP = {
  source: SYSTEM, from: '0.8.1', to: '0.8.5', latest: '0.8.5', current: false, releases: ['0.8.5'], unpublished: 0, more: 2, changelog: `https://github.com/${SYSTEM}/blob/v0.8.5/CHANGELOG.md`,
  you: [
    { id: 'update', text: 'Update the copy to v0.8.5', command: 'node rational-trains/train/update.mjs --to v0.8.5', button: true },
    { id: 'journal-tables', text: "Add the journal's new tables", command: 'bash rational-trains/quality/setup.sh --tables', button: true },
    { id: 'changelog:abc', text: 'Read the new rule (#13)', command: null, button: false },
  ],
  system: [{ id: 'activation', text: "The dispatcher's next tick activates v0.8.5" }],
  new: [{ id: 'n1', text: 'A faster queue (#10)', breaking: false }],
};
const CURRENT = { ...HOP, from: '0.8.5', current: true, you: [], system: [], new: [], more: 0 };
const STOP = activationStop({ failed: { version: '0.8.5', sha: 'b'.repeat(40), step: 'check', why: "❌ the journal's tables carry repo: not yet: bash rational-trains/quality/setup.sh --tables; ❌ the skills: node rational-trains/lib/skills.mjs --sync writes them" } });
const R = (name, version) => ({ name, label: `the ${name}`, version, applies: true });

// protects: [2209-c37c84] what you do first, then what the system does, then what's new; a Run where the hub runs a step, the command and Copy otherwise
test("[2209-c37c84] the screen's three sections in order, the activation's steps first and refused with its line, a button where the hub runs a step and a command with Copy otherwise", () => {
  const U = upgradeOf({ hop: HOP, activation: STOP, runs: { update: { to: '0.8.5', state: 'done', why: 'PR #7 left open', at: 'x' }, 'changelog:abc': { to: '0.8.4', state: 'done', why: null, at: 'x' } }, dir: '/srv/p' });
  assert.equal(U.title, '0.8.1 → 0.8.5');
  assert.deepEqual(U.you.map((s) => [s.id, s.state, s.button]), [['journal-tables', 'refused', true], ['activation:1', 'refused', false], ['update', 'done', true], ['changelog:abc', 'waiting', false]], "the activation's steps first; a run of another hop's target is not this one's");
  assert.match(U.you[0].why, /^the activation of 0\.8\.5 stopped at its step check: the journal's tables carry repo/);
  assert.equal(U.you[1].command, 'cd /srv/p && node rational-trains/lib/skills.mjs --sync', 'a command the hop lacks comes from the activation, in its folder');
  assert.deepEqual([U.system.map((s) => s.id), U.new.map((n) => n.id), U.more, U.changelog], [['activation'], ['n1'], 2, HOP.changelog]);

  const sections = ['<h3>What you need to do</h3>', '<h3>What the system does itself</h3>', "<h3>What's new</h3>"].map((h) => PAGE.indexOf(h));
  assert.ok(sections.every((i, k) => i > 0 && (k === 0 || i > sections[k - 1])), `the three sections, in this order: ${sections}`);
  const source = (name) => new RegExp(`const ${name} = (\\([^)]*\\) => [^\\n]+(?:\\n  [^\\n]+)*);\\n`).exec(PAGE)?.[1];
  const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const outLink = new Function('esc', `return ${source('outLink')}`)(esc);
  const upText = new Function('esc', 'outLink', 'systemIssue', `return ${source('upText')}`)(esc, outLink, (repo, n) => webOf(sourceRepo(repo)).issue(n));
  const stepHtml = new Function('esc', 'upText', 'STATE_SAID', 'UPGRADE', `return ${source('stepHtml')}`)(esc, upText, STATE_SAID, { read: null });
  const [tables, skills, , read] = U.you.map((s) => stepHtml(s, SYSTEM));
  assert.match(tables, /<button class="btn primary" data-step="journal-tables" type="button" title="Runs cd \/srv\/p &amp;&amp; bash rational-trains\/quality\/setup\.sh --tables">Run<\/button>/);
  assert.doesNotMatch(tables, /class="copy"/, 'a button, no command to copy');
  assert.match(skills, /<code>cd \/srv\/p &amp;&amp; node rational-trains\/lib\/skills\.mjs --sync<\/code><button class="copy" data-copy="cd \/srv\/p &amp;&amp; node rational-trains\/lib\/skills\.mjs --sync"/);
  assert.doesNotMatch(skills, /data-step/);
  assert.match(tables, /<span class="ustate">refused<\/span>/);
  assert.match(read, /<a href="https:\/\/github\.com\/example-owner\/example-system\/issues\/13"/, "a #N is the system's issue, never this repository's");
  assert.ok(/fetch\(`upgrade\.json/.test(PAGE), 'the page reads its own server\'s upgrade.json');
  assert.ok(/posted\(\(u, i\) => fetch\(u, i\), 'upgrade', \{ headers: \{ 'content-type': 'application\/json' \}, body: JSON\.stringify\(\{ id: b\.dataset\.step \}\) \}\)/.test(PAGE), 'the button posts its id alone');
});

// protects: [2209-5f370d] the screen and its header link only while a release is out, an activation waits or a part is behind
test('[2209-5f370d] the screen shows when a newer release is out, an activation waits or a part is behind, and is absent when all is current; the mark names what moves each part', () => {
  assert.equal(upgradeOf({ hop: CURRENT }), null, 'all current: nothing');
  assert.equal(upgradeOf({ hop: null, unread: 'gh: HTTP 503' }), null, 'unread, and nothing else waits: no screen, the view says why');
  assert.equal(upgradeOf({ hop: HOP })?.title, '0.8.1 → 0.8.5', 'a newer release is out');
  const waits = upgradeOf({ hop: CURRENT, activation: STOP });
  assert.deepEqual([waits.title, waits.you.map((s) => s.state)], ['0.8.5: its activation waits', ['refused', 'refused']], 'an activation waits');

  const C = components([R('copy', '0.8.5'), R('checkout', '0.8.1'), R('dispatcher', '0.8.1'), R('mcp', '0.8.1'), { ...R('plugin', null), why: 'its manifest is missing' }]);
  const parts = partsBehind(C.list);
  assert.equal(C.mark, '⚠ 4 behind');
  assert.deepEqual(parts.map(partLine), [
    `⚠ the checkout on 0.8.1: ${MOVES.checkout.text}`,
    `⚠ the dispatcher on 0.8.1: ${MOVES.dispatcher.text}`,
    `⚠ the mcp on 0.8.1: ${MOVES.mcp.text}`,
    '⚠ the plugin: not read (its manifest is missing)',
  ], 'each part the mark counts, with what moves it');
  const behind = upgradeOf({ hop: CURRENT, parts });
  assert.deepEqual([behind.title, behind.you.map((s) => s.id), behind.system.map((s) => s.id)], ['4 parts behind', ['part:checkout:0.8.1', 'part:mcp:0.8.1', 'part:plugin:-'], ['part:dispatcher:0.8.1']]);
  assert.equal(behind.you[0].command, null, 'no command without its folder');
  assert.ok(!upgradeOf({ hop: HOP, parts }).system.some((s) => s.id.startsWith('part:dispatcher')), "the hop's activation already says the dispatcher's move");
  const two = upgradeOf({ hop: CURRENT, parts: partsBehind(components([R('copy', '0.8.5'), R('mcp', '0.8.1'), R('mcp', '0.8.3')]).list) });
  assert.equal(new Set(two.you.map((s) => s.id)).size, 2, 'two sessions on two releases: two rows, each its own key');

  assert.ok(/UPGRADE\.parts\.length \? `<a class="upl" href="#upgrade" title="\$\{esc\(\[\.\.\.UPGRADE\.parts\.map\(partLine\), 'Open the upgrade screen'\]\.join\('\\n'\)\)\}">\$\{mark\}<\/a>` : mark/.test(PAGE), 'the N behind mark links to the screen, each part and its move on hover');
  assert.ok(/\$\{U \? ` · <a class="upl up" href="#upgrade"[^`]*>⬆ \$\{esc\(U\.title\)\}<\/a>` : ''\}/.test(PAGE), 'the header names the hop only while the screen has something to say');
  assert.ok(/upgrade: 'upgrade' \};\nconst PUBLIC = \{[^}]*upgrade: 'upgrade' \};/.test(PAGE), '#upgrade, the hash the update notice links to, opens the screen');
  assert.match(PAGE, /UPGRADE\.read = readAfter\(UPGRADE\.read, r\);/);
  assert.deepEqual(readAfter({ hop: HOP, unread: null, runs: { update: { state: 'running' } } }, { hop: null, unread: 'gh: HTTP 503', runs: {} }), { hop: HOP, unread: 'gh: HTTP 503', runs: {} }, 'a failed re-read keeps the last hop, never the last runs');
  assert.ok(/<a id="upNarrow" class="upl up" href="#upgrade" hidden><\/a>/.test(PAGE) && /\$\('#upNarrow'\)\.hidden = !U;/.test(PAGE) && /@media \(max-width:1280px\)\{#upNarrow:not\(\[hidden\]\)\{display:inline-flex/.test(PAGE), 'a narrow window, whose header hides the version line, keeps the link');
  assert.match(PAGE, /<div class="view" id="v-upgrade"><div class="card" id="upgrade"><\/div><\/div>/);
});

// protects: an update's line that lost the button, or took a move's words or its flag (unit)
test("[2857-90ab84] an update's own lines read as before beside a move's", () => {
  const own = 'rt upgrade --deployment shop';
  const said = (state, more = {}) => {
    const e = { state, stage: 'merge', since: 'x', from: '0.8.1', to: '0.8.5', by: 'person', waits: null, pr: null, why: null, command: null, note: null, log: '/log', tail: null, trial: null, session: null, move: null, ...more };
    const [{ next, command }] = linesOf({ run: { deployments: { shop: e } }, deployments: [] });
    return [next, command];
  };
  const waits = (who, what) => ({ for: who, what, train: null });
  assert.deepEqual(said('stopped'), ['The update was cut short here. Press the button to go on, or run:', own]);
  assert.deepEqual(said('failed', { command: own }), ['Press the update button to try again, or run:', own]);
  assert.deepEqual(said('failed', { command: 'git branch -D x' }), ['Run this first, then press the update button to go on:', 'git branch -D x']);
  assert.deepEqual(said('waiting', { waits: waits('owner', 'your merge of PR #7'), command: own }), ['Merge the pull request, then press the button to go on', null]);
  assert.deepEqual(said('waiting', { waits: waits('run', 'train #12'), command: own }), ['It goes on by itself once that has ended', null]);
  assert.deepEqual(said('waiting', { waits: waits('run', 'train #12'), command: own, by: 'hub' }), ['Press the button to go on once that has ended', null]);
  assert.deepEqual(said('waiting', { waits: waits('other', 'the tick'), command: own }), ['Then press the button to go on', null]);
  assert.deepEqual(said('waiting', { waits: waits('owner', 'PR #7 is closed'), command: 'git branch -D x' }), ['Do this first, then press the button to go on', 'git branch -D x']);
  for (const state of ['queued', 'running', 'updated']) assert.deepEqual(said(state), [null, null], state);
});
