// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { CHECK_EVERY_MS, copyOf, latestRelease, offerOf, offerStep, offerText } from '../../train/copy-offer.mjs';
import { config, filesOf, tick } from '../../train/dispatch.mjs';
import { formatRecord } from '../../ci/copy-integrity.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copy-offer-109-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const SOURCE = 'example-owner/example-system';
const ERA_SOURCE = 'example-owner/example-product';
const NOW = new Date('2026-11-02T09:00:00Z');
const DAY = (n) => new Date(NOW.getTime() + n * CHECK_EVERY_MS);
const CHANGELOG = ['# Changelog', '', '## 0.7.6 — 2026-11-02', '', 'Breaking:', '', '- **A setting renamed** (#3).', '', '- **A** (#4).', '- **B** (#5).', '', '## 0.7.5 — 2026-11-01', '', '- **C** (#2).', ''].join('\n');

let products = 0;
/** A product's checkout holding a copy at `version`, or none. */
const product = (version, { era = false } = {}) => {
  const root = path.join(dir, `product-${++products}`);
  fs.mkdirSync(path.join(root, 'rational-trains'), { recursive: true });
  if (version) fs.writeFileSync(path.join(root, 'rational-trains/VERSION'), `${version}\n`);
  if (version || era) fs.writeFileSync(path.join(root, 'rational-trains.copy'), formatRecord({ source: era ? ERA_SOURCE : SOURCE, commit: 'c0ffee0', files: new Map([['rational-trains/VERSION', 'a'.repeat(64)]]) }));
  return root;
};

/** GitHub as `gh api` answers it; `tags: null` is a source that cannot be read. */
const github = ({ tags = ['v0.7.5', 'v0.7.6'], changelog = CHANGELOG } = {}) => {
  const g = { calls: [] };
  g.gh = (args) => {
    g.calls.push(args.join(' '));
    const url = args.find((a) => a.startsWith('repos/'));
    if (url === `repos/${SOURCE}/git/matching-refs/tags/v`) {
      if (tags == null) throw new Error('gh api: HTTP 502\nmore');
      return tags.map((t) => `refs/tags/${t}\n`).join('');
    }
    if (url === `repos/${SOURCE}/contents/CHANGELOG.md?ref=v0.7.6` && changelog != null) return changelog;
    throw new Error(`gh api: HTTP 404 (${url})`);
  };
  return g;
};

const pushes = (ok = true) => {
  const sent = [];
  const notify = (m) => (sent.push(m), ok);
  return { sent, notify };
};

test('#109 the copy, the latest release and the proposal read', () => {
  assert.equal(copyOf(product(null)), null, 'no rational-trains.copy: no copy');
  assert.deepEqual(copyOf(product('0.7.5')), { state: 'copy', source: SOURCE, version: '0.7.5', commit: 'c0ffee0' });

  assert.equal(latestRelease(github({ tags: ['v0.9.0', 'v0.10.0', 'rt-v0.11.0', 'v0.12', 'v0.8.1'] }).gh, SOURCE), '0.10.0', 'by semver, release tags only');
  assert.equal(latestRelease(github({ tags: [] }).gh, SOURCE), null);

  const name = () => 'ACME';
  assert.deepEqual(offerOf({ root: product(null), gh: () => assert.fail('nothing read without a copy'), product: name }), { state: 'absent' });
  assert.deepEqual(offerOf({ root: product('0.7.6'), gh: github().gh, product: name }), { state: 'current', version: '0.7.6' });
  const behind = offerOf({ root: product('0.7.4'), gh: github().gh, product: name });
  assert.deepEqual(behind, { state: 'behind', product: 'ACME', before: '0.7.4', version: '0.7.6', changes: 4, breaking: 1 });
  assert.equal(offerText(behind), 'Rational Trains 0.7.6 is out; ACME is on 0.7.4: 4 changes, 1 breaking. Proposed for the next train: a copy refresh, node rational-trains/ci/copy-refresh.mjs --to v0.7.6');
  const uncounted = offerOf({ root: product('0.7.5'), gh: github({ changelog: null }).gh, product: name });
  assert.deepEqual([uncounted.changes, uncounted.breaking], [null, null], 'a CHANGELOG that cannot be read costs the counts, never the proposal');
  assert.match(offerText(uncounted), /ACME is on 0\.7\.5: its changes could not be read\. /);
});

