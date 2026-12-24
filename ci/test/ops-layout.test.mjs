import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { placeholdersOf } from '../../lib/config.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { lineView } from '../../train/ops/core/model.mjs';
import { verdictOf } from '../verdict.mjs';
import { barFaults, BUGS, downFaults, findingsOf, FIXTURE, fixtureServer, headerFaults, journalFaults, layoutFaults, NARROW, PHONE, PINNED_MAX, pinnedFaults, REOPEN_MS, TABS, WIDTHS } from '../ops-layout.mjs';

const RT = systemRoot();
const read = (/** @type {string} */ f) => fs.readFileSync(path.join(RT, f), 'utf8');
const box = (x, w, y = 0) => ({ x, y, w, r: x + w });
const card = (x, w, { y = 0, inner = w, axis = 100 } = {}) => ({ box: box(x, w, y), w, inner, axis });
const grid = (...cards) => ({ at: '#qTrends', box: box(0, 600), cards });

// protects: the four rules of #1261 judged on measures, so a page carrying a bug of 2026-11-17 reads as a fault
test('#1261 the layout rules: a card holding more than itself, a row out of step, a head below its first row', () => {
  const clean = { charts: [grid(card(0, 290), card(310, 290), card(0, 290, { y: 200, axis: 300 }))], tables: [{ at: '#quality', head: 30, first: 30 }] };
  assert.deepEqual(layoutFaults(clean, 'w'), []);
  const faults = layoutFaults({ charts: [grid(card(0, 290, { inner: 373 }), card(310, 320, { axis: 117 }))], tables: [{ at: '#quality', head: 222, first: 30 }, { at: '#x', head: null, first: 3 }] }, '#telemetry at 1440 px');
  assert.deepEqual(faults, [
    '#telemetry at 1440 px: a chart card in #qTrends is 83 px wider inside than itself',
    '#telemetry at 1440 px: a chart card in #qTrends reaches past its grid',
    '#telemetry at 1440 px: the chart cards of one row in #qTrends are 290 px, 320 px wide',
    '#telemetry at 1440 px: the x axes of one row in #qTrends are 17 px apart',
    "#telemetry at 1440 px: a table's head in #quality ends 192 px below its first row's top",
  ]);
  assert.deepEqual(headerFaults([{ at: 'Usage', w: 300 }, { at: 'Data', w: 200 }], [{ at: 'Usage', w: 300.5 }, { at: 'Data', w: 230 }], 'h'), ["h: the header's Data box is 200 px wide before a refresh, 230 px after"]);
  assert.deepEqual(headerFaults([{ at: 'Usage', w: 300 }], [], 'h'), ["h: the header's Usage box is 300 px wide before a refresh, gone after"]);
  assert.deepEqual(Object.keys(BUGS).length, 14, 'each bug, put back by its own CSS or page text');
});

// protects: on a narrow screen the whole panel stays pinned at every scroll, under its bound, with the heads under it
test('#1537 the narrow top: the whole panel pinned scrolled down and up, under its bound, --toph its height', () => {
  const at = (bottom, { y = 700, toph = bottom, tabs = 120, head = 14 } = {}) => ({ y, bottom, toph, tabs, head });
  assert.deepEqual(pinnedFaults({ down: at(190), up: at(190, { y: 500 }) }, 'w'), []);
  assert.ok(NARROW < WIDTHS[0] && WIDTHS.some((w) => w <= NARROW && w > 1024) && PHONE < 520, 'a wide width, the threshold, a narrower one and a phone');
  assert.deepEqual(pinnedFaults({ down: at(300, { toph: 80, head: -90 }), up: at(190, { y: 500 }) }, 'the top at 1280 px'), [
    `the top at 1280 px: the pinned top is 300 px tall scrolled down, over its ${PINNED_MAX} px`,
    'the top at 1280 px: the header scrolls 90 px above the page',
    'the top at 1280 px: a scroll up changes the pinned top from 300 px to 190 px',
    'the top at 1280 px: scrolled down, the table heads and anchors sit under 80 px while the pinned top is 300 px',
  ]);
  assert.deepEqual(pinnedFaults({ down: at(190, { tabs: -40 }), up: at(190) }, 'w'), ['w: the tabs scroll away']);
  assert.deepEqual(pinnedFaults({ down: at(80, { y: 120 }), up: at(80) }, 'w'), ['w: the page scrolls 120 px only, so its pinned top went unmeasured']);
  assert.deepEqual(barFaults([{ at: '#tabs', w: 'none' }, { at: '.laneTabs', w: 'thin' }], 'w'), ['w: .laneTabs shows a scrollbar (scrollbar-width: thin)']);
});

