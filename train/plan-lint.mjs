#!/usr/bin/env node
// node rational-trains/train/plan-lint.mjs --train <N> [--post] [--json | --comment] | --stand-in <facts.json> [...]
//   | --grill-prompt <brief folder>   (train-groom step 9's prompt, the folder's absolute path its last line)
// A train's make-up accepted before the go: exit 0 ready, 1 not, 2 unreadable; it parses no issue body (dispatch.mjs
// makeUpOf reads the facts). docs/designs/train-dispatcher.md, "Accepting a train's make-up".
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { autopilotSaid, autopilotState } from './autopilot.mjs';
import { makeUpOf } from './dispatch.mjs';
import { GRILL_HEADING, grillOf, grillResult } from './grill.mjs';
import { gitRepo, meet, patternOf } from './plan-check.mjs';
import { tailItems } from './manual-tail.mjs';
import { readJournal } from './render.mjs';
import { inTouch, RELEASE_FILES } from './release-queue.mjs';
import { scan } from './night-hazards.mjs';
import { readAtMain } from './make-up-main.mjs';
import { armRead, settingsNamed } from './one-test-run.mjs';
import { companionsMissed, nodeTestCollects, rooted } from './plan-names.mjs';
import { docsPages } from './queue-order.mjs';
import { upsertComment } from './signal-post.mjs';
import { compare, full, next, NO_LINE, parse, SYSTEM_LINE, trainLine } from './versions.mjs';
import { trainLabel, trainSideProblem } from './touches.mjs';
import { carMaxCodeLines, carSplitCodeLines } from '../quality/pr-size.mjs';
import { carSide, heldAs, recordIn, SIDE_LABELS, sideOfLabel } from '../lib/boundary.mjs';
import { REPO_ROOT } from '../lib/product.mjs';
import { issueOfBranch, issueOfTitle } from '../lib/car-issue.mjs';
import { issueHere, portsOf, productRepo } from '../lib/code-host/hosts.mjs';
import { wordsHere } from '../lib/code-host/words.mjs';
import { config } from '../lib/config.mjs';
import { promptText } from '../lib/prompts.mjs';
import { utcMinute } from '../lib/time.mjs';
import { isMain } from '../lib/main.mjs';
import { gcloudToken, query, trainInputsSql } from '../quality/journal.mjs';
import { DONE_INPUT, tokenOr } from './done-ids.mjs';
import { boardOn } from '../quality/board.mjs';
import { primeStatuses, readStatus } from '../quality/statuses.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { checksHere, decidedSaid, heldSaid, LIFT } from '../lib/seams/check-decisions.mjs';
import { REHEARSAL } from '../lib/plugin-refresh.mjs';
import { armOf, carLines, resolve } from './settings.mjs';
import { holdsSettings, keysChanged, KINDS, predictTrips, recordHeld, scopeValue, uncovered } from './tripwire-scope.mjs';
import { expectedOf } from './tripwire.mjs';
import { CARS, GO_EDIT, GRANT, ownersNow, PLAN } from './plan-digest.mjs';
import { trainInputs } from './lease.mjs';
import { ConfigError, loadSettings, PRODUCT_FILE } from '../lib/settings.mjs';
import { trainRates } from './rates-verdict.mjs';

const RT = systemPrefix();

/** Finds the comment again to edit it in place. */
export const MARK = '<!-- train-make-up -->';
const EXIT = { ready: 0, red: 1, unreadable: 2, usage: 64 };
const PRIORITIES = ['P1', 'P2', 'P3'];
const FORMED = ['draft', 'ready', 'running'];
const RAN = ['running', 'arrived', 'closed'];
const ICON = { ok: '✅', error: '❌', warn: '⚠️', info: 'ℹ️' };

const item = (level, text) => ({ level, text });
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const clip = (s, n = 60) => {
  const chars = [...String(s ?? '').replace(/\s+/g, ' ').trim()];
  return chars.length > n ? `${chars.slice(0, n - 1).join('').trimEnd()}…` : chars.join('');
};
const short = (v) => String(v ?? '').replace(/\.0$/, '');
const placeholder = (s) => /^<[^>]*>?/.test(String(s ?? '').trim());
/** The release files the queue writes, and each car's own changelog fragment. */
const comparable = (t) => !RELEASE_FILES.includes(t) && !/^changelog\.d(?:\/|$)/.test(t);

function partMatches(g, s) {
  let gi = 0;
  let si = 0;
  let star = -1;
  let mark = 0;
  while (si < s.length) {
    if (gi < g.length && (g[gi] === '?' || g[gi] === s[si])) gi++, si++;
    else if (gi < g.length && g[gi] === '*') (star = gi++), (mark = si);
    else if (star >= 0) (gi = star + 1), (si = ++mark);
    else return false;
  }
  while (g[gi] === '*') gi++;
  return gi === g.length;
}

const globMatches = (gs, ps) => {
  if (!gs.length) return true;
  if (gs[0] === '**') return ps.some((_, i) => globMatches(gs.slice(1), ps.slice(i))) || globMatches(gs.slice(1), []);
  return ps.length > 0 && partMatches(gs[0], ps[0]) && globMatches(gs.slice(1), ps.slice(1));
};

const isGlob = (t) => /[*?]/.test(t);
const globNames = (glob, file) => {
  const gs = glob.replace(/\/+$/, '').split('/');
  return file.split('/').some((_, i, ps) => globMatches(gs, ps.slice(i)));
};

const globReachesInto = (gs, ps) => {
  if (!ps.length || !gs.length) return true;
  if (gs[0] === '**') return globReachesInto(gs.slice(1), ps) || globReachesInto(gs, ps.slice(1));
  return partMatches(gs[0], ps[0]) && globReachesInto(gs.slice(1), ps.slice(1));
};
const globReaches = (glob, folder) => {
  const gs = glob.replace(/\/+$/, '').split('/');
  return folder.split('/').some((_, i, ps) => globReachesInto(gs, ps.slice(i)));
};

/** Two globs that could only meet on a name neither spells out are not caught; a glob reaching under a file meets it. */
function newGlobsMeet(t, u) {
  const [g, h] = isGlob(t) ? [t, u] : [u, t];
  const other = h.replace(/\/+$/, '');
  if (isGlob(h)) return globNames(g, other) || globNames(other, g.replace(/\/+$/, ''));
  return globNames(g, other) || (h.includes('/') && globReaches(g, other));
}

