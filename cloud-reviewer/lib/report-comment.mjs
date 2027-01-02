// @ts-check
// A car report as one comment on its pull request, through the code host's port (#2919).
import { productPorts } from '../../lib/code-host/hosts.mjs';
import { ownComment, putOwnComment } from '../../quality/host.mjs';

/** @typedef {import('../../lib/code-host/port.mjs').CodeHost} CodeHost */

export const MARK = '<!-- car-report -->';

/** This account's report on the pull request, or null. @param {number} pr @param {CodeHost} [host] */
export const myReport = (pr, host = productPorts().codeHost) => ownComment(host, pr, MARK);

/** The account's own report is written over, never posted twice. @param {number} pr @param {string} body @param {CodeHost} host */
export const postReport = (pr, body, host) => putOwnComment(host, pr, body, myReport(pr, host));
