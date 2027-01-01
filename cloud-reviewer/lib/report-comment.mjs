// @ts-check
// A car report as one comment on its pull request, through the code host's port (#2919).
import { productPorts, valueOf } from '../../lib/code-host/hosts.mjs';

/** @typedef {import('../../lib/code-host/port.mjs').CodeHost} CodeHost */

export const MARK = '<!-- car-report -->';

/** This account's report on the pull request, or null. @param {number} pr @param {CodeHost} [host] */
export function myReport(pr, host = productPorts().codeHost) {
  const me = valueOf(host.account()).login;
  return valueOf(host.comments(pr)).find((cm) => cm.author === me && cm.body.startsWith(MARK)) ?? null;
}

/** The account's own report is written over, never posted twice. @param {number} pr @param {string} body @param {CodeHost} host */
export function postReport(pr, body, host) {
  const mine = myReport(pr, host);
  valueOf(mine ? host.editComment(mine.id, body) : host.comment(pr, body));
}
