// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { FACTORY_REPO, PUBLIC_SOURCE, systemRoot } from '../../lib/system-root.mjs';
import { parseTaboo } from '../../lib/taboo.mjs';
import { INSTALL_FILES } from '../../move/paths.mjs';
import { main as publish, RECORDER_LIMIT_MS } from '../../move/publish.mjs';
import { DORA_WANT, doraRow, doraRows } from '../../quality/check-views/dora.mjs';
import { body, pinZone } from '../../quality/check-views/fixture.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { timeZone } from '../../lib/config.mjs';
import { recordPublished } from '../../quality/published.mjs';
import { CALL_LIMIT_MS } from '../../train/release-queue.mjs';

const PUBLISHED = { '1.0.1': '2026-11-02T12:00:00Z', '1.0.2': '2026-11-03T12:00:00Z', '1.0.10': '2026-11-04T12:00:00Z' };
const SUBJECTS = { '1.0.1': 'Merge pull request #101 from o/train/1.0.1\n\nv1.0.1 train', '1.0.2': 'v1.0.2, tagged by hand (#77)', '1.0.10': 'Merge pull request #110 from o/train/1.0.10' };
const pageOf = (version) => `https://github.com/${PUBLIC_SOURCE}/releases/tag/v${version}`;

/** The public source's releases, a draft and a tag of no release among them, and the factory's tagged commits. */
function forge(args) {
  const [noun, verb, tag] = args;
  if (noun === 'release' && args.includes(PUBLIC_SOURCE)) {
    if (verb === 'list') return JSON.stringify([...Object.keys(PUBLISHED).reverse().map((v) => `v${v}`), 'nightly', 'v1.0.11'].map((tagName) => ({ tagName, isDraft: tagName === 'v1.0.11' })));
    if (verb === 'view') return JSON.stringify({ isDraft: false, isImmutable: true, assets: [], url: pageOf(tag.slice(1)), publishedAt: PUBLISHED[tag.slice(1)] });
  }
  const version = Object.keys(SUBJECTS).find((v) => args.includes(`repos/${FACTORY_REPO}/commits/refs/tags/v${v}`));
  if (!version) throw new Error(`the stand-in gh has no ${args.join(' ')}`);
  const by = { name: 'o', email: 'o@example.invalid', date: PUBLISHED[version] };
  return JSON.stringify({ sha: 'a'.repeat(40), parents: [], author: null, commit: { message: SUBJECTS[version], author: by, committer: by } });
}

/** One run of the recorder on a journal that holds `held`; the rows it wrote and what it said. */
async function recorded(held, o = {}) {
  const db = fixtureJournal({ rows: { car_events: held } });
  const [written, said, stamps] = [[], [], []];
  try {
    await recordPublished({ post: true, repo: FACTORY_REPO, off: false, gh: forge, queryImpl: async (sql) => db.query(sql), recordImpl: async ({ car_events }, stamp) => (written.push(...car_events), stamps.push(stamp), { ok: true, written: {} }), token: () => 't', log: (l) => said.push(l), ...o });
    return { written, said, stamps };
  } finally {
    db.close();
  }
}

