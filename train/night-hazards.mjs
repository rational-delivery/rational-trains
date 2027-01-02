// @ts-check
import { portsAt } from '../lib/code-host/hosts.mjs';
import { HOSTS } from '../lib/code-host/remotes.mjs';
import { ownLogin } from '../lib/code-host/words.mjs';
import { findSecrets } from './brief-check.mjs';
import { hostHere } from './gh-bounded.mjs';

/** @typedef {{ level: 'error' | 'warn', text: string }} Hazard */

/** A car must never carry them: a lane would read them as the train's. */
export const TRAIN_LINES = Object.freeze(['State', 'Version', 'Kind', 'Weekly window', 'Developer model', 'Conductor model']);

export const INFRA = Object.freeze(
  /** @type {[string, RegExp][]} */ ([
    ['`deploy.sh`', /\bdeploy\.sh\b/],
    ['`setup.sh`', /\bsetup\.sh\b/],
    ['a `gcloud` write', /\bgcloud\s+(?:[\w.-]+\s+){0,4}(?:create|delete|update|deploy|patch|import|replace|enable|disable|set-iam-policy|add-iam-policy-binding|remove-iam-policy-binding)\b/],
    ['a `bq` write', /\bbq\s+(?:--?[\w=.-]+\s+)*(?:mk|rm|load|insert|update|cp|truncate|undelete)\b|\bbq\s+query\b[^\n]*\b(?:INSERT|UPDATE|DELETE|MERGE|CREATE|DROP|ALTER|TRUNCATE)\b/i],
    ['an IAM grant', /\b(?:add-iam-policy-binding|set-iam-policy)\b|\bIAM\s+(?:role\s+)?grants?\b|\bgrant(?:s|ed|ing)?\b[^\n.]{0,60}\broles\/[\w.]+/i],
    ['a migration apply', /\bsupabase\s+db\s+push\b|\bmigration\s+repair\b|\bapply_migration\b|\bapply(?:ing|ies)?\s+(?:the\s+|a\s+|its\s+|this\s+)?migrations?\b/i],
    ['a deploy', /\b(?:supabase\s+functions|wrangler(?:\s+pages)?|gcloud\s+(?:run|functions)|firebase)\s+deploy\b/],
  ]),
);

