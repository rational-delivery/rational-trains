import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { OWN_PRODUCT_CONF } from '../../move/rehearse.mjs';
import { loadSettings, PRODUCT_FILE } from '../../lib/settings.mjs';
import { fingerprint, MANIFEST, TEXTS } from '../../train/setup/templates.mjs';
import { TEMPLATE_DIR, TEMPLATES } from '../../lib/issue-templates.mjs';
import { loadReleaseFiles } from '../../train/release-files.mjs';
import { trainRelease, withLateNotes } from '../../train/train-release.mjs';
import { carryOn, notesMoved, rehearses } from '../../train/setup/rehearsal-repos.mjs';
import { productSettings, productTextCheck } from './fixtures/product.mjs';

process.env.RT_VERSION_LINE = 'none';

const PLUGIN = (v) => `{\n  "name": "rational-trains",\n  "version": "${v}",\n  "description": "d"\n}\n`;
const ANCHOR = '<!-- new entries go directly below this line -->\n';
const NO_BASELINES = () => ({ run: 'stand-in', lowered: [], files: [], didNotRun: [], above: [], invalid: [] });
const tmp = (prefix) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));

const CONF = tmp('rt-1422-conf-');
after(() => fs.rmSync(CONF, { recursive: true, force: true }));
fs.writeFileSync(path.join(CONF, 'rational-trains.product.conf'), OWN_PRODUCT_CONF);
const OWN = loadSettings({ env: {}, root: null, localDir: null, repoRoot: CONF });
const ROOT_RELEASE = loadReleaseFiles({ fact: (key) => OWN.get(key) ?? null });
const PRODUCT_RELEASE = loadReleaseFiles({ fact: (key) => productSettings().get(key) ?? null });

/** main at `base`, a train branch with `notes` committed on it. */
function repo(base, branch, notes) {
  const dir = tmp('rt-1422-repo-');
  execFileSync('git', ['init', '-q', '--bare', 'origin.git'], { cwd: dir });
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  const g = (...a) => execFileSync('git', a, { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const w = (files) => {
    for (const [f, t] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(work, f)), { recursive: true });
      fs.writeFileSync(path.join(work, f), t);
    }
  };
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@t');
  g('config', 'user.name', 't');
  w(base);
  g('add', '-A');
  g('commit', '-qm', 'base');
  g('remote', 'add', 'origin', path.join(dir, 'origin.git'));
  g('push', '-q', 'origin', 'main');
  g('checkout', '-qb', branch);
  w(notes);
  g('add', '-A');
  g('commit', '-qm', 'cars');
  g('push', '-q', 'origin', branch);
  /** A car merged as the queue merges it, after the release commit. */
  const merge = (pr, from, files) => {
    g('checkout', '-qb', from);
    w(files);
    g('add', '-A');
    g('commit', '-qm', 'the car');
    g('checkout', '-q', branch);
    g('merge', '-q', '--no-ff', from, '-m', `Merge pull request #${pr} from o/${from}`, '-m', 'the car');
    g('push', '-q', 'origin', branch);
  };
  return { dir, work, g, merge, read: (f) => fs.readFileSync(path.join(work, f), 'utf8') };
}

/** The notes of the made-up releases' breaking lines, which the release asks for (#2541). */
const HOP = [['0.7.5', 'A renamed setting'], ['0.7.5', 'A late rename'], ['0.1.4', 'A late rename']].map(([version, match]) => ({ version, match, id: match, kind: /** @type {const} */ ('new') }));

