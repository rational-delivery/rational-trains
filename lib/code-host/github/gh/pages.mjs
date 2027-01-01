/** @param {string} fields @param {string | null} [after] */
export const subIssuePage = (fields, after = null) => `subIssues(first: 100${after ? `, after: ${JSON.stringify(after)}` : ''}) { nodes { ${fields} } pageInfo { hasNextPage endCursor } }`;

/** A page that does not read throws: a partial list is never handed on as the whole. @param {any} first @param {(after: string) => any} next @param {{ max?: number }} [o] @returns {any[]} */
export function allPages(first, next, { max = 50 } = {}) {
  const nodes = [...(first?.nodes ?? [])];
  let page = first;
  for (let i = 0; page?.pageInfo?.hasNextPage; i += 1) {
    if (!page.pageInfo.endCursor || i >= max) throw new Error('a page of the list could not be read');
    page = next(page.pageInfo.endCursor);
    if (!Array.isArray(page?.nodes)) throw new Error('a page of the list could not be read');
    nodes.push(...page.nodes);
  }
  return nodes;
}

/** An answer that is no JSON names its call and its size. @param {string} text @param {string} what */
export function answerOf(text, what) {
  try {
    return JSON.parse(text || 'null');
  } catch {
    throw new Error(`GitHub answered ${what} with ${Math.round(String(text).length / 1024)} KB that is not JSON`);
  }
}

const PAGES = 10;

/** Every page of one list the host pages by 100; one longer than PAGES is refused, never cut (#2909). @param {(args: string[]) => any} gh @param {string} url @param {string} key @returns {any[]} */
export function pagesOf(gh, url, key) {
  const pages = [];
  let seen = 0;
  for (let page = 1; page <= PAGES; page += 1) {
    const body = gh(['api', `${url}${url.includes('?') ? '&' : '?'}per_page=100&page=${page}`]);
    pages.push(body);
    seen += body?.[key]?.length ?? 0;
    if (!body?.[key]?.length || seen >= Number(body.total_count)) return pages;
  }
  throw new Error(`GitHub lists more than ${seen} ${key.replaceAll('_', ' ')}, and a list that is cut is no evidence`);
}

/** #2216: every page of a REST read, as gh's `--slurp` gives them; a page that fails throws, never drops a row. @param {(args: string[]) => string} gh @param {string} url */
export function restPages(gh, url) {
  const pages = answerOf(gh(['api', '--paginate', '--slurp', url]), url.split('?')[0]);
  if (!Array.isArray(pages)) throw new Error(`GitHub answered ${url.split('?')[0]} with no pages: not a list`);
  return pages;
}
