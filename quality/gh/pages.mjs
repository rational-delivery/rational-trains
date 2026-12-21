/** @param {string} fields @param {string | null} [after] */
export const subIssuePage = (fields, after = null) => `subIssues(first: 100${after ? `, after: ${JSON.stringify(after)}` : ''}) { nodes { ${fields} } pageInfo { hasNextPage endCursor } }`;

// A page that does not read throws: a partial list is never handed on as the whole.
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

/** #2216: every page of a REST read, as gh's `--slurp` gives them; a page that fails throws, never drops a row. @param {(args: string[]) => string} gh @param {string} url */
export function restPages(gh, url) {
  const pages = answerOf(gh(['api', '--paginate', '--slurp', url]), url.split('?')[0]);
  if (!Array.isArray(pages)) throw new Error(`GitHub answered ${url.split('?')[0]} with no pages`);
  return pages;
}