// protects: the header's pills are the sources' states: `local` reads as session, `inputs` is no pill and its failure is session's
test("#1537 the header's sources: local named session, inputs not among the pills", () => {
  const raw = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  const withSources = (/** @type {object} */ sources) => lineView({ ...raw, calls: { ...raw.calls, status: { ...raw.calls.status, data: { ...raw.calls.status.data, status: { ...raw.calls.status.data.status, sources } } } } }).meta.sources;
  const all = raw.calls.status.data.status.sources;
  assert.deepEqual(withSources(all).map((s) => [s.name, s.label, s.ok]), [['journal', 'journal', true], ['local', 'session', true]]);
  const session = withSources({ ...all, inputs: { ok: false, error: 'unreadable', read_at: null } }).find((s) => s.label === 'session');
  assert.deepEqual([session?.ok, session?.error], [false, "the station's inputs: unreadable"]);
  assert.deepEqual(withSources({ journal: all.journal }).map((s) => s.label), ['journal'], 'no session pill where the snapshot names none');
});

// protects: a page whose server is down on its first load says so with its lamp in sight, never "Loading…" alone
test('#1537 the server down before the first data: the lamp shown, the line says it does not answer', () => {
  assert.deepEqual(downFaults({ lamp: 'visible', line: '"The Factory Center\'s server does not answer: retrying…"', asked: 2 }, 'w'), []);
  assert.deepEqual(downFaults({ lamp: 'hidden', line: '"Loading the factory\'s data…"', asked: 3 }, 'w'), [
    'w: the lamp is hidden while the server does not answer',
    `w: the line says "Loading the factory's data…" while the server does not answer`,
  ]);
});

// protects: a hub's 502 or 503 closes the event stream for good, and the page says "retrying…" until a reload (#1690)
test('#1690 the event stream closed by a 503 is opened again, and the check fails a page that never asks again', () => {
  assert.deepEqual(downFaults({ lamp: 'visible', line: '"does not answer"', asked: 1 }, 'w'), ['w: the event stream, closed by a 503, is never asked for again']);
  const page = read('train/ops/index.html');
  assert.ok(page.includes(`if (es.readyState === EventSource.CLOSED) setTimeout(listen, ${REOPEN_MS});`), 'the page waits as long as the check');
  const bug = BUGS['the event stream left closed after a 503'];
  assert.ok(typeof bug !== 'string' && page.split(bug.from).length === 2, 'the put-back bug finds the reopen once');
});

// protects: the Dispatcher says the journal is read, with dots that move but stand still under reduced motion, and fades its journal columns
test('#1537 the journal read on the Dispatcher: words, moving dots, faint columns, all gone after it', () => {
  const line = (says, moving, faint) => ({ says, moving, faint });
  assert.deepEqual(journalFaults({ busy: line(true, true, 12), still: line(true, false, 12), done: line(false, false, 0) }, 'w'), []);
  assert.deepEqual(journalFaults({ busy: line(false, false, 0), still: line(false, false, 0), done: line(false, false, 3) }, 'd'), [
    'd: the line does not say "reading the journal" while it is read',
    'd: no per-car journal column is drawn faint while it is read',
    'd: after the read, 3 faint cells still there',
  ]);
  assert.deepEqual(journalFaults({ busy: line(true, false, 4), still: line(true, true, 4), done: line(true, false, 0) }, 'd'), [
    'd: its dots stand still while the journal is read',
    'd: its dots move under prefers-reduced-motion',
    'd: after the read, "reading the journal" still there',
  ]);
  const page = fs.readFileSync(path.join(RT, 'train/ops/index.html'), 'utf8');
  const bug = BUGS["the Dispatcher's line without the journal"];
  assert.ok(typeof bug !== 'string' && page.split(bug.from).length === 2, "the put-back bug finds the Dispatcher's journal source once");
});

