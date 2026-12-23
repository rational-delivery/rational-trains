import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { conductorCommand, EFFORTS, PROMPT_MINUTES, ROLE_ENV, ROLES } from '../../train/dispatch.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';

const root = productRoot();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const TEMPLATES = ['.github/ISSUE_TEMPLATE/autopilot-train.md', '.github/ISSUE_TEMPLATE/ambulance-train.md'];

const sectionOf = (text, heading) => {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => l.startsWith(`## ${heading}`));
  assert.ok(at >= 0, `a section "${heading}"`);
  const end = lines.findIndex((l, i) => i > at && /^## /.test(l));
  return lines.slice(at, end < 0 ? undefined : end).join('\n');
};

const typedValues = (text) => [
  ...(text.match(/\bclaude-[a-z]+-\d[\w-]*/g) ?? []),
  ...(text.match(/\b(?:Opus|Haiku|Fable) \d/g) ?? []),
  ...EFFORTS.flatMap((e) => [`\`${e}\``, `effort: "${e}"`, ` at ${e}`, `${e} effort`].filter((s) => text.includes(s))),
];

test('#832 both templates carry the Models section, by the names the dispatcher starts', () => {
  for (const file of TEMPLATES) {
    const text = read(file);
    const models = sectionOf(text, 'Models (standing rule)');
    assert.ok(text.indexOf('## Models') > text.indexOf("## Before the start: the owner's go"), `${file}: after the go`);
    assert.ok(text.indexOf('## Models') < text.indexOf('## Authority'), `${file}: before the Authority`);
    for (const role of Object.keys(ROLES)) assert.ok(models.includes(`\`${role}\``), `${file}: names the role ${role}`);
    for (const words of ['`ROLES` in `rational-trains/train/settings.mjs`', '`DISPATCH_*`', '`ROLE_ENV`', '~/.config/rt-train/dispatch.env', '`isolation: "worktree"`', 'passed on every such call', '**the effort is not forced**', "**The conductor writes no car's code.**", '**`Lanes: 1` means one developer at a time**', 'not "no subagent"', 'CLAUDE_CODE_SUBAGENT_MODEL', '**Don\'t show again**', "the owner's one machine-wide setting", 'never answers it', 'step 8', 'session logs', '**Codex reviews every car in round 1** (omicron-soft/rational-trains#1567)']) {
      assert.ok(models.includes(words), `${file}: "${words}"`);
    }
    const go = sectionOf(text, "Before the start: the owner's go");
    assert.match(go, /^- \[ \] \*\*Models\*\* as below:/m, `${file}: the go box`);
    assert.match(go, /^- \[ \] \*\*Lanes: <3 by default, 1 or 2 for a train whose cars share most of their files>\*\*, .*\*\*Three is the default\*\*.*`1` runs the cars one after another, one developer at a time: it is not "no subagent", and the conductor never builds a car itself\.$/m, `${file}: what Lanes 1 means`);
    assert.match(text, /The sections "Models", "Authority", "The gate before every car" and "The\nmobile sweep before close-out" are the owner's standing rules/, `${file}: the head comment counts it`);
  }
});

test('#1264 the Models section names the roles, never their values', () => {
  for (const file of TEMPLATES) {
    const text = read(file);
    const models = sectionOf(text, 'Models (standing rule)')
      .split('\n')
      .filter((line) => !line.startsWith('**The reviews**'))
      .join('\n')
      .replace('as it did when this text said Sonnet 5.5 at high and the dispatcher started Opus 5.5 at medium', '');
    assert.deepEqual(typedValues(models), [], `${file}: the Models section types no value`);
    assert.doesNotMatch(models, /\b(?:Sonnet|Opus) 5\.\d\b/, `${file}: no model by name`);
    const box = sectionOf(text, "Before the start: the owner's go").split('\n').find((l) => l.startsWith('- [ ] **Models**'));
    assert.deepEqual(typedValues(box), [], `${file}: the go box types no value`);
    assert.doesNotMatch(box, /\b(?:Sonnet|Opus) 5\.\d\b/, `${file}: the go box names no model`);
  }
  assert.notDeepEqual(typedValues('**The conductor runs on Sonnet 5.5 (`claude-sonnet-5-5`) at `high` effort.**'), []);
  assert.notDeepEqual(typedValues('**`effort: "xhigh"` passed on every such call.**'), []);
  assert.notDeepEqual(typedValues("each car's developer an Opus 5.5 subagent at xhigh."), []);
});

test('#1264 the start prompt and the start comment say the values the Models section points to', () => {
  const r = { conductorModel: 'model-c', conductorEffort: 'low', subagentModel: 'model-s', developerEffort: 'max' };
  const args = conductorCommand({ checkout: '/x', claude: 'claude', roles: r }, 9001, 'green', r);
  const prompt = args.at(-1);
  assert.ok(prompt.includes('The roles (#832): you are the conductor, on model-c at low effort'), prompt);
  assert.ok(prompt.includes('runs on model-s; pass effort: "max" on every such call'), prompt);
  const source = read(`${systemPrefix()}train/dispatch.mjs`);
  assert.ok(source.includes('By role: ${rolesSaid(roles)}'), 'the start comment says the roles');
  for (const part of ['`the conductor on \\`${r.conductorModel}\\`', '} at \\`${r.conductorEffort}\\` effort, its subagents on \\`${r.subagentModel}\\`', '}, developers asked for \\`${r.developerEffort}\\`']) {
    assert.ok(source.includes(part), `rolesSaid: ${part}`);
  }
  for (const file of TEMPLATES) {
    const models = sectionOf(read(file), 'Models (standing rule)');
    assert.ok(models.includes('("By role: the conductor on … at … effort, its subagents on …, developers asked for …")'), `${file}: quotes the start comment`);
    assert.ok(models.includes('(`The roles (#832): …`)'), `${file}: quotes the start prompt`);
  }
});

test('#832 the design pages and the close-out state the roles', () => {
  const lanes = read('docs/designs/train-lanes.md');
  assert.doesNotMatch(lanes, /\(Claude Opus\)/, 'the stale sentence is gone');
  assert.doesNotMatch(lanes, /`lanes: 1` is the old way/);
  assert.match(lanes, /\*\*The conductor\*\* is the autopilot session, on \*\*the conductor's model and\n  effort\*\*/);
  assert.doesNotMatch(lanes, /on \*\*(?:Sonnet|Opus) 5\.\d at \w+ effort\*\*/, '#1264: no role by value');
  assert.doesNotMatch(lanes, /\b(?:also )?runs? on (?:Opus|Sonnet|Haiku|Fable)\b/, '#1358: no helper subagent by model name');
  assert.match(lanes, /`lanes: 1` is \*\*one developer at a time\*\*, not "no subagent"/);
  assert.match(lanes, /The Agent call itself carries `isolation: "worktree"` and \*\*`effort`\*\*, every\ntime/);
  const dispatcher = read('docs/designs/train-dispatcher.md');
  for (const name of Object.values(ROLE_ENV)) assert.ok(dispatcher.includes(`\`${name}\``), name);
  for (const value of Object.values(ROLES)) assert.ok(dispatcher.includes(`\`${value}\``), value);
  assert.match(dispatcher, /### The roles a conductor starts with \(#832\)/);
  assert.match(dispatcher, /### A conductor at a question is said once \(#832\)/);
  assert.ok(dispatcher.includes(`**It has stood for ${PROMPT_MINUTES} minutes** (\`PROMPT_MINUTES\`)`), 'the threshold as the code has it');
  assert.match(dispatcher, /\*\*Don't show again\*\* records it/);
  assert.match(dispatcher, /--model claude-sonnet-5-6 --effort high/);
  assert.match(dispatcher, /\*\*Models\*\* section names \*\*no value\*\* \(#1264\)/);
  const closeOut = read('.github/ISSUE_TEMPLATE/train-close-out.md');
  const step8 = closeOut.slice(closeOut.indexOf('- [ ] **8. '));
  assert.match(step8, /\*\*The models, read back\*\*:/);
  assert.match(step8, /`perTurnEffort`/);
  assert.match(step8, /subagents\/agent-<id>\.jsonl/);
});
