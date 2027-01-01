// @ts-check
// The pull request of a branch of the repository itself on GitHub (#2919). `gh pr view <branch>` answers no fork's; the
// port's `prs`, which is `gh pr list --head`, answers both and does not tell them apart.

/** @typedef {Pick<import('../port.mjs').Pr, 'number' | 'state' | 'base' | 'head' | 'body'>} OwnPr */

/** gh's `--json` names. @type {Readonly<Record<keyof OwnPr, string>>} */
const JSON_OF = Object.freeze({ number: 'number', state: 'state', base: 'baseRefName', head: 'headRefOid', body: 'body' });

/** An open one before the rest; a throw where there is none. @param {import('../hosts.mjs').Runner} gh @param {string} branch @param {string} [repo] owner/name, the checkout's where not given @returns {OwnPr} */
export function ownPr(gh, branch, repo) {
  const row = JSON.parse(gh(['pr', 'view', branch, ...(repo ? ['--repo', repo] : []), '--json', Object.values(JSON_OF).join(',')]));
  return /** @type {OwnPr} */ (Object.fromEntries(Object.entries(JSON_OF).map(([field, name]) => [field, row[name]])));
}
