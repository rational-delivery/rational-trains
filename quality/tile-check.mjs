//   node rational-trains/quality/tile-check.mjs --tiles <the saved export> [--root <a checkout>]
// Exit 0: every event has a tile and every tile an event; 1: it found something; 2: it could not run.
// No key and no request: the tiles are a hand-copied file, so every row carries PostHog's MD5 and the row count.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { isMain } from '../lib/main.mjs';
import { ConfigError } from '../lib/settings.mjs';
import { NONE, placeOf, productFact, REPO_ROOT } from '../lib/product.mjs';

const ROOT = REPO_ROOT;

export const OLD_ANALYTICS_SOURCE = 'apps/app/src';

/**
 * @param {(key: string) => string | null} [fact]
 * @returns {string | null}
 */
export function analyticsSource(fact = productFact) {
  const value = fact('analyticsSource');
  if (value == null) return OLD_ANALYTICS_SOURCE;
  return value === NONE ? null : value;
}

export const OLD_ANALYTICS_LANDING = 'apps/marketing/src';

/**
 * @param {(key: string) => string | null} [fact]
 */
export const analyticsLanding = (fact) => placeOf('analyticsLanding', OLD_ANALYTICS_LANDING, fact);

export const OLD_SENT_ELSEWHERE = Object.freeze({
  'survey sent': 'functions/api/notify.js: the landing page\'s notify form, one answer of the "Early access" survey, sent by the Pages Function after Turnstile',
  ai_tool_called: 'apps/mcp/src/observe/posthog.js: one per tool call an AI app makes, sent by the MCP Worker after the answer',
});

/**
 * Throws a ConfigError for a file that is not one JSON object of event names to words.
 * @param {{ root?: string, fact?: (key: string) => string | null }} [options]
 * @returns {Readonly<Record<string, string>>}
 */
export function sentElsewhere({ root = ROOT, fact = productFact } = {}) {
  const file = placeOf('analyticsElsewhere', '', fact);
  if (file === '') return OLD_SENT_ELSEWHERE;
  if (file == null) return Object.freeze({});
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
  } catch (error) {
    throw new ConfigError(`RT_ANALYTICS_ELSEWHERE names ${file}, which cannot be read as JSON (${error.code ?? error.message})`);
  }
  const ok = parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Object.entries(parsed).every(([k, v]) => k.trim() && typeof v === 'string' && v.trim());
  if (!ok) throw new ConfigError(`RT_ANALYTICS_ELSEWHERE names ${file}, which is not one JSON object whose every value says, in words, what sends the event named by its key`);
  return Object.freeze({ ...parsed });
}

// A PostHog event not here is either never sent in this configuration (below) or new: add it with what sends it.
export const POSTHOG_SENDS = {
  $pageview: 'the landing page: the SDK; the app: trackPageview, with the path masked',
  $pageleave: 'capture_pageleave',
  $web_vitals: 'the project setting (autocapture_web_vitals_opt_in)',
  $exception: 'capture_exceptions (uncaught) and captureProblem (a red problem a reader was shown)',
  $dead_click: 'capture_dead_clicks',
  $dead_swipe: 'capture_dead_clicks: posthog-js turns dead swipes on with dead clicks',
  $identify: 'identifyReader',
  $set: 'setPersonProperties (account_kind, the acquisition write)',
};

// A tile on one of these can never show anything, and fails.
export const POSTHOG_NEVER_HERE = {
  $autocapture: 'autocapture is off, by rule (analytics.md, "Autocapture stays off")',
  $rageclick:
    'posthog-js sends it only inside autocapture, which is off: a rage click stays a heatmap point. The day autocapture goes on, move it to POSTHOG_SENDS and put it back on "Taps that went nowhere"',
  $screen: "a mobile SDK's event: the tile check reads a web app's posthog-js events",
};

// A tile here is no event's tile: the house rule means a dashboard somebody reads numbers from.
export const NOT_A_HOME = {
  1011875: 'the team view: copies with the internal-accounts filter off',
  980671: 'dev & preview: instrumentation checks on preview and local traffic',
};
export const TEAM_VIEW = 1011875;
const TEAM_VIEW_SUFFIX = ' · team view';

