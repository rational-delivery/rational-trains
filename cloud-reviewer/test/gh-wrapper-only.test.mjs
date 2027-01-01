import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { systemRoot } from '../../lib/system-root.mjs';

const SYSTEM = systemRoot();
const DIRS = ['train', 'quality', 'cloud-reviewer/lib'];

const BARE = [/\b(?:execFileSync|execFile|execSync|exec|spawnSync|spawn)\(\s*['"`]gh\b/, /\b(?:realSh|sh)\(\s*['"`]gh['"`]/, /\brun\(\s*c\.gh\b/];

/**
 * The hits that are not bare calls; an entry whose `holds` text is gone from its file fails.
 * @type {{ file: string, allows: RegExp | null, holds: string, reason: string }[]}
 */
const ALLOWED = [
  { file: 'train/release-queue.mjs', allows: null, holds: 'queueExec(exec, sleep)(cmd, args', reason: "its `sh` is liveSh, which hands every gh call to ghRun (gh-bounded.mjs's queueExec)" },
  { file: 'train/train-release.mjs', allows: null, holds: 'queueExec(execFileSync, sleepSync)(cmd, args', reason: "its `sh`, which the ports call gh through, hands every gh call to ghRun (gh-bounded.mjs's queueExec)" },
  { file: 'train/touches.mjs', allows: null, holds: 'queueExec(', reason: "its `sh`, which the ports call gh through, hands every gh call to ghRun (gh-bounded.mjs's queueExec)" },
  { file: 'train/watchdog.mjs', allows: /execFileSync\('gh', \['issue', 'comment', String\(train\), '--repo', repo,/, holds: 'It imports nothing from the repo', reason: 'the timer runs an installed copy of it that imports nothing from the repo (no checkout can break it), and its push is the second channel' },
  { file: 'train/car-identity.mjs', allows: null, holds: 'spawnSync(command[0], command.slice(1)', reason: "a person's own gh command, run under the car's token with inherited output: a pass-through, not a call of ours" },
];

/**
 * The bare gh calls in the .mjs and .ts files under `root`'s train/ and quality/, at any depth, each as `file:line: text`.
 * @param {string} root
 */
function bareCalls(root) {
  const hits = [];
  for (const dir of DIRS) {
    for (const name of fs.readdirSync(path.join(root, dir), { recursive: true }).filter((f) => /\.(?:mjs|m?ts)$/.test(f)).sort()) {
      const file = `${dir}/${name.split(path.sep).join('/')}`;
      const allowed = ALLOWED.filter((a) => a.file === file && a.allows);
      fs.readFileSync(path.join(root, file), 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (BARE.some((p) => p.test(line)) && !allowed.some((a) => a.allows.test(line))) hits.push(`${file}:${i + 1}: ${line.trim().slice(0, 120)}`);
        });
    }
  }
  return hits;
}

test('#1736: no train, quality or reviewer-lib tool calls gh except through the wrapper', () => {
  assert.deepEqual(bareCalls(SYSTEM), []);
  for (const a of ALLOWED) {
    assert.ok(a.reason.length > 20, `${a.file}: an allowlist entry carries its reason`);
    assert.ok(fs.readFileSync(path.join(SYSTEM, a.file), 'utf8').includes(a.holds), `${a.file}: the allowlist's reason no longer holds (no "${a.holds}")`);
  }
});

test('#1736: a planted bare gh call is named, on a copy of the tree', () => {
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-wrapper-only-'));
  try {
    for (const dir of DIRS) fs.cpSync(path.join(SYSTEM, dir), path.join(copy, dir), { recursive: true, filter: (src) => !src.includes('node_modules') });
    assert.deepEqual(bareCalls(copy), []);
    const planted = [
      ['train/watchdog.mjs', "execFileSync('gh', ['issue', 'view', '1']);"],
      ['train/touches.mjs', "spawnSync('gh', ['pr', 'list']);"],
      ['train/dispatch.mjs', "run(c.gh, ['issue', 'view', '1'], { timeout: 1 });"],
      ['quality/board.mjs', "realSh('gh', ['issue', 'comment', '1']);"],
      ['quality/sync.mjs', 'spawn("gh", ["api", "x"]);'],
      ['train/watch/train-closeout.mjs', "execFileSync('gh', ['issue', 'list']);"],
      ['cloud-reviewer/lib/pr-checkout.mjs', "execFileSync('gh', ['pr', 'view', '1']);"],
    ];
    for (const [file, call] of planted) fs.appendFileSync(path.join(copy, file), `\n${call}\n`);
    const hits = bareCalls(copy);
    assert.equal(hits.length, planted.length, hits.join('\n'));
    for (const [file] of planted) assert.ok(hits.some((h) => h.startsWith(`${file}:`)), `${file}: named`);
    fs.appendFileSync(path.join(copy, 'train/plan-lint.mjs'), "\nsh('gh', ['pr', 'view']);\n");
    assert.ok(bareCalls(copy).some((h) => h.startsWith('train/plan-lint.mjs:')));
    fs.writeFileSync(path.join(copy, 'train/x.ts'), "const n: number = 1;\nexecFileSync('gh', ['issue', 'view', String(n)]);\n");
    assert.ok(bareCalls(copy).includes("train/x.ts:2: execFileSync('gh', ['issue', 'view', String(n)]);"), 'a .ts file is read too');
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
});
