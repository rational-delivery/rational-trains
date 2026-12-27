import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { dispatcherWorktrees } from '../../lib/files.mjs';
import { systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { ledgerFile, MIGRATIONS, readLedger, readLeft } from '../../lib/update-migrations.mjs';
import { cronLine, placesOf, staleLine, taggedLines } from '../../train/dispatch-cron.mjs';
import { SCHEDULE, scheduleOf } from '../../lib/schedule.mjs';
import { migrateMachine, TICK_READER } from '../../train/update-migrate.mjs';
import { scheduleLine } from '../../train/watch/schedule-line.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tick-stale-2537-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const bin = path.join(dir, 'bin');
fs.mkdirSync(bin);
fs.writeFileSync(path.join(bin, 'systemctl'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
process.env.RT_PLATFORM_STANDIN = 'linux';

const KEY = '0.8.7 machine tick-minute';
const LIST = MIGRATIONS.filter((e) => e.machine.includes('tick-minute'));
const NIGHTLY = '17 3 * * * /x/nightly.sh  # rt nightly tests';
const SHAPES = [
  { what: "a named deployment's rt-dispatcher-<deployment> worktree, the system a product's folder", deployment: 'shop', root: path.dirname(systemRoot()) },
  { what: "the system's own repository, the system at its root", deployment: 'rational-trains', root: systemRoot() },
  { what: "a product's first deployment, the system a product's folder", deployment: null, root: path.dirname(systemRoot()) },
];
let serial = 0;
const run = () => ({ status: 0, stdout: 'done\n', stderr: '', error: null });

/** @template T @param {string} root @param {() => T} fn @returns {T} */
function under(root, fn) {
  const was = process.env.RT_PRODUCT_ROOT;
  process.env.RT_PRODUCT_ROOT = root;
  try {
    return fn();
  } finally {
    if (was === undefined) delete process.env.RT_PRODUCT_ROOT;
    else process.env.RT_PRODUCT_ROOT = was;
  }
}

/** A deployment on 0.8.6 whose crontab holds `line(c, checkout)`, as the older --install wrote it. @param {{ deployment: string | null, root: string }} shape @param {(c: any, checkout: string) => string} [line] */
function deployed({ deployment, root }, line = (c) => `${SCHEDULE}${cronLine(c).slice(scheduleOf(deployment).length)}`) {
  const base = path.join(dir, `case-${++serial}`);
  const home = path.join(base, 'home');
  const checkout = path.join(base, 'product');
  fs.mkdirSync(checkout, { recursive: true });
  const tabFile = path.join(base, 'tab');
  const crontab = path.join(base, 'crontab');
  fs.writeFileSync(crontab, `#!/bin/sh\nif [ "$1" = "-l" ]; then cat '${tabFile}'; else cat > '${tabFile}'; fi\n`, { mode: 0o755 });
  const env = { ...process.env, HOME: home, RT_TICKS_HOME: undefined, RT_DEPLOYMENT: deployment ?? '', RT_PRODUCT_ROOT: checkout, DISPATCH_CRONTAB: crontab, DISPATCH_LOG: undefined, DISPATCH_WORKTREE: undefined, RT_SERVICES_STAND_IN: '1' };
  const c = placesOf({ env, home, checkout: () => checkout, deployment });
  const ledger = ledgerFile(home, deployment);
  fs.mkdirSync(path.dirname(ledger), { recursive: true });
  fs.writeFileSync(ledger, `${JSON.stringify({ migrated: '0.8.6', applied: {}, history: [] })}\n`);
  under(root, () => fs.writeFileSync(tabFile, `${NIGHTLY}\n${line(c, checkout)}\n`));
  const tab = () => fs.readFileSync(tabFile, 'utf8');
  const stale = () => under(root, () => staleLine(c, taggedLines(tab(), deployment)));
  /** @param {boolean} newer an activation that sets the marker, as 0.8.7's does @param {{ from: string, to: string }} range */
  const update = (newer, range) => migrateMachine({ ...range, env: newer ? { ...env, [TICK_READER]: '1' } : env, run, held: true, list: LIST });
  return { c, checkout, ledger, tab, stale, update, own: () => under(root, () => `${NIGHTLY}\n${cronLine(c)}\n`) };
}

for (const shape of SHAPES) {
  // protects: every deployment's update to 0.8.7 by its older updater left a person a re-install of the line it had just moved
  test(`#2537 ${shape.what}: the older activation's tick-minute step leaves the line its check reads, the next update moves it, and each reads as current`, () => {
    const d = deployed(shape);
    const before = d.tab();
    const older = d.update(false, { from: '0.8.6', to: '0.8.7' });
    assert.equal(older.ok, true, older.why ?? older.lines.join('\n'));
    assert.equal(d.tab(), before, 'the line as the older release installed it, at 4-59/20, which its own check reads');
    assert.equal(d.stale(), null);
    assert.deepEqual(older.left.filter((l) => l.includes('tick-minute')), [], 'nothing for a person');
    const moves = scheduleOf(shape.deployment) !== SCHEDULE;
    assert.equal(KEY in readLeft(d.ledger), moves, 'kept open for the next machine step only where there is a minute to move');
    if (moves) assert.ok(older.lines.includes(`${KEY}: the tick stays at ${SCHEDULE}, which this update's older check reads as its own: the next update moves it to ${scheduleOf(shape.deployment)}`), older.lines.join('\n'));

    const newer = d.update(true, { from: '0.8.7', to: '0.8.8' });
    assert.equal(newer.ok, true, newer.why ?? newer.lines.join('\n'));
    assert.equal(d.tab(), d.own(), "the line at the deployment's own minute, its words kept");
    assert.equal(d.stale(), null);
    assert.equal(typeof readLedger(d.ledger).applied[KEY], 'string');
    assert.equal(KEY in readLeft(d.ledger), false);
  });
}

// protects: a check that, to read the moved line as current, stops naming a line that runs another worktree
test('#2537 a line that runs another deployment\'s or an old path\'s dispatch.sh is still named stale, before and after the move', () => {
  const shape = SHAPES[0];
  const others = [(/** @type {string} */ checkout) => dispatcherWorktrees(checkout, 'other')[0], (/** @type {string} */ checkout) => dispatcherWorktrees(checkout, 'shop')[1]];
  for (const worktree of others) {
    const d = deployed(shape, (c, checkout) => scheduleLine({ schedule: SCHEDULE, script: path.join(worktree(checkout), systemPrefix(), 'train/dispatch.sh'), log: c.cronLog, deployment: 'shop' }));
    assert.match(String(d.stale()), /^the crontab line does not run .+\/train\/dispatch\.sh: a person re-installs it/);
    assert.equal(d.update(true, { from: '0.8.6', to: '0.8.7' }).ok, true);
    assert.ok(d.tab().includes(`\n${scheduleOf('shop')} `), d.tab());
    assert.match(String(d.stale()), /^the crontab line does not run .+\/train\/dispatch\.sh: a person re-installs it/);
  }
});