const PROHIBITION = /\b(?:never|do not|don't|must not|may not)\s+(?:\w+\s+){0,2}?(?:run|runs|apply|applies|deploy|deploys|execute|grant|touch)\b/i;
const ORIGINS = Object.values(HOSTS).map((h) => h.origin.replaceAll('.', '\\.')).join('|');
// nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp -- built from HOSTS, the hosts this release knows
const CLOSING = new RegExp(`\\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\\b:?\\s+(?:[\\w.-]+/[\\w.-]+#\\d+|#\\d+|(?:${ORIGINS})[\\w.-]+/[\\w.-]+/issues/\\d+)`, 'gi');
const MENTION = /(?<![\w`@/.+-])@([A-Za-z\d](?:[A-Za-z\d]|-(?=[A-Za-z\d])){0,38}(?:\[bot\])?)(?![\w@])/g;
// nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp -- built from TRAIN_LINES, literals above
const TRAIN_LINE = new RegExp(`^\\s*\\*\\*(${TRAIN_LINES.join('|')})(?::\\*\\*|\\*\\*\\s*:)`, 'i');
const BOX = /^\s*[-*+]\s+\[[ xX]\]\s+/;
const LANES_BOX = /^\s*[-*+]\s+\[[ xX]\]\s+\*\*Lanes\s*:/i;
const GO_SECTION = /^##\s+Before the start\b/i;
const BLOCKS = /^\s*\*\*Blocks(?::\*\*|\*\*\s*:)/i;
const FENCE = /^( {0,3}(?:(?:[-*+]|\d+[.)])\s+)?)(`{3,}|~{3,})/;
const CLOSE = /^( *)(?:(?:[-*+]|\d{1,9}[.)]) +)?(`{3,}|~{3,})([^\n]*)/;
const SPAN_OR_COMMENT = /(`+)(?!`)[^\n]*?[^`\n]\1(?!`)|<!--/g;
const INDENTED_CODE = /^(?: {4}|\t)(?!\s*(?:[-*+]|\d{1,9}[.)])\s)/;

const blank = (s) => s.replace(/[^\n]/g, ' ');

function fenceOf(line) {
  const m = line.match(FENCE);
  return m && { mark: m[2], indent: /[-*+.)]\s+$/.test(m[1]) ? m[1].length : 0 };
}

/** At most three spaces past the content's indent, so a list item's fence closes at the item's indent. */
function closes(fence, line) {
  const m = line.match(CLOSE);
  return !!m && m[1].length <= fence.indent + 3 && m[2][0] === fence.mark[0] && m[2].length >= fence.mark.length && !m[3].trim();
}

/** The one place the comment exception lives; `<!--` in code is text, an unclosed comment hides the rest. */
export function withoutComments(text) {
  let fence = null;
  let open = false;
  return String(text ?? '')
    .split('\n')
    .map((line) => {
      let head = '';
      if (open) {
        const end = line.indexOf('-->');
        if (end < 0) return blank(line);
        [head, line, open] = [blank(line.slice(0, end + 3)), line.slice(end + 3), false];
      } else if (fence) {
        if (closes(fence, line)) fence = null;
        return line;
      } else if ((fence = fenceOf(line)) || INDENTED_CODE.test(line)) return line;
      for (let m; (m = SPAN_OR_COMMENT.exec(line)); ) {
        if (m[0] !== '<!--') continue;
        const end = line.indexOf('-->', m.index + 4);
        if (end < 0) {
          SPAN_OR_COMMENT.lastIndex = 0;
          open = true;
          return head + line.slice(0, m.index) + blank(line.slice(m.index));
        }
        line = line.slice(0, m.index) + blank(line.slice(m.index, end + 3)) + line.slice(end + 3);
      }
      return head + line;
    })
    .join('\n');
}

/** An unclosed fence hides the rest. */
export function withoutCode(text) {
  let fence = null;
  const lines = text.split('\n').map((line) => {
    if (fence) {
      if (closes(fence, line)) fence = null;
      return blank(line);
    }
    if ((fence = fenceOf(line))) return blank(line);
    return INDENTED_CODE.test(line) ? blank(line) : line;
  });
  return lines.join('\n').replace(/(`+)(?!`)[^\n]*?[^`\n]\1(?!`)/g, blank);
}

/**
 * The factory's own account among them, which the host lists with no repository (#2963). Null when they cannot be read.
 * @param {import('../lib/code-host/hosts.mjs').Runner | undefined} gh @param {string} repo owner/name @param {Pick<import('../lib/code-host/port.mjs').CodeHost, 'collaborators'>} [codeHost] @param {string | null} [own]
 */
export function collaboratorsOf(gh, repo, codeHost = portsAt(hostHere(), repo, { gh }).codeHost, own = ownLogin()) {
  const read = codeHost.collaborators();
  return read.ok && read.value.length ? [...read.value, ...(own ? [own] : [])] : null;
}

const lineOf = (text, index) => text.slice(0, index).split('\n').length;

/**
 * Secrets are checked inside HTML comments too; `collaborators` null when they could not be read.
 * @param {string} body
 * @param {{ kind: 'car' | 'train', collaborators?: string[] | null }} o
 * @returns {Hazard[]}
 */
export function scan(body, { kind, collaborators = null }) {
  if (kind !== 'car' && kind !== 'train') throw new Error(`night-hazards: kind is car or train, not ${kind}`);
  /** @type {Hazard[]} */
  const out = [];
  const visible = withoutComments(body);
  const prose = withoutCode(visible);
  for (const m of prose.matchAll(CLOSING)) out.push({ level: 'error', text: `line ${lineOf(prose, m.index)}: a closing keyword, "${m[0].replace(/\s+/g, ' ')}": copied into a PR or a commit, the merge closes that issue (write "Refs #N")` });
  for (const s of findSecrets(String(body ?? ''))) out.push({ level: 'error', text: `${s.line ? `line ${s.line}: ` : ''}a secret (${s.shape}): name the credential or where it lives, never its value` });
  const known = collaborators && new Set(collaborators.map((l) => l.toLowerCase()));
  const strangers = new Map();
  for (const m of prose.matchAll(MENTION)) if (!known?.has(m[1].toLowerCase()) && !strangers.has(m[1].toLowerCase())) strangers.set(m[1].toLowerCase(), { login: m[1], line: lineOf(prose, m.index) });
  for (const { login, line } of strangers.values()) {
    if (known) out.push({ level: 'error', text: `line ${line}: a bare \`@${login}\`, not a collaborator: GitHub notifies whoever owns the name (put it in backticks, or drop the @)` });
    else out.push({ level: 'warn', text: `line ${line}: a bare \`@${login}\`, not checked: the collaborators could not be read` });
  }
  if (kind === 'train') return out;
  let inGo = false;
  prose.split('\n').forEach((line, i) => {
    if (/^##\s/.test(line)) inGo = GO_SECTION.test(line);
    const head = line.match(TRAIN_LINE);
    if (head) out.push({ level: 'error', text: `line ${i + 1}: the train's own **${head[1]}:** line, in a car: the tools read it as the train's (put it in an HTML comment, or reword it)` });
    else if (LANES_BOX.test(line) || (inGo && BOX.test(line))) out.push({ level: 'error', text: `line ${i + 1}: a go box (a \`Lanes:\` box, or a box under \`## Before the start\`), in a car: the tools read it as the train's go` });
    else if (BLOCKS.test(line)) out.push({ level: 'warn', text: `line ${i + 1}: **Blocks:**, which holds the next train: right for a manual tail, for a person to confirm` });
  });
  const flat = visible.replace(/\*\*|__/g, '');
  const named = INFRA.filter(([, re]) => re.test(flat)).map(([name]) => name);
  if (named.length && !PROHIBITION.test(flat)) out.push({ level: 'warn', text: `it names ${named.join(', ')} and says nowhere that its developer never runs it: at night that is a permission prompt or a refusal, and the car stops (add a "Never run …" line)` });
  return out;
}