// Each entry an argument with its reason, not a mute; one for an event with a tile, or no longer sent, fails.
export const TILE_LESS = {};

const md5 = (text) => crypto.createHash('md5').update(text, 'utf8').digest('hex');

// A `tile|md5` header, then `<a JSON object>|<the MD5 of its text>` a line, each object holding `n`, the row count.
export function parseExport(text) {
  const tiles = [];
  const problems = [];
  const lines = String(text).split(/\r?\n/);
  lines.forEach((raw, index) => {
    const line = raw.trim();
    if (!line || line === 'tile|md5') return;
    const where = `line ${index + 1}`;
    const match = /^(\{.*\})\|([0-9a-f]{32})$/.exec(line);
    if (!match) {
      problems.push(`${where} is not a row of the export (a JSON object, a "|" and its 32-character MD5)`);
      return;
    }
    const [, body, sum] = match;
    if (md5(body) !== sum) {
      problems.push(`${where} does not match its MD5: the row was changed or cut while it was copied`);
      return;
    }
    let row;
    try {
      row = JSON.parse(body);
    } catch (error) {
      problems.push(`${where} is not JSON (${error.message})`);
      return;
    }
    const shaped =
      Number.isInteger(row.n) && Number.isInteger(row.id) && typeof row.short_id === 'string' && typeof row.name === 'string' &&
      Array.isArray(row.dashboards) && row.dashboards.every((d) => typeof d === 'string') && row.query && typeof row.query === 'object';
    if (!shaped) {
      problems.push(`${where} is not a tile row (n, id, short_id, name, dashboards, query)`);
      return;
    }
    tiles.push(row);
  });
  if (!problems.length) {
    const counts = [...new Set(tiles.map((t) => t.n))];
    if (!tiles.length) problems.push('the export holds no row');
    else if (counts.length > 1) problems.push(`the rows disagree about how many there are (${counts.join(', ')}): two exports were mixed`);
    else if (counts[0] !== tiles.length) problems.push(`the export has ${counts[0]} rows and the file holds ${tiles.length}: some were not copied`);
    const seen = new Set();
    for (const tile of tiles) {
      if (seen.has(tile.id)) problems.push(`"${tile.name}" (${tile.short_id}) is in the file twice`);
      seen.add(tile.id);
    }
  }
  return { tiles, problems };
}

export function parseDashboard(text) {
  const match = /^(\d+) (.*)$/.exec(text);
  return match ? { id: Number(match[1]), name: match[2] } : { id: null, name: text };
}

const EVENT_SERIES_KINDS = new Set(['TrendsQuery', 'FunnelsQuery', 'RetentionQuery', 'StickinessQuery', 'LifecycleQuery']);
const PASSIVE_KINDS = new Set(['InsightVizNode', 'DataVisualizationNode', 'DataTableNode', 'GroupNode']);

export function sqlEvents(sql) {
  const events = new Set();
  const text = String(sql ?? '');
  for (const match of text.matchAll(/\bevent\s*(?:=|==|!=|<>)\s*'([^']*)'/gi)) events.add(match[1]);
  for (const match of text.matchAll(/\bevent\s+(?:NOT\s+)?IN\s*\(([^)]*)\)/gi)) {
    for (const item of match[1].matchAll(/'([^']*)'/g)) events.add(item[1]);
  }
  return events;
}

const countsAction = (node) => `it counts an action (${node.name ?? node.id}), and the check does not know which events an action matches`;

const oneEvent = (node, out) => {
  if (typeof node.event === 'string' && node.event) out.events.add(node.event);
  else out.all = true;
};

const everyEvent = (_node, out) => {
  out.all = true;
};

const KIND_READERS = new Map([
  ['EventsNode', oneEvent],
  ['EventsQuery', oneEvent],
  ['ActionsNode', (node, out) => out.unreadable.push(countsAction(node))],
  [
    'HogQLQuery',
    (node, out) => {
      out.sql = true;
      const found = sqlEvents(node.query);
      if (found.size) found.forEach((event) => out.events.add(event));
      else out.all = true;
    },
  ],
  ['PathsQuery', everyEvent],
  ['PathsV2Query', everyEvent],
]);