// protects: a release recorded twice, on another PR or at another moment than its own, or a tag no PR merged stopping the rest (integration)
test('[2607-88fc7f] the recorder writes one published event per public release the journal lacks, on its release PR', async () => {
  const first = await recorded([]);
  assert.deepEqual(
    first.written.map((r) => [r.event_id, r.stage, r.pr, r.ts, r.detail, r.link]),
    [['1.0.1', 101], ['1.0.10', 110]].map(([v, pr]) => [`${pr}:published:${v}`, 'published', pr, new Date(PUBLISHED[v]).toISOString(), `${v}: published on ${PUBLIC_SOURCE}`, pageOf(v)]),
  );
  assert.deepEqual(first.said.filter((l) => l.startsWith('!!')), [`!! 1.0.2 is published on ${PUBLIC_SOURCE} and not recorded: the commit of ${FACTORY_REPO}'s v1.0.2 names no pull request`]);

  assert.deepEqual(first.stamps, [{ version: null, provenance: null }], "an old release's ride gains no system version from the recorder's checkout");
  assert.deepEqual((await recorded(first.written)).written, []);
  assert.deepEqual((await recorded([], { post: false })).written, [], 'without --post it only prints');
  await assert.rejects(recorded([], { recordImpl: async () => ({ ok: false, error: 'no such table' }) }), /the journal was not written: no such table/);
  const never = () => assert.fail('another repository\'s journal is neither read nor written');
  assert.match((await recorded([], { repo: 'example-owner/example-repo', gh: never, queryImpl: never, recordImpl: never })).said.join('\n'), /^== no publication recorded: .* this journal is example-owner\/example-repo's$/);
});

const AUTHOR = '1234567+owner@users.noreply.github.com';
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** A tagged checkout, the bare repository each URL of the public source leads to, and a forge that makes the release once. */
function publishing(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2607-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const [repo, target, exclude] = ['source', 'public.git', 'exclude.json'].map((n) => path.join(dir, n));
  const files = {
    ...Object.fromEntries(Object.keys(INSTALL_FILES).map((f) => [f, `${f}\n`])),
    VERSION: '1.2.3\n',
    'package.json': '{ "name": "made-up" }\n',
    '.claude-plugin/marketplace.json': JSON.stringify({ name: 'made-up', plugins: [{ name: 'rational-trains', source: './' }] }),
    'lib/boundary.mjs': 'export {};\n',
  };
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  }
  fs.writeFileSync(exclude, '{ "exclude": [] }');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '-A', '-f');
  git(repo, 'commit', '-q', '--no-verify', '-m', 'v1.2.3');
  git(repo, 'tag', '-a', 'v1.2.3', '-m', 'v1.2.3');
  git(dir, 'init', '-q', '--bare', target);
  // No URL of GitHub is reached: the public source's is the bare repository, and https is off.
  const env = { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: `url.${target}.insteadOf`, GIT_CONFIG_VALUE_0: `https://github.com/${PUBLIC_SOURCE}.git`, GIT_CONFIG_KEY_1: 'protocol.https.allow', GIT_CONFIG_VALUE_1: 'never' };
  const was = Object.keys(env).map((k) => [k, process.env[k]]);
  Object.assign(process.env, env);
  t.after(() => {
    for (const [k, v] of was) if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  });
  const [steps, limits] = [[], []];
  const gh = (args) => {
    const [noun, verb] = args;
    if (args.includes('.full_name')) return { status: 0, stdout: PUBLIC_SOURCE, stderr: '' };
    if (noun === 'api') return { status: 0, stdout: git(target, 'rev-parse', 'v1.2.3^{commit}'), stderr: '' };
    if (verb === 'create') steps.push('released');
    if (verb === 'view' && !steps.includes('released')) return { status: 1, stdout: '', stderr: 'release not found' };
    return { status: 0, stdout: verb === 'list' ? '[]' : '{ "isDraft": false, "isImmutable": true, "assets": [] }', stderr: '' };
  };
  /** @param {string[]} to @param {number} exit the recorder's */
  const run = (to, exit) => {
    const lines = [];
    const child = (_node, args, o) => (steps.push(args), limits.push(o.timeout), { status: exit, stdout: '== recorded\n', stderr: exit ? '== quality data: down\n!! published: the journal is down\n' : '' });
    const io = { log: (l) => lines.push(l), error: (l) => lines.push(l), gitleaks: () => [], gh, child, taboo: parseTaboo(JSON.stringify({ patterns: [{ id: 'made-up', regex: '\\bZORBLAX\\b' }] }), 'made-up patterns') };
    return { code: publish(['--tag', 'v1.2.3', '--author', AUTHOR, '--repo', repo, '--exclude', exclude, ...to], io), lines };
  };
  return { run, steps, limits, target };
}

