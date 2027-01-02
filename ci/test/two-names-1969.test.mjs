import { NAMES_ENV } from '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { itemPlace } from '../../lib/boundary.mjs';
import { systemRepo } from '../../lib/product.mjs';
import { ENV_FILE, loadSettings, PRODUCT_FILE } from '../../lib/settings.mjs';
import { COPY_FILE, FACTORY_REPO, OLD_PUBLIC_SOURCES, PUBLIC_SOURCE, SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { ledgerFile, MIGRATIONS, moveSources, readLedger, sourceMoves } from '../../lib/update-migrations.mjs';
import { assetNames, MANIFEST, SUMS } from '../../train/release-artifact.mjs';
import { DEFAULT_SOURCE } from '../../train/setup/bootstrap.mjs';
import { catalog, CLAUDE_SETTINGS } from '../../lib/plugin-settings.mjs';
import { whereItStands } from '../../train/update-changes.mjs';
import { migrateSettings } from '../../train/update-migrate.mjs';
import { runCommand } from '../../train/update-trial.mjs';
import { update } from '../../train/update.mjs';
import { copySystem } from './fixtures/product.mjs';
import { branchPr, OWN_PR } from './fixtures/gh-answers.mjs';

const ROOT = systemRoot();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'two-names-1969-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
for (const k of ['GIT_AUTHOR', 'GIT_COMMITTER']) Object.assign(process.env, { [`${k}_NAME`]: 't', [`${k}_EMAIL`]: 't@t' });
const [OLD, NEW] = ['0.7.47', '0.8.0'];
// #2197: the public source's name in 0.8.0, which this release's update moves on
const PUBLIC_0_8_0 = OLD_PUBLIC_SOURCES[0];
const CAT = catalog();
const read = (/** @type {string} */ f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null);
const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const sourceOf = (/** @type {string} */ root) => /^source (\S+)$/m.exec(String(read(path.join(root, COPY_FILE))))?.[1];
const marketOf = (/** @type {string} */ root) => JSON.parse(String(read(path.join(root, CLAUDE_SETTINGS)))).extraKnownMarketplaces[CAT.marketplace].source;
const settingsText = (/** @type {string} */ repo, /** @type {string} */ ref) => `${JSON.stringify({ extraKnownMarketplaces: { [CAT.marketplace]: { source: { source: 'github', repo, ref } } }, enabledPlugins: { [CAT.key]: true } }, null, 2)}\n`;

/** Each module that reads a repository's name, and the one it reads: every other module reads neither. */
const SIDES = {
  'lib/instructions.mjs': 'factory',
  'train/deployment.mjs': 'factory',
  'train/update.mjs': 'factory',
  'train/setup/templates.mjs': 'factory',
  'train/ops/node/glossary.mjs': 'factory',
  'lib/code-host/github/doctor.mjs': 'factory',
  'lib/lay.mjs': 'public',
  'train/update-pin.mjs': 'public',
  'train/rt-skill.mjs': 'public',
  'lib/product.mjs': 'public',
  'train/pin-start.mjs': 'public',
  'train/reproduce.mjs': 'public',
  'train/setup/bootstrap.mjs': 'public',
  'train/setup/bootstrap-pin.mjs': 'public',
  'quality/train-reviews.mjs': 'public',
  'quality/history.mjs': 'public',
  'train/setup/steps/95-proof.mjs': 'public',
  'train/ops/node/star-source.mjs': 'public',
  'move/publish.mjs': 'public',
  'ci/macos-check.mjs': 'public',
  'lib/update-migrations.mjs': 'both',
  'train/queue-artifacts.mjs': 'both',
  'quality/published.mjs': 'both',
  'lib/plugin-refresh.mjs': 'both',
  'ci/system-smoke.mjs': 'both',
};
const NAMES = { factory: ['FACTORY_REPO'], public: ['PUBLIC_SOURCE'], both: ['FACTORY_REPO', 'PUBLIC_SOURCE'] };
const SKIP = new Set(['node_modules', 'test', 'fixtures']);

/** The system's code outside its tests, from its root. @param {string} at @returns {string[]} */
const code = (at = '') =>
  fs.readdirSync(path.join(ROOT, at), { withFileTypes: true }).flatMap((e) => {
    const rel = at ? `${at}/${e.name}` : e.name;
    if (e.isDirectory()) return e.name.startsWith('.') || SKIP.has(e.name) ? [] : code(rel);
    return /\.(?:mjs|cjs|js)$/.test(e.name) ? [rel] : [];
  });

// protects: [1969-bf0bec] a module reading a repository's name no one assigned to a side, the old SYSTEM_REPO read again, or a name written out past system-root.mjs
test('[1969-bf0bec] every reader of the two names is listed with its side, and one unlisted, the old name, or a name written out fails', () => {
  const found = /** @type {Record<string, string[]>} */ ({});
  const written = [];
  const old = [];
  for (const rel of code()) {
    if (rel === 'lib/system-root.mjs') continue;
    const text = String(read(path.join(ROOT, rel)));
    const names = ['FACTORY_REPO', 'PUBLIC_SOURCE'].filter((n) => new RegExp(`(?<![\\w$])${n}(?![\\w$])`).test(text));
    if (names.length) found[rel] = names;
    if (/(?<![\w$])SYSTEM_REPO(?![\w$])/.test(text)) old.push(rel);
    if (OLD_PUBLIC_SOURCES.reduce((t, name) => t.split(`'${name}'`).join(''), text).includes(FACTORY_REPO)) written.push(rel);
  }
  assert.deepEqual(old, [], 'SYSTEM_REPO names neither side: take FACTORY_REPO or PUBLIC_SOURCE');
  assert.deepEqual(written, [], 'a repository is named in lib/system-root.mjs alone');
  const unlisted = Object.keys(found).filter((rel) => !(rel in SIDES));
  assert.deepEqual(unlisted, [], 'a new reader chooses its side: add it to SIDES, and its row to the boundary page');
  for (const [rel, side] of Object.entries(SIDES)) assert.deepEqual(found[rel], NAMES[/** @type {keyof typeof NAMES} */ (side)], `${rel} reads the ${side} side`);
  const page = String(read(path.join(ROOT, 'docs/designs/rational-trains-boundary.md')));
  for (const rel of Object.keys(SIDES)) assert.ok(page.includes(`\`${rel}\``), `${rel}: the boundary page's table names it`);
  assert.deepEqual([FACTORY_REPO, PUBLIC_SOURCE, DEFAULT_SOURCE], ['omicron-soft/rational-trains', 'rational-delivery/rational-trains', PUBLIC_SOURCE], 'a new installation lays its copy from the public source');
});

/** A copy-holding product at `version` recorded from `source`, its plugin pinned there. @param {string} tag @param {{ source?: string, product?: string, version?: string }} [o] */
function fixture(tag, { source = FACTORY_REPO, product = 'RT_APP_DIR=.\nRT_VERSION_LINE=0.5\n', version = OLD } = {}) {
  const base = fs.mkdtempSync(path.join(dir, `${tag}-`));
  const [root, home] = ['product', 'home'].map((n) => path.join(base, n));
  for (const d of [path.join(root, SYSTEM_FOLDER), path.join(root, '.claude'), home]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(root, SYSTEM_FOLDER, 'VERSION'), `${version}\n`);
  fs.writeFileSync(path.join(root, COPY_FILE), `source ${source}\ncommit 0123456789abcdef0123456789abcdef01234567\n${'a'.repeat(64)}  ${SYSTEM_FOLDER}/VERSION\n`);
  fs.writeFileSync(path.join(root, CLAUDE_SETTINGS), settingsText(source, `v${version}`));
  fs.writeFileSync(path.join(root, PRODUCT_FILE), product);
  fs.writeFileSync(path.join(root, ENV_FILE), '');
  return { root, env: { ...NAMES_ENV, HOME: home, RT_PRODUCT_ROOT: root } };
}
const readers = { journal: () => [], run: () => ({ status: 1, stdout: '', stderr: 'no code host in this test' }) };
const settle = (/** @type {ReturnType<typeof fixture>} */ f, from = OLD, to = NEW) => migrateSettings({ root: f.root, from, to, env: f.env, readers });
/** A stand-in gh: each repository's release tags, any CHANGELOG. @param {Record<string, string[]>} tags */
const tagsGh = (tags) => (/** @type {string[]} */ args) => {
  const url = String(args.find((a) => a.startsWith('repos/')));
  const repo = Object.keys(tags).find((r) => url === `repos/${r}/git/matching-refs/tags/v`);
  if (repo) return tags[repo].map((v) => `refs/tags/v${v}`).join('\n');
  if (/contents\/CHANGELOG\.md\?ref=v/.test(url)) return `# Changelog\n\n## ${NEW} — 2026-12-03\n\n- **The two names** (#1969).\n`;
  throw new Error(`gh: unexpected ${args.join(' ')}`);
};

// protects: [1969-a03cd7] an update that leaves an installed copy or its marketplace on the factory, moves them twice, moves a fork, or stops taking --source of the factory
test('[1969-a03cd7] the update across 0.8.0 moves the record and the marketplace to the public source, once; --source still takes the factory', () => {
  assert.deepEqual(sourceMoves(OLD, NEW), [[FACTORY_REPO, PUBLIC_0_8_0]]);
  assert.deepEqual([sourceMoves(NEW, '0.8.1'), sourceMoves('0.7.46', OLD)], [[], []], 'only the update that crosses 0.8.0');
  assert.ok(MIGRATIONS.some((e) => e.version === NEW && e.source), 'the move is a migration entry of 0.8.0');
  const f = fixture('across');
  const r = settle(f);
  assert.deepEqual([sourceOf(f.root), marketOf(f.root)], [PUBLIC_0_8_0, { source: 'github', repo: PUBLIC_0_8_0, ref: `v${NEW}` }], 'the record, and the marketplace at the pin');
  assert.ok([COPY_FILE, CLAUDE_SETTINGS].every((file) => r.files.includes(file)), 'both ride the update\'s PR');
  assert.ok(r.steps.includes(`${COPY_FILE}: its source moved to ${PUBLIC_0_8_0} (was ${FACTORY_REPO})`), r.steps.join('\n'));
  const record = read(path.join(f.root, COPY_FILE));
  assert.deepEqual(moveSources(f.root, sourceMoves(OLD, NEW)), { files: [], steps: [] }, 'once: a second pass moves nothing');
  fs.writeFileSync(path.join(f.root, SYSTEM_FOLDER, 'VERSION'), `${NEW}\n`);
  const later = settle(f, NEW, '0.8.1');
  assert.deepEqual([read(path.join(f.root, COPY_FILE)), later.files.includes(COPY_FILE), marketOf(f.root).repo], [record, false, PUBLIC_0_8_0], 'a later update moves nothing');
  const fork = fixture('fork', { source: 'example-owner/example-system' });
  settle(fork);
  assert.deepEqual([sourceOf(fork.root), marketOf(fork.root).repo], ['example-owner/example-system', 'example-owner/example-system'], "another repository's copy stays");

  const gh = tagsGh({ [FACTORY_REPO]: [OLD, NEW, '0.8.1'], [PUBLIC_0_8_0]: [NEW] });
  assert.deepEqual([whereItStands({ root: f.root, gh, source: FACTORY_REPO, env: f.env }).source, whereItStands({ root: f.root, gh, source: FACTORY_REPO, env: f.env }).latest], [FACTORY_REPO, '0.8.1'], '--source of the factory reads its tags');
  assert.equal(whereItStands({ root: f.root, gh, env: f.env }).source, PUBLIC_0_8_0, 'with none named, the record');
  const back = whereItStands({ root: f.root, gh, to: OLD, env: f.env });
  assert.deepEqual([back.source, back.down, back.to], [FACTORY_REPO, true, OLD], 'a rollback below the move goes through the factory, no --source asked');
});

// protects: [1969-0807fb] an existing product's items moved to the public source, an explicit value rewritten, or a new installation with none set left without a system side
test('[1969-0807fb] RT_SYSTEM_REPO of the factory keeps filing there, none keeps items in the product, and only a new installation with none set files into the public source', () => {
  const sys = 'rational-trains/train/gate.sh fails on a fresh clone';
  const files = ['rational-trains/train/gate.sh', 'apps/web/src/a.jsx', COPY_FILE];
  const placeOf = (/** @type {ReturnType<typeof fixture>} */ f) => itemPlace([sys], { files, systemRepo: systemRepo({ settings: loadSettings({ env: f.env, root: f.root, repoRoot: f.root }) }) });
  const base = 'RT_APP_DIR=.\nRT_VERSION_LINE=0.5\n';
  for (const [tag, product, repo] of [
    ['factory', `${base}RT_SYSTEM_REPO=${FACTORY_REPO}\n`, FACTORY_REPO],
    ['none', `${base}RT_SYSTEM_REPO=none\n`, null],
    ['unset', base, null],
  ]) {
    const f = fixture(`items-${tag}`, { product: String(product) });
    settle(f);
    assert.deepEqual(placeOf(f).repo, repo, `${tag}: an existing installation, through the 0.8.0 update`);
    if (tag !== 'unset') assert.ok(String(read(path.join(f.root, PRODUCT_FILE))).includes(`RT_SYSTEM_REPO=${tag === 'none' ? 'none' : FACTORY_REPO}\n`), `${tag}: kept as set`);
  }
  const fresh = fixture('items-new', { source: PUBLIC_SOURCE, version: NEW });
  assert.deepEqual(placeOf(fresh), { repo: PUBLIC_SOURCE, label: 'rational-trains' }, 'a new installation with none set: the public source');
});

const BIN = path.join(dir, 'bin');
fs.mkdirSync(BIN);
for (const tool of ['systemctl', 'crontab']) fs.writeFileSync(path.join(BIN, tool), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
process.env.PATH = `${BIN}${path.delimiter}${process.env.PATH}`;
const [RENAMED, AS] = ['RT_CODEX_PLAN_USD', 'RT_CODEX_PLAN_DOLLARS'];
const ENV_TEXT = `# this machine runs this deployment\nRT_PRIMARY_FOLLOWS_MAIN=yes\n${RENAMED}=100\n`;
const SYSTEM = copySystem(path.join(dir, 'system'), { tests: false });
git(SYSTEM, 'init', '-q', '-b', 'main');
/** @param {string} version @param {object[]} entries */
const release = (version, entries) => {
  const edit = (/** @type {string} */ rel, /** @type {(t: string) => string} */ change) => fs.writeFileSync(path.join(SYSTEM, rel), change(String(read(path.join(SYSTEM, rel)))));
  edit('lib/update-migrations.mjs', (t) => t.replace(/^export const MIGRATIONS = .*$/m, `export const MIGRATIONS = Object.freeze(${JSON.stringify(entries)});`));
  if (entries.length) edit('lib/settings.mjs', (t) => t.replace(`variable: '${RENAMED}',`, `variable: '${AS}', was: '${RENAMED}',`));
  fs.writeFileSync(path.join(SYSTEM, 'VERSION'), `${version}\n`);
  fs.writeFileSync(path.join(SYSTEM, 'CHANGELOG.md'), `# Changelog\n\n## ${version} — 2026-12-03\n\n- **Release ${version}** (#1969).\n`);
  git(SYSTEM, 'add', '-A');
  git(SYSTEM, 'commit', '-qm', version);
  git(SYSTEM, 'tag', '-a', `v${version}`, '-m', version);
};
release(OLD, []);
release(NEW, [{ version: NEW, settings: { renamed: [[RENAMED, AS]], removed: [] }, machine: [] }, { version: NEW, settings: { renamed: [], removed: [] }, machine: [], source: [FACTORY_REPO, PUBLIC_0_8_0] }]);

const PRODUCT_URL = 'https://github.com/example-owner/example-product.git';
const ORIGIN = path.join(dir, 'origin.git');
const seed = path.join(dir, 'seed');
fs.cpSync(fileURLToPath(new URL('fixtures/blank-product', import.meta.url)), seed, { recursive: true });
fs.appendFileSync(path.join(seed, PRODUCT_FILE), 'RT_AUTOPILOT_DECIDED=full 2026-12-01\nRT_TEST_ONE=none\n');
git(seed, 'init', '-q', '-b', 'main');
const first = spawnSync(process.execPath, [path.join(ROOT, 'ci/copy-refresh.mjs'), '--root', seed, '--to', `v${OLD}`, '--source', FACTORY_REPO, '--from', SYSTEM], { encoding: 'utf8' });
assert.equal(first.status, 0, first.stderr);
fs.mkdirSync(path.join(seed, '.claude'));
fs.writeFileSync(path.join(seed, CLAUDE_SETTINGS), settingsText(FACTORY_REPO, `v${OLD}`));
git(seed, 'add', '-A');
git(seed, 'commit', '-qm', `the copy at ${OLD} from the factory, the plugin pinned`);
git(dir, 'init', '-q', '--bare', '-b', 'main', ORIGIN);
git(seed, 'push', '-q', ORIGIN, 'main');

function product() {
  const base = fs.mkdtempSync(path.join(dir, 'case-'));
  const [origin, repo, home, wt] = ['origin.git', 'product', 'home', 'dispatcher'].map((n) => path.join(base, n));
  git(dir, 'clone', '-q', '--bare', ORIGIN, origin);
  git(dir, 'clone', '-q', origin, repo);
  git(repo, 'remote', 'set-url', 'origin', PRODUCT_URL);
  git(repo, 'config', `url.${origin}.insteadOf`, PRODUCT_URL);
  fs.writeFileSync(path.join(repo, ENV_FILE), ENV_TEXT);
  fs.appendFileSync(path.join(repo, '.git', 'info', 'exclude'), `${ENV_FILE}\n`);
  fs.mkdirSync(path.join(home, '.config', 'rt-train'), { recursive: true });
  git(repo, 'worktree', 'add', '-q', '--detach', wt, 'origin/main');
  const env = { ...process.env, HOME: home, DISPATCH_CHECKOUT: repo, DISPATCH_WORKTREE: wt, DISPATCH_CRONTAB: path.join(BIN, 'crontab') };
  for (const k of ['DISPATCH_STATE_DIR', 'RT_DEPLOYMENT', 'RT_CLAUDE_ACCOUNTS', 'CLAUDE_CONFIG_DIR', 'RT_PRODUCT_ROOT']) delete env[k];
  return { base, origin, repo, home, wt, env };
}

/** The factory holds both releases, the public source only the new one; a PR merges into the bare origin. @param {ReturnType<typeof product>} p */
function github(p) {
  const g = { merged: false, head: '', tags: /** @type {string[]} */ ([]) };
  const tags = { [FACTORY_REPO]: [`v${OLD}`, `v${NEW}`], [PUBLIC_0_8_0]: [`v${NEW}`] };
  /** @type {Record<string, (args: string[]) => string>} */
  const opened = {
    merge: () => {
      const tmp = fs.mkdtempSync(path.join(p.base, 'merge-'));
      git(tmp, 'clone', '-q', p.origin, '.');
      git(tmp, 'merge', '-q', '--no-ff', '-m', 'Merge', `origin/${g.head}`);
      git(tmp, 'push', '-q', 'origin', 'main');
      g.merged = true;
      return '';
    },
    view: (args) => (args.includes(OWN_PR) ? branchPr(g) : g.merged ? 'MERGED\n' : 'OPEN\n'),
  };
  g.gh = (/** @type {string[]} */ args) => {
    const url = args.find((a) => a.startsWith('repos/'));
    const repo = Object.keys(tags).find((r) => url === `repos/${r}/git/matching-refs/tags/v`);
    if (repo) return (g.tags.push(repo), tags[repo].map((t) => `refs/tags/${t}`).join('\n'));
    const at = url && /contents\/CHANGELOG\.md\?ref=(v[\d.]+)$/.exec(url)?.[1];
    if (at) return git(SYSTEM, 'show', `${at}:CHANGELOG.md`);
    if (args[0] === 'pr' && args[1] === 'create') return ((g.head = args[args.indexOf('--head') + 1]), 'https://github.com/example-owner/example-product/pull/7\n');
    const answer = args[0] === 'pr' && opened[args[1]];
    if (answer) return answer(args);
    const viewed = args[0] === 'release' && args[1] === 'view' ? args[args.indexOf('--repo') + 1] : null;
    if (viewed && tags[viewed]?.includes(args[2])) return JSON.stringify({ isDraft: false, assets: [...assetNames(args[2].slice(1)), MANIFEST, SUMS].map((name) => ({ name })) });
    throw new Error(`gh: unexpected ${args.join(' ')}`);
  };
  return g;
}

/** Each checkout's loader stands in for its deployment check; the plugin's refresh is only recorded. @param {string[][]} refreshes */
const machineRun = (refreshes) => (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {object} */ options = {}) => {
  const tool = String(args[0] ?? '');
  if (tool.endsWith('train/deployment.mjs')) {
    const root = String(args.at(-1));
    const r = runCommand(process.execPath, [path.join(root, fs.existsSync(path.join(root, SYSTEM_FOLDER)) ? SYSTEM_FOLDER : '', 'lib/settings.mjs'), '--show'], options);
    return { status: r.status === 0 ? 0 : 1, stdout: `  ${r.status === 0 ? '✅ the settings load' : `❌ the settings load: ${r.stderr.trim().split('\n')[0]}`}\n`, stderr: '' };
  }
  if (tool.endsWith('ci/system-smoke.mjs')) return { status: 0, stdout: 'system smoke: ok, 7 checks\n', stderr: '' };
  if (tool.endsWith('train/update-health.mjs')) return { status: 0, stdout: `${JSON.stringify({ verdict: 'health_passed', line: 'health: passed', paused: null })}\n`, stderr: '' };
  if (tool.endsWith('lib/plugin-refresh.mjs') && args.includes('--refresh')) return (refreshes.push(args), { status: 0, stdout: "the plugin's refresh to its pin: followed\n", stderr: '' });
  return runCommand(cmd, args, options);
};

/** @param {ReturnType<typeof product>} p @param {ReturnType<typeof github>} g @param {string} to */
async function go(p, g, to) {
  const out = /** @type {string[]} */ ([]);
  const refreshes = /** @type {string[][]} */ ([]);
  const code = await update({ root: p.repo, gh: g.gh, run: machineRun(refreshes), env: p.env, home: p.home, deployment: null, from: SYSTEM, sync: () => null, log: (l) => out.push(l), yes: true, to });
  return { code, text: out.join('\n'), refreshes };
}
const onMain = (/** @type {ReturnType<typeof product>} */ p) => {
  const show = (/** @type {string} */ rel) => git(p.origin, 'show', `main:${rel}`);
  return { version: show(`${SYSTEM_FOLDER}/VERSION`), source: /^source (\S+)$/m.exec(show(COPY_FILE))?.[1], market: JSON.parse(show(CLAUDE_SETTINGS)).extraKnownMarketplaces[CAT.marketplace].source };
};

// protects: [1969-a03cd7] the grill's walk: a rollback from the public 0.8.0 that cannot reach 0.7.47, or asks the person for the factory, or leaves the record, the marketplace or the migrated settings on 0.8.0's
test('[1969-a03cd7] factory 0.7.47 → public 0.8.0 → factory 0.7.47: the record, the marketplace and the settings go there and back, no --source given', async () => {
  const p = product();
  const up = await go(p, github(p), `v${NEW}`);
  assert.equal(up.code, 0, up.text);
  assert.deepEqual(onMain(p), { version: NEW, source: PUBLIC_0_8_0, market: { source: 'github', repo: PUBLIC_0_8_0, ref: `v${NEW}` } }, up.text);
  assert.equal(read(path.join(p.repo, ENV_FILE)), ENV_TEXT.replace(`${RENAMED}=`, `${AS}=`), up.text);
  git(p.repo, 'pull', '-q', '--ff-only', 'origin', 'main');

  const g = github(p);
  const down = await go(p, g, `v${OLD}`);
  assert.equal(down.code, 0, down.text);
  assert.ok(g.tags.length > 0 && g.tags.every((r) => r === FACTORY_REPO), `the factory's tags alone: ${g.tags.join(', ')}`);
  assert.deepEqual(onMain(p), { version: OLD, source: FACTORY_REPO, market: { source: 'github', repo: FACTORY_REPO, ref: `v${OLD}` } }, down.text);
  assert.equal(read(path.join(p.repo, ENV_FILE)), ENV_TEXT, 'the migrated settings, byte for byte');
  assert.equal(readLedger(ledgerFile(p.home, null)).migrated, OLD, down.text);
  assert.ok(down.text.includes(`the rollback's source: ${CLAUDE_SETTINGS}: ${CAT.marketplace} moved to ${FACTORY_REPO} (was ${PUBLIC_0_8_0})`), down.text);
  const [teammates, left] = down.text.split('What your teammates do:\n')[1]?.split('What is left for you:\n') ?? [];
  assert.ok(teammates?.includes(`claude plugin marketplace add ${FACTORY_REPO}@v${OLD}`), `#2073: a teammate's plugin moves back by hand on their own machine: ${down.text}`);
  assert.equal(left?.trim(), 'nothing', `nothing for a person on this machine: ${down.text}`);
  assert.deepEqual(down.refreshes.map((a) => a.slice(1, 3)), [['--refresh', '--rollback']], "this machine's own, by the updater's refresh");
});