function readKind(kind, node, out) {
  const reader = KIND_READERS.get(kind);
  if (reader) reader(node, out);
  else if (!EVENT_SERIES_KINDS.has(kind) && !PASSIVE_KINDS.has(kind)) out.unreadable.push(`a query of a kind the check does not know (${kind})`);
}

// A retention's two entities, and a funnel exclusion written the old way.
function readEntity(node, out) {
  if (node.type === 'events' && typeof node.id === 'string' && node.id) out.events.add(node.id);
  if (node.type === 'actions' && node.id != null) out.unreadable.push(countsAction(node));
}

export function tileEvents(query) {
  const out = { events: new Set(), all: false, sql: false, unreadable: [] };
  const visit = (node) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== 'object') return undefined;
    const kind = typeof node.kind === 'string' ? node.kind : null;
    if (kind) readKind(kind, node, out);
    else readEntity(node, out);
    for (const [key, value] of Object.entries(node)) {
      // A HogQL query's text is read above; nothing inside a string is a node.
      if (key !== 'query' || typeof value === 'object') visit(value);
    }
    return undefined;
  };
  if (!query || typeof query !== 'object' || !query.kind) out.unreadable.push('it has no query');
  else visit(query);
  return out;
}

const parsers = new Map();
/**
 * Resolved from the source folder, so it is the package's that holds the folder, never one named here.
 * @param {string | null} source  the folder, relative to this checkout
 */
function loadParser(source) {
  if (source == null) {
    /** @type {Error & { cannotRun?: boolean }} */
    const error = new Error('RT_ANALYTICS_SOURCE is none: the product has no analytics source to parse');
    error.cannotRun = true;
    throw error;
  }
  if (parsers.has(source)) return parsers.get(source);
  let parser;
  try {
    // A file name inside the folder (it need not exist): the lookup starts at the folder's own node_modules.
    parser = createRequire(path.join(ROOT, source, 'package.json'))('@babel/parser');
  } catch {
    /** @type {Error & { cannotRun?: boolean }} */
    const error = new Error(`@babel/parser is not installed for ${source} (the package that holds it): run \`pnpm install\` in this worktree first`);
    error.cannotRun = true;
    throw error;
  }
  parsers.set(source, parser);
  return parser;
}

const SKIP_FIELDS = new Set(['loc', 'start', 'end', 'extra', 'leadingComments', 'trailingComments', 'innerComments', 'comments', 'tokens', 'errors']);
const ANALYTICS_MODULE = /(^|\/)analytics(\.m?[jt]sx?)?$/;
const lineOf = (node) => node?.loc?.start?.line ?? '?';
// Not jsx for a .ts: there `<T>x` is a type assertion, which the jsx plugin would misread as an element.
const APP_SOURCE = /\.(js|jsx|mjs|ts|tsx|mts)$/;
const pluginsFor = (file) => (/\.tsx$/.test(file) ? ['jsx', 'typescript'] : /\.m?ts$/.test(file) ? ['typescript'] : ['jsx']);

function staticString(node) {
  if (!node) return null;
  if (node.type === 'StringLiteral') return node.value;
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0 && node.quasis.length === 1) return node.quasis[0].value.cooked;
  return null;
}

