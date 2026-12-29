// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { mover, SOFT } from './fixtures/pin-move.mjs';
import { git, R3 } from './fixtures/pinned-updates.mjs';
import { readPin } from '../../lib/pin.mjs';
import { MACHINE_NAMES } from '../../lib/settings.mjs';
import { moved, SHOWN } from '../../train/setup/rehearsal-pin.mjs';
import { rehearsalIo } from '../../train/setup/rehearsal.mjs';

const LINUX = { skip: process.platform !== 'linux' && 'the schedule is a crontab stand-in, and macOS installs a LaunchAgent' };

/** A product of `mover()` as the rung holds a repository of the check; `refuses`: GitHub takes no merge. */
function rehearsed({ refuses = false } = {}) {
  const p = mover({ conf: SOFT });
  /** @type {string[]} */
  const asked = [];
  const io = {
    run: (/** @type {string} */ file, /** @type {string[]} */ args, /** @type {any} */ o) => (asked.push(args.join(' ')), spawnSync(file, args, { cwd: o.cwd, env: o.env, encoding: 'utf8', timeout: 300_000 })),
    gh: (/** @type {string[]} */ args) => {
      asked.push(`gh ${args.join(' ')}`);
      if (refuses) throw Object.assign(new Error('Command failed'), { stderr: 'GraphQL: Base branch was modified (mergePullRequest)\n' });
      return execFileSync('gh', args, { env: p.env, encoding: 'utf8' });
    },
  };
  const repo = { name: 'example-product' };
  fs.symlinkSync(p.wt, path.join(p.base, `${MACHINE_NAMES.dispatcher}-${repo.name}`));
  const at = /** @type {any} */ ({ c: { io: { ...io, tool: rehearsalIo().tool }, scratch: p.base, state: { owner: 'example-owner' } }, repo, sys: { target: R3 }, dir: p.repo, env: p.env, home: p.home });
  return { p, asked, repo, at };
}

// protects: a rung green over a stand-in while the launcher's own command waits for a merge nobody makes, or leaves what the rung calls ❌ (end to end)
test('the rung drives the real rt upgrade to a pin and back, sees what it asks for, and does it again on a resume', LINUX, () => {
  const { p, asked, at } = rehearsed();
  for (const [move, words, pinned] of /** @type {const} */ ([['pin', 'upgrade --pin --deployment first --yes', R3], ['copy', 'upgrade --unpin --deployment first', undefined]])) {
    asked.length = 0;
    assert.equal(moved(at, move, 'first'), null, JSON.stringify(at.repo));
    assert.deepEqual(asked, [words, `gh pr merge ${move === 'pin' ? 1 : 2} --merge --repo example-owner/example-product`, words]);
    assert.equal(SHOWN[move].shown(at), null, 'what the real move leaves is what the rung asks for');
    assert.equal(moved(at, move, 'first'), null, 'a resume, with nothing to move');
    assert.equal(asked.filter((l) => l === words).length, 3);
    for (const dir of [p.repo, p.wt]) assert.deepEqual([readPin(dir)?.release, git(dir, 'rev-parse', 'HEAD')], [pinned, git(p.origin, 'rev-parse', 'main')], dir);
  }
});

// protects: a move that never ended called done, or its reason lost (integration)
test('a pull request that GitHub does not merge ends the move with GitHub\'s words, and nothing is run again', LINUX, () => {
  const { asked, repo, at } = rehearsed({ refuses: true });
  assert.equal(moved(at, 'pin', 'first'), 'PR #1 of the move is not merged: GraphQL: Base branch was modified (mergePullRequest)');
  assert.equal(asked.length, 2);
  assert.match(/** @type {any} */ (repo).lines['rt upgrade --pin --deployment first --yes'].join('\n'), /^first: waiting for your merge of PR #1 /m);
});
