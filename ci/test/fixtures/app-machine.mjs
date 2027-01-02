// A machine whose factory has a GitHub App and whose person has a login of their own (#2961): their git helper and their ~/.netrc
// both answer for github.com, where the product is a private repository. `who()` is who signed in to it, so a test reads at once
// that the App did and the person did not.
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { NAMES_ENV, REPO } from '../../../lib/test-names.mjs';
import { githubApp } from './github-app.mjs';
import { privateRemote } from './private-remote.mjs';

export const ORIGIN = `https://github.com/${REPO}.git`;
const PERSON = 'person';
const APP = 'x-access-token';
const WORKFLOW = '.github/workflows/ci.yml';

/** @param {import('node:test').TestContext} t @param {{ lay?: (checkout: string) => void, files?: Record<string, string>, world?: object, login?: boolean }} [o] lay: what else the product's first commit holds; login: whether the person has one */
export async function appMachine(t, { lay, files = {}, world = {}, login = true } = {}) {
  const github = await githubApp(t, world);
  const remote = await privateRemote(t, { repo: REPO });
  const { HOME: home } = github.env;
  const askedPerson = path.join(remote.dir, 'person-asked');
  fs.mkdirSync(home, { recursive: true });
  const theirs = `[credential]\n\thelper = "!f() { echo \\"$1\\" >> '${askedPerson}'; echo username=${PERSON}; echo password=theirs; }; f"\n`;
  fs.writeFileSync(path.join(home, '.gitconfig'), `${remote.config}[user]\n\tname = A Person\n\temail = person@example.invalid\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n${login ? theirs : ''}`);
  if (login) fs.writeFileSync(path.join(home, '.netrc'), `machine github.com login ${PERSON} password theirs\n`, { mode: 0o600 });
  // ssh knows one alias of GitHub's, and says so where it is asked to connect.
  const bin = path.join(remote.dir, 'ssh-bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'ssh'), '#!/bin/sh\n[ "$1" = -G ] || { echo "ssh was asked: $*" >&2; exit 255; }\ncase $3 in github-work) echo "hostname ssh.github.com";; *) echo "hostname $3";; esac\n', { mode: 0o755 });
  const { RT_GITHUB_APP_FILE: file, ...own } = { ...github.env, PATH: `${bin}${path.delimiter}${github.env.PATH}` };
  /** The person's own shell, and the factory's, which has the App in its environment. */
  const shell = { ...own, ...NAMES_ENV, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', LANG: 'C' };
  const env = { ...shell, RT_GITHUB_APP_FILE: file };
  const run = (/** @type {string} */ cwd, /** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {Record<string, string | undefined>} */ by = env) => spawnSync(cmd, args, { cwd, encoding: 'utf8', env: by, timeout: 120_000 });
  const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => {
    const r = run(cwd, 'git', args, shell);
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const commit = (/** @type {string} */ cwd, /** @type {Record<string, string>} */ put, message = 'a change') => {
    for (const [name, text] of Object.entries(put)) {
      fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true });
      fs.writeFileSync(path.join(cwd, name), text);
    }
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '--allow-empty', '-m', message);
    return git(cwd, 'rev-parse', 'HEAD');
  };
  const checkout = path.join(remote.dir, 'checkout');
  git(remote.dir, 'init', '-q', checkout);
  lay?.(checkout);
  commit(checkout, { 'README.md': 'a product\n', [WORKFLOW]: 'on: push\n', ...files }, 'main');
  fs.mkdirSync(path.dirname(remote.bare), { recursive: true });
  git(remote.dir, 'clone', '-q', '--bare', checkout, remote.bare);
  git(checkout, 'remote', 'add', 'origin', ORIGIN);
  git(checkout, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  return {
    github, remote, home, shell, env, checkout, run, git, commit, askedPerson, WORKFLOW,
    /** A new commit on the remote's branch, as another machine would push it. */
    advance: (/** @type {Record<string, string>} */ put = {}, branch = 'main') => {
      const at = fs.mkdtempSync(path.join(remote.dir, 'another-'));
      git(at, 'clone', '-q', '--branch', branch, remote.bare, '.');
      const sha = commit(at, put, 'another change');
      git(at, 'push', '-q', 'origin', `HEAD:${branch}`);
      return sha;
    },
    /** Who signed in since the last look, each once as `<who> <fetch or push>`; no other host was reached and the person's helper was asked only where they did. */
    who: () => {
      const seen = [...new Set(remote.signedIn().map((r) => `${r.user === APP && r.password !== 'theirs' ? 'app' : PERSON} ${r.does}`))].sort();
      assert.deepEqual(remote.elsewhere(), []);
      if (!seen.some((s) => s.startsWith(PERSON))) assert.equal(fs.existsSync(askedPerson), false, "the person's helper was asked");
      fs.rmSync(askedPerson, { force: true });
      remote.forget();
      return seen;
    },
  };
}
