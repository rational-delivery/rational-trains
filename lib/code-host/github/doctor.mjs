// @ts-check
// GitHub's own checks of a machine: the doctor's (#1506) and the machine step's (#196), each in its own words.
import { jobEnv, tilde, where } from '../../platform.mjs';
import { NONE } from '../../settings.mjs';
import { systemPrefix } from '../../system-root.mjs';
import { HOST } from './web.mjs';

/**
 * @typedef {import('../../../train/doctor/core.mjs').Io} Io
 * @typedef {import('../../../train/doctor/core.mjs').Result} Result
 * @typedef {import('../../../train/doctor/core.mjs').Check} Check
 */

/** [macOS, Linux], as the core's INSTALL rows. */
const INSTALL = Object.freeze(['brew install gh', 'sudo apt install gh']);

/** The scopes each operation the doctor checks needs. None of them needs `workflow` or `read:org`, so neither is asked for (#1506). */
const SCOPES = Object.freeze({ repository: ['repo'], board: ['project'] });

/** @param {string} found @returns {Result} */
const ok = (found) => ({ level: 'ok', found });
/** @param {string} found @param {string} fix @returns {Result} */
const fail = (found, fix) => ({ level: 'fail', found, fix });
/** @param {Io} io */
const installOf = (io) => INSTALL[io.platform === 'darwin' ? 0 : 1];

/** The active github.com account's block of `gh auth status`, read by the doctor, the machine step and the deployment's (#1104); its text is never kept. @param {string} text */
export function ghLogin(text) {
  /** @type {{ host: string, ok: boolean, active: boolean, scopes: string[] | null }[]} */
  const blocks = [];
  for (const line of text.split('\n')) {
    const start = /(Failed to log in|Logged in) to (\S+) (?:account|as) /.exec(line);
    if (start) blocks.push({ host: start[2], ok: start[1] === 'Logged in', active: true, scopes: null });
    const block = blocks.at(-1);
    if (start || !block) continue;
    if (/Active account: false/.test(line)) block.active = false;
    const scopes = /Token scopes: (.*)$/.exec(line)?.[1].trim();
    if (scopes != null) block.scopes = scopes === 'none' ? [] : scopes.split(',').map((s) => s.trim().replace(/^'|'$/g, '')).filter(Boolean);
  }
  const found = blocks.find((b) => b.host === 'github.com' && b.ok && b.active);
  return { signedIn: Boolean(found), scopes: found?.scopes ?? null };
}

/** @param {{ stdout: string, stderr: string }} r */
const loginOf = (r) => ghLogin(`${r.stdout}\n${r.stderr}`);

/** The scopes the enabled operations need: the repository always, a board only where one is set (the grill's G6). @param {Io} io */
function needed(io) {
  const board = io.settings()?.get('boardNumber');
  return [...SCOPES.repository, ...(board && board !== NONE ? SCOPES.board : [])];
}

/** @param {Io} io @returns {Result} */
function installed(io) {
  const at = where(io, 'gh');
  if (!at) return fail('not on the PATH', installOf(io));
  if (io.wsl && at.startsWith('/mnt/')) return fail(`Windows' own, at ${tilde(at, io.home)}`, `${installOf(io)}, the distribution's own, never Windows' gh.exe`);
  if (io.platform === 'darwin' && !where(io, 'gh', jobEnv({ home: io.home, platform: 'darwin' }).PATH)) return fail(`on the shell's PATH only, at ${tilde(at, io.home)}, not on the scheduled jobs'`, installOf(io));
  return ok(/\d+\.\d+(?:\.\d+)?/.exec(io.run('gh', ['--version']).stdout.split('\n')[0])?.[0] ?? tilde(at, io.home));
}