test('#178 a copy from before the releases is offered from RT_SYSTEM_REPO, never its record\'s source; with none, one quiet line', () => {
  const g = github();
  const era = offerOf({ root: product(null, { era: true }), gh: g.gh, product: () => 'ACME', systemRepo: () => SOURCE });
  assert.deepEqual(era, { state: 'behind', product: 'ACME', before: '0.0.0', version: '0.7.6', changes: 4, breaking: 1, source: SOURCE });
  assert.ok(g.calls.every((c) => !c.includes(ERA_SOURCE)), g.calls.join('\n'));
  assert.equal(offerText(era), "Rational Trains 0.7.6 is out; ACME is on a copy from before the system's releases: 4 changes, 1 breaking. Proposed for the next train: a copy refresh, node rational-trains/ci/copy-refresh.mjs --to v0.7.6 --source example-owner/example-system");

  const state = path.join(dir, 'state-era', 'dispatch-state.json');
  const p = pushes();
  const was = process.env.RT_SYSTEM_REPO;
  process.env.RT_SYSTEM_REPO = 'none';
  let quiet;
  try {
    quiet = offerStep({ root: product(null, { era: true }), gh: () => assert.fail('nothing read'), notify: p.notify, state, now: NOW, dry: false, product: () => 'ACME' });
  } finally {
    if (was === undefined) delete process.env.RT_SYSTEM_REPO;
    else process.env.RT_SYSTEM_REPO = was;
  }
  assert.equal(quiet, "copy offer not read (a copy from before the system's releases: set RT_SYSTEM_REPO=<owner/name>)");
  assert.deepEqual([p.sent, JSON.parse(fs.readFileSync(state, 'utf8')).copyOffer], [[], { checkedAt: NOW.toISOString(), offered: null }]);
  const cli = spawnSync(process.execPath, [path.join(systemRoot(), 'train/copy-offer.mjs'), '--root', product(null, { era: true })], { encoding: 'utf8', env: { ...process.env, RT_SYSTEM_REPO: 'none' } });
  assert.deepEqual([cli.status, cli.stdout], [0, "copy offer: not read (a copy from before the system's releases: set RT_SYSTEM_REPO=<owner/name>)\n"]);
});

test('#182 a copy that has update.mjs is offered the one command, with the era source where it needs one', () => {
  const withUpdate = (root) => (fs.mkdirSync(path.join(root, 'rational-trains/train'), { recursive: true }), fs.writeFileSync(path.join(root, 'rational-trains/train/update.mjs'), ''), root);
  const behind = offerOf({ root: withUpdate(product('0.7.4')), gh: github().gh, product: () => 'ACME' });
  assert.equal(offerText(behind), 'Rational Trains 0.7.6 is out; ACME is on 0.7.4: 4 changes, 1 breaking. To update: node rational-trains/train/update.mjs --to v0.7.6');
  const era = offerOf({ root: withUpdate(product(null, { era: true })), gh: github().gh, product: () => 'ACME', systemRepo: () => SOURCE });
  assert.match(offerText(era), /To update: node rational-trains\/train\/update\.mjs --to v0\.7\.6 --source example-owner\/example-system$/);
});