/** Null when it names none (a path the car will create); a glob stays a glob, never cut to its folder. */
export function filesNamed(touch, files) {
  const t = String(touch ?? '').trim().replace(/^\.\//, '').replace(/^\/+/, '');
  let hit = [];
  if (isGlob(t)) hit = files.filter((f) => globNames(t, f));
  else {
    const p = patternOf(t);
    if (p) hit = files.filter((f) => meet(p, f));
  }
  return hit.length ? hit : null;
}

/** Against main's files, not as text: across a whole plan a bare name would clash with every folder. */
export function touchesShare(t, u, named) {
  const a = named(t);
  const b = named(u);
  if (a && b) return [...a].some((f) => b.has(f));
  if (a || b) {
    const [known, fresh] = a ? [t, u] : [u, t];
    // A bare name on main is the files it names: `inTouch` would meet any new file of that name anywhere.
    if (!known.includes('/')) return false;
    return fresh.includes('/') && (isGlob(known) ? globNames(known, fresh) : inTouch(fresh, known));
  }
  if (isGlob(t) || isGlob(u)) return newGlobsMeet(t, u);
  return inTouch(t, u) || inTouch(u, t);
}

/** Only the cars given count; an issue outside them is no link. */
export function reachOf(cars, depends) {
  const own = new Set(cars);
  const memo = new Map();
  const from = (a) => {
    if (memo.has(a)) return memo.get(a);
    const seen = new Set();
    const stack = [...(depends[a] ?? [])];
    while (stack.length) {
      const b = Number(stack.pop());
      if (!own.has(b) || seen.has(b)) continue;
      seen.add(b);
      stack.push(...(depends[b] ?? []));
    }
    memo.set(a, seen);
    return seen;
  };
  return (a, b) => from(a).has(b);
}

export function cyclesOf(cars, depends) {
  const own = new Set(cars);
  const out = [];
  const keys = new Set();
  const state = new Map();
  const path = [];
  const visit = (a) => {
    state.set(a, 'open');
    path.push(a);
    for (const b of (depends[a] ?? []).map(Number).filter((x) => own.has(x))) {
      if (state.get(b) === 'open') {
        const cycle = path.slice(path.indexOf(b));
        const key = [...cycle].sort((x, y) => x - y).join(',');
        if (!keys.has(key)) keys.add(key), out.push(cycle);
      } else if (!state.has(b)) visit(b);
    }
    path.pop();
    state.set(a, 'done');
  };
  for (const a of cars) if (!state.has(a)) visit(a);
  return out;
}

/** Dilworth: the cars less a largest matching (Kuhn), the set read off it by König; `reach` must hold no cycle. */
export function widest(cars, reach) {
  const after = new Map(cars.map((a) => [a, cars.filter((b) => b !== a && reach(a, b))]));
  const matchR = new Map();
  const matchL = new Map();
  const augment = (a, seen) => {
    for (const b of after.get(a)) {
      if (seen.has(b)) continue;
      seen.add(b);
      if (!matchR.has(b) || augment(matchR.get(b), seen)) {
        matchR.set(b, a);
        matchL.set(a, b);
        return true;
      }
    }
    return false;
  };
  for (const a of cars) augment(a, new Set());
  const zl = new Set();
  const zr = new Set();
  const stack = cars.filter((a) => !matchL.has(a));
  stack.forEach((a) => zl.add(a));
  while (stack.length) {
    const a = stack.pop();
    for (const b of after.get(a)) {
      if (zr.has(b)) continue;
      zr.add(b);
      const m = matchR.get(b);
      if (m != null && !zl.has(m)) zl.add(m), stack.push(m);
    }
  }
  return { width: cars.length - matchL.size, cars: cars.filter((a) => zl.has(a) && !zr.has(a)) };
}

/** `depends` must hold no cycle. */
export function criticalPath(cars, depends) {
  const own = new Set(cars);
  const memo = new Map();
  const from = (a) => {
    if (!memo.has(a)) {
      const before = (depends[a] ?? []).map(Number).filter((b) => own.has(b) && b !== a).map(from);
      memo.set(a, [...(before.sort((x, y) => y.length - x.length)[0] ?? []), a]);
    }
    return memo.get(a);
  };
  return cars.map(from).reduce((best, p) => (p.length > best.length ? p : best), []);
}

const isTestPath = (p) => /(?:^|\/)test\//.test(p) || /\.test\.[cm]?[jt]sx?$/.test(p);

function testOnlyChains(f, open, named) {
  const out = [];
  for (const a of open) {
    for (const b of (f.plan.depends[a] ?? []).map(Number).filter((x) => x !== a && open.includes(x))) {
      const ta = (f.plan.touches[a] ?? []).filter(comparable);
      const tb = (f.plan.touches[b] ?? []).filter(comparable);
      const pairs = ta.flatMap((t) => tb.filter((u) => touchesShare(t, u, named)).map((u) => [t, u]));
      const test = (t) => isTestPath(t) || (named(t) != null && [...named(t)].every(isTestPath));
      if (pairs.length && pairs.every(([t, u]) => test(t) && test(u))) out.push([a, b, [...new Set(pairs.flat())]]);
    }
  }
  return out;
}

function laneItems(f, open, reach, named, lanes) {
  const order = f.plan.order;
  if (cyclesOf(order, f.plan.depends).length) return [item('info', 'the widest set is not counted while a `depends on` cycle stands')];
  if (!open.length) return [];
  const out = [];
  Object.assign(lanes, widest(open, reach));
  const set = `${lanes.cars.map((c) => `#${c}`).join(', ')}`;
  const ran = RAN.includes(f.head.state);
  // A running train is read as it stands: its open cars decide nothing about lanes chosen at the go.
  if (ran) out.push(item('info', `the train is ${f.head.state}: of its open cars, up to ${lanes.width} could run at once (${set})`));
  else if (lanes.said == null) out.push(item('warn', `no number in the go's **Lanes:** box; the graph lets up to ${lanes.width} run at once (${set})`));
  else if (lanes.said > lanes.width) out.push(item('warn', `**Lanes: ${lanes.said}**, but the graph lets at most ${lanes.width} run at once (${set}): ${plural(lanes.said - lanes.width, 'lane')} would stand idle`));
  else out.push(item('ok', `**Lanes: ${lanes.said}**; the graph lets up to ${lanes.width} run at once (${set})`));
  const path = criticalPath(open, f.plan.depends);
  lanes.critical = path;
  out.push(item('info', `the critical path: ${plural(path.length, 'car')} (${path.map((c) => `#${c}`).join(' → ')})`));
  if (ran) return out;
  // `lanesWhy` undefined is a stand-in that never read the box: judged as before.
  if (lanes.said != null && lanes.said < 3 && f.lanesWhy === null) out.push(item('warn', `**Lanes: ${lanes.said}** with no reason in the box: 3 is the default (#1775); say why fewer, on a \`Why:\` line under it (train-groom, step 3)`));
  for (const [a, b, shared] of testOnlyChains(f, open, named)) out.push(item('warn', `#${a} waits on #${b}, and the two share only test files (${shared.map((t) => `\`${t}\``).join(', ')}): if that is the chain's only reason, another order may shorten the critical path`));
  return out;
}

function nightItems(f, open) {
  const cars = open.filter((c) => typeof f.cars?.[c]?.body === 'string');
  if (typeof f.body !== 'string' && !cars.length) return [];
  const collaborators = Array.isArray(f.collaborators) ? f.collaborators : null;
  const said = (who, hazards) => hazards.map((h) => item(h.level, `${who}: ${h.text}`));
  const out = [...(typeof f.body === 'string' ? said('the train', scan(f.body, { kind: 'train', collaborators })) : []), ...cars.flatMap((c) => said(`#${c}`, scan(f.cars[c].body, { kind: 'car', collaborators })))];
  if (!out.length) out.push(item('ok', `nothing that could stop a night in the train's body or its ${plural(cars.length, 'open car')}: no closing keyword, secret, train line in a car, stranger's \`@\`, or infrastructure command without a "never run"`));
  return out;
}

/** train-groom, step 1: the break-in car's title opens with the words. */
const BREAK_IN = /^\s*break-in\b/i;
const SECURITY = 'a gate dropped from RT_GATES, RT_OWNERS, RT_AUTOPILOT, RT_AUTOPILOT_DECIDED, RT_TRIPWIRE_PATHS, RT_CHECK_DECISIONS or the file it names changed, a workflow widened or cut';

/** #2304: a break-in car always changes the product file, so its touches must hold it for the go's scope to. */
function lacksProductFile(f, c, touches, where) {
  if (!BREAK_IN.test(f.cars?.[c]?.title ?? '')) return false;
  return uncovered([{ kind: 'policy', path: PRODUCT_FILE }], { scope: scopeValue(predictTrips({ touches, ...where })) }).length > 0;
}

/**
 * #2304: once a go is recorded, a car whose predicted trips it does not approve (added after it, or its line written
 * since) asks the owner for its own approval in soft mode; another car's line never covers it, and full mode asks none.
 */
function approvalItems(f, c, trips, scope) {
  const inputs = f.go?.inputs ? new Map(Object.entries(f.go.inputs)) : null;
  // `none`, `unread` or an unestablished grant is no go yet: the lint before the go proposes the line alone.
  if (!/^digest /.test(String(inputs?.get(`${GRANT}${inputs.get(GO_EDIT)}`) ?? ''))) return [];
  const verdict = expectedOf(c, inputs, f.owners ?? null, trips);
  if (verdict.ok) return [];
  let approved = [];
  try {
    approved = String(JSON.parse(String(inputs.get(`${PLAN}${inputs.get(GO_EDIT)}`)))?.[CARS] ?? '').split(' ');
  } catch {
    // An unreadable plan approved no car.
  }
  const why = `${approved.includes(String(c)) ? '' : 'added after the go: '}${verdict.said}`;
  if (f.autopilot === 'full') return [item('info', `#${c}: ${why}. Under RT_AUTOPILOT=full the queue passes its trips with no security change and journals them, so no approval is asked; a security change (${SECURITY}) still waits for the owner`)];
  return [item('warn', `#${c}: ${why}. Ask the owner for an approval of #${c} and its predicted trips (${scope}) alone: a fresh go once its line is written (a box unticked and ticked again, or their word in chat recorded with \`${RT}train/go-record.mjs\`), or their clearing of its tripwire step (\`${RT}train/manual-step.mjs --done <step> --key <key> --by <owner> --said "<their words>"\`); without it the queue holds #${c} for the owner`)];
}

/**
 * #2167: a car's predicted trips in one line: covered by its own line; #2373: under full, with none that can be a security
 * change (a settings file, a workflow, a key its issue changes), passed by the queue; else the line to propose.
 */
function firstItem({ c, own, covered, routine, full, scope, kinds, add, security }) {
  if (covered) return item('ok', `#${c}: its **Tripwire:** expected line covers the trips its plan predicts (${scope}); the go approves those alone${security}`);
  if (routine) return item('info', `#${c}: its plan predicts trips (${scope}), none of which can be a security change: under RT_AUTOPILOT=full the queue passes them and journals them, so no \`**Tripwire:** expected\` line is needed`);
  const when = full ? ' if its diff makes a security change' : '';
  return item('warn', `#${c}: its plan predicts trips (${scope})${add}${security}: ${own ? 'its' : 'propose'} \`**Tripwire:** expected\` on #${c}, its reason "it changes ${kinds}", and put it in the go question; without it the queue holds the car for the owner mid-run${when} (train-groom, step 7)`);
}

/** #2167: each open car's trips its touches and issue predict, and the **Tripwire:** expected line the go question proposes for them. */
export function tripwireItems(f, open, where = {}) {
  const items = open.flatMap((c) => {
    const body = f.cars?.[c]?.body ?? '';
    const touches = f.plan.touches[c] ?? [];
    const breakIn = lacksProductFile(f, c, touches, where);
    const keys = keysChanged(body);
    const said = keys.length > 0 && !holdsSettings(touches, where);
    const lacks = breakIn || said;
    const trips = predictTrips({ touches: lacks ? [...touches, PRODUCT_FILE] : touches, body, ...where });
    if (!trips.length) return [];
    const scope = scopeValue(trips).split(' ').map((t) => `\`${t}\``).join(', ');
    const kinds = [...new Set(trips.map((t) => KINDS[t.kind]))].join(', ');
    const named = keys.map((k) => `\`${k}\``).join(', ');
    const add = breakIn
      ? `; it is a break-in car, which always changes \`${PRODUCT_FILE}\` (its checks, \`RT_INSTALL_INPUTS\`, \`RT_STATIC_BASELINES\`): add it to its touches, the scope the go approves`
      : said ? `; its issue says it changes ${named}, a setting of \`${PRODUCT_FILE}\` or the system's defaults, which its touches leave out: add the file to its touches, the scope the go approves` : '';
    const record = recordHeld(touches, where);
    const risks = [...(named ? [named] : []), ...(record ? [`\`${record}\``] : [])].join(', ');
    const security = risks && f.autopilot === 'full' ? `; under RT_AUTOPILOT=full it is a security change (${risks}), which the queue holds for the owner unless the go expected it` : '';
    const own = carLines(body, c).set.tripwire === 'expected';
    const routine = f.autopilot === 'full' && !lacks && !risks && !holdsSettings(touches, where) && !trips.some((t) => t.kind === 'workflow');
    return [firstItem({ c, own, covered: own && !lacks, routine, full: f.autopilot === 'full', scope, kinds, add, security }), ...approvalItems(f, c, trips, scope)];
  });
  return items.length && f.go?.unread ? [...items, item('info', `the go's grant could not be read (${clip(settingsNamed(f.go.unread), 120)}): whether it approves each predicted trip is not checked`)] : items;
}

/** Whether a vehicle's number has a fourth digit: in the system's own repository a cart may name it or keep three parts (#2548). */
const takesFourth = (cart, p, line) => cart && (line === SYSTEM_LINE ? p[3] > 0 : line !== NO_LINE);

/** The next number no formed vehicle holds, after main, or after the train formed ahead whose number the cart's starts with. */
function nextFree({ p, cart, fourth, line, main, held }) {
  const base = full([p[0], p[1], p[2], 0]);
  const from = line === SYSTEM_LINE && fourth && held(base) ? base : main;
  const manual = fourth || (cart && line !== SYSTEM_LINE);
  let free = next(from, manual ? { kind: 'manual', line } : { kind: 'train', phase: p[1], line });
  while (held(full(free))) free = fourth ? [free[0], free[1], free[2], free[3] + 1] : [free[0], free[1], free[2] + 1, 0];
  return free;
}

function versionItem(f) {
  const h = f.head;
  const said = h.version;
  if (!said) return item('error', 'no readable **Version:** line: the number first, then a full stop (#829)');
  const p = parse(said);
  const cart = h.kind === 'cart';
  const line = f.line ?? trainLine();
  const fourth = takesFourth(cart, p, line);
  if (fourth && p[3] === 0) return item('error', `**Version:** ${said}: a cart takes a fourth digit (\`versions.mjs next --manual\`)`);
  if (!cart && p[3] > 0) return item('error', `**Version:** ${said}: a${h.kind === 'ambulance' ? 'n ambulance' : ' standard train'} takes a train number, no fourth digit (\`versions.mjs next --train\`)`);
  const held = (v) => (f.vehicles ?? []).find((t) => FORMED.includes(t.state) && parse(t.version) && compare(t.version, v) === 0);
  const holder = held(said);
  if (holder) return item('error', `**Version:** ${said} is #${holder.number}'s too (${holder.state}): two vehicles cannot take one number`);
  const main = f.check?.version?.main;
  if (!parse(main)) return item('warn', `**Version:** ${said}, not checked against main: ${f.check?.version?.why ?? "main's VERSION could not be read"}`);
  if (RAN.includes(h.state)) return item('ok', `**Version:** ${said} (taken; the train is ${h.state})`);
  if (compare(said, main) <= 0) return item('error', `**Version:** ${said} is not past main's ${short(main)}: that number is released already`);
  const free = nextFree({ p, cart, fourth, line, main, held });
  const ahead = (f.vehicles ?? []).filter((t) => FORMED.includes(t.state) && parse(t.version) && compare(t.version, said) < 0).length;
  if (compare(free, said) === 0) return item('ok', `**Version:** ${said}, the next free ${fourth ? 'fourth digit' : 'train number'} after main's ${short(main)}${ahead ? ` and the ${plural(ahead, 'vehicle')} formed ahead` : ''}`);
  return item('warn', `**Version:** ${said}, but the next free ${fourth ? 'fourth digit' : 'train number'} after main's ${short(main)} and the vehicles formed is ${short(full(free))}: a higher number waits behind every lower one in the queue (train-groom, step 2)`);
}

const SMOKE = /\bend[- ]to[- ]end\b|\bsmoke\b/i;
/** 95-proof.mjs's train: its one car is the wizard's, so no grill (#595). */
export const PROOF_SHORT = 'Proof';
export const WHATS_NEW_PENDING = "`## What's new` is still the template's placeholder: right before the go; the conductor writes it before the release";
const shortOf = (h) => String(h.shortName ?? '').replace(/\.(?:\s.*)?$/, '').trim();

/** #2615: ❌ for a NO GO, a verdict that is none of the three words, or a confirmed P1 or P2 left out of the plan. */
function grilledItem(body) {
  const date = clip(body.split('\n')[0].slice(GRILL_HEADING.length).replace(/^[\s,:]+/, ''), 30) || 'undated';
  const { said, word, missed } = grillResult(body);
  const line = `grilled ${date}: ${said ? clip(said, 80) : 'no **Verdict:** line'}`;
  const why = [];
  if (!word) why.push('its verdict is none of GO, GO WITH CHANGES and NO GO');
  if (word === 'NO GO') why.push('the plan must be redone');
  if (missed.length) why.push(`${missed.join(', ')}: confirmed at P1 or P2 and not applied`);
  return why.length ? item('error', `${line} (${why.join('; ')}): grill the plan again once it is corrected, train-groom step 9`) : item('ok', line);
}

/** `grill` undefined is a stand-in that never read the comments (#243); only a `standard` train is asked for one. */
function grillItems(f) {
  const g = f.grill;
  const standard = f.head.kind === 'standard';
  if (g?.body) return [grilledItem(g.body)];
  if (standard && shortOf(f.head) === PROOF_SHORT) return [item('info', "not grilled: a proof train needs no grill, its one car is the setup wizard's")];
  if (g?.unread) return [item('warn', `the grill comment could not be read (${g.unread}): train-groom step 9`)];
  return standard && g === null ? [item('warn', 'not grilled yet: train-groom step 9')] : [];
}

/** A body-less stand-in gets no smoke item (#243). */
function goItems(f) {
  if (RAN.includes(f.head.state)) return [];
  const out = grillItems(f);
  if (f.head.kind !== 'standard') return out;
  if (typeof f.body !== 'string') return out;
  const last = f.plan.order.at(-1);
  const car = f.cars?.[last];
  if (car && SMOKE.test(`${car.title ?? ''}\n${car.body ?? ''}`)) out.push(item('info', `#${last}${car.title ? ` (${clip(car.title, 40)})` : ''}, the last car, walks the train end to end: its whole-train smoke`));
  else if (f.plan.order.length >= 5) out.push(item('warn', 'no whole-train smoke car: is this train one feature? (train-groom step 1)'));
  return out;
}

/** The train's rates; a settings file the loader refuses leaves them unread, never the lint. @param {Parameters<typeof trainRates>[0]} f @param {() => import('../lib/settings.mjs').Settings} [load] */
export function ratesRead(f, load = loadSettings) {
  try {
    return trainRates(f, { settings: load() });
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return { unread: error.message.split('\n')[0] };
  }
}

/**
 * #2598: the open bug-fix cars of the locked arm that would get no locked test; said, never a hold. `arm` undefined: a stand-in that read none.
 * @param {Record<string, any>} f @param {number[]} open @param {ReturnType<typeof armRead> | undefined} arm
 */
function armItems(f, open, arm) {
  const cars = open.filter((c) => armOf(c, resolve({ car: c, carBody: f.cars?.[c]?.body ?? '' }).marks) === 'locked').map((c) => `#${c}`).join(', ');
  if (!arm || !cars) return [];
  if ('unread' in arm) return [item('warn', `whether a locked test would be run for ${cars} could not be read (${clip(settingsNamed(arm.unread), 160)})`)];
  if (!arm.cause) return [];
  const source = arm.cause === 'unset' ? `${arm.said}: neither ${PRODUCT_FILE} nor the environment sets it` : settingsNamed(arm.said);
  return [item('warn', `no locked test would be run for ${cars} (**Bug fix:** yes, an even number): ${source}`)];
}

/** #2594: a priced run is no condition of a run, so a model with no rate is said, never a hold. `rates` undefined: a stand-in that read none. @param {ReturnType<typeof ratesRead> | undefined} rates */
function rateItems(rates) {
  if (!rates) return [];
  if ('unread' in rates) return [item('warn', `the models' rates could not be read (${clip(settingsNamed(rates.unread), 160)})`)];
  const none = rates.filter((r) => r.state === 'unknown');
  const aliases = rates.filter((r) => r.state === 'alias').map((r) => item('info', `\`${r.model}\` (${r.roles.join(', ')}) is an alias: ${r.why}`));
  const priced = rates.filter((r) => !['alias', 'unknown'].includes(r.state)).map((r) => `\`${r.model}\``);
  if (!none.length) return [item('ok', `each model id this train names has a rate (${priced.join(', ')})`), ...aliases];
  return [...aliases, ...none.map((r) => item('warn', `\`${r.model}\` (${r.roles.join(', ')}) has no rate (${r.why}): its runs record their tokens and no cost`))];
}

/** #2599: how far the train runs on its own; a question to the owner, never a hold, while no choice of it is recorded. */
const modeItem = (s) => (s ? [item(s.valid ? 'info' : 'warn', settingsNamed(autopilotSaid(s)))] : []);

/** #2659: what the checkout reads otherwise than main. @param {string | null | undefined} said */
const elsewhereItem = (said) => (said ? [item('info', settingsNamed(said))] : []);

/** #2602: why a train starts with checks off and no decision: it proves the installation, or its first car switches them on. */
function offByDesign(f) {
  if (shortOf(f.head) === PROOF_SHORT) return 'a proof train proves the installation before any check is chosen';
  if (f.rehearsal) return "a rehearsal's repository is made to be deleted";
  const first = f.plan.order[0];
  return BREAK_IN.test(f.cars?.[first]?.title ?? '') ? `its first car, #${first}, is the break-in car that switches them on` : null;
}

/** #2602: a check off holds the start until the owner's decision covers it. */
function checkItems(f) {
  const off = f.checksOff ?? [];
  const design = off.length ? offByDesign(f) : null;
  if (design) return [item('info', `checks off: ${off.map((o) => o.check).join(', ')}; ${design}`)];
  const [held, decided] = [heldSaid(off), decidedSaid(off)];
  return [...(held ? [item('error', `checks off with no owner decision: ${held}; ${LIFT}`)] : []), ...(decided ? [item('info', `checks off by the owner's decision: ${decided}`)] : [])];
}

function trainItems(f) {
  const h = f.head;
  const out = [h.kindRefusal ? item('error', h.kindRefusal) : item('ok', `**Kind:** ${h.kind}`)];
  const name = String(h.shortName ?? '').trim();
  out.push(!name || placeholder(name) ? item('error', "no **Short name:** line: Train Guard's group label, the owner's (the forming proposes one)") : item('ok', `**Short name:** ${clip(shortOf(h), 30)}`));
  out.push(versionItem(f));
  // The State line is what `--set-state` writes, so the move the gate guards fixes it: said, never a hold.
  if (h.stateWord == null) out.push(item('warn', 'no **State:** line yet: the forming writes it (`signal.mjs --set-state <N> draft`)'));
  else out.push(h.state ? item('ok', `**State:** ${h.state}`) : item('warn', `**State:** "${clip(h.stateWord, 20)}" is no state (draft, ready, running, arrived, closed): \`--set-state\` writes the word`));
  // A refused settings line STOPS every car's start.
  for (const r of h.refused ?? []) out.push(item('error', `its **${r.line}:** line says "${clip(r.said, 30)}", which is not allowed (it takes ${r.takes})`));
  const manual = String(h.manual ?? '').trim();
  out.push(!manual || placeholder(manual) ? item('error', 'no **Manual:** line: the manual tail, listed up front, or `none`') : item('ok', `**Manual:** ${clip(manual, 50)}`));
  // A train that has run is said, never held: its label is history, which move/sides.mjs relabels.
  if (Array.isArray(f.labels)) {
    const problem = trainSideProblem(f.labels);
    const label = trainLabel();
    if (!problem) out.push(item('ok', `side label \`${label}\` (a train's record is the product's)`));
    else out.push(item(RAN.includes(h.state) ? 'warn' : 'error', `the train issue: ${problem.replace(/[\w-]+(?:\.[\w-]+)*/g, (word) => (sideOfLabel(word) ? `\`${word}\`` : word))} (\`${wordsHere().labelIssue(f.train, label)}\`, and any other side label removed)`));
  }
  if (!f.whatsNew?.found) out.push(item('error', "no `## What's new` section: the template's, as written"));
  else out.push(f.whatsNew.text ? item('ok', "`## What's new` written") : item('warn', WHATS_NEW_PENDING));
  out.push(...checkItems(f), ...modeItem(f.autopilotState), ...elsewhereItem(f.notOnMain));
  return out;
}

