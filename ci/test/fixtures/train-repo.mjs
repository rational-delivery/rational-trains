import { execFileSync } from 'node:child_process';

/** The body of a lane brief brief-check.mjs calls clean: the two headings #2340 asks for, each with text. */
export const BRIEF_BODY = '## Authority\nThe grant.\n\n## Rules\nThe rules.\n';

/**
 * `dir` made a repository that is its own origin, with the train's branch over an empty tree: brief-check.mjs --write fetches
 * it with no network, and fills the tool's own template. @param {string} dir @param {string} version
 */
export function trainRepo(dir, version) {
  const git = (/** @type {string[]} */ ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'base');
  git('branch', `train/${version}`);
  git('remote', 'add', 'origin', dir);
}
