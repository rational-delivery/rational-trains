import { allBoxes, byVersion, iconOf, indexOf } from './base.mjs';
import { rootsOf, todoView } from './todo.mjs';

const OUTSIDE = /^(\S+) "[\s\S]*" is of kind (\S+), outside the allowed kinds$/;
const OPEN_HOLD = /^(\S+) "[\s\S]*" open$/;
const tailSteps = (tail) => [...(tail?.open ?? []), ...(tail?.done ?? []), ...(tail?.unread ?? [])];

function stepKinds(ix) {
  const kinds = new Map();
  for (const s of ix.trains.flatMap((t) => tailSteps(t.manual))) if (s.step_id) kinds.set(s.step_id, s.kind);
  return kinds;
}

/** Which steps a close-out says are of a kind outside the allowed ones, read from the factory's own words. */
function outsideKinds(ix) {
  const outside = new Map();
  for (const h of (ix.depot?.trains ?? []).flatMap((t) => t.closeout?.holds ?? [])) {
    const k = OUTSIDE.exec(h);
    if (k) outside.set(k[1], k[2]);
  }
  return outside;
}

const outsideOf = (outside, id) => (id ? (outside.get(id) ?? [...outside].find(([k]) => id.endsWith(`:${k}`))?.[1] ?? null) : null);

function waitingItem(w, x) {
  const m = /^step:\s*(\S+)\s+"([\s\S]*?)"?$/.exec(w.what ?? '');
  const id = m?.[1] ?? null;
  const stepKind = (id && x.kinds.get(id)) || null;
  const kind = stepKind || (w.kind === 'merge' ? 'decision' : w.kind);
  return {
    id: `w:${w.train}:${id ?? w.what}`, src: 'MCP waiting', wait: w.kind ?? null, step_id: id, car: w.car ?? null, kind: ['money', 'decision'].includes(kind) ? kind : 'manual', step_kind: stepKind, kind_outside: outsideOf(x.outside, id),
    train: w.train ?? null, version: x.versionOf(w.train), md: m ? `**${id}** ${m[2]}` : w.link ? `${w.what} · [the stop](${w.link})` : w.what, action: w.action ?? null, upgrade: w.upgrade ?? null, since: w.since ?? null, details: [], context: stepContext(x.ix, w.train, id, m?.[2] ?? w.what),
  };
}

function closeoutContext(t, x) {
  const issue = t.closeout?.issue ?? null;
  const train = { n: t.train, version: x.versionOf(t.train), name: x.ix.trainOf.get(t.train)?.short_name ?? '', state: t.state, tail: true, closeout: issue };
  return { where: { issue, place: null, is_closeout: true }, short: false, blocks: null, train, tail: [] };
}

/** A close-out held only by manual steps already on the board is no second card: its card says only what else holds it. */
function closeoutItem(t, x, shown) {
  if (t.depot !== 'open') return null;
  const rest = closeoutHolds(t.closeout?.holds ?? [], shown);
  if (!rest.length) return null;
  return {
    id: `co:${t.train}:${t.closeout?.issue}`, src: 'MCP depot', kind: 'closeout', train: t.train, version: x.versionOf(t.train),
    md: `Close-out #${t.closeout?.issue} also held by: ${rest.map((r) => r.md).join('; ')}`, since: null, details: rest.flatMap((r) => r.details), context: closeoutContext(t, x),
  };
}

function rideItems(raw, ix) {
  const fails = (r) => r.mark === '❌';
  const read = Object.entries(raw?.calls?.ride_check ?? {}).filter(([n, rc]) => rc?.ok && ix.trainOf.get(Number(n))?.state !== 'running');
  return read.flatMap(([n, rc]) => rc.data.rungs.filter(fails).map((r) => ({ id: `rc:${n}:${r.rung}`, src: 'MCP ride_check', kind: 'check', train: Number(n), version: ix.trainOf.get(Number(n))?.version ?? null, md: `ride_check ❌ **${r.rung}**: ${r.text}`, since: null, details: [] })));
}

/** #2213: the go wait's upgrade advice, the snapshot's words for this train. */
const upgradeOf = (ix, n) => (ix.S?.waiting ?? []).find((w) => w.kind === 'go' && w.train === n)?.upgrade ?? null;
const goItems = (ix) => ix.queue.filter((t) => !allBoxes(t.go, t.go_boxes)).map((t) => ({ id: `go:${t.train}`, src: 'MCP status', kind: 'decision', train: t.train, version: t.version, md: `Go not fully ticked (${t.go ?? 'none'})`, upgrade: upgradeOf(ix, t.train), since: null, details: [] }));

const todoItems = (todo) => (todo?.sections ?? []).flatMap((s) => rootsOf(s.items).map((i) => ({
  id: i.id, src: `to-do · ${s.label}`, kind: 'todo', title: i.title, whose: i.whose, whose_said: i.whose_said, section: s.label, train: null, version: null, md: i.md, since: null, details: [], pull_only: s.label !== 'Waits for you',
})));

