// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { query } from '../../quality/journal.mjs';
import { planRoster } from '../../quality/project-fields.mjs';
import { ingestInputs, latestSql, onceEach, readRoad, STATE_FILE, valuesOf } from '../../train/ingest.mjs';
import { inTouch, normalTouches, plannedTouches } from '../../train/release-queue.mjs';
import { effectiveValues } from '../../train/settings.mjs';
import { restTrains } from './fixtures/rest-trains.mjs';
import { carsAsked, carsSaid } from './fixtures/issue-gh.mjs';

process.env.RT_GCP_PROJECT = 'none';

const TRAIN = 9596;
const FIRST = 9597;
const SECOND = 9598;
const AT = '2026-11-26T10:00:00.000Z';
const LATER = '2026-11-26T10:20:00.000Z';
const HEAD = ['**Kind:** standard', '**Version:** 0.9.96.', '**State:** draft.', '', "## Before the start: the owner's go", '', '- [x] **Box 1** as below.'].join('\n');
const INHERITED = Object.freeze({ developerEffort: 'high', reviewEffort: 'high', reviewers: ['sonnet', 'codex'], runsAlone: false, reviewRounds: 2, developerModel: 'claude-opus-5-5', conductorModel: 'claude-opus-5-5' });

/** @param {string} touches the first car's touches cell @param {{ title?: string, model?: string }} [o] */
const trainBody = (touches, { title = 'First', model } = {}) =>
  [HEAD, ...(model ? ['', `**Developer model:** ${model}`] : []), '', '| # | car | depends on | touches |', '|---|---|---|---|', `| 1 | #${FIRST}: ${title} | — | ${touches} |`, `| 2 | #${SECOND}: Second | #${FIRST} | \`b.mjs\` |`].join('\n');

/**
 * GitHub with train #9596 and its two cars: the first with its own effort line, the second with none.
 * @param {string} body @param {{ subs?: number[] }} [o]
 */
function road(body, { subs = [FIRST, SECOND] } = {}) {
  const cars = { [FIRST]: '**Developer effort:** high', [SECOND]: '## What\n\nA car.' };
  const gh = (/** @type {string[]} */ args) => {
    const q = args.find((a) => a.startsWith('query=')) ?? '';
    if (carsAsked(q)) return carsSaid(subs.map((n) => ({ number: n, state: 'OPEN', body: cars[n] ?? '' })));
    // #2216: readAll over REST.
    return restTrains({ board: [{ number: TRAIN, title: `Autopilot train: #${TRAIN}`, body, state: 'OPEN', projectItems: { nodes: [] }, subIssues: { nodes: [] } }] })(args) ?? '{}';
  };
  const issue = { body, roster: planRoster(body).map(({ car, title, depends }) => ({ car, title, depends })), cars: subs, subIssues: subs.map((n) => ({ number: n, title: null, open: true })) };
  return { gh: onceEach(gh), issue };
}

/** One tick of the station over `body`, with these inherited values; what it wrote of the plan's inputs. */
function ticker() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'plan-inputs-1596-')), STATE_FILE);
  /** @type {Record<string, any>[]} */
  const rows = [];
  /** @param {string} body @param {string} at @param {{ inherited?: () => any, trainImpl?: () => any, subs?: number[] }} [o] */
  return async (body, at, { inherited = () => INHERITED, trainImpl, subs } = {}) => {
    const r = road(body, { subs });
    const read = () => readRoad({ gh: r.gh, board: 'PVT_test', token: () => 't', closeOutsImpl: () => new Map(), trainImpl: trainImpl ?? (() => /** @type {any} */ (r.issue)), inheritedImpl: inherited });
    const { written } = await ingestInputs({ read, file, write: async (got) => void rows.push(...got), latest: async () => [], now: () => new Date(at) });
    return written.filter((v) => /^(?:effective:|plan:)/.test(v.input) && !/:(?:title|depends)$/.test(v.input)).map((v) => `${v.input} ${v.value}`);
  };
}

