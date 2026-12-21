// `gh issue|pr comment <n> --body <text>` (or `--body-file -`) over REST.
import { flagsOf, isNumber, repoPath } from '../twin-parts.mjs';

const FLAGS = { '--body': { name: 'body' }, '-b': { name: 'body' }, '--body-file': { name: 'bodyFile' }, '-F': { name: 'bodyFile' }, '--repo': { name: 'repo' }, '-R': { name: 'repo' } };

/** @type {import('../twin-parts.mjs').Twin} */
export function comment([noun, verb, n, ...rest], input) {
  if (!['issue', 'pr'].includes(noun) || verb !== 'comment' || !isNumber(n)) return null;
  const f = flagsOf(rest, FLAGS);
  const base = f && repoPath(f.repo);
  if (!base || (f.body === undefined) === (f.bodyFile === undefined)) return null;
  if (f.bodyFile !== undefined && (f.bodyFile !== '-' || input == null)) return null;
  return { args: ['api', '--method', 'POST', `${base}/issues/${n}/comments`, '--input', '-', '--jq', '.html_url'], input: JSON.stringify({ body: f.body ?? input }), answer: (text) => text };
}