const isCall = (node) => Boolean(node) && (node.type === 'CallExpression' || node.type === 'OptionalCallExpression');
const isMember = (node) => node && (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression');
// `x.name` and `x['name']`: the second is the same member, written to be missed.
const memberNamed = (node, name) =>
  isMember(node) && ((!node.computed && node.property.type === 'Identifier' && node.property.name === name) || (node.computed && node.property.type === 'StringLiteral' && node.property.value === name));
const nameOf = (node) => (node?.type === 'Identifier' ? node.name : node?.type === 'StringLiteral' ? node.value : null);

// `isAnalytics`: utils/analytics.js itself, the one file that may talk to the SDK.
export function readAppSource(code, file, { isAnalytics = false, source = analyticsSource() } = {}) {
  const events = [];
  const problems = [];
  const at = (node) => `${file}:${lineOf(node)}`;
  let ast;
  try {
    ast = loadParser(source).parse(code, { sourceType: 'module', plugins: pluginsFor(file), errorRecovery: true });
  } catch (error) {
    if (error.cannotRun) throw error;
    return { events, problems: [`${file}: could not be parsed (${error.message}), so the check cannot tell what it sends`] };
  }
  if (ast.errors?.length) problems.push(`${file}: parsed only with errors (${ast.errors[0].message}), so the check may have missed a call`);

  const each = (node, fn) => {
    for (const [field, value] of Object.entries(node)) {
      if (SKIP_FIELDS.has(field)) continue;
      if (Array.isArray(value)) value.forEach((child) => child && typeof child.type === 'string' && fn(child, node, field));
      else if (value && typeof value === 'object' && typeof value.type === 'string') fn(value, node, field);
    }
  };

  let holdsTrack = isAnalytics;
  const namespaces = new Set();
  const first = (node) => {
    if (takesTrack(node, namespaces)) holdsTrack = true;
    each(node, first);
  };
  first(ast.program);

  // Inside analytics.js, track's own call hands its first parameter to the SDK: the definition, not an event.
  const reading = { at, events, problems, isAnalytics, namespaces, trackParams: [] };

  const visit = (node, parent, field) => {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'ImportDeclaration') return void renamedImports(node, reading);
    if (node.type === 'ExportSpecifier' && nameOf(node.local) === 'track' && nameOf(node.exported) !== 'track') {
      return void problems.push(`${at(node)}: track is exported as "${nameOf(node.exported)}": the check reads calls to track() by that name`);
    }
    if (node.type === 'ObjectPattern') renamedInPattern(node, reading);
    const pushedParam = enteredTrack(node, parent, reading);
    if (isCall(node)) readCall(node, reading);
    if (node.type === 'Identifier' && node.name === 'track' && holdsTrack && !namesTrack(parent, field)) {
      problems.push(`${at(node)}: track is passed on as a value: the check reads calls to track(), so call it where the event is sent`);
    }
    if (node.type === 'Identifier' && namespaces.has(node.name) && !namespaceUse(parent, field)) {
      problems.push(`${at(node)}: the analytics module is used as a value ("${node.name}"): the check cannot follow track() through it`);
    }
    if (takenOffModule(node, parent, field, namespaces)) problems.push(`${at(node)}: track is taken off the analytics module without being called: the check cannot follow it`);
    if (node.type === 'ObjectPattern') node.properties.forEach((prop) => prop.type === 'ObjectProperty' && (prop.inPattern = true));
    each(node, visit);
    if (pushedParam) reading.trackParams.pop();
  };
  visit(ast.program, null, null);
  return { events, problems };
}

/** @param {Set<string>} namespaces  gains the analytics module's own names @returns {boolean} */
function takesTrack(node, namespaces) {
  let takes = false;
  if (node.type === 'ImportDeclaration') {
    for (const spec of node.specifiers) {
      if (spec.type === 'ImportSpecifier' && nameOf(spec.imported) === 'track') takes = true;
      if (spec.type !== 'ImportSpecifier' && ANALYTICS_MODULE.test(node.source.value)) namespaces.add(spec.local.name);
    }
  }
  if (node.type === 'ObjectPattern' && node.properties.some((prop) => prop.type === 'ObjectProperty' && !prop.computed && nameOf(prop.key) === 'track')) takes = true;
  return takes;
}

function renamedImports(node, { at, problems }) {
  for (const spec of node.specifiers) {
    if (spec.type === 'ImportSpecifier' && nameOf(spec.imported) === 'track' && spec.local.name !== 'track') {
      problems.push(`${at(spec)}: track is imported as "${spec.local.name}": the check reads calls to track() by that name, so call it track`);
    }
  }
}

function renamedInPattern(node, { at, problems }) {
  for (const prop of node.properties) {
    if (prop.type !== 'ObjectProperty' || prop.computed || nameOf(prop.key) !== 'track') continue;
    const target = prop.value.type === 'AssignmentPattern' ? prop.value.left : prop.value;
    if (nameOf(target) !== 'track') problems.push(`${at(prop)}: track is taken out under another name: the check reads calls to track() by that name`);
  }
}

const FUNCTION_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);