function tableItems(f) {
  const order = f.plan.order;
  const subs = new Map((f.subIssues ?? []).map((s) => [s.number, s]));
  const out = [];
  if (!order.length) out.push(item('error', 'the plan table has no `| N | #issue` row'));
  for (const c of order.filter((x) => !subs.has(x))) out.push(item('error', `#${c} has a row in the plan table but is not a sub-issue: no tool of the train sees it (train-groom, step 5.1)`));
  // Once a train has run, the close-out files its manual tails as sub-issues with no row: said, never an error.
  const ran = RAN.includes(f.head.state);
  for (const s of [...subs.values()].filter((x) => !order.includes(x.number))) out.push(item(s.open && !ran ? 'error' : 'info', `#${s.number} is a${s.open ? 'n open' : ' closed'} sub-issue with no row in the plan table${s.open ? (ran ? ' (a manual tail, or a row missing)' : ': give it a row, or move it off the train') : ''}`));
  if (order.length && !out.some((i) => i.level === 'error')) out.push(item('ok', `${plural(order.length, 'car')} in the table, each a sub-issue`));
  return out;
}

/** Before it the size findings are ⚠️, from it ❌. */
export const SIZE_ENFORCED = '2026-11-05';

function sizeOf(car, cap, split) {
  const bad = (car.refused ?? []).find((r) => r.key === 'size');
  if (bad) return { finding: `its **Size:** line says "${clip(bad.said, 30)}", which is not allowed (it takes ${bad.takes})` };
  if (!car.size) return { finding: 'no **Size:** line: `about N code lines` without comments and blank lines, or `large` with its reason (train-groom, step 1)' };
  if (car.size.large) return { fact: `large: "${clip(car.size.reason, 80)}"` };
  const threshold = Math.max(cap, split);
  if (car.size.lines > threshold) return { finding: `**Size:** about ${car.size.lines} code lines, over the split threshold ${threshold} (\`RT_CAR_SPLIT_CODE_LINES\`): split it into cars that each stand alone, or say \`large\` with the reason on the owner's word` };
  if (car.size.lines > cap) return { finding: `**Size:** about ${car.size.lines} code lines, over ${cap} and at most the split threshold ${threshold} (\`RT_CAR_SPLIT_CODE_LINES\`): keep it whole and say \`large\` with the reason; do not split it` };
  return { fact: `about ${car.size.lines} code lines` };
}

