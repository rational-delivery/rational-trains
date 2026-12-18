import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadInstructionSet } from '../../lib/instructions.mjs';
import { productRoot } from '../../lib/system-root.mjs';
import { notHeld } from '../../ci/test/fixtures/product.mjs';

const root = productRoot();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const HEADING = /^## Retrospective/;
const SECTIONS = ['### Went well', '### Went badly', '### Surprises', '### Carry over'];

function skeleton(text) {
  const block = text.match(/^( *)```markdown\n([\s\S]*?)\n\1```$/m);
  assert.ok(block, 'the close-out template carries a ```markdown skeleton');
  return block[2].split('\n').map((l) => l.slice(block[1].length));
}

test("the close-out's last step is the retrospective, opening with the matched heading", () => {
  const text = read('.github/ISSUE_TEMPLATE/train-close-out.md');
  const steps = [...text.matchAll(/^- \[ \] \*\*(\d+[a-z]?)\. /gm)].map((m) => m[1]);
  assert.equal(steps.at(-1), '8');
  assert.match(text.slice(text.indexOf('- [ ] **8. ')), /^- \[ \] \*\*8\. The retrospective/);
  const lines = skeleton(text);
  assert.match(lines[0], HEADING);
  assert.equal(lines[0], '## Retrospective: train #<train issue> (<short name>, 0.5.<x>.0)');
  assert.deepEqual(lines.filter((l) => l.startsWith('#')).slice(1), [...SECTIONS, '## 🎉 Congratulations: #<train issue> <short name> v<version> arrived'], '#2310: the congratulations close it');
});

test('the train template and CLAUDE.md point at the retrospective', { skip: notHeld('CLAUDE.md') }, () => {
  const train = read('.github/ISSUE_TEMPLATE/autopilot-train.md');
  const closeOut = train.slice(train.indexOf('\n## Close-out\n'));
  assert.ok(closeOut.length > 1, 'the train template has a Close-out section');
  assert.match(closeOut, /`## Retrospective: train #<this issue> \(<short name>, <Version>\.0\)`/);
  assert.match(closeOut, /No `arrived` without it/);

  const claude = loadInstructionSet(root, 'conductor').text /* a conductor's start: CLAUDE.md and its imports, and the instruction files it reads, #948, #1443 */;
  const from = claude.indexOf('**Every train ends with a close-out issue**');
  const list = claude.slice(from, claude.indexOf("The close-out issue is the train's last task.", from));
  const items = [...list.matchAll(/^(\d+)\. (.*)$/gm)];
  assert.match(items.at(-1)[2], /retrospective/);
  assert.match(list, /`\^## Retrospective`/);
  assert.match(list, /no `arrived` without it/);
  for (const name of ['Went well', 'Went badly', 'Surprises', 'Carry over']) assert.ok(list.includes(name), `CLAUDE.md names the section ${name}`);
});