/** @returns {boolean} whether track's own definition pushed its first parameter */
function enteredTrack(node, parent, { isAnalytics, trackParams }) {
  if (!isAnalytics || !FUNCTION_TYPES.has(node.type)) return false;
  const named = node.id?.name ?? (parent?.type === 'VariableDeclarator' ? parent.id?.name : null);
  if (named !== 'track') return false;
  trackParams.push(nameOf(node.params[0]));
  return true;
}

function readCall(node, reading) {
  const callee = node.callee;
  if ((callee.type === 'Identifier' && callee.name === 'track') || memberNamed(callee, 'track')) trackCall(node, reading);
  else if (memberNamed(callee, 'capture') || memberNamed(callee, 'captureException')) captureCall(node, reading);
}

function trackCall(node, { at, events, problems }) {
  const first0 = node.arguments[0];
  const name = staticString(first0);
  if (name) events.push({ name, where: at(node) });
  else problems.push(`${at(node)}: track() is called with a name that is not a string written there (${first0 ? first0.type : 'no argument'}): the check cannot tell which event it sends`);
}

function captureCall(node, { at, events, problems, isAnalytics, trackParams }) {
  const method = nameOf(node.callee.property);
  if (!isAnalytics) return void problems.push(`${at(node)}: .${method}() outside utils/analytics.js: the app sends an event only through track(), or the check cannot see it`);
  if (method === 'captureException') return void events.push({ name: '$exception', where: at(node) });
  const first0 = node.arguments[0];
  const name = staticString(first0);
  const own = first0?.type === 'Identifier' && trackParams.length && first0.name === trackParams[trackParams.length - 1];
  if (name) events.push({ name, where: at(node) });
  else if (!own) problems.push(`${at(node)}: .capture() is called with a name that is not a string written there: the check cannot tell which event it sends`);
}

const declaresTrack = (parent, field) =>
  ((parent?.type === 'FunctionDeclaration' || parent?.type === 'FunctionExpression') && field === 'id') ||
  (parent?.type === 'VariableDeclarator' && field === 'id') ||
  (parent?.type === 'AssignmentPattern' && field === 'left') ||
  parent?.type === 'ImportSpecifier' ||
  parent?.type === 'ExportSpecifier';

const keysTrack = (parent, field) =>
  (parent?.type === 'ObjectProperty' || parent?.type === 'ObjectMethod' || parent?.type === 'ClassProperty' || parent?.type === 'ClassMethod') && field === 'key' && !parent.computed;

function namesTrack(parent, field) {
  const callee = (isCall(parent) && field === 'callee') || (memberNamed(parent, 'track') && field === 'property');
  const pattern = parent?.type === 'ObjectProperty' && field === 'value' && parent.inPattern;
  return Boolean(callee || declaresTrack(parent, field) || keysTrack(parent, field) || pattern);
}

const namespaceUse = (parent, field) =>
  (isMember(parent) && field === 'object' && !parent.computed) || parent?.type === 'ImportDefaultSpecifier' || parent?.type === 'ImportNamespaceSpecifier';

const takenOffModule = (node, parent, field, namespaces) =>
  isMember(node) && !(isCall(parent) && field === 'callee') && memberNamed(node, 'track') && node.object.type === 'Identifier' && namespaces.has(node.object.name);

// Only a comment that starts its line is blanked: mid-line, a comment opener can sit inside a regex or a URL, and
// with no Astro parser it errs towards reading too much, never too little. Line breaks stay.
export function withoutComments(text) {
  let out = '';
  let i = 0;
  // `i` is always the first character of a line here.
  while (i < text.length) {
    const line = blankedLine(text, i);
    out += line.text;
    if (line.unclosedAt != null) return { text: out, unclosedAt: line.unclosedAt };
    i = line.next;
    if (i < text.length) {
      out += '\n';
      i += 1;
    }
  }
  return { text: out, unclosedAt: null };
}