export function triageItems(raw, ix = indexOf(raw), todo = todoView(raw)) {
  const x = { ix, kinds: stepKinds(ix), outside: outsideKinds(ix), versionOf: (n) => ix.trainOf.get(n)?.version ?? null };
  const items = [];
  const seen = new Set();
  const push = (it) => {
    if (it && !seen.has(it.id)) {
      seen.add(it.id);
      items.push(it);
    }
  };
  for (const w of ix.S?.waiting ?? []) push(waitingItem(w, x));
  const shown = new Set(items.map((i) => /^w:\d+:(.+)$/.exec(i.id)?.[1]).filter(Boolean));
  for (const t of ix.depot?.trains ?? []) push(closeoutItem(t, x, shown));
  for (const it of [...rideItems(raw, ix), ...goItems(ix), ...todoItems(todo)]) push(it);
  return items.map((it) => ({ ...it, resolve: stopResolution(it) ?? resolutionOf(it, raw?.system ?? null) }));
}

/** #2307: a GitHub limit, or a stop of the conductor's with no car, says its own way out. */
const STOP_WAITS = ['limit', 'refused', 'blocked'];
const stopResolution = (it) => (STOP_WAITS.includes(it.wait) && it.car == null ? { source: `the recorded stop of train #${it.train}`, how: it.action ?? 'close it where it is written', command: null, issue: it.train } : null);

const shq = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`);
const commandOf = (system, script, args) => (system ? `node ${shq(`${system}/train/${script}`)} ${args}` : null);

/** Where a card comes from and how its source closes it; `manual-step --done` only on a journal step, the one thing it closes (#1276). */
function resolutionOf(it, system) {
  const train = it.train ? `train #${it.train}` : 'no train';
  const say = (source, how, { run = null, issue = null } = {}) => {
    const command = run ? commandOf(system, ...run) : null;
    return { source, how: run && !command ? `${how} (the system's path is unread, so no command is offered)` : how, command, issue };
  };
  if (it.step_id) return say(`the journal's manual step ${it.step_id} of ${train}`, 'do it by hand, then mark it done in the journal: the card leaves on the next read', { run: ['manual-step.mjs', `--train ${it.train} --done ${shq(it.step_id)}`], issue: Number(/^(\d+):/.exec(it.step_id)?.[1]) || null });
  const co = it.context?.train?.closeout ?? null;
  if (it.kind === 'closeout') return say(`close-out #${co} of ${train}`, 'clear the holds above on the close-out; once every box is ticked and no step is open, this closes it', { run: ['close-out-close.mjs', `--train ${it.train}`], issue: co });
  if (it.wait === 'go' || it.id.startsWith('go:')) return say(`the go boxes of ${train}`, `tick the go boxes on the train issue${it.upgrade ? `; before you do, the upgrade: ${it.upgrade}` : ''}`, { issue: it.train });
  if (it.wait === 'gate') return say(`the gate of ${train}`, "the gate's WAIT lifts by itself once its reason clears: nothing to run", { issue: it.train });
  if (it.wait === 'refused') return say(`the hand-back of car #${it.car}`, "a lane's command was refused: the conductor rules on it, or it is run by hand", { issue: it.car });
  if (it.wait === 'blocked') return say(`the hand-back of car #${it.car}`, "the car's lane stopped on a block: clear its cause, then the conductor restarts the lane", { issue: it.car });
  if (it.wait === 'release_go') return say(`the go of ${train}`, `${it.action}: the card leaves once a tick reads the fresh go, with no queue run`, { issue: it.train });
  if (it.wait === 'merge') return say(`the Authority of ${train}`, `${it.action}: the card leaves once a tick reads Authority given or the PR merged, with no queue run`, { issue: it.train });
  if (it.wait === 'question') return say(`the conductor's pane of ${train}`, "answer it in the conductor's pane (tw, or its tmux attach): the card leaves once a tick of the dispatcher reads the pane without it", { issue: it.train });
  if (it.kind === 'check') return say(`the ride check of ${train}`, 'fix what the rung names: the card leaves when the ride check, read again, passes it', { issue: it.train });
  if (it.kind === 'todo') return say(`the to-do list, section ${it.section}`, 'tick it in the to-do list');
  return say(`the snapshot's waits of ${train}`, 'close it where it is written', { issue: it.train });
}

const trainRef = (ix, t) => ({ n: t.train, version: t.version ?? null, name: t.short_name ?? '', state: t.state, tail: ix.tailOpen(t), closeout: t.closeout?.issue ?? null });
const tailParts = (tail, id) => (tail ? ['open', 'unread', 'done'].flatMap((part) => (tail[part] ?? []).map((s) => ({ id: s.step_id ?? null, part, kind: s.kind ?? null, md: s.what, me: s.step_id === id }))) : []);

