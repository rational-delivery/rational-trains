import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { claudeToRun } from '../../lib/config.mjs';
import { checkTrainArgs, git, NET, resolveTrain, trainIssueOf } from './train-run.mjs';

/**
 * The close-out reviewers' flags, each reviewer's own defaults beside the shared ones.
 * @param {{ parallel: string, model?: string, timeout?: string }} defaults
 * @param {string[]} [args]
 */
export function trainArgs({ parallel, model, timeout }, args) {
  const { values: a } = parseArgs({
    args,
    options: {
      train: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      prs: { type: 'string' },
      post: { type: 'string' },
      parallel: { type: 'string', default: parallel },
      out: { type: 'string' },
      model: { type: 'string', ...(model === undefined ? {} : { default: model }) },
      effort: { type: 'string' },
      timeout: { type: 'string', ...(timeout === undefined ? {} : { default: timeout }) },
      'dry-run': { type: 'boolean', default: false },
    },
  });
  if (a['dry-run'] && a.post) throw new Error('--dry-run records and posts nothing: drop --post');
  return { a, named: checkTrainArgs(a) };
}

/**
 * Claude Code on PATH, origin fetched, the range resolved and the train issue named.
 * @param {Parameters<typeof resolveTrain>[0] & { 'dry-run'?: boolean }} a
 * @param {number | null} named
 * @param {string} [why]
 */
export async function trainStart(a, named, why = '') {
  let claude;
  try {
    claude = claudeToRun(process.env);
  } catch (error) {
    throw new Error(`${error.message}${why}`);
  }
  try {
    execFileSync(claude, ['--version'], { stdio: 'ignore', timeout: 30_000 });
  } catch {
    throw new Error(`claude (Claude Code) at ${claude} does not run${why}`);
  }
  const repo = git(process.cwd(), 'rev-parse', '--show-toplevel');
  execFileSync('git', ['fetch', '--quiet', 'origin'], { cwd: repo, ...NET });
  const { train, to } = resolveTrain(a, repo);
  const dry = Boolean(a['dry-run']);
  return { repo, train, to, dry, trainIssue: dry ? named : await trainIssueOf(named, train) };
}
