// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ENV_FILE, isProductionUrl, loadSettings, PRODUCT_FILE, REGISTRY } from '../../lib/settings.mjs';
import { isProductLive, liveDetail, loadFacts, NO_PREVIEW, NO_PRODUCTION, OLD_PRODUCTION, PRODUCTION_MARK, previewProject, production, productLiveDetail } from '../../lib/product.mjs';
import { buildFailed, carLiveRows, closeCarried, noProduction, servesVersion, stampTrainCars } from '../../quality/prod-verify.mjs';
import { listPreviews, noPreviewDetail } from '../../train/preview-verify.mjs';
import { syncRows } from '../../quality/reviews.mjs';
import { rideBars } from '../../quality/ride.mjs';
import { renderCarSummary } from '../../quality/summary.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const NO_PROBES = { metadata: () => null, gcloud: () => null, gitRemote: () => null };
const facts = (values) => (key) => values[key] ?? null;
const UNSET = facts({});
const NONE_BOTH = facts({ productionUrl: 'none', previewProject: 'none' });
const OTHER = facts({ productionUrl: 'https://site.example.test/ page', previewProject: 'other-site' });
const cf = (project, extra = {}) => ({ app: { slug: 'cloudflare-workers-and-pages' }, name: `Cloudflare Pages: ${project}`, status: 'completed', conclusion: 'success', completed_at: '2026-10-25T10:00:00Z', details_url: `https://dash.cloudflare.com/${project}/1`, ...extra });

function checkout(product, env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1640-'));
  fs.mkdirSync(path.join(dir, '.git'));
  fs.writeFileSync(path.join(dir, PRODUCT_FILE), product);
  fs.writeFileSync(path.join(dir, ENV_FILE), '');
  const settings = loadSettings({ env, root: dir, repoRoot: dir, localDir: null, probes: NO_PROBES });
  return { dir, settings, facts: loadFacts({ env, settings }) };
}

test('#1640 the keys are registered facts at the project level, and their shapes hold', (t) => {
  for (const variable of ['RT_PRODUCTION_URL', 'RT_PREVIEW_PROJECT']) {
    const e = REGISTRY.find((r) => r.variable === variable);
    assert.ok(e, variable);
    assert.deepEqual([e.levels, e.productFact], [['project'], true], variable);
    assert.ok(e.what.length > 40 && e.readers.length > 1, `${variable} says what it is and who reads it`);
  }
  const first = checkout(`RT_PRODUCTION_URL=${OLD_PRODUCTION.url} ${OLD_PRODUCTION.proof}\nRT_PREVIEW_PROJECT=${OLD_PRODUCTION.project}\n`);
  t.after(() => fs.rmSync(first.dir, { recursive: true, force: true }));
  assert.deepEqual([first.facts.get('productionUrl'), first.facts.get('previewProject')], [`${OLD_PRODUCTION.url} ${OLD_PRODUCTION.proof}`, OLD_PRODUCTION.project]);
  for (const good of ['none', 'https://site.example.test/ page', 'https://a.example.test:8443/ bundle']) assert.ok(isProductionUrl(good), good);
  for (const bad of ['https://a.example.test/app/ bundle', 'https://site.example.test/', 'http://site.example.test/ page', 'https://site.example.test page', 'https://site.example.test/ served', "https://site.example.test/a'b/ page", 'https://site.example.test/  page']) assert.equal(isProductionUrl(bad), false, bad);
  for (const line of ['RT_PRODUCTION_URL=https://site.example.test/', 'RT_PREVIEW_PROJECT=Other_Site']) {
    const bad = checkout(`${line}\n`);
    t.after(() => fs.rmSync(bad.dir, { recursive: true, force: true }));
    const key = line.startsWith('RT_PRODUCTION_URL') ? 'productionUrl' : 'previewProject';
    assert.throws(() => bad.settings.get(key), /nor none/, line);
  }
});