/** From the root, as a touch is written: `filesNamed` meets a tail too, and a skill's source is the tail of its copy. */
const covers = (touch, file) => globMatches(touch.replace(/\/+$/, '').split('/'), file.split('/'));

/** A file main lacks: read from the root where main holds the path's first folder, since a fixture's tail would hide it; else by its tail. */
function isNew(touch, files) {
  const t = rooted(touch);
  const fromRoot = t.includes('/') && files.some((file) => file.startsWith(`${t.split('/')[0]}/`));
  return !isGlob(t) && (fromRoot ? !files.some((file) => covers(t, file)) : filesNamed(t, files) === null);
}

/** #2338: a file the car creates under a name Node's tests take, and the files a check changes with a touch. */
function nameFindings(f, c, placed, files) {
  const stale = (f.check?.stale ?? []).filter((s) => s.car === c).map((s) => s.touch);
  const taken = placed.filter((p) => p.side === 'system' && !stale.includes(p.touch) && isNew(p.touch, files) && !/(?:^|\/)test\//.test(p.touch) && nodeTestCollects(p.touch));
  const quoted = (names) => names.map((n) => `\`${n}\``).join(', ');
  return {
    taken: taken.map((p) => `\`${p.touch}\` is a name a bare \`node --test\` collects as a test file, so a product's copy would run it at its root: name it otherwise (#1740)`),
    missed: companionsMissed(placed.map((p) => p.touch), files, covers).map((m) => `names ${quoted(m.touches)} and not ${quoted(m.missed)}, which its check changes with it (\`${m.why}\`): name it, so the plan sees the overlap`),
  };
}

function carProblems(f, c, files, enforced, board, cap, split) {
  const car = f.cars?.[c];
  if (!car) return { problems: [`#${c} could not be read as an issue`], warnings: [], facts: [] };
  const problems = [];
  const warnings = [];
  const facts = [];
  // Every refused settings line STOPS the car's start at the gate.
  const refused = (car.refused ?? []).filter((r) => r.key !== 'size');
  problems.push(...refused.map((r) => `its **${r.line ?? 'Developer effort'}:** line says "${clip(r.said, 20)}", which is not allowed (it takes ${r.takes})`));
  if (car.effort) facts.push(`effort ${car.effort}`);
  else if (!refused.some((r) => (r.key ?? 'developerEffort') === 'developerEffort')) problems.push('no **Developer effort:** line: it would run at the default (`(default)` in the table)');
  const size = sizeOf(car, cap, split);
  if (size.fact) facts.push(size.fact);
  else if (enforced) problems.push(size.finding);
  else warnings.push(`${size.finding}; refuses from ${SIZE_ENFORCED}`);
  const sides = car.labels.filter(sideOfLabel);
  const touches = (f.plan.touches[c] ?? []).filter(Boolean);
  const { side: placed, touches: placedTouches } = carSide(touches, files);
  const names = nameFindings(f, c, placedTouches, files);
  problems.push(...names.taken);
  warnings.push(...names.missed);
  // The label is the rule (exactly one); where its touches land is only a warning here: touches.mjs --sides holds it.
  if (sides.length !== 1) problems.push(sides.length ? `both side labels (${sides.join(', ')})` : `no side label (\`${SIDE_LABELS.product}\` or \`${SIDE_LABELS.system}\`)`);
  else if (sides[0] === SIDE_LABELS.system && recordIn(files)) problems.push(`labelled \`${sides[0]}\`, and this product holds the system as ${heldAs(recordIn(files), (r) => `\`${r}\``)}: no system side here, it takes \`${SIDE_LABELS.product}\``);
  else {
    facts.push(sides[0]);
    if (placed === 'both') warnings.push('its touches land on both sides (`touches.mjs --sides`): it may want splitting');
    else if (SIDE_LABELS[placed] && SIDE_LABELS[placed] !== sides[0]) warnings.push(`labelled \`${sides[0]}\`, and its touches land on the \`${SIDE_LABELS[placed]}\` side (\`touches.mjs --sides\`): one of the two is wrong`);
  }
  const prio = car.labels.filter((l) => PRIORITIES.includes(l));
  if (prio.length !== 1) problems.push(prio.length ? `two priority labels (${prio.join(', ')})` : 'no priority label (P1, P2 or P3)');
  else facts.push(prio[0]);
  if (!car.milestone) problems.push('no milestone');
  else if (f.milestone && car.milestone !== f.milestone) problems.push(`milestone "${car.milestone}", the train's is "${f.milestone}"`);
  else facts.push(car.milestone);
  if (!board) facts.push(car.status ?? 'Todo');
  else if (!car.onBoard) problems.push('not on the Roadmap board');
  else if (!car.status) problems.push('no board Status');
  else facts.push(car.status);
  const cell = f.plan.cells?.[c];
  if ((f.plan.noTouchesCell ?? []).includes(c) || cell == null) problems.push('its row has no touches cell (#1127)');
  else if (!touches.length && !/^\s*(?:[—–-]+|none\b)/i.test(cell)) problems.push(`its touches cell names no path ("${clip(cell, 40)}"): the files it changes, from the root, in backticks (or \`—\`)`);
  const stale = (f.check?.stale ?? []).filter((s) => s.car === c);
  for (const s of stale) problems.push(s.kind === 'moved' ? `\`${s.touch}\` moved to ${s.to.map((t) => `\`${t}\``).join(', ')}` : s.kind === 'deleted' ? `\`${s.touch}\` was deleted from main` : `\`${s.touch}\` is not on main`);
  if (touches.length && !stale.length) {
    const fresh = (f.check?.unplaced ?? []).filter((u) => u.car === c).length;
    facts.push(`${plural(touches.length, 'path')}${fresh ? ` (${fresh} new)` : ''}`);
  } else if (!touches.length && cell != null && /^\s*(?:[—–-]+|none\b)/i.test(cell)) facts.push('touches no file');
  for (const d of (f.plan.depends[c] ?? []).map(Number)) {
    if (d === c) problems.push('it depends on itself');
    // A car of the train, a sub-issue with no row (the table says so), or the train itself: never outside.
    else if (d === f.train || f.plan.order.includes(d) || (f.subIssues ?? []).some((x) => x.number === d)) continue;
    else if (!f.outside?.[d]) problems.push(`it depends on #${d}, outside the train, which could not be read`);
    else if (f.outside[d].open && f.outside[d].status !== 'Done') problems.push(`it waits on #${d}, outside the train and still open: the signal holds the train until it is done`);
  }
  return { problems, warnings, facts };
}

