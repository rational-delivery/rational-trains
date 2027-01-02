// @ts-check
// GitHub as the chooser holds it (#2906): its address, its ports, and what it brings to the setup, the doctor and the
// deployment check beside them (#2920).
import { API, nextPage, openAlerts, packageOf, severityOf, urgentAdvisories } from './advisories.mjs';
import { own } from './app/git.mjs';
import { diffsOf } from './batch.mjs';
import * as board from './board.mjs';
import { car } from './car.mjs';
import { account, CHECKS, machine, signIn } from './doctor.mjs';
import { ghText } from './gh/run.mjs';
import { trainOnBoard } from './issues.mjs';
import { refusalLine, refusalOf, TITLE } from './needs-refusal.mjs';
import { ownPr } from './own-pr.mjs';
import { ownersLine } from './owners.mjs';
import { githubPorts } from './ports.mjs';
import { github } from './web.mjs';

const quoted = (/** @type {string} */ text) => JSON.stringify(text);

/** @type {Readonly<import('../hosts.mjs').Commands>} */
const commands = Object.freeze({
  signIn: Object.freeze(['gh', 'auth', 'login']),
  signInState: 'gh auth status',
  gitSignIn: 'gh auth setup-git',
  boardAccess: 'gh auth refresh -s project',
  openPr: ({ repo, base, branch, title, body }) => ['gh', 'pr', 'create', '--repo', repo, ...(base ? ['--base', base] : []), '--head', branch, '--title', title, '--body', body],
  mergePr: (repo, number) => ['gh', 'pr', 'merge', String(number), '--repo', repo, '--merge'],
  mergeSaid: (number, closed) => `${closed ? `gh pr reopen ${number} && ` : ''}gh pr merge ${number}`,
  newIssue: 'gh issue create',
  createLabel: (repo, { name, description }) => `gh label create ${quoted(name)} --repo ${repo} --description ${quoted(description)}`,
  createMilestone: (repo, title) => `gh api repos/${repo}/milestones -f title=${title ? `${quoted(title)} --silent` : '<its name>'}`,
  viewBoard: (owner, number) => ['gh', 'project', 'view', String(number), '--owner', owner, '--web'],
});

/** @type {Readonly<import('../hosts.mjs').Setup>} */
const setup = Object.freeze({ cli: 'GitHub CLI', checks: CHECKS, machine, signIn, account, ownersLine, api: (repo) => `${API}/repos/${repo}`, commands });

/** Dependabot's. */
const alerts = Object.freeze({ API, nextPage, openAlerts, packageOf, severityOf, urgentAdvisories });
const boards = Object.freeze({ ...board, trainOnBoard });
const refusal = Object.freeze({ title: TITLE, line: refusalLine, of: refusalOf });

export const githubAdapter = Object.freeze({ ...github, ports: githubPorts, runner: ghText, boards, setup, alerts, refusal, ownPr, own, car, diffsOf });
