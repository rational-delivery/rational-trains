// The world of the walk (#2922): one repository with its remote in a folder, and three fakes that stand for a host poorer than
// GitHub: no board, no discussion, no pin, no closing reference, and commit statuses in place of runs.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { fakeCi, fakeHost, fakeTracker } from '../../../lib/code-host/fake.mjs';
import { productRepo, webOf } from '../../../lib/code-host/hosts.mjs';

export const [TRAIN, CAR] = [7, 9];
export const [TRUNK, BRANCH] = ['train/0.9.1', `feat/${CAR}-a-car`];
const FLOW = '.forge/workflows/ci.yml';
export const VIEW = 'quality/views/v_smoke.sql';
/** The machine's account, which writes for the owner and is not the owner. */
const STATION = Object.freeze({ id: '9', login: 'station', email: 'station@tracker.example' });
/** Every operation the contract calls optional but two the walk is about: the go's evidence, taken away on the way, and the CI's policy. */
const LACKS = Object.freeze({
  tracker: ['pinIssue', 'discussion', 'discussionComments', 'discussionCategories', 'createDiscussion', 'editDiscussion', 'commentDiscussion'],
  codeHost: ['commits', 'pushes', 'endDraft', 'starred', 'star'],
  ci: ['annotations'],
});

const jobsOf = (jobs) => `on: pull_request\njobs:\n${jobs.map((j) => `  ${j}:\n    steps:\n      - run: npm run ${j}\n`).join('')}`;
/** What main holds; `flow` is where its host keeps a workflow. @param {string} flow */
export const mainOf = (flow) => ({
  VERSION: '0.9.0\n',
  '.claude-plugin/plugin.json': '{\n  "name": "ports",\n  "version": "0.9.0"\n}\n',
  'CHANGELOG.md': '# Changelog\n\n<!-- new entries go directly below this line -->\n\n## 0.9.0 — 2026-12-01\n\n- before\n',
  'changelog.d/README.md': 'fragments\n',
  'rational-trains.product.conf': 'RT_AUTOPILOT=full\n',
  'src/car.mjs': 'export const car = 0;\n',
  [flow]: jobsOf(['test', 'lint']),
});
/** The car's work; `jobs` are those its workflow keeps. @param {string[]} jobs @param {string} flow */
export const work = (jobs, flow) => ({
  'src/car.mjs': 'export const car = 1;\n',
  'test/car.test.mjs': `test('[${CAR}-a3f9c2] the car works', () => {});\n`,
  [VIEW]: 'SELECT 1 AS one\n',
  [flow]: jobsOf(jobs).replace('npm run test', 'npm run test -- --all'),
  [`changelog.d/${CAR}.md`]: `**Change:** feature\n\n- **A car.** It works (#${CAR}).\n`,
});

