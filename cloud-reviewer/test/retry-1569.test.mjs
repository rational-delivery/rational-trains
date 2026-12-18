import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { conductorCommand } from '../../train/dispatch.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';
import { OLD_MACHINE_NAMES } from '../../lib/settings.mjs';

const root = productRoot();
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const flat = (s) => s.replace(/\s+/g, ' ');
const section = (text, heading) => {
  const depth = heading.match(/^#+/)[0].length;
  const at = text.indexOf(`\n${heading}`);
  assert.ok(at >= 0, `no section "${heading}"`);
  const next = text.slice(at + 1).search(new RegExp(`\\n#{1,${depth}} `));
  return text.slice(at, next < 0 ? undefined : at + 1 + next);
};
const TEMPLATES = ['.github/ISSUE_TEMPLATE/autopilot-train.md', '.github/ISSUE_TEMPLATE/ambulance-train.md'];

test('#1569 the start prompt carries the retry rule and the heartbeat to arrived', () => {
  const r = { conductorModel: 'm', conductorEffort: 'medium', subagentModel: 's', developerEffort: 'high' };
  for (const light of ['🟢', '🚑']) {
    const started = conductorCommand({ checkout: '/x', claude: 'claude', roles: r }, 1595, light).at(-1);
    assert.match(started, /A refusal \(#1569\): a classifier refusal that states no reason, of a step this train grants \(the release, the queue, a merge, a gate\), is not a block: run the identical command again at every heartbeat or sooner, with one line on #1595 per attempt, and after 3 failed attempts send the owner one push, as the pushes below say, and keep retrying; a refusal that states a reason \(Auto-Mode Bypass, Interfere With Workloads\) stays a block, and a variant or a wrapper of the command is never a retry\./);
    assert.match(started, /The heartbeat \(#1569\): its timer stays armed until #1595 reads arrived, with a beat right after every merge, the last car and the close-out fix cars included\./);
    assert.ok(started.indexOf('The sandbox rule (#1534)') < started.indexOf('A refusal (#1569)'));
    assert.match(started, /a lane whose command is refused does not retry it in another shape and reports it to you/);
    assert.doesNotMatch(started, /'/, 'no apostrophe for the dry run to mangle');
  }
});

test('#1569 trains.md carries the retry rule, both kinds of refusal, and the heartbeat to arrived', () => {
  const trains = flat(read(`${systemPrefix()}instructions/trains.md`));
  for (const words of [
    '**A refusal that states no reason is retried, never a stop** (#1569)',
    'A classifier refusal **that states no reason**, of a step the train\'s Authority grants (the release, the queue, a merge, a gate), is retried as **the identical command** at every heartbeat or sooner, with one line on the train issue per attempt.',
    'After **3 failed attempts**, one push to the owner (`rational-trains/train/notify.sh`, the message on stdin); the retries go on.',
    'A refusal **that states a reason** ("Auto-Mode Bypass", "Interfere With Workloads", or a harness refusal saying what it guards) stays a block',
    '**A variant or a wrapper is never a retry**',
    "A lane's refused command still goes to the conductor (the sandbox rule above).",
    '**its timer armed until the train reads `arrived`**',
    '**with a beat right after every merge**, the last car\'s too (#1569',
  ]) {
    assert.ok(trains.includes(words), `trains.md: "${words}"`);
  }
  assert.doesNotMatch(trains, /armed until the train's end/, 'the old span, which ended at the last merge in practice');
  const inventory = read(`${systemPrefix()}instructions/INVENTORY.md`);
  for (const key of ['**A refusal that states no reason is retried, never a stop**', '**that states no reason**', '**3 failed attempts**', '**that states a reason**', '**A variant or a wrapper is never a retry**']) {
    assert.match(inventory, new RegExp(`^\\| ${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\| instructions/trains\\.md \\| #1569`, 'm'), key);
  }
});

test('#1569 both templates carry the rule in their Authority, and the heartbeat to arrived', () => {
  for (const file of TEMPLATES) {
    const text = read(file);
    const authority = section(text, '## Authority');
    const block = authority.indexOf('- **A full block stops the car, not the train.**');
    const retry = authority.indexOf('- **A refusal that states no reason is retried, never a stop**.');
    assert.ok(block >= 0 && retry > block, `${file}: the rule right after the block`);
    const line = authority.slice(retry).split('\n')[0];
    for (const words of ['a step this Authority grants (the release, the queue, a merge, a gate)', 'retried as **the identical command** at every heartbeat or sooner, with one line here per attempt', 'after 3 failed attempts, one push to the owner (`rational-trains/train/notify.sh`), and the retries go on', 'Retrying the identical command is not working around a block.', 'A refusal that states a reason ("Auto-Mode Bypass", "Interfere With Workloads") is a block, as above.', '**A variant or a wrapper of the command is never a retry.**']) {
      assert.ok(line.includes(words), `${file}: "${words}"`);
    }
    assert.ok(text.includes('until the train reads `arrived`, the close-out\'s fix cars included (one ran 31 minutes without a beat), with a beat right after every merge, the last car\'s too (the watchdog once paged about a car that had merged)'), `${file}: the heartbeat to arrived`);
    assert.ok(text.includes('keeps its timer armed through the close-out, and removes `~/.rational-trains/heartbeat-<this issue>.json` and `lanes-<this issue>.json` once this issue reads `arrived`.'), `${file}: the files removed at arrived`);
    assert.doesNotMatch(text, /until the train's end/, `${file}: the old span`);
  }
});

// protects: [2086-1774b3] the retry rule in train-lanes.md, worded without the first product's names
test('#1569 train-lanes.md: the rule in §6, the heartbeat to arrived in §7', () => {
  const lanes = read('docs/designs/train-lanes.md');
  assert.match(lanes, /^### A refusal that states no reason \(#1569\)$/m, 'the anchor trains.md and §4 link to');
  assert.ok(read(`${systemPrefix()}instructions/trains.md`).includes('train-lanes.md#a-refusal-that-states-no-reason-1569'));
  const rule = flat(section(lanes, '### A refusal that states no reason (#1569)'));
  for (const words of ['`reasonCode: classifier:auto-mode`', '**A classifier refusal that states no reason**', '**not a block**', '**the identical command**', 'one line on the train issue per attempt', '**After 3 failed attempts**, one push to the owner', '| rational-trains/train/notify.sh`', '**A refusal that states a reason** stays a block', '**A variant or a wrapper is never a retry.**', "A lane's refused command is unchanged (§4)"]) {
    assert.ok(rule.includes(words), `§6: "${words}"`);
  }
  assert.ok(flat(section(lanes, '## 4. What a lane does')).includes('[A refusal that states no reason](#a-refusal-that-states-no-reason-1569)'), '§4 points the conductor case to §6');
  const beat = flat(section(lanes, '## 7. Heartbeat and watchdog'));
  for (const words of ['**It stays armed until the train reads `arrived`**', '**And a beat follows every merge at once** (#1569)', 'the timer stays armed through the close-out until the train reads `arrived` (#1569)', 'Remove the train\'s files once it reads `arrived`']) {
    assert.ok(beat.includes(words), `§7: "${words}"`);
  }
  assert.doesNotMatch(beat, /It stays armed until the train's end|Remove the train's files at close-out/);
});

test('#1593 the phone side of the push channel, and no topic name anywhere', () => {
  const phone = flat(section(read('docs/designs/train-lanes.md'), '#### The phone (#1570, #1593)'));
  for (const words of ['**Instant delivery on.**', '**⚡**', '**Battery unrestricted.**', '**The proof, with the screen off.**', '**A message in the app\'s list is not the proof:**', '**When pushes stop arriving:**']) {
    assert.ok(phone.includes(words), `the phone: "${words}"`);
  }
  for (const file of ['docs/designs/train-lanes.md', 'docs/designs/train-dispatcher.md', `${systemPrefix()}instructions/trains.md`, `${systemPrefix()}prompts/conductor/start.txt`, `${systemPrefix()}train/dispatch.mjs`, ...TEMPLATES]) {
    assert.doesNotMatch(read(file), new RegExp(`${OLD_MACHINE_NAMES.socket}-[0-9a-f]{16,}`), `${file} names a topic`);
  }
});
