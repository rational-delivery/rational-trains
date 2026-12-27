// @ts-check
import fs from 'node:fs';
import path from 'node:path';

import { firstLine } from '../lib/command-result.mjs';
import { loadSettings } from '../lib/settings.mjs';
import { systemPrefix } from '../lib/system-root.mjs';

const REAP_TIMEOUT_MS = 120_000;

/**
 * The tick's last step, the reaper as a child from the dispatcher's worktree: --apply only on a tick with the hours or the
 * disk floor on, the reaper removing under the floor alone while the hours are 0 (#1842); its disk warning joins its line.
 * @param {{ env: NodeJS.ProcessEnv, [place: string]: any }} c  the tick's config: its worktree, checkout and env
 * @param {(cmd: string, args: string[], opts: { timeout: number }) => { status: number | null, stdout: string, stderr: string, error: string | null }} run
 * @param {{ dry: boolean }} o
 * @returns {string | null}
 */
export function reapStep(c, run, { dry }) {
  try {
    const script = path.join(c.worktree, `${systemPrefix()}train/worktree-reaper.mjs`);
    if (!fs.existsSync(script)) return null;
    const settings = loadSettings({ env: c.env });
    const apply = !dry && (Number(settings.get('worktreeReapHours') ?? 0) > 0 || Number(settings.get('diskFloorGb') ?? 0) > 0);
    const r = run(process.execPath, [script, ...(apply ? ['--apply'] : []), '--checkout', c.checkout, '--no-inventory'], { timeout: REAP_TIMEOUT_MS });
    const lines = String(r.stdout ?? '').trim().split('\n');
    // A dry run's `removal:` line follows the summary (#2110).
    const summary = lines.findLast((l) => l.startsWith('worktrees: '));
    const warning = lines.find((l) => l.startsWith('disk warning: '));
    if (summary) return warning ? `${summary}; ${warning}` : summary;
    return r.status == null && /ETIMEDOUT/.test(String(r.error)) ? `worktree reaper timed out after ${REAP_TIMEOUT_MS / 1000} s` : `worktree reaper failed (${firstLine(r)})`;
  } catch (error) {
    return `worktree reaper not run (${String(error?.message ?? error).split('\n')[0]})`;
  }
}
