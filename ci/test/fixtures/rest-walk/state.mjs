// @ts-check
import { config } from '../../../../lib/config.mjs';

export const TRAIN = 7100;
export const CAR = 7101;
export const PR = 7110;
export const RELEASE_PR = 7120;
export const [HEAD, BASE, MERGE] = ['a', 'b', 'c'].map((c) => c.repeat(40));
export const BRANCH = 'train/0.9.98';
export const PROJECT = 'PVT_walk';
export const T0 = '2026-12-09T08:00:00Z';
const T1 = '2026-12-09T09:00:00Z';

/** @param {{ go?: boolean }} [o] */
export const trainBody = ({ go = true } = {}) =>
  ['**Kind:** standard', '**Version:** 0.9.98.', '**State:** ready.', '', "## Before the start: the owner's go", '', ...['Authority', 'Models', 'Lanes: 1'].map((box) => `- [${go ? 'x' : ' '}] **${box}** as below.`), '', '## The train', '', '| # | car | depends on | touches |', '|---|---|---|---|', `| 1 | #${CAR}: The car | — | \`train/a.mjs\` |`].join('\n');

const b64 = (/** @type {string} */ text) => Buffer.from(text).toString('base64');
const WORKFLOW = 'on:\n  pull_request:\n    paths: [train/**]\njobs: {}\n';

/** Each issue's revisions newest first, as GitHub lists them. */
export function walkState() {
  const pull = { number: PR, title: `feat: the car (#${CAR})`, body: `Closes #${CAR}`, state: 'open', draft: false, merged_at: null, merge_commit_sha: MERGE, mergeable_state: 'clean', labels: [], created_at: T1, updated_at: T1, closed_at: null, html_url: `https://github.com/${config().repo}/pull/${PR}`, head: { ref: `feat/${CAR}-car`, sha: HEAD }, base: { ref: BRANCH, sha: BASE } };
  return {
    repo: config().repo,
    issues: {
      [TRAIN]: { title: 'Autopilot train: Walk 0.9.98', body: trainBody(), created_at: T0, subs: [CAR], edits: [{ id: 'UCE_1', at: T1, by: 'owner', body: trainBody() }, { id: 'UCE_0', at: T0, by: 'owner', body: trainBody({ go: false }) }] },
      [CAR]: { title: 'The car', body: '**Developer effort:** high', created_at: T0, parent: TRAIN, subs: [], edits: [] },
    },
    pulls: [pull],
    board: {
      number: config().boardNumber,
      node_id: PROJECT,
      fields: [
        { id: 31, node_id: 'PVTF_car', name: 'Car', data_type: 'number' },
        { id: 32, node_id: 'PVTSSF_train', name: 'Train', data_type: 'single_select', options: [{ id: 'opt1', name: { raw: 'Earlier · v0.9.97 ·' }, description: { raw: 'train #7000' }, color: 'GRAY' }] },
      ],
      items: [{ id: 501, node_id: `PVTI_${CAR}`, content_type: 'Issue', number: CAR, fields: [] }],
    },
    trees: { [HEAD]: [{ path: '.github', type: 'tree', sha: 'dot' }], dot: [{ path: 'workflows', type: 'tree', sha: 'wf' }], wf: [{ path: 'ci.yml', type: 'blob', sha: 'blob1', size: WORKFLOW.length }] },
    blobs: { blob1: { encoding: 'base64', content: b64(WORKFLOW), size: WORKFLOW.length } },
    checks: [{ app: { slug: 'cloudflare-workers-and-pages' }, name: 'Cloudflare Pages: acme-app', status: 'completed', conclusion: 'success', completed_at: '2026-12-09T10:05:00Z', details_url: 'https://dash.cloudflare.com/x' }],
    runs: [{ id: 9, workflow_id: 9, name: 'ci', path: '.github/workflows/ci.yml', status: 'completed', conclusion: 'success', check_suite_id: 9, run_attempt: 1 }],
  };
}