// protects: a plan whose only change is a touch passing as the approved one
test('#1596 a touches-only change is one row, and a reordered or repeated cell is the same plan', async () => {
  const tick = ticker();
  assert.deepEqual(await tick(trainBody('`train/a.mjs`, `docs/a.md`'), AT), [
    'effective:9597:developer_effort high',
    'effective:9597:review_effort high',
    'effective:9597:reviewers sonnet, codex',
    'effective:9597:runs_alone no',
    'effective:9597:review_rounds 2',
    'effective:9597:feature_flag none',
    'effective:9598:developer_effort high',
    'effective:9598:review_effort high',
    'effective:9598:reviewers sonnet, codex',
    'effective:9598:runs_alone no',
    'effective:9598:review_rounds 2',
    'effective:9598:feature_flag none',
    'plan:9597:touches docs/a.md train/a.mjs',
    'plan:9598:touches b.mjs',
    'plan:developer_model claude-opus-5-5',
    'plan:conductor_model claude-opus-5-5',
    'plan:developer_executor claude',
    'plan:cars 9597 9598',
  ]);
  assert.deepEqual(await tick(trainBody('`docs/a.md`, `./train/a.mjs`, `docs/a.md`'), LATER), [], 'the same touches in another order');
  assert.deepEqual(await tick(trainBody('`docs/a.md`, `train/a.mjs`, `train/b.mjs`'), LATER), ['plan:9597:touches docs/a.md train/a.mjs train/b.mjs']);
  assert.deepEqual(await tick(trainBody('—'), LATER), ['plan:9597:touches none'], 'an emptied cell is said, never left at its last list');
  assert.deepEqual(normalTouches(['b//c.mjs', './a.mjs', 'a.mjs']), ['a.mjs', 'b/c.mjs']);
});

// protects: a changed default (effort, reviewers, rounds, the train's models) moving a car that has no line of its own unseen
test('#1596 an inherited-setting change is a row for each car that inherits it, and none for a car with its own line', async () => {
  const tick = ticker();
  const body = trainBody('`train/a.mjs`');
  await tick(body, AT);
  const moved = { ...INHERITED, developerEffort: 'xhigh', reviewers: ['sonnet'], reviewRounds: 3, conductorModel: 'claude-sonnet-5-5' };
  assert.deepEqual(await tick(body, LATER, { inherited: () => moved }), [
    'effective:9597:reviewers sonnet',
    'effective:9597:review_rounds 3',
    'effective:9598:developer_effort xhigh',
    'effective:9598:reviewers sonnet',
    'effective:9598:review_rounds 3',
    'plan:conductor_model claude-sonnet-5-5',
  ]);
  assert.deepEqual(await tick(trainBody('`train/a.mjs`', { model: 'claude-opus-5-5' }), LATER, { inherited: () => moved }), [], "the train's own line saying what it inherited");
});

// protects: an input that could not be read written as empty or as a default, which a digest would then approve
test('#1596 an unreadable input is unread: the configuration, a car with no touches cell, the train issue, never a default', async () => {
  const tick = ticker();
  const noCell = [HEAD, '', '| # | car | depends on |', '|---|---|---|', `| 1 | #${FIRST}: First | — |`, `| 2 | #${SECOND}: Second | #${FIRST} |`].join('\n');
  const said = await tick(noCell, AT, { inherited: () => assert.fail('settings.defaults.conf unreadable'), subs: [FIRST] });
  assert.deepEqual(said, [
    'effective:9597:developer_effort high',
    'effective:9597:review_effort unread',
    'effective:9597:reviewers unread',
    'effective:9597:runs_alone unread',
    'effective:9597:review_rounds unread',
    'effective:9597:feature_flag none',
    'plan:9597:touches unread',
    'plan:9598:touches unread',
    'plan:developer_model unread',
    'plan:conductor_model unread',
    'plan:developer_executor claude',
    'plan:cars 9597 9598',
  ]);
  assert.deepEqual(await tick(noCell, LATER, { inherited: () => INHERITED, subs: [FIRST], trainImpl: () => assert.fail('GitHub down') }), [
    'effective:9597:review_effort high',
    'effective:9597:reviewers sonnet, codex',
    'effective:9597:runs_alone no',
    'effective:9597:review_rounds 2',
  ], 'the train issue unread: no plan row moves, none is said gone');
  assert.deepEqual(effectiveValues('car', { issue: FIRST, body: null, inherited: INHERITED }).developerEffort, 'unread');
  assert.deepEqual(effectiveValues('car', { issue: FIRST, body: '**Reviewers:** gemini', inherited: INHERITED }).reviewers, 'refused');
});

