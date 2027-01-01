import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { PIN_FILE } from '../../lib/pin.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { COPY_FILE, systemRoot } from '../../lib/system-root.mjs';
import { CAR_TITLE, fileProof, TEMPLATE } from '../../train/setup/steps/95-proof.mjs';

const read = (rel) => fs.readFileSync(path.join(systemRoot(), rel), 'utf8');
const shipped = ['instructions', 'skills', 'prompts'].flatMap((dir) => fs.readdirSync(path.join(systemRoot(), dir), { recursive: true }).map((rel) => path.join(dir, String(rel)))).filter((rel) => /\.(?:md|txt)$/.test(rel) && !/\/test\//.test(rel));
/** Each paragraph or list item is one rule. @param {string} text */
const rules = (text) => text.split(/\n(?=\s*(?:[-*]|\d+\.) )|\n\s*\n/);

// protects: a session in a pinned product reading that the rules for a product's copy are not its own (unit)
test('[2827-133e6b] every shipped rule for rational-trains.copy names rational-trains.pin beside it; exec.txt copies the laid folder; step 0 sends a pinned clone to rt lay', () => {
  const told = shipped.flatMap((rel) => rules(read(rel)).filter((rule) => rule.includes(COPY_FILE)).map((rule) => ({ rel, rule })));
  assert.ok(new Set(told.map((r) => r.rel)).size >= 5, 'the rules are found');
  assert.deepEqual(told.filter((r) => !r.rule.includes(PIN_FILE)).map((r) => `${r.rel}: ${r.rule.trim().slice(0, 80)}`), []);

  const mutation = read('prompts/lane/exec.txt').split('\n').find((l) => l.startsWith('The mutation check')) ?? '';
  assert.match(mutation, /rational-trains\.pin this folder's rational-trains\/ too/);

  const skill = read('skills/rt-setup/SKILL.md');
  const step0 = skill.slice(skill.indexOf('\n0. '), skill.indexOf('\n1. '));
  const pinned = step0.slice(0, step0.indexOf('**No pin either**'));
  assert.ok(pinned.includes(PIN_FILE) && /```bash\n\s*rt lay\n/.test(pinned) && /never run the bootstrap/.test(pinned), pinned);
});

/** The proof car's issue as `root`'s wizard files it. @param {string} root */
function proofCar(root) {
  const env = { RT_REPO_OWNER: 'example-owner', RT_REPO_NAME: 'example-repo', RT_DEPLOYMENT: 'rd', RT_GCP_PROJECT: 'none', RT_VERSION_LINE: '0.5' };
  const settings = loadSettings({ env, root: null, localDir: null });
  const bodies = new Map();
  const gh = (args, input) => {
    const line = args.join(' ');
    if (line.startsWith('issue list')) return '[]';
    if (line.startsWith('api user')) return JSON.stringify({ id: 7, login: 'octocat' });
    if (line.includes('/milestones?')) return '{"title":"Phase 1","dueOn":null}\n';
    if (args[1] === 'create') return (bodies.set(args[args.indexOf('--title') + 1], input), `https://github.com/example-owner/example-repo/issues/${bodies.size}\n`);
    return '1\n';
  };
  const git = (args) => ({ status: 0, stdout: args[0] === 'show' ? '0.5.3\n' : 'a1b2c3d\n', stderr: '' });
  fileProof({ gh, git, run: () => ({ status: 0, stdout: '{}' }), settings, root, env: {}, versionFile: 'VERSION' });
  return bodies.get(CAR_TITLE);
}

// protects: a page of the product that the first update makes wrong (unit)
test("[2827-485f48] the proof car's issue names the pin in a pinned product and rational-trains/VERSION in one with a copy, and no version number of the system", (t) => {
  for (const [record, place] of [[PIN_FILE, /^- the system's version: the release that `rational-trains\.pin` names /m], [COPY_FILE, /^- the system's version: the one in `rational-trains\/VERSION` /m]]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pinned-words-2827-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.mkdirSync(path.join(root, path.dirname(TEMPLATE)), { recursive: true });
    fs.writeFileSync(path.join(root, TEMPLATE), read(TEMPLATE));
    fs.writeFileSync(path.join(root, String(record)), '');
    const body = proofCar(root);
    assert.match(body, /** @type {RegExp} */ (place));
    assert.doesNotMatch(body, /\b\d+\.\d+\.\d+\b/);
  }
});