/** @param {string} dir a folder of the test's own */
export function world(dir) {
  const [origin, repo] = ['origin.git', 'work'].map((n) => path.join(dir, n));
  const at = (cwd) => (/** @type {string[]} */ ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const [git, bare] = [at(repo), at(origin)];
  const put = (files, message) => {
    for (const [file, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
      fs.writeFileSync(path.join(repo, file), text);
    }
    git('add', '-A');
    git('commit', '-qm', message);
  };
  at(dir)('init', '-q', '--bare', '-b', 'main', origin);
  at(dir)('init', '-q', '-b', 'main', repo);
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@example.invalid'], ['commit.gpgsign', 'false']]) for (const g of [git, bare]) g('config', k, v);
  put(mainOf(FLOW), 'main');
  git('remote', 'add', 'origin', origin);
  git('push', '-q', 'origin', 'main', `main:${TRUNK}`);

  const tracker = fakeTracker({ account: STATION, lacks: LACKS.tracker });
  const inner = fakeHost({ account: STATION, collaborators: ['ada'], lacks: LACKS.codeHost });
  const ci = fakeCi({ runs: false, folders: ['.forge/workflows'], risks: { [FLOW]: [] }, lacks: LACKS.ci, prs: [], workflows: {}, checks: {} });
  const tip = (branch) => bare('rev-parse', `refs/heads/${branch}`).trim();
  const rowOf = (number) => inner.world.prs.find((p) => p.number === number);
  /** The heads and the files a host would read off the branches it holds, which the fake makes up. */
  const follow = () => {
    for (const pr of (inner.world.prs ?? []).filter((p) => p.state === 'OPEN')) {
      const range = `${pr.base}...${pr.branch}`;
      const commits = bare('log', '--format=%H %cI', `${pr.base}..${pr.branch}`).trim().split('\n').filter(Boolean).map((l) => l.split(' ')).map(([sha, time]) => ({ sha, committedAt: time, authoredAt: time, message: '', parents: [], authors: [] }));
      Object.assign(pr, { head: tip(pr.branch), url: webOf(productRepo()).pr(pr.number), files: bare('diff', '--name-only', range).trim().split('\n').filter(Boolean).map((file) => ({ path: file })), commits });
      ci.world.workflows[pr.head] = [{ path: FLOW, name: 'ci', jobs: ['test', 'lint'] }];
    }
    ci.world.prs = inner.world.prs;
  };
  const codeHost = {
    ...inner,
    openPr: (pr) => {
      const made = inner.openPr(pr);
      if (made.ok) follow();
      return made.ok ? { ok: true, value: { ...made.value, url: rowOf(made.value.number).url } } : made;
    },
    merge: (number, head) => {
      const merged = inner.merge(number, head);
      if (!merged.ok) return merged;
      const pr = rowOf(number);
      const base = tip(pr.base);
      const tree = bare('merge-tree', '--write-tree', base, head).trim();
      pr.mergeCommit = bare('commit-tree', tree, '-p', base, '-p', head, '-m', `Merge pull request #${number} from owner/${pr.branch}`, '-m', pr.title).trim();
      bare('update-ref', `refs/heads/${pr.base}`, pr.mergeCommit);
      return merged;
    },
  };
  /** An issue made as a host makes it, at the address the product's host gives it. @param {Record<string, unknown>} issue @returns {number} */
  const file = (issue) => {
    const { number } = tracker.createIssue(issue).value;
    issueOf(number).url = webOf(productRepo()).issue(number);
    return number;
  };
  const issueOf = (number) => tracker.world.issues.find((i) => i.number === number);

  /** What the queue runs besides git: each is asked by its script's name, and answers as one that passed. */
  const ran = [];
  const sh = (cmd, args) => {
    if (cmd === 'git') {
      const out = git(...args);
      if (args[0] === 'push') follow();
      return out;
    }
    const line = [cmd, ...args].join(' ');
    if (!/(?:ci\/cloud-test\.sh|quality\/check-views\.mjs|quality\/prod-verify\.mjs|train\/preview-verify\.mjs)\b/.test(line)) throw new Error(`the walk has no ${line}`);
    ran.push(line);
    return '';
  };
  /** The checks of a head: each job's state, one not named still to come. @param {string} head @param {Record<string, string>} states */
  const say = (head, states) => {
    ci.world.checks[head] = Object.entries(states).map(([name, state]) => ({ name, state, workflow: 'ci' }));
  };
  /** For whatever a module would still ask past the ports. */
  const gh = (args) => {
    throw new Error(`the walk has no gh: ${args.join(' ')}`);
  };
  const push = () => sh('git', ['push', '-q', 'origin', BRANCH]);
  return { stops: true, flow: FLOW, gh, push, later: () => {}, refuseNext: () => {}, repo, git, put, tip, tracker, codeHost, ci, ports: { tracker, codeHost, ci }, prOf: rowOf, prs: () => inner.world.prs, issueOf, file, sh, ran, say };
}
