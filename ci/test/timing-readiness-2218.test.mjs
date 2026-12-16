import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '../..');
const CASE = 'sampler writes cpu\\.tsv.*marks a lane';

// Only the scheduling changes. The existing test and sampler run unchanged.
// A synchronous write can be descheduled after creating its file; an append
// can be descheduled before the following append to another file.
const SCHEDULE = `import fs from 'node:fs';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
const { existsSync: exists, readFileSync: read, writeFileSync: write, appendFileSync: append, statSync: stat } = fs;
const dir = process.env.RT_2218_SCHEDULE_DIR;
const mode = process.env.RT_2218_SCHEDULE;
const paused = path.join(dir, 'paused');
const released = path.join(dir, 'released');
const sampler = /[/\\\\]ci[/\\\\]cpu-sample\\.mjs$/.test(process.argv[1] ?? '');
const named = (file, name) => typeof file === 'string' && path.basename(file) === name;
const release = (why) => { if (!exists(released)) write(released, why); };
function pause() {
  write(paused, mode);
  const end = Date.now() + 20_000;
  const cell = new Int32Array(new SharedArrayBuffer(4));
  while (!exists(released)) {
    if (Date.now() > end) throw new Error('schedule handshake timed out');
    Atomics.wait(cell, 0, 0, 10);
  }
}
if (sampler) {
  let armed = true;
  fs.writeFileSync = (file, data, ...rest) => {
    if (mode === 'header' && armed && named(file, 'cpu.tsv')) {
      armed = false;
      write(file, '', ...rest);
      pause();
    }
    return write(file, data, ...rest);
  };
  fs.appendFileSync = (file, data, ...rest) => {
    const result = append(file, data, ...rest);
    // Pause on the sample from the parent's updated stat. A zero-busy append
    // may resume after ci.status appears, before that sample can be taken.
    if (mode === 'mark' && armed && named(file, 'cpu.tsv') && Number(String(data).split('\\t')[2]) > 0) {
      armed = false;
      pause();
    }
    return result;
  };
} else {
  // Return the observation made BEFORE releasing the producer. This makes
  // the empty file / missing mark observable even on an otherwise fast host.
  const observed = (file) => {
    if (!exists(paused)) return;
    if (mode === 'header' && named(file, 'cpu.tsv')) release('cpu content probed');
    if (mode === 'mark' && named(file, 'cpu-marks.tsv')) release('lane mark probed');
  };
  fs.existsSync = (file) => {
    const result = exists(file);
    if (mode === 'mark') observed(file);
    return result;
  };
  fs.readFileSync = (file, ...rest) => {
    try { return read(file, ...rest); } finally { observed(file); }
  };
  fs.statSync = (file, ...rest) => {
    try { return stat(file, ...rest); } finally { observed(file); }
  };
  fs.writeFileSync = (file, data, ...rest) => {
    const result = write(file, data, ...rest);
    if (mode === 'header' && named(file, 'ci.status') && exists(paused)) release('status published before header');
    return result;
  };
}
syncBuiltinESMExports();
`;

for (const [mode, gap] of [['header', 'its file exists before its header is written'], ['mark', 'its sample is written before its lane mark']]) {
  // protects: [2218-2aa1eb] a correct sampler's test failing when its producer is descheduled between file operations
  test(`[2218-2aa1eb] the sampler test waits for content when ${gap}`, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2218-schedule-'));
    try {
      const hook = path.join(dir, 'schedule.mjs');
      fs.writeFileSync(hook, SCHEDULE);
      const report = path.join(dir, 'test.tap');
      const fd = fs.openSync(report, 'w');
      let result;
      try {
        result = spawnSync(process.execPath, [
          '--test', '--test-isolation=none', '--import', './lib/test-names.mjs', '--test-reporter=tap',
          '--test-name-pattern', CASE, 'ci/test/cpu-sample-1666.test.mjs',
        ], {
          cwd: ROOT,
          stdio: ['ignore', fd, fd],
          timeout: 60_000,
          env: {
            ...process.env,
            NODE_TEST_CONTEXT: undefined,
            NODE_OPTIONS: `--import=${pathToFileURL(hook).href}`,
            RT_2218_SCHEDULE_DIR: dir,
            RT_2218_SCHEDULE: mode,
          },
        });
      } finally {
        fs.closeSync(fd);
      }
      const output = fs.readFileSync(report, 'utf8');
      assert.ifError(result.error);
      assert.match(output, /^# tests 1$/m, output);
      assert.match(output, /^# cancelled 0$/m, output);
      assert.ok(fs.existsSync(path.join(dir, 'paused')), `the sampler reached the scheduling gap\n${output}`);
      assert.ok(fs.existsSync(path.join(dir, 'released')), `the test observed the scheduling gap\n${output}`);
      assert.doesNotMatch(output, /schedule handshake timed out/);
      assert.equal(result.status, 0, `the sampler test must wait for the data it asserts on (${mode})\n${output}`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}