/** GH_TOKEN set counts as signed in, its scopes not read. @param {Io} io @returns {Result} */
function signedIn(io) {
  if (io.env.GH_TOKEN) return ok('GH_TOKEN set, its scopes not read');
  const r = io.run('gh', ['auth', 'status']);
  if (r.error) return fail(`gh auth status could not run (${r.error.code ?? r.error.message})`, installOf(io));
  const login = loginOf(r);
  if (!login.signedIn) return fail('not signed in to github.com', 'gh auth login');
  if (login.scopes === null) return ok('the token lists no scopes (a fine-grained token?), so none is read');
  const scopes = /** @type {string[]} */ (login.scopes);
  const want = needed(io);
  const missing = want.filter((s) => !scopes.includes(s));
  if (missing.length) return fail(`without the ${missing.join(' and ')} scope${missing.length > 1 ? 's' : ''}`, `gh auth refresh -s ${missing.join(',')}`);
  return ok(`with ${want.join(' and ')}`);
}

/** The repository the settings name, read as train/deployment.mjs reads it; its name is a setting's value, never printed. @param {Io} io @returns {Result} */
function repository(io) {
  const settings = io.settings();
  const [owner, name] = [settings?.get('repoOwner'), settings?.get('repoName')];
  if (!owner || !name) return { level: 'warn', found: 'the settings name no repository yet', fix: `the wizard's deployment step names it: node ${systemPrefix()}train/setup/wizard.mjs --only deployment` };
  const repo = `${owner}/${name}`;
  const r = io.run('gh', ['api', `repos/${repo}`, '--jq', '.full_name']);
  if (r.status === 0 && r.stdout.trim().toLowerCase() === repo.toLowerCase()) return ok('read');
  const fix = `gh auth status says whose sign-in it is; RT_REPO_OWNER and RT_REPO_NAME name the repository (node ${systemPrefix()}lib/config.mjs --show)`;
  return fail(r.status === 0 ? 'GitHub answered with another repository (renamed or moved?)' : 'gh api could not read it', fix);
}

/** The code host's checks, in the doctor's shape: its list joins the core's (#1506). @type {readonly Check[]} */
export const CHECKS = Object.freeze([
  { id: 'github.gh', label: 'gh installed', required: true, platforms: ['any'], run: installed },
  { id: 'github.login', label: 'gh signed in to github.com', required: true, platforms: ['any'], run: signedIn },
  { id: 'github.repository', label: 'the repository can be read on GitHub', required: true, platforms: ['any'], run: repository },
]);

const CREDENTIALS = `https://${HOST}`;

/** The sign-in's lines and facts. @param {ReturnType<typeof ghLogin>} login @param {import('../hosts.mjs').Say} say @param {string} again */
function loginSaid({ signedIn: yes, scopes }, say, again) {
  const [repo, project] = ['repo', 'project'].map((scope) => Boolean(scopes?.includes(scope)));
  if (!yes) {
    say(false, `gh: not signed in to github.com: gh auth login, ${again}`);
    return { signedIn: yes, repo, project };
  }
  if (scopes === null) say(null, 'gh: the token lists no scopes (a fine-grained token?), so `repo` is not confirmed');
  else say(repo, repo ? 'gh: signed in, with the `repo` scope' : `gh: signed in, without the \`repo\` scope: gh auth refresh -s repo, ${again}`);
  say(project || null, project ? 'gh: with `project` scope' : `gh: no \`project\` scope, which a board needs: gh auth refresh -s project, ${again}`);
  return { signedIn: yes, repo, project };
}

/** @type {import('../hosts.mjs').Setup['machine']} */
export function machine({ run, tool, git, say, again }) {
  const installed = tool('gh', INSTALL);
  const login = installed ? loginSaid(loginOf(run('gh', ['auth', 'status'])), say, again) : { signedIn: false, repo: false, project: false };
  const gitCredential = git && run('git', ['config', '--get-urlmatch', 'credential.helper', CREDENTIALS]).status === 0;
  if (git) say(gitCredential, gitCredential ? `git: a credential helper for ${CREDENTIALS}` : `git: no credential helper for ${CREDENTIALS}, which the first copy of Rational Trains needs: gh auth setup-git, ${again}`);
  return { gh: { installed, ...login, gitCredential } };
}

/** @type {import('../hosts.mjs').Setup['signIn']} */
export function signIn(io, facts) {
  if (facts) return { signedIn: Boolean(facts.gh?.signedIn), board: Boolean(facts.gh?.project) };
  const { signedIn: yes, scopes } = loginOf(io.run('gh', ['auth', 'status']));
  return { signedIn: yes, board: Boolean(scopes?.includes('project')) };
}