/** A step id is `<issue>:<place>`: its issue is where it is written in full. */
function stepContext(ix, train, id, words) {
  const t = ix.trainOf.get(train);
  const at = /^(\d+):(.+)$/.exec(id ?? '');
  const issue = at ? Number(at[1]) : null;
  const tail = t?.manual ?? ix.depotOf.get(train)?.manual ?? null;
  const own = tailSteps(tail).find((s) => s.step_id === id) ?? null;
  return {
    where: issue ? { issue, place: at[2], is_closeout: !!t?.closeout?.issue && t.closeout.issue === issue } : null,
    short: /…$/.test(words ?? '') || String(words ?? '').length >= 195,
    blocks: own?.blocks ?? null,
    train: t ? trainRef(ix, t) : null,
    tail: tailParts(tail, id),
  };
}

/** Steps of a kind the close-out does not allow are one line per kind; `7.1` is the same step as `1216:7.1`. */
export function closeoutHolds(holds, shown) {
  const byKind = new Map();
  const other = [];
  for (const h of holds) {
    const open = OPEN_HOLD.exec(h);
    if (open && (shown.has(open[1]) || [...shown].some((id) => id.endsWith(`:${open[1]}`)))) continue;
    const kind = OUTSIDE.exec(h);
    if (kind) byKind.set(kind[2], [...(byKind.get(kind[2]) ?? []), kind[1]]);
    else other.push({ md: open ? `**${open[1]}** open` : h, details: [h] });
  }
  return [
    ...[...byKind].map(([k, ids]) => ({ md: `${ids.length} step${ids.length === 1 ? '' : 's'} of kind \`${k}\`, outside the allowed kinds (${ids.join(', ')})`, details: holds.filter((h) => ids.some((id) => h.startsWith(id + ' '))) })),
    ...other,
  ];
}

const TAIL_BEFORE = /(хвост|tail)[^\n]{0,40}$/i;
const TAIL_AFTER = /^[^\n]{0,40}(хвост|tail)/i;

/** An item that names a train's tail: "хвост" or "tail" within 40 characters of `#<train>` on one line. */
export function namesTail(md, n) {
  const mark = `#${n}`;
  for (let p = md.indexOf(mark); p >= 0; p = md.indexOf(mark, p + 1)) {
    const end = p + mark.length;
    if (/\w/.test(md[end] ?? '')) continue;
    const lineEnd = md.indexOf('\n', end);
    if (TAIL_BEFORE.test(md.slice(md.lastIndexOf('\n', p - 1) + 1, p)) || TAIL_AFTER.test(md.slice(end, lineEnd < 0 ? md.length : lineEnd))) return true;
  }
  return false;
}

const ref = (i) => ({ id: i.id, title: i.title, section: i.section });

/** A mention in an item ticked done is no proof the step was closed, so it lists nothing. */
function tailStep(s, c) {
  const id = s.step_id ?? null;
  if (id) c.shown.add(id);
  const words = /^\S+\s+"([\s\S]*)"$/.exec(s.what ?? '')?.[1] ?? s.what ?? '';
  const named = id ? c.items.filter((i) => i.md.includes(id)) : [];
  const listed = [...named.filter((i) => !i.done), ...c.ofTrain.filter((i) => !i.done && !named.includes(i))].map(ref);
  return { id, part: s.part, kind: s.kind ?? null, md: words, context: stepContext(c.ix, c.t.train, id, words), todo: listed, listed: listed.length > 0 };
}

function tailOf(t, ix, items) {
  const c = { ix, t, items, ofTrain: items.filter((i) => namesTail(i.md, t.train)), shown: new Set() };
  const steps = [...(t.manual?.open ?? []).map((s) => ({ ...s, part: 'open' })), ...(t.manual?.unread ?? []).map((s) => ({ ...s, part: 'unread' }))].map((s) => tailStep(s, c));
  return {
    n: t.train, version: t.version ?? ix.trainOf.get(t.train)?.version ?? null, name: t.short_name ?? '', icon: iconOf(t.kind),
    closeout: t.closeout?.issue ?? null, steps, holds: closeoutHolds(t.closeout?.holds ?? [], c.shown).map((h) => h.md),
  };
}

export function tailsView(raw, ix = indexOf(raw), todo = todoView(raw)) {
  if (!ix.depot) return { ok: false, error: raw?.calls?.depot?.error ?? 'not read', trains: [], steps: 0, unlisted: 0 };
  const items = (todo?.sections ?? []).flatMap((x) => x.items.map((i) => ({ id: i.id, title: i.title, done: i.done, md: i.md, section: x.label })));
  const trains = (ix.depot.trains ?? []).filter((t) => t.depot === 'open').sort(byVersion).map((t) => tailOf(t, ix, items));
  const all = trains.flatMap((t) => t.steps);
  return { ok: true, trains, steps: all.length, unlisted: all.filter((s) => !s.listed).length };
}