// protects: a long touches list or title cut at 120 characters, so a change past the cut passes as the approved plan
test('#1596 no input is cut short: a long touches list and a long title read back whole from the journal', async () => {
  const many = Array.from({ length: 40 }, (_, i) => `train/plan-input-${String(i).padStart(2, '0')}.mjs`);
  const title = `The plan's full inputs ${'and more words '.repeat(12)}never truncated`;
  const body = trainBody(many.map((t) => `\`${t}\``).join(', '), { title });
  const r = road(body);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'plan-inputs-1596-')), STATE_FILE);
  await ingestInputs({ read: () => readRoad({ gh: r.gh, board: 'PVT_test', token: () => 't', closeOutsImpl: () => new Map(), trainImpl: () => /** @type {any} */ (r.issue), inheritedImpl: () => INHERITED }), file, now: () => new Date(AT) });
  const back = new Map((await query(latestSql([TRAIN]), { token: 'sqlite' })).map((row) => [String(row.input), String(row.value)]));
  assert.equal(back.get(`plan:${FIRST}:touches`), many.join(' '));
  assert.ok(String(back.get(`plan:${FIRST}:touches`)).length > 120 * 7, 'seven times the cut the other inputs keep');
  assert.equal(back.get(`plan:${FIRST}:title`), title.replace(/\s+/g, ' ').trim());
});

// protects: R1C1, two spellings the journal records as one plan while the queue's overlap check tells them apart
test('#1596 the queue reads a touch in the spelling the journal records: `./` and doubled slashes are the same path to both', () => {
  const cell = (touches) => trainBody(touches);
  const dotted = plannedTouches(cell('`./train/a.mjs`, `docs//a.md`, ./train/b.mjs'))[FIRST];
  assert.deepEqual(dotted, ['train/a.mjs', 'docs/a.md', 'train/b.mjs'], 'the cell order kept for the queue');
  assert.deepEqual(normalTouches(dotted), normalTouches(plannedTouches(cell('`train/a.mjs`, `docs/a.md`, train/b.mjs'))[FIRST]));
  assert.ok(inTouch('train/a.mjs', dotted[0]), 'the file a `./` touch names is in it, as the journal says');
  assert.deepEqual(plannedTouches(cell('`./`'))[FIRST], [], 'a touch that spells to nothing is none');
});

// protects: a sub-issue the plan does not list written `plan:<n>:touches unread`, an unreadable plan where it was read whole (#1707)
test('[1824-be4c31] a sub-issue not in a read plan has no touches row; unread is for a plan body that could not be read', async () => {
  const extra = SECOND + 1;
  const touches = (said) => said.filter((s) => /^plan:\d+:touches /.test(s));
  assert.deepEqual(touches(await ticker()(trainBody('`train/a.mjs`'), AT, { subs: [FIRST, SECOND, extra] })), ['plan:9597:touches train/a.mjs', 'plan:9598:touches b.mjs']);
  const roster = [FIRST, SECOND, extra].map((car) => ({ car, title: null, depends: [] }));
  const unread = valuesOf([{ train: TRAIN, roster, planned: null, planTouches: null }]).filter((v) => v.input.endsWith(':touches'));
  assert.deepEqual(unread.map((v) => `${v.input} ${v.value}`), [FIRST, SECOND, extra].map((car) => `plan:${car}:touches unread`));
});
