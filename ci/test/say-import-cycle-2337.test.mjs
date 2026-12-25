import '../../lib/test-names.mjs';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { systemRoot } from '../../lib/system-root.mjs';
import * as dispatch from '../../train/dispatch.mjs';
import * as kick from '../../train/dispatch-kick.mjs';

const ROOT = systemRoot();
const SERVER = 'train/status/mcp-server.mjs';
const SAY = 'train/say.mjs';
const KICK = 'train/dispatch-kick.mjs';
const DISPATCH = 'train/dispatch.mjs';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'say-cycle-2337-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

/** @type {Map<string, { resolved: string, dynamic: boolean, circular: boolean }[]>} */
let imports;

before(async () => {
  const out = path.join(dir, 'depcruise.json');
  await promisify(execFile)(process.execPath, [path.join(ROOT, 'node_modules/dependency-cruiser/bin/dependency-cruiser.mjs'), SERVER, DISPATCH, '--config', '.dependency-cruiser.cjs', '--output-type', 'json', '--output-to', out], { cwd: ROOT, timeout: 300_000 });
  imports = new Map(JSON.parse(fs.readFileSync(out, 'utf8')).modules.map((m) => [m.source, m.dependencies]));
}, { timeout: 330_000 });

/** @param {string} from */
function reached(from) {
  const seen = new Set([from]);
  for (const file of seen) for (const d of imports.get(file) ?? []) seen.add(d.resolved);
  return seen;
}

// protects: dispatch.mjs keeping a second copy of what the kick uses, or dropping a name its importers read (unit)
test('[2337-df2768] dispatch.mjs exports the same config, filesOf, KICK_WAIT_SECONDS, kickEnv and kick as dispatch-kick.mjs', () => {
  for (const name of ['config', 'filesOf', 'KICK_WAIT_SECONDS', 'kickEnv', 'kick']) {
    assert.notEqual(kick[name], undefined, name);
    assert.equal(dispatch[name], kick[name], name);
  }
});

// protects: an import that leads the kick or say.mjs back to the dispatcher or the snapshot (process)
test('[2337-e0a283] no import, static or call-time, leads from dispatch-kick.mjs or say.mjs to dispatch.mjs or snapshot.mjs', () => {
  assert.ok(imports.get(SAY).some((d) => d.resolved === KICK && d.dynamic), 'the graph holds call-time imports');
  assert.ok(reached(DISPATCH).has('train/snapshot.mjs'), 'and the way the dispatcher reaches the snapshot');
  for (const from of [KICK, SAY]) {
    assert.ok(imports.has(from), from);
    assert.deepEqual([...reached(from)].filter((f) => f === DISPATCH || f === 'train/snapshot.mjs'), [], from);
  }
});

// protects: say.mjs loaded by a computed path, an import the cycle check cannot see (process)
test('[2337-67a8a0] the status server names ../say.mjs in a literal import and builds no path to it', () => {
  assert.ok(imports.get(SERVER).some((d) => d.resolved === SAY && d.dynamic));
  const named = fs.readFileSync(path.join(ROOT, SERVER), 'utf8').match(/[^'"`\s]*say\.mjs(?=['"`])/g);
  assert.deepEqual([...new Set(named)], ['../say.mjs']);
});

// protects: the status server's import of say.mjs closing a cycle through the dispatcher (process)
test('[2337-3b0431] with say.mjs loaded by name, import-cycle stays at its baseline of 4', () => {
  const { rules } = JSON.parse(fs.readFileSync(path.join(ROOT, 'ci/static/system-baseline/depcruise.json'), 'utf8'));
  assert.equal(rules['import-cycle'], 4);
  const cycles = [...imports].flatMap(([from, list]) => list.filter((d) => d.circular).map((d) => `${from} -> ${d.resolved}`));
  assert.ok(cycles.length <= 4, cycles.join('\n'));
  assert.deepEqual(cycles.filter((c) => c.includes('train/')), []);
});
