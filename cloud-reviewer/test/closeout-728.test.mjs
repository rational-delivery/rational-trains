// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { freshThroughMerges } from '../car-report.mjs';
import { issueTitle } from '../known-issue.mjs';
import { stampTrainCars } from '../../quality/prod-verify.mjs';
import { projectFields } from '../../quality/project-fields.mjs';
import { worksIn } from '../../quality/sessions.mjs';
import { apply, collect as collectList, itemsOf, MARK, noteOf, parseList, planApply, sourceItems, tickLines } from '../../train/ambulance.mjs';
import { FIELDS } from '../../train/signal.mjs';
import { collect as flagContext } from '../../ci/flag-context.mjs';
import { OLD_WORKTREE_PREFIX } from '../../lib/product.mjs';
import { restTrains } from '../../ci/test/fixtures/rest-trains.mjs';

// Their transcripts are the first product's, whose prefix its product declares (the 0.8.0 update pins it, #1973).
process.env.RT_WORKTREE_PREFIX = OLD_WORKTREE_PREFIX;

const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const URL = 'https://github.com/example-owner/example-repo/issues';
const NOW = new Date('2026-10-12T12:00:00Z');

test('#728: a merge of main into a PR on a live train branch is not a merge of its base', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'closeout-728-'));
  try {
    execFileSync('git', ['init', '-q', '--bare', 'origin.git'], { cwd: dir, env: ENV });
    const work = path.join(dir, 'work');
    fs.mkdirSync(work);
    const g = (...args) => execFileSync('git', args, { cwd: work, env: ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const commit = (file, text, msg) => {
      fs.writeFileSync(path.join(work, file), text);
      g('add', '-A');
      g('commit', '-qm', msg);
    };
    g('init', '-q', '-b', 'main');
    commit('a.txt', 'a\n', 'base');
    g('remote', 'add', 'origin', path.join(dir, 'origin.git'));
    g('push', '-q', 'origin', 'main');
    g('checkout', '-qb', 'train/0.5.x');
    g('push', '-q', 'origin', 'train/0.5.x');
    g('checkout', '-qb', 'feat/9-car');
    commit('car.txt', 'car\n', 'car');
    const reviewed = g('rev-parse', 'HEAD').trim();
    const fresh = () => freshThroughMerges({ reportHead: reviewed, prHead: g('rev-parse', 'HEAD').trim(), base: 'train/0.5.x', git: (args) => g(...args) });
    g('checkout', '-q', 'main');
    commit('hotfix.txt', 'hotfix\n', 'a hotfix on main');
    g('push', '-q', 'origin', 'main');
    g('checkout', '-q', 'feat/9-car');
    g('merge', '-q', '--no-edit', 'origin/main');
    assert.equal(fresh(), false, "main's commits are not the train branch's");
    g('reset', '-q', '--hard', reviewed);
    g('checkout', '-q', 'train/0.5.x');
    commit('other.txt', 'another car\n', 'another car');
    g('push', '-q', 'origin', 'train/0.5.x');
    g('checkout', '-q', 'feat/9-car');
    g('merge', '-q', '--no-edit', 'origin/train/0.5.x');
    assert.equal(fresh(), true, "the queue's merge of the base");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const MERGE = 'a'.repeat(40);
const RELEASE = { number: 703, title: 'v0.5.1.0 train: Watchlist (#504)', state: 'MERGED', headRefName: 'train/0.5.1', baseRefName: 'main', createdAt: '2026-10-09T12:44:48Z', mergedAt: '2026-10-09T12:55:54Z', mergeCommit: { oid: MERGE }, closingIssuesReferences: { nodes: [] }, namedIssue: { number: 504, createdAt: '2026-10-05T10:00:00Z' } };
const RUNS = [{ app: { slug: 'cloudflare-workers-and-pages' }, name: 'Cloudflare Pages: acme-app', status: 'completed', conclusion: 'success', completed_at: '2026-10-09T12:58:04Z', details_url: 'https://dash.cloudflare.com/x' }];
const PR = (number, branch, createdAt, closes) => ({ number, title: `car ${number}`, headRefName: branch, createdAt, closingIssuesReferences: { nodes: closes.map((n) => ({ number: n, parent: { number: 504 } })) } });
const BRANCH_PRS = [PR(648, 'fix/548-flake', '2026-10-09T03:17:50Z', [548]), PR(650, 'feat/500-data', '2026-10-09T03:31:43Z', [500]), PR(661, 'feat/500-data-fix', '2026-10-09T05:00:00Z', [500])];
const ghRelease = (args) => {
  if (args[1] === 'graphql' && args.includes('base=train/0.5.1')) return { data: { repository: { pullRequests: { pageInfo: { hasNextPage: false }, nodes: BRANCH_PRS } } } };
  if (/\/commits\/a+\/check-runs\?per_page=100&filter=all$/.test(args[1])) return { check_runs: RUNS };
  throw new Error(`unexpected gh ${args.join(' ')}`);
};
const OPENED = { 648: '2026-10-09T03:17:50Z', 650: '2026-10-09T03:31:43Z', 661: '2026-10-09T05:00:00Z' };
const readCarStub = async (n) => ({ car: { pr: n, car_issue: n === 648 ? 548 : 500, opened_at: OPENED[n] }, events: [{ event_id: `${n}:pr_opened`, stage: 'pr_opened', ts: OPENED[n] }], reviews: [], tests: [] });

test("#728: a train's release posts each car's summary again, with its live", async () => {
  for (const post of [false, true]) {
    const summaries = [];
    const r = await stampTrainCars(703, {
      post,
      gh: ghRelease,
      fetchImpl: () => ({ node: RELEASE }),
      subsImpl: () => ({ issues: [{ number: 548 }, { number: 500 }] }),
      recordImpl: async () => ({ ok: true }),
      readCarImpl: readCarStub,
      fieldsImpl: async () => ({ ok: true, values: {} }),
      summaryImpl: async (pr, opts) => {
        const d = await opts.readCarImpl(pr, { token: opts.token });
        summaries.push({ pr, post: opts.post, live: d.events.filter((e) => e.stage === 'live').map((e) => e.ts) });
        return { ok: true, issue: d.car.car_issue };
      },
      sessionsImpl: async () => new Map(),
      statusImpl: async () => {},
      token: 't',
      sleep: () => {},
      log: () => {},
    });
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(summaries, post ? [{ pr: 648, post: true, live: ['2026-10-09T12:58:04.000Z'] }, { pr: 661, post: true, live: ['2026-10-09T12:58:04.000Z'] }] : []);
  }
});

test('#728: the dry run combines the car issue\'s PRs, as --post does', async () => {
  const live = (n) => ({ event_id: `${n}:live:acme-app`, stage: 'live', ts: '2026-10-09T12:58:04Z', detail: 'acme-app' });
  const froms = [];
  const readCarImpl = async (n, o) => {
    froms.push(o?.from);
    const d = await readCarStub(n);
    return { ...d, events: [...d.events, live(n)] };
  };
  const queries = [];
  const queryImpl = async (sql, o) => (queries.push(sql), froms.push(o?.from), /cars_latest` WHERE car_issue = 500 AND pr != 661/.test(sql) ? [{ pr: 650 }] : []);
  const r = await projectFields(661, { post: false, readCarImpl, queryImpl, token: 't', gh: () => assert.fail('a dry run writes nothing') });
  assert.equal(r.ok, true, r.error);
  // PR #650 opened 03:31:43 and #661 05:00:00, both live 12:58:04: 566 + 478 minutes.
  assert.equal(r.values['PR to live (min)'], 566 + 478);
  assert.equal(queries.length, 1);
  assert.deepEqual(froms, ['write', 'write', 'write'], 'every read the write store, as --post reads (#1339)');
});

test('#728: a git -C in quoted text or a heredoc is not work in that worktree', () => {
  const at = '/home/a/solution';
  assert.deepEqual(worksIn('Bash', { command: `printf 'git -C ${at}/${OLD_WORKTREE_PREFIX}707 status\\n'` }), []);
  assert.deepEqual(worksIn('Bash', { command: `echo "run: git -C ${at}/${OLD_WORKTREE_PREFIX}707 log; cd ${at}/${OLD_WORKTREE_PREFIX}707"` }), []);
  assert.deepEqual(worksIn('Bash', { command: `cat > /tmp/x.md <<'EOF'\ngit -C ${at}/${OLD_WORKTREE_PREFIX}707 log\ncd ${at}/${OLD_WORKTREE_PREFIX}707\nEOF\ngit -C ${at}/${OLD_WORKTREE_PREFIX}728 status` }), [728]);
  assert.deepEqual(worksIn('Bash', { command: `cd /tmp && git -C "${at}/${OLD_WORKTREE_PREFIX}728" diff --stat | head -5` }), [728]);
  assert.deepEqual(worksIn('Bash', { command: `X=$(git -C ${at}/${OLD_WORKTREE_PREFIX}728 rev-parse HEAD) && echo $X` }), [728]);
  assert.deepEqual(worksIn('Bash', { command: `git worktree add -b fix/728-x "${at}/${OLD_WORKTREE_PREFIX}728" origin/train/0.5.2 && cd ${at}/${OLD_WORKTREE_PREFIX}728` }), [728]);
  assert.deepEqual(worksIn('Bash', { command: `# check what's in the worktree, not git -C ${at}/${OLD_WORKTREE_PREFIX}707\ncd ${at}/${OLD_WORKTREE_PREFIX}728 && git status` }), [728]);
  assert.deepEqual(worksIn('Bash', { command: `echo don't\ncd ${at}/${OLD_WORKTREE_PREFIX}728` }), [728]);
  assert.deepEqual(worksIn('Bash', { command: `git worktree add --lock --reason "moved from ${at}/${OLD_WORKTREE_PREFIX}707" -b fix/728-x ${at}/${OLD_WORKTREE_PREFIX}728 origin/main` }), [728]);
});

test('#728: RT_FLAG_BASE overrides the base, and the PR is still read', () => {
  const git = (args) => {
    const a = args.join(' ');
    if (a === 'branch --show-current') return 'fix/9-hotfix';
    if (a === 'rev-parse HEAD') return 'h'.repeat(40);
    if (a === 'rev-parse --verify origin/main^{commit}') return 'b'.repeat(40);
    if (a === `merge-base HEAD ${'b'.repeat(40)}`) return 'c'.repeat(40);
    if (args[0] === 'cat-file') throw new Error('no registry at the merge base');
    throw new Error(`unexpected git ${a}`);
  };
  const pr = { number: 43, baseRefName: 'main', state: 'OPEN', body: '## Why\n\n- [x] Flags removed: launch-a (#500)\n' };
  const gh = (args) => {
    if (args[0] === 'pr' && args[1] === 'view' && args[2] === 'fix/9-hotfix' && args.includes(REPO)) return JSON.stringify(pr);
    throw new Error(`unexpected gh ${args.join(' ')}`);
  };
  const ctx = flagContext({ env: { RT_FLAG_BASE: 'origin/main' }, git, gh });
  assert.deepEqual([ctx.base.ref, ctx.base.from], ['origin/main', 'RT_FLAG_BASE']);
  assert.equal(ctx.pr?.number, 43);
  assert.deepEqual(ctx.approvals, { source: 'PR #43', removed: ['launch-a'], changed: [], unticked: { removed: [], changed: [] } });
});

const known = (body, comments = []) => ({ number: 910, title: issueTitle(900), url: `${URL}/910`, createdAt: '2026-10-09T00:00:00Z', body, comments });

test('#728: a second identical line keeps its key when the first is decided', () => {
  const body = 'Known issues.\n\n- [ ] `stripTags` decodes only `&nbsp;`.\n- [ ] `stripTags` decodes only `&nbsp;`.\n';
  const [first, second] = itemsOf({ known: [known(body)] }).sections[1].items;
  assert.equal(second.key, `${first.key}-2`);
  const { text } = tickLines(body, [{ key: first.key, first: first.first, line: first.source.line, note: noteOf('car #990', 960) }]);
  const left = itemsOf({ known: [known(text)] }).sections[1].items;
  assert.deepEqual(left.map((i) => i.key), [second.key], 'the open copy keeps -2');
  const entries = new Map([
    [first.key, { key: first.key, line: '', applied: 'car #990', boxes: [{ box: 'fix', ticked: true, text: '' }] }],
    [second.key, { key: second.key, line: '', applied: null, boxes: [] }],
  ]);
  const plan = planApply({ train: 960, sections: itemsOf({ known: [known(text)] }).sections, entries });
  assert.deepEqual(plan.steps.filter((s) => s.action === 'tick'), []);
  assert.deepEqual(plan.left.map((l) => [l.item.key, l.why]), [[second.key, 'undecided']]);
  const arrows = 'Known issues.\n\n- [ ] Fix A → B\n- [ ] Fix A → B\n';
  const [a1, a2] = itemsOf({ known: [known(arrows)] }).sections[1].items;
  const ticked = tickLines(arrows, [{ key: a1.key, first: a1.first, line: a1.source.line, note: noteOf('car #12', 960) }]).text;
  assert.deepEqual(itemsOf({ known: [known(ticked)] }).sections[1].items.map((i) => i.key), [a2.key]);
});

test('#728: a fenced code block holds no items', () => {
  assert.deepEqual(sourceItems('The format, for the record:\n\n```markdown\n- a bullet\n## 1. a numbered heading\n```\n'), []);
  const items = sourceItems('## Car 2: known issues\n\n- the cap rounds down\n\n```markdown\n- [x] an example\n```\n');
  assert.equal(items.length, 1);
  assert.match(items[0].text, /1 bullet with no box of their own/);
  const nested = 'A note on the format:\n\n````markdown\n```\n- a bullet in the inner example\n- [ ] a box in the inner example\n```\n````\n';
  assert.deepEqual(sourceItems(nested), []);
});

const BODY_960 = ['**Kind:** ambulance (🚑💉)', '**Short name:** Ambulance #9', '**Version:** 0.5.2', '**State:** draft', '', "## Before the start: Owner's go", '- [ ] **The decision list is decided and applied**'].join('\n');
const board = (values) => Object.entries(values).map(([key, value]) => ({ name: value, field: { id: FIELDS[key], name: key } }));

function world() {
  const issues = new Map();
  const add = (n, title, body, { comments = [], labels = [], fields = null } = {}) => issues.set(n, { number: n, title, body, state: 'OPEN', createdAt: '2026-10-09T00:00:00Z', labels, comments, fields, subs: [] });
  add(960, 'Autopilot train: 🚑💉 Ambulance #9 0.5.2', BODY_960, { fields: { 'Train state': 'draft', Status: 'Todo', Version: '0.5.2' } });
  add(910, issueTitle(900), 'Known issues.\n\n- [ ] the cap rounds down\n- [ ] the dialog keeps a stale total\n');
  const writes = [];
  let next = 990;
  let nextComment = 9000;
  const url = (n) => `${URL}/${n}`;
  const node = (i) => ({ number: i.number, title: i.title, state: i.state, body: i.body, projectItems: { nodes: i.fields ? [{ id: `item-${i.number}`, project: { number: 2 }, fieldValues: { nodes: board(i.fields) } }] : [] }, subIssues: { nodes: i.subs.map((n) => ({ number: n, state: 'OPEN' })) } });
  const comment = (id) => [...issues.values()].flatMap((i) => i.comments.map((c) => [i, c])).find(([, c]) => c.id === Number(id));
  const gh = (args, input) => {
    const a = args.join(' ');
    let m;
    if (a === 'api user --jq .login') return 'example-owner';
    // #2216: readAll over REST.
    const rest = restTrains({ board: [...issues.values()].filter((i) => i.fields).map(node), issues: [...issues.values()].map(node) })(args);
    if (rest != null) return rest;
    if (args[0] === 'api' && args[1] === 'graphql') {
      const q = args.find((x) => x.startsWith('query='));
      const one = q.match(/issue\(number: (\d+)\) \{ (?:number title state body|projectItems\(first: 10\))/);
      if (one) return JSON.stringify({ data: { repository: { issue: node(issues.get(Number(one[1]))) } } });
      if (q.startsWith('query=query($owner')) return JSON.stringify({ data: { repository: { issue: { url: url(Number(args.at(-1).slice(2))), projectItems: { nodes: [] } } } } });
      if (q.startsWith('query=mutation')) return writes.push(['board']), '{}';
      throw new Error(`unexpected query: ${q.slice(0, 80)}`);
    }
    if (args[0] === 'issue' && args[1] === 'list') {
      if (args.includes('--search')) return JSON.stringify([...issues.values()].map((i) => ({ number: i.number, body: i.body })));
      const open = [...issues.values()].filter((i) => i.state === 'OPEN' && (!a.includes('--label blocks-trains') || i.labels.includes('blocks-trains')));
      return JSON.stringify(open.map((i) => ({ number: i.number, title: i.title, url: url(i.number), createdAt: i.createdAt, labels: [] })));
    }
    if ((m = a.match(/^api --paginate repos\/[^/]+\/[^/]+\/issues\/(\d+)\/comments\?per_page=100 --jq /))) return issues.get(Number(m[1])).comments.map((c) => JSON.stringify({ id: c.id, url: `${url(Number(m[1]))}#issuecomment-${c.id}`, created: c.created, body: c.body, login: 'example-owner' })).join('\n');
    if ((m = a.match(/^api repos\/[^/]+\/[^/]+\/issues\/(\d+) --jq \{body\}$/))) return JSON.stringify({ body: issues.get(Number(m[1])).body });
    if ((m = a.match(/^api repos\/[^/]+\/[^/]+\/issues\/(\d+) --jq \.id$/))) return String(100_000 + Number(m[1]));
    if ((m = a.match(/^api -X PATCH repos\/[^/]+\/[^/]+\/issues\/comments\/(\d+) --input -$/))) return writes.push(['edit comment']), (comment(m[1])[1].body = JSON.parse(input).body), '{}';
    if ((m = a.match(/^api -X PATCH repos\/[^/]+\/[^/]+\/issues\/(\d+) --input -$/))) return writes.push(['edit body', Number(m[1])]), (issues.get(Number(m[1])).body = JSON.parse(input).body), '{}';
    if ((m = a.match(/^api -X POST repos\/[^/]+\/[^/]+\/issues\/(\d+)\/comments --input -$/))) {
      const id = nextComment++;
      issues.get(Number(m[1])).comments.push({ id, created: NOW.toISOString(), body: JSON.parse(input).body });
      return writes.push(['comment']), JSON.stringify({ id });
    }
    if ((m = a.match(/^api -X POST repos\/[^/]+\/[^/]+\/issues\/(\d+)\/sub_issues -F sub_issue_id=(\d+) -F replace_parent=true$/))) return writes.push(['sub-issue', Number(m[1]), Number(m[2]) - 100_000]), issues.get(Number(m[1])).subs.push(Number(m[2]) - 100_000), '{}';
    if (a === `issue view 960 --repo ${REPO} --json milestone`) return JSON.stringify({ milestone: { title: 'Phase 5' } });
    if (args[0] === 'issue' && args[1] === 'create') {
      const n = next++;
      add(n, args[args.indexOf('--title') + 1], input, { labels: ['P3'] });
      writes.push(['create', n]);
      return url(n);
    }
    if (a === 'project view 2 --owner example-owner --format json --jq .id') return 'PVT_x';
    if (a.startsWith('project field-list 2 ')) return JSON.stringify({ fields: [{ id: 'FS', name: 'Status', options: [{ id: 'todo', name: 'Todo' }] }] });
    if (a.startsWith('project item-add 2 ')) return 'ITEM_new';
    if (args[0] === 'issue' && args[1] === 'close') return (issues.get(Number(args[2])).state = 'CLOSED'), writes.push(['close', Number(args[2])]), '';
    throw new Error(`unexpected gh ${a.slice(0, 120)}`);
  };
  return { gh, issues, writes };
}

test('#728: a car made before a failed list write is found by the next run, and its line ticked off then', () => {
  const w = world();
  let made = false;
  let failures = 1;
  const gh = (args, input) => {
    if (args[0] === 'issue' && args[1] === 'create') made = true;
    if (made && failures && /\/issues\/comments\/\d+$/.test(args[3] ?? '') && args[2] === 'PATCH') {
      failures -= 1;
      throw new Error('HTTP 502: Bad Gateway');
    }
    return w.gh(args, input);
  };
  const opts = { gh, now: NOW, pace: 0, sleep: () => {} };
  collectList(960, { post: true, gh, now: NOW });
  const [k1] = itemsOf({ known: [{ ...w.issues.get(910), url: `${URL}/910`, comments: [] }] }).sections[1].items;
  const list = w.issues.get(960).comments.find((c) => c.body.startsWith(MARK));
  const at = list.body.indexOf(`- \`${k1.key}\` · `);
  const box = list.body.indexOf('  - [ ] fix:', at);
  list.body = `${list.body.slice(0, box)}  - [x] fix:${list.body.slice(box + '  - [ ] fix:'.length)}`;

  const first = apply(960, opts);
  assert.equal(first.failed.length, 1);
  assert.match(first.failed[0], /HTTP 502/);
  assert.match(w.issues.get(910).body, /- \[ \] the cap rounds down\n/, 'its line stays open: the list never said where it went');
  assert.equal(parseList(list.body).get(k1.key).applied, null);

  const second = apply(960, opts);
  assert.deepEqual(second.failed, []);
  assert.deepEqual(w.writes.filter((x) => x[0] === 'create'), [['create', 990]], 'one car');
  assert.deepEqual(w.writes.filter((x) => x[0] === 'sub-issue'), [['sub-issue', 960, 990]]);
  assert.match(w.issues.get(910).body, /- \[x\] the cap rounds down → car #990 \(Ambulance #960\)/);
  assert.equal(parseList(w.issues.get(960).comments.find((c) => c.body.startsWith(MARK)).body).get(k1.key).applied, 'car #990');
});
