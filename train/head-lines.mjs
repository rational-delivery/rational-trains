/** A note beside a box leaves the box where it is: a line dropped whole would read an unticked go as complete. */
export function visibleLines(body) {
  const out = [];
  let open = false;
  String(body ?? '')
    .split('\n')
    .forEach((raw, i) => {
      let rest = raw;
      let text = '';
      while (rest) {
        const at = rest.indexOf(open ? '-->' : '<!--');
        if (at < 0) {
          if (!open) text += rest;
          break;
        }
        if (!open) text += rest.slice(0, at);
        rest = rest.slice(at + (open ? 3 : 4));
        open = !open;
      }
      out.push([i, text.replace(/\r$/, ''), raw]);
    });
  return out;
}

// "**State:** ready" or "**State**: ready", at the start of a line.
export const head = (name) => new RegExp(`^(\\s*\\*\\*${name}(?::\\*\\*|\\*\\*\\s*:)[ \\t]*)(.*?)\\r?$`, 'i');

/** The first outside comments; null when there is none. */
export function headLine(body, name) {
  for (const [, line] of visibleLines(body)) {
    const m = line.match(head(name));
    if (m) return m[2].trim();
  }
  return null;
}

/** Null for none, or for the template's <…>. */
export function headWord(body, name) {
  return headLine(body, name)?.match(/^[a-z][\w-]*/i)?.[0].toLowerCase() ?? null;
}

/** As headLine, outside fenced (also in a list item) and indented code: a quoted example must switch nothing off. */
export function saidLine(body, name) {
  for (const [, line] of ownLines(body)) {
    const m = line.match(head(name));
    if (m) return m[2].trim();
  }
  return null;
}

/** A table quoted as an example is never rewritten, nor its rows' issues written to. */
export function ownLines(body) {
  const out = [];
  let fence = null;
  for (const entry of visibleLines(body)) {
    const line = entry[1];
    const open = line.match(/^( {0,3}(?:(?:[-*+]|\d{1,9}[.)]) +)?)(`{3,}|~{3,})/);
    if (fence) {
      // Closed at its own item's indent, no deeper than its content plus three: a fence quoted inside one does not close it.
      const close = line.match(/^( *)(?:(?:[-*+]|\d{1,9}[.)]) +)?(`{3,}|~{3,})/);
      if (close && close[1].length <= fence.indent + 3 && close[2][0] === fence.mark[0] && close[2].length >= fence.mark.length) fence = null;
      continue;
    }
    if (open) {
      // A bare fence's content starts at the margin; an item's at its marker's width ("10. " is four).
      fence = { mark: open[2], indent: /[-*+.)] +$/.test(open[1]) ? open[1].length : 0 };
      continue;
    }
    if (/^(?: {4}|\t)/.test(line)) continue;
    out.push(entry);
  }
  return out;
}