test('#109 one push per new version, none for a product on it, none twice, at most one read a day', () => {
  const root = product('0.7.5');
  const state = path.join(dir, 'state-once', 'dispatch-state.json');
  const g = github();
  const p = pushes();
  const step = (now, over = {}) => offerStep({ root, gh: g.gh, notify: p.notify, state, now, dry: false, product: () => 'ACME', ...over });

  assert.equal(step(NOW), 'PROPOSED Rational Trains 0.7.6 to ACME (on 0.7.5): one push');
  assert.deepEqual(p.sent, ['Rational Trains 0.7.6 is out; ACME is on 0.7.5: 3 changes, 1 breaking. Proposed for the next train: a copy refresh, node rational-trains/ci/copy-refresh.mjs --to v0.7.6']);
  assert.deepEqual(JSON.parse(fs.readFileSync(state, 'utf8')).copyOffer, { checkedAt: NOW.toISOString(), offered: '0.7.6' });

  const reads = g.calls.length;
  assert.equal(step(new Date(NOW.getTime() + 20 * 60_000)), null);
  assert.equal(g.calls.length, reads, 'the next tick of the day reads nothing');
  assert.equal(step(DAY(1)), null, 'the next day: the version already proposed');
  assert.equal(p.sent.length, 1);

  fs.writeFileSync(path.join(root, 'rational-trains/VERSION'), '0.7.6\n');
  assert.equal(step(DAY(2)), null, 'refreshed: the product is on it');
  assert.equal(p.sent.length, 1);

  const next = github({ tags: ['v0.7.6', 'v0.7.7'] });
  assert.equal(step(DAY(3), { gh: next.gh }), 'PROPOSED Rational Trains 0.7.7 to ACME (on 0.7.6): one push', 'a newer version is proposed once more');
  assert.match(p.sent[1], /^Rational Trains 0\.7\.7 is out; ACME is on 0\.7\.6: its changes could not be read\./);
});

test('#109 a source that cannot be read is a quiet line, and a push no channel took is tried the next day', () => {
  const root = product('0.7.5');
  const state = path.join(dir, 'state-quiet', 'dispatch-state.json');
  const p = pushes(false);
  const step = (now, over = {}) => offerStep({ root, gh: github().gh, notify: p.notify, state, now, dry: false, product: () => 'ACME', ...over });

  assert.equal(step(NOW, { gh: github({ tags: null }).gh }), 'copy offer not read (gh api: HTTP 502)');
  assert.equal(p.sent.length, 0);
  assert.equal(step(DAY(0.5)), null, 'read once a day, a failed read included');

  assert.equal(step(DAY(1)), "copy offer of 0.7.6 reached no push channel; tomorrow's read tries again");
  assert.equal(JSON.parse(fs.readFileSync(state, 'utf8')).copyOffer.offered, null, 'not taken: not recorded as proposed');
  assert.equal(step(DAY(2), { notify: pushes(true).notify }), 'PROPOSED Rational Trains 0.7.6 to ACME (on 0.7.5): one push');

  const off = path.join(dir, 'state-off', 'dispatch-state.json');
  const offStep = (now) => offerStep({ root: product('0.7.5'), gh: github().gh, notify: () => null, state: off, now, dry: false, product: () => 'ACME' });
  assert.equal(offStep(NOW), 'copy offer of 0.7.6 not pushed: push is turned off');
  assert.equal(offStep(DAY(2)), null);

  fs.writeFileSync(path.join(root, 'rational-trains.copy'), 'not a record\n');
  assert.match(step(DAY(10)), /^copy offer not read \(rational-trains\.copy does not open with its source and commit lines\)$/);
  assert.equal(JSON.parse(fs.readFileSync(state, 'utf8')).copyOffer.offered, '0.7.6', 'a failed read forgets nothing proposed');
});

test('#109 a dry run writes nothing, and a product with no copy is never read', () => {
  const state = path.join(dir, 'state-dry', 'dispatch-state.json');
  const p = pushes();
  assert.equal(offerStep({ root: product('0.7.5'), gh: github().gh, notify: p.notify, state, now: NOW, dry: true, product: () => 'ACME' }), 'would propose Rational Trains 0.7.6 (the copy is on 0.7.5): one push');
  assert.deepEqual([p.sent, fs.existsSync(state)], [[], false]);
  assert.equal(offerStep({ root: product(null), gh: () => assert.fail('no copy, no read'), notify: p.notify, state, now: NOW, dry: false }), null);
  assert.equal(fs.existsSync(state), false, 'the system itself, or a product beside it: nothing written either');
});