/** @param {ReturnType<typeof repo>} r */
function run(r, { train, body, cars, open = 'https://github.com/o/r/pull/900', fork = false, ...extra }) {
  const calls = [];
  const lines = [];
  const sh = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'gh') return args[1] === 'list' ? JSON.stringify([...(fork ? [{ url: 'https://github.com/o/r/pull/902', isCrossRepository: true }] : []), ...(open ? [{ url: open, isCrossRepository: false }] : [])]) : 'https://github.com/o/r/pull/901\n';
    return execFileSync(cmd, args, { cwd: r.work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  };
  const cwd = process.cwd();
  process.chdir(r.work);
  try {
    const out = trainRelease({ hopNotes: HOP, train, sh, lowerImpl: NO_BASELINES, readTrainImpl: () => ({ title: 'Autopilot train: Late', body, cars }), today: () => '2026-11-01', log: (l) => lines.push(l), ...extra });
    return { out, calls, lines, gh: calls.filter((c) => c[0] === 'gh').map((c) => c[2]) };
  } finally {
    process.chdir(cwd);
  }
}

const plan = (cars) => `| # | car |\n|---|---|\n${cars.map((c, i) => `| ${i + 1} | #${c}: x |`).join('\n')}\n`;
const ROOT_CHANGELOG = `# Rational Trains changelog\n\n${ANCHOR}\n## 0.7.4 — 2026-10-31\n\n- before\n`;
const ROOT = { 'VERSION': '0.7.4\n', '.claude-plugin/plugin.json': PLUGIN('0.7.4'), 'CHANGELOG.md': ROOT_CHANGELOG, 'changelog.d/README.md': 'fragments\n' };
const rootRun = (r, extra = {}) => run(r, { train: 2210, body: `**Short name:** Late\n**Version:** 0.7.5\n**Conductor model:** claude-opus-5-6\n\n${plan([613, 614, 615])}`, cars: [613, 614, 615], release: ROOT_RELEASE, prefix: '', ...extra });

/** @param {ReturnType<typeof repo>} r @param {string} commit */
const coAuthor = (r, commit) => r.g('log', '-1', '--format=%(trailers:key=Co-Authored-By,valueonly)', commit).trim();
const OPUS = 'Claude Opus 5.6 <noreply@anthropic.com>';