test('#1640 unset and off are the old path, none is nothing, a value as written', (t) => {
  assert.deepEqual(production(UNSET), { url: OLD_PRODUCTION.url, proof: 'bundle' });
  assert.equal(previewProject(UNSET), OLD_PRODUCTION.project);
  assert.equal(production(NONE_BOTH), null);
  assert.equal(previewProject(NONE_BOTH), null);
  assert.deepEqual(production(OTHER), { url: 'https://site.example.test/', proof: 'page' });
  assert.equal(previewProject(OTHER), 'other-site');
  const off = checkout('RT_PRODUCTION_URL=none\nRT_PREVIEW_PROJECT=none\n', { RT_PRODUCT_FACTS: 'off' });
  t.after(() => fs.rmSync(off.dir, { recursive: true, force: true }));
  const fact = (k) => off.facts.get(k);
  assert.deepEqual([production(fact), previewProject(fact)], [production(UNSET), previewProject(UNSET)], 'off: the old path, whatever the file says');
});

test('#1640 the live detail: the first deployment as before, a named one marked, none no one', () => {
  assert.equal(liveDetail(OLD_PRODUCTION.project, { fact: UNSET, deployment: null }), OLD_PRODUCTION.project);
  assert.equal(liveDetail('example-org-github-io', { fact: UNSET, deployment: null }), 'example-org-github-io');
  assert.equal(liveDetail('other-site', { fact: OTHER, deployment: 'second' }), `other-site${PRODUCTION_MARK}`);
  assert.equal(liveDetail('landing', { fact: OTHER, deployment: 'second' }), 'landing');
  assert.equal(liveDetail('other-site', { fact: OTHER, deployment: null }), `other-site${PRODUCTION_MARK}`);
  assert.equal(liveDetail(OLD_PRODUCTION.project, { fact: UNSET, deployment: 'second' }), `${OLD_PRODUCTION.project}${PRODUCTION_MARK}`);
  assert.equal(productLiveDetail({ fact: UNSET, deployment: null }), OLD_PRODUCTION.project);
  assert.equal(productLiveDetail({ fact: OTHER, deployment: 'second' }), 'other-site (production)');
  assert.equal(productLiveDetail({ fact: NONE_BOTH, deployment: 'second' }), null);
  const live = (detail) => ({ stage: 'live', detail });
  assert.equal(isProductLive(live(OLD_PRODUCTION.project), OLD_PRODUCTION.project), true);
  assert.equal(isProductLive(live('landing'), OLD_PRODUCTION.project), false);
  assert.equal(isProductLive({ stage: 'merged', detail: OLD_PRODUCTION.project }, OLD_PRODUCTION.project), false);
  assert.equal(isProductLive(live(null), null), false, 'no Pages project: no live is the product\'s own, a null detail included');
  assert.equal(isProductLive(live(`${OLD_PRODUCTION.project} (production)`), OLD_PRODUCTION.project), true);
  assert.equal(isProductLive(live('other-site'), 'other-site'), true);
  assert.equal(isProductLive(live('landing (production)'), 'other-site'), false);
  const node = { number: 900, title: 'release', state: 'MERGED', headRefName: 'train/0.5.99', baseRefName: 'main', createdAt: '2026-10-25T09:00:00Z', mergedAt: '2026-10-25T09:30:00Z', mergeCommit: { oid: 'b'.repeat(40) }, closingIssuesReferences: { nodes: [] } };
  const runs = [cf(OLD_PRODUCTION.project), cf('example-org-github-io')];
  const details = (rows) => rows.filter((e) => e.stage === 'live').map((e) => [e.event_id, e.detail]);
  assert.deepEqual(details(syncRows(node, runs, { detailOf: (p) => liveDetail(p, { fact: UNSET, deployment: null }) }).events), [[`900:live:${OLD_PRODUCTION.project}`, OLD_PRODUCTION.project], ['900:live:example-org-github-io', 'example-org-github-io']], 'the first deployment, byte for byte');
  const lives = [{ project: 'other-site', ts: '2026-10-25T10:00:00Z', head: 'b'.repeat(40), link: null }, { project: 'landing', ts: '2026-10-25T10:01:00Z', head: 'b'.repeat(40), link: null }];
  assert.deepEqual(
    carLiveRows({ prs: [{ pr: 901, branch: 'feat/1-x' }], live: lives, recordedAt: '2026-10-25T11:00:00.000Z', detailOf: (p) => liveDetail(p, { fact: OTHER, deployment: 'second' }) }).map((e) => [e.event_id, e.detail]),
    [['901:live:other-site', 'other-site (production)'], ['901:live:landing', 'landing']],
    'a named deployment: its id as ever, its own project marked',
  );
});