/** Before it the Done-when ID findings are ⚠️, from it ❌; null warns only, until the owner names the day (#1509). */
export const IDS_ENFORCED = null;

/**
 * From the journal's rows alone, never a body (#47): `doneIds` undefined is a stand-in that never asked the journal.
 * @param {Record<string, any>} f @param {number[]} open @param {'warn' | 'error'} level
 */
function doneIdItems(f, open, level) {
  if (f.doneIdsUnread) return [item('warn', `the journal could not be read (${clip(f.doneIdsUnread, 120)}): no car's Done-when IDs judged`)];
  if (!Array.isArray(f.doneIds)) return [];
  const rows = new Map(f.doneIds.map((r) => [String(r.input), String(r.value)]));
  return open.filter((c) => f.cars?.[c]).map((c) => {
    const edited = f.cars[c].bodyRevision ?? null;
    if (!edited) return item('warn', `#${c}: its tracker gives no revision of its body, so whether its Done-when list was ingested since its last edit is not known`);
    if (rows.get(`car:${c}:done_revision`) !== edited) return item('warn', `#${c}: its Done-when list not ingested since its last edit (${edited}): the station's next tick reads it`);
    const count = rows.get(`car:${c}:done_ids`) ?? 'none';
    if (/^\d+$/.test(count)) {
      const untested = [...rows].filter(([input, value]) => input.startsWith(`car:${c}:done:`) && value.startsWith('no test')).length;
      return item('ok', `#${c}: ${plural(Number(count), 'Done-when ID')} (${untested} with no test)`);
    }
    if (count.startsWith('refused: ')) return item(level, `#${c}: its Done-when list: ${count.slice('refused: '.length)}`);
    return item(level, `#${c}: no Done-when IDs: give each item [${c}-<key>] from \`done-ids.mjs --new ${c}\` (train-groom, step 1)`);
  });
}