// protects: #1422 a car merged after the release commit lands in that version's one entry, once, by a second run alone
test('#1422 at the root: one run, a late car, a second run: one entry with every note; a third run changes nothing', () => {
  const r = repo(ROOT, 'train/0.7.5', { 'changelog.d/613.md': '**Change:** feature\n\n- **Statuses** (#613).\n', 'changelog.d/614.md': '**Change:** breaking\n\n- **A renamed setting** (#614).\n' });
  try {
    rootRun(r);
    const released = r.g('rev-parse', 'HEAD').trim();
    r.merge(950, 'fix/615-late', { 'changelog.d/615.md': '**Change:** breaking\n\n- **A late rename** (#615).\n- **Statuses** (#613).\n', 'src/late.mjs': 'x\n' });

    assert.throws(() => rootRun(r, { hopNotes: HOP.slice(0, 1) }), /^Error: 1 Breaking line\(s\) of 0\.7\.5 have no entry in HOP_NOTES .*: A late rename \(#615\)\. Add /, '#2541: a late note is held to its hop note too');
    const dry = rootRun(r, { dryRun: true, today: () => '2026-11-02' });
    assert.equal(dry.out.entry, '## 0.7.5 — 2026-11-01\n\nBreaking:\n\n- **A renamed setting** (#614).\n- **A late rename** (#615).\n\n- **Statuses** (#613).\n');
    assert.equal(r.g('status', '--porcelain'), '', 'a dry run writes nothing');

    const second = rootRun(r, { today: () => '2026-11-02' });
    assert.ok(second.lines.some((l) => l.startsWith(`== v0.7.5: its release commit ${released.slice(0, 8)} is on train/0.7.5 already; this run adds the notes merged since, #615 (changelog.d/615.md), to its entries`)), second.lines.join('\n'));
    assert.equal(r.read('CHANGELOG.md'), ROOT_CHANGELOG.replace(ANCHOR, `${ANCHOR}\n${dry.out.entry}`));
    assert.equal(r.read('VERSION'), '0.7.5\n');
    assert.equal(r.read('.claude-plugin/plugin.json'), PLUGIN('0.7.5'));
    assert.deepEqual(fs.readdirSync(path.join(r.work, 'changelog.d')), ['README.md']);
    assert.equal(r.g('rev-list', '--count', `${released}..HEAD`).trim(), '3', 'the car, its merge and one release commit');
    assert.equal(r.g('log', '-1', '--format=%s').trim(), 'v0.7.5 release: train #2210, Late; the notes merged since: #615');
    assert.deepEqual([released, 'HEAD'].map((c) => coAuthor(r, c)), [OPUS, OPUS], "#2593: both release commits name the train's conductor model");
    assert.equal(r.g('rev-parse', 'HEAD').trim(), r.g('rev-parse', 'origin/train/0.7.5').trim());
    assert.deepEqual(second.gh, ['list'], 'the open PR is reused, never a second one');
    assert.equal(second.out.url, 'https://github.com/o/r/pull/900');

    const head = r.g('rev-parse', 'HEAD').trim();
    const third = rootRun(r, { open: '' });
    assert.equal(r.g('rev-parse', 'HEAD').trim(), head);
    assert.equal(r.read('CHANGELOG.md').match(/^## 0\.7\.5 — /gm)?.length, 1);
    assert.deepEqual([third.out.url, third.gh], ['https://github.com/o/r/pull/901', ['list', 'create']], 'a first run whose PR was not opened gets it now');
    const forked = [rootRun(r, { fork: true }), rootRun(r, { fork: true, open: '' })];
    assert.deepEqual(forked.map((f) => f.out.url), ['https://github.com/o/r/pull/900', 'https://github.com/o/r/pull/901'], "a fork's branch of the train's name is never its release");
    assert.deepEqual(rootRun(r, { dryRun: true }).gh, []);
    assert.ok(third.lines.includes(`== v0.7.5's release commit ${released.slice(0, 8)} is on train/0.7.5, and no note was merged since: nothing to add`), third.lines.join('\n'));
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

const TEMPLATE_FILES = (text) => ({ [MANIFEST]: '{}\n', ...Object.fromEntries(TEMPLATES.flatMap((t) => [TEMPLATE_DIR, TEXTS].map((d) => [`${d}/${t}`, `${t}: ${text}\n`]))) });

// protects: #1500 a car merged after the release commit at the root ships its template change with the release
test('#1500 at the root: a late car\'s template change is written into the shipped texts and fingerprinted under the version', () => {
  const r = repo({ ...ROOT, ...TEMPLATE_FILES('first') }, 'train/0.7.5', { 'changelog.d/613.md': '**Change:** fix\n\n- **A fix** (#613).\n' });
  try {
    rootRun(r);
    const late = `${TEMPLATE_DIR}/${TEMPLATES[0]}`;
    r.merge(955, 'fix/615-template', { 'changelog.d/615.md': '**Change:** fix\n\n- **A template** (#615).\n', [late]: 'late text\n' });
    rootRun(r, { today: () => '2026-11-02' });
    assert.equal(r.read(`${TEXTS}/${TEMPLATES[0]}`), 'late text\n');
    const released = JSON.parse(r.read(MANIFEST))[TEMPLATES[0]].released;
    assert.equal(released[fingerprint('late text\n')], '0.7.5');
    assert.equal(released[fingerprint(`${TEMPLATES[0]}: first\n`)], '0.7.5');
    assert.equal(r.g('status', '--porcelain'), '');
    assert.match(r.g('show', '--name-only', '--format=', 'HEAD'), new RegExp(`${TEXTS}/${TEMPLATES[0]}`));
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

// protects: [2075-31a6bb] at the root no run, first, late or dry, migrates or commits the system's own product file
test('[2075-31a6bb] at the root: the release and its late commit leave the product file as it is, and say so', () => {
  const r = repo({ ...ROOT, [PRODUCT_FILE]: 'RT_VERSION_LINE=none\n' }, 'train/0.7.5', { 'changelog.d/613.md': '**Change:** fix\n\n- **A fix** (#613).\n' });
  const asked = [];
  const productMigration = (o) => (asked.push(o), { text: 'RT_OWNERS=someone\n', changed: ['RT_OWNERS=someone written'] });
  const said = (lines) => assert.ok(lines.some((l) => l.startsWith(`== ${PRODUCT_FILE}: left as it is: the system's own repository`)), lines.join('\n'));
  try {
    said(rootRun(r, { dryRun: true, productMigration }).lines);
    said(rootRun(r, { productMigration }).lines);
    r.merge(956, 'fix/615-migration', { 'changelog.d/615.md': '**Change:** fix\n\n- **A migration** (#615).\n' });
    said(rootRun(r, { dryRun: true, productMigration }).lines);
    assert.equal(r.g('status', '--porcelain'), '', 'a dry run writes nothing');
    said(rootRun(r, { productMigration }).lines);
    assert.deepEqual(asked, []);
    assert.equal(r.read(PRODUCT_FILE), 'RT_VERSION_LINE=none\n');
    assert.equal(r.g('status', '--porcelain'), '');
    assert.equal(r.g('log', '--format=', '--name-only', 'origin/main..HEAD', '--', PRODUCT_FILE), '');
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

// protects: #1422 a late fragment of a car outside the train, or a late car with no note, never slips into the release
test('#1422 a late note of no car of the train is refused, and a late car with no note is held, the tree left clean', () => {
  const r = repo(ROOT, 'train/0.7.5', { 'changelog.d/613.md': '**Change:** fix\n\n- **A fix** (#613).\n' });
  try {
    rootRun(r);
    r.merge(951, 'fix/616-stray', { 'changelog.d/616.md': '**Change:** fix\n\n- **A stray** (#616).\n' });
    for (const dryRun of [true, false]) assert.throws(() => rootRun(r, { dryRun }), /changelog\.d\/616\.md, merged since v0\.7\.5's release commit \w{8}, names no car of #2210 \(its plan table, its sub-issues\)/);
    assert.equal(r.g('status', '--porcelain'), '');
    r.g('rm', '-q', 'changelog.d/616.md');
    r.g('commit', '-qm', 'the stray note out');
    r.merge(952, 'fix/615-quiet', { 'src/quiet.mjs': 'x\n' });
    assert.throws(() => rootRun(r, { dryRun: true }), /no fragment for #615, #616, merged into train\/0\.7\.5/);
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

test('#1422 withLateNotes: no line twice, a breaking note under its lead, the system-only line replaced by the app\'s', () => {
  assert.equal(withLateNotes('## 1.0.0 — d\n\n- a\n', ['**Change:** breaking\n\n- b\n'], { kinds: true }), '## 1.0.0 — d\n\nBreaking:\n\n- b\n\n- a\n');
  assert.equal(withLateNotes('## 1.0.0 — d\n\nBreaking:\n\n- b\n', ['**Change:** fix\n\n- a\n- b\n'], { kinds: true }), '## 1.0.0 — d\n\nBreaking:\n\n- b\n\n- a\n');
  assert.equal(withLateNotes('## 0.5.1.0 — d\n\n- No change to the app: Rational Trains 0.1.4 (see `x`).\n', ['- **Flags** (#606).\n']), '## 0.5.1.0 — d\n\n- **Flags** (#606).\n');
  assert.equal(withLateNotes('## 0.5.1.0 — d\n\n- **Flags** (#606).\n', ['- **Flags** (#606).\n']), '## 0.5.1.0 — d\n\n- **Flags** (#606).\n');
});

/** A stand-in record command: writes `file` at the root, or stages a new file and fails. @param {string} file @param {{ fail?: boolean }} [o] */
const recordOf = (file, { fail = false } = {}) => ({ head, root }) => {
  fs.writeFileSync(path.join(root, file), `${head}\n`);
  if (fail) execFileSync('git', ['add', file], { cwd: root });
  return { code: fail ? 3 : 0, timedOut: false, seconds: 0.1, minutes: 1, log: 'record.log', tail: ['the record ran'] };
};

// protects: [2116-f1e6b0] main merged in after the release with no new note leaves the record at the old head, which the product's gate refuses
test('[2116-f1e6b0] a moved head with no new note: the record is made again in a commit of its own; once there, nothing more', () => {
  const r = repo(ROOT, 'train/0.7.5', { 'changelog.d/613.md': '**Change:** fix\n\n- **A fix** (#613).\n' });
  try {
    rootRun(r, { record: null });
    fs.writeFileSync(path.join(r.work, 'hotfix.mjs'), 'x\n');
    r.g('add', 'hotfix.mjs');
    r.g('commit', '-qm', 'a hotfix from main');
    r.g('push', '-q', 'origin', 'train/0.7.5');
    const moved = r.g('rev-parse', 'HEAD').trim();
    const dry = rootRun(r, { dryRun: true, record: 'make record' });
    assert.ok(dry.lines.includes(`== would run RT_RELEASE_RECORD (make record) on ${moved}`), dry.lines.join('\n'));
    assert.equal(r.g('rev-parse', 'HEAD').trim(), moved, 'a dry run commits nothing');
    const again = rootRun(r, { record: 'make record', recordRun: recordOf('record.txt') });
    assert.ok(again.lines.includes(`== the product's record (RT_RELEASE_RECORD): record.txt, of ${moved}`), again.lines.join('\n'));
    assert.equal(r.g('log', '-1', '--format=%s').trim(), `v0.7.5 release: train #2210, Late; the product's record of ${moved.slice(0, 12)}`);
    assert.equal(coAuthor(r, 'HEAD'), OPUS, '#2593');
    assert.equal(r.g('show', 'HEAD:record.txt'), `${moved}\n`);
    assert.equal(r.g('rev-parse', 'HEAD').trim(), r.g('rev-parse', 'origin/train/0.7.5').trim());
    const head = r.g('rev-parse', 'HEAD').trim();
    const third = rootRun(r, { record: 'make record', recordRun: recordOf('record.txt') });
    assert.equal(r.g('rev-parse', 'HEAD').trim(), head, 'the record commit is the last release commit: nothing moved');
    assert.ok(third.lines.some((l) => l.endsWith('and no note was merged since: nothing to add')), third.lines.join('\n'));
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

// protects: [2116-68a6e8] a refusal after the record, or a failed record that staged a new file, leaving the tree dirty for the next run
test('[2116-68a6e8] a refusal after the record leaves the tree clean, and a failed record that staged a new file is taken out', async () => {
  const textCheck = await productTextCheck();
  const r = repo({ ...PRODUCT, 'CHANGELOG.md': '# Changelog, no anchor\n' }, 'train/0.5.1', { 'changelog.d/606.md': '- **Flags** (#606).\n' });
  const body = `**Short name:** Late\n**Version:** 0.5.1\n\n${plan([606])}\n## What's new\n\nNothing you can see changed.\n`;
  const sideRun = (extra = {}) => run(r, { train: 1751, body, cars: [606], release: PRODUCT_RELEASE, prefix: 'rational-trains/', line: [0, 5], copy: false, textCheck, record: 'make record', ...extra });
  try {
    assert.throws(() => sideRun({ recordRun: recordOf('record.txt') }), /anchor/);
    assert.equal(r.g('status', '--porcelain'), '', 'the record never ran: the texts are made first');
    fs.writeFileSync(path.join(r.work, 'CHANGELOG.md'), PRODUCT['CHANGELOG.md']);
    r.g('commit', '-qam', 'the anchor back');
    r.g('push', '-q', 'origin', 'train/0.5.1');
    assert.throws(() => sideRun({ recordRun: recordOf('staged.txt', { fail: true }) }), /exited 3 after 0\.1 s; the release stops before any write, nothing committed, the record's files taken out again \(staged\.txt\)/);
    assert.equal(r.g('status', '--porcelain'), '');
    assert.equal(fs.existsSync(path.join(r.work, 'staged.txt')), false);
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

// protects: [2116-1bb3ee] a late product note's `**Change:**` line added to the released entry as a literal line
test('[2116-1bb3ee] withLateNotes drops a late product note\'s kind line and keeps its bullets', () => {
  assert.equal(withLateNotes('## 1.0.0.0 — d\n\n- a\n', ['**Change:** feature\n\n- b\n  - under b\n']), '## 1.0.0.0 — d\n\n- a\n- b\n  - under b\n');
});

// protects: [1838-37f1b5] a late car's sub-bullet or continuation line dropped because another car's note says the same words
test("#1838 withLateNotes: a repeated top-level line drops its note whole; another car's repeated sub-bullet or continuation line stays", () => {
  const entry = '## 1.0.0 — d\n\n- **A** (#613).\n  - Run `setup.sh --tables`.\n  on this machine.\n';
  const b = '- **B** (#615).\n  - Run `setup.sh --tables`.\n  on this machine.';
  assert.equal(withLateNotes(entry, [`${b}\n`]), `${entry}${b}\n`);
  assert.equal(withLateNotes(entry, ['- **A** (#613).\n  - Run `setup.sh --tables`.\n  - a detail\n', `${b}\n`, `${b}\n  - again\n`]), `${entry}${b}\n`, 'a repeated note goes whole, its lines under it with it');
  assert.equal(withLateNotes('## 1.0.0 — d\n\n- a\n  - same\n', ['**Change:** breaking\n\n- b\n  - same\n'], { kinds: true }), '## 1.0.0 — d\n\nBreaking:\n\n- b\n  - same\n\n- a\n  - same\n');
});

const RT_CHANGELOG = `# Rational Trains changelog\n\n${ANCHOR}\n## 0.1.3 — 2026-10-29\n\n- before\n`;
const PRODUCT = {
  'VERSION': '0.5.0.2\n',
  'apps/web/package.json': '{\n  "name": "app",\n  "version": "0.5.0"\n}\n',
  'apps/web/src/utils/changelog.generated.json': '["0.5.0.2"]\n',
  'CHANGELOG.md': `# Changelog\n\n${ANCHOR}\n## 0.5.0.2 — 2026-10-10\n\n- a hotfix\n`,
  'apps/web/src/content/release-notes.md': '<!--\n  rules\n-->\n\n## 0.5.0.2\n\nA fix.\n',
  'apps/web/scripts/generate-changelog.mjs': "import fs from 'node:fs';\nfs.writeFileSync('apps/web/src/utils/changelog.generated.json', JSON.stringify([fs.readFileSync('VERSION', 'utf8').trim()]) + '\\n');\n",
  'changelog.d/README.md': 'fragments\n',
  'rational-trains/VERSION': '0.1.3\n',
  'rational-trains/.claude-plugin/plugin.json': PLUGIN('0.1.3'),
  'rational-trains/CHANGELOG.md': RT_CHANGELOG,
  'rational-trains/changelog.d/README.md': 'fragments\n',
};

// protects: #1422 beside a product, both late notes join their own side's entry, both versions kept, the client's notes untouched
test('#1422 beside a product: a late product note and a late system note join their entries, both versions kept', async () => {
  const textCheck = await productTextCheck();
  const r = repo(PRODUCT, 'train/0.5.1', { 'changelog.d/606.md': '- **Flags** (#606).\n', 'rational-trains/changelog.d/613.md': '**Change:** fix\n\n- **A fix** (#613).\n' });
  const body = `**Short name:** Late\n**Version:** 0.5.1\n\n${plan([606, 613, 607, 615])}\n## What's new\n\nNothing you can see changed.\n`;
  const sideRun = (extra = {}) => run(r, { train: 1751, body, cars: [606, 613, 607, 615], release: PRODUCT_RELEASE, prefix: 'rational-trains/', line: [0, 5], copy: false, textCheck, ...extra });
  try {
    sideRun();
    const whatsNew = r.read('apps/web/src/content/release-notes.md');
    r.merge(953, 'fix/607-late', { 'changelog.d/607.md': '- **Late flags** (#607).\n' });
    r.merge(954, 'fix/615-late', { 'rational-trains/changelog.d/615.md': '**Change:** breaking\n\n- **A late rename** (#615).\n' });
    const second = sideRun();
    assert.match(r.read('CHANGELOG.md'), /-->\n\n## 0\.5\.1\.0 — 2026-11-01\n\n- \*\*Flags\*\* \(#606\)\.\n- \*\*Late flags\*\* \(#607\)\.\n\n## 0\.5\.0\.2/);
    assert.equal(r.read('rational-trains/CHANGELOG.md'), RT_CHANGELOG.replace(ANCHOR, `${ANCHOR}\n## 0.1.4 — 2026-11-01\n\nBreaking:\n\n- **A late rename** (#615).\n\n- **A fix** (#613).\n`));
    assert.deepEqual([r.read('VERSION'), r.read('rational-trains/VERSION'), r.read('apps/web/src/content/release-notes.md')], ['0.5.1.0\n', '0.1.4\n', whatsNew]);
    assert.equal(r.g('status', '--porcelain'), '');
    assert.equal(r.g('log', '-1', '--format=%s').trim(), 'v0.5.1.0 release: train #1751, Late; the notes merged since: #607, #615');
    assert.deepEqual(second.gh, ['list']);
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

// protects: [1838-573e64] the owner's --system-bump dropped in silence by a late run beside a product
test('#1838 beside a product, a late run asked for a system bump says it is not applied where the release numbered the system, and applies it where not', async () => {
  const textCheck = await productTextCheck();
  const body = `**Short name:** Late\n**Version:** 0.5.1\n\n${plan([606, 613, 615])}\n## What's new\n\nNothing you can see changed.\n`;
  const sideRun = (r, extra = {}) => run(r, { train: 1751, body, cars: [606, 613, 615], release: PRODUCT_RELEASE, prefix: 'rational-trains/', line: [0, 5], copy: false, textCheck, ...extra });
  const said = (lines) => lines.filter((l) => l.includes('--system-bump'));
  const numbered = repo(PRODUCT, 'train/0.5.1', { 'changelog.d/606.md': '- **Flags** (#606).\n', 'rational-trains/changelog.d/613.md': '**Change:** fix\n\n- **A fix** (#613).\n' });
  const unnumbered = repo(PRODUCT, 'train/0.5.1', { 'changelog.d/606.md': '- **Flags** (#606).\n' });
  try {
    sideRun(numbered);
    numbered.merge(957, 'fix/615-late', { 'rational-trains/changelog.d/615.md': '**Change:** fix\n\n- **A late fix** (#615).\n' });
    const line = "!! --system-bump minor is not applied: v0.5.1.0's release numbered Rational Trains 0.1.4 already, and a late run adds to that entry with its number kept";
    assert.deepEqual(said(sideRun(numbered, { dryRun: true, systemBump: 'minor' }).lines), [line]);
    assert.deepEqual(said(sideRun(numbered, { systemBump: 'minor' }).lines), [line]);
    assert.equal(numbered.read('rational-trains/VERSION'), '0.1.4\n');
    assert.match(numbered.read('rational-trains/CHANGELOG.md'), /## 0\.1\.4 — 2026-11-01\n\n- \*\*A fix\*\* \(#613\)\.\n- \*\*A late fix\*\* \(#615\)\.\n/);

    sideRun(unnumbered);
    unnumbered.merge(958, 'fix/615-late', { 'rational-trains/changelog.d/615.md': '**Change:** fix\n\n- **A late fix** (#615).\n' });
    assert.deepEqual(said(sideRun(unnumbered, { systemBump: 'minor' }).lines), [], 'the system released now takes the bump');
    assert.equal(unnumbered.read('rational-trains/VERSION'), '0.2.0\n');
  } finally {
    for (const r of [numbered, unnumbered]) fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

// protects: [1838-cc224c] a false "not merged" warning for a fragment naming a PR merged into main that the branch merged in
test("#1838 a fragment naming a PR merged into main, main then merged into the branch, is not warned of; a guessed PR still is", () => {
  const r = repo(ROOT, 'train/0.7.5', { 'changelog.d/613.md': '**Change:** fix\n\n- **A fix** (#613, PR #1744).\n- **A guess** (#613, PR #1999).\n' });
  try {
    r.g('checkout', '-q', 'main');
    r.g('checkout', '-qb', 'fix/1744-hot');
    fs.writeFileSync(path.join(r.work, 'hot.mjs'), 'x\n');
    r.g('add', 'hot.mjs');
    r.g('commit', '-qm', 'the hotfix');
    r.g('checkout', '-q', 'main');
    r.g('merge', '-q', '--no-ff', 'fix/1744-hot', '-m', 'Merge pull request #1744 from o/fix/1744-hot', '-m', 'the hotfix');
    r.g('push', '-q', 'origin', 'main');
    r.g('checkout', '-q', 'train/0.7.5');
    r.g('merge', '-q', '--no-ff', 'main', '-m', "Merge branch 'main' into train/0.7.5");
    r.g('push', '-q', 'origin', 'train/0.7.5');
    const { lines } = rootRun(r, { dryRun: true });
    assert.deepEqual(lines.filter((l) => l.includes('names PR #')), ['!! changelog.d/613.md names PR #1999, which is not merged into train/0.7.5: a number guessed before the PR existed? correct the fragment before the release']);
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

// protects: #1422 a release check goes on in its scratch when the candidate moved in its notes alone, and says why when it cannot
test('#1422 the release check: notes alone since its commit, it goes on at the new head; anything else, it says why', () => {
  const r = repo({ 'VERSION': '0.7.5\n', 'CHANGELOG.md': ROOT_CHANGELOG, 'changelog.d/615.md': '- late\n' }, 'train/0.7.5', { 'changelog.d/README.md': 'fragments\n' });
  const said = [];
  const io = { run: (file, args) => spawnSync(file, args, { encoding: 'utf8' }), say: (l) => said.push(l) };
  try {
    const built = r.g('rev-parse', 'HEAD').trim();
    const kept = { check: true, repos: [], system: { name: 'n', repo: 'o/n', dir: 'd', initial: '0.7.4', target: '0.7.5', commit: built } };
    fs.writeFileSync(path.join(r.work, 'CHANGELOG.md'), `${ROOT_CHANGELOG}- late\n`);
    r.g('rm', '-q', 'changelog.d/615.md');
    r.g('commit', '-qam', 'the late note');
    const notes = r.g('rev-parse', 'HEAD').trim();
    assert.equal(rehearses(io, kept, r.work, null), false);
    const moved = notesMoved(io, kept, r.work, null);
    assert.deepEqual(moved, { from: built, to: notes, files: ['CHANGELOG.md', 'changelog.d/615.md'] });
    carryOn(io, moved, kept, '/s');
    assert.deepEqual([kept.system.commit, kept.system.built, rehearses(io, kept, r.work, null)], [notes, built, true]);
    assert.equal(said[0], `== the candidate moved from ${built.slice(0, 12)} to ${notes.slice(0, 12)} in its notes alone (CHANGELOG.md, changelog.d/615.md): the check goes on, its releases built at ${built.slice(0, 12)}`);

    fs.writeFileSync(path.join(r.work, 'late.mjs'), 'x\n');
    r.g('add', 'late.mjs');
    r.g('commit', '-qm', 'code');
    const code = notesMoved(io, kept, r.work, null);
    assert.deepEqual(code, { why: `the candidate changed more than its notes since ${notes.slice(0, 12)}: late.mjs` });
    carryOn(io, code, kept, '/s');
    assert.equal(said[1], `rehearsal: the release check in /s cannot go on for this candidate: the candidate changed more than its notes since ${notes.slice(0, 12)}: late.mjs`);
    assert.equal(kept.system.commit, notes, 'a check that cannot go on is not moved');
    assert.deepEqual(notesMoved(io, kept, r.work, '0.7.6'), { why: 'it rehearses v0.7.5, and the candidate is v0.7.6' });
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});