test('#1640 the views read the mark the writers write, and the first deployment as before', () => {
  for (const [file, col] of [['v_cars.sql', 'detail'], ['v_trains.sql', 'ev.detail']]) {
    const sql = fs.readFileSync(path.join(systemRoot(), 'quality/views', file), 'utf8');
    assert.ok(sql.includes(`(${col} = '${OLD_PRODUCTION.project}' OR ENDS_WITH(${col}, '${PRODUCTION_MARK}'))`), file);
  }
});

test('#1640 production: the address and the proof are the product\'s', async () => {
  const asked = [];
  const site = (pages) => async (url) => (asked.push(url), { ok: true, status: 200, text: async () => pages[url] ?? '' });
  const first = site({ [OLD_PRODUCTION.url]: '<script src="/assets/index-abc.js">', [`${OLD_PRODUCTION.url}assets/index-abc.js`]: 'x="0.5.99.0"' });
  assert.deepEqual(await servesVersion('0.5.99', { fetchImpl: first, target: production(UNSET) }), { live: true, bundle: 'assets/index-abc.js' });
  assert.deepEqual(asked, [OLD_PRODUCTION.url, `${OLD_PRODUCTION.url}assets/index-abc.js`], 'the first product: its page, then its bundle, as before');
  asked.length = 0;
  const other = site({ 'https://site.example.test/': '<meta name="version" content="0.5.99.0">' });
  assert.deepEqual(await servesVersion('0.5.99.0', { fetchImpl: other, target: production(OTHER) }), { live: true, bundle: null });
  assert.deepEqual(await servesVersion('0.5.98.0', { fetchImpl: other, target: production(OTHER) }), { live: false, bundle: null });
  assert.deepEqual(asked, ['https://site.example.test/', 'https://site.example.test/'], 'the other product: its own page, nothing else');
  assert.deepEqual(await servesVersion('0.5.99', { fetchImpl: () => assert.fail('nothing to fetch'), target: production(NONE_BOTH) }), { live: false, bundle: null });
});

test('#1674 production: the proof needs an ok answer', async () => {
  const answer = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => body });
  const errorPage = async () => answer(503, '<meta name="version" content="0.5.99.0">');
  assert.deepEqual(await servesVersion('0.5.99.0', { fetchImpl: errorPage, target: production(OTHER) }), { live: false, bundle: null });
  assert.deepEqual(await servesVersion('0.5.99', { fetchImpl: errorPage, target: production(UNSET) }), { live: false, bundle: null });
  const badBundle = async (url) => (url.endsWith('.js') ? answer(404, 'x="0.5.99.0"') : answer(200, '<script src="/assets/index-abc.js">'));
  assert.deepEqual(await servesVersion('0.5.99', { fetchImpl: badBundle, target: production(UNSET) }), { live: false, bundle: 'assets/index-abc.js' });
});

test('#1640 the Pages project: builds and previews are the product\'s', () => {
  const failed = [cf(OLD_PRODUCTION.project, { conclusion: 'failure' }), cf('other-site', { conclusion: 'failure', details_url: 'https://dash.cloudflare.com/other-site/2' })];
  assert.equal(buildFailed(failed, previewProject(OTHER))?.link, 'https://dash.cloudflare.com/other-site/2');
  assert.equal(buildFailed([cf(OLD_PRODUCTION.project, { conclusion: 'failure' })], previewProject(OTHER)), null, "the first product's build is not the other product's");
  assert.equal(buildFailed(failed, previewProject(UNSET))?.link, `https://dash.cloudflare.com/${OLD_PRODUCTION.project}/1`);
  assert.equal(buildFailed(failed, previewProject(NONE_BOTH)), null);
  const calls = [];
  const run = (cmd, args) => (calls.push([cmd, ...args]), '[]');
  assert.deepEqual(listPreviews({ run, project: previewProject(OTHER) }), []);
  assert.deepEqual(calls, [['npx', 'wrangler', 'pages', 'deployment', 'list', '--project-name', 'other-site', '--environment', 'preview', '--json']]);
  assert.throws(() => listPreviews({ run: () => assert.fail('no wrangler'), project: previewProject(NONE_BOTH) }), /RT_PREVIEW_PROJECT=none/);
});

