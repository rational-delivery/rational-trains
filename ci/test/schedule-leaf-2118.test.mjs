import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

import { triggersOf } from '../../lib/code-host/github/workflows.mjs';
import { linesOf, readSchedule, scheduleOf } from '../../lib/schedule.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import * as cron from '../../train/dispatch-cron.mjs';

process.env.RT_PLATFORM_STANDIN = 'linux';

const ROOT = systemRoot();
const WORKFLOW = path.join(ROOT, '.github/workflows/macos-smoke.yml');
const CRON = 'train/dispatch-cron.mjs';
const textOf = (/** @type {string} */ rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** The system's modules `rel` imports, exports from or import()s; a JSDoc import() type is a comment to the scanner. @param {string} rel */
const importsOf = (rel) => ts.preProcessFile(textOf(rel)).importedFiles.filter((i) => i.fileName.startsWith('.')).map((i) => path.posix.join(path.posix.dirname(rel), i.fileName));

/** @param {string} start @returns {string[]} the modules it reaches, itself left out */
function reachOf(start) {
  const seen = new Set([start]);
  for (const rel of seen) if (rel.endsWith('.mjs')) for (const to of importsOf(rel)) seen.add(to);
  return [...seen].slice(1);
}

// protects: one import for a constant making the schedule's module carry the conductor's files again (unit)
test('[2118-1dc964] dispatch-cron.mjs reaches fewer than 25 files', () => {
  const reach = reachOf(CRON);
  assert.ok(reach.includes('lib/schedule.mjs') && reach.includes('train/watch/schedule-line.mjs'), 'the walk follows its imports');
  assert.ok(reach.length < 25, `${reach.length} files: ${reach.join(', ')}`);
});

// protects: a lib/ module reaching the installer for a reader or a constant (unit)
test('[2118-0ebc3b] the pointers, the session hook and the settings page read the schedule without dispatch-cron.mjs', () => {
  for (const rel of ['lib/skill-pointers.mjs', 'lib/session-hook-install.mjs', 'lib/settings-page.mjs']) assert.ok(!reachOf(rel).includes(CRON), `${rel} reaches ${CRON}`);
  for (const rel of ['lib/skill-pointers.mjs', 'lib/session-hook-install.mjs']) {
    const reach = reachOf(rel);
    assert.ok(reach.length < 30, `${rel}, ${reach.length} files: ${reach.join(', ')}`);
  }
});

// protects: the leaf's readers and the installer's writer disagreeing on one line, or a shim left at the old place (unit)
test('[2118-6c9e35] the line the installer writes reads back through the leaf as current, and dispatch-cron.mjs keeps no copy of a reader', () => {
  const c = { ...cron.placesOf({ env: {}, home: '/h', checkout: () => '/h/shop', deployment: 'shop' }), home: '/h', deployment: 'shop', crontab: 'CRONTAB' };
  const other = '0 3 * * * /x/backup.sh';
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args) => {
    assert.deepEqual([cmd, ...args], ['CRONTAB', '-l']);
    return { status: 0, stdout: `${other}\n${cron.cronLine(c)}\n`, stderr: '' };
  };
  const text = readSchedule(c, run);
  assert.equal(linesOf(text)[0], other);
  const own = cron.taggedLines(text, 'shop');
  assert.equal(own.length, 1);
  assert.ok(own[0].startsWith(`${scheduleOf('shop')} `), own[0]);
  assert.equal(cron.staleLine(c, own), null);
  for (const name of ['SCHEDULE', 'scheduleOf', 'linesOf', 'readSchedule', 'readCrontab', 'agentLines', 'installedAgent']) assert.ok(!(name in cron), `${name} is lib/schedule.mjs's`);
});

// protects: a change of the moved readers no longer starting the macOS proof (unit)
test('[2118-61aabe] the macOS smoke starts on lib/schedule.mjs beside dispatch-cron.mjs', { skip: !fs.existsSync(WORKFLOW) }, () => {
  const paths = triggersOf(fs.readFileSync(WORKFLOW, 'utf8')).pull_request?.paths ?? [];
  assert.ok(paths.includes(CRON));
  assert.ok(paths.includes('lib/schedule.mjs'));
});