// protects: a publication nobody records, one recorded before its release is out, or a journal that is down failing a publish that stands (integration)
test('[2607-7ac8fc] a publish on the public source runs the recorder once the release is out, and its failure is one line', (t) => {
  const { run, steps, limits } = publishing(t);
  const r = run([], 1);
  assert.equal(r.code, 0, r.lines.join('\n'));
  assert.deepEqual(steps, ['released', [path.join(systemRoot(), 'quality/published.mjs'), '--post']]);
  assert.deepEqual(r.lines.filter((l) => l.startsWith('!!')), [`!! the publication is not in the journal (published: the journal is down); the publish stands: node ${path.join(systemRoot(), 'quality/published.mjs')} --post`]);
  assert.ok(r.lines.includes('== recorded'), 'what the recorder said is passed on');
  assert.deepEqual(limits, [RECORDER_LIMIT_MS]);
  assert.ok(RECORDER_LIMIT_MS <= CALL_LIMIT_MS.other / 5, "a recorder that hangs ends well before the queue's limit on the publish it rides on");
});

// protects: a trial publish on this machine's own bare repository written into the journal as a release (integration)
test('[2607-7ac8fc] a publish on a local bare repository runs no recorder', (t) => {
  const { run, steps, target } = publishing(t);
  const r = run(['--target', target], 0);
  assert.equal(r.code, 0, r.lines.join('\n'));
  assert.deepEqual(steps, ['released']);
});

const at = (hm) => `2026-11-${hm}:00.000Z`;
const CAR = { pr: 9, issue: 19 };
const NONE = null;

/**
 * One repository's releases, PRs 1, 2, …: the first carries the bug-fix car. `out` is when each reached its users: its publication, with
 * `: no production` beside it, or a product's marked live; null, merged and never out.
 * @param {string} repo @param {[branch: string, merged: string, out: string | null][]} releases @param {{ product?: boolean, reverted?: [pr: number, at: string], docsOnly?: number }} [o]
 */
function story(repo, releases, { product = false, reverted, docsOnly } = {}) {
  const base = (ts) => ({ repo, recorded_at: ts, source: 'fixture' });
  const event = (pr, stage, ts, detail) => ({ ...base(ts), event_id: `${pr}:${stage}`, pr, stage, ts, detail });
  return {
    cars: [
      { ...base(at('01T10:00')), pr: CAR.pr, car_issue: CAR.issue, train_issue: 10, branch: 'fix/19-x', opened_at: at('01T08:00'), merged_at: at('01T10:00'), set_bug_fix: true, set_locked_test: 'locked' },
      ...releases.map(([branch, merged], i) => ({ ...base(at(merged)), pr: i + 1, car_issue: 10 + i, version: `1.0.${i + 1}`, branch, opened_at: at(merged), merged_at: at(merged) })),
    ],
    car_events: releases.flatMap(([, merged, out], i) => [
      ...(product ? [] : [event(i + 1, 'production_verified', at(merged), `1.0.${i + 1}: no production`)]),
      ...(out ? [event(i + 1, product ? 'live' : 'published', at(out), product ? 'app (production)' : `1.0.${i + 1}: published on o/public`)] : []),
    ]),
    main_commits: reverted ? [{ ...base(at(reverted[1])), sha: 'r1', committed_at: at(reverted[1]), subject: `Revert "Merge pull request #${reverted[0]} from o/x"` }] : [],
    car_diffs: docsOnly ? [{ ...base(at('02T10:00')), pr: docsOnly, head: 'h', path: 'docs/a.md', status: 'modified', additions: 1, deletions: 0 }] : [],
    car_commits: docsOnly ? [{ ...base(at('02T10:00')), pr: docsOnly, head: 'h', sha: 'c', committed_at: at('02T10:00') }] : [],
  };
}

const RELEASE = ['train/1.0.1', '02T10:00', '02T12:00'];
const NEXT = ['train/1.0.2', '03T10:00', '03T12:00'];
const merged = ([branch, when]) => [branch, when, NONE];