/** @returns {{ text: string, next: number, unclosedAt?: number }} */
function blankedLine(text, i) {
  const newline = text.indexOf('\n', i);
  const end = newline === -1 ? text.length : newline;
  const line = text.slice(i, end);
  const start = i + (line.length - line.trimStart().length);
  if (text.startsWith('//', start)) return { text: ' '.repeat(end - i), next: end };
  const close = text.startsWith('/*', start) ? '*/' : text.startsWith('<!--', start) ? '-->' : null;
  if (!close) return { text: line, next: end };
  const stop = text.indexOf(close, start + 2);
  if (stop === -1) return { text: text.slice(i), next: text.length, unclosedAt: text.slice(0, start).split('\n').length };
  const after = stop + close.length;
  const lineEnd = text.indexOf('\n', after);
  const next = lineEnd === -1 ? text.length : lineEnd;
  // What follows the closer on its line is code again.
  return { text: text.slice(i, after).replace(/[^\n]/g, ' ') + text.slice(after, next), next };
}

// Astro, which the app's parser does not read: the text is enough for `.capture(` once its comments are out.
export function readMarketingSource(source, file) {
  const events = [];
  const problems = [];
  const { text, unclosedAt } = withoutComments(source);
  if (unclosedAt) problems.push(`${file}:${unclosedAt}: a comment opens here and never closes, so the check read what follows it as code`);
  for (const match of text.matchAll(/\.(capture|captureException)\s*\(\s*([^\n]{0,120})/g)) {
    const where = `${file}:${text.slice(0, match.index).split('\n').length}`;
    if (match[1] === 'captureException') {
      events.push({ name: '$exception', where });
      continue;
    }
    const name = /^(['"`])([^'"`\\$\n]+)\1\s*[,)]/.exec(match[2]);
    if (name) events.push({ name: name[2], where });
    else problems.push(`${where}: .capture() is called with a name that is not a string written there: the check cannot tell which event it sends`);
  }
  return { events, problems };
}

const isFolder = (dir) => fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() === true;

function filesUnder(dir, extensions) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return ['test', '__tests__', 'node_modules'].includes(entry.name) ? [] : filesUnder(full, extensions);
    if (/\.test\.[a-z]+$/.test(entry.name)) return [];
    return extensions.test(entry.name) ? [full] : [];
  });
}

export function appEvents({ root = ROOT, source = analyticsSource(), landing = analyticsLanding() } = {}) {
  if (source == null) throw new Error('RT_ANALYTICS_SOURCE is none: the product sends no analytics events, so there is nothing to read');
  const sent = new Map();
  const problems = [];
  const add = (found) => {
    for (const { name, where } of found.events) sent.set(name, [...(sent.get(name) ?? []), where]);
    problems.push(...found.problems);
  };
  const appSrc = path.join(root, source);
  for (const file of filesUnder(appSrc, APP_SOURCE)) {
    const relative = path.relative(root, file);
    add(readAppSource(fs.readFileSync(file, 'utf8'), relative, { isAnalytics: /^analytics\.(js|ts)$/.test(path.basename(relative)) && path.dirname(relative) === path.join(source, 'utils'), source }));
  }
  // A missing landing folder is a source problem: read as empty, a misspelt RT_ANALYTICS_LANDING would pass.
  const landingThere = landing != null && isFolder(path.join(root, landing));
  for (const file of landingThere ? filesUnder(path.join(root, landing), /\.(astro|js|mjs|ts|jsx|tsx)$/) : []) {
    add(readMarketingSource(fs.readFileSync(file, 'utf8'), path.relative(root, file)));
  }
  if (!fs.existsSync(appSrc)) problems.push(`${path.relative(root, appSrc) || appSrc}: the app's source is not there`);
  if (landing != null && !landingThere) {
    problems.push(`${landing}: the landing page's source is not there: RT_ANALYTICS_LANDING in rational-trains.product.conf names it (unset: ${OLD_ANALYTICS_LANDING}); none if the product has no landing page`);
  }
  return { sent, problems };
}

