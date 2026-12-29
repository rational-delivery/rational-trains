// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { SYSTEM_BASELINE_DIR, listTools } from '../static/ratchet.mjs';
import { LIMIT_MS, limitOf, stageLimits } from '../static/run.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const OWN = { eslint: 240_000, mutator: 300_000, 'rt-tsc': 240_000, semgrep: 600_000 };
const TOOLS = listTools([SYSTEM_BASELINE_DIR]);

/** The stage's limits on a machine of `cores`, from the system's defaults and `env` alone. */
function limitsAt(t, cores, env = {}) {
  const box = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2709-'));
  t.after(() => fs.rmSync(box, { recursive: true, force: true }));
  return stageLimits({ settings: loadSettings({ env: { HOME: box, ...env }, root: box, repoRoot: box, localDir: box }), cores });
}

/** Every tool's limit as the stage reads it. @param {{ limitMs: number, scale: number }} limits */
const each = async ({ limitMs, scale }) => Object.fromEntries(await Promise.all(TOOLS.map(async (tool) => [tool, await limitOf(tool, { fallback: limitMs, scale })])));

test('[2709-f77f2a] rt-tsc and eslint have 240 s and semgrep 600 s, scaled with the machine, every tool 30 s under the stage\'s own limit', async (t) => {
  // protects: a slow build machine losing an enforced tool's result, or the stage killed before a tool's own timer (unit)
  const whole = await each(limitsAt(t, 32));
  for (const [tool, ms] of Object.entries(OWN)) assert.equal(whole[tool], ms, tool);
  for (const cores of [1, 2, 4, 8, 12, 16, 24, 31, 32, 64]) {
    const limits = limitsAt(t, cores);
    for (const [tool, ms] of Object.entries(await each(limits))) {
      assert.equal(ms, Math.min(Math.round(whole[tool] * limits.scale), (Math.min(1320, 630 * limits.scale) - 30) * 1000), `${tool} on ${cores} cores`);
      assert.ok(ms <= (limits.stageSeconds - 30) * 1000, `${tool}'s ${ms} ms on ${cores} cores, the stage ${limits.stageSeconds} s`);
    }
  }
});

test('[2709-cd99d7] RT_STATIC_LIMIT_MS as set rules every tool with no limit of its own, and the page names those that have one', async (t) => {
  // protects: a deployment's setting overridden by an adapter's limit the page does not name (unit)
  const limits = limitsAt(t, 8, { RT_STATIC_LIMIT_MS: '45000' });
  const own = Object.fromEntries(Object.entries(OWN).map(([tool, ms]) => [tool, Math.min(ms * limits.scale, 1_290_000)]));
  assert.deepEqual(await each(limits), { ...Object.fromEntries(TOOLS.map((tool) => [tool, 45_000])), ...own });

  const page = fs.readFileSync(path.join(systemRoot(), 'docs/designs/static-analysis.md'), 'utf8');
  const section = page.split("### A tool's own time limit (#1418)")[1].split('\n### ')[0];
  const named = [...section.matchAll(/^\| \[([\w-]+)\]\([^)]+\) \| (\d+) s \|/gm)].map(([, tool, s]) => [tool, Number(s) * 1000]);
  assert.deepEqual(Object.fromEntries(named), OWN);
  assert.match(section, new RegExp(`the ${LIMIT_MS / 1000} seconds of\\s+\`RT_STATIC_LIMIT_MS\``));
});
