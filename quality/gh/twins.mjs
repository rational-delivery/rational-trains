// The REST twins: each module reads the whole command and its stdin itself, so a new form is an edit of its own module alone.
import { comment } from './twins/comment.mjs';
import { issueCommands } from './twins/issue-commands.mjs';
import { issueView } from './twins/issue-view.mjs';
import { pr } from './twins/pr.mjs';
import { repo } from './twins/repo.mjs';

const TWINS = [issueView, issueCommands, comment, pr, repo];

/** The command's REST twin, or null where none answers it as gh would. @param {string[]} args @param {string} [input] */
export function restFallback(args, input) {
  const argv = args.map(String);
  for (const twin of TWINS) {
    const rest = twin(argv, input);
    if (rest) return rest;
  }
  return null;
}