test('#1640 no production: the release ends at its merge, and its train\'s cars are filled', async () => {
  const ends = [];
  const lines = [];
  await noProduction({ version: '0.5.99', pr: '900' }, { endImpl: async (o) => ends.push(o), ledgerLines: async () => ['== ledger'], log: (l) => lines.push(l) });
  assert.match(lines[0], /^NO PRODUCTION: 0\.5\.99 ends at its merge/);
  assert.deepEqual(ends, [{ pr: 900, detail: `0.5.99: ${NO_PRODUCTION}`, link: null, key: 'release:0.5.99' }]);
  const release = { number: 703, title: 'v0.5.99.0 train: Pilot (#504)', state: 'MERGED', headRefName: 'train/0.5.99', baseRefName: 'main', createdAt: '2026-10-25T09:00:00Z', mergedAt: '2026-10-25T09:30:00Z', mergeCommit: { oid: 'a'.repeat(40) }, closingIssuesReferences: { nodes: [] }, namedIssue: { number: 504 } };
  const gh = (args) => {
    if (args[1] === 'graphql') return { data: { repository: { pullRequests: { pageInfo: { hasNextPage: false }, nodes: [{ number: 648, title: 'car', headRefName: 'feat/548-x', createdAt: '2026-10-25T08:00:00Z', closingIssuesReferences: { nodes: [{ number: 548, parent: { number: 504 } }] } }] } } } };
    if (/check-runs/.test(args[1])) return { check_runs: [] };
    throw new Error(`unexpected gh ${args.join(' ')}`);
  };
  const filled = [];
  const r = await stampTrainCars(703, {
    post: true,
    fact: NONE_BOTH,
    fallbackTs: '2026-10-25T09:31:00.000Z',
    gh,
    fetchImpl: () => ({ node: release }),
    subsImpl: () => ({ issues: [{ number: 548 }] }),
    recordImpl: async () => assert.fail('no live rows to write'),
    readCarImpl: async (n) => ({ car: { pr: n, car_issue: 548 }, events: [], reviews: [], tests: [] }),
    fieldsImpl: async (pr) => (filled.push(pr), { ok: true, values: {} }),
    sessionsImpl: async () => new Map(),
    statusImpl: async () => {},
    sleep: () => {},
    log: () => {},
    token: 't',
  });
  assert.deepEqual([r.ok, r.rows.length, filled], [true, 0, [648]], 'no live, and the car filled all the same');
  const seen = [];
  const first = await stampTrainCars(703, { post: true, fact: UNSET, deployment: null, fallbackTs: '2026-10-25T09:31:00.000Z', gh, fetchImpl: () => ({ node: release }), subsImpl: () => ({ issues: [{ number: 548 }] }), recordImpl: async (t) => (seen.push(...t.car_events), { ok: true }), readCarImpl: async (n) => ({ car: { pr: n, car_issue: 548 }, events: [], reviews: [], tests: [] }), fieldsImpl: async () => ({ ok: true, values: {} }), sessionsImpl: async () => new Map(), statusImpl: async () => {}, sleep: () => {}, log: () => {}, token: 't' });
  assert.equal(first.ok, true);
  assert.deepEqual(seen.map((e) => [e.event_id, e.detail, e.link]), [[`648:live:${OLD_PRODUCTION.project}`, OLD_PRODUCTION.project, OLD_PRODUCTION.url]]);
});

