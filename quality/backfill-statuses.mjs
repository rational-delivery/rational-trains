#!/usr/bin/env node
// Backfills status_in_progress from the train issue's "**Car N (#M) started:**" comments; GitHub keeps no field history.
//   node rational-trains/quality/backfill-statuses.mjs --train 616 [--post]
import { parseArgs } from 'node:util';

import { gcloudToken, ofRepo, query } from './journal.mjs';
import { portsOn } from './host.mjs';
import { record } from './record.mjs';
import { statusEvent } from './statuses.mjs';
import { valueOf } from '../lib/code-host/hosts.mjs';
import { isMain } from '../lib/main.mjs';

export function startsOf(comments) {
  const out = new Map();
  for (const c of comments) {
    const m = String(c.body ?? '').match(/^\*\*Car \d+ \(#(\d+)\) started:\*\*/m);
    if (m && !out.has(Number(m[1]))) out.set(Number(m[1]), c.created_at);
  }
  return [...out.entries()];
}

/** @param {number} train @param {{ post?: boolean, gh?: import('./host.mjs').Gh, tracker?: import('../lib/code-host/port.mjs').IssueTracker, queryImpl?: typeof query, recordImpl?: typeof record, token?: string }} [opts] */
export async function backfill(train, { post = false, gh, tracker = portsOn(gh).tracker, queryImpl = query, recordImpl = record, token } = {}) {
  const comments = valueOf(tracker.comments(Number(train))).map((c) => ({ body: c.body, created_at: c.createdAt }));
  const starts = startsOf(comments);
  if (!starts.length) return { rows: [] };
  const auth = token ?? gcloudToken();
  const have = new Set((await queryImpl(`SELECT DISTINCT detail FROM \`{{project}}.{{dataset}}.car_events_latest\` WHERE stage = 'status_in_progress' AND detail IN (${starts.map(([n]) => `'#${n}'`).join(', ')}) AND ${ofRepo()}`, { token: auth, from: 'write' })).map((r) => r.detail));
  const rows = starts.filter(([n]) => !have.has(`#${n}`)).map(([n, ts]) => statusEvent({ issue: n, status: 'In Progress', ts, source: 'backfill' }));
  if (post && rows.length) await recordImpl({ car_events: rows });
  return { rows };
}

if (isMain(import.meta.url)) {
  const { values: a } = parseArgs({ options: { train: { type: 'string' }, post: { type: 'boolean', default: false } } });
  if (!Number(a.train)) {
    process.stderr.write('usage: backfill-statuses.mjs --train N [--post]\n');
    process.exit(2);
  }
  const { rows } = await backfill(Number(a.train), { post: a.post });
  for (const r of rows) console.log(`${a.post ? 'recorded' : 'would record'} ${r.detail} In Progress at ${r.ts}`);
  if (!rows.length) console.log('== nothing to backfill');
}