/** What both views read of each story's car: v_locked_tests' three flags, and v_car_size_effect's moment and window. */
function read(stories) {
  const rows = {};
  for (const [name, [releases, o]] of Object.entries(stories)) for (const [table, list] of Object.entries(story(name, releases, o))) (rows[table] ??= []).push(...list);
  const db = fixtureJournal({ rows });
  const flags = (r, keys) => keys.filter((k) => ['true', '1'].includes(String(r[k])));
  try {
    const locked = db.query(`SELECT repo, in_production, settled, escaped FROM v_locked_tests WHERE car_issue = ${CAR.issue}`);
    const size = db.query(`SELECT repo, format_timestamp('%dT%H:%M', production_at) AS moment, settled, car_reverted, release_reverted, release_hotfix FROM v_car_size_effect__binned WHERE car_issue = ${CAR.issue}`);
    return {
      locked: Object.fromEntries(locked.map((r) => [r.repo, flags(r, ['in_production', 'settled', 'escaped']).join(' ')])),
      size: Object.fromEntries(size.map((r) => [r.repo, [r.moment, ...flags(r, ['settled', 'car_reverted', 'release_reverted', 'release_hotfix'])].filter(Boolean).join(' ')])),
    };
  } finally {
    db.close();
  }
}

// protects: a release that is only merged read as one its users have, so the A/B settles cars nobody has run yet, or never settles any (integration)
test("[2607-9d7d11] a factory's car is in production at its release's publication, and settled once the next release is published", () => {
  const { locked } = read({
    unpublished: [[merged(RELEASE), NEXT]],
    alone: [[RELEASE]],
    'next merged': [[RELEASE, merged(NEXT)]],
    'next published': [[RELEASE, NEXT]],
    'planned release published': [[RELEASE, ['feat/11-planned', '03T10:00', '03T12:00']]],
  });
  assert.deepEqual(locked, { unpublished: '', alone: 'in_production', 'next merged': 'in_production', 'next published': 'in_production settled', 'planned release published': 'in_production settled' });
});

const HOTFIX = ['fix/11-hot', '02T13:00', '02T14:00'];
const FACTORY = {
  'hotfix after': [[RELEASE, HOTFIX]],
  'hotfix after, the next vehicle merged before it': [[RELEASE, ['train/1.0.2', '02T12:30', '04T12:00'], HOTFIX]],
  'hotfix before': [[RELEASE, ['fix/11-hot', '02T11:00', '02T11:30']]],
  'hotfix unpublished': [[RELEASE, merged(HOTFIX)]],
  'hotfix of the next release': [[RELEASE, NEXT, ['fix/12-hot', '04T10:00', '04T12:00']]],
  'docs-only hotfix': [[RELEASE, HOTFIX], { docsOnly: 2 }],
  'car reverted after': [[RELEASE], { reverted: [CAR.pr, '02T13:00'] }],
  'car reverted before': [[RELEASE], { reverted: [CAR.pr, '02T11:00'] }],
  'release reverted after': [[RELEASE], { reverted: [1, '02T13:00'] }],
};

// protects: an escape the factory's figures never show, or a repair made before the release went out counted as one (integration)
test("[2607-b037b7] a factory's car escapes by a remediation hotfix or a revert after its release's publication, never before it", () => {
  const { locked } = read(FACTORY);
  assert.deepEqual(locked, {
    'hotfix after': 'in_production settled escaped',
    'hotfix after, the next vehicle merged before it': 'in_production settled escaped',
    'hotfix before': 'in_production',
    'hotfix unpublished': 'in_production',
    'hotfix of the next release': 'in_production settled',
    'docs-only hotfix': 'in_production settled',
    'car reverted after': 'in_production settled escaped',
    'car reverted before': 'in_production',
    'release reverted after': 'in_production settled escaped',
  });
});

// protects: the two reports disagreeing on when a release reached its users or what followed it (integration)
test("[2607-35aadc] v_car_size_effect dates a factory's release by its publication and reads the same windows", () => {
  assert.deepEqual(read({ ...FACTORY, unpublished: [[merged(RELEASE), NEXT]], 'next merged': [[RELEASE, merged(NEXT)]], 'next published': [[RELEASE, NEXT]] }).size, {
    'hotfix after': '02T12:00 settled release_hotfix',
    'hotfix after, the next vehicle merged before it': '02T12:00 settled release_hotfix',
    'hotfix before': '02T12:00',
    'hotfix unpublished': '02T12:00',
    'hotfix of the next release': '02T12:00 settled',
    'docs-only hotfix': '02T12:00 settled',
    'car reverted after': '02T12:00 settled car_reverted',
    'car reverted before': '02T12:00',
    'release reverted after': '02T12:00 settled release_reverted',
    unpublished: '',
    'next merged': '02T12:00',
    'next published': '02T12:00 settled',
  });
});

