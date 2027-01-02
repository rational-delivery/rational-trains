// @ts-check
// GitHub's address, the web addresses under it (#2906) and what a machine needs to reach it (#2920). It imports nothing: the settings' loader and the push hook reach it.

export const HOST = 'github.com';
const ORIGIN = `https://${HOST}/`;
export const API = `https://api.${HOST}`;

/** @param {string} repo owner/name @returns {import('../remotes.mjs').Web} */
function web(repo) {
  const at = `${ORIGIN}${repo}`;
  return Object.freeze({
    repository: at,
    clone: `${at}.git`,
    issue: (n) => `${at}/issues/${n}`,
    pr: (n) => `${at}/pull/${n}`,
    commit: (sha) => `${at}/commit/${sha}`,
    file: (path, branch) => `${at}/blob/${branch}/${path}`,
    wiki: (page) => `${at}/wiki/${page}`,
    comment: (n, id) => `${at}/issues/${n}#issuecomment-${id}`,
    postComment: (n) => `${API}/repos/${repo}/issues/${n}/comments`,
  });
}

/** @type {Readonly<import('../remotes.mjs').Needs>} */
const needs = Object.freeze({
  name: 'GitHub',
  tools: Object.freeze(['gh']),
  login: Object.freeze({ key: 'gh', label: 'gh logged in', variables: Object.freeze(['GH_TOKEN']), own: 'githubAppFile', ask: Object.freeze(/** @type {const} */ (['gh', 'auth', 'status'])) }),
});

/** The key GitHub publishes, pinned: a build trusts no other. @type {Readonly<import('../remotes.mjs').Checkout>} */
const checkout = Object.freeze({
  remote: (repo) => `git@${HOST}:${repo}.git`,
  knownHosts: `${HOST} ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl`,
});

/** @param {string} repo owner/name @returns {Readonly<import('../remotes.mjs').Templates>} */
function templates(repo) {
  const { issue, pr, commit } = web(repo);
  return Object.freeze({ issue: issue('{n}'), pr: pr('{n}'), commit: commit('{sha}') });
}

/** @param {string} repo owner/name @returns {Readonly<import('../remotes.mjs').Argv>} */
const argv = (repo) => Object.freeze({
  comment: (n) => ['gh', 'issue', 'comment', String(n), '--repo', repo, '--body'],
  star: ['gh', 'api', '-X', 'PUT', `user/starred/${repo}`],
});

/** By the row's repository, never its pull request's address: a row with none has these too. @type {import('../remotes.mjs').UrlSql} */
const bigquery = {
  mine: (url) => `STARTS_WITH(${url}, '${ORIGIN}')`,
  issue: ({ repo }, n) => `CONCAT('${ORIGIN}', ${repo}, '/issues/', CAST(${n} AS STRING))`,
  commit: ({ repo }, sha) => `CONCAT('${ORIGIN}', ${repo}, '/commit/', ${sha})`,
};
/** @type {import('../remotes.mjs').UrlSql} */
const sqlite = {
  mine: (url) => `starts_with(${url}, '${ORIGIN}')`,
  issue: ({ repo }, n) => `concat('${ORIGIN}', ${repo}, '/issues/', CAST(${n} AS TEXT))`,
  commit: ({ repo }, sha) => `concat('${ORIGIN}', ${repo}, '/commit/', ${sha})`,
};
const sql = Object.freeze({ bigquery: Object.freeze(bigquery), sqlite: Object.freeze(sqlite) });

/** @type {Readonly<import('../remotes.mjs').Host>} */
export const github = Object.freeze({ host: HOST, origin: ORIGIN, ssh: Object.freeze([`git@${HOST}:`, `ssh://git@${HOST}/`]), web, templates, argv, sql, checkout, needs });
