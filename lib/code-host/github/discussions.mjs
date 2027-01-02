// @ts-check
// The tracker's Discussions on GitHub (#2907), GraphQL alone: each operation is the call the to-do reader, the grill, the
// market evaluation, the weekly report or the PDF makes, through the runner its caller hands in.
import { attempt } from '../port.mjs';
import { answerOf } from './gh/pages.mjs';
import { standingOf } from './owners.mjs';
import { isAbsent, loginOf } from './tracker.mjs';

/** @typedef {import('../port.mjs').IssueTracker} IssueTracker */

const ONLY = Object.freeze({ graphqlOnly: 'a Discussion' });

const READ = 'query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){discussion(number:$number){url title body updatedAt}}}';
const CATEGORIES = 'query($o:String!,$r:String!){repository(owner:$o,name:$r){id discussionCategories(first:25){nodes{id name}}}}';
const CREATE = 'mutation($repo:ID!,$cat:ID!,$title:String!,$body:String!){createDiscussion(input:{repositoryId:$repo,categoryId:$cat,title:$title,body:$body}){discussion{id url}}}';
const EDIT = 'mutation($id: ID!, $body: String!) { updateDiscussion(input: {discussionId: $id, body: $body}) { discussion { number } } }';
const COMMENT = 'mutation($d:ID!,$body:String!){addDiscussionComment(input:{discussionId:$d,body:$body}){comment{id url}}}';
const NODE = 'id url body createdAt authorAssociation includesCreatedEdit author{__typename login}';

/**
 * @param {import('./tracker.mjs').Over} o
 * @returns {Pick<IssueTracker, 'discussion' | 'discussionComments' | 'discussionCategories' | 'createDiscussion' | 'editDiscussion' | 'commentDiscussion'>}
 */
export function githubDiscussions({ gh, repo }) {
  const [owner, name] = repo.split('/');
  const at = `repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)})`;
  /** @param {string} query @param {string[]} [vars] @param {string} [input] */
  const ask = (query, vars = [], input) => answerOf(gh(['api', 'graphql', '-f', `query=${query}`, ...vars], input, ONLY), 'a Discussion')?.data;
  const idOf = (/** @type {number} */ n) => {
    const id = ask(`query { repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { discussion(number: ${Number(n)}) { id number title body } } }`)?.repository?.discussion?.id;
    if (!id) throw new Error(`no Discussion #${n}`);
    return String(id);
  };
  const home = () => {
    const found = ask(CATEGORIES, ['-f', `o=${owner}`, '-f', `r=${name}`])?.repository;
    if (!Array.isArray(found?.discussionCategories?.nodes)) throw new Error(`${repo}'s Discussion categories could not be read`);
    return { id: String(found.id), categories: /** @type {{ id: string, name: string }[]} */ (found.discussionCategories.nodes) };
  };
  return {
    discussion: (n) =>
      attempt('discussion', () => {
        let d;
        try {
          d = ask(READ, ['-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${Number(n)}`])?.repository?.discussion;
        } catch (error) {
          if (isAbsent(error)) return null;
          throw error;
        }
        if (!d) throw new Error(`Discussion #${n} could not be read`);
        return { number: Number(n), title: d.title, body: d.body, url: d.url, updatedAt: d.updatedAt };
      }),
    // A reply under a comment is not read, as the PDF's own read leaves it out.
    discussionComments: (n) =>
      attempt('discussionComments', () => {
        const query = `query($endCursor:String){${at}{discussion(number:${Number(n)}){title url body comments(first:100,after:$endCursor){nodes{${NODE}} pageInfo{hasNextPage endCursor}}}}}`;
        const pages = answerOf(gh(['api', 'graphql', '--paginate', '--slurp', '-f', `query=${query}`], undefined, ONLY), `Discussion #${n}'s comments`);
        const lists = Array.isArray(pages) ? pages.map((p) => p?.data?.repository?.discussion?.comments) : [];
        if (!lists.length || !lists.every((l) => Array.isArray(l?.nodes)) || lists.at(-1).pageInfo?.hasNextPage) throw new Error(`Discussion #${n}'s comments could not all be read`);
        return lists.flatMap((l) => l.nodes).map((c) => ({
          ...{ id: String(c.id), author: loginOf(c.author), standing: standingOf(c.authorAssociation), body: c.body },
          ...{ url: c.url, createdAt: c.createdAt, edited: c.includesCreatedEdit ?? null },
        }));
      }),
    discussionCategories: () => attempt('discussionCategories', () => home().categories.map((c) => c.name)),
    createDiscussion: ({ title, body, category }) =>
      attempt('createDiscussion', () => {
        const { id, categories } = home();
        const kind = categories.find((c) => c.name === category);
        if (!kind) throw new Error(`${repo} has no Discussion category ${category}`);
        const url = String(ask(CREATE, ['-f', `repo=${id}`, '-f', `cat=${kind.id}`, '-f', `title=${title}`, '-F', 'body=@-'], body)?.createDiscussion?.discussion?.url);
        const number = Number(/\/discussions\/(\d+)$/.exec(url)?.[1]);
        if (!number) throw new Error(`could not read the new Discussion's number from "${url}"`);
        return { number, url };
      }),
    editDiscussion: (n, body) =>
      attempt('editDiscussion', () => {
        if (!ask(EDIT, ['-f', `id=${idOf(n)}`, '-f', `body=${body}`])?.updateDiscussion?.discussion) throw new Error(`GitHub did not say Discussion #${n} was edited`);
        return null;
      }),
    commentDiscussion: (n, body) =>
      attempt('commentDiscussion', () => {
        const made = ask(COMMENT, ['-f', `d=${idOf(n)}`, '-F', 'body=@-'], body)?.addDiscussionComment?.comment;
        if (!made?.id) throw new Error(`GitHub did not name the comment made on Discussion #${n}`);
        return { id: String(made.id), url: String(made.url) };
      }),
  };
}