// protects: the launcher's verdict reads the check's findings.json as a sweep's, PASSED or FAILED with each fault
test("#1261 the check's findings.json is a sweep's: the launcher's verdict reads it", () => {
  const passed = verdictOf('sweep', JSON.stringify(findingsOf({ faults: [], missed: [] })));
  assert.equal(passed.verdict, 'PASSED');
  assert.equal(passed.lines[0], `== SWEEP PASSED: the Factory Center's layout holds, and each bug put back fails it (${WIDTHS.length + 2} profiles, ${TABS.length} pages)`);
  const failed = verdictOf('sweep', JSON.stringify(findingsOf({ faults: ['#todo at 1024 px: x'], missed: ['a bug'] })));
  assert.equal(failed.verdict, 'FAILED');
  assert.deepEqual(failed.lines.slice(1), ['   P1 layout: #todo at 1024 px: x [; ; ]', '   P1 the check itself: it passes a page carrying a bug [; ; ]']);
});

// protects: the page is served as the server serves it, the fixture's views pushed, a refresh pushing them again
test('#1261 the fixture server: the page and its core, the views as events, a refresh answered', async () => {
  const server = await fixtureServer(JSON.parse(fs.readFileSync(FIXTURE, 'utf8')), '.x { top: 1px }');
  const ctrl = new AbortController();
  try {
    const page = await (await fetch(server.url)).text();
    assert.ok(page.includes('<style id="bug">.x { top: 1px }</style></head>') && page.includes('Factory Center'), 'the bug put back in the page');
    assert.equal((await fetch(`${server.url}core/diff.mjs`)).status, 200);
    for (const other of ['server.mjs', 'core/../server.mjs', 'node/mcp-client.mjs']) assert.equal((await fetch(`${server.url}${other}`)).status, 404, other);
    const events = await fetch(`${server.url}events`, { signal: ctrl.signal });
    const reader = /** @type {ReadableStreamDefaultReader<Uint8Array>} */ (events.body?.getReader());
    let text = '';
    const next = async (/** @type {number} */ n) => {
      while ((text.match(/\n\n/g) ?? []).length < n) text += new TextDecoder().decode((await reader.read()).value);
    };
    await next(1);
    const first = JSON.parse(/^event: view\ndata: (.*)$/m.exec(text)?.[1] ?? 'null');
    assert.ok(first.views.line.running.length >= 1, 'the fixture has a running train');
    assert.equal((await fetch(`${server.url}refresh`, { method: 'POST' })).status, 202);
    await next(2);
    assert.match(text.split('\n\n')[1], /"refresh":\{"mode":"auto","ok":true/);
  } finally {
    ctrl.abort();
    server.close();
  }
});

/** sweep-run.sh in factory mode in a scratch upload: npm, the check and the upload stubbed. @param {number} exit */
function factoryStep(exit) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-layout-1261-'));
  const bin = path.join(dir, '.bin');
  for (const d of ['.bin', 'rational-trains/ci', 'rational-trains/lib']) fs.mkdirSync(path.join(dir, d), { recursive: true });
  fs.copyFileSync(path.join(RT, 'ci/sweep-run.sh'), path.join(dir, 'rational-trains/ci/sweep-run.sh'));
  fs.writeFileSync(path.join(dir, 'rational-trains/lib/product.mjs'), 'process.exit(9);\n');
  fs.writeFileSync(path.join(dir, 'rational-trains/ci/ops-layout.mjs'), `import fs from 'node:fs';\nconst a = process.argv;\nfs.writeFileSync(a[a.indexOf('--out') + 1] + '/findings.json', JSON.stringify(a.slice(2)));\nprocess.exit(${exit});\n`);
  fs.writeFileSync(path.join(dir, 'rational-trains/ci/upload-report.mjs'), `import fs from 'node:fs';\nfs.appendFileSync(${JSON.stringify(path.join(dir, 'uploads'))}, fs.readdirSync(process.argv[2]).join(',') + '\\n');\n`);
  fs.writeFileSync(path.join(bin, 'npm'), `#!/usr/bin/env bash\necho "$@" > ${JSON.stringify(path.join(dir, 'npm-args'))}\n`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, PLAYWRIGHT_VERSION: '1.64.0', RUN_DIR: 'run', REPORTS_BUCKET: 'bucket' };
  const r = spawnSync('bash', ['rational-trains/ci/sweep-run.sh', 'factory'], { cwd: dir, encoding: 'utf8', env });
  const got = { status: r.status, npm: fs.readFileSync(path.join(dir, 'npm-args'), 'utf8'), uploads: fs.readFileSync(path.join(dir, 'uploads'), 'utf8') };
  fs.rmSync(dir, { recursive: true, force: true });
  return got;
}

