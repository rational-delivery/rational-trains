import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { candidate, dir, FACTORY, git, names, OWNER, published, stateOf, world } from '../../ci/test/fixtures/rehearsal-world.mjs';
import { releaseCheck } from './rehearsal-release-helpers.mjs';

/** The candidate one commit later, as the next release PR's head is. */
const nextCandidate = () => {
  const at = fs.mkdtempSync(path.join(dir, 'next-'));
  git(dir, 'clone', '-q', candidate().candidate, at);
  git(at, 'commit', '-q', '--allow-empty', '-m', 'the next release');
  return at;
};
const created = (/** @type {ReturnType<typeof world>} */ w) => w.calls().filter((l) => l.startsWith('gh repo create')).length;

// protects: [2334-5fea45] [2334-74e44b] #1247 L2 a check left owing deletions, or under way, is never resumed for another candidate: refused under way; owing, a fresh rehearsal of the new candidate carries its debts until GitHub finds them no more
test('[2334-5fea45] --release-check for another candidate never resumes the last check: refused while it runs, rehearsed afresh with what it owed still owed', async () => {
  const next = nextCandidate();
  const nextCheck = ['--release-check', '--from', next, '--source', FACTORY, '--walk', 'v0.1.0,v0.2.0'];
  const v = world();
  published(v);
  v.set({ installFails: true });
  assert.equal((await v.run(releaseCheck())).code, 1);
  const busy = await v.run(nextCheck);
  assert.equal(busy.code, 2, busy.text);
  assert.match(busy.text, /^rehearsal: the release check in \S+ cannot go on for this candidate: the candidate is another commit, [0-9a-f]{12}, and its notes did not move since [0-9a-f]{12}\nrehearsal: refused, nothing done: the release check in \S+ was made for another candidate \(v0\.3\.0 at [0-9a-f]{12}\) and is under way: --delete it first, or give another --scratch; then --release-check again$/);

  const w = world();
  published(w);
  w.set({ refuseDelete: true });
  const first = await w.run(releaseCheck());
  assert.equal(first.code, 4, first.text);
  assert.equal(stateOf(w).system.commit, git(candidate().candidate, 'rev-parse', 'HEAD'));
  const old = names(4);
  const before = created(w);
  const fresh = await w.run([...nextCheck, '--train', '2334']);
  assert.equal(fresh.code, 4, fresh.text);
  assert.match(fresh.text, new RegExp(`^⏳ left from the earlier check, still for the owner to delete: ${old.map((n) => `${OWNER}/${n}`).join(', ')}$`, 'm'));
  assert.equal(created(w), before + 4, 'a fresh rehearsal made');
  const own = names(8).slice(4);
  for (const name of own.slice(0, 2)) for (const rung of ['update', 'health', 'rollback']) assert.match(fresh.text, new RegExp(`^✅ ${name} ${rung}: `, 'm'), `${name} ${rung}`);
  assert.equal(stateOf(w).system.commit, git(next, 'rev-parse', 'HEAD'));
  const all = [...own, ...old].map((n) => `  gh repo delete ${OWNER}/${n} --yes`).join('\n');
  assert.ok(fresh.text.includes(`every other rung is ✅), then --release-check again, which reads them gone:\n  gh auth refresh -s delete_repo\n${all}`), fresh.text);
  const titles = w.steps.map((s) => s.title).join('\n');
  for (const name of [...own, ...old]) assert.ok(titles.includes(name), `${name} in a manual step`);

  for (const name of old) fs.rmSync(path.join(w.hub, OWNER, `${name}.git`), { recursive: true });
  const again = await w.run(nextCheck);
  assert.equal(again.code, 4, again.text);
  for (const name of old) assert.match(again.text, new RegExp(`^✅ ${OWNER}/${name} is gone from GitHub, deleted by its owner$`, 'm'));
  assert.equal(stateOf(w).left, undefined);
  assert.ok(old.every((name) => !again.text.includes(`gh repo delete ${OWNER}/${name} `)), again.text);
  assert.equal(created(w), before + 4, 'the same check, resumed');
});

// protects: [2334-5fea45] #1247 L3 a --delete that drops a check's releases from its state leaves no state a later check resumes to exit 0: a fresh rehearsal that owes the repository still standing
test('[2334-5fea45] --release-check after a --delete that kept one owed repository: a fresh rehearsal, which owes it while it stands', async () => {
  const w = world();
  published(w);
  const [one] = names(1);
  w.set({ refuseDelete: [one] });
  const r = await w.run(releaseCheck());
  assert.equal(r.code, 4, r.text);
  assert.ok(stateOf(w).system.deleted);
  w.type([one]);
  const kept = await w.run(['--delete', '--owner', OWNER]);
  assert.equal(kept.code, 1, kept.text);
  assert.deepEqual([stateOf(w).repos.map((/** @type {any} */ x) => x.name), stateOf(w).system], [[one], undefined]);
  const before = created(w);
  const fresh = await w.run(releaseCheck());
  assert.equal(fresh.code, 4, fresh.text);
  assert.equal(created(w), before + 4, 'a fresh rehearsal made');
  for (const rung of ['update', 'health', 'rollback']) assert.match(fresh.text, new RegExp(`^✅ ${names(5)[4]} ${rung}: `, 'm'), rung);
  assert.deepEqual(stateOf(w).left, [{ owner: OWNER, name: one }]);

  fs.rmSync(path.join(w.hub, OWNER, `${one}.git`), { recursive: true });
  const again = await w.run(releaseCheck());
  assert.equal(again.code, 0, again.text);
  assert.equal(created(w), before + 4, 'the same check, resumed');
});

// protects: [1813-ef0dfe] N+1 is built from the candidate's commit alone: its checkout's uncommitted work is said, kept in the report, and never in the release
test("[1813-ef0dfe] a candidate with uncommitted work: the rehearsal says N+1 leaves it out", async () => {
  const w = world();
  published(w);
  const dirty = fs.mkdtempSync(path.join(dir, 'dirty-'));
  git(dir, 'clone', '-q', candidate().candidate, dirty);
  fs.appendFileSync(path.join(dirty, 'CHANGELOG.md'), '- mine, not committed\n');
  fs.writeFileSync(path.join(dirty, 'notes.txt'), 'mine\n');
  const r = await w.run(['--create', '--owner', OWNER, '--count', '1', '--initial', 'v0.2.0', '--target', 'v0.3.0', '--from', dirty, '--source', FACTORY]);
  assert.equal(r.code, 0, r.text);
  const said = /^⚠️ (N\+1 leaves out the 2 uncommitted change\(s\) in the candidate's checkout: it is built from its commit ([0-9a-f]{7,}) alone)$/m.exec(r.text);
  assert.ok(said && git(dirty, 'rev-parse', 'HEAD').startsWith(said[2]), r.text);
  assert.ok(w.report().includes(`the candidate's (${said[1]}).`), w.report());
  assert.doesNotMatch(git(stateOf(w).system.dir, 'show', 'v0.3.0:CHANGELOG.md'), /mine, not committed/);
  const clean = world();
  published(clean);
  const r2 = await clean.run(['--create', '--owner', OWNER, '--count', '1', '--initial', 'v0.2.0', '--target', 'v0.3.0', '--from', candidate().candidate, '--source', FACTORY]);
  assert.equal(r2.code, 0, r2.text);
  assert.doesNotMatch(r2.text, /uncommitted/);
});