export function check({ tiles, sent, sourceProblems = [], tileLess = TILE_LESS, elsewhere = sentElsewhere() }) {
  const known = new Set([...sent.keys(), ...Object.keys(POSTHOG_SENDS), ...Object.keys(elsewhere)]);
  const seen = { failures: [], notes: [], homes: new Map(), rows: [], teamCopies: new Set(), onDashboards: 0, placements: 0 };
  const { failures, notes } = seen;

  for (const problem of sourceProblems) failures.push({ kind: 'source', text: problem });
  for (const tile of tiles) readTile(tile, known, seen);
  const coverage = coverageOf(sent, seen.homes, tileLess, failures);
  for (const event of Object.keys(tileLess)) {
    if (!sent.has(event)) failures.push({ kind: 'allowance', text: `${event} is in TILE_LESS and the app no longer sends it: take the entry out` });
  }
  // Not a failure: a real-readers tile with no team-view copy shows nothing while every account is internal.
  if (seen.teamCopies.size) notes.push(...teamViewNotes(seen.rows, seen.teamCopies));

  return { ok: failures.length === 0, failures, notes, coverage, counts: { insights: tiles.length, onDashboards: seen.onDashboards, placements: seen.placements, events: sent.size } };
}

function readTile(tile, known, seen) {
  const dashboards = tile.dashboards.map(parseDashboard);
  const read = tileEvents(tile.query);
  const label = `"${tile.name}" (${tile.short_id})`;
  const where = dashboards.map((d) => d.name).join(', ');
  const strangers = [...read.events].filter((event) => !known.has(event));
  seen.rows.push({ tile, dashboards, read });
  if (!dashboards.length) {
    const about = [...strangers.map((event) => `${event}: ${POSTHOG_NEVER_HERE[event] ?? 'nobody sends it'}`), ...read.unreadable];
    seen.notes.push(`on no dashboard, so not a tile: ${label}${about.length ? ` [${about.join('; ')}]` : ''}`);
    return;
  }
  seen.onDashboards += 1;
  seen.placements += dashboards.length;
  if (dashboards.some((d) => d.id === TEAM_VIEW)) seen.teamCopies.add(tile.name);
  for (const why of read.unreadable) seen.failures.push({ kind: 'unreadable', text: `${label} on ${where}: ${why}` });
  for (const event of strangers) {
    const never = POSTHOG_NEVER_HERE[event];
    seen.failures.push({
      kind: 'stranger',
      text: `${label} on ${where} counts ${event}: ${never ? `never sent here. ${never}` : 'neither the app nor PostHog sends an event of that name (a typo, or an event that was renamed or removed)'}`,
    });
  }
  if (dashboards.some((d) => !NOT_A_HOME[d.id])) {
    for (const event of read.events) seen.homes.set(event, [...(seen.homes.get(event) ?? []), tile]);
  }
}

function coverageOf(sent, homes, tileLess, failures) {
  const coverage = [];
  for (const [event, places] of [...sent].sort(([a], [b]) => a.localeCompare(b))) {
    const at = homes.get(event) ?? [];
    coverage.push({ event, places, tiles: at, allowed: at.length ? null : (tileLess[event] ?? null) });
    if (at.length && tileLess[event]) failures.push({ kind: 'allowance', text: `${event} is in TILE_LESS and has a tile now ("${at[0].name}"): take the entry out` });
    if (!at.length && !tileLess[event]) {
      failures.push({ kind: 'no-tile', text: `${event}, sent from ${places.join(', ')}: no tile on a dashboard somebody reads. Give it one (an event ships with its tile), then export again` });
    }
  }
  return coverage;
}

function teamViewNotes(rows, teamCopies) {
  const notes = [];
  for (const { tile, dashboards } of rows) {
    const real = dashboards.some((d) => !NOT_A_HOME[d.id]) && tile.query?.source?.filterTestAccounts === true;
    if (real && !teamCopies.has(`${tile.name}${TEAM_VIEW_SUFFIX}`)) {
      notes.push(`filters internal accounts and has no "${TEAM_VIEW_SUFFIX.trim()}" copy: "${tile.name}" (${tile.short_id})`);
    }
  }
  return notes;
}

const HEADINGS = {
  'no-tile': 'an event the app sends has no tile',
  stranger: 'a tile counts an event nobody sends',
  unreadable: 'a tile the check cannot read',
  source: 'an event name the check cannot read in the source',
  allowance: 'TILE_LESS names something that is no longer true',
};

