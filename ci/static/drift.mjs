// The push for a run's drift (#1781), which cloud-test.sh asks of ratchet.mjs --notify-drift: a new advisory on a package no
// car changed is said to the owner's phone once.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';

/**
 * The push for a run's drift: its notes not in `pushed`, and the text; null when there is none.
 * @param {any} summary
 * @param {Set<string>} pushed
 * @returns {{ notes: string[], text: string } | null}
 */
export function driftNotice(summary, pushed = new Set()) {
  const rows = (Array.isArray(summary?.staticAnalysis?.tools) ? summary.staticAnalysis.tools : []).flatMap((t) => (Array.isArray(t.drift) ? t.drift.map((r) => ({ tool: t.tool, ...r })) : []));
  const notes = [...new Set(rows.flatMap((r) => (Array.isArray(r.notes) ? r.notes : [])))].filter((n) => typeof n === 'string' && !pushed.has(n)).sort();
  if (!notes.length) return null;
  const what = rows.map((r) => `${r.tool} · ${r.rule} ${r.count}, baseline ${r.baseline}`).join('; ');
  return { notes, text: `New advisory on a package no car changed (${what}), on ${summary.branch ?? 'a car'}: reported, not failed; a release into main fails on it. Not pushed before: ${notes.join(', ')}` };
}

const pushedIn = (record) => {
  try {
    return new Set(fs.readFileSync(record, 'utf8').split('\n').filter(Boolean));
  } catch {
    return new Set();
  }
};

/** Pushes the drift of the summary on stdin, its notes kept in `record`. @param {string} record @returns {number} the exit code, 0 whatever became of the push */
export function notifyDrift(record) {
  let summary = null;
  try {
    summary = JSON.parse(fs.readFileSync(0, 'utf8'));
  } catch {
    // No summary: nothing to push.
  }
  const notice = driftNotice(summary, pushedIn(record));
  if (!notice) return 0;
  const sent = spawnSync(path.join(systemRoot(), 'train', 'notify.sh'), [], { input: notice.text, encoding: 'utf8', timeout: 30_000 });
  if (sent.status !== 0) {
    console.log(`== static drift: the push did not go (notify.sh exit ${sent.status ?? sent.signal}); it is tried again on the next run`);
    return 0;
  }
  fs.mkdirSync(path.dirname(record), { recursive: true });
  fs.appendFileSync(record, `${notice.notes.join('\n')}\n`);
  console.log(`== static drift: pushed to the phone once: ${notice.notes.join(', ')}`);
  return 0;
}
