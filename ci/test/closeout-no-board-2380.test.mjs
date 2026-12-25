// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const ROOT = new URL('../../', import.meta.url);
const COPIES = ['.github/ISSUE_TEMPLATE', 'train/setup/templates'];
/** The setup leaves the number unset for a person who keeps the default answer (#2742). */
const BOARD_ON = /RT_BOARD_NUMBER is a number; none or unset is no board\b/;
const BOARD_OFF = /\bno board\b|\bwithout (?:a |the )?board\b|\bwith none\b|RT_BOARD_NUMBER\s*(?:=|is)\s*none/i;

/** @param {string} file */
const read = (file) => fs.readFileSync(new URL(file, ROOT), 'utf8');
/** @param {string} text */
const words = (text) => text.replace(/[`*]/g, '').replace(/\s+/g, ' ').trim();
/** @param {string} text */
const paragraphs = (text) => text.split(/\n\s*\n|\n(?=\s*(?:[-*]|\d+\.) )/).map(words);

// protects: [2380-4fcad4] [2380-1cefb2] template instructions causing a false hold when a deployment has no board (integration)
for (const folder of COPIES) {
  for (const name of ['train-close-out', 'autopilot-train', 'ambulance-train']) {
    const file = `${folder}/${name}.md`;
    const id = name === 'train-close-out' ? '[2380-4fcad4]' : '[2380-1cefb2]';

    test(`${id} every board step is conditional on RT_BOARD_NUMBER being a number, none and unset said as no board: ${file}`, () => {
      const steps = paragraphs(read(file)).filter((p) => /(?:^|[\s("'])board\b/i.test(p));
      assert.ok(steps.length > 0, 'the template still describes the deployment with a board');
      const unconditional = steps.filter((p) => !BOARD_ON.test(p)).map((p) => p.slice(0, 200));
      assert.deepEqual(unconditional, [], 'each board step must carry its own RT_BOARD_NUMBER condition');
    });

    test(`${id} with no board the journal holds state and no issue is added to a board: ${file}`, () => {
      const fallback = paragraphs(read(file)).filter((p) => BOARD_OFF.test(p.replace(new RegExp(BOARD_ON, 'g'), '')));
      assert.ok(fallback.some((p) => /\bjournal\b/i.test(p)), 'the no-board instructions name the journal as the state store');
      assert.ok(fallback.some((p) => /nothing\b.{0,60}\badded\b|\b(?:do not|never|don't) add\b|\bskip\b.{0,60}\b(?:add|board)\b/i.test(p)), 'the no-board instructions skip adding issues to the board');
    });

    if (name === 'train-close-out') continue;

    test(`[2380-1cefb2] completion keeps preview verification and reads Done from the configured store: ${file}`, () => {
      const text = read(file);
      const completion = words(text.match(/^- \*\*It moves at every change of state:\*\*[^\n]*(?:\n(?!- |\s*$|#)[^\n]*)*/m)?.[0] ?? '');
      assert.ok(completion, 'the conductor task list has completion instructions');
      assert.match(completion, /preview.{0,80}(?:pass|verif|serv)/i, 'preview verification remains required before completion');
      assert.match(completion, BOARD_ON, 'reading Done from the board applies only with a board');
      assert.match(completion, /board.{0,100}\bDone\b/i, 'with a board the completion instructions still read its Done status');
      assert.match(completion.replace(BOARD_ON, ''), BOARD_OFF, 'completion describes the no-board configuration explicitly');
      assert.match(completion, /journal.{0,100}\bDone\b|\bDone\b.{0,100}journal/i, 'without a board completion reads Done from the journal');
      for (const operation of ['signal.mjs --set-state', 'manual-step.mjs', 'car-report.mjs --post']) {
        assert.ok(text.includes(operation), `the journal operation ${operation} remains in the template`);
      }
    });
  }
}