test("#109 the dispatcher's tick proposes it last, and a tick never fails on it", () => {
  const home = fs.mkdtempSync(path.join(dir, 'home-'));
  const root = product('0.7.5');
  const c = config({ HOME: home, DISPATCH_CHECKOUT: '/repo/primary', DISPATCH_SOURCE: root, DISPATCH_SIGNAL: 'SIGNAL', DISPATCH_GH: 'GH', DISPATCH_TMUX: 'TMUX', DISPATCH_CRONTAB: 'CRONTAB' });
  let tags = ['v0.7.6'];
  const run = (cmd, args) => {
    const r = (status, stdout = '', stderr = '') => ({ status, stdout, stderr, error: null });
    if (cmd === 'SIGNAL') return r(5, 'idle: no ready train\n');
    if (cmd === 'TMUX') return r(1, '', 'no server running\n');
    if (cmd === 'GH' && args.includes(`repos/${SOURCE}/git/matching-refs/tags/v`)) return tags ? r(0, tags.map((t) => `refs/tags/${t}\n`).join('')) : r(1, '', 'HTTP 502\n');
    if (cmd === 'GH') return r(0, CHANGELOG);
    throw new Error(`unexpected call: ${cmd} ${args.join(' ')}`);
  };
  const p = pushes();
  const line = tick({ c, run, notify: p.notify, sleep: () => {}, now: NOW, repo: () => null });
  assert.match(line, /\| idle: no ready train \| (?:.*; )?PROPOSED Rational Trains 0\.7\.6 to [^ ]+ \(on 0\.7\.5\): one push$/);
  assert.equal(p.sent.length, 1);
  assert.equal(JSON.parse(fs.readFileSync(filesOf(c).state, 'utf8')).copyOffer.offered, '0.7.6');

  tags = null;
  const quiet = tick({ c, run, notify: p.notify, sleep: () => {}, now: DAY(1), repo: () => null });
  assert.match(quiet, /\| copy offer not read \(gh api --paginate: HTTP 502\)$/, 'one quiet line, the tick done');
  assert.equal(p.sent.length, 1);
});

test('#109 the command the skills run says the proposal in one line', () => {
  const tool = path.join(systemRoot(), 'train/copy-offer.mjs');
  const none = spawnSync(process.execPath, [tool, '--root', product(null)], { encoding: 'utf8' });
  assert.deepEqual([none.status, none.stdout], [0, 'copy offer: none (no rational-trains.pin and no rational-trains.copy: the system is not a copy here)\n']);
  assert.equal(spawnSync(process.execPath, [tool, '--bad'], { encoding: 'utf8' }).status, 2);
  for (const skill of ['train-depot', 'train-groom']) assert.match(fs.readFileSync(path.join(systemRoot(), 'skills', skill, 'SKILL.md'), 'utf8'), /node rational-trains\/train\/copy-offer\.mjs/, `${skill} runs it`);
});

const WHY = "❌ the journal's tables carry repo: not yet on 1 of 36 tables: bash rational-trains/quality/setup.sh --tables (anyone may run it); ❌ the views key by repository: not yet on 2 of 64 views: bash rational-trains/quality/setup.sh --views, before this deployment's first write";
const failedAt = (why = WHY, version = '0.7.6') => ({ version: '0.7.5', sha: 'a'.repeat(40), failed: { version, sha: 'b'.repeat(40), step: 'check', why, at: NOW.toISOString() } });
const HOP = { from: '0.7.5', to: '0.7.6', current: false, you: [{ id: 'journal-views', text: "Lay the journal's new and changed views (BigQuery), after its tables", command: 'bash rational-trains/quality/setup.sh --views', button: true }, { id: 'changelog:x', text: 'Rename the setting by hand', command: null, button: false }] };
const SCREEN = 'http://127.0.0.1:7777/d/first/#upgrade';
const NOTICE = [
  'Rational Trains 0.7.6: its activation failed at its step check; the release before it stays installed, and each tick tries again.',
  "❌ the journal's tables carry repo: not yet on 1 of 36 tables: bash rational-trains/quality/setup.sh --tables (anyone may run it)",
  "❌ the views key by repository: not yet on 2 of 64 views: bash rational-trains/quality/setup.sh --views, before this deployment's first write",
  'Run:',
  'bash rational-trains/quality/setup.sh --tables',
  'bash rational-trains/quality/setup.sh --views',
  'Then the rest of the upgrade 0.7.5 → 0.7.6:',
  '- Rename the setting by hand',
  `The upgrade screen: ${SCREEN}`,
].join('\n');