// protects: a product's figures moved by the factory's rule: its windows still follow the merges, and v_locked_tests' escape is the car's own revert alone (integration)
test('[2607-35aadc] a product with a production URL reads in both views what it read before', () => {
  const product = { product: true };
  const { locked, size } = read({
    'next merged': [[RELEASE, merged(NEXT)], product],
    hotfix: [[RELEASE, merged(HOTFIX)], product],
    'planned release': [[RELEASE, ['feat/11-planned', '03T10:00', '03T12:00']], product],
    'car reverted': [[RELEASE], { ...product, reverted: [CAR.pr, '02T13:00'] }],
    'release reverted': [[RELEASE], { ...product, reverted: [1, '02T13:00'] }],
    'not live': [[merged(RELEASE), NEXT], product],
    'no production, no publication': [[merged(RELEASE), merged(NEXT)]],
  });
  assert.deepEqual(locked, {
    'next merged': 'in_production settled',
    hotfix: 'in_production',
    'planned release': 'in_production',
    'car reverted': 'in_production settled escaped',
    'release reverted': 'in_production',
    'not live': '',
    'no production, no publication': '',
  });
  assert.deepEqual(size, {
    'next merged': '02T12:00 settled',
    hotfix: '02T12:00 settled release_hotfix',
    'planned release': '02T12:00',
    'car reverted': '02T12:00 settled car_reverted',
    'release reverted': '02T12:00 settled release_reverted',
    'not live': '',
    'no production, no publication': '',
  });
});

// protects: a published release left out of DORA, or put on the day of its merge; the BigQuery file's own text runs here, as it has no SQLite twin (integration)
test("[2607-5d93ae] v_dora_deploys gives check-views' fixture its deploy days, a no-production release its publication's", () => {
  const view = 'v_dora_deploys';
  const file = fs.readFileSync(path.join(systemRoot(), `quality/views/${view}.sql`), 'utf8');
  const text = body(pinZone({ [view]: file }, timeZone())[view])
    .replace(/`\{\{project\}\}\.\{\{dataset\}\}\.(\w+)`/g, '$1')
    .replace('* EXCEPT (train_kind, train_branch, train_issue)', 'pr, version, merged_at, train_era, no_production, production_at, repo')
    .replace(/DATE_TRUNC\(DATE\(([^()]+)\), ISOWEEK\)/, "date_trunc(date_tz($1), 'ISOWEEK')")
    .replace(/\bDATE\(/, 'date_tz(');
  const [cars_latest, trains_latest, car_events_latest] = ['cars_latest', 'trains_latest', 'car_events_latest'].map((name) => doraRows()[name].map((r) => ({ repo: 'o/r', ...r })));
  const published = car_events_latest.find((e) => e.stage === 'published');
  assert.ok(published && car_events_latest.some((e) => e.pr === published.pr && String(e.detail).endsWith(': no production')), 'the fixture carries a no-production release with a published event');
  const db = fixtureJournal({ asRows: { cars_latest, trains_latest, car_events_latest } });
  try {
    const rows = db.query(`SELECT pr, version, kind, train_era, no_production, format_timestamp('%Y-%m-%dT%H:%M:%SZ', production_at) AS production_at, day, week, deploys_day, deploys_week FROM (${text}) ORDER BY merged_at`);
    const bits = (row) => row.map((v) => (typeof v === 'boolean' ? Number(v) : v));
    assert.deepEqual(rows.map((r) => doraRow(r, view)), DORA_WANT[view].map(bits));
    assert.equal(rows.find((r) => Number(r.pr) === published.pr)?.production_at, published.ts);
  } finally {
    db.close();
  }
});
