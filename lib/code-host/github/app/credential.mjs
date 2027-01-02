// @ts-check
// git's credential helper for the product's repository (#2961), by the line git.mjs gives git: node credential.mjs --repo <owner/name>
// --file <the App's file> get|store|erase. It asks for a token at each ask, and for the rights of what git is doing. Where there is none
// it says why and has git quit, so that no other helper and no person is asked in its place.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMainModule } from '../../../settings.mjs';
import { repoOf } from '../../remotes.mjs';
import { WORKFLOW_FOLDERS } from '../ci-folders.mjs';
import { HOST } from '../web.mjs';
import { ownAccount } from './account.mjs';
import { USER } from './git.mjs';

/** @typedef {import('../../hosts.mjs').Rights} Rights */

const READ = /** @type {Rights} */ ({ code: 'read' });
const WRITE = /** @type {Rights} */ ({ code: 'write' });
const WORKFLOWS = /** @type {Rights} */ ({ code: 'write', workflows: 'write' });
const READS = Object.freeze(['fetch', 'pull', 'clone', 'ls-remote', 'remote', 'archive']);
/** git's own options, then a push's, whose value is the next word. */
const VALUED = Object.freeze(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env']);
const PUSH_VALUED = Object.freeze(['-o', '--push-option', '--receive-pack', '--exec', '--repo']);
/** git's remote helper, its shell and a wrapper or two stand between git's command and this process. */
const ANCESTORS = 8;

/** A process's parent and words, Linux's own record first: ps gives the words flat, and a small image has none. @param {number} pid @returns {{ parent: number, argv: string[] } | null} */
function processAt(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    return { parent: Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]), argv: fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').slice(0, -1) };
  } catch {
    const r = spawnSync('ps', ['-ww', '-o', 'ppid=,args=', '-p', String(pid)], { encoding: 'utf8', timeout: 10_000 });
    const [, parent, words] = /^\s*(\d+)\s+(.*)$/m.exec(r.stdout ?? '') ?? [];
    return parent ? { parent: Number(parent), argv: words.split(' ') } : null;
  }
}

/** The words after `options`, each with its value where it takes one. @param {readonly string[]} words @param {readonly string[]} valued @param {boolean} [all] past the first word too */
function plainWords(words, valued, all = false) {
  const out = [];
  for (let i = 0; i < words.length; i += 1) {
    if (!words[i].startsWith('-')) {
      if (!all) return words.slice(i);
      out.push(words[i]);
    } else if (valued.includes(words[i])) i += 1;
  }
  return out;
}

/** git's command this helper answers, `push` and its words, and the remote git reached for it, a name or an address; null where none is found. @returns {{ command: string[], remote?: string } | null} */
function asking() {
  let pid = process.ppid;
  let remote;
  for (let i = 0; i < ANCESTORS && pid > 1; i += 1) {
    const at = processAt(pid);
    if (!at) return null;
    const command = path.basename(at.argv[0] ?? '') === 'git' ? plainWords(at.argv.slice(1), VALUED) : [];
    if (command[0] === 'remote-https') remote = command[1];
    if (command[0] === 'push' || READS.includes(command[0])) return { command, remote };
    pid = at.parent;
  }
  return null;
}

/** @param {...string} args */
const git = (...args) => spawnSync('git', args, { encoding: 'utf8', timeout: 60_000 });
const out = (/** @type {string[]} */ ...args) => git(...args).stdout?.trim() ?? '';

const linesOf = (/** @type {string[]} */ ...args) => out(...args).split('\n').filter(Boolean);

/** The remotes that are the product's repository: the one pushed to where it has a name. @param {string} repo @param {string} remote */
function remotesOf(repo, remote) {
  const named = linesOf('remote').filter((name) => repoOf(out('remote', 'get-url', name)) === repo.toLowerCase());
  return named.includes(remote) ? [remote] : named;
}

/**
 * Whether a push brings a workflow's change to its branch: against the branch as last fetched, since a merge brings one that is on
 * the host already, and by the commits no branch there has. What git does not answer may bring one.
 * @param {string} source @param {string} target @param {string[]} there the remotes whose branches the host has
 */
function changesWorkflow(source, target, there) {
  const commitOf = (/** @type {string} */ name) => out('rev-parse', '-q', '--verify', `${name}^{commit}`);
  const commit = commitOf(source);
  if (!commit) return true;
  const was = there.map((name) => commitOf(`refs/remotes/${name}/${target.replace(/^refs\/heads\//, '')}`)).filter(Boolean);
  if (was.some((old) => git('diff', '--quiet', old, commit, '--', ...WORKFLOW_FOLDERS).status !== 0)) return true;
  const brought = git('rev-list', '-n', '1', commit, '--not', ...there.map((name) => `--remotes=${name}`), '--', ...WORKFLOW_FOLDERS);
  return brought.status !== 0 || Boolean(brought.stdout.trim());
}