// protects: #2210 a failed activation's notice: the reason whole, its commands, then the hop's other steps and the upgrade screen, once per incident
test('#2210 a failed activation is told once per incident, its reason and commands before the rest of the hop, on the system itself and on a copy already at the target', () => {
  const asked = [];
  const hop = (ask) => (asked.push(ask), HOP);
  const told = (root, state, over = {}) => {
    const p = pushes();
    const sent = [];
    const line = offerStep({ root, gh: github().gh, notify: (m, about) => (sent.push([m, about]), p.notify(m)), state, now: NOW, dry: false, product: () => 'ACME', activation: failedAt(), hop, screen: SCREEN, ...over });
    return { line, sent };
  };
  const own = path.join(dir, 'state-own', 'dispatch-state.json');
  const first = told(product(null), own);
  assert.deepEqual([first.line, first.sent], ['TOLD the failed activation of 0.7.6: one push', [[NOTICE, { kind: 'activation', severity: 'action' }]]], "the system's own deployment, which has no copy to offer");
  assert.deepEqual(asked, [{ from: '0.7.5', to: '0.7.6' }], 'the hop from the release still installed to the one that failed');
  assert.deepEqual(told(product(null), own).sent, [], 'the same failure the next tick: told once');

  const changed = told(product(null), own, { activation: failedAt(`${WHY.split('; ')[1]}`) });
  assert.equal(changed.sent.length, 1, 'another reason is another incident');
  assert.equal(told(product(null), own, { activation: { version: '0.7.6', sha: 'b'.repeat(40) } }).line, null, 'a success says nothing');
  assert.equal(JSON.parse(fs.readFileSync(own, 'utf8')).activationNotice, null, 'and forgets the incident');
  assert.equal(told(product(null), own).sent.length, 1, 'so the same failure after a success is told again');

  const copy = path.join(dir, 'state-copy', 'dispatch-state.json');
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  fs.writeFileSync(copy, JSON.stringify({ copyOffer: { checkedAt: NOW.toISOString(), offered: '0.7.6' } }));
  const atTarget = told(product('0.7.6'), copy);
  assert.deepEqual([atTarget.line, atTarget.sent.length], ['TOLD the failed activation of 0.7.6: one push', 1], 'a copy already at the target, its release offered before');

  const unread = told(product(null), path.join(dir, 'state-unread', 'dispatch-state.json'), { hop: () => { throw new Error('v0.7.6 is no release example-owner/example-system published\nmore'); }, screen: null });
  assert.deepEqual(unread.sent[0][0].split('\n').slice(-2), ['The rest of the upgrade could not be read: v0.7.6 is no release example-owner/example-system published', 'The upgrade screen is in the Factory Center, whose hub does not answer here.']);
  const nothing = told(product(null), path.join(dir, 'state-nothing', 'dispatch-state.json'), { hop: () => ({ ...HOP, you: HOP.you.slice(0, 1) }) });
  assert.ok(nothing.sent[0][0].includes('\nNothing else of the upgrade 0.7.5 → 0.7.6 waits on you.\n'), 'a hop step the reason already names is not said twice');

  const quiet = told(product(null), path.join(dir, 'state-nochannel', 'dispatch-state.json'), { notify: () => false });
  assert.equal(quiet.line, 'the failed activation of 0.7.6 reached no push channel; the next tick tries again');
  assert.equal(offerStep({ root: product(null), gh: github().gh, notify: () => assert.fail('a dry run pushes nothing'), state: path.join(dir, 'state-dry-2210', 'dispatch-state.json'), now: NOW, dry: true, activation: failedAt() }), 'would tell the failed activation of 0.7.6: one push');
});

