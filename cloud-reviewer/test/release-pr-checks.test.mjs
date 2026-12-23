import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

import { buildPrompt } from '../lib/prompt.mjs';
import { PRODUCT_FACTS } from './product-facts.mjs';
import { bannedInWhatsNew, OLD_TEXT_CHECK, releaseBody, trainRelease, WHATS_NEW, whatsNewRefusal } from '../../train/train-release.mjs';
import { productRoot } from '../../lib/system-root.mjs';
import { notHeld } from '../../ci/test/fixtures/product.mjs';

const repoFile = (f) => fs.readFileSync(path.join(productRoot(), f), 'utf8');
// The old path's inline check reads the first product's doctrine until its issue 1581: run where the checkout holds it.
const skip = notHeld(...OLD_TEXT_CHECK, WHATS_NEW);
const { isAllowed } = skip ? {} : await import(pathToFileURL(path.join(productRoot(), OLD_TEXT_CHECK[0])).href);
const { BANNED_TERMS } = skip ? {} : await import(pathToFileURL(path.join(productRoot(), OLD_TEXT_CHECK[1])).href);

const FIRST_504 = [
  '- **ACME opens in one step.** The top bar and the menu appear at once, and a single ACME mark, in your own light or dark theme, shows while your page loads. You no longer see two different loading screens one after another. If the connection stalls, ACME says so after a few seconds and offers Try again instead of loading forever. If your session has ended, it says so and asks you to sign in again.',
  "- **Easier to tap on a phone.** Small buttons, the ⓘ signs, the Gross | Net switch, the calendar's days and the links at the bottom of the page now respond to a fingertip around them, and look the same as before. A row of tabs that continues off the screen fades at its edge, so you can see there is more. The Help panel's title and its close button are no longer hidden under the top bar.",
].join('\n');

function final504() {
  const text = repoFile(WHATS_NEW);
  const at = text.indexOf('\n## 0.5.1.0\n');
  assert.ok(at >= 0, "release-notes.md has #504's 0.5.1.0 section");
  const end = text.indexOf('\n## ', at + 1);
  return text.slice(at + '\n## 0.5.1.0\n'.length, end < 0 ? undefined : end).trim();
}

test("the check is the doctrine's own: every term, the allowlist by release-notes.md's path, `top` as a ranking", { skip }, () => {
  for (const { term } of BANNED_TERMS) {
    assert.deepEqual(bannedInWhatsNew(`- Now with ${term} included.`).map((h) => h.term).filter((t) => t === term), [term], `the doctrine's "${term}"`);
  }
  const asked = [];
  const allowed = (...args) => {
    asked.push(args);
    return true;
  };
  assert.deepEqual(bannedInWhatsNew('  Not investment advice.  ', { allowed }), []);
  assert.deepEqual(asked, [['advice', 'Not investment advice.', WHATS_NEW]]);
  assert.equal(isAllowed('advice', "Prices update automatically where available (* marks a price that isn't live yet). Not investment advice.", 'apps/web/src/pages/holdings/Holdings.js'), true);
  assert.equal(bannedInWhatsNew("Prices update automatically where available (* marks a price that isn't live yet). Not investment advice.").length, 1);
  assert.deepEqual(bannedInWhatsNew('The date at the top of the page is now in your time zone. On top of that, the menu opens faster.'), []);
  assert.equal(bannedInWhatsNew('Your top holdings, in one card.').length, 1);
});

