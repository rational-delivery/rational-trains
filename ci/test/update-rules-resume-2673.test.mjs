import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { chosenHost } from '../../lib/code-host/hosts.mjs';
import { factoryRules } from '../../train/setup/claude-settings.mjs';
import { CLAUDE_SETTINGS } from '../../lib/plugin-settings.mjs';
import { newOutcome, startRefused } from '../../train/update-run.mjs';
import { runCommand } from '../../train/update-trial.mjs';
import { OWN_PR } from './fixtures/gh-answers.mjs';

const TOP = fs.mkdtempSync(path.join(os.tmpdir(), 'update-rules-2673-'));
after(() => fs.rmSync(TOP, { recursive: true, force: true }));
for (const k of ['GIT_AUTHOR', 'GIT_COMMITTER']) Object.assign(process.env, { [`${k}_NAME`]: 't', [`${k}_EMAIL`]: 't@t' });

const REPO = 'example-owner/example-product';
const BRANCH = 'rational-trains/v0.8.3-allow';
const CONF = 'rational-trains.product.conf';
const sh = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const settings = (allow) => `${JSON.stringify({ permissions: { allow } }, null, 2)}\n`;

/** A product under none whose last update, to 0.8.4, added the factory's allow rules, with its origin and its forge. */
function product() {
  const at = fs.mkdtempSync(path.join(TOP, 'p-'));
  const [origin, base] = [path.join(at, 'origin.git'), path.join(at, 'product')];
  sh(at, 'init', '-q', '--bare', '-b', 'main', origin);
  sh(at, 'clone', '-q', origin, base);
  const commit = (message, files) => {
    for (const [file, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(base, file)), { recursive: true });
      fs.writeFileSync(path.join(base, file), text);
    }
    sh(base, 'add', '-A');
    sh(base, 'commit', '-qm', message);
    sh(base, 'push', '-q', 'origin', 'HEAD:main');
  };
  commit('0.8.3', { [CONF]: 'RT_COPY_UPDATE_RELEASE=none\n', [CLAUDE_SETTINGS]: settings(['Bash(ls)']), 'rational-trains/VERSION': '0.8.3\n' });
  commit('the update to 0.8.4', { [CLAUDE_SETTINGS]: settings(['Bash(ls)', ...factoryRules()]), 'rational-trains/VERSION': '0.8.4\n' });
  const g = { opened: 0, state: 'NONE', queued: 0 };
  const gh = (args) => {
    if (args[1] === 'create') return ((g.opened += 1), (g.state = 'OPEN'), `https://github.com/${REPO}/pull/7\n`);
    if (args.includes('number,state,url,headRefOid') || args.includes(OWN_PR)) return JSON.stringify({ number: 7, state: g.state, url: `https://github.com/${REPO}/pull/7`, headRefOid: sh(origin, 'rev-parse', BRANCH) });
    return `${g.state}\n`;
  };
  return { base, origin, commit, g, gh, trial: path.join(at, 'rational-trains-update-product') };
}

/** What comes before a rollback's trial, with nobody at the terminal. @param {ReturnType<typeof product>} p @param {(at: { heldTo: string }) => { status: number }} [queue] */
async function before(p, queue = () => ((p.g.state = 'MERGED'), { status: 0 })) {
  const u = {
    o: { unattended: true }, root: p.base, base: p.base, repo: REPO, host: chosenHost(), deployment: null, env: process.env, pinned: `GH_REPO=${REPO}`, run: runCommand, gh: p.gh, log: () => {},
    git: (cwd, args) => runCommand('git', ['-C', cwd, ...args]), ask: () => assert.fail('--unattended asked a question'), queue: (at) => ((p.g.queued += 1), queue(at)),
    runtime: { ok: true, line: 'runtime: ok' }, stand: { from: '0.8.4', to: '0.8.3', down: true }, s: { did: [], left: [] }, out: newOutcome(), t: null, kept: null, withheld: '',
  };
  const code = await startRefused(/** @type {any} */ (u), 'again');
  return { code, out: u.out, did: u.s.did.at(-1), text: [...u.s.did, ...u.s.left].join('\n') };
}