// protects: #2210 the tick reads the deployment's activation.json and tells it beside the offer
test("#2210 the dispatcher's tick reads its state folder's activation.json and tells the failure, the release offer going on beside it", () => {
  const home = fs.mkdtempSync(path.join(dir, 'home-2210-'));
  const root = product('0.7.5');
  const c = config({ HOME: home, DISPATCH_CHECKOUT: '/repo/primary', DISPATCH_SOURCE: root, DISPATCH_SIGNAL: 'SIGNAL', DISPATCH_GH: 'GH', DISPATCH_TMUX: 'TMUX', DISPATCH_CRONTAB: 'CRONTAB' });
  fs.mkdirSync(c.stateDir, { recursive: true });
  fs.writeFileSync(path.join(c.stateDir, 'activation.json'), JSON.stringify(failedAt()));
  const run = (cmd, args) => {
    const r = (status, stdout = '', stderr = '') => ({ status, stdout, stderr, error: null });
    if (cmd === 'SIGNAL') return r(5, 'idle: no ready train\n');
    if (cmd === 'TMUX') return r(1, '', 'no server running\n');
    if (cmd === 'GH' && args.includes(`repos/${SOURCE}/git/matching-refs/tags/v`)) return r(0, 'refs/tags/v0.7.5\nrefs/tags/v0.7.6\n');
    if (cmd === 'GH') return r(0, CHANGELOG);
    throw new Error(`unexpected call: ${cmd} ${args.join(' ')}`);
  };
  const p = pushes();
  const line = tick({ c, run, notify: p.notify, sleep: () => {}, now: NOW, repo: () => null });
  assert.match(line, /TOLD the failed activation of 0\.7\.6: one push; PROPOSED Rational Trains 0\.7\.6 to [^ ]+ \(on 0\.7\.5\): one push$/);
  assert.ok(p.sent[0].endsWith('\nRun:\nbash rational-trains/quality/setup.sh --tables\nbash rational-trains/quality/setup.sh --views\nNothing else of the upgrade 0.7.5 → 0.7.6 waits on you.\nThe upgrade screen is in the Factory Center, whose hub does not answer here.'), p.sent[0]);
  assert.doesNotMatch(p.sent[0], /Update the copy|update\.mjs/, 'the release that failed is main\'s: the copy\'s update is merged already');
});

// protects: #2210 the health check's own hold lets the activation run, so its failure is told under the hold, the offer and the starts still held
test("#2210 under the health check's hold the tick tells a failed activation and does nothing else; an owner's pause tells nothing", () => {
  const home = fs.mkdtempSync(path.join(dir, 'home-hold-2210-'));
  const c = config({ HOME: home, DISPATCH_CHECKOUT: '/repo/primary', DISPATCH_SOURCE: product('0.7.5'), DISPATCH_SIGNAL: 'SIGNAL', DISPATCH_GH: 'GH', DISPATCH_TMUX: 'TMUX', DISPATCH_CRONTAB: 'CRONTAB' });
  fs.mkdirSync(c.stateDir, { recursive: true });
  fs.writeFileSync(path.join(c.stateDir, 'activation.json'), JSON.stringify(failedAt()));
  const run = (cmd, args) => {
    if (cmd === 'GH' && args.includes(`repos/${SOURCE}/git/matching-refs/tags/v`)) return { status: 0, stdout: 'refs/tags/v0.7.5\nrefs/tags/v0.7.6\n', stderr: '', error: null };
    if (cmd === 'GH') return { status: 0, stdout: CHANGELOG, stderr: '', error: null };
    throw new Error(`nothing else runs under a pause: ${cmd} ${args.join(' ')}`);
  };
  const pause = (owner) => fs.writeFileSync(filesOf(c).paused, JSON.stringify({ owner, token: 't1', at: NOW.toISOString(), reason: `${owner}: held` }));
  pause('person');
  const p = pushes();
  assert.match(tick({ c, run, notify: p.notify, sleep: () => {}, now: NOW, repo: () => null }), /\| paused since [^|]+\(person: held\): nothing done$/);
  assert.equal(p.sent.length, 0, "an owner's pause stops the notice too");
  pause('health');
  assert.match(tick({ c, run, notify: p.notify, sleep: () => {}, now: NOW, repo: () => null }), /: nothing done; TOLD the failed activation of 0\.7\.6: one push$/);
  assert.deepEqual([p.sent.length, JSON.parse(fs.readFileSync(filesOf(c).state, 'utf8')).copyOffer], [1, undefined], 'the failure alone: no release offer under the hold');
});