test('the refusal: one line, each term with its sentence and its reason', { skip }, () => {
  const message = whatsNewRefusal(bannedInWhatsNew(FIRST_504));
  assert.doesNotMatch(message, /\n/);
  assert.match(message, /"top" in "- \*\*ACME opens in one step\.\*\* The top bar and the menu appear at once/);
  assert.match(message, /"top" in "The Help panel's title and its close button are no longer hidden under the top bar\." \(Ranks instruments/);
  assert.match(message, new RegExp(`${path.basename(OLD_TEXT_CHECK[1], '.js')}\\.test\\.js`));
  assert.match(message, /allowlist\.js$/);
  const long = `${'Every figure on the page now reads the same way in every card, '.repeat(4)}and the best month is marked in gold for everyone to see.`;
  const shown = whatsNewRefusal(bannedInWhatsNew(long));
  assert.match(shown, /"best" in "….*the best month is marked in gold for everyone to see\."/);
});

function standIn(whatsNew) {
  const calls = [];
  const sh = (cmd, args) => {
    calls.push([cmd, ...args]);
    const a = args.join(' ');
    if (cmd !== 'git') throw new Error(`${cmd} ran`);
    if (a === 'status --porcelain --untracked-files=all' || a.startsWith('fetch ') || a.startsWith('log --merges') || a.startsWith('log --reverse')) return '';
    if (a === 'rev-parse --abbrev-ref HEAD') return 'train/0.5.1\n';
    if (a === 'rev-parse HEAD' || a === 'rev-parse origin/train/0.5.1') return 'c0ffee\n';
    if (a === 'show origin/main:VERSION') return '0.5.0.2\n';
    if (a === 'merge-base --is-ancestor origin/main HEAD') return '';
    throw new Error(`git ${a} ran`);
  };
  const body = `**Short name:** Watchlist\n**Version:** 0.5.1\n\n| # | car |\n|---|---|\n| 1 | #500: data |\n\n## What's new\n\n${whatsNew}\n\n## Rules\n`;
  return {
    calls,
    args: {
      train: 504,
      sh,
      lowerImpl: () => ({ run: 'stand-in', lowered: [], files: [], didNotRun: [], above: [], invalid: [] }),
      readTrainImpl: () => ({ title: 'Autopilot train: Watchlist', body, cars: [500] }),
      listDir: (d) => (d === 'changelog.d' ? ['500.md', 'README.md'] : []),
      readFile: (f) => {
        if (f === 'changelog.d/500.md') return '- **The watchlist** (#500).\n';
        throw new Error(`${f} read`);
      },
      writeFile: (f) => {
        throw new Error(`${f} written`);
      },
      today: () => '2026-10-09',
      log: () => {},
    },
  };
}

test('train-release refuses it before anything is written, --dry-run included', { skip }, () => {
  const dry = standIn(FIRST_504);
  assert.throws(() => trainRelease({ ...dry.args, dryRun: true }), /What's new uses the text policy's blocked words.*"top" in "The Help panel's title/);
  const real = standIn(FIRST_504);
  assert.throws(() => trainRelease(real.args), /blocked words/, 'the refusal, not a write');
  assert.ok(!real.calls.some(([cmd, sub]) => cmd === 'gh' || ['commit', 'push', 'rm', 'add'].includes(sub)));
  const shipped = standIn(final504());
  const out = trainRelease({ ...shipped.args, dryRun: true });
  assert.equal(out.version, '0.5.1.0');
  assert.equal(out.whatsNew, final504());
});

// protects: [2085-da582c] the old text check's refusal in the words that name no product, its files printed from OLD_TEXT_CHECK
test('the old text check refuses in the text policy\'s words, naming its modules from OLD_TEXT_CHECK', () => {
  const message = whatsNewRefusal([{ term: 'top', why: 'a ranking', sentence: 'The top card.' }]);
  assert.match(message, /^the train issue's What's new uses the text policy's blocked words, which \S+\.test\.js fails/);
  assert.ok(message.includes(`${path.basename(OLD_TEXT_CHECK[1], '.js')}.test.js`) && message.endsWith(OLD_TEXT_CHECK[0]), message);
});

test("the release PR's body closes the train issue and nothing else", () => {
  const body = releaseBody({ train: 707, name: 'Train Ops', version: '0.5.2.0', branch: 'train/0.5.2', cars: [704, 711, 712] });
  const closing = [...body.matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d+)/gi)].map((m) => Number(m[1]));
  assert.deepEqual(closing, [707]);
  assert.match(body, /^Closes #707$/m);
  assert.match(body, /^Cars: #704, #711, #712\.$/m);
  assert.match(body, /\*\*State:\*\* line/);
});

test('the shared prompt calibrates P1, briefly, among the instructions', () => {
  const p = buildPrompt({ facts: PRODUCT_FACTS, rt: '', prLine: 'PR #1', diff: 'diff --git a/x b/x' });
  const task = p.slice(p.indexOf('<task>'));
  const step = task.match(/^8\. Calibrate \[P1\][^\n]*$/m)?.[0];
  assert.ok(step, 'step 8 calibrates [P1], inside <task>');
  assert.ok(step.length < 700, `the calibration stays a few lines (${step.length} characters)`);
  assert.match(step, /a reader's money or data wrong, or shown to another person; a page or an action a reader uses broken; or a security hole/);
  assert.match(step, /An admin-only page or log, the diagnostics, and the internal tooling under rational-trains\/ and tools\/ are \[P2\] at most, unless the defect puts wrong code or data into production or leaks a secret/);
  assert.match(step, /session replay records a reader's own names and figures unmasked on purpose/);
  assert.match(step, /"Disputed design"/);
  assert.ok(task.indexOf(step) < task.indexOf('Use exactly this format'), 'before the format example');
  assert.match(task, /^9\. Keep the report under 900 words/m);
  assert.ok(step.includes('docs/designs/analytics.md'));
});

// protects: the session-replay policy the calibration cites is still what the product's analytics page says
test('the policy the calibration cites is the documented one', { skip: notHeld('docs/designs/analytics.md') }, () => {
  const analytics = repoFile('docs/designs/analytics.md');
  assert.match(analytics, /Session replay runs on the app, and is deliberately close to unmasked/);
  assert.match(analytics, /input values are always masked/);
  assert.match(analytics, /cash balance/);
});