// protects: a car merged into its train branch is closed once the train is released, and only an open car with a merged PR (#659)
test('#659 the release closes each car issue still open, and a failed close stops nothing', async () => {
  const release = { number: 703, title: 'v0.5.99.0 train: Pilot (#504)', state: 'MERGED', headRefName: 'train/0.5.99', baseRefName: 'main', createdAt: '2026-10-25T09:00:00Z', mergedAt: '2026-10-25T09:30:00Z', mergeCommit: { oid: 'a'.repeat(40) }, closingIssuesReferences: { nodes: [] }, namedIssue: { number: 504 } };
  const pr = (number, issue) => ({ number, title: 'car', headRefName: `feat/${issue}-x`, createdAt: '2026-10-25T08:00:00Z', closingIssuesReferences: { nodes: [{ number: issue, parent: { number: 504 } }] } });
  const gh = (args) => {
    if (args[1] === 'graphql') return { data: { repository: { pullRequests: { pageInfo: { hasNextPage: false }, nodes: [pr(648, 548), pr(649, 549), pr(651, 551)] } } } };
    if (/check-runs/.test(args[1])) return { check_runs: [] };
    throw new Error(`unexpected gh ${args.join(' ')}`);
  };
  const subs = [{ number: 548, state: 'OPEN' }, { number: 549, state: 'CLOSED' }, { number: 550, state: 'OPEN' }, { number: 551, state: 'OPEN' }];
  const run = (post, closeImpl) => {
    const logs = [];
    const statuses = [];
    const r = stampTrainCars(703, { post, fact: NONE_BOTH, fallbackTs: '2026-10-25T09:31:00.000Z', gh, fetchImpl: () => ({ node: release }), subsImpl: () => ({ issues: subs }), recordImpl: async () => ({ ok: true }), readCarImpl: async (n) => ({ car: { pr: n }, events: [], reviews: [], tests: [] }), fieldsImpl: async () => ({ ok: true, values: {} }), sessionsImpl: async () => new Map(), statusImpl: async () => statuses.push('status'), closeImpl, sleep: () => {}, log: (l) => logs.push(l), token: 't' });
    return r.then((x) => ({ ...x, logs, statuses }));
  };
  const dry = await run(false, () => assert.fail('a dry run closes nothing'));
  assert.deepEqual(dry.closed, []);
  assert.deepEqual(dry.logs.filter((l) => /close/.test(l)), ['== would close #548: train #504 is released', '== would close #551: train #504 is released']);
  const calls = [];
  const live = await run(true, (args) => {
    calls.push(args);
    if (args[2] === '548') throw new Error('HTTP 502\nmore');
    return '';
  });
  assert.equal(live.ok, true, live.error);
  assert.deepEqual(calls.map((a) => a.slice(0, 3).concat(a.slice(5, 7))), [['issue', 'close', '548', '--reason', 'completed'], ['issue', 'close', '551', '--reason', 'completed']], 'no closed car, no car without a PR');
  assert.match(calls[1].at(-1), /train #504 is released \(PR #703\)/);
  assert.deepEqual(live.closed, [551]);
  assert.ok(live.logs.includes('!! #548 not closed (HTTP 502)'), live.logs.join('\n'));
  assert.deepEqual(live.statuses, ['status'], 'the train status is refreshed after the closes');
});

// protects: an issue a car carries (its plan row's "with") left open after the car shipped it (#760)
test('#760 the release closes each issue a released car carries, naming the car; nothing else', async () => {
  const release = { number: 703, title: 'v0.5.99.0 train: Pilot (#504)', state: 'MERGED', headRefName: 'train/0.5.99', baseRefName: 'main', createdAt: '2026-10-25T09:00:00Z', mergedAt: '2026-10-25T09:30:00Z', mergeCommit: { oid: 'a'.repeat(40) }, closingIssuesReferences: { nodes: [] }, namedIssue: { number: 504 } };
  const pr = (number, issue) => ({ number, title: 'car', headRefName: `feat/${issue}-x`, createdAt: '2026-10-25T08:00:00Z', closingIssuesReferences: { nodes: [{ number: issue, parent: { number: 504 } }] } });
  const plan = [
    '| # | car | depends on | touches | developer effort | status |',
    '|---|---|---|---|---|---|',
    '| 1 | #548: a car (with #560, #561 and #548) | #9 (with #570) | `a` | high | ⏳ |',
    '| 2 | #550: no PR merged (with #562) | — | `b` | high | ⏳ |',
    '| 3 | #551: another (with #549, #563, #564) | — | `c` | high | ⏳ |',
  ].join('\n');
  const states = { 560: 'OPEN', 561: 'CLOSED', 562: 'OPEN', 563: 'OPEN' };
  const reads = [];
  const gh = (args) => {
    if (args[1] === 'graphql' && /issue\(number: 504\)/.test(args.join(' '))) return { data: { repository: { issue: { title: 'Pilot', body: plan, createdAt: '2026-10-25T07:00:00Z', subIssues: { nodes: [], pageInfo: { hasNextPage: false } } } } } };
    if (args[1] === 'graphql') return { data: { repository: { pullRequests: { pageInfo: { hasNextPage: false }, nodes: [pr(648, 548), pr(651, 551)] } } } };
    if (/check-runs/.test(args[1])) return { check_runs: [] };
    if (args[0] === 'issue' && args[1] === 'view') {
      reads.push(Number(args[2]));
      if (args[2] === '564') throw new Error('HTTP 502\nmore');
      return { title: 'carried', body: '', state: states[args[2]] };
    }
    throw new Error(`unexpected gh ${args.join(' ')}`);
  };
  const subs = [{ number: 548, state: 'CLOSED' }, { number: 549, state: 'CLOSED' }, { number: 550, state: 'OPEN' }, { number: 551, state: 'CLOSED' }];
  const run = (post, closeImpl) => {
    const logs = [];
    return stampTrainCars(703, { post, fact: NONE_BOTH, fallbackTs: '2026-10-25T09:31:00.000Z', gh, fetchImpl: () => ({ node: release }), subsImpl: () => ({ issues: subs }), recordImpl: async () => ({ ok: true }), readCarImpl: async (n) => ({ car: { pr: n }, events: [], reviews: [], tests: [] }), fieldsImpl: async () => ({ ok: true, values: {} }), sessionsImpl: async () => new Map(), statusImpl: async () => {}, closeImpl, sleep: () => {}, log: (l) => logs.push(l), token: 't' }).then((r) => ({ ...r, logs }));
  };
  const dry = await run(false, () => assert.fail('a dry run closes nothing'));
  assert.deepEqual(dry.carried, []);
  assert.deepEqual(dry.logs.filter((l) => /would close/.test(l)), ['== would close #560: carried by car #548, whose train #504 is released', '== would close #563: carried by car #551, whose train #504 is released']);
  assert.deepEqual([...new Set(reads)].sort(), [560, 561, 563, 564], 'no sub-issue, no car itself, no depends-on cell, no car without a merged PR');
  const calls = [];
  const live = await run(true, (args) => {
    calls.push(args);
    if (args[2] === '563') throw new Error('HTTP 502');
    return '';
  });
  assert.equal(live.ok, true, live.error);
  assert.deepEqual(calls.map((a) => a[2]), ['560', '563']);
  assert.equal(calls[0].at(-1), 'Closed by prod-verify: carried by car #548, whose train #504 is released (PR #703).');
  assert.deepEqual(live.carried, [560]);
  assert.ok(live.logs.includes('!! #563 not closed (HTTP 502)'), live.logs.join('\n'));
  assert.ok(live.logs.includes('!! #564, carried by car #551, whose train #504 is released: its state could not be read (HTTP 502), so it is left as it is'), live.logs.join('\n'));
});

// protects: a train whose plan cannot be read still finishes its live check, its carried issues left as they are (#760)
test('#760 an unreadable plan closes no carried issue and stops nothing', async () => {
  const logs = [];
  const closed = closeCarried({ train: 504, pr: 703, cars: [548], skip: new Set(), post: true, gh: () => { throw new Error('HTTP 404'); }, closeImpl: () => assert.fail('nothing to close'), log: (l) => logs.push(l) });
  assert.deepEqual(closed, []);
  assert.deepEqual(logs, ["!! train #504's plan could not be read (HTTP 404): the issues its cars carry are left as they are"]);
  const missing = [];
  closeCarried({ train: 504, pr: 703, cars: [548], skip: new Set(), post: true, gh: () => ({ data: { repository: { issue: null } } }), closeImpl: () => assert.fail('nothing to close'), log: (l) => missing.push(l) });
  assert.deepEqual(missing, ["!! train #504's plan could not be read (no issue #504): the issues its cars carry are left as they are"]);
});

// protects: #727 an unrelated Pages project's deployment never closes the train's cars; the product's own, or production seen serving it, does
test('#727 no car closes while only another Pages project went live; the product live, or seen served, closes it', async () => {
  const release = { number: 703, title: 'v0.5.99.0 train: Pilot (#504)', state: 'MERGED', headRefName: 'train/0.5.99', baseRefName: 'main', createdAt: '2026-10-25T09:00:00Z', mergedAt: '2026-10-25T09:30:00Z', mergeCommit: { oid: 'a'.repeat(40) }, closingIssuesReferences: { nodes: [] }, namedIssue: { number: 504 } };
  const gh = (project) => (args) => {
    if (args[1] === 'graphql') return { data: { repository: { pullRequests: { pageInfo: { hasNextPage: false }, nodes: [{ number: 648, title: 'car', headRefName: 'feat/548-x', createdAt: '2026-10-25T08:00:00Z', closingIssuesReferences: { nodes: [{ number: 548, parent: { number: 504 } }] } }] } } } };
    if (/check-runs/.test(args[1])) return { check_runs: [{ app: { slug: 'cloudflare-workers-and-pages' }, name: `Cloudflare Pages: ${project}`, status: 'completed', conclusion: 'success', completed_at: '2026-10-25T09:40:00Z' }] };
    throw new Error(`unexpected gh ${args.join(' ')}`);
  };
  const run = async (project, fallbackTs = null) => {
    const closed = [];
    const r = await stampTrainCars(703, { post: true, fact: UNSET, deployment: null, fallbackTs, gh: gh(project), fetchImpl: () => ({ node: release }), subsImpl: () => ({ issues: [{ number: 548, state: 'OPEN' }] }), recordImpl: async () => ({ ok: true }), readCarImpl: async (n) => ({ car: { pr: n }, events: [], reviews: [], tests: [] }), fieldsImpl: async () => ({ ok: true, values: {} }), sessionsImpl: async () => new Map(), statusImpl: async () => {}, closeImpl: (args) => (closed.push(args[2]), ''), sleep: () => {}, log: () => {}, token: 't' });
    return { ...r, closed };
  };
  const docs = await run('example-org-github-io');
  assert.deepEqual([docs.ok, docs.closed], [false, []]);
  assert.match(docs.error, /has not gone live yet/);
  assert.deepEqual((await run(OLD_PRODUCTION.project)).closed, ['548']);
  const seen = await run('example-org-github-io', '2026-10-25T09:31:00.000Z');
  assert.deepEqual([seen.closed, seen.rows.map((r) => r.event_id)], [['548'], ['648:live:example-org-github-io', `648:live:${OLD_PRODUCTION.project}`]]);
});

test('#1640 no previews: the car ends at its merge, and says so', () => {
  const out = execFileSync(process.execPath, [path.join(systemRoot(), 'train/preview-verify.mjs'), '--branch', 'train/0.5.99', '--sha', 'abcdef1234567'], { encoding: 'utf8', env: { ...process.env, RT_PREVIEW_PROJECT: 'none' }, timeout: 60_000 });
  assert.match(out, /^NO PREVIEW train\/0\.5\.99 at abcdef12: the product has no Pages project \(RT_PREVIEW_PROJECT=none\), so the car ends at its merge$/m);
  assert.equal(noPreviewDetail('abcdef1234567890'), `abcdef123456: ${NO_PREVIEW}`);
  const events = [
    { event_id: '9:merged', stage: 'merged', ts: '2026-10-25T09:30:00Z', head: 'abcdef1234567' },
    { event_id: `9:preview_verified:${noPreviewDetail('abcdef1234567')}`, stage: 'preview_verified', ts: '2026-10-25T09:31:00Z', detail: noPreviewDetail('abcdef1234567') },
  ];
  assert.deepEqual(rideBars(events).map((b) => b.name), ['merged', 'merged, no preview']);
  assert.match(renderCarSummary({ car: { pr: 9, car_issue: 8, state: 'MERGED' }, events }), /on the train branch \(no preview\)/);
  const released = [{ event_id: '9:production_verified:0.5.99: no production', stage: 'production_verified', ts: '2026-10-25T09:32:00Z', detail: `0.5.99: ${NO_PRODUCTION}` }];
  assert.match(renderCarSummary({ car: { pr: 9, car_issue: 8, state: 'MERGED' }, events: released }), /released \(no production\)/);
  assert.deepEqual(rideBars(released).map((b) => b.name), ['verified 0.5.99: no production']);
});
