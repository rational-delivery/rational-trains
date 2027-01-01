const HOME = { repository: { nameWithOwner: 'o/r' } };

/**
 * What the tracker's adapter asks gh of a train's cars and of an issue, answered from plain data; null for any other call,
 * which the test answers itself. An issue not named here has an empty body and no label.
 * @param {string[]} args @param {{ cars?: number[], issues?: Record<string, object> }} [world]
 */
export function trackerAnswer(args, { cars = [], issues = {} } = {}) {
  if (args[1] === 'graphql' && args.some((a) => /subIssues\(/.test(a))) {
    const subIssues = { nodes: cars.map((number) => ({ number, ...HOME })), pageInfo: { hasNextPage: false, endCursor: null } };
    return JSON.stringify({ data: { repository: { issue: { ...HOME, subIssues } } } });
  }
  if (args[0] !== 'issue' || args[1] !== 'view') return null;
  return JSON.stringify({ url: `https://github.com/o/r/issues/${args[2]}`, body: '', labels: [], updatedAt: '2026-12-31T10:00:00Z', ...issues[args[2]] });
}