// protects: a rollback stuck behind its own rules pull request, or that request merged unpermitted, closed by a person or moved on (integration)
test("[2673-9f4c5c] a rollback run again takes up its own rules pull request: left while the merge is withheld, closed or moved on, released once it is allowed", async () => {
  const p = product();
  const queueLine = `cd ${p.trial} && GH_REPO=${REPO} node rational-trains/train/release-queue.mjs --pr 7`;
  for (const run of ['the first run', 'the next one']) {
    const r = await before(p);
    assert.deepEqual([r.code, r.out.state, r.out.stage, r.out.pr, r.out.command, p.g.opened, p.g.queued], [0, 'waiting', 'merge', 7, queueLine, 1, 0], `${run}: ${r.text}`);
    assert.match(r.out.why, /withheld with nobody at the terminal, by origin\/main's .*no owner decision recorded\)$/);
  }

  p.g.state = 'CLOSED';
  const closed = await before(p);
  assert.deepEqual([closed.code, closed.out.state, p.g.opened, p.g.queued, fs.existsSync(p.trial)], [2, 'waiting', 1, 0, true], closed.text);
  assert.match(closed.out.why, /^PR #7 .* of an earlier run: closed by a person, not merged: it is left closed, so the rollback waits$/);
  assert.ok(closed.out.command.endsWith(` && git -C ${p.base} push origin --delete ${BRANCH}`), closed.out.command);
  p.g.state = 'OPEN';

  p.commit("the owner's choice", { [CONF]: 'RT_COPY_UPDATE_RELEASE=none\nRT_AUTOPILOT_DECIDED=full 2026-12-01\n' });
  const last = sh(p.trial, 'rev-parse', 'HEAD');
  sh(p.trial, 'commit', '-q', '--allow-empty', '-m', 'a fix by hand');
  const moved = await before(p);
  assert.deepEqual([moved.code, moved.out.state, moved.out.command, p.g.queued], [2, 'waiting', queueLine, 0], moved.text);
  assert.match(moved.out.why, /left as it is: its branch moved on from /);
  sh(p.trial, 'reset', '-q', '--hard', last);

  const own = () => (sh(p.trial, 'commit', '-q', '--allow-empty', '-m', 'chore: release through the queue (#614)'), { status: 1 });
  const stopped = await before(p, own);
  assert.deepEqual([stopped.code, stopped.out.state, p.g.queued], [1, 'failed', 1], stopped.text);

  const takenBack = await before(p, ({ heldTo }) => (fs.writeFileSync(heldTo, 'RT_AUTOPILOT=soft (its reason)'), { status: 3 }));
  assert.deepEqual([takenBack.code, takenBack.out.state, takenBack.out.stage, takenBack.out.command, fs.existsSync(p.trial)], [0, 'waiting', 'merge', queueLine, true], takenBack.text);
  assert.match(takenBack.out.why, /left open, not released, so the rollback waits: the merge is withheld with nobody at the terminal, by origin\/main's RT_AUTOPILOT=soft \(its reason\)$/);

  const r = await before(p);
  assert.deepEqual([r.code, p.g.opened, p.g.queued, fs.existsSync(p.trial)], [null, 1, 3, false], r.text);
  assert.match(r.did, /^PR #7: .* released through the queue ahead of the rollback$/);
});

// protects: a rules pull request that can never be opened again once dropped as printed, its old branch on origin refusing the push (integration)
test('#2703 after the printed commands for a closed rules pull request, the rollback pushes and opens its own', async () => {
  const p = product();
  await before(p);
  p.g.state = 'CLOSED';
  const { out } = await before(p);
  // Its commit made within the same second would else be the old one again, which any push takes.
  p.commit('main moves on', { 'notes.md': 'more\n' });
  execFileSync('sh', ['-c', out.command], { stdio: 'ignore' });
  const r = await before(p);
  assert.deepEqual([r.code, r.out.state, p.g.opened, p.g.state], [0, 'waiting', 2, 'OPEN'], r.text);
});

// protects: a person's file gone with the folder of a merged rules pull request, unsaid (integration)
test("#2703 a merged rules pull request leaves a folder that holds a person's file, and the rollback waits for it", async () => {
  for (const byQueue of [false, true]) {
    const p = product();
    await before(p);
    const notes = path.join(p.trial, 'notes.txt');
    const write = () => fs.writeFileSync(notes, 'mine\n');
    if (byQueue) p.commit("the owner's choice", { [CONF]: 'RT_COPY_UPDATE_RELEASE=none\nRT_AUTOPILOT_DECIDED=full 2026-12-01\n' });
    else (write(), (p.g.state = 'MERGED'));
    const kept = await before(p, () => (write(), (p.g.state = 'MERGED'), { status: 0 }));
    assert.deepEqual([kept.code, kept.out.state, kept.out.pr, p.g.queued, fs.existsSync(notes)], [2, 'waiting', 7, byQueue ? 1 : 0, true], kept.text);
    assert.match(kept.text, / its trial is kept, since \S+ holds changes nobody committed, so the rollback waits$/m);
    const command = /, then remove it: (.*)$/m.exec(kept.text)?.[1] ?? assert.fail(kept.text);
    fs.rmSync(notes);
    assert.equal((await before(p)).code, null, 'the file kept elsewhere, the folder goes');
    assert.ok(command.includes(`worktree remove --force ${p.trial}`), command);
  }
});

// protects: a rollback refused by the folder of its own rules pull request once a person merged that by hand (integration)
test('[2673-371b74] a rules pull request merged by hand lets the rollback go on, its folder gone', async () => {
  const p = product();
  await before(p);
  p.g.state = 'MERGED';
  const r = await before(p);
  assert.deepEqual([r.code, r.did, p.g.queued, p.g.opened, fs.existsSync(p.trial)], [null, "PR #7 of an earlier run: the factory's allow rules the update to 0.8.4 added taken out, merged since", 0, 1, false], r.text);
});
