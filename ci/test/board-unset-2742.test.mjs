import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const files = [
  ...['.github/ISSUE_TEMPLATE', 'train/setup/templates'].flatMap((dir) =>
    ['train-close-out', 'autopilot-train', 'ambulance-train'].map((name) => `${dir}/${name}.md`)),
  'instructions/roadmap.md', 'instructions/trains.md',
  ...['skills', '.claude/skills'].flatMap((dir) => ['train-groom', 'train-polish'].map((name) => `${dir}/${name}/SKILL.md`)),
];

// protects: [2742-26dafb] instructions treating an unset board number as permission to require a board (integration)
for (const file of files) {
  test(`[2742-26dafb] board instructions require a number and name unset as no board: ${file}`, () => {
    const words = fs.readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8').replace(/[`*]/g, '').replace(/\s+/g, ' ');
    assert.doesNotMatch(words, /RT_BOARD_NUMBER\s*(?:is\s+)?(?:not|!==?|≠)\s*none/i, 'not none also admits unset');
    assert.match(words, /RT_BOARD_NUMBER.{0,80}\bnumber\b/i, 'a configured board requires a number');
    assert.match(words, /\bnone\b.{0,100}\bunset\b|\bunset\b.{0,100}\bnone\b/i, 'both none and unset mean no board');
  });
}