/** A draft built early is listed, never an error. */
const prsOf = (f, c) => (f.prs ?? []).filter((p) => issueOfBranch(p.headRefName) === c || issueOfTitle(p.title) === c);

function namer(files) {
  const memo = new Map();
  return (t) => {
    if (!memo.has(t)) {
      const hit = filesNamed(t, files);
      memo.set(t, hit && new Set(hit));
    }
    return memo.get(t);
  };
}

function conflictItems(f, reach, open, named) {
  const out = [];
  for (const cycle of cyclesOf(f.plan.order, f.plan.depends)) out.push(item('error', `a \`depends on\` cycle: ${[...cycle, cycle[0]].map((c) => `#${c}`).join(' → ')}: none of them can start`));
  let chained = 0;
  for (let i = 0; i < open.length; i++) {
    for (let j = i + 1; j < open.length; j++) {
      const [a, b] = [open[i], open[j]];
      const ta = (f.plan.touches[a] ?? []).filter(comparable);
      const tb = (f.plan.touches[b] ?? []).filter(comparable);
      const shared = [...new Set(ta.flatMap((t) => tb.filter((u) => touchesShare(t, u, named)).map((u) => (t === u ? `\`${t}\`` : `\`${t}\` ~ \`${u}\``))))];
      if (!shared.length) continue;
      if (reach(a, b) || reach(b, a)) {
        chained++;
        continue;
      }
      out.push(item('error', `${shared.join(', ')}: #${a} and #${b} both name ${shared.length === 1 ? 'it' : 'them'}, with no \`depends on\` chain between them: two lanes could build them at once and meet. Chain them in the table`));
    }
  }
  if (!out.length) out.push(item('ok', `no two open cars that could run at once share a path${chained ? ` (${plural(chained, 'pair')} sharing one ${chained === 1 ? 'is' : 'are'} chained by \`depends on\`)` : ''}`));
  return out;
}

/** #1873: two cars that could run at once and both name one docs page; one both touches name is the error above. */
export function docsPageItems(f, reach, open) {
  const touches = (c) => f.plan.touches[c] ?? [];
  const pages = new Map(open.map((c) => [c, docsPages(f.cars?.[c]?.body ?? '', touches(c))]));
  const out = [];
  for (let i = 0; i < open.length; i++) {
    for (let j = i + 1; j < open.length; j++) {
      const [a, b] = [open[i], open[j]];
      if (reach(a, b) || reach(b, a)) continue;
      const shared = pages.get(a).filter((p) => pages.get(b).includes(p) && !(touches(a).includes(p) && touches(b).includes(p)));
      if (shared.length) out.push(item('warn', `${shared.map((p) => `\`${p}\``).join(', ')}: #${a} and #${b} both name ${shared.length === 1 ? 'it' : 'them'} and could run at once: chain them or split the page; the queue releases either first, and a conflict there stops the second at its merge`));
    }
  }
  return out;
}

/** Only an error makes the make-up not ready; `now` decides whether the size and ID findings refuse. @param {Record<string, any>} f @param {{ now?: Date, board?: boolean, cap?: number, split?: number, idsEnforced?: string | null }} [o] */
export function lintMakeUp(f, { now = new Date(), board = boardOn(), cap = carMaxCodeLines(), split = carSplitCodeLines(), idsEnforced = IDS_ENFORCED } = {}) {
  const files = f.files ?? [];
  const order = f.plan.order;
  const enforced = now.getTime() >= Date.parse(`${SIZE_ENFORCED}T00:00:00Z`);
  const cars = [];
  for (const c of order) {
    const { problems, warnings, facts } = carProblems(f, c, files, enforced, board, cap, split);
    const title = f.cars?.[c]?.title ? ` (${clip(f.cars[c].title, 40)})` : '';
    const prs = prsOf(f, c).map((p) => `PR #${p.number}${p.isDraft ? ' (draft)' : ''} open`);
    if (problems.length) problems.forEach((p, i) => cars.push(item('error', `#${c}${i ? '' : title}: ${p}`)));
    else cars.push(item('ok', `#${c}${title}: ${facts.join(' · ')}`));
    for (const w of warnings) cars.push(item('warn', `#${c}: ${w}`));
    if (prs.length) cars.push(item('info', `#${c}: ${prs.join(', ')} already: it rides as this car`));
  }
  const open = order.filter((c) => f.cars?.[c]?.open !== false);
  const reach = reachOf(order, f.plan.depends);
  const named = namer(files);
  const conflicts = [...conflictItems(f, reach, open, named), ...docsPageItems(f, reach, open)];
  const lanes = { said: f.lanes ?? null, width: null, cars: [], critical: [] };
  const sections = [
    { name: 'The train', items: trainItems(f) },
    { name: 'The table', items: tableItems(f) },
    { name: 'The cars', items: cars },
    { name: 'Done-when IDs', items: doneIdItems(f, open, idsEnforced && now.getTime() >= Date.parse(`${idsEnforced}T00:00:00Z`) ? 'error' : 'warn') },
    { name: 'Conflicts', items: conflicts },
    { name: 'Lanes', items: laneItems(f, open, reach, named, lanes) },
    { name: 'Night hazards', items: nightItems(f, open) },
    { name: 'Tripwire', items: tripwireItems(f, open) },
    { name: 'Rates', items: rateItems(f.rates) },
    { name: 'Locked tests', items: armItems(f, open, f.lockedArm) },
    { name: 'Before the go', items: goItems(f) },
    { name: 'The manual tail', items: tailItems({ manual: placeholder(f.head.manual) ? null : f.head.manual, steps: f.manualSteps, unread: f.manualStepsUnread }) },
  ];
  const all = sections.flatMap((s) => s.items);
  const errors = all.filter((i) => i.level === 'error');
  const warnings = all.filter((i) => i.level === 'warn').length;
  const r = { train: f.train, ready: errors.length === 0, errors: errors.length, warnings, sections, lanes, read: f.check?.head ?? null };
  r.line = makeUpLine(r, errors);
  return r;
}

function makeUpLine(r, errors = r.sections.flatMap((s) => s.items).filter((i) => i.level === 'error')) {
  const plain = (s) => s.replace(/\*\*|`/g, '');
  if (r.ready) return `#${r.train} make-up: ready for the go${r.warnings ? ` (${plural(r.warnings, 'warning')})` : ''}`;
  const named = errors.slice(0, 3).map((e) => plain(e.text));
  return `#${r.train} make-up: not ready: ${plural(r.errors, 'item')}: ${named.join('; ')}${r.errors > 3 ? `; ${r.errors - 3} more` : ''}`;
}

/** The time goes under MARK, where sameComment ignores it. */
export function makeUpComment(r, { now = new Date() } = {}) {
  const head = r.ready ? '### 🧾 Make-up: ready for the go' : `### 🧾 Make-up: not ready: ${plural(r.errors, 'item')}`;
  const lead = `Read against \`origin/main\`${r.read ? ` = \`${String(r.read).slice(0, 8)}\`` : ''}. Each ❌ is fixed on the car's issue or in the plan table, then \`node ${RT}train/plan-lint.mjs --train ${r.train} --post\` again: \`signal.mjs --set-state ${r.train} ready\` refuses while one stands. A ⚠️ never refuses.`;
  const lines = [MARK, head, '', lead];
  for (const s of r.sections) {
    if (!s.items.length) continue;
    lines.push('', `**${s.name}**`, ...s.items.map((i) => `- ${ICON[i.level]} ${i.text}`));
  }
  lines.push('', `<sub>\`${RT}train/plan-lint.mjs\` (#1422), ${utcMinute(now)}; \`docs/designs/train-dispatcher.md\`, "Accepting a train's make-up", has the rules.</sub>`);
  return lines.join('\n');
}

/** @param {{ train: number }} r @param {{ gh?: Parameters<typeof upsertComment>[3]['gh'], now?: Date }} [options] */
export const postMakeUp = (r, { gh, now = new Date() } = {}) => upsertComment(r.train, MARK, makeUpComment(r, { now }), gh ? { gh } : {});

/** Throws when the fetch failed: a verdict from a stale main would pass what it never saw. @param {number | string} n @param {{ repo?: { fetched?: string }, read?: typeof makeUpOf }} [options] */
export function freshMakeUp(n, { repo, read = makeUpOf } = {}) {
  if (repo?.fetched !== 'yes') throw new Error(`main was not freshly fetched (${repo?.fetched ?? 'no fetch was made'}), and a make-up is accepted only against it`);
  return read(Number(n), { repo });
}

/** @param {import('../lib/code-host/hosts.mjs').Runner} [gh] */
const trackerOf = (gh) => portsOf(productRepo(), { gh }).tracker;

/** @param {number} n @param {{ gh?: Parameters<typeof trackerOf>[0], tracker?: ReturnType<typeof trackerOf> }} [o] */
export const trainLabels = (n, { gh, tracker = trackerOf(gh) } = {}) => issueHere(tracker, n, ['labels']).labels;

/**
 * The train's manual steps in this repository's journal, as plain rows; an unreadable journal is said, never an empty one.
 * @param {number} n @param {{ read?: typeof readJournal, token?: () => string }} [o]
 */
export async function journalSteps(n, { read = readJournal, token = gcloudToken } = {}) {
  try {
    const journal = await read([Number(n)], { token: token() });
    return { manualSteps: (journal.steps.get(Number(n)) ?? []).map((s) => ({ ...s })) };
  } catch (error) {
    return { manualStepsUnread: String(error?.message ?? error).split('\n')[0].slice(0, 160) };
  }
}

/**
 * The train's newest `car:*:done*` rows, from the read ingest.mjs writes them for; an unreadable journal is said, never empty.
 * @param {number} n @param {{ queryImpl?: typeof query, token?: () => string }} [o]
 */
export async function journalDoneIds(n, { queryImpl = query, token = gcloudToken } = {}) {
  try {
    const rows = await queryImpl(trainInputsSql([Number(n)]), { token: tokenOr(token), from: 'write' });
    if (!Array.isArray(rows)) throw new Error('the journal gave no rows');
    return { doneIds: rows.filter((r) => DONE_INPUT.test(String(r.input))).map((r) => ({ input: String(r.input), value: String(r.value) })) };
  } catch (error) {
    return { doneIdsUnread: String(error?.message ?? error).split('\n')[0].slice(0, 160) };
  }
}

/**
 * #2304: the train's go as the journal holds it, with the mode and owners the queue's tripwire reads it in; a part that
 * cannot be read is said, never a go that approved nothing.
 * @param {number} n @param {{ read?: typeof trainInputs, get?: (key: string) => string | null }} [o]
 */
export async function journalGo(n, { read = trainInputs, get = (key) => loadSettings().get(key) } = {}) {
  const out = {};
  try {
    out.go = { inputs: Object.fromEntries(await read(Number(n))) };
  } catch (error) {
    out.go = { unread: String(error?.message ?? error).split('\n')[0].slice(0, 160) };
  }
  try {
    out.autopilot = get('autopilot') === 'full' ? 'full' : 'soft';
    out.owners = ownersNow(get);
  } catch (error) {
    out.go = { unread: `the settings could not be read (${String(error?.message ?? error).split('\n')[0].slice(0, 120)})` };
  }
  return out;
}

/** journalGo's parts onto the facts by name; a part it did not read leaves the facts' own. @param {Record<string, any>} facts @param {Awaited<ReturnType<typeof journalGo>>} read */
function takeGo(facts, read) {
  facts.go = read.go;
  if (read.autopilot !== undefined) facts.autopilot = read.autopilot;
  if (read.owners !== undefined) facts.owners = read.owners;
}

const git = (args) => {
  const r = spawnSync('git', ['-C', REPO_ROOT, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 120_000 });
  return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error?.message };
};

export const grillPrompt = (brief) => `${promptText('grill/plan')}\n${path.resolve(brief)}\n`;

const USAGE = 'usage: plan-lint.mjs --train <N> [--post] [--json | --comment]\n       plan-lint.mjs --stand-in <facts.json> [--journal] [--json | --comment]\n       plan-lint.mjs --grill-prompt <brief folder>\n';

if (isMain(import.meta.url)) {
  let a;
  try {
    ({ values: a } = parseArgs({ options: { train: { type: 'string' }, post: { type: 'boolean', default: false }, json: { type: 'boolean', default: false }, comment: { type: 'boolean', default: false }, 'stand-in': { type: 'string' }, journal: { type: 'boolean', default: false }, 'grill-prompt': { type: 'string' } } }));
  } catch (error) {
    process.stderr.write(`${String(error?.message ?? error).split('\n')[0]}\n${USAGE}`);
    process.exit(EXIT.usage);
  }
  const standIn = a['stand-in'];
  const brief = a['grill-prompt'];
  if (brief != null) {
    if (a.train != null || standIn != null || a.post || a.json || a.comment || !fs.statSync(brief, { throwIfNoEntry: false })?.isDirectory()) {
      process.stderr.write(`--grill-prompt takes one brief folder, alone\n${USAGE}`);
      process.exit(EXIT.usage);
    }
    process.stdout.write(grillPrompt(brief));
    process.exit(EXIT.ready);
  }
  if ((standIn == null) === (a.train == null) || (a.train != null && !/^\d+$/.test(a.train)) || (a.json && a.comment) || (standIn != null && a.post)) {
    process.stderr.write(USAGE);
    process.exit(EXIT.usage);
  }
  let r;
  try {
    // Checked against a freshly fetched main, as the dispatcher's dry run does.
    const facts = standIn != null ? JSON.parse(fs.readFileSync(standIn, 'utf8')) : freshMakeUp(Number(a.train), { repo: gitRepo({ git, fetch: true }) });
    // The dispatcher's stand-in asks for the journal's steps (--journal): its own top-level await cannot read them.
    if ((standIn == null || a.journal) && facts.manualSteps === undefined) Object.assign(facts, await journalSteps(facts.train ?? Number(a.train)));
    if ((standIn == null || a.journal) && facts.doneIds === undefined && facts.doneIdsUnread === undefined) {
      const ids = await journalDoneIds(facts.train ?? Number(a.train));
      facts.doneIds = ids.doneIds;
      facts.doneIdsUnread = ids.doneIdsUnread;
    }
    // The dispatcher's stand-in names a commit of this repository; one with no --journal is a fixture's, read from the checkout.
    const main = (standIn == null || a.journal) && facts.checksOff === undefined ? await readAtMain({ head: facts.check.head, files: facts.files }) : null;
    if ((standIn == null || a.journal) && facts.go === undefined) takeGo(facts, await journalGo(facts.train ?? Number(a.train), main ? { get: main.settings.get } : {}));
    if (main) ({ checksOff: facts.checksOff, autopilotState: facts.autopilotState, notOnMain: facts.notOnMain } = main);
    facts.checksOff ??= await checksHere();
    facts.rehearsal ??= REHEARSAL.test(config().repoName);
    facts.autopilotState ??= autopilotState(loadSettings());
    facts.rates ??= ratesRead(facts);
    facts.lockedArm ??= armRead();
    if (standIn == null) facts.labels = trainLabels(Number(a.train));
    if (standIn == null) facts.grill = grillOf(trackerOf(), Number(a.train));
    if (standIn == null && !boardOn()) {
      primeStatuses(facts.plan.order);
      for (const c of facts.plan.order) if (facts.cars?.[c]) facts.cars[c].status = readStatus(c).status;
    }
    r = lintMakeUp(facts);
  } catch (error) {
    const line = `make-up unreadable: ${settingsNamed(String(error?.message ?? error).split('\n')[0]).slice(0, 200)}`;
    console.log(a.json ? JSON.stringify({ train: a.train == null ? null : Number(a.train), ready: false, unreadable: true, line }) : line);
    process.exit(EXIT.unreadable);
  }
  if (a.post) {
    try {
      process.stderr.write(`== #${r.train}: make-up comment ${postMakeUp(r)}\n`);
    } catch (error) {
      process.stderr.write(`!! #${r.train}: the make-up comment was not written (${String(error?.message ?? error).split('\n')[0].slice(0, 160)})\n`);
    }
  }
  if (a.json) console.log(JSON.stringify(r));
  else {
    console.log(a.comment ? makeUpComment(r) : makeUpComment(r).split('\n').slice(1, -2).join('\n'));
    if (!a.comment) console.log(`\n${r.line}`);
  }
  process.exit(r.ready ? EXIT.ready : EXIT.red);
}