/** `text` is null while it is still the template's `<…>` placeholder. */
export function whatsNewRead(body) {
  const lines = String(body ?? '').replace(/<!--[\s\S]*?-->/g, '').split('\n');
  const at = lines.findIndex((l) => /^#{2,3}\s+What['’]s new\s*$/i.test(l.trim()));
  if (at < 0) return { found: false, text: null };
  const level = lines[at].trim().match(/^#+/)[0].length;
  // The next heading of its level or above: a run of at most `level` #s, then a space.
  const end = lines.findIndex((l, i) => i > at && (l.trim().match(/^(#+)\s/)?.[1].length ?? Infinity) <= level);
  const text = lines.slice(at + 1, end < 0 ? undefined : end).join('\n').trim();
  return { found: true, text: text && !/^<[^>]*>$/.test(text) ? text : null };
}

/** Null when it gives no reason. */
export function lanesWhy(body) {
  const lines = visibleLines(body).map(([, line]) => line);
  const at = lines.findIndex((line) => /^\s*[-*+]\s+\[[ xX]\]\s+\*\*Lanes\s*:\s*\d/i.test(line));
  if (at < 0) return null;
  const said = (line) => line?.replace(/\*\*|__/g, '').match(/\bWhy\s*:\s*(\S.*)$/i)?.[1].trim();
  const inBold = lines[at].match(/\*\*Lanes\s*:\s*\d+\s*[,;:.(—–-]?\s*([^*]*?)\s*\)?\*\*/i)?.[1];
  return inBold || said(lines[at]) || said(lines[at + 1]) || null;
}

/** A go box line's bold lead, else its text; a `**` inside a code span is no bold. @param {string} line */
export function boxName(line) {
  const text = line.replace(/^\s*[-*+]\s+(?:\*\*|__)?\[[ xX]\](?:\*\*|__)?/, '').replace(/`[^`]*`/g, (span) => span.replace(/\*\*|__/g, ''));
  return (text.match(/^\s*\*\*(.+?)\*\*/)?.[1] ?? text).replace(/\*\*|__/g, '').replace(/[\s.,:;]+$/, '').trim();
}

/** @typedef {{ owner: string, at: string, words: string, authority: boolean }} Chat */

/** #2302: the line a session writes in the go section on the owner's word in chat. */
const CHAT_LINE = /^Go given in chat by @?([A-Za-z0-9-]+) at (\S+?)(, Authority included)?: "(.*)"\s*$/;
const BOX_LINE = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/;
const plainText = (/** @type {string} */ text) => text.replace(/\*\*|__/g, '');
/** @param {string} line */
const tick = (line) => line.replace(/^(\s*[-*+]\s+(?:\*\*|__)?)\[ \]/, '$1[x]');
/** @param {string} line */
const untick = (line) => line.replace(/^(\s*[-*+]\s+(?:\*\*|__)?)\[[xX]\]/, '$1[ ]');

/** @param {Chat} c */
export const chatLine = (c) => `Go given in chat by ${c.owner} at ${c.at}${c.authority ? ', Authority included' : ''}: "${String(c.words).replace(/\s+/g, ' ').trim()}"`;

/** The go section's visible lines, as [index, text, raw]. @param {string} body */
function goSection(body) {
  const lines = visibleLines(body);
  const at = lines.findIndex(([, text]) => /^##\s+Before the start\b/i.test(text));
  if (at < 0) return null;
  const end = lines.findIndex(([, text], i) => i > at && /^##\s/.test(text));
  return { heading: lines[at][0], lines: lines.slice(at + 1, end < 0 ? undefined : end) };
}

/**
 * The go section's boxes as goBoxes reads them, Ambulance after Ambulance left out: each line's index, its tick, Authority's.
 * @param {{ lines: [number, string, string][] }} section
 */
const goBoxLines = (section) =>
  section.lines.flatMap(([i, text]) => {
    const m = BOX_LINE.exec(plainText(text));
    return m && !/^Ambulance after Ambulance\b/i.test(m[2].trim()) ? [{ i, ticked: m[1] !== ' ', authority: /^Authority\b/i.test(boxName(text)) }] : [];
  });

/** #2361: every chat line of the go section, in order. @param {string | null | undefined} body @returns {Chat[]} */
export const chatsOf = (body) =>
  (goSection(String(body ?? ''))?.lines ?? []).flatMap(([, text]) => {
    const m = CHAT_LINE.exec(text);
    return m ? [{ owner: m[1].toLowerCase(), at: m[2], words: m[4], authority: Boolean(m[3]) }] : [];
  });

/** #2302: the go section's last chat line; null for none. @param {string | null | undefined} body @returns {Chat | null} */
export const chatOf = (body) => chatsOf(body).at(-1) ?? null;

/**
 * #2302: the body with every go box ticked (Authority only where the words hand over the merges) and the chat line under
 * the section's heading, an older one replaced. @param {string} body @param {Chat} chat
 */
export function withChatGo(body, chat) {
  const section = goSection(body);
  if (!section) throw new Error('the train\'s body has no "## Before the start" section');
  const raw = body.split('\n');
  for (const b of goBoxLines(section)) if (!b.ticked && (chat.authority || !b.authority)) raw[b.i] = tick(raw[b.i]);
  const old = new Set(section.lines.filter(([, text]) => CHAT_LINE.test(text)).map(([i]) => i));
  const kept = raw.filter((_, i) => !old.has(i));
  kept.splice(section.heading + 1, 0, '', chatLine(chat));
  return kept.join('\n');
}

/**
 * #2302: a go already complete, with one box unticked, so the chat go's own edit approves the plan anew; null where the go
 * is not complete. @param {string} body
 */
export function goAgain(body) {
  const section = goSection(body);
  const boxes = section ? goBoxLines(section).filter((b) => !b.authority) : [];
  if (!boxes.length || boxes.some((b) => !b.ticked)) return null;
  const raw = body.split('\n');
  raw[boxes[0].i] = untick(raw[boxes[0].i]);
  return raw.join('\n');
}

/** A train's body now, for the edit that records a chat go. @param {number} train @param {{ gh: (args: string[]) => string, repo: string }} o */
export const trainBodyNow = (train, { gh, repo }) => gh(['issue', 'view', String(train), '--repo', repo, '--json', 'body', '--jq', '.body']).replace(/\n$/, '');