export function render(result) {
  const { counts, coverage, failures, notes } = result;
  const lines = [
    `Tile check: ${counts.insights} saved insights, ${counts.onDashboards} of them on a dashboard (${counts.placements} tiles); ${counts.events} events sent by the app and the landing page.`,
    '',
  ];
  const cell = (row) => (row.tiles.length ? row.tiles.map((t) => t.short_id).join(', ') : row.allowed ? `none, on purpose: ${row.allowed}` : '!! NONE');
  const width = Math.max(5, ...coverage.map((row) => row.event.length));
  lines.push(`${'event'.padEnd(width)}  tiles`, `${'-'.repeat(width)}  -----`);
  for (const row of coverage) lines.push(`${row.event.padEnd(width)}  ${cell(row)}`);
  for (const [kind, heading] of Object.entries(HEADINGS)) {
    const found = failures.filter((f) => f.kind === kind);
    if (!found.length) continue;
    lines.push('', `!! ${heading} (${found.length}):`, ...found.map((f) => `   - ${f.text}`));
  }
  if (notes.length) lines.push('', 'Notes, none of them a failure:', ...notes.map((note) => `   - ${note}`));
  lines.push('', result.ok ? '== tile check: OK' : `!! tile check: FAILED (${failures.length})`);
  return lines.join('\n');
}

const USAGE = 'usage: node rational-trains/quality/tile-check.mjs --tiles <the saved export> [--root <a checkout>]\n' + `
  --tiles  the answer of the export query in docs/designs/analytics.md ("The
           tile check"), saved as printed: the "tile|md5" line and one row per line
  --root   read the app's source from another checkout (default: this one)

The app's source folder is RT_ANALYTICS_SOURCE (rational-trains.product.conf;
unset: ${OLD_ANALYTICS_SOURCE}, as before); none skips the check. RT_ANALYTICS_LANDING
is a second folder read for .capture() calls (unset: ${OLD_ANALYTICS_LANDING}), and
RT_ANALYTICS_ELSEWHERE a JSON file of the events sent from code the check does
not read (unset: the two the check has always known); none for either: none.

exit 0: every event has a tile and every tile an event, or the product has no
analytics source (none); 1: it found something; 2: it could not run (no file,
a row copied wrong, pnpm install not done).`;

/** @returns {{ source: string | null, landing: string | null, elsewhere: Readonly<Record<string, string>> } | null} null: a setting is wrong, said on err */
function analyticsSettings(root, fact, err) {
  try {
    const source = analyticsSource(fact);
    const landing = analyticsLanding(fact);
    return { source, landing, elsewhere: source == null ? {} : sentElsewhere({ root, fact }) };
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    err(`!! tile check: ${error.message}`);
    return null;
  }
}

export function main(argv, { out = console.log, err = console.error, fact = productFact } = {}) {
  const value = (flag) => {
    const at = argv.indexOf(flag);
    return at > -1 ? argv[at + 1] : undefined;
  };
  if (argv.includes('--help') || argv.includes('-h')) {
    out(USAGE);
    return 0;
  }
  const root = value('--root') ? path.resolve(value('--root')) : ROOT;
  const settings = analyticsSettings(root, fact, err);
  if (!settings) return 2;
  const { source, landing, elsewhere } = settings;
  if (source == null) {
    out('== tile check: skipped: RT_ANALYTICS_SOURCE is none, the product sends no analytics events, so no event is owed a tile');
    return 0;
  }
  const file = value('--tiles');
  if (!file) {
    err(USAGE);
    return 2;
  }
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    err(`!! tile check: cannot read ${file} (${error.code ?? error.message})`);
    return 2;
  }
  const parsed = parseExport(text);
  if (parsed.problems.length) {
    err(`!! tile check: ${file} is not a whole export. Run the query again and save its answer as printed.`);
    for (const problem of parsed.problems) err(`   - ${problem}`);
    return 2;
  }
  let app;
  try {
    app = appEvents({ root, source, landing });
  } catch (error) {
    if (!error.cannotRun) throw error;
    err(`!! tile check: ${error.message}`);
    return 2;
  }
  const result = check({ tiles: parsed.tiles, sent: app.sent, sourceProblems: app.problems, elsewhere });
  out(render(result));
  return result.ok ? 0 : 1;
}

if (isMain(import.meta.url)) process.exit(main(process.argv.slice(2)));