// protects: the factory mode needs no QA folder, runs the check with its own playwright, and its failure fails the step
test("#1261 the sweep step's factory mode: no QA folder read, the check's status, findings.json last", () => {
  for (const exit of [0, 1, 2]) {
    const r = factoryStep(exit);
    assert.equal(r.status, exit, `the check's ${exit}, never the QA folder's 9`);
    assert.match(r.npm, /--prefix \S+\/\.sweep-playwright playwright@1\.64\.0$/m, 'beside the upload, never in it');
    assert.equal(r.uploads, '\nfindings.json\n', 'the report folder first, findings.json alone after it');
  }
  assert.match(read('ci/sweep-build.sh'), /if \[ "\$\{1:-\}" = factory \]; then\n {2}echo "== the Factory Center's layout check: nothing to build"\n {2}exit 0\n/);
});

// protects: RT_QA_DIR=none and --factory send the Factory Center's check with no secret, account or dev Supabase
test('#1261 the launcher: --factory or no QA folder, and the build config it sends then', () => {
  const launcher = read('ci/cloud-sweep.sh');
  assert.match(launcher, /\n {4}--factory\) factory=1; shift ;;\n/);
  assert.match(launcher, /\nqa=\$\(node \$rt\/lib\/product\.mjs qaDir\)\n\[ "\$qa" = none \] && factory=1\n/);
  assert.ok(launcher.indexOf('config.mjs project') < launcher.indexOf('factory=1\n'), 'Google Cloud off still stops it first');
  assert.match(launcher, /~_MODE=\$mode~_RT=\$rt~/);
  const strip = /^ {2}(awk '[^\n]*') "\$config" > "\$tmp\/factory\.yaml"$/m.exec(launcher)?.[1];
  assert.ok(strip, 'the lines that stay home');
  const r = spawnSync('bash', ['-c', `${strip} ci/cloudbuild-sweep.yaml`], { cwd: RT, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /QA_ACCOUNTS|supabase_dev|availableSecrets|ci-qa-accounts\/versions/);
  assert.ok(!placeholdersOf(r.stdout).includes('supabase_dev'), 'a deployment with no dev Supabase renders it');
  for (const step of ['sweep-build', 'sweep-run']) assert.match(r.stdout, new RegExp(`args: \\['\\$\\{_RT\\}/ci/${step}\\.sh', '\\$\\{_MODE\\}'\\]`), `${step} is handed the mode`);
  assert.match(r.stdout, /\n {2}_MODE: ''\n {2}_RT: rational-trains\n/);
});