/** What a refspec takes of the refs named, each with its target. @param {string} refspec @param {string[]} refs @returns {[string, string][]} */
function taken(refspec, refs) {
  const [source, target = source] = refspec.replace(/^[+^]/, '').split(':');
  const [opens, ends] = source.split('*');
  const [to, rest = ''] = target.split('*');
  if (ends === undefined) return refs.includes(source) ? [[source, target]] : [];
  return refs.filter((ref) => ref.length >= opens.length + ends.length && ref.startsWith(opens) && ref.endsWith(ends))
    .map((ref) => [ref, `${to}${ref.slice(opens.length, ref.length - ends.length)}${rest}`]);
}

/** Whether a push is given one of these options, which git takes by any prefix that is one option's alone. @param {string[]} words @param {...string} options */
const given = (words, ...options) => words.some((word) => word.length > 3 && options.some((option) => option.startsWith(word)));

/** The refspecs of a push, as git finds them: its words', else the remote's own, else the branch checked out. @param {string[]} words @param {string} remote @param {string[]} configured */
function refspecsOf(words, remote, configured) {
  const [, ...named] = plainWords(words, PUSH_VALUED, true);
  const mirrors = given(words, '--mirror') || out('config', '--type=bool', `remote.${remote}.mirror`) === 'true';
  const specs = [
    ...named.flatMap((word, i) => (word === 'tag' ? [] : named[i - 1] === 'tag' ? [`refs/tags/${word}`] : [word])),
    ...(given(words, '--all', '--branches') ? ['refs/heads/*'] : []), ...(given(words, '--tags') ? ['refs/tags/*'] : []), ...(mirrors ? ['refs/*'] : []),
  ];
  if (specs.length || configured.length) return specs.length ? specs : configured;
  return [out('config', 'push.default') === 'matching' ? ':' : out('symbolic-ref', '-q', 'HEAD') || 'HEAD'];
}

/** What a push sends, each source with its target. @param {string[]} words @param {string} remote @returns {[string, string][]} */
function sentBy(words, remote) {
  const configured = linesOf('config', '--get-all', `remote.${remote}.push`);
  const specs = refspecsOf(words, remote, configured);
  const kept = specs.filter((spec) => spec.startsWith('^'));
  const targetOf = (/** @type {string} */ source) => {
    const full = out('rev-parse', '-q', '--symbolic-full-name', source) || source;
    if (source === 'HEAD') return full;
    const upstream = ['upstream', 'tracking'].includes(out('config', 'push.default')) ? out('config', `branch.${full.replace(/^refs\/heads\//, '')}.merge`) : '';
    return configured.flatMap((spec) => taken(spec, [full]))[0]?.[1] ?? (upstream || full);
  };
  return specs.filter((spec) => !kept.includes(spec)).flatMap((spec) => {
    // Alone it is each branch that both sides have: one not fetched yet cannot be told from one that is not there.
    const [source, target] = (/^\+?:$/.test(spec) ? 'refs/heads/*' : spec).replace(/^\+/, '').split(':');
    if (source.includes('*')) return taken(`${source}:${target ?? source}`, linesOf('for-each-ref', '--format=%(refname)')).filter(([ref]) => !kept.some((no) => taken(no, [ref]).length));
    return source ? [[source, target || targetOf(source)]] : [];
  });
}

/** What git is asking a token for; the right to change a workflow too where what a push sends cannot be told. @param {ReturnType<typeof asking>} asked @param {string} repo @returns {Rights} */
function rightsOf(asked, repo) {
  if (asked && asked.command[0] !== 'push') return READ;
  const { remote, command } = asked ?? {};
  if (!remote || !command) return WORKFLOWS;
  const words = command.slice(1);
  if (given(words, '--delete') || words.some((word) => /^-[^-o]*d/.test(word))) return WRITE;
  const there = remotesOf(repo, remote);
  return sentBy(words, remote).some(([source, target]) => changesWorkflow(source, target, there)) ? WORKFLOWS : WRITE;
}

/** git's answer on stdout, and why there is none. @param {{ action: string, input: string, repo: string, file: string }} o @returns {{ answer: string, why?: string }} */
function answerTo({ action, input, repo, file }) {
  const said = new Map(input.split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  if (said.get('protocol') !== 'https' || said.get('host') !== HOST) return { answer: 'quit=1\n', why: `${repo} is reached over https at ${HOST} alone` };
  const account = ownAccount({ settings: { get: (key) => (key === 'githubAppFile' ? file : null) } });
  if (!account) return { answer: 'quit=1\n', why: 'no App is set' };
  if (action === 'erase') {
    for (const rights of [READ, WRITE, WORKFLOWS]) account.refused({ repo, rights }, said.get('password') ?? '');
    return { answer: '' };
  }
  return { answer: `username=${USER}\npassword=${account.token({ repo, rights: rightsOf(asking(), repo) }).token}\n` };
}

function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { repo: { type: 'string' }, file: { type: 'string' } } });
  const action = positionals[0];
  if (action !== 'get' && action !== 'erase') return;
  let said;
  try {
    said = answerTo({ action, input: fs.readFileSync(0, 'utf8'), repo: String(values.repo), file: String(values.file) });
  } catch (error) {
    said = { answer: action === 'get' ? 'quit=1\n' : '', why: /** @type {Error} */ (error).message };
  }
  if (said.why) process.stderr.write(`== git as the factory's account: ${said.why.split('\n')[0]}\n`);
  process.stdout.write(said.answer);
}

if (isMainModule(import.meta.url)) main();
